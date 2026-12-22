import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createMorningPorch } from '../morningPorch';
import { glanceExtent } from './backdrop';

const build = (aspect: number) => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, aspect, 0.05, 900), content = createMorningPorch(scene, camera);
  camera.aspect = aspect; content.resize(aspect);
  return { scene, camera, content };
};

/** Triangles drawn for a view, counting instances and leaving out what the frustum culls. */
function drawn(scene: THREE.Scene, camera: THREE.Camera) {
  scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices((camera as THREE.PerspectiveCamera).projectionMatrix, camera.matrixWorldInverse));
  let triangles = 0;
  scene.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || (mesh.frustumCulled && !frustum.intersectsObject(mesh))) return;
    const { geometry } = mesh, count = (geometry.index?.count ?? geometry.attributes.position.count) / 3;
    triangles += count * ((geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry ? (geometry as THREE.InstancedBufferGeometry).instanceCount : 1);
  });
  return triangles;
}

describe('morning porch', () => {
  it('builds sound geometry within the budget of a phone', () => {
    const { scene, camera, content } = build(412 / 915);
    scene.traverse(object => {
      const geometry = (object as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (!geometry) return;
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        const values = (attribute as THREE.BufferAttribute).array;
        let bad = 0; for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) bad++;
        expect(bad, `${object.name || (object as THREE.Mesh).type} ${name}`).toBe(0);
      }
      const index = geometry.index?.array, count = geometry.attributes.position.count;
      let outside = 0; if (index) for (let i = 0; i < index.length; i++) if (index[i] >= count) outside++;
      expect(outside).toBe(0);
    });
    expect(drawn(scene, camera)).toBeLessThan(380_000);
    content.dispose?.();
  }, 30_000);

  it('answers a tap on the tea and stays calm elsewhere', () => {
    const { scene, camera, content } = build(1.6);
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    const [target] = content.interactionTargets, at = new THREE.Vector3().setFromMatrixPosition(target.matrixWorld).project(camera), ray = new THREE.Raycaster();
    expect(Math.abs(at.x)).toBeLessThan(1); expect(Math.abs(at.y)).toBeLessThan(1);
    ray.setFromCamera(new THREE.Vector2(at.x, at.y), camera);
    const [hit] = ray.intersectObjects(content.interactionTargets, true);
    expect(hit).toBeDefined();
    expect(() => { content.interact?.(hit, 3); content.update(3.5, 0.5); }).not.toThrow();
    ray.setFromCamera(new THREE.Vector2(at.x, at.y + 0.6), camera);
    expect(ray.intersectObjects(content.interactionTargets, true)).toHaveLength(0);
    content.dispose?.();
  }, 30_000);

  it('keeps enough of the far view for every turn of the head', () => {
    const tanX = 0.25, tanY = 0.55, extent = glanceExtent(tanX, tanY), corner = new THREE.Vector3(), turn = new THREE.Euler(0, 0, 0, 'YXZ');
    for (const yaw of [-0.15, 0.07, 0.15]) for (const pitch of [-0.09, 0, 0.09]) for (const x of [-1, 1]) for (const y of [-1, 1]) {
      corner.set(x * tanX, y * tanY, -1).applyEuler(turn.set(pitch, yaw, 0));
      expect(Math.abs(corner.x / corner.z)).toBeLessThanOrEqual(extent.x + 1e-9); expect(Math.abs(corner.y / corner.z)).toBeLessThanOrEqual(extent.y + 1e-9);
    }
  });

  it('writes no smoothstep whose result the shading language leaves undefined', () => {
    const folder = __dirname;
    for (const file of readdirSync(folder).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
      for (const [text, a, b] of readFileSync(join(folder, file), 'utf8').matchAll(/smoothstep\((-?[\d.]+), (-?[\d.]+),/g)) expect(Number(a), `${file}: ${text}`).toBeLessThan(Number(b));
    }
  });
});
