import * as THREE from 'three';
import type { GorgeMaps } from './waterfallBake';

/*
 * One lit surface for every stone in the gorge: wall, boulders and shore. It
 * keeps three.js lights and shadows and replaces what they shine on. Baked
 * stone is projected along the two dominant axes at two scales, so nothing
 * stretches or tiles visibly; moss, gravel, seep stains and spray are laid
 * over it by height, slope and distance from the fall.
 *
 * Every mesh carries `aField`: x sky visibility, y concavity (m), z drainage,
 * w distance from the fall (m).
 */

export interface GorgeSurface {
  maps: GorgeMaps;
  /** Radiance of open sky and of the lit gorge, mirrored by wet stone. */
  skyColor: { value: THREE.Color };
  /** Main fall: centre x, z of its landing and lip height. */
  fall: { value: THREE.Vector3 };
  /** 1 for the view itself, 0 for the pool's mirror, which drops the finest layers. */
  detail: { value: number };
}

export interface GorgeStoneOptions {
  key: string;
  /** Moss cover on stone that faces the sky (0..1.5). */
  moss: number;
  /** Baseline wetness (0..1). */
  wet?: number;
  /** River gravel laid over flat ground near the water. */
  gravel?: boolean;
  tint?: THREE.ColorRepresentation;
  /** Metres of world covered by one stone tile. */
  tile?: number;
  bump?: number;
}

const HEADER = /* glsl */ `
varying vec3 vStoneWorld;
varying vec3 vStoneNormal;
varying vec4 vField;
uniform sampler2D tRock, tRockDetail, tMoss, tMossDetail, tStoneNoise;
#ifdef GORGE_GRAVEL
uniform sampler2D tGravel, tGravelDetail;
#endif
uniform vec3 uStoneSky;
uniform vec3 uStoneFall;
uniform float uStoneDetail;
struct Stone { vec3 color; vec3 slope; float height; float cavity; };
// uv of a projection along axis 0 (x), 1 (y) or 2 (z), and the way back to world space.
vec2 axisUv(vec3 p, int axis) { return axis == 0 ? p.zy : axis == 1 ? p.xz : p.xy; }
vec3 axisVector(vec2 s, int axis) { return axis == 0 ? vec3(0.0, s.y, s.x) : axis == 1 ? vec3(s.x, 0.0, s.y) : vec3(s, 0.0); }
// Levels are chosen by hand: the axis changes from pixel to pixel, so automatic
// derivatives would blur a line along every change, and this reads faster too.
Stone projectAxis(sampler2D albedoMap, sampler2D detailMap, vec3 p, float level, int axis, vec2 shift) {
  vec2 uv = axisUv(p, axis) + shift;
  vec4 c = textureLod(albedoMap, uv, level), d = textureLod(detailMap, uv, level);
  return Stone(c.rgb * c.rgb, axisVector(d.xy - 0.5, axis) * 4.0, c.a, d.w);
}
/** Two dominant projections; the second is read only where the surface actually turns. */
Stone projectStone(sampler2D albedoMap, sampler2D detailMap, vec3 p, float level, int a, int b, float w, vec2 shift) {
  Stone s = projectAxis(albedoMap, detailMap, p, level, a, shift);
  if (w > 0.03) {
    Stone t = projectAxis(albedoMap, detailMap, p, level, b, shift.yx);
    // The taller stone wins the seam, which keeps the blend from going soft.
    float k = clamp((w - 0.5) * 3.0 + (t.height - s.height) * 1.4 + 0.5, 0.0, 1.0) * smoothstep(0.03, 0.08, w);
    s = Stone(mix(s.color, t.color, k), mix(s.slope, t.slope, k), mix(s.height, t.height, k), mix(s.cavity, t.cavity, k));
  }
  return s;
}
`;

const SURFACE = /* glsl */ `
vec3 stoneP = vStoneWorld, stoneN = normalize(vStoneNormal) * (gl_FrontFacing ? 1.0 : -1.0);
vec3 stoneDx = dFdx(stoneP), stoneDy = dFdy(stoneP);
// Mip level of a one-metre, one-texel tile; each map adds its own texels per metre.
float stoneLevel = 0.5 * log2(max(dot(stoneDx, stoneDx), dot(stoneDy, stoneDy)) + 1e-12) - 0.45;
vec3 stoneAxis = abs(stoneN);
int axisA = stoneAxis.x > stoneAxis.y ? (stoneAxis.x > stoneAxis.z ? 0 : 2) : (stoneAxis.y > stoneAxis.z ? 1 : 2);
int axisC = stoneAxis.x < stoneAxis.y ? (stoneAxis.x < stoneAxis.z ? 0 : 2) : (stoneAxis.y < stoneAxis.z ? 1 : 2);
int axisB = 3 - axisA - axisC;
if (axisB == axisA || axisB < 0 || axisB > 2) axisB = (axisA + 1) % 3;
float axisWa = stoneAxis[axisA], axisWb = stoneAxis[axisB];
float axisMix = pow(axisWb, 5.0) / max(pow(axisWa, 5.0) + pow(axisWb, 5.0), 1e-5);
// Loose stains and fractal fields along and across the wall.
vec2 wallUv = vec2(stoneP.x + stoneP.z * 0.83, stoneP.y);
vec4 broadNoise = texture2D(tStoneNoise, wallUv * 0.021);
vec4 midNoise = texture2D(tStoneNoise, wallUv * 0.11 + stoneP.z * 0.013);
vec4 seepNoise = texture2D(tStoneNoise, vec2(wallUv.x * 0.19, stoneP.y * 0.016));
const float TILE = GORGE_TILE;
Stone stoneFar = projectStone(tRock, tRockDetail, stoneP / (TILE * 3.7), stoneLevel + log2(1024.0 / (TILE * 3.7)), axisA, axisB, axisMix * uStoneDetail, vec2(0.37, 0.61));
Stone stoneNear = Stone(vec3(0.215, 0.205, 0.187), vec3(0.0), 0.5, 0.7);
if (uStoneDetail > 0.5) stoneNear = projectStone(tRock, tRockDetail, stoneP / TILE, stoneLevel + log2(1024.0 / TILE), axisA, axisB, axisMix, vec2(0.0));
float cameraGap = length(cameraPosition - stoneP);
float closeUp = 1.0 - smoothstep(9.0, 30.0, cameraGap);
vec3 stoneColor = stoneNear.color * mix(vec3(1.0), stoneFar.color / vec3(0.215, 0.205, 0.187), 0.72) * GORGE_TINT;
vec3 stoneSlope = stoneNear.slope * mix(0.75, 1.0, closeUp) + stoneFar.slope * mix(1.15, 0.55, closeUp);
float stoneCavity = mix(1.0, stoneNear.cavity * 1.25, 0.8) * mix(1.0, stoneFar.cavity * 1.3, 0.75);
// Beds differ in tone; iron bleeds from some of them.
stoneColor *= 0.72 + 0.62 * broadNoise.r + 0.32 * (midNoise.g - 0.5);
stoneColor = mix(stoneColor, stoneColor * vec3(1.5, 1.02, 0.62), smoothstep(0.52, 0.78, broadNoise.g + 0.25 * (seepNoise.r - 0.5)) * 0.55);
// Sharp edges weather pale; joints stay dark.
stoneColor *= clamp(1.0 + vField.y * 0.75, 0.42, 1.35);

float stoneAbove = stoneP.y - GORGE_WATER_Y;
vec2 fallGap = vec2(stoneP.x - uStoneFall.x, stoneP.z - uStoneFall.z);
float sprayReach = exp(-dot(fallGap, fallGap) / 46.0) * exp(-max(stoneAbove, 0.0) * 0.13);
float drainage = smoothstep(0.54, 0.8, seepNoise.g + vField.z * 0.12);
float waterline = 1.0 - smoothstep(0.05, 0.5, stoneAbove + (midNoise.r - 0.5) * 0.5);
float stoneWet = clamp(max(max(GORGE_WET, sprayReach * 1.5), max(waterline, drainage * 0.85)), 0.0, 1.0);
#ifdef GORGE_WALL
stoneWet = max(stoneWet, 1.0 - smoothstep(2.0, 6.2, vField.w + (seepNoise.b - 0.5) * 4.0));
#endif

#ifdef GORGE_GRAVEL
float bar = 1.0 - smoothstep(0.35, 1.5, stoneAbove + (midNoise.b - 0.5) * 1.6);
if (bar > 0.0) {
  // The shore is seen almost edge-on, so here the sampler's own anisotropy earns its cost.
  vec4 pebbleColor = textureGrad(tGravel, stoneP.xz / 1.7, stoneDx.xz / 1.7, stoneDy.xz / 1.7), pebbleDetail = textureGrad(tGravelDetail, stoneP.xz / 1.7, stoneDx.xz / 1.7, stoneDy.xz / 1.7);
  Stone pebble = Stone(pebbleColor.rgb * pebbleColor.rgb, axisVector(pebbleDetail.xy - 0.5, 1) * 4.0, pebbleColor.a, pebbleDetail.w);
  stoneColor = mix(stoneColor, pebble.color, bar); stoneSlope = mix(stoneSlope, pebble.slope, bar); stoneCavity = mix(stoneCavity, pebble.cavity * 1.3, bar);
}
#endif

// Moss climbs from the damp and settles where stone faces the sky.
vec3 bumped = normalize(stoneN + stoneSlope * GORGE_BUMP);
float mossSeat = smoothstep(0.28, 0.8, bumped.y * 0.75 + stoneN.y * 0.5 + (midNoise.b - 0.5) * 0.9 + (stoneNear.height - 0.5) * 0.3);
float mossDamp = 0.35 + 0.5 * smoothstep(0.4, 0.66, broadNoise.b + 0.2 * drainage) + 0.35 * sprayReach;
float mossCover = clamp(mossSeat * mossDamp * GORGE_MOSS * 1.6, 0.0, 1.0);
// A thin green film stains shaded, dripping faces.
float film = smoothstep(0.46, 0.74, seepNoise.b + 0.16 * vField.z + 0.12 * (midNoise.a - 0.5)) * GORGE_MOSS * 0.55;
mossCover *= smoothstep(0.04, 0.4, stoneAbove);
Stone cushion = Stone(vec3(0.082, 0.128, 0.022) * (0.45 + 1.1 * midNoise.r), vec3(0.0), 0.5, 0.75);
if (mossCover > 0.06 && uStoneDetail > 0.5) {
  Stone tufts = projectStone(tMoss, tMossDetail, stoneP / 0.9, stoneLevel + log2(512.0 / 0.9), axisA, axisB, axisMix, vec2(0.0));
  // Seen flat or from afar, cushions close up into one soft pile.
  float pile = clamp(dot(normalize(cameraPosition - stoneP), stoneN) * 3.0, 0.0, 1.0);
  cushion.color = mix(cushion.color, tufts.color, (0.2 + 0.8 * pile) * mix(0.2, 1.0, closeUp));
  cushion.slope = tufts.slope * (0.3 + 0.7 * pile); cushion.height = tufts.height; cushion.cavity = tufts.cavity;
}
mossCover = smoothstep(0.32, 0.62, mossCover + (cushion.height - 0.5) * 0.5 - (stoneNear.height - 0.5) * 0.25);
stoneColor = mix(stoneColor, stoneColor * vec3(0.62, 0.86, 0.4) + vec3(0.004, 0.011, 0.001), clamp(film, 0.0, 0.85) * smoothstep(0.05, 1.2, stoneAbove));
// Water darkens porous stone and hides its dust.
stoneColor *= mix(1.0, 0.4, stoneWet);
stoneColor = mix(stoneColor, cushion.color * mix(vec3(0.72, 0.95, 0.72), vec3(1.05, 1.0, 0.66), midNoise.g) * (0.7 + 0.6 * broadNoise.a) * mix(1.0, 0.72, stoneWet), mossCover);
stoneSlope = mix(stoneSlope, cushion.slope * mix(0.35, 0.8, closeUp), mossCover);
stoneCavity = mix(stoneCavity, cushion.cavity * 1.25, mossCover);
stoneWet *= 1.0 - 0.75 * mossCover;
diffuseColor.rgb = stoneColor * mix(0.55, 1.0, clamp(stoneCavity, 0.0, 1.0));
`;

const NORMAL = /* glsl */ `
{
  vec3 stoneShaded = normalize(stoneN + stoneSlope * GORGE_BUMP * mix(1.0, 0.62, stoneWet));
  normal = normalize((viewMatrix * vec4(stoneShaded, 0.0)).xyz);
}
`;

const LIGHT = /* glsl */ `
{
  float stoneSky = clamp(vField.x, 0.0, 1.0) * mix(0.4, 1.0, clamp(stoneCavity, 0.0, 1.0));
  reflectedLight.indirectDiffuse *= stoneSky;
  reflectedLight.directDiffuse *= mix(0.62, 1.0, clamp(stoneCavity * 1.1, 0.0, 1.0));
  reflectedLight.directSpecular *= mix(0.4, 1.0, stoneWet);
  // A film of water mirrors the strip of sky overhead, more at grazing angles.
  vec3 wn = normalize((vec4(normal, 0.0) * viewMatrix).xyz), wv = normalize(cameraPosition - vStoneWorld);
  vec3 wr = reflect(-wv, wn);
  float sheen = 0.03 + 0.97 * pow(1.0 - clamp(dot(wn, wv), 0.0, 1.0), 5.0);
  float open = smoothstep(-0.15, 0.75, wr.y);
  reflectedLight.indirectSpecular += uStoneSky * mix(0.05, 1.0, open) * min(sheen, 0.3) * stoneWet * stoneSky * mix(0.55, 1.2, closeUp);
}
`;

/** Still stone is kept with its distance from the eye in alpha (see waterfallStill). */
export const KEEP_DISTANCE = (world: string) => `gl_FragColor.a = length(cameraPosition - ${world});`;

const rgb = (c: THREE.ColorRepresentation) => { const color = new THREE.Color(c); return `vec3(${color.r.toFixed(4)}, ${color.g.toFixed(4)}, ${color.b.toFixed(4)})`; };

export function gorgeStone(surface: GorgeSurface, options: GorgeStoneOptions) {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: .85, metalness: 0 });
  const wall = options.key === 'wall';
  const defines = [
    `#define GORGE_TILE ${(options.tile ?? 3.1).toFixed(3)}`, `#define GORGE_MOSS ${options.moss.toFixed(3)}`, `#define GORGE_WET ${(options.wet ?? 0).toFixed(3)}`,
    `#define GORGE_BUMP ${(options.bump ?? 1).toFixed(3)}`, `#define GORGE_TINT ${rgb(options.tint ?? '#ffffff')}`, '#define GORGE_WATER_Y 0.025',
    options.gravel ? '#define GORGE_GRAVEL' : '', wall ? '#define GORGE_WALL' : '',
  ].join('\n');
  const uniforms: Record<string, THREE.IUniform> = {
    tRock: { value: surface.maps.rock.albedo }, tRockDetail: { value: surface.maps.rock.detail },
    tMoss: { value: surface.maps.moss.albedo }, tMossDetail: { value: surface.maps.moss.detail }, tStoneNoise: { value: surface.maps.noise },
    uStoneSky: surface.skyColor, uStoneFall: surface.fall, uStoneDetail: surface.detail,
    ...(options.gravel ? { tGravel: { value: surface.maps.gravel.albedo }, tGravelDetail: { value: surface.maps.gravel.detail } } : {}),
  };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aField;\nvarying vec3 vStoneWorld;\nvarying vec3 vStoneNormal;\nvarying vec4 vField;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
{
  mat4 stoneModel = modelMatrix;
  #ifdef USE_INSTANCING
    stoneModel = modelMatrix * instanceMatrix;
  #endif
  vStoneWorld = (stoneModel * vec4(transformed, 1.0)).xyz;
  // Scaled instances need the inverse scale squared on their normals.
  vec3 s2 = vec3(dot(stoneModel[0].xyz, stoneModel[0].xyz), dot(stoneModel[1].xyz, stoneModel[1].xyz), dot(stoneModel[2].xyz, stoneModel[2].xyz));
  vStoneNormal = normalize(mat3(stoneModel) * (objectNormal / s2));
  vField = aField;
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${defines}\n${HEADER}`)
      .replace('#include <color_fragment>', SURFACE)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(mix(0.88, 0.3, stoneWet), 0.95, mossCover);')
      .replace('#include <normal_fragment_maps>', NORMAL)
      .replace('#include <aomap_fragment>', LIGHT)
      .replace('#include <dithering_fragment>', KEEP_DISTANCE('vStoneWorld'));
  };
  material.customProgramCacheKey = () => `gorge-stone-v4|${defines}`;
  return material;
}
