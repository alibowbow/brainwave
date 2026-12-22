import * as THREE from 'three';
import { drawInto, TILE_GLSL, tileTarget } from '../../../shared/render/tileBake';
import { TO_SUN } from './layout';

/*
 * The clear morning sky. The gradient is analytic; the clouds are one thin
 * layer of small, sunlit heaps and a higher veil of ice cloud, both read from
 * a tile that is drawn once, light included, and drifts overhead for ever.
 * The same functions light the far land, the reflections and the probes, so
 * water, tea and glaze all mirror the sky that is really there.
 */

export const SUN_COLOR = new THREE.Color(1.0, 0.875, 0.69);

/** Clear sky radiance; `d` must be normalised. No clouds, no disc. */
export const SKY_GLSL = /* glsl */ `
const vec3 MORNING_SUN = vec3(${TO_SUN.x.toFixed(5)}, ${TO_SUN.y.toFixed(5)}, ${TO_SUN.z.toFixed(5)});
vec3 morningSky(vec3 d) {
  float h = max(d.y, 0.0);
  float mu = clamp(dot(d, MORNING_SUN), -1.0, 1.0);
  float toward = mu * 0.5 + 0.5;
  // Deep blue overhead, paling through cyan to a milky band on the horizon.
  vec3 zenith = vec3(0.050, 0.170, 0.500), middle = vec3(0.115, 0.350, 0.800);
  vec3 low = mix(vec3(0.440, 0.680, 0.950), vec3(0.980, 0.860, 0.700), smoothstep(0.62, 1.0, toward));
  vec3 c = mix(middle, zenith, smoothstep(0.18, 0.95, h));
  c = mix(low, c, 1.0 - exp(-h * 6.2));
  // The air itself glows around the sun.
  float m2 = max(mu, 0.0); m2 *= m2;
  c += vec3(1.0, 0.80, 0.55) * (0.16 * m2 * m2 + 0.9 * exp(-(1.0 - mu) * 38.0));
  return c;
}
`;

/** Light the haze scatters toward the eye along `d`, for distant land. */
export const AIR_GLSL = /* glsl */ `
vec3 morningAir(vec3 d) {
  float mu = clamp(dot(d, MORNING_SUN), -1.0, 1.0);
  return mix(vec3(0.400, 0.560, 0.760), vec3(0.980, 0.880, 0.720), smoothstep(-0.1, 0.9, mu) * 0.8);
}
// Clear air: a hill two kilometres off is still green, the last ridge is blue.
vec3 morningClear(float dist) { return exp(-max(dist - 40.0, 0.0) * vec3(0.000105, 0.000165, 0.000270)); }
`;

const CLOUDS = /* glsl */ `
${TILE_GLSL}
// r: height of the small heaps, g: how much sunlight reaches them, b: ice cloud, a: fine wisps.
float heaps(vec2 uv) {
  vec2 warp = vec2(tileFbm(uv, vec2(5.0), 3, 3.0), tileFbm(uv, vec2(5.0), 3, 9.0));
  vec2 q = uv + warp * 0.035;
  float field = tileFbm(uv, vec2(3.0), 3, 21.0);
  float billow = 0.0, amplitude = 0.5; vec2 f = vec2(13.0, 13.0);
  for (int i = 0; i < 4; i++) {
    Cell c = tileCell(q * f, f, 31.0 + float(i));
    billow += amplitude * (1.0 - smoothstep(0.0, 1.0, c.f1)); f *= 2.0; amplitude *= 0.52;
  }
  return clamp(billow * 0.95 + field * 0.95 - 0.36 + warp.x * 0.22, 0.0, 1.0);
}
void main() {
  vec2 uv = vUv;
  float h = heaps(uv);
  // March toward the sun through the heaps: thick parts shade what lies behind them.
  vec2 sun = normalize(MORNING_SUN_XZ) * 0.0075;
  float shade = 0.0;
  for (int i = 1; i <= 7; i++) shade += max(0.0, heaps(uv + sun * float(i)) - h * 0.55 - float(i) * 0.012);
  float lit = exp(-shade * 1.15);
  vec2 streak = uv + vec2(tileFbm(uv, vec2(3.0), 3, 61.0), tileFbm(uv, vec2(3.0), 3, 67.0)) * vec2(0.10, 0.05);
  float ice = tileFbm(streak, vec2(4.0, 15.0), 5, 71.0) * 0.75 + tileFbm(uv, vec2(2.0), 3, 77.0) * 0.8;
  float wisp = tileFbm(uv + vec2(tileFbm(uv, vec2(9.0), 2, 81.0)) * 0.03, vec2(17.0), 5, 87.0);
  gl_FragColor = vec4(h, lit, clamp(ice * 0.9 + 0.32, 0.0, 1.0), wisp * 0.9 + 0.5);
}
`.replace('MORNING_SUN_XZ', `vec2(${TO_SUN.x.toFixed(5)}, ${TO_SUN.z.toFixed(5)})`);

// A bank of summer heaps standing over the ridges, seen from the side: x once
// across the tile, y from the horizon up. r: sunlight, g: cover, b: open sky.
const BANK = /* glsl */ `
${TILE_GLSL}
const float WIDE = 6.0;
float tower(float x) { return 0.47 + tileFbm(vec2(x, 0.37), vec2(4.0, 1.0), 3, 5.0) * 1.35; }
float bulge(vec2 p, vec2 period, float seed) { float r = tileCell(p, period, seed).f1 / 0.92; return sqrt(max(0.0, 1.0 - r * r)); }
/** Thickness of the cloud toward the eye; negative outside it. */
float heap(vec2 uv, int octaves) {
  vec2 q = vec2(uv.x * WIDE, uv.y);
  vec2 warp = vec2(tileFbm(vec2(uv.x, uv.y / WIDE), vec2(60.0), 3, 11.0), tileFbm(vec2(uv.x, uv.y / WIDE), vec2(60.0), 3, 17.0));
  q += warp * 0.034;
  float sum = 0.0, amplitude = 0.5, frequency = 4.0;
  for (int i = 0; i < octaves; i++) {
    sum += amplitude * bulge(q * frequency + float(i) * 3.7, vec2(WIDE * frequency), 41.0 + float(i));
    amplitude *= 0.48; frequency *= 2.0;
  }
  return (tower(uv.x) - uv.y) * 1.5 + (sum + amplitude * 1.2 - 0.62) * 0.72;
}
float depthOf(vec2 uv, int octaves) { return sqrt(max(heap(uv, octaves), 0.0)) * 0.40; }
vec2 slope(vec2 uv, float e, int octaves) {
  vec2 x = vec2(e / WIDE, 0.0), y = vec2(0.0, e);
  return vec2(depthOf(uv + x, octaves) - depthOf(uv - x, octaves), depthOf(uv + y, octaves) - depthOf(uv - y, octaves)) / (2.0 * e);
}
void main() {
  vec2 uv = vUv;
  float field = heap(uv, 6), z = depthOf(uv, 3);
  // The great swellings carry the light; the small ones only ruffle it.
  vec3 n = normalize(vec3(-slope(uv, 0.022, 2) * 0.95 - slope(uv, 0.0055, 4) * 0.34 - slope(uv, 0.0022, 6) * 0.13, 0.85));
  const vec3 L = vec3(-0.80, 0.48, 0.36);
  float shade = 0.0;
  for (int i = 1; i <= 8; i++) {
    float s = 0.014 * float(i) * (1.0 + float(i) * 0.16);
    shade = max(shade, (depthOf(uv + vec2(L.x / WIDE, L.y) * s, 3) - z - L.z * s) / (0.03 + s * 0.6));
  }
  float lit = smoothstep(-0.25, 0.95, dot(n, L)) * (1.0 - 0.8 * clamp(shade, 0.0, 1.0));
  float cover = smoothstep(0.0, 0.075, field);
  float open = clamp(0.5 + 0.6 * n.y + 0.25 * uv.y - 0.3 * clamp(field, 0.0, 1.0), 0.0, 1.0);
  gl_FragColor = vec4(lit, cover, open, 1.0);
}
`;

export const CLOUD_GLSL = /* glsl */ `
uniform sampler2D tCloud, tBank;
uniform float uSkyTime;
/** Clouds over the clear sky; rgb is radiance, a how much of the sky they hide. */
vec4 morningClouds(vec3 d) {
  float h = d.y;
  if (h < 0.015) return vec4(0.0);
  float mu = clamp(dot(d, MORNING_SUN), -1.0, 1.0);
  // A curved shell: the layer thins out toward the horizon instead of racing to a point.
  float reach = 1.0 / (h + 0.075);
  vec2 q = d.xz * reach;
  vec2 drift = vec2(uSkyTime * 0.00042, uSkyTime * 0.00016);
  vec2 at = q * 0.098 + drift + vec2(0.21, 0.37);
  vec4 t = texture2D(tCloud, at);
  vec4 fine = texture2D(tCloud, at * 3.3 + drift * 0.7);
  float height = t.r + (fine.a - 0.5) * 0.26 + (fine.r - 0.3) * 0.14;
  float open = smoothstep(0.17, 0.36, h);
  float body = smoothstep(0.30, 0.52, height) * open;
  float dense = smoothstep(0.36, 0.86, height);
  float lit = t.g * mix(1.0, 0.86 + fine.r * 0.4, 0.6);
  vec3 sunlit = vec3(1.95, 1.78, 1.55), shaded = vec3(0.60, 0.72, 0.93);
  vec3 c = mix(shaded, sunlit, clamp(lit * 0.95 + 0.05 - dense * 0.10, 0.0, 1.0));
  // Thin edges let the low sun through.
  float edge = 1.0 - dense;
  c += vec3(1.0, 0.82, 0.60) * edge * pow(max(mu, 0.0), 3.0) * 0.9;
  vec2 high = d.xz / (h + 0.11) * 0.048 + drift * 0.45;
  float ice = smoothstep(0.42, 0.95, texture2D(tCloud, high).b + (texture2D(tCloud, high * 4.1).a - 0.5) * 0.24) * smoothstep(0.06, 0.24, h) * 0.55;
  vec3 veil = vec3(1.35, 1.36, 1.38);
  float a = body * 0.96;
  float total = a + ice * (1.0 - a);
  vec3 blended = total > 1e-4 ? (c * a + veil * ice * (1.0 - a)) / total : vec3(0.0);
  // The heaps over the ridges stand far off, behind everything else that drifts here.
  float up = asin(clamp(h, -1.0, 1.0)) / 0.36;
  if (up < 1.0) {
    float round_ = atan(d.x, -d.z) * 0.4629630 + 0.27 + uSkyTime * 0.000035;
    vec4 b = textureGrad(tBank, vec2(round_, up), dFdx(vec2(d.x, up)) * vec2(0.5, 1.0), dFdy(vec2(d.x, up)) * vec2(0.5, 1.0));
    vec3 heap = mix(mix(vec3(0.43, 0.54, 0.74), vec3(0.66, 0.77, 0.94), b.b), vec3(1.46, 1.34, 1.16), b.r);
    heap = mix(heap, vec3(0.86, 0.92, 0.98), 0.42 * exp(-up * 2.6) + 0.10);
    float cover = b.g * (1.0 - smoothstep(0.86, 1.0, up));
    float all = total + cover * (1.0 - total);
    blended = all > 1e-4 ? (blended * total + heap * cover * (1.0 - total)) / all : vec3(0.0);
    total = all;
  }
  return vec4(blended, total);
}
`;

export function createCloudTiles() {
  const layer = tileTarget(1024, 4), bank = tileTarget(512, 1);
  bank.setSize(4096, 512); bank.texture.wrapT = THREE.ClampToEdgeWrapping;
  return {
    uniforms: { tCloud: { value: layer.texture }, tBank: { value: bank.texture } },
    draw(renderer: THREE.WebGLRenderer) { drawInto(renderer, layer, CLOUDS); drawInto(renderer, bank, BANK); },
    dispose() { layer.dispose(); bank.dispose(); },
  };
}
