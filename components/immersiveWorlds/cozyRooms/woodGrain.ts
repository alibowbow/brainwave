import * as THREE from 'three';
import { patchSurface } from '../shared/render/interiorSurface';
import { FullscreenPass, passMaterial } from '../shared/render/targets';

/*
 * Sawn timber. One board's worth of grain (rings that open into cathedrals, a knot
 * the fibres flow round, open pores, drying checks) is baked once at a third of a
 * millimetre and filtered by mip levels, so every board keeps its fibres at the size
 * the screen can show. Each board or beam takes its own stretch of it.
 */

/** What the tile covers: metres along the grain and across it. */
const ALONG = 1.28, ACROSS = 0.32;

const BAKE = /* glsl */ `
precision highp float; precision highp int; varying vec2 vUv;
vec3 rnd(ivec2 c, ivec2 n, int seed) {
  c = ((c % n) + n) % n;
  uvec3 v = uvec3(uint(c.x), uint(c.y), uint(seed)) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v) / 4294967295.0;
}
float wave(vec2 uv, ivec2 n, int seed) {
  vec2 p = uv * vec2(n), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); ivec2 i = ivec2(floor(p));
  vec4 c = vec4(dot(rnd(i, n, seed).xy * 2.0 - 1.0, f), dot(rnd(i + ivec2(1, 0), n, seed).xy * 2.0 - 1.0, f - vec2(1, 0)),
    dot(rnd(i + ivec2(0, 1), n, seed).xy * 2.0 - 1.0, f - vec2(0, 1)), dot(rnd(i + ivec2(1, 1), n, seed).xy * 2.0 - 1.0, f - vec2(1, 1)));
  return mix(mix(c.x, c.y, u.x), mix(c.z, c.w, u.x), u.y);
}
void main() {
  vec2 uv = vUv, k = (uv - vec2(0.63, 0.41)) * vec2(1.7, 1.0);
  float near = length(k), heart = 1.0 - smoothstep(0.016, 0.040, near + 0.010 * wave(uv, ivec2(40, 40), 3));
  // The fibres part before the knot and close again behind it.
  uv.y -= 0.050 * sign(k.y) * exp(-dot(k, k) * 130.0) * smoothstep(0.0, 0.03, abs(k.y));
  uv.y += 0.0035 * wave(vUv, ivec2(9, 31), 4);
  float ring = uv.y * 13.0 + 9.5 * wave(uv, ivec2(1, 3), 10) + 5.0 * wave(uv, ivec2(2, 5), 11) + 0.9 * wave(uv, ivec2(5, 17), 12) + 0.16 * wave(uv, ivec2(24, 190), 13);
  ring = mix(ring, near * 95.0, heart);
  float year = floor(ring), turn = fract(ring), strong = 0.55 + 0.45 * fract(sin(mod(year, 13.0) * 12.99) * 43758.5);
  float late = smoothstep(0.12, 0.90, turn); late = pow(late, 1.35) * (1.0 - smoothstep(0.93, 1.0, turn)) * strong;
  float fibre = 0.0;
  for (int o = 0; o < 4; o++) fibre += wave(uv, ivec2(7 << o, 52 << o), 20 + o) * (o < 2 ? 0.8 : 1.0);
  // Vessels cut open along the face: short dark strokes, thickest in the early wood.
  float open = 0.0; vec2 p = uv * vec2(56.0, 430.0); ivec2 i = ivec2(floor(p));
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = i + ivec2(x, y); vec3 a = rnd(c, ivec2(56, 430), 30); vec2 d = p - vec2(c) - a.xy;
    open = max(open, step(0.62 + 0.30 * late, a.z) * (1.0 - smoothstep(0.35, 0.85, abs(d.x))) * (1.0 - smoothstep(0.20, 0.62, abs(d.y))));
  }
  // Drying has opened a few long checks.
  float line = abs(wave(uv + 0.37, ivec2(2, 14), 40)), check = (1.0 - smoothstep(0.004, 0.022, line)) * smoothstep(0.16, 0.34, wave(vUv, ivec2(4, 9), 41));
  float height = 0.62 - 0.22 * late + 0.26 * fibre - 0.34 * open - 0.55 * check + 0.10 * heart;
  gl_FragColor = vec4(clamp(height, 0.0, 1.0), clamp(late + 0.75 * heart, 0.0, 1.0), clamp(max(0.62 * open, check), 0.0, 1.0), clamp(0.5 + 0.75 * fibre + 0.30 * wave(uv, ivec2(2, 7), 50), 0.0, 1.0));
}`;

/** r: height, g: late wood, b: open pores and checks, a: tone of the fibres. `at` in metres: along, across. */
export const GRAIN_TAP = `uniform sampler2D uWoodGrain;
vec4 wgTap(vec2 at) { return texture2D(uWoodGrain, at / vec2(${ALONG.toFixed(2)}, ${ACROSS.toFixed(2)})); }
// For boards laid side by side: the slope of the unbroken plane picks the mip, so no seam shows a coarser one.
vec4 wgTap(vec2 at, vec2 plane) { vec2 size = vec2(${ALONG.toFixed(2)}, ${ACROSS.toFixed(2)}); return textureGrad(uWoodGrain, at / size, dFdx(plane) / size, dFdy(plane) / size); }
// How the wood takes its colour from one reading of the grain: rings, then fibres, then what is open.
vec3 wgTone(vec4 g, float figure, float fibre) { return mix(vec3(1.16, 1.13, 1.08), vec3(0.50, 0.42, 0.36), g.g * figure) * (1.0 + fibre * (2.0 * g.a - 1.0)) * (1.0 - 0.72 * g.b); }`;

export function createWoodGrain() {
  const uniform = { value: null as THREE.Texture | null };
  let owned: THREE.WebGLRenderTarget | null = null;
  return {
    uniform,
    prepare(renderer: THREE.WebGLRenderer) {
      owned?.dispose();
      const before = renderer.getRenderTarget(), pass = new FullscreenPass(), bake = passMaterial(BAKE, {}, { blending: THREE.NoBlending });
      owned = new THREE.WebGLRenderTarget(2048, 1024, { type: THREE.UnsignedByteType, depthBuffer: false, colorSpace: THREE.NoColorSpace, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: Math.min(4, renderer.capabilities.getMaxAnisotropy()) });
      pass.render(renderer, bake, owned);
      renderer.setRenderTarget(before); bake.dispose(); pass.dispose();
      uniform.value = owned.texture;
    },
    dispose() { owned?.dispose(); owned = null; },
  };
}

export interface GrainWoodOptions {
  key: string;
  axis?: 'x' | 'y' | 'z';
  objectSpace?: boolean;
  /** Size of the grain relative to life (default 1). */
  scale?: number;
  /** Contrast of the rings (default .8). */
  figure?: number;
  varnish?: number;
  roughness?: number;
  /** Boards laid side by side: width, length and how far their tones differ. */
  boards?: { width: number; length: number; tone: number };
}

/** Timber cut from the baked grain. Shader variables for later patches: `wgSeam`, `wgWear`, `wgG`. */
export function createGrainWood(grain: { uniform: { value: THREE.Texture | null } }, color: THREE.ColorRepresentation, o: GrainWoodOptions) {
  const { varnish = 0, roughness = 0.6, boards } = o, scale = (o.scale ?? 1).toFixed(3);
  const material = varnish > 0 ? new THREE.MeshPhysicalMaterial({ color, roughness, metalness: 0, clearcoat: varnish, clearcoatRoughness: 0.18 }) : new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
  return patchSurface(material, {
    key: `grain|${o.key}`, objectSpace: o.objectSpace, uniforms: { uWoodGrain: grain.uniform },
    fragmentHeader: `${GRAIN_TAP}\nvec2 wgShift = vec2(0.0); float wgSeam = 1.0, wgWear = 0.0; vec4 wgG = vec4(0.5);
vec2 wgPlace(vec3 p) { vec3 q = p.${{ x: 'xyz', y: 'yxz', z: 'zxy' }[o.axis ?? 'x']}; return vec2(q.x, q.y - 0.9 * q.z); }`,
    color: `
vec2 wgAt = wgPlace(vSurface); float wgBoard = 0.5;
${boards ? `{
  float across = wgAt.y / ${boards.width.toFixed(3)}, col = floor(across), run = (wgAt.x + (fract(0.5 * col) + 0.36 * bwHash1(vec3(col, 3.0, 7.0))) * ${boards.length.toFixed(3)}) / ${boards.length.toFixed(3)}, row = floor(run);
  wgBoard = bwHash1(vec3(col, row, 11.0)); wgShift = vec2(wgBoard * 5.3 + row * 0.7, bwHash1(vec3(col, row, 5.0)) * 3.1);
  // Each kind of joint is a line of its own width: thinner than a pixel it pales, it never breaks up.
  float side = min(fract(across), 1.0 - fract(across)) * ${boards.width.toFixed(3)}, butt = min(fract(run), 1.0 - fract(run)) * ${boards.length.toFixed(3)};
  float sidePx = max(length(vec2(dFdx(wgAt.y), dFdy(wgAt.y))), 1e-5), buttPx = max(length(vec2(dFdx(wgAt.x), dFdy(wgAt.x))), 1e-5);
  wgSeam = min(mix(1.0, smoothstep(0.0006, max(0.0042, sidePx * 1.3), side), min(1.0, 0.0085 / sidePx)), mix(1.0, smoothstep(0.0006, max(0.0042, buttPx * 1.3), butt), min(1.0, 0.0085 / buttPx)));
}` : ''}
wgG = wgTap((wgAt + wgShift) * ${scale}, wgAt * ${scale});
wgWear = smoothstep(0.10, 0.55, bwFbm3(vSurface * 1.1 + 4.0));
diffuseColor.rgb *= wgTone(wgG, ${(o.figure ?? 0.8).toFixed(3)}, 0.30) * (${boards ? `1.0 + ${boards.tone.toFixed(3)} * (wgBoard - 0.5)` : '1.0'}) * (1.0 + 0.16 * bwFbm3(vec3(wgAt * vec2(0.9, 2.6), 3.0)));
diffuseColor.rgb *= mix(0.22, 1.0, wgSeam);`,
    relief: `return wgTap((wgPlace(p) + wgShift) * ${scale}).r * 0.0011;`,
    roughness: 'roughnessFactor = clamp(roughnessFactor + 0.16 * (0.5 - wgG.a) + 0.30 * wgG.b + 0.12 * wgWear + 0.3 * (1.0 - wgSeam), 0.12, 1.0);',
    lights: '#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= wgSeam * (1.0 - 0.6 * wgG.b) * (1.0 - 0.45 * wgWear);\n#endif',
  });
}
