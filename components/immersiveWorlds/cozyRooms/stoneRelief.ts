import * as THREE from 'three';
import { noise3 } from '../shared/render/noise';
import { FullscreenPass, passMaterial } from '../shared/render/targets';

/*
 * Stone that is solid rather than painted. Three layers share the work:
 *  - `dressStone` breaks the face of each block along planes, as a hammer would,
 *    so its form, its outline and the depth of the joints are real geometry;
 *  - a tile of split rock (flakes, chips, grain) is baked once at high resolution
 *    and mapped onto every block in its own place and at its own angle, filtered
 *    by mip levels, so it stays sharp up close and calm from afar;
 *  - the whole wall is measured from the front once: how much of the sky each
 *    point sees, and whether its neighbours stand between it and the light.
 */

const HASH = /* glsl */ `
vec3 rnd(ivec2 c, int n, int seed) {
  c = ((c % n) + n) % n;
  uvec3 v = uvec3(uint(c.x), uint(c.y), uint(seed)) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v) / 4294967295.0;
}
float wave(vec2 uv, int n, int seed) {
  vec2 p = uv * float(n), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); ivec2 i = ivec2(floor(p));
  vec4 c = vec4(dot(rnd(i, n, seed).xy * 2.0 - 1.0, f), dot(rnd(i + ivec2(1, 0), n, seed).xy * 2.0 - 1.0, f - vec2(1, 0)),
    dot(rnd(i + ivec2(0, 1), n, seed).xy * 2.0 - 1.0, f - vec2(0, 1)), dot(rnd(i + ivec2(1, 1), n, seed).xy * 2.0 - 1.0, f - vec2(1, 1)));
  return mix(mix(c.x, c.y, u.x), mix(c.z, c.w, u.x), u.y);
}
`;

/** Side of the baked tile in metres, and the largest slope it can hold. */
const TILE = 0.64, SLOPE = 1.6;

const TILE_HEIGHT = /* glsl */ `
precision highp float; precision highp int; varying vec2 vUv;
${HASH}
// Split rock: the surface is the lowest of many leaning flakes, so they meet in sharp ridges.
float flakes(vec2 uv, int n, int seed, float lean, float bowl, float crisp) {
  vec2 p = uv * float(n); ivec2 i = ivec2(floor(p)); float sum = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = i + ivec2(x, y); vec3 a = rnd(c, n, seed), b = rnd(c, n, seed + 1);
    vec2 d = p - vec2(c) - a.xy;
    // Where two flakes meet the edge is broken, not ruled: a soft least.
    // It reaches no further than the cells that are searched: one cut off at their border would rule a line there.
    sum += (1.0 - smoothstep(0.62, 0.99, length(d))) * exp(-crisp * (dot(d, (b.xy - 0.5) * 2.0 * lean) + bowl * dot(d, d) + 0.42 * a.z));
  }
  return -log(max(sum, 1e-5)) / crisp / float(n);
}
// A furrow with a rounded bed, for the finest grain only: broad ones run from corner to corner
// of the lattice and read as lines ruled into the stone.
float rounded(float v) { return sqrt(v * v + 0.006); }
void main() {
  vec2 uv = vUv + 0.026 * vec2(wave(vUv, 5, 1), wave(vUv, 5, 2)) + 0.012 * vec2(wave(vUv, 14, 3), wave(vUv, 14, 4)) + 0.004 * vec2(wave(vUv, 43, 5), wave(vUv, 43, 6));
  float worn = smoothstep(-0.25, 0.30, wave(vUv, 4, 7)), split = smoothstep(-0.16, 0.22, wave(vUv, 7, 8));
  // Few planes meet cleanly; most of the face is torn grain at every size.
  float h = 0.42 * flakes(uv, 4, 10, 0.60, 0.10, 5.0) + 0.46 * mix(0.10, 1.0, split) * flakes(uv, 11, 20, 0.62, 0.12, 8.0) + 0.34 * mix(0.10, 1.0, worn) * flakes(uv, 31, 30, 0.70, 0.18, 14.0);
  float grain = 0.0;
  for (int k = 0; k < 6; k++) { int n = 11 << k; float w = wave(vUv + 0.31 * float(k), n, 40 + k); grain += (k < 3 ? 1.0 : mix(0.7, 1.35, worn)) * (0.75 * w + (k < 3 ? 0.0 : 0.45) * (0.25 - rounded(wave(uv + 0.17, n, 60 + k)))) / float(n); }
  h += 0.62 * grain;
  // Pits are where a crystal fell out.
  vec2 p = vUv * 58.0; ivec2 i = ivec2(floor(p));
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 c = i + ivec2(x, y); vec3 a = rnd(c, 58, 60); h -= 0.0042 * step(0.80, a.z) * (1.0 - smoothstep(0.10, 0.34, length(p - vec2(c) - a.xy))); }
  float v = clamp(h * 2.4 + 0.30, 0.0, 0.999999);
  gl_FragColor = vec4(floor(v * 255.0) / 255.0, floor(fract(v * 255.0) * 255.0) / 255.0, fract(v * 65025.0), 1.0);
}`;

const TILE_SURFACE = /* glsl */ `
precision highp float; precision highp int; varying vec2 vUv; uniform sampler2D uHeight; uniform float uSize;
${HASH}
float at(vec2 d) { vec3 c = texture2D(uHeight, vUv + d / uSize).rgb; return (dot(c, vec3(1.0, 1.0 / 255.0, 1.0 / 65025.0)) - 0.30) / 2.4; }
void main() {
  float h = at(vec2(0.0));
  vec2 slope = vec2(at(vec2(1, 0)) - at(vec2(-1, 0)), at(vec2(0, 1)) - at(vec2(0, -1))) * 0.5 * uSize;
  float near = 0.0, wide = 0.0;
  for (int k = 0; k < 8; k++) { float a = float(k) * 0.7854; vec2 d = vec2(cos(a), sin(a)); near += at(d * 5.0) * 0.125; wide += at(d * 22.0) * 0.125; }
  // b: 0 in a hollow, 1 on a crest. a: the mineral's own tone.
  float crest = 0.5 + (h - near) * 150.0 + (h - wide) * 34.0;
  float tone = 0.0, share = 0.5;
  for (int k = 0; k < 6; k++) { tone += share * wave(vUv, 5 << k, 70 + k); share *= 0.72; }
  gl_FragColor = vec4(slope / ${SLOPE.toFixed(2)} * 0.5 + 0.5, clamp(crest, 0.0, 1.0), clamp(0.5 + 0.62 * tone, 0.0, 1.0));
}`;

/** The stretch of wall that is measured, and the depth range it holds (metres). */
const WALL = { x0: -2, y0: 0, size: 4, back: -3.72, range: 0.72 };
const MEASURE_VERTEX = 'varying float vZ; void main() { vec4 p = modelMatrix * vec4(position, 1.0); vZ = p.z; gl_Position = projectionMatrix * viewMatrix * p; }';
const MEASURE = `precision highp float; varying float vZ; void main() { float v = clamp((vZ - (${WALL.back.toFixed(2)})) / ${WALL.range.toFixed(2)}, 0.0, 0.99999); gl_FragColor = vec4(floor(v * 255.0) / 255.0, fract(v * 255.0), 0.0, 1.0); }`;

export interface WallLight {
  /** A stretch of light from `from` to `to`, near the wall. */
  from: THREE.Vector3; to: THREE.Vector3;
}

const v3 = (v: THREE.Vector3) => `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

const OCCLUSION = (lights: WallLight[]) => /* glsl */ `
precision highp float; varying vec2 vUv; uniform sampler2D uWall;
float depthAt(vec2 xy) { vec2 c = texture2D(uWall, (xy - vec2(${WALL.x0.toFixed(1)}, ${WALL.y0.toFixed(1)})) / ${WALL.size.toFixed(1)}).rg; return ${WALL.back.toFixed(2)} + ${WALL.range.toFixed(2)} * (c.x + c.y / 255.0); }
float seen(vec3 p, vec3 light, float jitter) {
  vec3 d = light - p; float flat_ = max(length(d.xy), 1e-4); d /= flat_;
  float clear = 1.0;
  for (int k = 0; k < 14; k++) {
    float t = 0.004 + 0.26 * pow((float(k) + jitter) / 14.0, 1.7);
    if (t > flat_) break;
    clear = min(clear, 0.5 + (p.z + d.z * t - depthAt(p.xy + d.xy * t)) / (0.004 + 0.11 * t));
  }
  return clamp(clear, 0.0, 1.0);
}
void main() {
  vec2 xy = vec2(${WALL.x0.toFixed(1)}, ${WALL.y0.toFixed(1)}) + vUv * ${WALL.size.toFixed(1)};
  vec3 p = vec3(xy, depthAt(xy) + 0.0015);
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))), sky = 0.0;
  for (int k = 0; k < 12; k++) {
    float a = (float(k) + jitter) * 0.5236, rise = 0.0; vec2 d = vec2(cos(a), sin(a));
    for (int s = 1; s <= 6; s++) { float r = 0.0045 * pow(1.78, float(s)); rise = max(rise, (depthAt(xy + d * r) - p.z) / r * (1.0 - 0.10 * float(s))); }
    sky += 1.0 / (1.0 + rise * rise);
  }
  vec2 lit = vec2(0.0);
  ${lights.map((l, i) => `for (int k = 0; k < 4; k++) lit.${'xy'[i]} += 0.25 * seen(p, mix(${v3(l.from)}, ${v3(l.to)}, (float(k) + jitter) * 0.25), jitter);`).join('\n  ')}
  gl_FragColor = vec4(sky / 12.0, lit, clamp((p.z - (${WALL.back.toFixed(2)})) / ${WALL.range.toFixed(2)}, 0.0, 1.0));
}`;

export interface ReliefStoneOptions {
  key: string;
  /** Size of the rock pattern relative to life (default 1). */
  scale?: number;
  /** Strength of the baked relief (default 1). */
  relief?: number;
  roughness?: number;
  /** Blocks carry a `stoneSeed` attribute: where on the tile each one lies, and at what angle. */
  seeded?: boolean;
  /** How strongly hollows darken and crests pale (0..1, default .6). */
  worn?: number;
  /** Least and most torn of the seeded blocks (default .24 to .84). */
  torn?: [number, number];
  /** False for surfaces off the measured wall: vertex colours alone carry their shade (default true). */
  measured?: boolean;
  /** Stretch of the pattern along z on faces that are only ever seen foreshortened (default 1: none). */
  receding?: number;
  /** GLSL float expression scaling the pattern block by block (above 1: finer), from `vStSeed` and `vStWorld`. */
  zoom?: string;
  /** GLSL expression that scales the relief, e.g. stronger where the light is flat. */
  gain?: string;
  /** Depth of the mortar bed (world z): flanks stay lit down to it and darken only where they meet it. */
  bed?: number;
  /** GLSL expression, 1 where a flank stands open to the room or the fire, 0 where a neighbour shades it. */
  open?: string;
  /** GLSL that may scale `stTint` (vec3), reading `vStWorld`, `stFace` and `stLarge(p)`, a broad mottling in 0..1. */
  tint?: string;
}

export function createStoneRelief(lights: [WallLight, WallLight]) {
  const uniforms = {
    uStoneTile: { value: null as THREE.Texture | null }, uStoneWall: { value: null as THREE.Texture | null },
    /** Strength of the two lights, colour included. */
    uStoneNear: { value: new THREE.Color() }, uStoneFire: { value: new THREE.Color() },
  };
  const owned: THREE.WebGLRenderTarget[] = [], materials = new Set<THREE.Material>();
  const line = (l: WallLight) => { const mid = l.from.clone().lerp(l.to, 0.5), half = l.to.clone().sub(l.from).multiplyScalar(0.5); return { mid, half }; };
  const near = line(lights[0]), fire = line(lights[1]);

  const material = (o: ReliefStoneOptions) => {
    const m = new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, metalness: 0, roughness: o.roughness ?? 0.9 });
    materials.add(m);
    m.customProgramCacheKey = () => `relief-stone|${o.key}`;
    m.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${o.seeded ? 'attribute vec4 stoneSeed; flat varying vec4 vStSeed;' : ''} centroid varying vec3 vStWorld; centroid varying vec3 vStN;`)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\nvStWorld = (modelMatrix * vec4(transformed, 1.0)).xyz; vStN = mat3(modelMatrix) * objectNormal;${o.seeded ? ' vStSeed = stoneSeed;' : ''}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
${o.seeded ? 'flat varying vec4 vStSeed;' : 'const vec4 vStSeed = vec4(0.0, 0.0, 1.0, 0.0);'} centroid varying vec3 vStWorld; centroid varying vec3 vStN;
uniform sampler2D uStoneTile, uStoneWall; uniform vec3 uStoneNear, uStoneFire;
// xy: slope along the two axes of the plane, z: hollow to crest, w: tone.
vec4 stTap(vec2 p) {
${o.zoom ? `  p *= ${o.zoom};
` : ''}  vec2 q = vec2(p.x * vStSeed.z - p.y * vStSeed.w, p.x * vStSeed.w + p.y * vStSeed.z);
  vec4 t = texture2D(uStoneTile, q / ${(TILE * (o.scale ?? 1)).toFixed(4)} + vStSeed.xy, -0.5);
  vec2 g = (t.xy * 2.0 - 1.0) * ${SLOPE.toFixed(2)};
  return vec4(g.x * vStSeed.z + g.y * vStSeed.w, -g.x * vStSeed.w + g.y * vStSeed.z, t.zw);
}
// Most faces look one way: a side that has no share in this pixel is not read at all.
vec4 stTapFor(vec2 p, float share) {
${o.zoom ? `  p *= ${o.zoom};
` : ''}  vec2 q = vec2(p.x * vStSeed.z - p.y * vStSeed.w, p.x * vStSeed.w + p.y * vStSeed.z) / ${(TILE * (o.scale ?? 1)).toFixed(4)} + vStSeed.xy, qx = dFdx(q) * 0.7071, qy = dFdy(q) * 0.7071;
  if (share < 0.012) return vec4(0.0, 0.0, 0.5, 0.5);
  vec4 t = textureGrad(uStoneTile, q, qx, qy);
  vec2 g = (t.xy * 2.0 - 1.0) * ${SLOPE.toFixed(2)};
  return vec4(g.x * vStSeed.z + g.y * vStSeed.w, -g.x * vStSeed.w + g.y * vStSeed.z, t.zw);
}
float stLarge(vec2 p) { return texture2D(uStoneTile, p).a; }
// Light from a stretch of small flames: direction to the nearest part of it, and how it thins with distance.
vec3 stToward(vec3 mid, vec3 halfLine) { return mid + halfLine * clamp(dot(vStWorld - mid, halfLine) / dot(halfLine, halfLine), -1.0, 1.0) - vStWorld; }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
// Some blocks are torn, some worn smooth by a river.
float stRough = ${o.seeded ? `mix(${(o.torn?.[0] ?? 0.24).toFixed(2)}, ${(o.torn?.[1] ?? 0.84).toFixed(2)}, fract(vStSeed.x * 7.3 + vStSeed.y * 3.1))` : '0.7'};
vec3 stFace = normalize(vStN), stShare = pow(abs(stFace), vec3(5.0)); stShare /= stShare.x + stShare.y + stShare.z;
const float ST_ALONG = ${(1 / (o.receding ?? 1)).toFixed(3)};
vec4 stX = stTapFor(vStWorld.zy * vec2(ST_ALONG, 1.0), stShare.x), stY = stTapFor(vStWorld.xz * vec2(1.0, ST_ALONG) + 0.37, stShare.y), stZ = stTapFor(vStWorld.xy, stShare.z);
stX.x *= ST_ALONG; stY.y *= ST_ALONG;
vec2 stDetail = stX.zw * stShare.x + stY.zw * stShare.y + stZ.zw * stShare.z; stDetail.x = mix(0.5, stDetail.x, stRough);
${o.measured === false ? 'const float stSky = 1.0; const vec2 stLit = vec2(0.0);' : `vec4 stWall = texture2D(uStoneWall, (vStWorld.xy - vec2(${WALL.x0.toFixed(1)}, ${WALL.y0.toFixed(1)})) / ${WALL.size.toFixed(1)});
// The wall was measured from the front. A flank takes its light from the lip of its own stone, and loses it with depth.
float stSide = (1.0 - smoothstep(0.35, 0.80, abs(stFace.z))) * (1.0 - clamp(${o.open ?? '0.0'}, 0.0, 1.0));
vec4 stEdge = texture2D(uStoneWall, (vStWorld.xy - stFace.xy * 0.024 - vec2(${WALL.x0.toFixed(1)}, ${WALL.y0.toFixed(1)})) / ${WALL.size.toFixed(1)});
float stLip = ${o.bed === undefined ? `1.0 - smoothstep(0.004, 0.050, ${WALL.back.toFixed(2)} + ${WALL.range.toFixed(2)} * stEdge.a - vStWorld.z)` : `smoothstep(${(o.bed + 0.001).toFixed(3)}, ${(o.bed + 0.020).toFixed(3)}, vStWorld.z)`};
stWall.rgb = mix(stWall.rgb, stEdge.rgb * mix(0.12, 0.90, stLip), stSide);
${o.open ? `// Under an arch the outline of the stone itself wavers with depth: read well inside it, or stone and gap would alternate in bands.
float stUnder = (1.0 - smoothstep(0.35, 0.80, abs(stFace.z))) * clamp(${o.open}, 0.0, 1.0);
stWall.rgb = mix(stWall.rgb, 0.5 * (texture2D(uStoneWall, (vStWorld.xy - stFace.xy * 0.075 - vec2(${WALL.x0.toFixed(1)}, ${WALL.y0.toFixed(1)})) / ${WALL.size.toFixed(1)}, 3.0).rgb + texture2D(uStoneWall, (vStWorld.xy - stFace.xy * 0.120 - vec2(${WALL.x0.toFixed(1)}, ${WALL.y0.toFixed(1)})) / ${WALL.size.toFixed(1)}, 3.0).rgb), stUnder);
` : ''}// Deep inside the opening the measure says nothing.
float stKnown = smoothstep(-3.46, -3.40, vStWorld.z), stSky = mix(1.0, stWall.r, stKnown); vec2 stLit = mix(vec2(0.0), stWall.gb, stKnown);`}
vec3 stTint = vec3(mix(0.80, 1.20, stDetail.y)) * mix(vec3(1.05, 1.0, 0.92), vec3(0.95, 1.0, 1.07), smoothstep(0.30, 0.70, stDetail.y));
stTint *= mix(1.0 - ${(0.95 * (o.worn ?? 0.6)).toFixed(3)}, 1.0, smoothstep(0.02, 0.50, stDetail.x)) * (1.0 + ${(0.30 * (o.worn ?? 0.6)).toFixed(3)} * smoothstep(0.55, 1.0, stDetail.x));
${o.tint ?? ''}
diffuseColor.rgb *= stTint;`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + 0.16 * (0.5 - stDetail.y) - 0.10 * (stDetail.x - 0.5), 0.3, 1.0);')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
vec3 stNormal = normalize(stFace - ${(o.relief ?? 1).toFixed(3)}${o.gain ? ` * (${o.gain})` : ''} * stRough * (stShare.z * vec3(stZ.xy, 0.0) + stShare.x * vec3(0.0, stX.y, stX.x) + stShare.y * vec3(stY.x, 0.0, stY.y)));
normal = normalize((viewMatrix * vec4(stNormal, 0.0)).xyz);`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{ vec3 a = stToward(${v3(near.mid)}, ${v3(near.half)}), b = stToward(${v3(fire.mid)}, ${v3(fire.half)});
  float ra = length(a), rb = length(b);
  // Bulbs are many and close: between them they fill the small hollows, and only the form of the stone turns away.
  vec3 stSoft = normalize(mix(stNormal, stFace, 0.15));
  float stTurn = dot(stNormal - stFace, vec3(-0.82, 0.38, 0.10)); // each bulb lights the grain from its own side
  totalEmissiveRadiance += diffuseColor.rgb * (uStoneNear * stLit.x * clamp(1.0 + 1.15 * stTurn, 0.45, 1.6) * max((dot(stSoft, a / ra) + 0.16) / 1.16, 0.0) / (0.09 + ra + 1.9 * ra * ra) + uStoneFire * stLit.y * max(dot(stNormal, b / rb), 0.0) / (0.5 + rb * rb)); }`)
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
{ float dim = stSky * mix(0.55, 1.0, stSky); material.diffuseColor *= dim; material.diffuseContribution *= dim; material.specularColor *= dim; material.specularF90 *= dim; }`)
        // What reaches the shaded side comes from the lit room: from above and one side, never evenly from everywhere.
        .replace('#include <aomap_fragment>', `#include <aomap_fragment>
reflectedLight.indirectDiffuse *= clamp(1.0 + 1.7 * dot(stNormal - stFace, vec3(-0.52, 0.70, 0.30)), 0.30, 1.90);`);
    };
    return m;
  };

  /** Bakes the rock tile and measures the wall as it stands in `scene`; call once before the first frame. */
  const prepare = (renderer: THREE.WebGLRenderer, scene: THREE.Scene) => {
    owned.splice(0).forEach(t => t.dispose());
    const pass = new FullscreenPass(), before = renderer.getRenderTarget(), size = Math.min(1024, renderer.capabilities.maxTextureSize);
    const target = (w: number, options: THREE.RenderTargetOptions = {}) => new THREE.WebGLRenderTarget(w, w, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, colorSpace: THREE.NoColorSpace, ...options });
    const run = (fragment: string, uniforms: Record<string, THREE.IUniform>, to: THREE.WebGLRenderTarget) => { const m = passMaterial(fragment, uniforms, { blending: THREE.NoBlending }); pass.render(renderer, m, to); m.dispose(); };
    const height = target(size, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    const tile = target(size, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: Math.min(4, renderer.capabilities.getMaxAnisotropy()) });
    run(TILE_HEIGHT, {}, height);
    run(TILE_SURFACE, { uHeight: { value: height.texture }, uSize: { value: size } }, tile);

    const wall = target(1024, { depthBuffer: true }), relief = target(896, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const measured = new THREE.Scene(), gauge = new THREE.ShaderMaterial({ vertexShader: MEASURE_VERTEX, fragmentShader: MEASURE, blending: THREE.NoBlending, toneMapped: false });
    scene.updateMatrixWorld(true);
    scene.traverse(object => {
      if (!(object instanceof THREE.Mesh) || Array.isArray(object.material) || !(materials.has(object.material) || object.userData.shadesStone)) return;
      const copy = new THREE.Mesh(object.geometry, gauge); copy.matrixAutoUpdate = false; copy.matrix.copy(object.matrixWorld); copy.frustumCulled = false; measured.add(copy);
    });
    const eye = new THREE.OrthographicCamera(0, WALL.size, WALL.size, 0, 0.01, 6); eye.position.set(WALL.x0, WALL.y0, 0); eye.updateMatrixWorld();
    const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 1); renderer.setRenderTarget(wall); renderer.clear(); renderer.render(measured, eye); renderer.setClearColor(clear, alpha);
    run(OCCLUSION(lights), { uWall: { value: wall.texture } }, relief);
    renderer.setRenderTarget(before);
    height.dispose(); wall.dispose(); gauge.dispose(); pass.dispose();
    owned.push(tile, relief);
    uniforms.uStoneTile.value = tile.texture; uniforms.uStoneWall.value = relief.texture;
  };
  return { uniforms, material, prepare, dispose() { owned.splice(0).forEach(t => t.dispose()); } };
}

/** Colour and place on the tile for every vertex of one block. */
function own(g: THREE.BufferGeometry, seed: number, turn: number) {
  const tile = [hash(seed + 37.1), hash(seed + 41.3), Math.cos(turn), Math.sin(turn)];
  g.setAttribute('stoneSeed', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 4).map((_, i) => tile[i % 4]), 4));
}

const hash = (n: number) => { const s = Math.sin(n * 91.7 + 17.3) * 43758.5453; return s - Math.floor(s); };

/**
 * Breaks the front of a block (everything facing +z) along planes: a few broad ones that lean
 * their own way, and a ring of steep ones struck off round the edge. Stones stand out by
 * different amounts. `clear(x, y)` in 0..1 holds back the dressing, for edges that must keep their line.
 */
export function dressStone(g: THREE.BufferGeometry, seed: number, o: { proud: number; deep: number; clear?: (x: number, y: number) => number; /** Narrow, steep chips along the edges in place of worn shoulders. */ split?: boolean; /** Keep the far side too. */ keep?: boolean }) {
  g.computeBoundingBox();
  const { min, max } = g.boundingBox!, p = g.attributes.position, hx = (max.x - min.x) / 2, hy = (max.y - min.y) / 2, cx = min.x + hx, cy = min.y + hy, small = Math.min(hx, hy, 0.16);
  const planes: number[][] = [];
  const broad = 4 + Math.floor(hash(seed) * 3);
  for (let k = 0; k < broad; k++) {
    const a = (k + 0.9 * hash(seed + k * 3.1)) / broad * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), reach = Math.abs(c) * hx + Math.abs(s) * hy;
    planes.push([c, s, reach * (0.46 * hash(seed + k * 5.7) - 0.02), 0.13 + 0.42 * hash(seed + k * 7.9)]);
  }
  const edges = 9;
  for (let k = 0; k < edges; k++) {
    const a = (k + 0.7 * hash(seed + k * 11.3)) / edges * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    // Distance to the edge of the rectangle along this direction.
    const reach = Math.abs(c) * hx + Math.abs(s) * hy;
    const corner = Math.min(Math.abs(c) * hx, Math.abs(s) * hy);
    planes.push(o.split ? [c, s, reach - small * (0.03 + 0.26 * hash(seed + k * 13.7) ** 2) - 0.10 * corner, 1.5 + 1.8 * hash(seed + k * 17.1)]
      : [c, s, reach - small * (0.10 + 0.42 * hash(seed + k * 13.7)) - 0.25 * corner, 0.70 + 0.9 * hash(seed + k * 17.1)]);
  }
  const depth = Math.min(0.15, max.z - min.z), out = o.proud * hash(seed + 23.9);
  for (let i = 0; i < p.count; i++) {
    const back = max.z - p.getZ(i); if (back >= depth) continue;
    const x = p.getX(i) - cx, y = p.getY(i) - cy;
    let cut = 0; for (const [c, s, from, slope] of planes) cut = Math.max(cut, (x * c + y * s - from) * slope);
    cut = o.deep * (1 - Math.exp(-cut / o.deep)); // planes level off before they reach the bed
    p.setZ(i, p.getZ(i) + (out - cut * (o.clear ? o.clear(p.getX(i), p.getY(i)) : 1)) * (1 - back / depth));
  }
  // Nobody sees the bed of a block: only its face and the first of its flanks are kept.
  if (g.index && !o.keep) {
    const kept: number[] = [], ix = g.index, floor = min.z + 0.02, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < ix.count; i += 3) {
      a.fromBufferAttribute(p, ix.getX(i)); b.fromBufferAttribute(p, ix.getX(i + 1)); c.fromBufferAttribute(p, ix.getX(i + 2));
      const low = Math.max(a.z, b.z, c.z) < floor; b.sub(a); c.sub(a); b.cross(c);
      if (!low || b.z > -0.8 * b.length()) kept.push(ix.getX(i), ix.getX(i + 1), ix.getX(i + 2));
    }
    g.setIndex(kept);
  }
  own(g, seed, (hash(seed + 31.7) - 0.5) * 2.4);
  g.computeVertexNormals();
  return g;
}

/**
 * A wall of bricks laid in running bond, each one a body of its own with worn and broken arrises,
 * standing a little proud of its neighbours or behind them. It spans x in [x0, x1] from y = 0 and faces +z;
 * `turn` is where the pattern starts, so courses carry on round a corner.
 */
export function layBricks(x0: number, x1: number, height: number, turn: number, seed: number, tint: (tone: number, fired: number) => THREE.Color) {
  const long = 0.23, tall = 0.075, joint = 0.0120, set = 0.020;
  const across = [0, 0, 0.018, 0.07, 0.22, 0.4, 0.6, 0.78, 0.93, 0.982, 1, 1], up = [0, 0, 0.055, 0.22, 0.5, 0.78, 0.945, 1, 1];
  const at: number[] = [], color: number[] = [], tile: number[] = [], index: number[] = [];
  for (let row = 0; row * tall < height; row++) for (let col = Math.floor((x0 + turn) / long) - 1; col * long < x1 + turn; col++) {
    const from = (col + (row % 2) * 0.5) * long - turn + (hash(seed + row * 31.7 + col * 5.3) - 0.5) * 0.007, a = Math.max(x0, from + joint / 2), b = Math.min(x1, from + long - joint / 2);
    if (b - a < 0.02) continue;
    const id = seed + row * 57.3 + col * 13.1, w = b - a, h = tall - joint, y0 = row * tall + joint / 2 + (hash(id + 6) - 0.5) * 0.0034, first = at.length / 3;
    const c = tint(hash(id + 3), hash(id + 8)), stand = (hash(id + 1) - 0.55) * 0.017, lean = (hash(id + 2) - 0.5) * 0.045, tip = (hash(id + 4) - 0.5) * 0.12, spin = (hash(id + 5) - 0.5) * 2.2;
    // One or two corners have been knocked off, and every edge has lost a little.
    const lost = [0, 1, 2, 3].map(k => hash(id + 11 + k) > 0.70 ? 0.010 + 0.026 * hash(id + 17 + k) : 0.003);
    up.forEach((v, j) => across.forEach((u, i) => {
      const side = i === 0 || j === 0 || i === across.length - 1 || j === up.length - 1, n = hash(id * 1.7 + i * 5.1 + j * 9.7) - 0.5;
      const x = u * w, y = v * h, edge = Math.min(x, w - x, y, h - y);
      const near = lost.reduce((d, r, k) => d + Math.max(0, r - Math.hypot(k % 2 ? w - x : x, k > 1 ? h - y : y)), 0);
      const z = side ? -set - 0.004 : stand + lean * (u - 0.5) * w * 2 + tip * (v - 0.5) * h - 0.0040 * (1 - THREE.MathUtils.smoothstep(edge, 0, 0.0055)) - near * 0.75 + n * 0.0014;
      at.push(a + x + (edge < 0.002 ? n * 0.0035 : 0), y0 + y + (edge < 0.002 ? (hash(id + i * 3.3 + j * 7.9) - 0.5) * 0.0030 : 0), z);
      const shade = side ? 0.30 : 0.72 + 0.28 * THREE.MathUtils.smoothstep(edge, 0, 0.004);
      color.push(c.r * shade, c.g * shade, c.b * shade); tile.push(hash(id + 37.1), hash(id + 41.3), Math.cos(spin), Math.sin(spin));
      if (i && j) { const k = first + j * across.length + i, m = across.length; index.push(k - m - 1, k - m, k, k - m - 1, k, k - 1); }
    }));
  }
  // The bed of mortar behind them: pale where it is sound, raked out and black with soot elsewhere.
  const wide = 64, high = 56, k = at.length / 3, lime = tint(0.5, 0), grey = (lime.r + lime.g + lime.b) / 3;
  for (let j = 0; j <= high; j++) for (let i = 0; i <= wide; i++) {
    const x = x0 - 0.04 + (x1 - x0 + 0.08) * i / wide, y = height * j / high, sound = THREE.MathUtils.smoothstep(noise3(x * 3.1 + seed, y * 3.7, 2) + 0.5 * noise3(x * 11 + seed, y * 13, 5), -0.30, 0.45), c = 0.13 + 0.72 * sound;
    at.push(x, y, -set + 0.0055 * sound); color.push((lime.r * 0.5 + grey * 0.62) * c, (lime.g * 0.5 + grey * 0.56) * c, (lime.b * 0.5 + grey * 0.48) * c); tile.push(0.3, 0.7, 1, 0);
    if (i && j) { const q = k + j * (wide + 1) + i, m = wide + 1; index.push(q - m - 1, q - m, q, q - m - 1, q, q - 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3)); g.setAttribute('stoneSeed', new THREE.Float32BufferAttribute(tile, 4));
  g.setIndex(index); g.computeVertexNormals();
  return g;
}
