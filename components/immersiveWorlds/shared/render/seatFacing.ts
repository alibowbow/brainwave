import * as THREE from 'three';
import { splitTriangles } from './chunks';

/*
 * Back faces for a seated eye. A camera that turns but never moves sees a
 * single-sided triangle only from its front: one whose plane faces away from
 * the eye is culled by the GPU in every view, yet is still submitted. Split
 * such meshes once into the triangles that can face the seat and those that
 * never do; views draw the first, and shadow maps (which see the scene from
 * the light) still draw both through `showForShadows`.
 *
 * Only for single-sided opaque materials whose vertex motion tilts faces by
 * less than the margin, drawn by no other viewpoint (a planar mirror's camera
 * sits elsewhere and needs its own set).
 */

/**
 * Splits a single-sided geometry into [facing, away]: triangles that can face
 * any of `eyes`, and triangles that face away from every one of them by more
 * than `margin` (cosine of the angle past edge-on). Either may be null.
 */
export function splitBySeatFacing(geometry: THREE.BufferGeometry, eyes: THREE.Vector3[], margin = 0.12) {
  const position = geometry.attributes.position, index = geometry.index;
  const count = Math.floor((index ? index.count : position.count) / 3);
  const keys = new Uint8Array(count);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), normal = new THREE.Vector3(), toEye = new THREE.Vector3(), centre = new THREE.Vector3();
  for (let t = 0; t < count; t++) {
    const k = t * 3;
    a.fromBufferAttribute(position, index ? index.getX(k) : k);
    b.fromBufferAttribute(position, index ? index.getX(k + 1) : k + 1);
    c.fromBufferAttribute(position, index ? index.getX(k + 2) : k + 2);
    normal.subVectors(b, a).cross(toEye.subVectors(c, a));
    if (normal.lengthSq() < 1e-20) continue;
    normal.normalize();
    centre.copy(a).add(b).add(c).divideScalar(3);
    keys[t] = eyes.every((eye) => normal.dot(toEye.subVectors(eye, centre).normalize()) < -margin) ? 1 : 0;
  }
  const facing = keys.includes(0), away = keys.includes(1);
  const pieces = splitTriangles(geometry, keys);
  return [facing ? pieces[0] : null, away ? pieces[facing ? 1 : 0] : null] as const;
}

/**
 * Keeps `objects` hidden from every view and shows them only while the
 * renderer draws shadow maps (view render lists are built before shadows).
 * Returns the list, to add objects to later.
 */
export function showForShadows(renderer: THREE.WebGLRenderer, objects: THREE.Object3D[] = []) {
  for (const object of objects) object.visible = false;
  const shadowMap = renderer.shadowMap;
  if (typeof shadowMap?.render !== 'function') return objects;
  const draw = shadowMap.render.bind(shadowMap);
  shadowMap.render = (...args: Parameters<THREE.WebGLShadowMap['render']>) => {
    for (const object of objects) object.visible = true;
    try { draw(...args); } finally { for (const object of objects) object.visible = false; }
  };
  return objects;
}
