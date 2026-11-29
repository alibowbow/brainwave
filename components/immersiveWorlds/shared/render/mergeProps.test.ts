import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { mergeProps } from './mergeProps';

/**
 * World-space triangles of every mesh drawn with `material`: three rounded
 * vertices (in a canonical order) and whether the face three draws as front
 * agrees with the shading normal (three flips the front face of a mirrored object).
 */
function triangles(root: THREE.Object3D, material: THREE.Material) {
  root.updateMatrixWorld(true);
  const out: string[] = [];
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.material !== material) return;
    const geometry = object.geometry as THREE.BufferGeometry;
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(object.matrixWorld);
    const count = geometry.index ? geometry.index.count : position.count;
    for (let i = 0; i < count; i += 3) {
      const ids = [0, 1, 2].map((k) => (geometry.index ? geometry.index.getX(i + k) : i + k));
      const [a, b, c] = ids.map((id) => new THREE.Vector3().fromBufferAttribute(position, id).applyMatrix4(object.matrixWorld));
      // Winding must agree with the shading normal, mirrored or not.
      const face = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      const shading = new THREE.Vector3().fromBufferAttribute(normal, ids[0]).applyMatrix3(normalMatrix);
      const mirrored = object.matrixWorld.determinant() < 0;
      const facing = (face.dot(shading) >= 0) !== mirrored ? '+' : '-';
      out.push([a, b, c].map((v) => v.toArray().map((x) => x.toFixed(4)).join(',')).sort().join('|') + facing);
    }
  });
  return out.sort();
}

describe('mergeProps', () => {
  it('draws the same world-space triangles with one mesh per material and shadow flags', () => {
    const group = new THREE.Group();
    group.position.set(1, 2, 3); group.rotation.y = .4; group.scale.setScalar(.7);
    const metal = new THREE.MeshStandardMaterial();
    const wood = new THREE.MeshStandardMaterial();
    const glass = new THREE.MeshStandardMaterial({ transparent: true });
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D, setup: (m: THREE.Mesh) => void = () => {}) => {
      const mesh = new THREE.Mesh(geometry, material); mesh.castShadow = true; setup(mesh); parent.add(mesh); return mesh;
    };
    add(new THREE.BoxGeometry(.2, .3, .4), metal, group, (m) => m.position.set(.1, 0, 0));
    add(new THREE.CylinderGeometry(.1, .1, .5, 8), metal, group, (m) => { m.rotation.set(.3, .2, .1); m.scale.set(1, 2, .5); });
    const nested = new THREE.Group(); nested.position.set(-.3, .1, 0); nested.rotation.z = .5; group.add(nested);
    add(new THREE.SphereGeometry(.05, 8, 6), metal, nested, (m) => m.scale.set(-1, 1, 1));
    add(new THREE.TorusGeometry(.1, .02, 6, 12), metal, group, (m) => { m.castShadow = false; });
    add(new THREE.TorusGeometry(.1, .02, 6, 12), metal, group, (m) => { m.castShadow = false; m.position.y = .2; });
    add(new THREE.BoxGeometry(.1, .1, .1), wood, group);
    add(new THREE.BoxGeometry(.1, .1, .1), wood, group, (m) => m.position.x = .5);
    add(new THREE.BoxGeometry(.1, .1, .1), glass, group);
    add(new THREE.BoxGeometry(.1, .1, .1), glass, group, (m) => m.position.x = .5);
    const scene = new THREE.Scene(); scene.add(group);
    const before = triangles(group, metal);
    const removed = mergeProps(group, [metal, glass]);
    expect(removed).toBe(3);
    expect(triangles(group, metal)).toEqual(before);
    const meshes: THREE.Mesh[] = [];
    group.traverse((object) => { if (object instanceof THREE.Mesh) meshes.push(object); });
    const metals = meshes.filter((m) => m.material === metal);
    expect(metals.map((m) => m.castShadow).sort()).toEqual([false, true]);
    // Materials not listed, and transparent ones, keep their meshes.
    expect(meshes.filter((m) => m.material === wood)).toHaveLength(2);
    expect(meshes.filter((m) => m.material === glass)).toHaveLength(2);
    meshes.forEach((m) => m.geometry.dispose());
  });
});
