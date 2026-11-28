import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { chunkInstances, chunkMesh, kdLeaves, triangleCount } from './chunks';
import { MirrorCulling, PortalCulling } from './viewCulling';

const random = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();

describe('spatial chunks', () => {
  it('splits points into compact, balanced leaves', () => {
    const points: number[] = [];
    for (let i = 0; i < 1024; i++) points.push(random() * 100, random() * 20, random() * 100);
    const { leaves, count } = kdLeaves(points, 4);
    expect(count).toBe(16);
    const sizes = new Array(count).fill(0);
    leaves.forEach((leaf) => sizes[leaf]++);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(60);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(68);
  });

  it('keeps every instance, its matrix, colour and per-instance attributes', () => {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const count = 500;
    const tag = new Float32Array(count);
    for (let i = 0; i < count; i++) tag[i] = i;
    geometry.setAttribute('aTag', new THREE.InstancedBufferAttribute(tag, 1));
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), count);
    const matrix = new THREE.Matrix4(), color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, matrix.makeTranslation(random() * 50, random() * 5, random() * 50));
      mesh.setColorAt(i, color.setRGB(i / count, 0, 0));
    }
    mesh.name = 'stand'; mesh.castShadow = true;
    const group = chunkInstances(mesh, 3, { margin: 0.5 });
    expect(group.children.length).toBe(8);
    const seen = new Set<number>();
    const position = new THREE.Vector3(), expected = new THREE.Vector3(), out = new THREE.Matrix4();
    for (const child of group.children as THREE.InstancedMesh[]) {
      expect(child.name).toBe('stand');
      expect(child.castShadow).toBe(true);
      expect(child.geometry.attributes.position).toBe(geometry.attributes.position);
      const tags = child.geometry.attributes.aTag as THREE.InstancedBufferAttribute;
      for (let k = 0; k < child.count; k++) {
        const id = tags.getX(k);
        seen.add(id);
        child.getMatrixAt(k, out); position.setFromMatrixPosition(out);
        mesh.getMatrixAt(id, out); expected.setFromMatrixPosition(out);
        expect(position.distanceTo(expected)).toBe(0);
        child.getColorAt(k, color); expect(color.r).toBeCloseTo(id / count, 5);
        expect(child.boundingSphere!.containsPoint(position)).toBe(true);
      }
    }
    expect(seen.size).toBe(count);
  });

  it('splits merged triangles without changing any of them', () => {
    for (const indexed of [true, false]) {
      let geometry: THREE.BufferGeometry = new THREE.PlaneGeometry(40, 40, 32, 32);
      if (!indexed) geometry = geometry.toNonIndexed();
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
      const group = chunkMesh(mesh, 3);
      expect(group.children.length).toBe(8);
      let triangles = 0;
      const key = (g: THREE.BufferGeometry, t: number) => {
        const p = g.attributes.position, corner = (k: number) => g.index ? g.index.getX(k) : k;
        return [0, 1, 2].map((j) => [p.getX(corner(t * 3 + j)), p.getY(corner(t * 3 + j)), p.getZ(corner(t * 3 + j))].join(',')).join('|');
      };
      const all = new Set(Array.from({ length: triangleCount(geometry) }, (_, t) => key(geometry, t)));
      for (const child of group.children as THREE.Mesh[]) {
        const n = triangleCount(child.geometry);
        triangles += n;
        for (let t = 0; t < n; t++) expect(all.has(key(child.geometry, t))).toBe(true);
        child.geometry.computeBoundingBox();
      }
      expect(triangles).toBe(triangleCount(geometry));
    }
  });
});

describe('view-rectangle culling', () => {
  const camera = new THREE.PerspectiveCamera(60, 1.5, 0.1, 200);
  camera.position.set(0, 1.5, 6); camera.lookAt(0, 1, -10); camera.updateMatrixWorld();

  it('hides only what a pond mirror cannot reach and scissors the mirrored rectangle', () => {
    const scene = new THREE.Scene();
    const box = (x: number, y: number, z: number) => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)); m.position.set(x, y, z); scene.add(m); return m; };
    const beyond = box(0, 2, -12), behind = box(0, 2, 20), under = box(0, -3, -2), far = box(60, 2, -12);
    scene.updateMatrixWorld(true);
    const footprint = [[-3, -4], [3, -4], [-3, 2], [3, 2]].map(([x, z]) => new THREE.Vector3(x, 0, z));
    const mirror = new MirrorCulling({ level: 0, footprint, margin: 0.02 });
    const target = new THREE.WebGLRenderTarget(512, 512);
    mirror.begin(scene, camera, target);
    expect(beyond.visible).toBe(true);
    expect(behind.visible).toBe(false);
    expect(under.visible).toBe(false);
    expect(far.visible).toBe(false);
    expect(target.scissorTest).toBe(true);
    const [x, y, w, h] = mirror.report.scissor!;
    expect(x).toBeGreaterThanOrEqual(0); expect(y).toBeGreaterThanOrEqual(0); expect(x + w).toBeLessThanOrEqual(512); expect(y + h).toBeLessThanOrEqual(512);
    expect(w * h).toBeLessThan(512 * 512 * 0.6);
    mirror.end();
    expect([beyond, behind, under, far].every((m) => m.visible)).toBe(true);
    expect(target.scissorTest).toBe(false);
  });

  it('culls outside pieces that cannot show through a window', () => {
    const outside = new THREE.Group();
    const piece = (x: number) => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)); m.position.set(x, 2, -30); outside.add(m); return m; };
    const framed = piece(0), hidden = piece(40);
    outside.updateMatrixWorld(true);
    const opening = [[-2, 1], [2, 1], [-2, 3], [2, 3]].map(([x, y]) => new THREE.Vector3(x, y, -4));
    const portal = new PortalCulling(opening, [outside]);
    portal.begin(camera);
    expect(framed.visible).toBe(true);
    expect(hidden.visible).toBe(false);
    portal.end();
    expect(hidden.visible).toBe(true);
  });
});
