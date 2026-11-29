import * as THREE from 'three';

/*
 * Spatial chunks for large merged or instanced meshes. A whole-forest mesh is
 * one draw with one bounding sphere, so three can never cull any of it: the
 * main view, the shadow camera and every reflection pay for all of it. These
 * helpers split such a mesh into compact pieces that keep the exact same
 * triangles, attributes and material (nothing visible changes), so each pass
 * culls what its frustum cannot see. Split pieces share the source vertex
 * buffers; only index ranges and per-instance data are divided.
 */

/**
 * Assigns each point (xyz triples) to one of up to 2^depth compact leaves by
 * recursive median splits along the widest axis. `weights` (per point) moves
 * the medians so leaves carry similar work; `scale` stretches axes before the
 * widest one is chosen (e.g. favour horizontal splits for tall trees).
 */
export function kdLeaves(points: ArrayLike<number>, depth: number, options: { weights?: ArrayLike<number>; scale?: [number, number, number]; minPoints?: number; groups?: ArrayLike<number>; groupDepths?: ArrayLike<number> } = {}) {
  const count = Math.floor(points.length / 3);
  const leaves = new Uint16Array(count);
  const scale = options.scale ?? [1, 1, 1];
  const minPoints = Math.max(1, options.minPoints ?? 1);
  let next = 0;
  let limit = depth;
  const split = (ids: number[], level: number) => {
    if (level >= limit || ids.length <= minPoints * 2) { const leaf = next++; for (const id of ids) leaves[id] = leaf; return; }
    let axis = 0, widest = -1;
    for (let a = 0; a < 3; a++) {
      let lo = Infinity, hi = -Infinity;
      for (const id of ids) { const v = points[id * 3 + a]; if (v < lo) lo = v; if (v > hi) hi = v; }
      const extent = (hi - lo) * scale[a];
      if (extent > widest) { widest = extent; axis = a; }
    }
    ids.sort((a, b) => points[a * 3 + axis] - points[b * 3 + axis]);
    const weight = (id: number) => options.weights ? options.weights[id] : 1;
    let total = 0;
    for (const id of ids) total += weight(id);
    let running = 0, cut = 0;
    while (cut < ids.length - 1 && running + weight(ids[cut]) <= total / 2) running += weight(ids[cut++]);
    cut = Math.min(Math.max(cut, 1), ids.length - 1);
    split(ids.slice(0, cut), level + 1);
    split(ids.slice(cut), level + 1);
  };
  // `groups` (one key per point) are split apart first, then each one on its
  // own (to `groupDepths[key]` levels where given).
  const byGroup = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const key = options.groups ? options.groups[i] : 0;
    let list = byGroup.get(key);
    if (!list) byGroup.set(key, list = []);
    list.push(i);
  }
  for (const key of [...byGroup.keys()].sort((a, b) => a - b)) { limit = options.groupDepths?.[key] ?? depth; split(byGroup.get(key)!, 0); }
  return { leaves, count: next };
}

/**
 * Re-expresses points (xyz triples, in place) as directions from a fixed eye:
 * azimuth and elevation in degrees plus `depth` degrees per e-fold of
 * distance. kdLeaves over these makes pieces compact on screen for a camera
 * that only turns (see EyeCulling), not merely compact in the world. With
 * EYE_SCALE the splits favour azimuth: wedges that a turning view culls well.
 * `bands` (elevations in degrees) first separate, e.g., what lies above every
 * view the seat allows from what it can see.
 */
export function toEyeAngles(points: Float32Array, eye: THREE.Vector3, depth = 2) {
  for (let i = 0; i < points.length; i += 3) {
    const dx = points[i] - eye.x, dy = points[i + 1] - eye.y, dz = points[i + 2] - eye.z;
    const flat = Math.hypot(dx, dz);
    points[i] = THREE.MathUtils.radToDeg(Math.atan2(dx, -dz));
    points[i + 1] = THREE.MathUtils.radToDeg(Math.atan2(dy, flat));
    points[i + 2] = depth * Math.log(Math.max(Math.hypot(flat, dy), 0.25));
  }
  return points;
}

/** Elevation band (index into ascending `bands`, degrees) of eye-angle points. */
function bandsOf(angles: Float32Array, bands: number[] | undefined) {
  if (!bands?.length) return undefined;
  const out = new Uint8Array(angles.length / 3);
  for (let i = 0; i < out.length; i++) { let b = 0; while (b < bands.length && angles[i * 3 + 1] >= bands[b]) b++; out[i] = b; }
  return out;
}

/** kdLeaves axis weights for eye angles: azimuth first, elevation second, distance little. */
export const EYE_SCALE: [number, number, number] = [1, 0.3, 1];

const box = new THREE.Box3();
const point = new THREE.Vector3();

/** Tight bounds of the vertices an index list references, grown by `margin` (vertex-shader motion). */
function boundsOf(position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, indices: ArrayLike<number>, margin: number) {
  box.makeEmpty();
  for (let i = 0; i < indices.length; i++) box.expandByPoint(point.fromBufferAttribute(position, indices[i]));
  const sphere = new THREE.Sphere();
  box.getCenter(sphere.center);
  let radius = 0;
  for (let i = 0; i < indices.length; i++) radius = Math.max(radius, sphere.center.distanceToSquared(point.fromBufferAttribute(position, indices[i])));
  sphere.radius = Math.sqrt(radius) + margin;
  return { sphere, box: box.clone().expandByScalar(margin) };
}

/** Vertex index of corner `k` of a geometry's draw order (indexed or not). */
const corner = (geometry: THREE.BufferGeometry, k: number) => geometry.index ? geometry.index.getX(k) : k;
const cornerCount = (geometry: THREE.BufferGeometry) => geometry.index ? geometry.index.count : geometry.attributes.position.count;

/**
 * Splits a triangle geometry into pieces holding the triangles of one key each
 * (`keys`: one per triangle, in draw order; order inside a piece is kept).
 * Indexed pieces share the source attributes and carry their own index;
 * non-indexed pieces copy their vertex ranges. Each piece gets tight bounds
 * grown by `margin`.
 */
export function splitTriangles(geometry: THREE.BufferGeometry, keys: ArrayLike<number>, margin = 0) {
  const total = cornerCount(geometry);
  const buckets = new Map<number, number[]>();
  for (let t = 0; t < total; t += 3) {
    const key = keys[t / 3];
    let list = buckets.get(key);
    if (!list) buckets.set(key, list = []);
    list.push(corner(geometry, t), corner(geometry, t + 1), corner(geometry, t + 2));
  }
  const position = geometry.attributes.position;
  const index = geometry.index;
  const Index = index?.array instanceof Uint32Array ? Uint32Array : Uint16Array;
  return [...buckets.keys()].sort((a, b) => a - b).map((key) => {
    const vertices = buckets.get(key)!;
    const piece = new THREE.BufferGeometry();
    if (index) {
      for (const [name, attribute] of Object.entries(geometry.attributes)) piece.setAttribute(name, attribute);
      piece.setIndex(new THREE.BufferAttribute(new Index(vertices), 1));
    } else {
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        const a = attribute as THREE.BufferAttribute, size = a.itemSize;
        const array = new (a.array.constructor as Float32ArrayConstructor)(vertices.length * size);
        vertices.forEach((v, k) => { for (let c = 0; c < size; c++) array[k * size + c] = a.array[v * size + c]; });
        piece.setAttribute(name, new THREE.BufferAttribute(array, size, a.normalized));
      }
    }
    const { sphere, box: bounds } = boundsOf(position, vertices, margin);
    piece.boundingSphere = sphere; piece.boundingBox = bounds;
    piece.name = geometry.name;
    return piece;
  });
}

/** Triangle keys from compact leaves of the triangles' centroids (or of `anchor`, e.g. a per-vertex tree base). */
export function triangleLeaves(geometry: THREE.BufferGeometry, depth: number, options: { anchor?: (vertex: number, out: THREE.Vector3) => THREE.Vector3; scale?: [number, number, number]; eye?: THREE.Vector3; eyeDepth?: number; bands?: number[]; bandDepths?: number[] } = {}) {
  const total = cornerCount(geometry);
  const position = geometry.attributes.position;
  const centres = new Float32Array(total);
  const v = new THREE.Vector3();
  for (let t = 0; t < total; t += 3) {
    let x = 0, y = 0, z = 0;
    for (let j = 0; j < 3; j++) {
      const vertex = corner(geometry, t + j);
      if (options.anchor) options.anchor(vertex, v); else v.fromBufferAttribute(position, vertex);
      x += v.x; y += v.y; z += v.z;
    }
    centres[t] = x / 3; centres[t + 1] = y / 3; centres[t + 2] = z / 3;
  }
  if (options.eye) toEyeAngles(centres, options.eye, options.eyeDepth);
  return kdLeaves(centres, depth, { scale: options.scale ?? (options.eye ? EYE_SCALE : undefined), groups: options.eye ? bandsOf(centres, options.bands) : undefined, groupDepths: options.bandDepths }).leaves;
}

/** Triangle count of a geometry (indexed or not). */
export const triangleCount = (geometry: THREE.BufferGeometry) => Math.floor(cornerCount(geometry) / 3);

function copyObjectState(source: THREE.Object3D, target: THREE.Object3D) {
  target.name = source.name;
  target.castShadow = source.castShadow;
  target.receiveShadow = source.receiveShadow;
  target.renderOrder = source.renderOrder;
  target.frustumCulled = source.frustumCulled;
  target.visible = source.visible;
  target.layers.mask = source.layers.mask;
  target.userData = { ...source.userData };
  const mesh = source as THREE.Mesh, out = target as THREE.Mesh;
  if (mesh.customDepthMaterial) out.customDepthMaterial = mesh.customDepthMaterial;
  if (mesh.customDistanceMaterial) out.customDistanceMaterial = mesh.customDistanceMaterial;
  if (mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) out.onBeforeRender = mesh.onBeforeRender;
}

/**
 * Splits a merged mesh into compact pieces (2^depth at most) that cull on
 * their own. Returns a group carrying the mesh's name and transform; the
 * pieces keep its material, shadow flags, render order and name.
 */
export function chunkMesh(mesh: THREE.Mesh, depth: number, options: { margin?: number; anchor?: (vertex: number, out: THREE.Vector3) => THREE.Vector3; scale?: [number, number, number]; eye?: THREE.Vector3; eyeDepth?: number; bands?: number[]; bandDepths?: number[] } = {}) {
  const group = new THREE.Group();
  group.name = mesh.name;
  group.position.copy(mesh.position); group.quaternion.copy(mesh.quaternion); group.scale.copy(mesh.scale);
  const keys = triangleLeaves(mesh.geometry, depth, options);
  for (const piece of splitTriangles(mesh.geometry, keys, options.margin ?? 0)) {
    const part = new THREE.Mesh(piece, mesh.material);
    copyObjectState(mesh, part);
    group.add(part);
  }
  return group;
}

/**
 * Splits an instanced mesh into compact groups of instances (2^depth at most),
 * each its own InstancedMesh with tight bounds. Per-instance geometry
 * attributes (InstancedBufferAttribute) are divided too; vertex data is shared.
 */
export function chunkInstances(mesh: THREE.InstancedMesh, depth: number, options: { margin?: number; scale?: [number, number, number]; minPoints?: number; eye?: THREE.Vector3; eyeDepth?: number; bands?: number[]; bandDepths?: number[] } = {}) {
  const count = mesh.count;
  const centres = new Float32Array(count * 3);
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    mesh.getMatrixAt(i, matrix);
    centres[i * 3] = matrix.elements[12]; centres[i * 3 + 1] = matrix.elements[13]; centres[i * 3 + 2] = matrix.elements[14];
  }
  if (options.eye) toEyeAngles(centres, options.eye, options.eyeDepth);
  const { leaves, count: leafCount } = kdLeaves(centres, depth, { scale: options.scale ?? (options.eye ? EYE_SCALE : undefined), minPoints: options.minPoints, groups: options.eye ? bandsOf(centres, options.bands) : undefined, groupDepths: options.bandDepths });
  const members: number[][] = Array.from({ length: leafCount }, () => []);
  for (let i = 0; i < count; i++) members[leaves[i]].push(i);
  const group = new THREE.Group();
  group.name = mesh.name;
  group.position.copy(mesh.position); group.quaternion.copy(mesh.quaternion); group.scale.copy(mesh.scale);
  const source = mesh.geometry;
  const color = new THREE.Color();
  for (const ids of members) {
    if (!ids.length) continue;
    let geometry = source;
    const instanced = Object.entries(source.attributes).filter(([, a]) => (a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute);
    if (instanced.length) {
      geometry = new THREE.BufferGeometry();
      geometry.setIndex(source.index);
      for (const [name, attribute] of Object.entries(source.attributes)) {
        const a = attribute as THREE.InstancedBufferAttribute;
        if (!a.isInstancedBufferAttribute) { geometry.setAttribute(name, attribute); continue; }
        const size = a.itemSize, array = new (a.array.constructor as Float32ArrayConstructor)(ids.length * size);
        ids.forEach((id, k) => { for (let c = 0; c < size; c++) array[k * size + c] = a.array[id * size + c]; });
        geometry.setAttribute(name, new THREE.InstancedBufferAttribute(array, size, a.normalized, a.meshPerAttribute));
      }
      if (!source.boundingSphere) source.computeBoundingSphere();
      geometry.boundingSphere = source.boundingSphere!.clone();
      if (source.boundingBox) geometry.boundingBox = source.boundingBox.clone();
      geometry.name = source.name;
    }
    const part = new THREE.InstancedMesh(geometry, mesh.material, ids.length);
    ids.forEach((id, k) => {
      mesh.getMatrixAt(id, matrix); part.setMatrixAt(k, matrix);
      if (mesh.instanceColor) { mesh.getColorAt(id, color); part.setColorAt(k, color); }
    });
    part.instanceMatrix.needsUpdate = true;
    if (part.instanceColor) part.instanceColor.needsUpdate = true;
    copyObjectState(mesh, part);
    part.computeBoundingSphere();
    part.boundingSphere!.radius += options.margin ?? 0;
    group.add(part);
  }
  return group;
}

/** Total instances or triangles across a chunked group (for QA datasets). */
export function chunkedInstanceCount(group: THREE.Object3D) {
  let total = 0;
  group.traverse((object) => { if ((object as THREE.InstancedMesh).isInstancedMesh) total += (object as THREE.InstancedMesh).count; });
  return total;
}
