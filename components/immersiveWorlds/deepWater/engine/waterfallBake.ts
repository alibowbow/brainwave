import * as THREE from 'three';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { FullscreenPass, passMaterial } from '../../shared/render/targets';

/*
 * Material maps for the waterfall gorge, drawn once by the GPU when the world
 * opens (no image files). Every map tiles exactly, carries mipmaps and is
 * sampled in world space, so the stone keeps centimetre detail at the viewer's
 * feet and stays calm forty metres away. At run time a pixel costs a handful
 * of texture reads instead of stacks of procedural noise.
 *
 * Colour is stored as its square root in plain RGBA8; relief is packed into
 * 16 bits first and turned into a normal and a cavity term in a second pass.
 *
 *  - rock:   fractured, bedded stone; 3 m tile
 *  - moss:   cushions of moss with a few pale tips; 1 m tile
 *  - gravel: river pebbles in three sizes with silt between; 2 m tile
 *  - noise:  four independent fractal fields for stains, seeps and gusts
 *  - fall:   falling water seen flat: r body, g comet-shaped packets, b hair-fine
 *            threads, a slow swell; u runs across the fall, v along its flight
 */

const TILE_GLSL = /* glsl */ `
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

const RELIEF_READ = /* glsl */ `
uniform sampler2D tRelief;
uniform float uSize;
vec4 relief(vec2 pixel) { return texelFetch(tRelief, ivec2(mod(pixel, uSize)), 0); }
float height(vec2 pixel) { vec4 r = relief(pixel); return (r.x * 255.0 + r.y) / 255.0; }
/** Slope in height units per tile and the signed difference from the surroundings. */
vec2 slopeAt(vec2 p, float reach) {
  return vec2(height(p + vec2(reach, 0)) - height(p - vec2(reach, 0)), height(p + vec2(0, reach)) - height(p - vec2(0, reach))) * uSize / (2.0 * reach);
}
float hollow(vec2 p, float radius) {
  float sum = 0.0;
  for (int i = 0; i < 12; i++) { float a = float(i) * 2.3999632, r = radius * sqrt((float(i) + 0.5) / 12.0); sum += height(p + floor(vec2(cos(a), sin(a)) * r + 0.5)); }
  return height(p) - sum / 12.0;
}
`;

// Bedded, jointed stone: facets of three sizes, each tilted its own way and
// stepped against its neighbours, then weathered along the bedding. Joints only
// open here and there. b keeps the facet's tone, a the open joints.
const ROCK_RELIEF = /* glsl */ `
${TILE_GLSL}
float ridge(vec2 uv, vec2 frequency, float seed) {
  float sum = 0.0, amplitude = 0.5;
  for (int i = 0; i < 4; i++) { float n = 1.0 - abs(tileNoise(uv * frequency, frequency, seed + float(i))); sum += amplitude * n * n; frequency *= 2.0; amplitude *= 0.5; }
  return sum;
}
void main() {
  vec2 uv = vUv;
  vec2 warp = vec2(tileFbm(uv, vec2(3.0), 3, 3.0), tileFbm(uv, vec2(3.0), 3, 9.0));
  vec2 rough = vec2(tileFbm(uv, vec2(17.0), 3, 13.0), tileFbm(uv, vec2(17.0), 3, 17.0));
  vec2 q = uv + warp * 0.11 + rough * 0.018;
  Cell slab = tileCell(q * vec2(2.0, 4.0), vec2(2.0, 4.0), 21.0);
  Cell block = tileCell((q + warp.yx * 0.05) * vec2(5.0, 8.0), vec2(5.0, 8.0), 33.0);
  Cell chip = tileCell((q + rough.yx * 0.02) * vec2(14.0, 17.0), vec2(14.0, 17.0), 43.0);
  float h = 0.42;
  h += (slab.id.z - 0.5) * 0.30 + dot(slab.offset, slab.id.xy - 0.5) * 0.42;
  h += (block.id.z - 0.5) * 0.20 + dot(block.offset, block.id.xy - 0.5) * 0.30;
  h += (chip.id.z - 0.5) * 0.055 + dot(chip.offset, chip.id.xy - 0.5) * 0.10;
  h += (ridge(uv + warp * 0.05, vec2(5.0, 8.0), 57.0) - 0.45) * 0.26;
  float bedding = tileNoise(vec2(q.x * 3.0, q.y * 34.0), vec2(3.0, 34.0), 71.0) + 0.6 * tileNoise(vec2(q.x * 6.0, q.y * 71.0), vec2(6.0, 71.0), 73.0);
  h += bedding * 0.03 * smoothstep(-0.25, 0.25, warp.y);
  float open = smoothstep(0.02, 0.3, tileFbm(uv, vec2(3.0), 3, 77.0));
  float crack = (1.0 - smoothstep(0.0, 0.045, block.f2 - block.f1)) * open + (1.0 - smoothstep(0.0, 0.03, slab.f2 - slab.f1)) * (1.0 - open) * 0.7;
  crack = min(crack, 1.0) * smoothstep(-0.35, 0.1, rough.x);
  h -= crack * 0.10;
  float pits = 1.0 - smoothstep(0.08, 0.34, tileCell(uv * 38.0, vec2(38.0), 83.0).f1);
  h -= pits * 0.016 * smoothstep(0.0, 0.3, tileFbm(uv, vec2(3.0), 2, 91.0) + 0.1);
  h += rough.y * 0.05 + tileNoise(uv * 170.0, vec2(170.0), 97.0) * 0.006;
  gl_FragColor = vec4(pack16(0.1 + h * 0.8), 0.5 * slab.id.x + 0.5 * block.id.y, crack);
}
`;
const ROCK_ALBEDO = /* glsl */ `
${TILE_GLSL}
${RELIEF_READ}
void main() {
  vec2 pixel = floor(gl_FragCoord.xy), uv = vUv;
  vec4 r = relief(pixel);
  float fine = hollow(pixel, uSize * 0.006), broad = hollow(pixel, uSize * 0.03);
  float mineral = tileFbm(uv, vec2(3.0), 4, 101.0), rust = tileFbm(uv, vec2(2.0, 5.0), 4, 113.0);
  vec3 color = mix(vec3(0.185, 0.18, 0.172), vec3(0.30, 0.275, 0.235), clamp(0.5 + mineral * 1.1 + (r.z - 0.5) * 0.7, 0.0, 1.0));
  color = mix(color, vec3(0.29, 0.195, 0.115), smoothstep(0.08, 0.5, rust) * 0.42);
  // Exposed edges are pale and dry; joints hold dirt and shade.
  color *= 1.0 + clamp(broad * 2.6, -0.45, 0.42) + clamp(fine * 4.0, -0.35, 0.3);
  color *= 1.0 - 0.5 * r.w;
  // Crusts of pale lichen in loose colonies.
  Cell crust = tileCell(uv * 21.0 + tileFbm(uv, vec2(9.0), 2, 127.0) * 0.7, vec2(21.0), 131.0);
  float lichen = (1.0 - smoothstep(0.18, 0.42, crust.f1 + tileNoise(uv * 90.0, vec2(90.0), 137.0) * 0.14))
    * step(0.52, crust.id.x) * smoothstep(-0.02, 0.24, tileFbm(uv, vec2(3.0), 3, 139.0));
  color = mix(color, mix(vec3(0.42, 0.43, 0.36), vec3(0.46, 0.38, 0.18), step(0.86, crust.id.y)), lichen * 0.55);
  color *= 1.0 + tileNoise(uv * 128.0, vec2(128.0), 149.0) * 0.16 + tileNoise(uv * 46.0, vec2(46.0), 151.0) * 0.12;
  gl_FragColor = vec4(sqrt(max(color, 0.0)), height(pixel));
}
`;

const MOSS_RELIEF = /* glsl */ `
${TILE_GLSL}
void main() {
  vec2 uv = vUv + vec2(tileFbm(vUv, vec2(6.0), 2, 5.0), tileFbm(vUv, vec2(6.0), 2, 7.0)) * 0.03;
  Cell cushion = tileCell(uv * 7.0, vec2(7.0), 11.0), tuft = tileCell(uv * 26.0, vec2(26.0), 13.0), tip = tileCell(uv * 78.0, vec2(78.0), 17.0);
  float h = 0.16 + 0.5 * (1.0 - smoothstep(0.0, 0.85, cushion.f1)) + 0.2 * (1.0 - smoothstep(0.0, 0.7, tuft.f1)) + 0.14 * (1.0 - smoothstep(0.0, 0.6, tip.f1));
  gl_FragColor = vec4(pack16(h * 0.92), tuft.id.x, tip.id.y);
}
`;
const MOSS_ALBEDO = /* glsl */ `
${TILE_GLSL}
${RELIEF_READ}
void main() {
  vec2 pixel = floor(gl_FragCoord.xy);
  vec4 r = relief(pixel);
  float h = height(pixel), tone = tileFbm(vUv, vec2(3.0), 4, 19.0);
  vec3 color = mix(vec3(0.035, 0.062, 0.012), vec3(0.15, 0.225, 0.035), smoothstep(0.2, 0.85, h + tone * 0.35));
  color = mix(color, vec3(0.27, 0.31, 0.06), smoothstep(0.7, 1.0, r.w) * smoothstep(0.45, 0.8, h) * 0.6);
  color = mix(color, vec3(0.13, 0.095, 0.045), smoothstep(0.12, 0.42, -tone) * 0.5);
  color *= 0.8 + 0.4 * r.z;
  gl_FragColor = vec4(sqrt(color), h);
}
`;

const GRAVEL_RELIEF = /* glsl */ `
${TILE_GLSL}
/** A water-worn stone: round, except where a neighbour crowds it. */
float dome(Cell c, float squash) { float t = max(c.f1 / (0.36 + 0.16 * c.id.x), c.f1 / max(1e-4, 0.5 * (c.f1 + c.f2)) * 0.96); return sqrt(max(0.0, 1.0 - pow(min(t, 1.0), squash))); }
void main() {
  vec2 warp = vec2(tileFbm(vUv, vec2(5.0), 2, 23.0), tileFbm(vUv, vec2(5.0), 2, 29.0)) * 0.05, uv = vUv + warp;
  Cell cobble = tileCell(uv * 5.0, vec2(5.0), 31.0), pebble = tileCell(uv * 13.0, vec2(13.0), 37.0), grit = tileCell(uv * 40.0, vec2(40.0), 41.0);
  float big = dome(cobble, 2.6) * (0.62 + 0.38 * cobble.id.x) * step(0.42, cobble.id.y);
  float middle = dome(pebble, 2.2) * (0.4 + 0.2 * pebble.id.x) * step(0.08, pebble.id.y), small = dome(grit, 2.0) * 0.27;
  float h = max(big, max(middle, small));
  float id = h == big ? cobble.id.z : h == middle ? pebble.id.z : grit.id.z;
  h += tileFbm(vUv, vec2(24.0), 3, 47.0) * 0.05;
  gl_FragColor = vec4(pack16(h * 0.94 + 0.02), id, h == small ? 0.0 : 1.0);
}
`;
const GRAVEL_ALBEDO = /* glsl */ `
${TILE_GLSL}
${RELIEF_READ}
void main() {
  vec2 pixel = floor(gl_FragCoord.xy);
  vec4 r = relief(pixel);
  float h = height(pixel), id = r.z;
  vec3 color = mix(vec3(0.21, 0.205, 0.19), vec3(0.31, 0.27, 0.21), fract(id * 7.3));
  color = mix(color, vec3(0.16, 0.18, 0.18), step(0.7, fract(id * 3.1)));
  color = mix(color, vec3(0.34, 0.22, 0.14), step(0.86, fract(id * 11.7)) * 0.7);
  color = mix(color, vec3(0.44, 0.43, 0.39), step(0.93, fract(id * 17.9)));
  color *= 0.62 + 0.7 * fract(id * 23.7);
  color *= 1.0 + tileNoise(vUv * 60.0, vec2(60.0), 53.0) * 0.2;
  float silt = smoothstep(0.42, 0.12, h + tileFbm(vUv, vec2(4.0), 3, 59.0) * 0.5);
  color = mix(color, vec3(0.115, 0.105, 0.07), silt * 0.75);
  color *= 0.4 + 0.75 * smoothstep(0.02, 0.5, h);
  gl_FragColor = vec4(sqrt(color), h);
}
`;

const NORMAL = /* glsl */ `
${TILE_GLSL}
${RELIEF_READ}
uniform float uDepth;
void main() {
  vec2 pixel = floor(gl_FragCoord.xy);
  vec2 slope = slopeAt(pixel, 1.0) * uDepth;
  // xy: minus the gradient, halved to fit; z: roughness offset; w: cavity.
  float cavity = clamp(0.62 + hollow(pixel, uSize * 0.012) * 3.4 + hollow(pixel, uSize * 0.045) * 1.7, 0.0, 1.0);
  gl_FragColor = vec4(clamp(-slope * 0.25 + 0.5, 0.0, 1.0), relief(pixel).z, cavity);
}
`;

const NOISE = /* glsl */ `
${TILE_GLSL}
void main() {
  gl_FragColor = vec4(tileFbm(vUv, vec2(4.0), 5, 61.0), tileFbm(vUv, vec2(4.0), 5, 67.0), tileFbm(vUv, vec2(7.0), 4, 71.0), tileFbm(vUv, vec2(3.0), 6, 79.0)) * 0.95 + 0.5;
}
`;

// Falling water gathers into packets: a dense rounded head with threads of
// spray streaming off behind it. Three sizes ride on braided cords.
const FALL = /* glsl */ `
${TILE_GLSL}
float packets(vec2 uv, vec2 grid, float seed) {
  vec2 p = uv * grid, base = floor(p);
  float sum = 0.0;
  for (int y = -1; y <= 2; y++) for (int x = -1; x <= 1; x++) {
    vec2 cell = base + vec2(float(x), float(y));
    vec3 h = cellHash(cell, grid, seed), k = cellHash(cell, grid, seed + 11.0);
    vec2 o = p - cell - vec2(0.5 + (h.x - 0.5) * 0.9, 0.5 + (h.y - 0.5) * 0.9);
    // Tail length and width vary; the tail trails toward smaller v.
    float length_ = mix(0.7, 1.7, h.z), along = -o.y / length_;
    float width = mix(0.16, 0.36, k.x) * (0.55 + 0.75 * clamp(along, 0.0, 1.0));
    float across = o.x / width;
    float head = smoothstep(-0.10, 0.03, along), tail = pow(clamp(1.0 - along, 0.0, 1.0), 1.5);
    sum += exp(-across * across) * head * tail * mix(0.35, 1.0, k.y);
  }
  return sum;
}
void main() {
  vec2 uv = vUv;
  vec2 warp = vec2(tileFbm(uv, vec2(5.0, 3.0), 3, 3.0), tileFbm(uv, vec2(4.0, 4.0), 2, 9.0));
  vec2 q = uv + vec2(warp.x * 0.035, warp.y * 0.03);
  float braid = 0.0, amplitude = 0.5; vec2 f = vec2(9.0, 1.0);
  for (int i = 0; i < 4; i++) { float n = 1.0 - abs(tileNoise(q * f, f, 13.0 + float(i))); braid += amplitude * n * n; f *= vec2(2.0, 2.0); amplitude *= 0.55; }
  float heads = packets(q, vec2(7.0, 4.0), 21.0) * 0.8 + packets(q + warp.yx * 0.01, vec2(15.0, 7.0), 31.0) * 0.55 + packets(q, vec2(33.0, 13.0), 41.0) * 0.38;
  float threads = tileNoise(q * vec2(64.0, 3.0), vec2(64.0, 3.0), 51.0) * 0.6 + tileNoise(q * vec2(128.0, 7.0), vec2(128.0, 7.0), 57.0) * 0.4;
  float body = braid * 0.62 + tileFbm(q, vec2(6.0, 2.0), 4, 61.0) * 0.55 + threads * 0.10;
  gl_FragColor = vec4(clamp(body, 0.0, 1.0), clamp(heads * 0.62, 0.0, 1.0), 0.5 + threads * 0.62, 0.5 + tileFbm(uv, vec2(2.0, 2.0), 3, 67.0) * 0.95);
}
`;

export interface MaterialMaps {
  /** rgb = sqrt(albedo), a = relief. */
  albedo: THREE.Texture;
  /** xy = -gradient / 4 + .5, z = facet id, w = cavity. */
  detail: THREE.Texture;
}
export interface GorgeMaps {
  rock: MaterialMaps; moss: MaterialMaps; gravel: MaterialMaps; noise: THREE.Texture; fall: THREE.Texture;
  /** Draws every map; needs a live renderer. Safe to call once per context. */
  draw(renderer: THREE.WebGLRenderer): void;
  dispose(): void;
}

function tileTarget(size: number, anisotropy = 1) {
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

export function createGorgeMaps(): GorgeMaps {
  const sets = {
    rock: { size: 1024, relief: ROCK_RELIEF, albedo: ROCK_ALBEDO, depth: .17, anisotropy: 1 },
    moss: { size: 512, relief: MOSS_RELIEF, albedo: MOSS_ALBEDO, depth: .1, anisotropy: 1 },
    gravel: { size: 1024, relief: GRAVEL_RELIEF, albedo: GRAVEL_ALBEDO, depth: .09, anisotropy: 4 },
  };
  type Name = keyof typeof sets;
  const names = Object.keys(sets) as Name[];
  const targets = Object.fromEntries(names.map(name => [name, { albedo: tileTarget(sets[name].size, sets[name].anisotropy), detail: tileTarget(sets[name].size, sets[name].anisotropy) }])) as Record<Name, { albedo: THREE.WebGLRenderTarget; detail: THREE.WebGLRenderTarget }>;
  const noise = tileTarget(256), fall = tileTarget(512, 2);
  const maps = (name: Name): MaterialMaps => ({ albedo: targets[name].albedo.texture, detail: targets[name].detail.texture });
  return {
    rock: maps('rock'), moss: maps('moss'), gravel: maps('gravel'), noise: noise.texture, fall: fall.texture,
    draw(renderer) {
      for (const name of names) {
        const { size, relief, albedo, depth } = sets[name];
        const packed = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter, colorSpace: THREE.NoColorSpace });
        const read = { tRelief: { value: packed.texture }, uSize: { value: size }, uDepth: { value: depth } };
        drawInto(renderer, packed, relief);
        drawInto(renderer, targets[name].albedo, albedo, read);
        drawInto(renderer, targets[name].detail, NORMAL, read);
        packed.dispose();
      }
      drawInto(renderer, noise, NOISE);
      drawInto(renderer, fall, FALL);
    },
    dispose() { names.forEach(name => { targets[name].albedo.dispose(); targets[name].detail.dispose(); }); noise.dispose(); fall.dispose(); },
  };
}
