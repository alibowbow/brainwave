import * as THREE from 'three';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { GLSL_WET_RIPPLES } from '../../shared/render/wetSurface';

/*
 * Standing rain water: still, dark puddles that mirror what stands over them
 * (the radiance probe assigned as `envMap`, captured just above the water), with
 * rain rings and a faint wind stir in the normal. With `edge`, a per-vertex
 * `aEdge` (0 open water .. 1 shore) feathers the shore through alpha-to-coverage
 * into an irregular, soaked margin instead of a hard cut. Original implementation.
 */
export function puddleMaterial(options: { key: string; time: { value: number }; edge?: boolean; ripples?: number; color?: THREE.ColorRepresentation; haze?: THREE.Color }) {
  const material = new THREE.MeshStandardMaterial({ color: options.color ?? '#05080a', roughness: 0.03, metalness: 0, alphaToCoverage: !!options.edge, transparent: false });
  const ripples = (options.ripples ?? 1).toFixed(3);
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = options.time;
    shader.uniforms.uPuddleHaze = { value: options.haze ?? new THREE.Color(0, 0, 0) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPuddleWorld;\n${options.edge ? 'attribute float aEdge;\nvarying float vEdge;' : ''}`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\nvPuddleWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\n${options.edge ? 'vEdge = aEdge;' : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uTime;
uniform vec3 uPuddleHaze;
varying vec3 vPuddleWorld;
${options.edge ? 'varying float vEdge;' : ''}
${GLSL_NOISE}
${GLSL_WET_RIPPLES}`)
      .replace('#include <alphatest_fragment>', `${options.edge ? `{
  // Irregular shore: the water thins out over a soaked margin.
  float shore = vEdge + 0.35 * bwNoise(vec3(vPuddleWorld.xz * 2.3, 4.0)) + 0.15 * bwNoise(vec3(vPuddleWorld.xz * 9.0, 2.0));
  diffuseColor.a = 1.0 - smoothstep(0.55, 0.8, shore);
  if (diffuseColor.a < 0.01) discard;
}` : ''}
#include <alphatest_fragment>`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  vec2 g = (wetRippleGradient(vPuddleWorld.xz * 7.0, uTime) * 0.16 + wetRippleGradient(vPuddleWorld.xz * 13.0 + 5.0, uTime * 1.1) * 0.08) * ${ripples};
  // A faint drifting stir from the wind.
  g += vec2(bwNoise(vec3(vPuddleWorld.xz * 3.0, uTime * 0.4)), bwNoise(vec3(vPuddleWorld.xz * 3.0 + 7.0, uTime * 0.4))) * 0.012;
  normal = normalize((viewMatrix * vec4(-g.x, 1.0, -g.y, 0.0)).xyz);
}`);
    // A probe holds no mist: what the water mirrors near the horizon is far away,
    // so it is hazed toward the mist's colour, as the eye sees those things directly.
    if (options.haze) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
{
  vec3 puddleRefl = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
  radiance = mix(radiance, uPuddleHaze, (1.0 - smoothstep(0.02, 0.45, puddleRefl.y)) * 0.8);
}`);
    }
  };
  material.customProgramCacheKey = () => `rain-puddle-v2|${options.key}|${options.edge ? 'edge' : 'solid'}|${options.haze ? 'haze' : 'clear'}`;
  return material;
}

/**
 * Flat puddle blobs (merged): irregular ellipses lying level at `height(x, z)`.
 * Each entry is [x, z, radius x, radius z]. `aEdge` runs from 0 at the centre to 1 at the rim.
 */
export function puddleBlobs(spots: [number, number, number, number][], height: (x: number, z: number) => number, segments = 40) {
  const positions: number[] = [], edges: number[] = [], indices: number[] = [];
  spots.forEach(([cx, cz, rx, rz], i) => {
    const base = positions.length / 3;
    const y = height(cx, cz);
    positions.push(cx, y, cz); edges.push(0);
    for (let k = 0; k < segments; k++) {
      const a = k / segments * Math.PI * 2;
      const wob = 1.05 + 0.12 * Math.sin(a * 3 + i) + 0.07 * Math.sin(a * 5 + i * 2.1);
      positions.push(cx + Math.cos(a) * rx * wob, y, cz + Math.sin(a) * rz * wob); edges.push(1);
      indices.push(base, base + 1 + (k + 1) % segments, base + 1 + k);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(positions.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute(edges, 1));
  geometry.setIndex(indices);
  return geometry;
}

/**
 * Long puddles lying in wheel ruts: strips along `path(t)` (t = 0..1, xz) at
 * `height`, broken into separate pools where `pool(t)` is below zero.
 */
export function rutPuddles(path: (t: number) => THREE.Vector2, height: (x: number, z: number) => number, width: (t: number) => number, pool: (t: number) => number, steps = 160) {
  const positions: number[] = [], edges: number[] = [], indices: number[] = [];
  let previous = -1;
  const p = new THREE.Vector2(), q = new THREE.Vector2(), side = new THREE.Vector2();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const wet = pool(t);
    if (wet <= 0) { previous = -1; continue; }
    p.copy(path(t)); q.copy(path(Math.min(1, t + 1 / steps))).sub(p);
    if (q.lengthSq() < 1e-8) q.copy(p).sub(path(Math.max(0, t - 1 / steps)));
    side.set(-q.y, q.x).normalize();
    const w = width(t) * Math.min(1, wet * 3);
    const y = height(p.x, p.y) + 0.012;
    const base = positions.length / 3;
    // Three across: shore, centre line, shore; the ends of each pool taper to the shore.
    const end = Math.min(1, wet * 3);
    positions.push(p.x - side.x * w, y, p.y - side.y * w, p.x, y, p.y, p.x + side.x * w, y, p.y + side.y * w);
    edges.push(1, 1 - 0.85 * end, 1);
    if (previous >= 0) {
      const a = previous;
      indices.push(a, a + 1, base, a + 1, base + 1, base, a + 1, a + 2, base + 1, a + 2, base + 2, base + 1);
    }
    previous = base;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(positions.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute(edges, 1));
  geometry.setIndex(indices);
  return geometry;
}
