import * as THREE from 'three';
import { NIGHT_LIGHT, type NightLight } from './light';

/* What everything that grows or stands in the countryside is built with. */

export function stream(seed: number) {
  let value = seed;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

export type Countryside = NightLight & { uSeconds: THREE.IUniform<number>; uField: THREE.IUniform<THREE.Texture> };

// Four independent periodic bands. Sampled with bilinear filtering and
// derivatives on the GPU instead of evaluating fractal noise per fragment.
export function fieldTexture() {
  const random = stream(1862),
    size = 256;
  const bytes = new Uint8Array(size * size * 4);
  for (const [c, n] of [8, 24, 72, 256].entries()) {
    const samples = Float32Array.from({ length: n * n }, () => random() * 255);
    const smooth = (s: number) => s * s * (3 - 2 * s);
    for (let y = 0; y < size; y++) {
      const v = (y * n) / size,
        j = Math.floor(v),
        ty = smooth(v - j);
      const row = j * n,
        next = ((j + 1) % n) * n;
      for (let x = 0; x < size; x++) {
        const u = (x * n) / size,
          i = Math.floor(u),
          k = (i + 1) % n,
          tx = smooth(u - i);
        bytes[(y * size + x) * 4 + c] =
          (samples[row + i] * (1 - tx) + samples[row + k] * tx) * (1 - ty) +
          (samples[next + i] * (1 - tx) + samples[next + k] * tx) * ty;
      }
    }
  }
  const tex = new THREE.DataTexture(bytes, size, size);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export const COUNTRY = /* glsl */ `
  uniform float uSeconds;
  uniform sampler2D uField;
  ${NIGHT_LIGHT}
  float sq(float x) { return x*x; }
  float sat(float x) { return clamp(x,0.,1.); }
  vec3 haze(vec3 rgb, vec3 p) { return throughAir(rgb,p,cameraPosition); }
`;
// One travelling pressure wave for the rice and the trees. Heights and
// stiffness determine how each plant follows it, on the scene clock only.
export const breeze = /* glsl */ `
  float windPhase(vec2 xz) {
    return dot(xz,vec2(1.36,.53)) - 1.7*uSeconds;
  }
  float gustAt(float phase) {
    return .36 + .64*sq(.5+.5*sin(phase*.51+.25*uSeconds));
  }
`;
export const output = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;
