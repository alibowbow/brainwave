import * as THREE from 'three';
import { GLSL_NOISE } from './glsl';
import { FullscreenPass, passMaterial } from './targets';

/*
 * Material maps drawn once by the GPU when a world opens: noise and cells on a
 * wrapped lattice (so every map tiles exactly), a mip-mapped target to hold
 * them, and the one-off full-screen draw that fills it.
 */

export const TILE_GLSL = /* glsl */ `
${GLSL_NOISE}
varying vec2 vUv;
vec3 cellHash(vec2 cell, vec2 period, float seed) { return bwHash3(vec3(mod(cell, period), seed)); }
/** Gradient noise on a wrapped lattice, roughly [-1, 1]; p in lattice cells. */
float tileNoise(vec2 p, vec2 period, float seed) {
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 a = cellHash(i, period, seed).xy * 2.0 - 1.0, b = cellHash(i + vec2(1, 0), period, seed).xy * 2.0 - 1.0;
  vec2 c = cellHash(i + vec2(0, 1), period, seed).xy * 2.0 - 1.0, d = cellHash(i + 1.0, period, seed).xy * 2.0 - 1.0;
  return mix(mix(dot(a, f), dot(b, f - vec2(1, 0)), u.x), mix(dot(c, f - vec2(0, 1)), dot(d, f - 1.0), u.x), u.y) * 1.5;
}
float tileFbm(vec2 uv, vec2 frequency, int octaves, float seed) {
  float sum = 0.0, amplitude = 0.5;
  for (int i = 0; i < octaves; i++) { sum += amplitude * tileNoise(uv * frequency, frequency, seed + float(i)); frequency *= 2.0; amplitude *= 0.5; }
  return sum;
}
struct Cell { float f1; float f2; vec3 id; vec2 offset; };
/** Jittered cells: distances to the nearest two seeds and the owner's hash. */
Cell tileCell(vec2 p, vec2 period, float seed) {
  Cell cell = Cell(9.0, 9.0, vec3(0.0), vec2(0.0));
  vec2 base = floor(p);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 c = base + vec2(float(x), float(y));
    vec3 h = cellHash(c, period, seed);
    vec2 o = p - c - 0.1 - 0.8 * h.xy;
    float d = length(o);
    if (d < cell.f1) { cell.f2 = cell.f1; cell.f1 = d; cell.id = cellHash(c, period, seed + 31.0); cell.offset = o; }
    else if (d < cell.f2) cell.f2 = d;
  }
  return cell;
}
vec2 pack16(float v) { v = clamp(v, 0.0, 0.99999) * 255.0; float hi = floor(v); return vec2(hi / 255.0, v - hi); }
`;

export function tileTarget(size: number, anisotropy = 1) {
  const target = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false, colorSpace: THREE.NoColorSpace,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy,
  });
  return target;
}

/** Runs a full-screen fragment program into a target without disturbing the renderer's state. */
export function drawInto(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, fragmentShader: string, uniforms: Record<string, THREE.IUniform> = {}) {
  const pass = new FullscreenPass(), material = passMaterial(fragmentShader, uniforms, { blending: THREE.NoBlending });
  const previous = renderer.getRenderTarget(), autoClear = renderer.autoClear;
  try { renderer.autoClear = false; pass.render(renderer, material, target); }
  finally { renderer.setRenderTarget(previous); renderer.autoClear = autoClear; material.dispose(); pass.dispose(); }
}
