import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Merges the still meshes under `root` that share a material, shadow flags,
 * render order and attribute layout into one mesh each, baked into `root`'s
 * own frame, so a prop group that a layout moves still moves as one. Only
 * `materials` merge: their shading must read uv or world space, never the
 * object-space position that baking the transforms changes (the night worlds'
 * wood and bark do). Transparent, hidden and multi-material meshes and meshes
 * with children stay as they are. Returns the number of meshes removed.
 *
 * `skip` leaves a mesh (say, under a group that moves on its own) unmerged.
 * `uniformScale` merges only meshes scaled alike on every axis: for shading
 * that turns normals by the model matrix itself (not its inverse transpose),
 * as world-space surface patches do.
 */
export function mergeProps(root: THREE.Object3D, materials: Iterable<THREE.Material>, options: { skip?: (mesh: THREE.Mesh) => boolean; uniformScale?: boolean } = {}) {
  const allowed = new Set(materials);
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const batches = new Map<string, THREE.Mesh[]>();
  const scale = new THREE.Vector3();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object instanceof THREE.InstancedMesh || object === root || object.children.length) return;
    const material = object.material;
    if (Array.isArray(material) || !allowed.has(material) || material.transparent || !object.visible || options.skip?.(object)) return;
    if (options.uniformScale) {
      new THREE.Matrix4().multiplyMatrices(inverse, object.matrixWorld).decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
      const [x, y, z] = scale.toArray().map(Math.abs);
      if (Math.abs(x - y) > 1e-6 * x || Math.abs(x - z) > 1e-6 * x) return;
    }
    const geometry = object.geometry as THREE.BufferGeometry;
    // A single material draws the whole geometry whatever its groups say; a
    // partial draw range would not survive the merge.
    if (Object.keys(geometry.morphAttributes).length || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return;
    const layout = Object.entries(geometry.attributes).map(([name, a]) => `${name}${a.itemSize}`).sort().join(',');
    const key = `${material.uuid}|${object.castShadow}|${object.receiveShadow}|${object.renderOrder}|${geometry.index ? 'i' : 'n'}|${layout}`;
    const list = batches.get(key) ?? [];
    list.push(object);
    batches.set(key, list);
  });
  let removed = 0;
  const replaced = new Set<THREE.BufferGeometry>();
  for (const list of batches.values()) {
    if (list.length < 2) continue;
    const parts = list.map((object) => {
      const matrix = new THREE.Matrix4().multiplyMatrices(inverse, object.matrixWorld);
      const part = object.geometry.clone().applyMatrix4(matrix);
      part.clearGroups();
      // A mirroring transform turns every triangle over; keep their winding.
      if (matrix.determinant() < 0) flipWinding(part);
      return part;
    });
    const merged = mergeGeometries(parts, false);
    parts.forEach((part) => part.dispose());
    if (!merged) continue;
    const first = list[0];
    const combined = new THREE.Mesh(merged, first.material);
    combined.name = first.name;
    combined.castShadow = first.castShadow; combined.receiveShadow = first.receiveShadow; combined.renderOrder = first.renderOrder;
    for (const object of list) { object.removeFromParent(); replaced.add(object.geometry); }
    root.add(combined);
    removed += list.length - 1;
  }
  // Free the originals no remaining mesh draws.
  root.traverse((object) => { if (object instanceof THREE.Mesh) replaced.delete(object.geometry); });
  replaced.forEach((geometry) => geometry.dispose());
  return removed;
}

function flipWinding(geometry: THREE.BufferGeometry) {
  const index = geometry.index;
  if (index) {
    for (let i = 0; i < index.count; i += 3) { const b = index.getX(i + 1); index.setX(i + 1, index.getX(i + 2)); index.setX(i + 2, b); }
    return;
  }
  for (const attribute of Object.values(geometry.attributes) as THREE.BufferAttribute[]) {
    for (let i = 0; i < attribute.count; i += 3) {
      for (let c = 0; c < attribute.itemSize; c++) {
        const b = attribute.getComponent(i + 1, c);
        attribute.setComponent(i + 1, c, attribute.getComponent(i + 2, c));
        attribute.setComponent(i + 2, c, b);
      }
    }
  }
}
