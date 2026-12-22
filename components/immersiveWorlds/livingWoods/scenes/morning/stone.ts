import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { noise3, seeded } from '../../../shared/render/noise';
import { edit, softShadow } from './kit';

/** A field stone: a ball cut by a few blunt planes and worn smooth again. Half extents about 1. */
export function boulder(seed: number, detail: number, wear = 0.16) {
  const random = seeded(seed * 131 + 7), planes: [THREE.Vector3, number][] = [];
  for (let i = 0; i < 17; i++) {
    const y = 1 - 2 * (i + 0.5) / 17, a = i * 2.4 + random() * 0.8, r = Math.sqrt(1 - y * y);
    planes.push([new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), 0.74 + random() * 0.18]);
  }
  const source = new THREE.IcosahedronGeometry(1, detail); source.deleteAttribute('normal'); source.deleteAttribute('uv');
  const geometry = mergeVertices(source, 1e-4); source.dispose();
  const p = geometry.attributes.position as THREE.BufferAttribute, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    // Smooth intersection of the half spaces keeps every edge rounded.
    let sum = 0;
    for (const [n, d] of planes) { const s = v.dot(n) / d; if (s > 0) sum += Math.pow(s, 9); }
    const reach = Math.pow(Math.max(sum, 1e-6), -1 / 9) * (1 + noise3(v.x * 1.7 + seed, v.y * 1.7, v.z * 1.7) * wear * 0.5 + noise3(v.x * 5 + seed, v.y * 5, v.z * 5) * wear * 0.12);
    v.multiplyScalar(Math.min(reach, 1.08)); p.setXYZ(i, v.x, v.y, v.z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** A stone trodden flat: an uneven outline, a level top that rolls over at the rim. Half extents about 1. */
export function slab(seed: number) {
  const around = 40, position: number[] = [0, 0.5, 0], index: number[] = [];
  const rings: [number, number][] = [[0.3, 0.5], [0.6, 0.49], [0.8, 0.455], [0.91, 0.37], [0.975, 0.2], [1, 0], [0.98, -0.3], [0.94, -0.6]];
  rings.forEach(([r, y], ring) => {
    for (let i = 0; i < around; i++) {
      const a = i / around * Math.PI * 2, x = Math.cos(a), z = Math.sin(a);
      const outline = (1 / Math.pow(Math.pow(Math.abs(x), 2.7) + Math.pow(Math.abs(z), 2.7), 1 / 2.7)) * (0.92 + noise3(x * 1.3 + seed * 3.7, 0.4, z * 1.3) * 0.17 + noise3(x * 4 + seed, 2.4, z * 4) * 0.05);
      position.push(x * r * outline, y * 2 + noise3(x * r * 1.6 + seed, 7.1, z * r * 1.6) * 0.32 * (y > 0.3 ? 1 : 0.4), z * r * outline);
      const next = (i + 1) % around, a0 = 1 + ring * around + i, b0 = 1 + ring * around + next;
      if (!ring) index.push(0, b0, a0); else index.push(a0 - around, b0 - around, a0, b0 - around, b0, a0);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); geometry.setIndex(index); geometry.computeVertexNormals();
  return geometry;
}

export interface Laid { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: THREE.Color }

/** Lays stones into one geometry. `aRest` keeps each stone's own coordinates, so its grain does not run on into its neighbour. */
export function layStones(stones: Laid[]) {
  let vertices = 0, indices = 0;
  for (const s of stones) { vertices += s.geometry.attributes.position.count; indices += s.geometry.index!.count; }
  const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3), color = new Float32Array(vertices * 3), rest = new Float32Array(vertices * 3), index = new Uint32Array(indices);
  const v = new THREE.Vector3(), n = new THREE.Vector3(), normalMatrix = new THREE.Matrix3(), scale = new THREE.Vector3();
  let at = 0, k = 0;
  stones.forEach((s, id) => {
    const p = s.geometry.attributes.position, q = s.geometry.attributes.normal, own = s.geometry.index!;
    normalMatrix.getNormalMatrix(s.matrix); scale.setFromMatrixScale(s.matrix);
    for (let i = 0; i < own.count; i++) index[k++] = own.getX(i) + at;
    for (let i = 0; i < p.count; i++, at++) {
      v.fromBufferAttribute(p, i);
      rest.set([v.x * scale.x + id * 1.37, v.y * scale.y + id * 0.71, v.z * scale.z + id * 2.13], at * 3);
      v.applyMatrix4(s.matrix); n.fromBufferAttribute(q, i).applyMatrix3(normalMatrix).normalize();
      position.set([v.x, v.y, v.z], at * 3); normal.set([n.x, n.y, n.z], at * 3); color.set([s.color.r, s.color.g, s.color.b], at * 3);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geometry.setAttribute('aRest', new THREE.BufferAttribute(rest, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/** Weathered stone: speckled, stained, lichened where the light falls and mossy where water stays. */
export function stoneMaterial(noise: THREE.Texture, grain: THREE.Texture, o: { key: string; moss: number; relief: number }) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  edit(material, `stone-${o.key}`, shader => {
    Object.assign(shader.uniforms, { tNoise: { value: noise }, tStone: { value: grain }, uMoss: { value: o.moss }, uRelief: { value: o.relief } });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aRest; varying vec3 vRest; varying vec3 vRestN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = aRest; vRestN = normal;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', /* glsl */ `#include <common>
varying vec3 vRest, vRestN;
uniform sampler2D tNoise, tStone; uniform float uMoss, uRelief;
vec4 stoneTap(sampler2D map, vec3 p, vec3 w) { return texture2D(map, p.zy) * w.x + texture2D(map, p.xz) * w.y + texture2D(map, p.xy) * w.z; }
vec3 stoneBend;`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
{
  vec3 w = abs(vRestN); w *= w; w /= max(w.x + w.y + w.z, 1e-4);
  vec4 a = stoneTap(tNoise, vRest * 0.9, w), b = stoneTap(tNoise, vRest * 3.7 + 0.31, w);
  vec4 sx = texture2D(tStone, vRest.zy * 1.9), sy = texture2D(tStone, vRest.xz * 1.9), sz = texture2D(tStone, vRest.xy * 1.9);
  vec4 s = sx * w.x + sy * w.y + sz * w.z;
  stoneBend = vec3(0.0, sx.y - 0.5, sx.x - 0.5) * w.x + vec3(sy.x - 0.5, 0.0, sy.y - 0.5) * w.y + vec3(sz.x - 0.5, sz.y - 0.5, 0.0) * w.z;
  vec3 tone = diffuseColor.rgb * (0.74 + 0.52 * a.g) * (0.84 + 0.32 * b.r) * (0.78 + 0.44 * s.b) * (0.55 + 0.55 * smoothstep(0.2, 0.7, s.a));
  tone *= mix(vec3(1.06, 0.99, 0.88), vec3(0.93, 0.99, 1.06), a.a);
  // Dark water stains, pale crusts of lichen, moss where water stays.
  tone *= 1.0 - 0.36 * smoothstep(0.55, 0.78, a.b * 0.7 + b.b * 0.3);
  float lichen = smoothstep(0.58, 0.66, b.a * 0.66 + s.a * 0.30) * smoothstep(0.44, 0.60, a.a);
  tone = mix(tone, mix(vec3(0.50, 0.52, 0.43), vec3(0.47, 0.40, 0.20), step(0.56, a.r)) * (0.7 + 0.4 * s.b), lichen * 0.55);
  float moss = smoothstep(0.42, 0.86, vRestN.y * 0.55 + (a.r - 0.5) * 1.7 + (b.g - 0.5) * 0.9 + (0.5 - s.a) * 0.6 + uMoss - 0.4) * step(0.001, uMoss);
  tone = mix(tone, vec3(0.090, 0.135, 0.030) * (0.6 + 0.9 * b.b), moss * 0.85);
  stoneBend *= 1.0 - moss * 0.6;
  diffuseColor.rgb = tone;
}`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
normal = normalize(normal - (viewMatrix * vec4(stoneBend * uRelief, 0.0)).xyz);`);
  });
  return softShadow(material);
}
