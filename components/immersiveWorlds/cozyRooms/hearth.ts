import { lights } from '../shared/render/lanterns';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { WorldBuild } from './contracts';
import { createHearthFire } from './hearthFire';
import { createBulbs, createEveningPane, createGarland, createSteam, createPouf, CURTAIN_DEPTH, CURTAIN_PLEATS, CURTAIN_TIE, curtainSurface } from './hearthDecor';
import { batchStatic, clothSheet, keepFacing, stoneBlock, withLocalFrame } from './geometry';
import { captureRoomProbeInParts, createRoomVolume } from './lighting';
import { LIMESTONE_PALETTE, rubbleFace, stonePalette, tintStone } from './masonry';
import { createGrainWood, createWoodGrain, GRAIN_TAP } from './woodGrain';
import { createStoneRelief, dressStone, layBricks } from './stoneRelief';
import { createWoodMaterial } from '../shared/render/woodSurface';
import { createFabricMaterial } from '../shared/render/fabricSurface';
import { createNoiseVolume } from '../shared/render/fireFlame';
import { steadyNormals, createGlazeMaterial, createPlasterMaterial, patchSurface } from '../shared/render/interiorSurface';
import { fbm3, noise3, seeded } from '../shared/render/noise';

/*
 * 불멍 힐링: seated on the rug before a stone fireplace at night.
 * The fire is the key light: one shadowed point light at the firebox mouth,
 * so the surround, mantel and andirons shape the light that reaches the room.
 * Against its orange stand a window full of blue evening on the left and a
 * small shaded lamp on the right; the rest is the room's own bounce (a
 * radiance probe of the lit room) and a faint warm floor bounce.
 * All geometry and surfaces are original procedural work.
 */

const OPENING = { rx: 1.22, ry: 0.82, spring: 1.22, ring: 0.4 };
/** Repeatable 0..1 value for an index. */
const bell = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const BREAST = { x0: -1.86, x1: 1.86, front: -3.3, back: -3.98, top: 4.0 };

/** Inside the opening plus its voussoir ring. */
function inArchZone(x: number, y: number) {
  if (y < OPENING.spring) return Math.abs(x) < OPENING.rx + OPENING.ring;
  const ex = x / (OPENING.rx + OPENING.ring), ey = (y - OPENING.spring) / (OPENING.ry + OPENING.ring);
  return ex * ex + ey * ey < 1;
}
/** Half-width the arch zone occupies at height y. */
function archHalfWidth(y: number) {
  if (y < OPENING.spring) return OPENING.rx + OPENING.ring;
  const ey = (y - OPENING.spring) / (OPENING.ry + OPENING.ring);
  return ey >= 1 ? 0 : (OPENING.rx + OPENING.ring) * Math.sqrt(1 - ey * ey);
}

/** Where the viewer sits, by the shape of the screen. */
const SEATS = { narrow: new THREE.Vector3(0.08, 1.18, 2.20), square: new THREE.Vector3(0.10, 1.24, 2.60), wide: new THREE.Vector3(0.31, 1.23, 2.70) };

/** The whole room at once. */
export function createHearthWorld(): WorldBuild {
  const parts = buildHearthWorld();
  for (;;) { const part = parts.next(); if (part.done) return part.value; }
}

/** The room in parts, with a pause between them. */
export function* buildHearthWorld(): Generator<void, WorldBuild> {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#030303');
  const camera = new THREE.PerspectiveCamera(48, 1, 0.06, 35);
  const detailTime = { value: 0 };
  const random = seeded(0x5825);
  const matrix = new THREE.Matrix4(), euler = new THREE.Euler(), quat = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
  const place = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    matrix.compose(pos.set(x, y, z), quat.setFromEuler(euler.set(rx, ry, rz)), scl.set(sx, sy, sz));
    return geometry.applyMatrix4(matrix);
  };
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, shadow = true) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = shadow; mesh.receiveShadow = true; scene.add(mesh); return mesh;
  };

  // --- Materials --------------------------------------------------------------
  const plaster = createPlasterMaterial('#c8b79c', { key: 'hearth-wall', floorY: 0, stains: 0.7, bump: 3.2, trowel: 1 });
  const sidePlaster = createPlasterMaterial('#b09c81', { key: 'hearth-side-wall', floorY: 0, stains: 1.9, bump: 4.6 });
  { // Firelight thrown back off the hearth spreads along the wall either side of the breast.
    const compile = plaster.onBeforeCompile, key = plaster.customProgramCacheKey.bind(plaster);
    plaster.onBeforeCompile = (shader, renderer) => {
      compile.call(plaster, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{ // The lamp stands beside the blue vase: its shadow leans away along the wall, softer the farther it falls.
  float vaPast = vSurface.x - 3.30, vaUp = vSurface.y - 1.12, vaSoft = 0.030 + 0.22 * max(vaPast, 0.0);
  float vaLies = smoothstep(-0.02, 0.10, vaPast) * (1.0 - smoothstep(0.20, 0.62, vaPast)) * (1.0 - smoothstep(-vaSoft, vaSoft, vaUp - 0.275 + 0.20 * vaPast));
  diffuseColor.rgb *= 1.0 - 0.50 * vaLies * step(0.0, vaUp);
  // So does the frame of the painting, which stands a hand off the wall.
  vec2 paOff = abs(vSurface.xy - vec2(3.303, 2.296)) - vec2(0.545, 0.405); float paLies = length(max(paOff, 0.0)) + min(max(paOff.x, paOff.y), 0.0);
  diffuseColor.rgb *= 1.0 - 0.62 * (1.0 - smoothstep(-0.02, 0.085, paLies));
  float waOut = max(abs(vSurface.x) - 1.86, 0.0), waUp = vSurface.y - 0.55;
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.47, 0.19) * 0.150 * exp(-waOut / 0.62 - waUp * waUp / 2.2) * (1.0 + 0.35 * plSweep); }`);
    };
    plaster.customProgramCacheKey = () => `${key()}|wash`;
  }
  { // Dusk from the window lies cool on the wall beside it.
    const compile = sidePlaster.onBeforeCompile, key = sidePlaster.customProgramCacheKey.bind(sidePlaster);
    sidePlaster.onBeforeCompile = (shader, renderer) => {
      compile.call(sidePlaster, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{ vec2 waAt = (vSurface.zy - vec2(-3.15, 1.85)) / vec2(0.75, 0.95);
  totalEmissiveRadiance += diffuseColor.rgb * vec3(0.42, 0.58, 1.0) * 0.130 * exp(-dot(waAt, waAt)) * (1.0 - step(0.0, vSurface.x)); }`);
    };
    sidePlaster.customProgramCacheKey = () => `${key()}|dusk`;
  }
  const ceilingPlaster = createPlasterMaterial('#a99a84', { key: 'hearth-ceiling', stains: 0.3 });
  const grain = createWoodGrain();
  const floor = createGrainWood(grain, '#835b3b', { key: 'hearth-floor', axis: 'z', scale: 0.72, figure: 0.85, varnish: 0.7, roughness: 0.42, boards: { width: 0.17, length: 1.9, tone: 0.62 } });
  // Beams and posts: squared with an axe, so the grain runs out and drying has opened it.
  const timber = (key: string, along: 'xyz' | 'yxz', color = '#87705b', shade = '', figure = 0.95) => patchSurface(new THREE.MeshStandardMaterial({ color, roughness: 0.84 }), {
    key, uniforms: { uWoodGrain: grain.uniform },
    fragmentHeader: `${GRAIN_TAP}
float tmV(vec3 q) { return q.y - q.z * 0.9; }
float tmCheck(vec3 q) { float n = bwNoise(vec3(q.x * 0.55, tmV(q) * 8.0, 6.0)), w = 1.3 * fwidth(n); return (1.0 - smoothstep(0.0, 0.045 + w, abs(n))) * 0.045 / (0.045 + 0.7 * w) * smoothstep(-0.05, 0.30, bwNoise(vec3(q.x * 1.3, tmV(q) * 3.0, 9.0))); }`,
    color: `
vec3 tmP = vSurface.${along};
vec4 tmG = wgTap(vec2(tmP.x * 0.8, tmV(tmP) + 0.07 * tmP.x));
tmG = mix(tmG, wgTap(vec2(0.9 * tmP.y + 0.5 * tmP.z, 0.62 * tmP.z - 0.36 * tmP.y) * 1.5), step(0.75, abs(normalize(vSurfaceNormal).${along}.x))); // across the end the rings curve
vec3 tmN = abs(normalize(vSurfaceNormal)); float tmArris = 1.0 - smoothstep(0.80, 0.97, max(tmN.x, max(tmN.y, tmN.z)));
diffuseColor.rgb *= wgTone(tmG, ${figure.toFixed(2)}, 0.34) * (1.0 + 0.36 * bwFbm3(vec3(tmP.x * 0.9, tmP.yz * 5.0)));
diffuseColor.rgb *= (1.0 + 0.34 * tmArris) * (1.0 - 0.80 * tmCheck(tmP));
${shade}`,
    relief: `vec3 q = p.${along}; return bwNoise(vec3(q.x * 5.5, tmV(q) * 8.0, 3.0)) * 0.0050 - tmCheck(q) * 0.0050 + wgTap(vec2(q.x * 0.8, tmV(q) + 0.07 * q.x)).r * 0.0016;`,
  });
  const beam = timber('hearth-beam', 'xyz'), post = timber('hearth-post', 'yxz');
  // Mantel: a hewn oak beam with adze marks, running grain, knots and drying checks.
  const hewn = patchSurface(new THREE.MeshStandardMaterial({ color: '#84664c', roughness: 0.72 }), {
    key: 'hearth-hewn', uniforms: { uWoodGrain: grain.uniform },
    fragmentHeader: `${GRAIN_TAP}
// Read a little sharper than the screen would ask for: the beam is what the eye rests on beside the fire.
vec4 hewnTap(vec2 at) { return texture2D(uWoodGrain, at / vec2(1.28, 0.32), -0.9); }
// Where branches left the trunk. x: how far the grain gives way, y: the heart of the knot, z: the dark ring round it.
vec3 hewnKnot(vec3 p) {
  float v = p.y - 0.9 * (p.z + 2.92); vec3 r = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    vec3 k = i == 0 ? vec3(-1.31, 2.625, 0.021) : i == 1 ? vec3(-0.33, 2.690, 0.017) : i == 2 ? vec3(0.71, 2.612, 0.024) : i == 3 ? vec3(1.60, 2.690, 0.016) : vec3(-0.86, 2.590, 0.010);
    vec2 d = vec2(p.x - k.x, v - k.y); float wide = length(d * vec2(0.34, 1.0)) / k.z, near = length(d * vec2(0.72, 1.0)) / k.z + 0.22 * bwNoise(vec3(d * 60.0, k.x));
    r.x -= 0.92 * d.y * exp(-0.16 * wide * wide); r.y = max(r.y, 1.0 - smoothstep(0.62, 0.86, near)); r.z = max(r.z, exp(-pow(abs((near - 0.92) / 0.20), 2.0)));
  }
  return r;
}
// The grain runs out a little along the beam, as it does in anything squared by eye.
vec2 hewnAt(vec3 p) { return vec2(p.x * 1.30 + 0.31, p.y - p.z * 0.9 + 0.075 * p.x + hewnKnot(p).x); }
// Every stroke of the adze scooped out a shallow hollow; low ridges are left standing between them.
float hewnStroke(vec3 p) { float v = p.y - p.z; return fract(p.x / 0.165 + 1.5 * bwNoise(vec3(p.x * 1.9, v * 7.0, 5.0)) + 1.6 * v) - 0.5; }
float hewnAdze(vec3 p) { float f = hewnStroke(p); return (0.25 - sqrt((0.25 - f * f) * (0.25 - f * f) + 0.0009)) * 0.026 + bwNoise(vec3(p.x * 9.0, (p.y - p.z) * 12.0, 3.0)) * 0.0024; }
float hewnCheck(vec3 p) { float n = bwNoise(vec3(p.x * 0.8, (p.y - p.z) * 11.0, 6.0)), w = 1.2 * fwidth(n); return (1.0 - smoothstep(0.0, 0.035 + w, abs(n))) * 0.035 / (0.035 + 0.6 * w) * smoothstep(-0.08, 0.22, bwNoise(vec3(p.x * 1.7, (p.y - p.z) * 3.0, 9.0))); }`,
    color: `
vec4 hwG = hewnTap(hewnAt(vSurface)), hwF = hewnTap(hewnAt(vSurface) * vec2(2.3, 2.9) + 0.37);
hwG.g = clamp(hwG.g + 0.42 * (hwF.g - 0.5), 0.0, 1.0); hwG.b = max(hwG.b, 0.75 * hwF.b); hwG.a = mix(hwG.a, hwF.a, 0.65);
float hwCheck = hewnCheck(vSurface);
float hwWorn = smoothstep(0.35, 0.95, length(vec2(normalize(vSurfaceNormal).y, 0.0)) * 0.6 + 0.6 * bwFbm3(vSurface * 3.0));
float hwDown = smoothstep(0.35, 0.90, -normalize(vSurfaceNormal).y); // seen from below the grain runs together
diffuseColor.rgb *= wgTone(hwG, mix(0.96, 0.62, hwDown), mix(0.80, 0.40, hwDown)) * (1.0 + 0.55 * (hwF.r - 0.55) + 0.45 * (hwG.r - 0.55)) * (1.0 + 0.13 * sin(6.2832 * hewnStroke(vSurface))) * (1.0 + 0.22 * bwFbm3(vec3(vSurface.x * 1.3, vSurface.yz * 6.0)));
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.42 + 0.01, 0.6 * hwWorn);
diffuseColor.rgb *= 1.0 - 0.82 * hwCheck;
vec3 hwKnot = hewnKnot(vSurface);
diffuseColor.rgb *= mix(vec3(1.0), vec3(0.46, 0.38, 0.33) * (1.0 + 0.5 * hwG.a), hwKnot.y) * (1.0 - 0.62 * hwKnot.z);
diffuseColor.rgb *= 1.0 + 0.55 * exp(-pow(abs((vSurface.y - 2.549) / 0.012), 2.0)) * smoothstep(0.30, 0.75, normalize(vSurfaceNormal).z) * (0.6 + 0.8 * bwNoise(vec3(vSurface.x * 6.0, 3.0, 8.0)));
// Years of smoke have browned the underside, most of all over the fire.
float hwUnder = smoothstep(0.35, 0.90, -normalize(vSurfaceNormal).y);
float hwSmoke = 0.66 - 0.30 * smoothstep(0.4, 1.8, abs(vSurface.x)) + 0.30 * bwNoise(vec3(vSurface.x * 1.4, vSurface.z * 13.0, 4.0)) + 0.16 * bwNoise(vec3(vSurface.x * 5.0, vSurface.z * 46.0, 9.0));
diffuseColor.rgb *= 1.0 - hwUnder * clamp(hwSmoke, 0.0, 0.92);
diffuseColor.rgb *= 1.0 - 0.72 * smoothstep(0.15, 0.80, -normalize(vSurfaceNormal).y) * exp(-pow(max(abs(abs(vSurface.x) - 1.55) - 0.045, 0.0) / 0.055, 2.0));`,
    relief: 'return 0.72 * hewnAdze(p) - hewnCheck(p) * 0.004 + wgTap(hewnAt(p)).r * 0.0022;',
  });
  { // Waxed boards give the fire back as a broad, broken sheen, strongest where they are seen most flatly.
    const compile = floor.onBeforeCompile, key = floor.customProgramCacheKey.bind(floor);
    floor.onBeforeCompile = (shader, renderer) => {
      compile.call(floor, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{ vec3 flBack = reflect(normalize(vSurfaceWorld - cameraPosition), vec3(0.0, 1.0, 0.0));
  vec3 flHit = vSurfaceWorld + flBack * max((-3.4 - vSurfaceWorld.z) / min(flBack.z, -0.05), 0.0);
  float flSeen = exp(-pow(abs(flHit.x / 2.3), 2.0) - pow(abs((flHit.y - 0.7) / 1.1), 2.0)), flFlat = 0.10 + 0.90 * pow(1.0 - clamp(flBack.y, 0.0, 1.0), 3.0);
  totalEmissiveRadiance += (0.35 * diffuseColor.rgb + vec3(0.030)) * vec3(1.0, 0.44, 0.15) * 0.85 * flSeen * flFlat * (0.20 + 0.90 * wgSeam) * (1.0 - 0.45 * wgWear) * (0.45 + 0.85 * wgG.a) * (1.0 - 0.7 * wgG.b); }`);
    };
    floor.customProgramCacheKey = () => `${key()}|sheen`;
  }
  const oak = createGrainWood(grain, '#553a27', { key: 'hearth-oak', axis: 'x', figure: 0.75, varnish: 0.3, roughness: 0.56 });
  const oakAlongZ = createGrainWood(grain, '#553a27', { key: 'hearth-oak-z', axis: 'z', figure: 0.75, varnish: 0.3, roughness: 0.56 });
  const shelfSide = createGrainWood(grain, '#845c41', { key: 'hearth-shelf-side', axis: 'y', figure: 0.75, varnish: 0.4, roughness: 0.5 });
  const shelfOak = createGrainWood(grain, '#845c41', { key: 'hearth-shelf-oak', axis: 'x', figure: 0.75, varnish: 0.4, roughness: 0.5 });
  const turned = createWoodMaterial('#8f6242', { key: 'hearth-turned', axis: 'y', objectSpace: true, rings: 40, figure: 0.6, varnish: 0.45, roughness: 0.5 });
  // One slab of oiled walnut: uneven grain, no two bands alike.
  const mugAt = { value: new THREE.Vector2(1, 0) }, tableAt = { value: new THREE.Vector2(1, 0) }, bookAt = { value: new THREE.Vector3(1, 0, 0) }, boardsTurn = { value: new THREE.Vector2(1, 0) };
  const tabletop = patchSurface(new THREE.MeshPhysicalMaterial({ color: '#b27e57', roughness: 0.52, clearcoat: 0.32, clearcoatRoughness: 0.38 }), {
    key: 'hearth-tabletop', objectSpace: true, uniforms: { uWoodGrain: grain.uniform, uMug: mugAt, uTable: tableAt, uBook: bookAt, uBoards: boardsTurn }, fragmentHeader: `${GRAIN_TAP}
uniform vec2 uBoards; // cosine and sine of the angle the boards lie at
// Boards glued edge to edge, let into a solid lipping whose grain runs round with it.
const float TT_BOARD = 0.215, TT_RIM = 0.462;
vec2 ttPlace(vec3 p) { float board = floor((p.z + 0.62) / TT_BOARD); return vec2(p.x + 0.47 * board, p.z + 0.171 * board * board) * 1.05; }
vec2 ttRound(vec3 p) { return vec2(abs(atan(p.z, p.x)) * 0.5, 0.11 + 0.6 * (min(length(p.xz), 0.505) + 0.655 - p.y)); }
// Rings: how much late wood lies here, at so many years from the pith and so many years to the pixel.
float ttGrowth(float years, float px, float mine) {
  years += 0.9 * bwNoise(vec3(years * 0.31, mine, 3.0));
  float turn = fract(years), wood = smoothstep(0.22, 0.88, turn) * (1.0 - smoothstep(1.0 - clamp(px, 0.08, 0.5), 1.0, turn)) * (0.55 + 0.75 * bwHash1(vec3(floor(years), mine, 6.0)));
  return mix(0.36, wood, bwResolve(px * 0.95));
}
uniform vec2 uMug, uTable; uniform vec3 uBook;
float ttBook(vec2 at) { at -= uBook.xy; vec2 q = abs(vec2(cos(uBook.z) * at.x - sin(uBook.z) * at.y, sin(uBook.z) * at.x + cos(uBook.z) * at.y)) - vec2(0.114, 0.157); return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }`,
    color: `
vec3 ttP = vec3(uBoards.x * vSurface.x - uBoards.y * vSurface.z, vSurface.y, uBoards.y * vSurface.x + uBoards.x * vSurface.z);
float ttPixel = max(sqrt(length(dFdx(ttP)) * length(dFdy(ttP))) * 1.15, 1e-5);
float ttAcrossPx = length(vec2(dFdx(ttP.z), dFdy(ttP.z))), ttRing = length(ttP.xz) - TT_RIM, ttRingPx = length(vec2(dFdx(ttRing), dFdy(ttRing))), ttLip = clamp(ttRing / max(ttRingPx, 1e-5) + 0.5, 0.0, 1.0), ttCell = floor((ttP.z + 0.62) / TT_BOARD), ttTone = mix(bwHash1(vec3(ttCell, 4.0, 2.0)), 0.30, ttLip);
// Growth rings as a saw lays them open: long lines, closing in arches where the board passes the heart of the tree.
float ttMine = bwHash1(vec3(ttCell, 9.0, 1.0)), ttDeep = bwHash1(vec3(ttCell, 2.0, 8.0));
vec2 ttAt = vec2((ttP.x + 0.31 * (ttMine - 0.5)) * (ttDeep > 0.5 ? 1.0 : -1.0), (fract((ttP.z + 0.62) / TT_BOARD) - 0.5) * TT_BOARD - 0.13 * (ttMine - 0.5));
ttAt.y += 0.0120 * bwNoise(vec3(ttAt * vec2(1.7, 6.0), ttCell * 3.0)) + 0.0024 * bwNoise(vec3(ttAt * vec2(5.0, 36.0), ttCell * 5.0)) + 0.0005 * bwNoise(vec3(ttAt * vec2(26.0, 190.0), ttCell));
vec2 ttWay = ttP.xz / max(length(ttP.xz), 1e-4);
float ttRound1 = (ttRing + 1.4 * (0.655 - ttP.y) + 0.0040 * bwNoise(vec3(ttWay * 2.3, 5.0)) + 0.0012 * bwNoise(vec3(ttWay * 9.0, 8.0))) / 0.0062;
// Measured from the plank itself: across a joint the count of rings jumps, and pixels there would break into dots. So would any mean of two counts.
vec2 ttDown = vec2(0.085 * (0.046 + 0.085 * ttAt.x) * (ttDeep > 0.5 ? 1.0 : -1.0), ttAt.y) / max(length(vec2(ttAt.y, 0.046 + 0.085 * ttAt.x)), 1e-4);
float ttYearPx = length(vec2(dot(ttDown, dFdx(ttP.xz)), dot(ttDown, dFdy(ttP.xz)))) / 0.0068, ttRoundPx = length(vec2(dFdx(ttRound1), dFdy(ttRound1)));
float ttSeam = smoothstep(0.4, 1.9, abs(fract((ttP.z + 0.62) / TT_BOARD + 0.5) - 0.5) * TT_BOARD / max(ttAcrossPx, 1e-6));
float ttWood = mix(mix(0.36, ttGrowth(length(vec2(ttAt.y, 0.046 + 0.085 * ttAt.x)) / 0.0068, ttYearPx, ttCell), ttSeam), ttGrowth(ttRound1, ttRoundPx, 31.0), ttLip);
ttTone = mix(0.5, ttTone, max(ttLip, ttSeam));
vec4 ttG = mix(wgTap(ttPlace(ttP), ttP.xz * 1.05), wgTap(ttRound(ttP), vec2(0.23, 0.6) * ttP.xz), ttLip);
// Two boards share the pixels of a joint: no single reading of the grain is right there.
ttG = mix(vec4(0.5, 0.40, 0.08, 0.5), ttG, max(ttLip, ttSeam));
// A joint is a line of its own width, never one thinner than the pixels it crosses.
float ttJoin = (1.0 - ttLip) * (1.0 - smoothstep(0.0004, 0.0009 + 1.3 * ttAcrossPx, abs(fract((ttP.z + 0.62) / TT_BOARD + 0.5) - 0.5) * TT_BOARD)) * min(1.0, 0.0016 / ttAcrossPx);
ttJoin = max(ttJoin, (1.0 - smoothstep(0.0005, 0.0010 + 1.3 * ttRingPx, abs(ttRing))) * min(1.0, 0.0013 / ttRingPx));
float ttSide = 1.0 - smoothstep(0.62, 0.985, abs(normalize(vSurfaceNormal).y));
// Rings, then fibres, then open pores rubbed full of wax: broad figure first, fine grain only up close.
float ttClose = 1.0 - smoothstep(0.0013, 0.0022, ttPixel);
float ttLate = mix(ttWood, ttG.g, 0.22), ttFibre = ttG.a - 0.5, ttPore = mix(0.15, 0.42, ttClose) * ttG.b * mix(1.0, 0.45, ttLip), ttFigure = bwNoise(vec3(ttP.x * 16.0, ttP.z * 5.0, 23.0)) * bwFbm3(vec3(ttP.xz * 3.0, 29.0));
// Good years and lean ones: here the rings stand out, there they all but close.
float ttFaint = smoothstep(-0.30, 0.34, bwNoise(vec3(ttAt * vec2(1.6, 11.0), 37.0 + ttCell)));
ttLate = mix(ttLate, 0.36, mix(0.50 * (1.0 - ttFaint), 0.46, ttLip));
diffuseColor.rgb *= wgTone(vec4(ttG.r, ttLate, ttPore, ttG.a), 0.74, mix(0.11, 0.07, ttLip)) * (0.84 + 0.32 * ttTone) * (1.0 + 0.22 * ttFigure) * (1.0 + 0.24 * bwFbm3(vec3(ttP.x * 1.2, ttP.z * 5.0, 3.0)));
diffuseColor.rgb *= 1.0 - 0.70 * ttJoin;
// Soft contact under the saucer: the low fire grazes this top too flatly for a shadow map.
// The mug stands before the fire: its soft shadow falls toward the viewer.
vec2 ttAway = normalize(uMug - vec2(0.0, -3.3)), ttFrom = vSurfaceWorld.xz - uMug;
float ttAlong = dot(ttFrom, ttAway), ttAcross = abs(dot(ttFrom, vec2(-ttAway.y, ttAway.x)));
float ttShade = 1.0 - 0.62 * smoothstep(-0.05, 0.08, ttAlong) * (1.0 - smoothstep(0.12, 0.52, ttAlong)) * (1.0 - smoothstep(0.075 + 0.05 * ttAlong, 0.125 + 0.32 * max(ttAlong, 0.0), ttAcross));
// The board's own edge turns out of the light little by little, as it would before a broad fire.
ttShade *= 1.0 - 0.42 * smoothstep(-0.26, 0.42, dot(vSurfaceWorld.xz - uTable, normalize(uTable - vec2(0.0, -3.3))));
diffuseColor.rgb *= mix(1.0, ttShade, 0.80);
vec2 ttLee = normalize(uBook.xy - vec2(0.0, -3.3));
float ttUnder = max(0.86 * exp(-max(ttBook(vSurfaceWorld.xz), 0.0) / 0.010), 0.72 * (1.0 - smoothstep(-0.02, 0.085, ttBook(vSurfaceWorld.xz - 0.052 * ttLee))));
diffuseColor.rgb *= 1.0 - ttUnder * step(0.62, ttP.y);
diffuseColor.rgb *= 1.0 - 0.58 * step(0.62, ttP.y) * (1.0 - smoothstep(0.118, 0.205, length(vSurfaceWorld.xz - uMug)));`,
    roughness: 'roughnessFactor = clamp(roughnessFactor + 0.08 * ttLate + 0.05 * ttFibre - 0.12 * ttFigure + 0.16 * bwFbm3(ttP * 5.0) + 0.3 * ttPore + ttClose * 0.06, 0.2, 1.0);',
    lights: 'float ttSheen = mix(0.60, 0.36, ttClose) * ttShade * mix(1.04, 0.80, clamp(ttLate + 0.8 * ttPore, 0.0, 1.0)); material.specularColor *= ttSheen; material.specularF90 *= ttSheen; material.clearcoat *= ttSheen;',
  });
  // Two stretches of light find the relief of the breast: the string of bulbs along the
  // mantel, close under the upper stones, and the glow thrown back off the hearth and the rug.
  const relief = createStoneRelief([
    { from: new THREE.Vector3(-1.75, 2.86, BREAST.front + 0.40), to: new THREE.Vector3(1.75, 2.86, BREAST.front + 0.40) },
    { from: new THREE.Vector3(-0.75, 0.42, BREAST.front + 0.85), to: new THREE.Vector3(0.75, 0.42, BREAST.front + 0.85) },
  ]);
  // Lime plaster laid on by hand: the flats of the trowel at arm's length, the grain of the sand up close.
  for (const [wall, plane, tilt] of [[plaster, 'xy', 'vec3(lwG, 0.0)'], [sidePlaster, 'zy', 'vec3(0.0, lwG.yx)']] as const) {
    const compile = wall.onBeforeCompile, key = wall.customProgramCacheKey.bind(wall);
    wall.onBeforeCompile = (shader, renderer) => {
      compile.call(wall, shader, renderer);
      shader.uniforms.uStoneTile = relief.uniforms.uStoneTile;
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
uniform sampler2D uStoneTile;
vec2 lwHash(vec2 c) { return fract(sin(vec2(dot(c, vec2(127.1, 311.7)), dot(c, vec2(269.5, 183.3)))) * 43758.5453); }
// Passes of the trowel lie over one another in soft, slightly bowed swathes: here a touch paler, there leaning into the light.
// x: tone, yz: how the plaster leans. The swathes are blended, so none of them draws an edge.
vec3 lwTrowel(vec2 at) {
  vec4 sum = vec4(0.0); vec2 cell = floor(at);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 c = cell + vec2(float(i), float(j)), r = lwHash(c), r2 = lwHash(c + 17.0); float turn = (r2.x - 0.5) * 2.2 + 0.35, cs = cos(turn), sn = sin(turn);
    vec2 d = at - c - 0.5 - 0.7 * (r - 0.5), q = vec2(cs * d.x + sn * d.y, cs * d.y - sn * d.x); q.y += 0.30 * q.x * q.x * (r.y > 0.5 ? 1.0 : -1.0);
    float held = max(1.0 - abs(q.y) / (0.40 + 0.16 * r.x), 0.0) * max(1.0 - abs(q.x) / 1.05, 0.0); held = pow(held, 1.6) * (0.35 + r2.y);
    sum += held * vec4(r.x, vec2(-sn, cs) * q.y * 3.0, 1.0);
  }
  return vec3(mix(0.5, sum.x / max(sum.w, 1e-4), min(sum.w * 6.0, 1.0)), sum.yz / max(sum.w, 0.05));
}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
// Two readings turned against each other, so no repeat shows.
const mat2 lwTurn = mat2(0.819, 0.574, -0.574, 0.819), lwBack = mat2(0.951, -0.309, 0.309, 0.951);
vec4 lwBroad = texture2D(uStoneTile, lwBack * vSurface.${plane} / vec2(2.9, 2.2) + 0.2, 4.0), lwSand = texture2D(uStoneTile, lwTurn * vSurface.${plane} / 0.83);
vec2 lwG = 0.060 * ((lwBroad.xy * 2.0 - 1.0) * lwBack) + 0.115 * ((lwSand.xy * 2.0 - 1.0) * lwTurn);
vec2 lwAt = vSurface.${plane} * vec2(2.5, 2.9); vec3 lwSwathe = lwTrowel(lwAt);
lwG += 0.075 * lwSwathe.yz;
normal = normalize(normal - (viewMatrix * vec4(${tilt}, 0.0)).xyz);
diffuseColor.rgb *= (0.90 + 0.20 * lwSwathe.x) * (0.97 + 0.06 * lwBroad.a) * (0.96 + 0.08 * lwSand.a) * mix(0.95, 1.01, smoothstep(0.1, 0.6, lwSand.z));`);
    };
    wall.customProgramCacheKey = () => `${key()}|lime`;
  }
  // How far a point lies outside the opening.
  const beyondArch = `(vStWorld.y > ${OPENING.spring.toFixed(2)} ? length((vStWorld.xy - vec2(0.0, ${OPENING.spring.toFixed(2)})) / vec2(${OPENING.rx.toFixed(2)}, ${OPENING.ry.toFixed(2)})) - 1.0 : abs(vStWorld.x) - ${OPENING.rx.toFixed(2)})`;
  const masonry = relief.material({ key: 'hearth-masonry', relief: 0.80, gain: 'mix(1.0, 1.45, step(2.64, vStWorld.y))', seeded: true, bed: BREAST.front - 0.036, receding: 1.9, worn: 0.50, zoom: 'mix(0.62, 1.20, fract(vStSeed.x * 13.7 + vStSeed.y * 5.3)) * mix(1.0, 0.90, step(2.64, vStWorld.y))', open: `1.0 - smoothstep(0.05, 0.10, ${beyondArch}) + smoothstep(1.82, 1.85, abs(vStWorld.x))`, tint: `// Above the mantel the light is soft and comes from many small bulbs: a little less grit.
float msUp = smoothstep(2.62, 2.92, vStWorld.y); stTint = mix(stTint, vec3(1.0), 0.12 * msUp) * mix(vec3(1.0), vec3(0.91, 0.88, 0.78), msUp) * (1.0 - 0.30 * smoothstep(3.10, 3.75, vStWorld.y)); // the bulbs lie along the mantel: their light thins out toward the beams
// The jambs stand in raking firelight that shows every pit by itself: their hollows need no more dirt than that.
float msJamb = 1.0 - smoothstep(1.35, 1.95, vStWorld.y);
stTint /= mix(1.0, mix(0.525, 1.0, smoothstep(0.02, 0.50, stDetail.x)), 0.55 * msJamb);
float msReveal = (1.0 - smoothstep(0.35, 0.85, abs(stFace.z))) * (1.0 - smoothstep(0.03, 0.10, ${beyondArch}));
// The faces turned to the fire take its light squarely, which flattens them: what falls aslant from the heart of it still finds the near lip of every chip.
vec3 msSlope = stShare.x * vec3(0.0, stX.y, stX.x) + stShare.y * vec3(stY.x, 0.0, stY.y) + stShare.z * vec3(stZ.xy, 0.0), msFire = normalize(vec3(-0.45 * vStWorld.x, 0.62 - vStWorld.y, -0.34));
stTint *= mix(1.0, 0.70 + 0.52 * stDetail.y, 0.8 * msReveal * (1.0 - msJamb)); // worn round, but still the same stone
stTint *= mix(1.0, (0.92 - 0.95 * stRough * clamp(dot(msSlope, msFire), -0.75, 0.80)) * mix(mix(0.62, 0.66, msJamb), 1.0, smoothstep(0.06, 0.60, stDetail.x)), msReveal);
// The piers face the room with their backs to the fire.
stTint *= 1.0 - 0.45 * smoothstep(0.6, 0.95, stFace.z) * (1.0 - smoothstep(1.2, 1.9, vStWorld.y));`, torn: [0.52, 0.95] });
  masonry.color.setScalar(0.74);
  const mortar = relief.material({ key: 'hearth-mortar', scale: 0.42, relief: 0.8, roughness: 0.96, tint: `// Where it turns into the opening it lies in the shade of the stones either side.
float mrOut = ${beyondArch};
stTint *= 0.72 + 0.62 * stLarge(vStWorld.xy * 5.0 + 0.3); // laid by hand, here proud and pale, there sunk back
stTint *= mix(0.22, 1.12, smoothstep(0.02, 0.16, mrOut)) * (1.0 - 0.30 * smoothstep(2.62, 2.80, vStWorld.y));` });
  mortar.color.set('#7d705f');
  // Heavy flags, rubbed by feet and logs; ash and cinder dust spill from the bed and thin out over them.
  // Under the fire the light falls steeply and flattens the stone, at the sides it rakes: the relief evens that out.
  const hearthStone = relief.material({ key: 'hearth-flags', seeded: true, measured: false, scale: 1.0, relief: 0.84, gain: 'mix(1.40, 0.84, smoothstep(0.20, 0.85, abs(vStWorld.x)))', worn: 0.24, torn: [0.52, 0.72], roughness: 0.88, tint: `
// The rock lies smooth in one place and pitted in the next: two readings of it together, and no slab changes its nature halfway.
vec4 hsOther = stTap(vStWorld.xz + vec2(1.37, 0.81)); float hsWas = stDetail.x;
stY = vec4(0.76 * (stY.xy + hsOther.xy), clamp(0.5 + 0.76 * (stY.zw + hsOther.zw - 1.0), 0.0, 1.0));
stDetail = mix(stDetail, vec2(mix(0.5, stY.z, stRough), stY.w), stShare.y);
stTint *= mix(0.70, 1.0, smoothstep(0.02, 0.50, stDetail.x)) / mix(0.772, 1.0, smoothstep(0.02, 0.50, hsWas));
float hsBroad = stLarge(vStWorld.xz * vec2(0.55, 0.40)) - 0.5, hsMid = stLarge(vStWorld.xz * vec2(2.1, 1.5) + 0.4) - 0.5, hsTop = smoothstep(0.5, 0.8, stFace.y);
stTint *= mix(vec3(0.90, 0.87, 0.80), vec3(1.14, 1.05, 0.92), smoothstep(-0.22, 0.22, hsBroad)) * (1.0 + 0.34 * hsMid);
float hsSpill = hsTop * (1.0 - smoothstep(0.40, 0.92, abs(vStWorld.x) + 0.5 * hsBroad)) * (1.0 - smoothstep(-3.05, -2.50, vStWorld.z + 0.6 * hsBroad + 0.5 * hsMid));
stTint = mix(stTint, vec3(0.40, 0.40, 0.42) * (0.55 + 0.7 * stDetail.y + 0.5 * stDetail.x), 0.60 * hsSpill);
float hsNear = hsTop * exp(-pow(abs(vStWorld.x / 0.95), 2.0)) * (1.0 - smoothstep(-3.16, -2.62, vStWorld.z + 0.5 * hsBroad));
stTint *= 1.0 - hsNear * (0.22 + 0.36 * smoothstep(-0.05, 0.20, hsMid + 0.4 * hsBroad));
stTint *= 1.0 + 0.30 * (1.0 - smoothstep(0.80, 0.985, max(abs(stFace.y), abs(stFace.z)))) * (0.6 + 1.6 * max(hsMid, 0.0));
// The heap of coals and the andirons stand between the fire and the stone: their shade falls toward the room.
float hsX = abs(vStWorld.x), hsRagged = stLarge(vStWorld.xz * vec2(3.4, 2.0) + 0.7) - 0.5;
float hsHeap = 0.70 * (1.0 - smoothstep(-0.02, 0.17, vStWorld.z + 3.055 + 0.45 * hsX * hsX + 0.16 * hsRagged)) * (1.0 - smoothstep(0.62, 0.86, hsX));
vec2 hsPost = vec2(hsX - 0.6, vStWorld.z + 3.24); float hsAway = dot(hsPost, vec2(0.80, 0.60)), hsAside = dot(hsPost, vec2(0.60, -0.80)) / (0.036 + 0.085 * max(hsAway, 0.0));
float hsIron = 0.66 * exp(-hsAside * hsAside) * smoothstep(-0.02, 0.03, hsAway) * exp(-max(hsAway, 0.0) / 0.55);
stTint *= 1.0 - hsTop * max(hsHeap, hsIron);` });
  hearthStone.color.set('#6c655c');
  const ashFloor = relief.material({ key: 'hearth-ash', measured: false, receding: 1.15, scale: 0.62, relief: 0.50, worn: 0.75, roughness: 0.97, tint: 'float asDrift = stLarge(vStWorld.xz * vec2(1.5, 0.6)) - 0.5, asRow = floor(vStWorld.z / 0.115); vec2 asIn = vec2(fract(vStWorld.x / 0.23 + 0.5 * mod(asRow, 2.0)), fract(vStWorld.z / 0.115)), asEdge = min(asIn, 1.0 - asIn) * vec2(0.23, 0.115), asPx = fwidth(vStWorld.xz); float asJoint = 1.0 - min(smoothstep(0.001, 0.004 + asPx.x, asEdge.x), smoothstep(0.001, 0.004 + asPx.y, asEdge.y)); stTint *= mix(vec3(0.80, 0.60, 0.50) * (1.0 - 0.62 * asJoint), vec3(1.42, 1.40, 1.36), smoothstep(-0.10, 0.10, asDrift + 0.5 * (stDetail.y - 0.5))) * vec3(0.94, 1.0, 1.06); vec2 asGrit = texture2D(uStoneTile, vStWorld.xz * vec2(5.3, 4.7)).ba; stTint *= (0.62 + 0.76 * asGrit.x) * (0.80 + 0.40 * asGrit.y) * mix(1.0, 0.62, smoothstep(0.10, 0.30, stLarge(vStWorld.zx * 0.7) - 0.45));' });
  ashFloor.color.set('#575450');
  const firebrick = relief.material({ key: 'hearth-firebrick', seeded: true, receding: 1.55, zoom: 'mix(0.72, 1.45, fract(vStSeed.x * 11.3 + vStSeed.y * 6.1))', measured: false, scale: 0.42, relief: 0.80, gain: 'mix(1.0, 1.7, smoothstep(0.3, 0.8, abs(stFace.x))) * mix(0.46, 1.25, smoothstep(0.15, 0.95, fract(vStSeed.x * 7.7 + vStSeed.y * 13.1)))', worn: 0.5, torn: [0.50, 0.96], roughness: 0.95, tint: `
float fbBroad = stLarge(vStWorld.xy * 0.42 + vStWorld.z * 0.3), fbFine = stLarge(vStWorld.xy * vec2(1.5, 0.62) + 0.3);
stTint = mix(vec3(1.0), stTint, 0.85) * (0.84 + 0.32 * fbFine);
// The fire faces the side walls squarely; what little falls from below still finds the lower lip of every chip.
stTint *= 1.0 + 0.62 * smoothstep(0.3, 0.8, abs(stFace.x)) * stRough * clamp(stX.y, -1.0, 1.0);
// On the back wall every joint is raked out, and each brick shades the one over it.
float fbBack = 1.0 - smoothstep(0.02, 0.10, abs(vStWorld.z + 3.96)); stTint *= mix(1.0, mix(0.34, 1.0, smoothstep(-0.0170, -0.0045, vStWorld.z + 3.96)) * clamp(1.0 - 1.1 * stFace.y, 0.55, 1.45), fbBack);
// Smoke has climbed the back wall in the same place for years, in tongues; below it the fire keeps the brick clean.
float fbPlume = exp(-pow(abs(vStWorld.x * 1.55 + 1.3 * (fbBroad - 0.5)), 2.0)) * smoothstep(0.75, 1.75, vStWorld.y + 1.1 * (fbFine - 0.5));
float fbSoot = max(smoothstep(0.62, 1.90, vStWorld.y + 0.9 * (fbBroad - 0.5)) * 0.84, 0.86 * fbPlume);
stTint = mix(stTint, vec3(0.085, 0.092, 0.108) * (0.7 + 0.6 * stDetail.y), clamp(fbSoot + 0.45 * smoothstep(0.55, 0.80, fbBroad), 0.0, 0.93));
vec2 fbHeart = (vStWorld.xy - vec2(0.0, 0.80)) * vec2(1.25, 0.78);
stTint *= 0.66 + 0.80 * exp(-dot(fbHeart, fbHeart) * 1.7);
// The cheeks take the fire squarely, all the more where they come forward past the soot.
stTint *= 1.0 + 0.95 * smoothstep(0.3, 0.8, abs(stFace.x)) * (1.0 - smoothstep(0.85, 1.75, vStWorld.y)) * smoothstep(-3.98, -3.62, vStWorld.z);
// The corners of the box gather shade from both walls.
stTint *= 1.0 - 0.58 * exp(-(max(0.0, vStWorld.z + 3.96) + max(0.0, 0.98 - abs(vStWorld.x))) / 0.075);` });
  const brickTint = (tone: number, fired: number) => { const c = new THREE.Color('#58392b'), k = fired > 0.84 ? 0.66 : 1; return c.setRGB(c.r * THREE.MathUtils.lerp(0.54, 1.42, tone) * k, c.g * THREE.MathUtils.lerp(0.50, 1.36, tone) * (0.86 + 0.34 * ((tone * 7.3) % 1)) * k, c.b * THREE.MathUtils.lerp(0.56, 1.22, tone) * (0.80 + 0.50 * ((tone * 11.9) % 1)) * k); };
  const ironwork = (color: string, roughness: number, metalness = 0.62, rim = 0) => patchSurface(new THREE.MeshStandardMaterial({ color, metalness, roughness }), {
    key: rim ? 'hearth-iron-lit' : 'hearth-iron',
    emissive: rim ? `totalEmissiveRadiance += vec3(1.0, 0.43, 0.14) * ${rim.toFixed(3)} * smoothstep(0.10, 0.95, (vec4(normal, 0.0) * viewMatrix).x);` : undefined, // the fire along one side
    color: 'float irN = bwFbm3(vSurfaceWorld * 9.0); diffuseColor.rgb *= 0.8 + 0.35 * irN; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.07, 0.03), smoothstep(0.25, 0.6, irN) * 0.35);',
    roughness: 'roughnessFactor = clamp(roughnessFactor + 0.25 * irN, 0.2, 1.0);',
    height: 'irN * 0.0006',
  });
  const iron = ironwork('#2a2622', 0.50), toolIron = ironwork('#4c433b', 0.38, 0.55, 0.075);
  const brass = patchSurface(new THREE.MeshStandardMaterial({ color: '#b48a52', metalness: 1, roughness: 0.3 }), {
    key: 'hearth-brass',
    color: 'float brN = bwFbm3(vSurfaceWorld * 14.0); diffuseColor.rgb *= 0.78 + 0.3 * brN;',
    roughness: 'roughnessFactor = clamp(roughnessFactor + 0.2 * brN, 0.12, 1.0);',
  });
  // Pouf: oiled leather over wool, piped along the seams.
  const leather = patchSurface(new THREE.MeshPhysicalMaterial({ color: '#9b7252', roughness: 0.56, clearcoat: 0.05, clearcoatRoughness: 0.5 }), {
    key: 'hearth-leather', objectSpace: true,
    // Rubbed paler where the gores swell, dark along the seams; a fine pebbled grain.
    color: `
float lePixel = length(fwidth(vSurface)), leSwell = abs(sin(atan(vSurface.z, vSurface.x) * 6.0));
float leWorn = smoothstep(0.25, 0.95, leSwell) * smoothstep(-0.10, 0.45, bwFbm3(vSurface * 6.0) + 0.35 * normalize(vSurfaceNormal).y);
float leGrain = bwSeen(vSurface * 170.0, bwResolve(lePixel * 170.0));
diffuseColor.rgb *= (0.74 + 0.26 * smoothstep(0.02, 0.30, leSwell)) * (1.0 + 0.55 * leWorn + 0.16 * leGrain + 0.16 * bwNoise(vSurface * 17.0));`,
    roughness: 'roughnessFactor = clamp(roughnessFactor + 0.10 * leGrain - 0.10 * leWorn + 0.12 * bwNoise(vSurface * 9.0), 0.25, 1.0);',
    relief: 'return bwNoise(p * 170.0) * 0.00030 + bwNoise(BW_ROT * p * 34.0) * 0.0008 + abs(bwNoise(vec3(p.x * 9.0, p.y * 26.0, p.z * 9.0))) * 0.0030;',
  });
  const piping = new THREE.MeshStandardMaterial({ color: '#8a6748', roughness: 0.7 });
  // Hand-knotted wool: rosettes on a lattice of vines, inside a running-leaf border.
  const rug = createFabricMaterial('#7b3326', {
    key: 'hearth-rug', weave: 'plain', threads: [240, 240], heather: 1, threadContrast: 0.9, fuzz: 1, depth: 0.0016, sheen: 0.42, sheenColor: '#d79a78', roughness: 0.97, lift: '0.0046 * rugLift + 0.0012 * rugNap',
    patternHeader: `
float rugLift = 0.0, rugNap = 0.0; // what stands proud of the ground, and the lie of the wool
const vec3 RUG_MADDER = vec3(0.240, 0.066, 0.044), RUG_WINE = vec3(0.175, 0.032, 0.028), RUG_NAVY = vec3(0.030, 0.050, 0.085);
const vec3 RUG_IVORY = vec3(0.450, 0.355, 0.235), RUG_GOLD = vec3(0.480, 0.265, 0.090), RUG_SAGE = vec3(0.125, 0.165, 0.110);
float rugFill(float d, float w) { return 1.0 - smoothstep(-w, w, d); }
vec3 rugFlower(vec3 base, vec2 p, float size, float w, vec3 outer, vec3 inner) {
  float r = length(p) / size, a = atan(p.y, p.x); w /= size;
  float petals = 0.74 + 0.20 * cos(a * 8.0), ring = 0.47 + 0.09 * cos(a * 8.0 + 3.14159);
  base = mix(base, RUG_WINE, rugFill(r - petals - 0.12, w));
  base = mix(base, outer, rugFill(r - petals, w)); rugLift = max(rugLift, rugFill(r - petals, 2.4 * w));
  base = mix(base, inner, rugFill(r - ring, w));
  base = mix(base, RUG_IVORY, rugFill(r - 0.22 - 0.03 * cos(a * 4.0), w));
  return mix(base, RUG_MADDER, rugFill(r - 0.11, w));
}
float rugLeaf(vec2 p, vec2 at, float angle, float size) {
  p -= at; float c = cos(angle), s = sin(angle); p = vec2(c * p.x + s * p.y, c * p.y - s * p.x) / size;
  return (abs(p.y) - 0.34 * (1.0 - p.x * p.x)) * size;
}`,
    pattern: `
{
  vec2 rp = fbUv, size = vec2(3.6, 3.8);
  // Pile lies toward the viewer: seen this flatly, only its fine strokes along the nap can be told apart.
  vec2 pxX = dFdx(fbUv), pxY = dFdy(fbUv); float pxArea = sqrt(abs(pxX.x * pxY.y - pxX.y * pxY.x)); // the same at the sides, where the view shears it
  float pile = 0.45 * bwSeen(vec3(fbUv * vec2(74.0, 42.0), 23.0), bwResolve(pxArea * 55.0)) + 0.50 * bwSeen(vec3(fbUv * vec2(160.0, 98.0), 27.0), bwResolve(pxArea * 125.0));
  rp.y += 0.0020 * pile; // so every edge of the drawing is broken by the same fibres
  // Knots are not perfectly even: the drawing wavers by a few millimetres.
  float rgFine = bwResolve(pxArea * 44.0);
  rp += 0.007 * vec2(bwNoise(vec3(fbUv * 7.0, 1.0)), bwNoise(vec3(fbUv * 7.0, 2.0))) + 0.0014 * vec2(bwSeen(vec3(fbUv * 37.0, 1.0), rgFine), bwSeen(vec3(fbUv * 37.0, 2.0), rgFine)) + 0.0004 * vec2(bwSeen(vec3(fbUv * 120.0, 3.0), rgFine), bwSeen(vec3(fbUv * 120.0, 4.0), rgFine));
  float w = max(0.0056, 0.95 * max(fwidth(fbUv.x), fwidth(fbUv.y)));
  vec2 inset = min(rp, size - rp);
  float border = min(inset.x, inset.y);
  fbBase = mix(RUG_MADDER, RUG_WINE * 1.5, 0.22);
  vec2 g = (rp - size * 0.5) / 0.62;
  g.x += 0.5 * mod(floor(g.y + 0.5), 2.0);
  vec2 cell = (fract(g + 0.5) - 0.5) * 0.62, id = floor(g + 0.5);
  // Vines run diagonally from flower to flower with a leaf either side.
  vec2 d = abs(cell);
  float vine = abs(d.y - d.x * 2.0 + 0.018 * sin(d.x * 60.0)) * 0.447;
  fbBase = mix(fbBase, RUG_GOLD, rugFill(vine - 0.0055, w) * 0.85); rugLift = 0.8 * rugFill(vine - 0.0055, 2.0 * w);
  float leaves = min(rugLeaf(d, vec2(0.112, 0.176), 0.55, 0.040), rugLeaf(d, vec2(0.092, 0.236), 1.65, 0.040));
  fbBase = mix(fbBase, RUG_SAGE, rugFill(leaves, w)); rugLift = max(rugLift, 0.8 * rugFill(leaves, 2.4 * w));
  float kind = mod(id.x + id.y * 2.0, 3.0);
  // Only whole flowers: none is cut by the border.
  vec2 at = rp - cell, room = min(at, size - at);
  if (min(room.x, room.y) > 0.485) fbBase = rugFlower(fbBase, cell, 0.150, w, kind < 0.5 ? RUG_NAVY : kind < 1.5 ? RUG_IVORY : RUG_GOLD, kind < 0.5 ? RUG_GOLD : RUG_NAVY);
  if (border > 0.34) fbBase = rugFlower(fbBase, vec2(0.31 - d.x, d.y), 0.052, w, RUG_IVORY, RUG_GOLD);
  // Borders, from the field outward.
  vec3 edge = RUG_NAVY; rugLift *= smoothstep(0.330 - w, 0.330 + w, border); // the lattice ends where the border begins, in relief as in colour
  bool across = inset.y < inset.x;
  float run = across ? rp.x : rp.y, depth = border - 0.215;
  float wave = 0.045 * sin(run * 14.6);
  edge = mix(edge, RUG_GOLD, rugFill(abs(depth - wave) - 0.0065, w));
  vec2 b = vec2((fract(run * 14.6 / 6.28318 + 0.25) - 0.5) * 0.4303, depth);
  edge = rugFlower(edge, b - vec2(0.0, 0.0), 0.058, w, RUG_IVORY, RUG_MADDER);
  vec2 b2 = vec2(abs(b.x) - 0.108, depth + 0.052 * sign(b.x));
  edge = mix(edge, RUG_SAGE * 1.3, rugFill(rugLeaf(b2, vec2(0.0), 0.5, 0.040), w));
  float mitre = smoothstep(1.0 * w, 3.5 * w, abs(inset.x - inset.y)); edge = mix(RUG_NAVY, edge, mitre); rugLift *= mix(1.0, mitre, 1.0 - smoothstep(0.330 - w, 0.330 + w, border));
  fbBase = mix(edge, fbBase, smoothstep(0.330 - w, 0.330 + w, border));
  float lines = min(abs(border - 0.330), abs(border - 0.100)) - 0.013;
  fbBase = mix(fbBase, RUG_IVORY, rugFill(lines, w)); rugLift = max(rugLift, rugFill(lines, 2.0 * w));
  fbBase = mix(fbBase, RUG_WINE, 1.0 - smoothstep(0.085 - w, 0.085 + w, border));
  // Walked paler and flatter toward the chairs, so the drawing never outshines the fire.
  fbBase = mix(fbBase, RUG_MADDER * 0.92, 0.40 * (1.0 - smoothstep(0.9, 2.9, fbUv.y)) * smoothstep(0.330, 0.40, border));
  float pool = exp(-pow(abs((rp.x - 0.5 * size.x) / 1.15), 2.0)) * smoothstep(size.y - 2.3, size.y - 0.1, rp.y);
  fbBase *= mix(vec3(0.90, 0.88, 0.88), vec3(1.42, 1.30, 1.18), pool);
  fbBase = mix(vec3(dot(fbBase, vec3(0.30, 0.55, 0.15))), fbBase, 0.89 - 0.15 * (1.0 - smoothstep(1.2, 3.2, fbUv.y)));
  // Abrash: every dye lot took a little differently, and feet have softened the middle.
  fbBase *= 0.90 + 0.15 * bwNoise(vec3(rp.y * 3.1, rp.x * 0.4, 5.0)) + 0.10 * fbHeather;
  // Pile: tufts leaning this way and that, in faint rows of knots.
  float px = max(fwidth(fbUv.x), fwidth(fbUv.y));
  float tuft = bwSeen(vec3(fbUv * vec2(80.0, 30.0), 6.0), bwResolve(pxArea * 38.0)) + 0.7 * bwSeen(vec3(fbUv * vec2(180.0, 68.0), 7.0), bwResolve(pxArea * 92.0));
  float brushed = bwFbm3(vec3(fbUv * vec2(2.1, 3.0), 8.0));
  tuft += 0.30 * bwSeen(vec3(fbUv * vec2(34.0, 21.0), 11.0), bwResolve(px * 30.0));
  // Every tuft catches the fire on the side it turns to the hearth and shades the one before it.
  float woolly = 0.0;
  for (int i = 0; i < 3; i++) {
    float k = exp2(float(i)); vec2 at = fbUv * vec2(56.0, 23.0) * k; vec2 lean = vec2(0.20, 0.36);
    float parted = bwResolve(pxArea * 33.0 * k);
    woolly += bwSeen(vec3(at, 51.0 + k), parted) - bwSeen(vec3(at + lean, 51.0 + k), parted);
  }
  // Knots are tied in rows across the loom; whichever rows the eye can still part show as fine ribs.
  float rowPx = length(vec2(dFdx(fbUv.y), dFdy(fbUv.y))), rows = 0.0;
  for (int i = 0; i < 3; i++) {
    float f = 46.0 * exp2(float(i)); if (bwResolve(rowPx * f * 1.25) < 0.002) continue;
    float line = fbUv.y * f + 0.30 * bwNoise(vec3(fbUv.x * 7.0, fbUv.y * 9.0, 60.0 + f));
    rows += cos(6.28318 * line) * (0.55 + 0.90 * bwNoise(vec3(fbUv.x * f * 1.15, floor(line), 71.0))) * bwResolve(rowPx * f * 1.25) * (0.55 + 0.45 * (1.0 - bwResolve(rowPx * f * 3.0)));
  }
  fbBase *= 1.0 + 0.62 * woolly + 0.030 * rows;
  // Farther off three or four knots read as one tuft.
  float finest = bwResolve(pxArea * 150.0);
  for (int i = 0; i < 2; i++) {
    float k = exp2(-float(i)); if ((1.0 - finest) * bwResolve(pxArea * 62.0 * k) < 0.002) continue;
    vec2 clumpAt = fbUv * vec2(82.0, 46.0) * k + 0.9 * vec2(bwNoise(vec3(fbUv * 24.0 * k, 85.0)), bwNoise(vec3(fbUv * 24.0 * k, 86.0))); clumpAt.x += 0.5 * mod(floor(clumpAt.y), 2.0);
    vec2 clumpIn = abs(fract(clumpAt) - 0.5); float clumpDye = bwHash1(vec3(floor(clumpAt), 87.0));
    fbBase *= 1.0 + (1.0 - finest) * bwResolve(pxArea * 62.0 * k) * (i == 0 ? 1.0 : 0.6) * (0.42 * (clumpDye - 0.5) + 0.12 - 0.46 * smoothstep(0.18, 0.50, max(clumpIn.x, clumpIn.y)));
  }
  // Close to, every knot shows: its own shade of the dye, its two ends of yarn, and the dark between it and the next.
  vec2 knotAt = fbUv * vec2(178.0, 132.0) + 0.55 * vec2(bwNoise(vec3(fbUv * 60.0, 81.0)), bwNoise(vec3(fbUv * 60.0, 82.0))); knotAt.x += 0.5 * mod(floor(knotAt.y), 2.0);
  vec2 knotIn = abs(fract(knotAt) - 0.5); float knotDye = bwHash1(vec3(floor(knotAt), 83.0));
  fbBase *= 1.0 + finest * (0.62 * (knotDye - 0.5) + 0.17 - 0.66 * smoothstep(0.20, 0.50, max(knotIn.x, knotIn.y)));
  fbBase *= 1.0 - 0.66 * smoothstep(3.755, 3.850, fbUv.y); // the shade under the hearthstone
  // Nearest the hearth the wool glows; toward the viewer it falls into the room's shade.
  fbBase *= mix(vec3(0.56, 0.55, 0.60), vec3(1.22, 1.12, 1.0), smoothstep(0.6, 3.7, fbUv.y));
  float nap = bwNoise(vec3(fbUv * vec2(1.7, 2.6), 15.0)) + 0.6 * bwNoise(vec3(fbUv * vec2(6.0, 7.0), 19.0));
  fbBase *= 1.0 + 0.15 * nap;
  fbBase *= 1.0 + 0.78 * pile;
  // Where a hand or a foot has turned the nap it shows its paler side.
  float turned = smoothstep(-0.10, 0.16, brushed + 0.10 * bwNoise(vec3(fbUv * 9.0, 12.0)));
  rugNap = tuft + 1.2 * pile + 1.6 * turned;
  fbBase *= mix(0.68, 1.05, turned);
  fbBase *= 1.0 + 0.50 * tuft + 0.20 * brushed + 0.05 * sin(fbUv.y * 420.0) * bwResolve(px * 67.0);
}`,
  }, { side: THREE.DoubleSide });
  const linenShade = patchSurface(new THREE.MeshStandardMaterial({ color: '#8c6d45', roughness: 0.9, emissive: '#ffab62' }), {
    key: 'hearth-shade',
    color: 'float shWeave = bwNoise(vec3(vSurfaceUv * vec2(420.0, 60.0), 1.0)) + bwNoise(vec3(vSurfaceUv * vec2(60.0, 160.0), 2.0));',
    // Brightest level with the bulb, and where the shade faces the viewer.
    emissive: `float shLevel = vSurfaceUv.y - 0.42;
totalEmissiveRadiance *= mix(vec3(1.0, 0.72, 0.46), vec3(1.0), pow(max(normal.z, 0.0), 1.6)) * (0.36 + 1.85 * exp(-shLevel * shLevel * 9.0) * (0.30 + 0.70 * pow(max(normal.z, 0.0), 1.8))) * (1.0 + 0.12 * shWeave);`,
  });
  const linenTrim = new THREE.MeshBasicMaterial({ color: new THREE.Color('#e39a55').multiplyScalar(0.60) });
  // Page edges: hundreds of sheets, read as faint uneven strata along the block.
  const paper = patchSurface(new THREE.MeshStandardMaterial({ color: '#efe4c9', roughness: 0.92, emissive: '#c08a54', emissiveIntensity: 0.10 }), {
    key: 'hearth-pages', objectSpace: true,
    color: `
float pgPixel = length(vec2(dFdx(vSurface.y), dFdy(vSurface.y)));
float pgSheets = bwSeen(vec3(vSurface.xz * 0.9, vSurface.y * 640.0), bwResolve(pgPixel * 520.0)) + 0.9 * bwSeen(vec3(vSurface.xz * 1.2, vSurface.y * 310.0), bwResolve(pgPixel * 310.0)) + 0.5 * bwSeen(vec3(vSurface.xz * 0.9, vSurface.y * 170.0 + 9.0), bwResolve(pgPixel * 170.0)) + 0.12 * bwNoise(vec3(vSurface.xz * 0.8, vSurface.y * 95.0 + 4.0));
// Leaves a third of a millimetre thick, gathered in quires.
float pgLeaf = vSurface.y / 0.00135 + 0.35 * bwNoise(vec3(vSurface.xz * 1.1, vSurface.y * 60.0)); pgSheets += 0.85 * (abs(fract(pgLeaf) - 0.5) * 2.0 - 0.5) * (0.6 + 0.8 * bwHash1(vec3(floor(pgLeaf), 3.0, 5.0))) * bwResolve(pgPixel / 0.00135 * 0.9);
diffuseColor.rgb *= (0.94 + 0.34 * pgSheets + 0.05 * bwNoise(vSurface * 11.0)) * mix(0.30, 1.0, 1.0 - smoothstep(0.0105 - pgPixel, 0.0165, abs(vSurface.y))); // the boards shade the outermost leaves`,
  });
  const bookCloth = createFabricMaterial('#ffffff', { key: 'hearth-bookcloth', weave: 'plain', threads: [400, 400], roughness: 0.8,
    // Seen edge-on, a spine's shading would run on past its last vertex and flare: hold it to cloth.
    pattern: `// Dyed cloth that has been read: deep in the folds, soiled by hands, rubbed through in streaks down the spine.
float bcSoil = bwFbm3(vec3(vSurface.x * 9.0, vSurface.y * 7.0, vSurface.z * 9.0)), bcRub = bwNoise(vec3(vSurface.x * 85.0, vSurface.y * 11.0, vSurface.z * 60.0)) + 0.6 * bwNoise(vec3(vSurface.x * 170.0, vSurface.y * 34.0, 7.0));
fbBase = max(mix(vec3(dot(fbBase, vec3(0.30, 0.59, 0.11))), fbBase, 1.24), vec3(0.004));
fbBase *= (1.0 + 0.75 * bcSoil) * (1.0 - 0.20 * smoothstep(-0.1, 0.5, -bcRub));
fbBase = mix(fbBase, vec3(0.42, 0.35, 0.26), 0.26 * smoothstep(0.30, 0.85, bcRub + 0.5 * bcSoil));
fbBase = min(fbBase * 1.55, vec3(0.50));` }, { vertexColors: true });
  // A pot thrown on the wheel: one smooth line through its profile.
  const thrown = (profile: Array<[number, number]>, around: number) => new THREE.LatheGeometry(new THREE.SplineCurve(profile.map(([r, h]) => new THREE.Vector2(r, h))).getPoints(profile.length * 6).map(p => p.setX(Math.max(0, p.x))), around);
  const vaseGlaze = createGlazeMaterial('#5c6e61', { key: 'hearth-vase', pool: '#2f3b34', speckle: 0.6, scale: 4 }, { roughness: 0.42, clearcoat: 0.3, clearcoatRoughness: 0.42 });
  const cupGlaze = createGlazeMaterial('#a88f69', { key: 'hearth-lampfoot', flow: 0, speckle: 0, scale: 1, calmRims: true, glow: `{ vec3 lfN = (vec4(normal, 0.0) * viewMatrix).xyz; float lfTurn = 0.95 * lfN.y + 0.16 * lfN.z + 0.18 * lfN.x;
// The lit shade is broad, so the light fades round the belly where a single bulb would cut it off.
totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.60, 0.29) * (0.46 * log(1.0 + exp(-abs(lfTurn) / 0.27)) + 0.07); }` }, { roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.16 });
  // The fire stands behind the cup: it catches only on the edges that turn toward it.
  const fireside = `float fsClear = 1.0 - smoothstep(0.10, 0.45, length(fwidth(vSurfaceNormal)));
vec3 fsLight = normalize((viewMatrix * vec4(0.0, 0.62, -3.3, 1.0)).xyz + vViewPosition);
float fsTurn = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.4) * smoothstep(-0.30, 0.55, dot(normal, fsLight));
fsTurn *= smoothstep(-0.30, -0.02, (vec4(normal, 0.0) * viewMatrix).y) * smoothstep(0.026, 0.062, vSurface.y); // the foot turns under, into its own shade
totalEmissiveRadiance += (diffuseColor.rgb * vec3(1.0, 0.50, 0.22) * 1.9 + vec3(0.46, 0.170, 0.042)) * fsTurn * fsClear;
// One long glint down the glaze, from the lit wall beside the hearth.
float fsPane = (0.35 * exp(-pow(abs((normal.x + 0.80) * 6.5), 2.0)) + 0.8 * exp(-pow(abs((normal.x + 0.855) * 17.0), 2.0))) * smoothstep(0.018, 0.078, vSurface.y) * (1.0 - smoothstep(0.090, 0.130, vSurface.y)) * smoothstep(0.0936, 0.0950, length(vSurface.xz));
totalEmissiveRadiance += vec3(0.062, 0.031, 0.013) * fsPane + diffuseColor.rgb * vec3(1.0, 0.80, 0.62) * 0.050 * smoothstep(-0.01, 0.05, vSurface.y);`;
  const fsShade = `{ float fsBack = mix(0.96, 1.0, smoothstep(-0.75, 0.25, dot(normal, normalize((viewMatrix * vec4(0.0, 0.62, -3.3, 1.0)).xyz + vViewPosition)))) * mix(0.80, 1.0, smoothstep(0.0, 0.045, vSurface.y));
float fsRun = bwNoise(vec3(vSurface.xz * 30.0, vSurface.y * 7.0)) + 0.5 * bwNoise(vec3(vSurface.xz * 70.0, vSurface.y * 12.0));
vec3 fsGlaze = mix(vec3(1.0), vec3(1.30, 0.98, 0.70), 0.60 * smoothstep(0.1245, 0.1345, vSurface.y + 0.005 * fsRun)) * (1.0 - 0.24 * (1.0 - smoothstep(0.030, 0.062, vSurface.y + 0.016 * fsRun))) * (1.0 + 0.07 * fsRun);
fsGlaze *= mix(1.12, 0.66, smoothstep(-0.50, 0.85, normal.x)) * fsBack;
material.diffuseColor *= fsGlaze; material.diffuseContribution *= fsGlaze;
float fsFoot = smoothstep(0.010, 0.050, vSurface.y); material.clearcoat *= fsFoot; material.specularF90 *= fsFoot; material.specularColor *= fsFoot; material.specularColorBlended *= fsFoot; }`;
  const mugGlaze = createGlazeMaterial('#86b4c1', { key: 'hearth-mug', pool: '#7caab9', speckle: 0, scale: 0.6, calmRims: true, glow: fireside, shade: fsShade }, { roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.12, vertexColors: true });
  // Close under the mug it is dark all round, and the mug's own shadow falls across it toward the room.
  const saucerShade = `{ vec2 scOff = vSurfaceWorld.xz - uMug, scAway = normalize(uMug - vec2(0.0, -3.3));
float scAlong = dot(scOff, scAway), scAcross = abs(dot(scOff, vec2(-scAway.y, scAway.x)));
float scShade = (1.0 - 0.60 * (1.0 - smoothstep(0.0715, 0.0785, length(scOff)))) * mix(0.42, 1.0, smoothstep(0.074, 0.104 + 0.030 * smoothstep(-0.05, 0.09, scAlong), length(scOff))) * (1.0 - 0.42 * smoothstep(-0.03, 0.07, scAlong) * (1.0 - smoothstep(0.070, 0.135, scAcross)));
vec3 scUp = (vec4(normal, 0.0) * viewMatrix).xyz;
scShade *= clamp(1.0 - 0.9 * dot(scUp.xz, scAway), 0.72, 1.30) * mix(1.0, 1.22 - 0.50 * smoothstep(0.0012, 0.0024, length(fwidth(scOff))), smoothstep(0.1590, 0.1625, length(scOff)) * (1.0 - smoothstep(0.0040, 0.0060, length(fwidth(scOff)))));
material.diffuseColor *= scShade; material.diffuseContribution *= scShade; material.clearcoat *= scShade; material.specularF90 *= scShade; material.specularColor *= scShade; }`;
  const saucerGlaze = createGlazeMaterial('#bdb49e', { key: 'hearth-saucer', pool: '#b5ab95', speckle: 0, scale: 0.8, calmRims: true, uniforms: { uMug: mugAt }, header: 'uniform vec2 uMug;', shade: saucerShade, glow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.72, 0.46) * 0.075 * smoothstep(0.072, 0.125, length(vSurfaceWorld.xz - uMug));' }, { roughness: 0.80, clearcoat: 0.08, clearcoatRoughness: 0.36, vertexColors: true });
  // The flame shines down into the wax, so a candle glows from its top.
  const blueGlaze = createGlazeMaterial('#5b7487', { key: 'hearth-vase-blue', pool: '#2c3c4a', speckle: 0.5, scale: 4 }, { roughness: 0.42, clearcoat: 0.3, clearcoatRoughness: 0.42 });
  const creamGlaze = createGlazeMaterial('#b59a76', { key: 'hearth-vase-cream', pool: '#6b4a30', speckle: 0.7, scale: 4 }, { roughness: 0.46, clearcoat: 0.25, clearcoatRoughness: 0.45 });
  const wax = patchSurface(new THREE.MeshPhysicalMaterial({ color: '#d9c9a8', roughness: 0.45, sheen: 0.4, sheenColor: '#fff4dc' }), {
    key: 'hearth-wax', color: '', emissive: 'totalEmissiveRadiance = vec3(1.0, 0.40, 0.10) * 0.62 * exp(-(1.0 - vSurfaceUv.y) * 5.0);',
  });
  const dried = new THREE.MeshStandardMaterial({ color: '#c3a26d', roughness: 0.95 });
  const soot = new THREE.MeshStandardMaterial({ color: '#0b0a09', roughness: 1 });

  yield;
  // --- Room shell ----------------------------------------------------------------
  const floorMesh = add(place(new THREE.PlaneGeometry(8.4, 9.2), 0, 0, 0.3, -Math.PI / 2), floor, false);
  floorMesh.name = 'hearth-floor';
  add(place(new THREE.PlaneGeometry(8.4, 4.0), 0, 2.0, -4.0), plaster, false);
  // Corners gather shade: where the walls meet, and up under the ceiling.
  sidePlaster.vertexColors = true;
  for (const side of [-1, 1]) {
    const wall = place(new THREE.PlaneGeometry(9.2, 4.0, 72, 28), side * 4.15, 2.0, 0.3, 0, -side * Math.PI / 2), wp = wall.attributes.position, tone = new Float32Array(wp.count * 3);
    for (let i = 0; i < wp.count; i++) tone.fill(1.12 * (1 - 0.52 * Math.exp(-(wp.getZ(i) + 4.0) / 0.42)) * (1 - 0.46 * Math.exp(-(4.0 - wp.getY(i)) / 0.55)) * (1 - 0.30 * Math.exp(-wp.getY(i) / 0.30)), i * 3, i * 3 + 3);
    wall.setAttribute('color', new THREE.BufferAttribute(tone, 3)); add(wall, sidePlaster, false);
  }
  add(place(new THREE.PlaneGeometry(8.4, 4.0), 0, 2.0, 4.9, 0, Math.PI), plaster, false);
  add(place(new THREE.PlaneGeometry(8.4, 9.2), 0, 4.0, 0.3, Math.PI / 2), ceilingPlaster, false);
  // Hewn ceiling beams and a skirting board.
  for (const z of [-3.15, -1.0, 1.15, 3.3]) add(place(stoneBlock(8.8, 0.24, 0.21, 40 + z, 0.05, 0.012, 0, 0.05), 0, 3.88, z), beam);
  // Posts against the side walls carry the beams, each with a plate under the load.
  for (const side of [-1, 1]) for (const z of [-3.15, -1.0]) {
    add(place(stoneBlock(0.17, 3.68, 0.2, 60 + side + z, 0.04, 0.012, 0, 0.05), side * 4.10, 1.84, z), post);
    add(place(stoneBlock(0.46, 0.13, 0.2, 66 + side + z, 0.04, 0.016, 0, 0.04), side * 3.98, 3.70, z), beam);
  }
  for (const [w, x, z, ry] of [[8.3, 0, -3.985, 0], [9.0, -4.135, 0.3, Math.PI / 2], [9.0, 4.135, 0.3, Math.PI / 2]] as const) {
    add(place(new THREE.BoxGeometry(w, 0.13, 0.025), x, 0.065, z, 0, ry), ry ? oakAlongZ : oak);
  }

  yield;
  // --- Chimney breast: coursed rubble around a stone arch --------------------------
  const stones: THREE.BufferGeometry[] = [];
  const tint = tintStone;
  const archTop = OPENING.spring + OPENING.ry;
  const sootAt = (x: number, y: number, z: number) => {
    const face = Math.exp(-(x * x) / 0.9) * THREE.MathUtils.smoothstep(y, archTop - 0.3, archTop + 0.2) * (1 - THREE.MathUtils.smoothstep(y, archTop + 0.6, archTop + 1.6)) * 0.36;
    // The glow of the opening reaches a hand's breadth round its edge.
    const out = y > OPENING.spring ? Math.hypot(x / OPENING.rx, (y - OPENING.spring) / OPENING.ry) - 1 : Math.abs(x) - OPENING.rx;
    const lip = z > BREAST.front - 0.03 ? 0.55 * Math.exp(-Math.max(0, out) / 0.13) * THREE.MathUtils.smoothstep(y, 0.7, 1.5) : 0;
    const reveal = THREE.MathUtils.smoothstep(-z, -BREAST.front + 0.035, -BREAST.front + 0.34) * (0.40 + 0.30 * THREE.MathUtils.smoothstep(y, 0.3, 1.8)) * (0.86 + 0.45 * noise3(x * 8, y * 8, z * 8 + 5));
    return Math.min(0.92, face - lip + reveal + Math.max(0, noise3(x * 3, y * 3, z * 3)) * 0.08);
  };
  const stoneTint = () => stonePalette(random, LIMESTONE_PALETTE);
  // Random rubble around the opening; reveal stones run deep beside it.
  // Rubble above the springing line, coursed blocks below it.
  stones.push(...rubbleFace({
    x0: BREAST.x0, x1: BREAST.x1, y0: OPENING.spring, y1: BREAST.top, front: BREAST.front, depth: 0.2,
    random, openingHalfWidth: y => archHalfWidth(Math.max(y, OPENING.spring + 0.001)), inOpening: inArchZone,
    palette: LIMESTONE_PALETTE, soot: sootAt, bevel: 0.013, step: 0.025, along: 0.045, outline: 0.20,
  }));
  // Fitted stones for the gaps the larger ones leave: each grows until it meets its
  // neighbours, and beside the ring its edge is cut to follow the arch.
  const taken = stones.map(g => { g.computeBoundingBox(); const b = g.boundingBox!; return [b.min.x, b.min.y, b.max.x, b.max.y]; });
  const ringTop = (x: number) => { const ex = Math.abs(x) / (OPENING.rx + OPENING.ring); return ex >= 1 ? 0 : OPENING.spring + (OPENING.ry + OPENING.ring * (Math.abs(x) < 0.27 ? 1.18 : 1)) * Math.sqrt(1 - ex * ex); };
  const within = (x0: number, y0: number, x1: number, y1: number) => x0 >= BREAST.x0 && x1 <= BREAST.x1 && y0 >= OPENING.spring && y1 <= 3.5 && !taken.some(t => x0 < t[2] && x1 > t[0] && y0 < t[3] && y1 > t[1]);
  for (let round = 0, misses = 0; round < 110 && misses < 8; round++) {
    let best: [number, number, number, number] | null = null, bestSize = 0;
    for (let k = 0; k < 90; k++) {
      const x = BREAST.x0 + random() * (BREAST.x1 - BREAST.x0), y = OPENING.spring + random() * 2.25, wide = 0.20 + random() * 0.16, tall = 0.09 + random() * 0.08, step = 0.01;
      if (!within(x, y, x, y) || inArchZone(x, y)) continue;
      const box: [number, number, number, number] = [x, y, x, y], open = [true, true, true, true];
      // It may overlap the ring by its corners only: the middle of each edge stays clear of it.
      const clear = (b: number[]) => within(b[0], b[1], b[2], b[3]) && !inArchZone((b[0] + b[2]) / 2, b[1] + 0.02) && !inArchZone(x < 0 ? b[2] : b[0], (b[1] + b[3]) / 2);
      while (open.some(Boolean)) for (let edge = 0; edge < 4; edge++) {
        if (!open[edge]) continue;
        const next = [...box]; next[edge] += edge < 2 ? -step : step;
        if (next[2] - next[0] > wide || next[3] - next[1] > tall || !clear(next)) open[edge] = false; else box[edge] = next[edge];
      }
      const w = box[2] - box[0], h = box[3] - box[1];
      // What the ring leaves of it must still be a stone, not a sliver.
      const left = Math.abs(x) > 0.95 ? (x < 0 ? box[2] : -box[0]) + archHalfWidth(Math.max(box[1], OPENING.spring + 0.001)) : 0;
      if (Math.abs(x) > 0.95 ? w - Math.max(0, left) < 0.05 : box[3] - Math.max(box[1], ringTop(box[0]), ringTop(box[2]), ringTop((box[0] + box[2]) / 2)) < 0.055) continue;
      if (w > 0.055 && h > 0.05 && w < h * 5 && w * h > bestSize) { best = box; bestSize = w * h; }
    }
    if (!best) { misses++; continue; }
    misses = 0; taken.push(best);
    let [x0, y0, x1, y1] = best;
    if (Math.abs(x0 + x1) < 1.9) { // Beside the keystone the ring steps down: no stone is bent round that corner, nor laid in the gap over it.
      const corner = 0.286;
      if (x0 < -corner && x1 > -corner) x1 = -corner; else if (x0 < corner && x1 > corner) x0 = corner;
      y0 = Math.max(y0, Math.min(ringTop(x0), ringTop(x1)) + 0.014);
      if (x1 - x0 < 0.05 || y1 - Math.max(y0, ringTop((x0 + x1) / 2)) < 0.05) continue;
    }
    const gap = 0.012, w = x1 - x0 - gap, h = y1 - y0 - gap, cx = (x0 + x1) / 2;
    const g = place(stoneBlock(w, h, 0.16, 4000 + round, 0.75, 0.024, 0.12, 0.025, 0.045), cx, (y0 + y1) / 2, BREAST.front + random() * 0.014 - 0.08);
    const p = g.attributes.position, steep = Math.abs(cx) > 0.95;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i);
      if (steep) { // cut the side that faces the ring
        const edge = archHalfWidth(Math.max(y, OPENING.spring + 0.001)) + 0.014, side = Math.sign(cx), near = side > 0 ? x0 : -x1, far = side > 0 ? x1 : -x0;
        if (edge > near) p.setX(i, side * (edge + (side * x - near) / (far - near) * (far - edge)));
      } else {
        const edge = ringTop(x) + 0.014;
        if (edge > y0) p.setY(i, edge + (y - y0) / (y1 - y0) * (y1 - edge));
      }
    }
    g.computeVertexNormals();
    stones.push(tint(g, stoneTint().multiplyScalar(0.96), sootAt));
  }
  // The jambs: deep quoins, long and short by turns, bonded with the blocks outside them.
  for (const side of [-1, 1]) {
    const cuts = [0, 0.2, 0.42, 0.6, 0.83, 1.01, OPENING.spring].map((y, i) => y + (i % 6 ? side * (random() - 0.5) * 0.05 : 0));
    const outer = BREAST.x1 - OPENING.rx;
    for (let i = 0; i < 6; i++) {
      const w = OPENING.ring - ((i + (side > 0 ? 1 : 0)) % 2 ? 0 : 0.12) - random() * 0.02, h = cuts[i + 1] - cuts[i] - 0.014, depth = BREAST.front - BREAST.back, mid = (cuts[i] + cuts[i + 1]) / 2;
      const own = (k: number) => { const v = Math.sin(i * 12.99 + side * 4.7 + k * 37.7) * 43758.5; return v - Math.floor(v); }, proud = i ? 0.030 * own(1) - 0.012 : 0;
      const block = (from: number, to: number, low: number, tall: number, deep: number, seed: number) => {
        const g = place(stoneBlock(to - from, tall, deep, seed, 0.68, deep > 0.3 ? 0.034 + 0.040 * own(2) : 0.03, 0.09, 0.024, 0.038), side * (OPENING.rx + (from + to) / 2), low, BREAST.front + random() * 0.016 - deep / 2);
        const footing = i === 0 && deep > 0.3; // the lowest quoins stand nearest the coals: rough, and as light as their neighbours
        if (footing) g.userData.mark = 2000 + side;
        const hue = stoneTint().multiplyScalar(1.02 * 0.90);
        stones.push(tint(g, footing ? hue.lerp(new THREE.Color(0.52, 0.42, 0.31), 0.65) : hue, sootAt));
      };
      block(-proud, w, mid, h, depth, 960 + i + side * 7);
      const from = w + 0.014, rest = outer - from;
      if (h > 0.18 && random() < 0.45) { // two courses beside one tall quoin
        const share = 0.4 + random() * 0.2;
        block(from, outer, cuts[i] + 0.007 + h * share / 2, h * share - 0.012, 0.2, 1200 + i + side * 7);
        block(from, outer, cuts[i + 1] - 0.007 - h * (1 - share) / 2, h * (1 - share), 0.2, 1230 + i + side * 7);
      } else if (rest > 0.3) {
        const at = from + rest * (0.4 + random() * 0.2);
        block(from, at - 0.007, mid, h, 0.2, 1260 + i + side * 7); block(at + 0.007, outer, mid, h, 0.2, 1290 + i + side * 7);
      } else block(from, outer, mid, h, 0.2, 1320 + i + side * 7);
    }
  }
  // Voussoirs: chiselled blocks bent onto the elliptical arch, keystone proud.
  const voussoirs = 13;
  for (let i = 0; i < voussoirs; i++) {
    const a0 = i / voussoirs * Math.PI + 0.008, a1 = (i + 1) / voussoirs * Math.PI - 0.008;
    const key = i === Math.floor(voussoirs / 2);
    const ring = OPENING.ring * (key ? 1.18 : 1);
    const arc = Math.hypot((OPENING.rx + ring / 2) * (Math.cos(a1) - Math.cos(a0)), (OPENING.ry + ring / 2) * (Math.sin(a1) - Math.sin(a0)));
    const depth = BREAST.front - BREAST.back + (key ? 0.04 : 0);
    const g = stoneBlock(arc, ring, depth, 900 + i, i === 0 || i === voussoirs - 1 ? 0.4 : 0.60, 0.028, 0, 0.022, 0.036);
    dressStone(g, 700 + i, { proud: 0.030, deep: 0.046 }); g.userData.dressed = true; // before it is bent, while its edges are straight
    const p = g.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const t = 0.5 - p.getX(k) / arc, s = p.getY(k) / ring + 0.5;
      const a = a0 + (a1 - a0) * t;
      p.setXYZ(k, Math.cos(a) * (OPENING.rx + s * ring), OPENING.spring + Math.sin(a) * (OPENING.ry + s * ring), BREAST.front + (key ? 0.04 : 0) - depth / 2 + p.getZ(k));
    }
    g.computeVertexNormals();
    // The undersides are seen almost edge-on, where every slow swell in their depth would draw out into a band: they shade as one bed.
    const facing = g.attributes.normal;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k) - OPENING.spring, a = Math.atan2(y / OPENING.ry, x / OPENING.rx), ix = -Math.cos(a) / OPENING.rx, iy = -Math.sin(a) / OPENING.ry, l = Math.hypot(ix, iy);
      const under = 0.80 * THREE.MathUtils.smoothstep((facing.getX(k) * ix + facing.getY(k) * iy) / l, 0.45, 0.85);
      const n = new THREE.Vector3().fromBufferAttribute(facing, k).lerp(new THREE.Vector3(ix / l, iy / l, 0.10), under).normalize(); facing.setXYZ(k, n.x, n.y, n.z);
    }
    const own = stoneTint(); // drawn for the keystone too, so its neighbours keep theirs
    stones.push(tint(g, (key ? new THREE.Color('#b0a28a') : own).multiplyScalar(1.04), (x, y, z) => {
      const a = Math.atan2((y - OPENING.spring) / (OPENING.ry + ring / 2), x / (OPENING.rx + ring / 2)), out = (Math.hypot(x, y - OPENING.spring) - Math.hypot(Math.cos(a) * OPENING.rx, Math.sin(a) * OPENING.ry)) / ring;
      return sootAt(x, y, z) + 0.30 * THREE.MathUtils.smoothstep(out, 0.80, 1.0);
    }));
  }
  // Small stones pinned into the gaps the arch leaves beside its keystone and over its right foot.
  ([[-0.2575, 2.480, 0.130, 0.096, '#8f7d66'], [0.243, 2.474, 0.092, 0.088, '#a08a6c'], [1.627, 1.450, 0.056, 0.112, '#8a7a66']] as const).forEach(([x, y, w, h, c], i) =>
    stones.push(tint(place(stoneBlock(w, h, 0.2, 1410 + i, 0.68, 0.03, 0.09, 0.024, 0.045), x, y, BREAST.front + 0.004 - 0.1), new THREE.Color(c), sootAt)));
  // Metres from the edge of the opening, on the face of the breast.
  const beyondOpening = (x: number, y: number) => y < OPENING.spring ? Math.abs(x) - OPENING.rx : (Math.hypot(x / OPENING.rx, (y - OPENING.spring) / OPENING.ry) - 1) * OPENING.ry;
  // Every stone was dressed by hand: a few broad planes struck off its face, none alike.
  stones.forEach((g, index) => {
    g.computeBoundingBox();
    // At the corners each block runs a little past the mortar: the outline is the stones' own.
    for (const side of [-1, 1]) {
      const b = g.boundingBox!, far = side > 0 ? b.max.x : -b.min.x, mid = side * (b.min.x + b.max.x) / 2, to = BREAST.x1 + 0.006 + 0.022 * bell(index * 4.1 + 1);
      if (far < BREAST.x1 - 0.085) continue;
      const q = g.attributes.position;
      for (let i = 0; i < q.count; i++) { const out = side * q.getX(i) - mid; if (out > 0) q.setX(i, side * (mid + out * (to - mid) / (far - mid))); }
      // And no outline is ruled: it swells and draws in, and its corners have long been knocked round.
      for (let i = 0; i < q.count; i++) {
        const near = THREE.MathUtils.smoothstep(side * q.getX(i), to - 0.13, to); if (near <= 0) continue;
        const v = 2 * (q.getY(i) - b.min.y) / (b.max.y - b.min.y) - 1;
        q.setX(i, q.getX(i) + side * near * (0.020 * noise3(q.getY(i) * 11, index * 3.7, q.getZ(i) * 5) - 0.012 - 0.030 * v ** 6));
      }
      g.computeBoundingBox();
    }
    const { min, max } = g.boundingBox!, p = g.attributes.position, shade = g.attributes.color, tone = 0.76 + 0.44 * bell(index), hue = bell(index * 1.7 + 3) * 2 - 1;
    // Those over the mantel are field stones, standing out as they were laid; round the opening they were dressed closer.
    const high = min.y > 2.6;
    const proud = 0.003 + bell(index * 2.3) * 0.022;
    for (let i = 0; i < p.count; i++) {
      const near = beyondOpening(p.getX(i), p.getY(i));
      // No two stones reach the opening alike.
      if (near < 0.13 && max.y < OPENING.spring + 0.04) p.setX(i, p.getX(i) - Math.sign(p.getX(i)) * proud * (1 - THREE.MathUtils.smoothstep(near, 0.02, 0.13)));
      // Behind the first course of brick the jamb steps back, so no stone pokes through its joints.
      if (near < 0.13 && max.y < OPENING.spring + 0.04) p.setX(i, p.getX(i) + Math.sign(p.getX(i)) * 0.05 * THREE.MathUtils.smoothstep(-p.getZ(i), 3.47, 3.56));
      shade.setXYZ(i, shade.getX(i) * tone * (1 + 0.10 * hue), shade.getY(i) * tone, shade.getZ(i) * tone * (1 - 0.15 * hue));
    }
    if (!g.userData.dressed) dressStone(g, g.userData.mark ?? index, { proud: high ? 0.056 : 0.034, deep: high ? 0.058 : 0.046, split: high, clear: (x, y) => 0.55 + 0.45 * THREE.MathUtils.smoothstep(beyondOpening(x, y), 0, 0.10) });
    // Those the mantel's brackets stand on were cut back to a seat for them.
    const dressed = g.attributes.position;
    for (let i = 0; i < dressed.count; i++) {
      const seat = (1 - THREE.MathUtils.smoothstep(Math.abs(Math.abs(dressed.getX(i)) - 1.55), 0.085, 0.19)) * THREE.MathUtils.smoothstep(dressed.getY(i), 2.12, 2.24) * (dressed.getY(i) < 2.62 ? 1 : 0), over = dressed.getZ(i) - BREAST.front - 0.004;
      if (over > 0 && seat > 0) dressed.setZ(i, dressed.getZ(i) - 0.72 * seat * over);
    }
  });
  const masonryMesh = add(mergeGeometries(stones, false)!, masonry);
  stones.forEach(g => g.dispose());
  masonryMesh.name = 'hearth-masonry';
  { // The foot of the left pier stands in the shade of the kettle and the tools.
    const p = masonryMesh.geometry.attributes.position, c = masonryMesh.geometry.attributes.color;
    for (let i = 0; i < p.count; i++) if (p.getX(i) < -1.2 && p.getY(i) < 0.36) { const k = 0.50 + 0.50 * THREE.MathUtils.smoothstep(p.getY(i), 0.22, 0.36); c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k); }
  }
  // Lime mortar: one body set a little behind the stones, its corner worn round, so a
  // joint runs unbroken from the face into the reveal.
  const worn = 0.022, set = 0.034, mortarDepth = BREAST.front - 0.036 - BREAST.back;
  const mortarShape = new THREE.Shape();
  const flank = BREAST.x1 - worn - 0.052; // the outline of the breast belongs to its stones
  mortarShape.moveTo(-flank, 0); mortarShape.lineTo(flank, 0); mortarShape.lineTo(flank, BREAST.top); mortarShape.lineTo(-flank, BREAST.top); mortarShape.closePath();
  const hole = new THREE.Path();
  const hx = OPENING.rx + set + worn, hy = OPENING.ry + set + worn;
  hole.moveTo(-hx, 0.01); hole.lineTo(-hx, OPENING.spring);
  for (let i = 1; i <= 48; i++) { const a = Math.PI - i / 48 * Math.PI; hole.lineTo(Math.cos(a) * hx, OPENING.spring + Math.sin(a) * hy); }
  hole.lineTo(hx, 0.01); hole.closePath();
  mortarShape.holes.push(hole);
  // Inside the reveal the joints are smoked like the stones beside them.
  const smoked = (x: number, y: number, z: number) => Math.max(0.84 * THREE.MathUtils.smoothstep(-z, -BREAST.front + 0.030, -BREAST.front + 0.075), 0.84 * (1 - THREE.MathUtils.smoothstep(beyondOpening(x, y), 0.05, 0.17)));
  add(tint(place(new THREE.ExtrudeGeometry(mortarShape, { depth: mortarDepth - worn, bevelEnabled: true, bevelSize: worn, bevelThickness: worn, bevelSegments: 9, steps: 16, curveSegments: 1 }), 0, 0, BREAST.back), new THREE.Color(1, 1, 1), smoked), mortar, false);
  // Returns of the breast to the wall.
  for (const side of [-1, 1]) add(tint(place(new THREE.PlaneGeometry(BREAST.front - BREAST.back, BREAST.top), side * (BREAST.x1 - 0.054), BREAST.top / 2, (BREAST.front + BREAST.back) / 2, 0, side * Math.PI / 2), new THREE.Color(1, 1, 1)), mortar);

  // The rubble's ragged corner would throw a torn edge across the side walls:
  // an unseen batten along each corner gives the shadow one clean line.
  const unseen = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  for (const side of [-1, 1]) add(place(new THREE.BoxGeometry(0.09, BREAST.top, 0.09), side * 1.912, BREAST.top / 2, BREAST.front - 0.03), unseen);

  // Firebox: splayed firebrick cheeks, back and a soot-black throat.
  const fireboxBack = -3.96, inner = 0.98;
  add(place(layBricks(-inner, inner, 2.1, 0, 5, brickTint), 0, 0, fireboxBack), firebrick, false);
  for (const side of [-1, 1]) {
    const from = new THREE.Vector3(side * OPENING.rx, 0, BREAST.front - 0.24), to = new THREE.Vector3(side * inner, 0, fireboxBack);
    const length = from.distanceTo(to);
    const angle = Math.atan2(to.x - from.x, to.z - from.z);
    // The courses carry on round the corner from the back.
    add(place(layBricks(-length / 2, length / 2, 2.1, side > 0 ? inner + length / 2 : -inner - length / 2, 40 + side * 9, brickTint), (from.x + to.x) / 2, 0, (from.z + to.z) / 2, 0, angle + (side > 0 ? Math.PI / 2 : -Math.PI / 2)), firebrick, false);
  }
  add(place(new THREE.PlaneGeometry(2.6, 0.62), 0, 2.05, -3.66, Math.PI / 2), soot, false);
  add(tint(place(new THREE.PlaneGeometry(2.5, 0.7), 0, 0.1, -3.63, -Math.PI / 2), new THREE.Color(1, 1, 1)), ashFloor, false);

  // Hearth: three heavy flags in front of the opening.
  const flags: THREE.BufferGeometry[] = [];
  const shadeBefore = (x: number, z: number) => {
    const bank = 0.52 * (1 - THREE.MathUtils.smoothstep(z + 0.03 * noise3(x * 9, 3, 1), -3.29, -3.10)) * (1 - THREE.MathUtils.smoothstep(Math.abs(x), 0.60, 0.84));
    // An andiron's shadow runs outward from the heart of the fire, widening and fading.
    const ax = Math.abs(x) - 0.6, az = z + 3.24, t = ax * 0.889 + az * 0.459, off = ax * 0.459 - az * 0.889;
    return Math.max(bank, 0.54 * Math.exp(-((off / (0.045 + 0.13 * Math.max(t, 0))) ** 2)) * THREE.MathUtils.smoothstep(t, -0.03, 0.03) * Math.exp(-Math.max(t, 0) / 0.42));
  };
  [[-2.05, -0.712], [-0.708, 0.788], [0.792, 2.14]].forEach(([a, b], i) => {
    // Soot and cinders have darkened the stone in front of the fire.
    flags.push(tint(place(dressStone(stoneBlock(b - a - 0.012, 0.12, 0.98, 300 + i, 0.45, 0.008, 0, 0.026, 0.028), 820 + i, { proud: 0.016, deep: 0.011, keep: true, clear: (x, y) => THREE.MathUtils.smoothstep((b - a) / 2 - Math.abs(x), 0.0, 0.10) * (0.2 + 0.8 * THREE.MathUtils.smoothstep(y, -0.045, 0.02)) }), (a + b) / 2, 0.06, -2.8), new THREE.Color(1, 1, 1), (x, _y, z) => Math.min(0.9, shadeBefore(x, z) + 0.74 * Math.exp(-(x * x) / 0.75) * THREE.MathUtils.smoothstep(-z, 2.45, 3.20) * (0.88 + 0.5 * noise3(x * 7, 4, z * 7)) + Math.max(0, fbm3(x * 2.6, 1, z * 2.6, 3)) * 0.35)));
  });
  add(mergeGeometries(flags, false)!, hearthStone).name = 'hearth-flags';
  // The bed the flags lie on, and the mortar that fills the joints between them.
  add(tint(place(stoneBlock(4.11, 0.098, 0.955, 330, 0, 0.006), 0.025, 0.049, -2.8), new THREE.Color(1, 1, 1), () => 0.42), mortar, false);
  flags.forEach(g => g.dispose());

  // Mantel: one oak beam with an adzed face.
  const mantel = stoneBlock(4.3, 0.24, 0.42, 501, 0.12, 0.018, 0, 0.05);
  add(place(mantel, 0, 2.66, BREAST.front + 0.17), hewn).name = 'hearth-mantel';

  const bracketOak = timber('hearth-bracket', 'yxz', '#74604f', 'diffuseColor.rgb *= mix(1.0, 0.44, smoothstep(2.480, 2.545, vSurface.y)) * mix(1.0, 1.35, tmArris);', 0.52);
  // Oak brackets carry its ends: a quarter sweep from the front back to the wall.
  const side = new THREE.Shape();
  side.moveTo(0, 0); side.lineTo(0.262, 0); side.lineTo(0.262, -0.040); side.bezierCurveTo(0.206, -0.062, 0.146, -0.14, 0.134, -0.290); side.lineTo(0, -0.31); side.closePath();
  for (const x of [-1.55, 1.55]) {
    const bracket = new THREE.ExtrudeGeometry(side, { depth: 0.150, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 3, curveSegments: 20 });
    add(place(bracket, x + 0.075, 2.546, BREAST.front - 0.03, 0, -Math.PI / 2), bracketOak);
  }

  yield;
  // --- Fire --------------------------------------------------------------------
  const fire = createHearthFire({ intensity: 8.5, inner: 2.2 });
  scene.add(fire.group);
  // Andirons: front posts with ball finials, bars under the logs.
  const andiron: THREE.BufferGeometry[] = [];
  for (const x of [-0.6, 0.6]) {
    const post = new THREE.LatheGeometry([[0, 0], [0.058, 0], [0.058, 0.014], [0.050, 0.020], [0.034, 0.030], [0.026, 0.046], [0.0225, 0.075], [0.0215, 0.150], [0.0215, 0.248], [0.031, 0.255], [0.0325, 0.262], [0.031, 0.269], [0.0215, 0.276], [0.0205, 0.306], [0.029, 0.314], [0.030, 0.320], [0.024, 0.327], [0.015, 0.334], [0, 0.335]].map(([r, h]) => new THREE.Vector2(r, h)), 28);
    andiron.push(place(post, x, 0.12, -3.24));
    andiron.push(place(new THREE.SphereGeometry(0.05, 32, 24), x, 0.495, -3.24));
    andiron.push(place(new THREE.BoxGeometry(0.035, 0.035, 0.62), x, 0.17, -3.55));
    andiron.push(place(new THREE.BoxGeometry(0.03, 0.12, 0.03), x, 0.18, -3.84));
  }
  add(mergeGeometries(andiron.map(g => g.index ? g.toNonIndexed() : g), false)!, iron, false).name = 'hearth-andirons';

  // Where things stand on the floor: a soft dark pool, finer than the shadow map can hold.
  const contactShade = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec2 vUv; void main() { float d = 1.0 - smoothstep(0.30, 1.0, length(vUv)); gl_FragColor = vec4(0.012, 0.006, 0.004, 0.78 * d * d); }',
  });
  const contact = (radius: number, x: number, y: number, z: number, parent: THREE.Object3D = scene) => {
    const m = new THREE.Mesh(new THREE.CircleGeometry(radius, 32), contactShade);
    m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); m.renderOrder = 1; m.name = 'hearth-contact'; parent.add(m); return m;
  };
  { // Between the log store and the breast the wall is all but unlit.
    const nook = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 1.30), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 vUv; void main() { gl_FragColor = vec4(0.012, 0.006, 0.004, 0.90 * smoothstep(0.0, 0.30, vUv.x) * (1.0 - smoothstep(0.52, 1.0, vUv.y))); }',
    }));
    nook.position.set(-2.12, 0.65, -3.955); nook.renderOrder = 1; nook.name = 'hearth-contact'; scene.add(nook);
  }
  // A copper kettle keeping warm at the end of the hearth. Its near side casts the shadow:
  // the far side meets the stone too closely and would leave a lit ring round the base.
  const copper = patchSurface(new THREE.MeshStandardMaterial({ color: '#cf8054', metalness: 0.88, roughness: 0.30, shadowSide: THREE.FrontSide }), {
    key: 'hearth-copper',
    color: 'float cpN = bwFbm3(vSurfaceWorld * 11.0), cpLow = (1.0 - smoothstep(0.11, 0.195, vSurfaceWorld.y + 0.03 * cpN)) * (1.0 - 0.9 * smoothstep(0.145, 0.170, length(vSurfaceWorld.xz - vec2(-1.45, -2.66)))); diffuseColor.rgb *= 0.80 + 0.32 * cpN; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.030, 0.024), 0.75 * cpLow);',
    roughness: 'roughnessFactor = clamp(roughnessFactor + 0.18 * cpN + 0.4 * cpLow, 0.16, 1.0);',
    // The spout stands off the belly and takes its light back.
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.42, 0.15) * (0.10 + 0.12 * smoothstep(-0.4, 0.8, normalize(vSurfaceNormal).y)) * smoothstep(0.148, 0.172, length(vSurfaceWorld.xz - vec2(-1.45, -2.66)));',
  });
  // Swan-neck spout: broad where it is brazed on, slim and lipped at the mouth.
  const neck = new THREE.CatmullRomCurve3([[0.112, 0.070, 0], [0.170, 0.082, 0], [0.208, 0.118, 0], [0.232, 0.168, 0], [0.268, 0.198, 0]].map(q => new THREE.Vector3(...q)));
  const spout = new THREE.TubeGeometry(neck, 40, 1, 24, false);
  for (let i = 0, p = spout.attributes.position; i < p.count; i++) {
    const t = Math.floor(i / 25) / 40, c = neck.getPointAt(t), r = 0.0135 + 0.024 * (1 - t) ** 2.0 + 0.010 * Math.exp(-t * 12) + 0.0035 * THREE.MathUtils.smoothstep(t, 0.93, 1);
    p.setXYZ(i, c.x + (p.getX(i) - c.x) * r, c.y + (p.getY(i) - c.y) * r, c.z + (p.getZ(i) - c.z) * r);
  }
  spout.computeVertexNormals();
  const kettle: THREE.BufferGeometry[] = [
    new THREE.LatheGeometry(new THREE.SplineCurve([[0, 0], [0.13, 0], [0.155, 0.03], [0.16, 0.08], [0.135, 0.15], [0.085, 0.19], [0.07, 0.2]].map(([r, h]) => new THREE.Vector2(r, h))).getPoints(48), 64),
    new THREE.LatheGeometry(new THREE.SplineCurve([[0.078, 0.198], [0.07, 0.21], [0.03, 0.224], [0.01, 0.23], [0.016, 0.246], [0.012, 0.258], [0, 0.262]].map(([r, h]) => new THREE.Vector2(r, h))).getPoints(32), 48),
    spout,
    place(new THREE.TorusGeometry(0.115, 0.0075, 12, 48, Math.PI), 0, 0.19, 0, 0, 0, 0, 1, 1.15, 1),
    new THREE.TorusGeometry(0.080, 0.0045, 8, 56).rotateX(Math.PI / 2).translate(0, 0.197, 0),
  ];
  add(place(mergeGeometries(kettle.map(g => { g.deleteAttribute('uv'); return g.toNonIndexed(); }), false)!, -1.45, 0.125, -2.66, 0, -0.45, 0), copper).receiveShadow = false;
  add(place(new THREE.CircleGeometry(0.0168, 24).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), neck.getTangentAt(1))).translate(0.2655, 0.1964, 0), -1.45, 0.125, -2.66, 0, -0.45, 0), new THREE.MeshBasicMaterial({ color: '#0b0503' }), false); // the dark of its mouth
  kettle.forEach(g => g.dispose());
  contact(0.25, -1.45, 0.139, -2.66); // above the highest grain of the slab

  yield;
  // --- Mantel still life ---------------------------------------------------------
  const mantelLeft = new THREE.Group(), mantelRight = new THREE.Group();
  mantelLeft.userData.dynamic = mantelRight.userData.dynamic = true; scene.add(mantelLeft, mantelRight);
  const vase = add(place(thrown([[0, 0], [0.1, 0.005], [0.13, 0.06], [0.14, 0.18], [0.11, 0.3], [0.065, 0.36], [0.06, 0.4], [0.075, 0.42], [0.06, 0.425], [0.05, 0.4], [0.1, 0.3], [0.12, 0.18], [0.11, 0.05], [0, 0.04]], 96), -1.35, 2.78, -3.18), vaseGlaze);
  vase.name = 'hearth-vase'; mantelLeft.add(vase);
  // Dried grasses: thin curved stems with seed heads, merged.
  const grass: THREE.BufferGeometry[] = [], straw = seeded(0x3ec0); // drawn apart, so that the bunch keeps its fan
  for (let k = 0; k < 13; k++) {
    const a = (k * 0.618 + straw() * 0.12) * Math.PI * 2, lean = 0.05 + straw() * 0.23, height = 0.29 + straw() * 0.20, turn = (straw() - 0.5) * 0.09;
    const out = (reach: number, y: number, side = 0) => new THREE.Vector3(-1.35 + Math.cos(a) * reach - Math.sin(a) * side, y, -3.18 + (Math.sin(a) * reach + Math.cos(a) * side) * 0.7);
    // Up through the neck, then out and over: every stem bends its own way.
    const curve = new THREE.CatmullRomCurve3([out(0.012, 3.125), out(0.034, 3.206), out(0.034 + lean * 0.38, 3.206 + height * 0.5, turn), out(0.034 + lean, 3.206 + height * (0.97 - lean * 0.7), -turn * 0.4)]);
    grass.push(new THREE.TubeGeometry(curve, 18, 0.0026, 8, false));
    const count = 9 + Math.floor(straw() * 8), from = 0.70 + straw() * 0.10;
    for (let s = 0; s < count; s++) {
      const t = s / (count - 1), p = curve.getPoint(from + (1 - from) * t), way = curve.getTangent(from + (1 - from) * t), around = s * 2.4 + k, full = (0.75 + 0.5 * straw()) * (1 - 0.55 * t);
      const seedHead = new THREE.SphereGeometry(1, 10, 7);
      seedHead.scale(0.0056 * full, 0.0165 * full, 0.0056 * full); seedHead.rotateZ(-0.42 * Math.cos(around)); seedHead.rotateX(0.42 * Math.sin(around));
      seedHead.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), way));
      grass.push(seedHead.translate(p.x + Math.cos(around) * 0.0062 * full, p.y, p.z + Math.sin(around) * 0.0062 * full));
    }
  }
  mantelLeft.add(add(mergeGeometries(grass.map(g => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; }), false)!, dried, false));
  // Brass candlesticks with lit candles.
  const candleFlames: THREE.Mesh[] = [];
  const flameMaterial = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uTime; varying vec2 vUv;
      void main(){ vec2 p = vUv - vec2(0.5, 0.0); float h = vUv.y; float w = 0.16 * sin(h * 3.14159) * (1.0 - h * 0.45) + 0.015;
        float sway = sin(uTime * 1.1 + h * 2.0) * 0.012 * h;
        float d = abs(p.x - sway) / w; float core = exp(-d * d * 2.2) * smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.75, 1.0, h));
        vec3 c = mix(vec3(1.0, 0.24, 0.03), vec3(1.0, 0.66, 0.26), smoothstep(0.12, 0.80, core) * (1.0 - 0.75 * smoothstep(0.52, 0.92, h)));
        c *= core * mix(1.1, 4.6, smoothstep(0.06, 0.34, h));
        c += vec3(0.1, 0.2, 0.9) * exp(-d * d * 1.5) * (1.0 - smoothstep(0.0, 0.18, h)) * 0.8;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 0.95), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, uniforms: { uTime: flameMaterial.uniforms.uTime },
    vertexShader: 'varying vec2 vAt; void main(){ vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uTime; varying vec2 vAt;
      void main(){ vec2 a = vAt - vec2(-0.135, 0.05), b = vAt - vec2(0.135, 0.0);
        float glow = exp(-dot(a, a) * 26.0) * (1.0 + 0.10 * sin(uTime * 1.3)) + exp(-dot(b, b) * 26.0) * (1.0 + 0.10 * sin(uTime * 1.1 + 2.0));
        vec2 e = smoothstep(vec2(0.62, 0.47), vec2(0.35, 0.25), abs(vAt));
        gl_FragColor = vec4(vec3(1.0, 0.52, 0.19) * glow * 0.150 * e.x * e.y, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  halo.position.set(1.185, 3.286, -3.13); halo.renderOrder = 1; halo.name = 'hearth-candle-halo'; mantelRight.add(halo);
  // Their light on the chimney: brightens the stone by its own colour, so its relief stays.
  const pool = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.2), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor,
    vertexShader: 'varying vec2 vAt; void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec2 vAt; float lit(vec2 d) { return 1.0 / (1.0 + dot(d, d) * 34.0); } void main() { vec2 e = 1.0 - smoothstep(vec2(0.35, 0.25), vec2(0.75, 0.6), abs(vAt)); gl_FragColor = vec4(vec3(1.0, 0.72, 0.42) * 0.85 * (lit(vAt - vec2(-0.135, 0.0)) + lit(vAt - vec2(0.135, -0.05))) * e.x * e.y, 1.0); }',
  }));
  pool.position.set(1.185, 3.286, -3.235); pool.renderOrder = 0; pool.name = 'hearth-candle-pool'; mantelRight.add(pool);
  const sticks: THREE.BufferGeometry[] = [], candles: THREE.BufferGeometry[] = [], wicks: THREE.BufferGeometry[] = [];
  for (const [x, height] of [[1.05, 0.2], [1.32, 0.15]] as const) {
    const stick = new THREE.LatheGeometry([[0, 0], [0.065, 0], [0.07, 0.012], [0.04, 0.03], [0.018, 0.06], [0.03, 0.09], [0.015, 0.125], [0.020, 0.134], [0.046, 0.142], [0.050, 0.150], [0.046, 0.152], [0.026, 0.147], [0.025, 0.172], [0, 0.172]].map(([r, h]) => new THREE.Vector2(r, h * 1.56)), 40);
    sticks.push(place(stick, x, 2.78, -3.14));
    candles.push(place(new THREE.CylinderGeometry(0.019, 0.02, height, 20), x, 3.041 + height / 2, -3.14));
    wicks.push(place(new THREE.CylinderGeometry(0.0013, 0.0016, 0.016, 6), x, 3.046 + height, -3.139));
    const f = new THREE.Mesh(new THREE.PlaneGeometry(0.062, 0.098), flameMaterial);
    f.position.set(x, 3.041 + height + 0.045, -3.14); f.userData.dynamic = true; f.renderOrder = 4;
    mantelRight.add(f); candleFlames.push(f);
  }
  mantelRight.add(add(mergeGeometries(sticks, false)!, brass), add(mergeGeometries(candles, false)!, wax), add(mergeGeometries(wicks, false)!, new THREE.MeshStandardMaterial({ color: '#15100c', roughness: 1 })));
  sticks.forEach(g => g.dispose()); candles.forEach(g => g.dispose());
  // A small stack of books lying on the mantel.
  const bookGeometries: THREE.BufferGeometry[] = [];
  const pageGeometries: THREE.BufferGeometry[] = [];
  const bookColors = ['#7a3226', '#35564c', '#8c6f3f', '#5d3d30', '#93805c', '#2f5058', '#6f4a30'];
  const colorize = (g: THREE.BufferGeometry, c: THREE.Color) => {
    const n = g.attributes.position.count, colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) colors.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3)); return g;
  };
  const gilt = new THREE.Color('#a98242');
  let draw = random, shelved = true;
  const book = (x: number, y: number, z: number, w: number, h: number, d: number, ry: number, rz = 0) => {
    const c = new THREE.Color(bookColors[Math.floor(draw() * bookColors.length)]), worn = 0.30 + draw() * 0.22, grey = (c.r + c.g + c.b) / 3;
    c.lerp(new THREE.Color(grey * 1.16, grey, grey * 0.80), worn).multiplyScalar((2.10 + draw() * 0.85) * (shelved && y < 0.55 ? 1.34 : 1.08)); // cloth faded by years of lamplight
    const part = (g: THREE.BufferGeometry, dx: number, dy: number, dz: number, color?: THREE.Color, deep = 1) => {
      // Offsets are in the book's own frame.
      const at = new THREE.Vector3(dx, dy, dz).applyEuler(new THREE.Euler(0, ry, rz));
      if (!shelved) { if (color) colorize(g, color); return; }
      const placed = place(g, x + at.x, y + at.y, z + at.z, 0, ry, rz);
      if (color) {
        bookGeometries.push(colorize(placed, color));
        // Light thins out toward the back of the shelf.
        if (deep < 1) { const at = placed.attributes.position, dye = placed.attributes.color; for (let i = 0; i < at.count; i++) { const k = THREE.MathUtils.lerp(deep, 0.80, THREE.MathUtils.smoothstep(at.getZ(i) - z, -d * 0.35, d * 0.52)); dye.setXYZ(i, dye.getX(i) * k, dye.getY(i) * k, dye.getZ(i) * k); } }
      } else pageGeometries.push(placed);
    };
    const seed = Math.floor(draw() * 999);
    if (h < 0.08) {
      // Lying down, fore-edge to the room: boards above and below the pages.
      for (const side of [-1, 1]) part(new RoundedBoxGeometry(w, 0.005, d, 2, 0.002), 0, side * (h / 2 - 0.0025), 0, c);
      part(new RoundedBoxGeometry(w, h, 0.008, 2, 0.003), 0, 0, -d / 2 + 0.004, c);
      part(new THREE.BoxGeometry(w * 0.97, h - 0.01, d * 0.95), 0, 0, 0);
    } else {
      // Standing, spine out: boards either side of a rounded back, pages set in from the top.
      for (const side of [-1, 1]) part(new RoundedBoxGeometry(0.004, h, d - 0.006, 2, 0.0016), side * (w / 2 - 0.002), 0, -0.003, c, 0.16);
      // A frame tooled into the cloth of the boards, seen where a neighbour leans away.
      for (const side of [-1, 1]) for (const end of [-1, 1]) {
        part(new THREE.BoxGeometry(0.0012, h - 0.030, 0.0026), side * (w / 2 + 0.0002), 0, end * (d / 2 - 0.018) - 0.003, c.clone().multiplyScalar(0.62), 0.16);
        part(new THREE.BoxGeometry(0.0012, 0.0026, d - 0.038), side * (w / 2 + 0.0002), end * (h / 2 - 0.016), -0.003, c.clone().multiplyScalar(0.62), 0.16);
      }
      const back = new THREE.CylinderGeometry(w / 2, w / 2, h, 14, 14, false, -Math.PI / 2, Math.PI); back.scale(1, 1, 0.55);
      const heights = Array.from({ length: back.attributes.position.count }, (_, i) => back.attributes.position.getY(i) / h), backX = Array.from({ length: heights.length }, (_, i) => Math.abs(back.attributes.position.getX(i)) / (w / 2));
      part(back, 0, 0, d / 2 - 0.006, c);
      // Handled for years: rubbed pale at head and tail, a little faded between.
      const dye = back.attributes.color;
      heights.forEach((f, i) => { const round = backX[i], k = (1.30 - 1.02 * round ** 2.6) * (1 + 0.20 * f) + 0.75 * (1 - round) * Math.exp(-(0.5 - Math.abs(f)) * 26) + 0.22 * noise3(f * 7, seed, w * 90); dye.setXYZ(i, dye.getX(i) * k + 0.012 * (k - 1), dye.getY(i) * k + 0.010 * (k - 1), dye.getZ(i) * k + 0.006 * (k - 1)); });
      part(new THREE.BoxGeometry(w - 0.006, h - 0.009, d - 0.02), 0, 0, -0.006);
      const band = (f: number, tall: number, color: THREE.Color, proud: number) => { const g = new THREE.CylinderGeometry(w / 2 + proud, w / 2 + proud, tall, 12, 1, false, -Math.PI / 2, Math.PI); g.scale(1, 1, 0.55); part(g, 0, h * f, d / 2 - 0.006, color); };
      const style = seed % 4;
      if (style < 2) for (const f of [0.34, 0.12, -0.12, -0.34]) band(f, 0.006, c.clone().multiplyScalar(0.8), 0.0018); // raised cords
      if (style === 2) band(0.23, h * 0.11, new THREE.Color('#a8946c'), 0.0008); // title label
      if (style === 1) for (const [f, tall] of [[0.285, 0.0035], [0.23, 0.013], [0.175, 0.0035]]) band(f, tall, gilt, 0.0009); // or a title in gilt between two rules
      if (style === 0 || style === 2) for (const f of [0.40, -0.40]) band(f, 0.0045, gilt, 0.001);
    }
  };
  book(0.42, 2.8, -3.2, 0.3, 0.04, 0.22, 0.12); book(0.45, 2.84, -3.19, 0.27, 0.035, 0.2, -0.05);
  // Bookcase to the right of the breast, with a small lamp and a painting.
  const caseX = 2.95, caseZ = -3.78;
  add(place(stoneBlock(1.5, 0.04, 0.38, 77, -0.42, 0.018), caseX, 1.1, caseZ), shelfOak);
  for (const yy of [0.04, 0.56]) add(place(stoneBlock(1.488, 0.035, 0.36, 78 + yy, -0.42, 0.018), caseX, yy, caseZ), shelfOak);
  for (const side of [-1, 1]) add(place(stoneBlock(0.04, 1.10, 0.38, 79 + side, -0.60, 0.012), caseX + side * 0.73, 0.55, caseZ), shelfSide);
  add(place(stoneBlock(1.43, 0.046, 0.02, 83, -0.42, 0.014), caseX, 0.014, caseZ + 0.172), shelfOak); // a plinth squares its foot
  add(place(new THREE.PlaneGeometry(1.44, 1.08), caseX, 0.56, -3.97), shelfOak, false);
  // Room is left on each shelf for something other than a row of spines.
  const gaps = [[0.06, 0.20, 0.47], [0.58, -0.20, 0.02]];
  for (const shelf of [0.06, 0.58]) {
    const [, from, to] = gaps.find(g => g[0] === shelf)!;
    let x = caseX - 0.69;
    let leant = random() < 0.5, support = 0;
    while (x < caseX + 0.66) {
      const w = 0.025 + random() * 0.035, d = 0.2 + random() * 0.08, h = Math.max(support, 0.295 + random() * 0.125); support = 0;
      shelved = x + w < caseX + from || x > caseX + to;
      if (!leant && x > caseX - 0.35 && x < caseX + 0.3 && (x + 0.20 < caseX + from || x > caseX + to)) { // one book per shelf leans on its neighbour
        const tilt = 0.11 + random() * 0.07, along = w * Math.cos(tilt) + h * Math.sin(tilt);
        book(x + along / 2, shelf + 0.018 + (h * Math.cos(tilt) + w * Math.sin(tilt)) / 2, caseZ + 0.02, w, h, d, 0, -tilt);
        x += along + 0.001; support = h * Math.cos(tilt) + 0.012; leant = true; continue;
      }
      book(x + w / 2, shelf + h / 2 + 0.018, caseZ + 0.02 + (random() - 0.5) * 0.055, w, h, d, (random() - 0.5) * 0.05);
      x += w + 0.002;
    }
  }
  shelved = true; draw = seeded(0x71c3);
  for (let k = 0, y = 0.078; k < 5; k++) { const tall = [0.046, 0.034, 0.052, 0.030, 0.038][k]; book(caseX + 0.335 + (draw() - 0.5) * 0.020, y + tall / 2, caseZ + 0.045 + (draw() - 0.5) * 0.02, [0.252, 0.244, 0.222, 0.214, 0.186][k], tall, 0.19 - k * 0.006, (k % 2 ? 0 : Math.PI) + (draw() - 0.5) * 0.16); y += tall + 0.0006; }
  add(place(thrown([[0, 0], [0.050, 0.003], [0.078, 0.040], [0.084, 0.085], [0.066, 0.140], [0.046, 0.166], [0.050, 0.186], [0.043, 0.186], [0.038, 0.166], [0, 0.150]], 56), caseX - 0.09, 0.598, caseZ + 0.06), vaseGlaze);
  add(mergeGeometries(bookGeometries.map(g => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; }), false)!, bookCloth);
  add(mergeGeometries(pageGeometries.map(g => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; }), false)!, new THREE.MeshStandardMaterial({ color: '#a8946e', roughness: 0.95 }));
  bookGeometries.forEach(g => g.dispose()); pageGeometries.forEach(g => g.dispose());
  // A glazed jug on the bookcase.
  add(place(thrown([[0, 0], [0.08, 0.004], [0.1, 0.06], [0.1, 0.16], [0.07, 0.24], [0.06, 0.28], [0.07, 0.3], [0.055, 0.3], [0.05, 0.27], [0.09, 0.17], [0.09, 0.06], [0, 0.05]], 96), caseX + 0.35, 1.12, caseZ), blueGlaze);

  yield;
  // --- Log store at the left of the breast --------------------------------------
  // Split and round billets: rings centred on each pith, bark on the round outside.
  const splitWood = patchSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, vertexColors: true }), {
    key: 'hearth-splitwood', localAttribute: true,
    // Vertex colour carries each billet's radius (r, tenths of a metre), tone (g) and seed (b).
    color: `
vec3 swP = vSurface, swB = vColor.rgb;
float swR = length(swP.xy), swRadius = swB.r * 0.1, swA = atan(swP.y, swP.x), swSeed = swB.b * 40.0;
// A split is a wedge out of a thicker trunk, whose heart lay near one of its corners or beyond it.
float swRiven = step(1.2, swB.r); vec2 swPith = swRadius * mix(0.20 * vec2(sin(swSeed * 2.1), cos(swSeed * 3.3)), 0.44 * vec2(sin(swSeed * 2.1), cos(swSeed * 2.1)), swRiven);
vec3 swN = normalize(vSurfaceNormal);
float swEnd = smoothstep(0.6, 0.8, abs(swN.z)), swPixel = length(fwidth(swP));
float swSoft = max(0.02, 0.35 * swPixel / swRadius); // the bark's edge is never finer than the pixels
float swSide = (1.0 - swEnd) * smoothstep(0.86, 0.94, swR / swRadius);
float swTurn = (length((swP.xy - swPith) * vec2(1.0, 1.0 + 0.22 * sin(swSeed * 5.1))) + 0.006 * bwNoise(vec3(swP.xy * 14.0, swSeed)));
float swYears = mix(26.0, 74.0, fract(swB.b * 17.1)); // rings to the metre: slow and fast growers
swTurn = swTurn * swYears + 1.1 * bwNoise(vec3(swTurn * 24.0, swSeed, 2.0));
float swRing = mix(smoothstep(0.25, 0.75, bwNoise(vec3(swTurn * 0.24, swSeed, 5.0))), smoothstep(0.30, 0.85, fract(swTurn)) * (1.0 - smoothstep(0.92, 1.0, fract(swTurn))), bwResolve(swPixel * swYears)); // finer than the pixels they would weave a grid: there the lean and the good years show, several rings together
// Drying splits run out from the pith; the heart is darker than the sapwood.
float swSplit = 0.0;
for (int i = 0; i < 3; i++) {
  float k = float(i), at = fract(sin(swSeed * 3.7 + k * 12.9) * 437.5) * 6.2832, run = fract(sin(swSeed * 7.1 + k * 4.3) * 931.7);
  vec2 dir = vec2(cos(at), sin(at));
  float along = dot(swP.xy, dir) / swRadius, off = abs(dot(swP.xy, vec2(-dir.y, dir.x)) + (0.0110 * bwNoise(vec3(swP.xy * 19.0, swSeed + k))));
  float wide = mix(0.0001, 0.0024, clamp(along, 0.0, 1.0)) + swPixel * 0.2;
  swSplit = max(swSplit, step(0.74 + 0.09 * k, run) * (1.0 - smoothstep(wide * 0.5, wide * 1.3 + swPixel * 0.5, off)) * smoothstep(0.02, 0.10, along) * (1.0 - smoothstep(0.10 + 0.75 * run * run, 0.34 + 0.75 * run * run, along)) * (1.0 - smoothstep(0.78, 0.88, along)));
}
swSplit *= 1.0 - swRiven;
float swHeart = length(swP.xy - swPith) / swRadius;
vec3 swCut = mix(mix(vec3(0.36, 0.215, 0.120), vec3(0.60, 0.44, 0.28), 0.25 + 0.75 * fract(swB.b * 5.7)), vec3(0.64, 0.475, 0.305), smoothstep(0.10 + 0.45 * swB.g, 0.55 + 0.40 * swB.g, swHeart + 0.10 * bwNoise(vec3(swP.xy * 30.0, swSeed)))) * mix(1.05, 0.83, swRing) * (0.92 + 0.22 * bwNoise(vec3(swP.xy * 60.0, swSeed)));
// Some were cut last winter and have gone grey, some are fresh; the saw left its strokes across them.
float swAge = fract(swB.b * 13.7), swSaw = swP.x * cos(swSeed * 9.0) + swP.y * sin(swSeed * 9.0);
swCut = mix(swCut, vec3(dot(swCut, vec3(0.36, 0.44, 0.20))) * vec3(0.92, 0.86, 0.80), 0.78 * smoothstep(0.62, 0.90, swAge));
swCut *= mix(1.10, 0.78, smoothstep(0.35, 0.85, fract(swAge * 5.3)));
swCut *= 1.0 + 0.10 * bwSeen(vec3(swSaw * 210.0, swSeed, 4.0), bwResolve(swPixel * 150.0));
swCut *= 1.0 - 0.40 * swSplit;
swCut = mix(swCut, vec3(0.255, 0.182, 0.130) * (0.80 + 0.7 * bwNoise(vec3(swP.xy * 90.0, swSeed))), smoothstep(-swSoft, swSoft, swR / swRadius - 0.895 - 0.03 * swB.b + 0.02 * bwNoise(vec3(swP.xy * 40.0, swSeed))));
float swFibre = bwNoise(vec3(swP.xy * 55.0, swP.z * 3.5)), swPlate = bwRidged(vec3(swP.xy * 30.0, swP.z * 6.0));
float swTorn = bwNoise(vec3(swP.xy * 130.0, swP.z * 2.2 + swSeed)), swSliver = bwRidged(vec3(swP.xy * 46.0, swP.z * 1.4 + swSeed));
vec3 swFlank = mix(vec3(0.270, 0.176, 0.108) * (0.80 + 0.30 * swFibre + 0.42 * swTorn * bwResolve(swPixel * 60.0) - 0.30 * smoothstep(0.72, 0.95, swSliver) * bwResolve(swPixel * 46.0)) * (1.0 + 0.30 * bwNoise(vec3(swP.xy * 24.0, swP.z * 1.8))), mix(vec3(0.075, 0.052, 0.038), vec3(0.24, 0.175, 0.125), swPlate), swSide);
diffuseColor.rgb = mix(swFlank, swCut, swEnd) * mix(vec3(0.80, 0.75, 0.71), vec3(1.70, 1.58, 1.42), fract(swB.g * 7.3)) * mix(vec3(0.70, 0.72, 0.80), vec3(1.62, 1.44, 1.20), smoothstep(-3.80, -2.05, vSurfaceWorld.x + 0.10 * swN.x)) * (1.0 + 1.3 * (1.0 - swEnd) * smoothstep(0.35, 0.90, swN.y) * smoothstep(0.80, 0.92, vSurfaceWorld.y));
// Little light finds its way in between the rounds.
diffuseColor.rgb *= mix(0.10 + 0.90 * exp(-max(0.0, 3.780 - mod(swP.z + 3.55, 7.1)) / 0.016), 1.0, max(swEnd, smoothstep(-0.10, 0.45, swN.y) * smoothstep(0.84, 0.92, vSurfaceWorld.y)));`,
    height: '(1.0 - swEnd) * mix(swFibre * 0.0008, swPlate * 0.004, swSide) - swEnd * swSplit * 0.0012 * (1.0 - smoothstep(0.0004, 0.0010, swPixel))',
  });
  const billets: THREE.BufferGeometry[] = [];
  // Settle billets one by one: each comes to rest in the lowest hollow it fits.
  const bin = { x0: -3.79, x1: -2.11, y0: 0.075, top: 1.02 };
  const stack: Array<{ x: number; y: number; r: number; stick?: boolean }> = [];
  for (let tries = 0; tries < 260; tries++) {
    const r = 0.050 + random() ** 1.25 * 0.056;
    let x = 0, y = Infinity;
    const settle = (cx: number, cy: number) => {
      if (cy >= y || cx < bin.x0 + r - 1e-6 || cx > bin.x1 - r + 1e-6 || cy < bin.y0 + r - 1e-6) return;
      for (const o of stack) if ((o.x - cx) ** 2 + (o.y - cy) ** 2 < (o.r + r) ** 2 - 1e-7) return;
      x = cx; y = cy;
    };
    settle(bin.x0 + r, bin.y0 + r);
    for (const o of stack) {
      const reach = o.r + r;
      const drop = bin.y0 + r - o.y; // resting on the rack, against o
      if (Math.abs(drop) < reach) for (const side of [-1, 1]) settle(o.x + side * Math.sqrt(reach * reach - drop * drop), bin.y0 + r);
      for (const wall of [bin.x0 + r, bin.x1 - r]) if (Math.abs(wall - o.x) < reach) settle(wall, o.y + Math.sqrt(reach * reach - (wall - o.x) ** 2));
      for (const q of stack) {
        const dx = q.x - o.x, dy = q.y - o.y, d = Math.hypot(dx, dy), far = q.r + r;
        if (dx <= 0 || d > reach + far) continue; // in the hollow between two
        const along = (reach * reach - far * far + d * d) / (2 * d), up = Math.sqrt(Math.max(0, reach * reach - along * along));
        settle(o.x + (dx * along - dy * up) / d, o.y + (dy * along + dx * up) / d);
      }
    }
    if (y + r < bin.top) stack.push({ x, y, r });
  }
  // One round in three was split with the axe: which faces, and how far from the pith.
  const cutsOf = (row: number, r: number, open: boolean): Array<[number, number]> => {
    // On top of the stack the split side looks up and toward the fire.
    return open && r >= 0.056 && bell(row * 4.7 + 1.3) < 0.36 ? [[0.40 + 0.75 * bell(row * 6.7), 0.10 + 0.30 * bell(row * 2.3)]] : [];
  };
  const cuts = stack.map((o, row) => cutsOf(row, o.r, o.y + o.r > 0.88));
  const clearOf = (x: number, y: number, r: number) => (o: { x: number; y: number; r: number }, row: number) => Math.max(Math.hypot(o.x - x, o.y - y) - o.r - r, ...(cuts[row] ?? []).map(([face, keep]) => (x - o.x) * Math.cos(face) + (y - o.y) * Math.sin(face) - keep * o.r - r));
  // The hollows the rounds leave are filled, the widest first: thinner rounds where one fits, split kindling in the rest.
  const splits: typeof stack = [];
  for (let r = 0.056; r > 0.021; r -= 0.004) for (let y = bin.y0 + r; y < 0.92; y += 0.009) for (let x = bin.x0 + r; x < bin.x1 - r; x += 0.009) {
    let near = (x + r > bin.x1 - 0.014 ? 1 : 0) + (x - r < bin.x0 + 0.014 ? 1 : 0) + (y - r < bin.y0 + 0.012 ? 1 : 0);
    const gapTo = clearOf(x, y, r);
    if ([...stack, ...splits].every((o, row) => { const gap = gapTo(o, row); if (gap < 0.012) near++; return gap > -0.002; }) && near > 2 && stack.some(o => o.y > y && Math.abs(o.x - x) < o.r + r)) splits.push({ x, y, r });
  }
  const pieces = [...stack, ...splits];
  const riven = pieces.map((o, row) => row >= stack.length && o.r < 0.030);
  // A split lies on whatever is next to it: its faces are the flats that just touch the neighbours, and between those the
  // three or four the axe left. So it always rests on something and never runs into it.
  const wedge = (row: number) => {
    const o = pieces[row], n = bell(row * 5.9) < 0.6 ? 3 : 4, turn = bell(row * 2.9) * Math.PI * 2, faces: Array<[number, number, number]> = [[1, 0, bin.x1 - 0.004 - o.x], [-1, 0, o.x - bin.x0 - 0.004], [0, -1, o.y - bin.y0]];
    for (let i = 0; i < n; i++) { const a = turn + (i + 0.36 * (bell(row * 3.1 + i * 7.7) - 0.5)) / n * Math.PI * 2; faces.push([Math.cos(a), Math.sin(a), o.r]); }
    pieces.forEach((q, other) => {
      const dx = q.x - o.x, dy = q.y - o.y, far = Math.hypot(dx, dy);
      if (other !== row && far < q.r + o.r * 3) faces.push([dx / far, dy / far, riven[other] ? (far + o.r - q.r) / 2 - 0.0012 : far - q.r * 1.035]);
    });
    let outline = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector2(x, y).multiplyScalar(o.r * 3));
    for (const [nx, ny, reach] of faces) outline = outline.flatMap((at, i) => {
      const next = outline[(i + 1) % outline.length], here = at.x * nx + at.y * ny - reach, there = next.x * nx + next.y * ny - reach;
      return [...(here <= 0 ? [at] : []), ...(here * there < 0 ? [at.clone().lerp(next, here / (here - there))] : [])];
    });
    return outline.flatMap((at, i) => Array.from({ length: 6 }, (_, k) => at.clone().lerp(outline[(i + 1) % outline.length], (k + 0.12) / 6).multiplyScalar(0.985 + 0.018 * noise3(i + k * 0.31, row, 5))));
  };
  // Rounds, each just touching the next.
  pieces.forEach(({ x: lx, y: ly, r }, row) => {
    const round = !riven[row], oval = 0.034 * bell(row * 8.3), lie = bell(row * 2.9) * Math.PI; // few trunks are round
    const split = cuts[row] ?? [];
    const billet = round ? [] : wedge(row);
    if (!round && billet.length < 3) return;
    const shape = new THREE.Shape(round ? Array.from({ length: 64 }, (_, i) => {
      const a = i / 64 * Math.PI * 2, u = Math.cos(a), v = Math.sin(a);
      const at = new THREE.Vector2(u, v).multiplyScalar(r * (1.0 - oval + oval * Math.cos(2 * (a - lie)) + 0.060 * noise3(u * 1.3, v * 1.3, row * 3.7) + 0.026 * noise3(u * 3.2, v * 3.2, row)));
      // Split with the axe along one or two faces: nearly flat, a little torn.
      // Two faces meet in one edge: cutting the second must not push the wood back out through the first.
      for (let pass = 0; pass < 7; pass++) for (const [face, keep] of split) { const over = at.x * Math.cos(face) + at.y * Math.sin(face) - r * (keep + 0.035 * noise3(at.x / r * 2.1, at.y / r * 2.1, row * 1.9)); if (over > 0) { at.x -= Math.cos(face) * over; at.y -= Math.sin(face) * over; } }
      return at;
    }) : billet);
    shape.closePath();
    const len = 0.47 + (row < stack.length ? random() : bell(row * 1.3)) * 0.02, jut = (row < stack.length ? random() : bell(row * 7.1)) - (round ? 0.5 : 0.9);
    const g = new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: true, bevelSize: -0.0022, bevelThickness: 0.003, bevelSegments: 1, curveSegments: 1 });
    g.translate(0, 0, -len / 2); g.deleteAttribute('uv'); g.computeVertexNormals();
    withLocalFrame(g);
    // Each billet's own offset along the grain keeps neighbouring pieces distinct.
    const local = g.getAttribute('surfaceLocal');
    for (let i = 0; i < local.count; i++) local.setZ(i, local.getZ(i) + row * 7.1);
    const tag = [round ? r * 9.8 : 1.6, round ? bell(row * 3.3) : 0.02, bell(row * 6.1)]; // a split shows the heart of a thicker trunk, and no bark
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).map((_, i) => tag[i % 3]), 3));
    billets.push(place(g, lx, ly, -3.665 + jut * 0.040 - (round ? 0 : 0.026)));
  });
  add(mergeGeometries(billets, false)!, splitWood).name = 'hearth-logstore';
  billets.forEach(g => g.dispose());
  add(place(new THREE.BoxGeometry(1.60, 0.86, 0.02), -3.03, 0.47, -3.97), beam, false); // dark boards behind the stack and at its ends
  const rackShade = new THREE.MeshStandardMaterial({ color: '#3b281b', roughness: 0.95 });
  add(place(new THREE.BoxGeometry(0.018, 0.86, 0.50), -3.835, 0.47, -3.72), rackShade, false);
  // Low iron rack holding the stack.
  for (const x of [-3.82, -2.08]) for (const z of [-3.88, -3.46]) add(place(new THREE.CylinderGeometry(0.012, 0.012, 1.1, 8), x, 0.55, z), iron);
  for (const z of [-3.88, -3.46]) add(place(new THREE.CylinderGeometry(0.012, 0.012, 1.74, 8), -2.95, 0.050, z, 0, 0, Math.PI / 2), iron);

  // Fire tools on a stand against the left pier.
  const toolsX = -1.74, toolsZ = -2.9;
  add(place(new THREE.CylinderGeometry(0.14, 0.16, 0.03, 32), toolsX, 0.135, toolsZ), toolIron, false);
  add(place(new THREE.CylinderGeometry(0.013, 0.016, 0.82, 10), toolsX, 0.56, toolsZ), toolIron, false);
  add(place(new THREE.TorusGeometry(0.06, 0.009, 8, 24), toolsX, 0.96, toolsZ, 0, 0.3), toolIron, false);
  for (let i = 0; i < 3; i++) {
    const a = i / 3 * Math.PI * 2 + 0.4;
    const tx = toolsX + Math.cos(a) * 0.05, tz = toolsZ + Math.sin(a) * 0.05;
    add(place(new THREE.CylinderGeometry(0.008, 0.008, 0.74, 8), tx, 0.55, tz, Math.sin(a) * 0.05, 0, -Math.cos(a) * 0.05), toolIron, false);
    add(place(new THREE.SphereGeometry(0.018, 12, 8), tx, 0.93, tz), brass, false);
    if (i === 0) {
      // The shovel: a shallow pan of sheet iron, hollow side to the room.
      const arc = (r: number, back: boolean) => Array.from({ length: 13 }, (_, k) => { const b = (back ? 1 - k / 12 : k / 12) * 1.7 - 0.85; return new THREE.Vector2(Math.sin(b) * r, Math.cos(b) * r); });
      const pan = new THREE.ExtrudeGeometry(new THREE.Shape([...arc(0.084, true), ...arc(0.079, false)]), { depth: 0.15, bevelEnabled: false });
      add(place(pan.rotateX(-Math.PI / 2).translate(0, -0.075, 0.075), tx - 0.01, 0.235, tz + 0.04, 0, 0.35), iron, false);
    }
  }

  // Table lamp on the bookcase: glazed foot, linen shade lit from inside.
  const lampX = 2.52, lampY = 1.12, lampZ = -3.76;
  add(place(new THREE.LatheGeometry(new THREE.SplineCurve([[0, 0], [0.072, 0.002], [0.078, 0.016], [0.060, 0.045], [0.084, 0.105], [0.090, 0.155], [0.070, 0.215], [0.034, 0.262], [0.017, 0.295], [0.014, 0.36]].map(([r, h]) => new THREE.Vector2(r, h))).getPoints(56), 56), lampX, lampY, lampZ), cupGlaze);
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.175, 0.23, 56, 1, true), linenShade);
  shade.position.set(lampX, lampY + 0.42, lampZ); shade.castShadow = false; scene.add(shade);
  const shadeInside = new THREE.Mesh(shade.geometry, new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffb06a').multiplyScalar(0.62), side: THREE.BackSide }));
  shadeInside.position.copy(shade.position); shadeInside.scale.set(0.985, 1, 0.985); scene.add(shadeInside);
  for (const [r, y] of [[0.105, 0.535], [0.175, 0.305]] as const) add(place(new THREE.TorusGeometry(r, 0.0055, 10, 64), lampX, lampY + y, lampZ, Math.PI / 2), linenTrim, false);
  const lampLight = new THREE.PointLight('#ffc78c', 0.62, 0, 2);
  lampLight.position.set(lampX + 0.05, lampY + 0.42, lampZ + 0.13); scene.add(lampLight);

  // A small landscape in an oak frame, picked out by the lamp.
  const paintX = 3.27, paintY = 2.27, paintW = 1.02, paintH = 0.735;
  const canvas = patchSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.7 }), {
    key: 'hearth-painting',
    color: `
vec2 ptP = vSurfaceUv; vec2 ptLie = vec2(ptP.x + 0.35 * ptP.y, ptP.y - 0.16 * ptP.x + 0.050 * bwNoise(vec3(ptP * vec2(3.4, 4.0), 2.0)));
float ptBrush = 0.34 * bwNoise(vec3(ptLie * vec2(27.0, 58.0), 1.0)) + 0.30 * bwNoise(vec3(ptLie.yx * vec2(41.0, 19.0) + 7.0, 5.0)) + 0.26 * bwNoise(vec3(ptLie * vec2(48.0, 150.0), 3.0)), ptWash = bwFbm3(vec3(ptP * vec2(3.0, 7.0), 4.0));
// Strokes: every dab takes the colour under its own centre, so edges stay painterly.
vec2 ptQ = ptP + 0.013 * vec2(ptBrush, bwNoise(vec3(ptP * vec2(34.0, 44.0), 9.0)));
float ptSun = length((ptQ - vec2(0.62, 0.555)) * vec2(1.39, 1.0));
vec3 ptC = mix(vec3(0.86, 0.50, 0.22), vec3(0.22, 0.34, 0.46), smoothstep(0.50, 0.98, ptQ.y + 0.12 * ptWash));
ptC = mix(ptC, vec3(0.78, 0.44, 0.34), 0.7 * smoothstep(0.05, 0.4, bwFbm3(vec3(ptQ * vec2(2.4, 11.0), 6.0))) * smoothstep(0.56, 0.72, ptQ.y));
ptC += vec3(0.46, 0.25, 0.07) * exp(-ptSun * 5.0) + vec3(1.10, 0.86, 0.42) * exp(-ptSun * ptSun * 520.0);
float ptFar = 0.525 + 0.075 * bwNoise(vec3(ptQ.x * 3.1, 2.0, 0.0)), ptShore = 0.40;
ptC = mix(ptC, vec3(0.31, 0.32, 0.40), 1.0 - smoothstep(0.0, 0.010, ptQ.y - ptFar));
// The lake gives the sky back, broken by level ripples, with a path of light under the sun.
vec3 ptLake = mix(vec3(0.62, 0.40, 0.24), vec3(0.16, 0.25, 0.33), (1.0 - smoothstep(0.12, 0.40, ptQ.y))) * (0.86 + 0.30 * bwNoise(vec3(ptQ.x * 5.0, ptQ.y * 95.0, 3.0)));
ptLake += vec3(1.05, 0.62, 0.22) * exp(-pow(abs((ptQ.x - 0.62) * (11.0 + 26.0 * ptQ.y)), 2.0)) * (0.5 + 0.7 * bwNoise(vec3(ptQ.x * 12.0, ptQ.y * 120.0, 8.0)));
ptC = mix(ptC, ptLake, 1.0 - smoothstep(0.0, 0.008, ptQ.y - ptShore));
// Firs on both banks.
float ptFir = 0.0, ptLitSide = 0.0;
for (int i = 0; i < 9; i++) {
  float k = float(i), at = i < 5 ? 0.015 + k * 0.058 + 0.022 * sin(k * 5.3) : 0.77 + (k - 5.0) * 0.070 + 0.024 * sin(k * 4.1), tall = 0.10 + 0.50 * pow(abs(sin(k * 2.9 + 1.1)), 1.6) - 0.10 * smoothstep(0.12, 0.3, at) * (1.0 - step(0.5, at));
  float up = (ptQ.y - 0.22) / (tall + 0.10), wide = (0.034 + 0.080 * tall) * (1.0 - up) * (0.62 + 0.46 * (1.0 - fract(up * (4.0 + 9.0 * tall))));
  float inside = step(0.0, up) * step(up, 1.0) * (1.0 - smoothstep(-0.004, 0.004, abs(ptP.x - at) - max(wide, 0.0)));
  ptLitSide = mix(ptLitSide, (ptP.x - at) * sign(0.62 - at) / max(wide, 0.003), inside); ptFir = max(ptFir, inside);
}
ptC = mix(ptC, mix(vec3(0.046, 0.074, 0.070), vec3(0.260, 0.180, 0.082), 0.75 * smoothstep(0.0, 0.9, ptLitSide + 0.9 * ptBrush)) * (1.0 + 0.8 * ptBrush), ptFir * 0.95);
// The near bank: grass laid in upright strokes, warm where the low sun reaches it.
float ptBank = 0.19 + 0.17 * (1.0 - smoothstep(0.04, 0.46, ptQ.x)) + 0.16 * smoothstep(0.68, 0.98, ptQ.x) + 0.012 * bwNoise(vec3(ptP.x * 60.0, 1.0, 5.0));
float ptBlade = bwNoise(vec3(ptP.x * 85.0 + 5.0 * ptP.y, ptP.y * 11.0, 5.0));
vec3 ptGrass = mix(vec3(0.115, 0.120, 0.065), vec3(0.40, 0.27, 0.105), smoothstep(0.0, 0.30, ptBank - ptQ.y) * 0.45 + 0.35 * exp(-pow(abs((ptQ.x - 0.6) * 3.0), 2.0))) * (1.0 + 0.32 * ptBlade);
ptGrass *= 1.0 - 0.42 * smoothstep(0.05, 0.40, bwNoise(vec3(ptP * vec2(8.0, 17.0), 14.0)));
ptGrass = mix(ptGrass, mix(vec3(0.66, 0.42, 0.16), vec3(0.52, 0.24, 0.17), step(0.0, bwNoise(vec3(ptP * 19.0, 33.0)))), 0.62 * smoothstep(0.10, 0.30, bwNoise(vec3(ptP * vec2(74.0, 58.0), 12.0))) * smoothstep(0.02, 0.30, bwNoise(vec3(ptP * vec2(8.0, 15.0), 41.0))) * smoothstep(0.01, 0.07, ptBank - ptQ.y));
ptC = mix(ptC, ptGrass, 1.0 - smoothstep(0.0, 0.012, ptQ.y - ptBank));
float ptLip = min(min(ptP.x, 1.0 - ptP.x) * 1.39, min(ptP.y, 1.0 - ptP.y));
diffuseColor.rgb = mix(vec3(0.62, 0.41, 0.17) * (0.8 + 0.5 * ptBrush), ptC * (0.96 + 0.58 * ptBrush + 0.34 * ptWash) * (1.80 - 0.44 * ptP.x), smoothstep(0.018, 0.024, ptLip)) * mix(0.35, 1.0, smoothstep(0.0, 0.006, abs(ptLip - 0.022)));`,
    relief: 'return bwNoise(vec3(p.x * 40.0, p.y * 90.0, 1.0)) * 0.0004;',
  });
  add(place(new THREE.PlaneGeometry(paintW, paintH), paintX, paintY, -3.966), canvas, false);
  const moulding = (outer: number, inner: number, depth: number, round: number) => {
    const w = paintW / 2, h = paintH / 2, shape = new THREE.Shape(), hole = new THREE.Path();
    shape.moveTo(-w - outer, -h - outer).lineTo(w + outer, -h - outer).lineTo(w + outer, h + outer).lineTo(-w - outer, h + outer).closePath();
    hole.moveTo(-w - inner, -h - inner).lineTo(-w - inner, h + inner).lineTo(w + inner, h + inner).lineTo(w + inner, -h - inner).closePath();
    shape.holes.push(hole);
    return place(new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: round, bevelThickness: round, bevelSegments: 5, curveSegments: 1 }), paintX, paintY, -3.985);
  };
  add(moulding(0.058, 0.022, 0.026, 0.011), oak); add(moulding(0.016, 0.004, 0.018, 0.006), oak);

  yield;
  // --- Window onto the blue evening, left of the breast ----------------------------
  const win = { x: -3.34, y: 2.06, w: 1.02, h: 1.4 };
  const pane = createEveningPane(win.w, win.h, detailTime);
  pane.position.set(win.x, win.y, -3.985); pane.name = 'hearth-evening'; scene.add(pane);
  const painted = createWoodMaterial('#bfb094', { key: 'hearth-window', axis: 'y', rings: 30, figure: 0.05, pores: 0, wear: 0.35, bump: 0.1, roughness: 0.5 });
  // Square-cut joinery: every member has a flat face, a rebate toward the glass and arrises just taken off.
  const joinery = (w: number, h: number, d: number, x: number, y: number, z: number, arris = 0.0022) => add(place(new RoundedBoxGeometry(w, h, d, 2, arris), x, y, z), painted);
  for (const side of [-1, 1]) {
    joinery(0.056, win.h + 0.17, 0.090, win.x + side * (win.w / 2 + 0.030), win.y, -3.955); joinery(0.016, win.h, 0.040, win.x + side * (win.w / 2 - 0.006), win.y, -3.965);
    joinery(win.w + 0.004, 0.076, 0.086, win.x, win.y + side * (win.h / 2 + 0.040), -3.955); joinery(win.w, 0.016, 0.040, win.x, win.y + side * (win.h / 2 - 0.006), -3.965);
  }
  joinery(0.048, win.h, 0.036, win.x, win.y, -3.968); joinery(0.022, win.h, 0.056, win.x, win.y, -3.964);
  for (const f of [-1 / 6, 1 / 6]) { joinery(win.w, 0.026, 0.026, win.x, win.y + win.h * f, -3.971); joinery(win.w, 0.011, 0.040, win.x, win.y + win.h * f, -3.967); }
  add(place(stoneBlock(win.w + 0.03, 0.045, 0.14, 627, 0, 0.012), win.x - 0.035, win.y - win.h / 2 - 0.085, -3.93), painted);
  const curtain = createFabricMaterial('#cdbfa8', { key: 'hearth-curtain', weave: 'plain', threads: [260, 260], heather: 0.9, fuzz: 0.7, threadContrast: 0.9, depth: 0.0010, sheen: 0.10, sheenColor: '#e8d2ae', roughness: 0.97,
    // A farmhouse check: madder and slate lines on oatmeal linen, slubbed both ways. Lines finer than a pixel dim, they never break up.
    patternHeader: 'float cuLine(float x, float period, float w, float px) { float d = abs(fract(x / period) - 0.5) * period; return (clamp((0.5 * w - d) / px + 0.5, 0.0, 1.0) - clamp((-0.5 * w - d) / px + 0.5, 0.0, 1.0)); }',
    pattern: `
vec2 cuPx = max(fwidth(fbUv), vec2(1e-5));
float cuDown = max(cuLine(fbUv.x, 0.233, 0.052, cuPx.x), 0.0), cuOver = cuLine(fbUv.y, 0.158, 0.034, cuPx.y), cuThin = max(cuLine(fbUv.y + 0.040, 0.158, 0.0080, cuPx.y), cuLine(fbUv.y - 0.040, 0.158, 0.0080, cuPx.y));
fbBase *= mix(vec3(1.0), vec3(0.66, 0.70, 0.80), 0.62 * cuDown);
fbBase *= mix(vec3(1.0), vec3(0.62, 0.67, 0.78), 0.66 * cuOver);
fbBase *= mix(vec3(1.0), vec3(0.78, 0.44, 0.36), 0.80 * cuThin);
fbBase *= 1.0 + 0.17 * bwSeen(vec3(fbUv.x * 7.0, fbUv.y * 92.0, 2.0), bwResolve(cuPx.y * 92.0)) + 0.13 * bwSeen(vec3(fbUv.x * 24.0, fbUv.y * 6.0, 8.0), bwResolve(cuPx.x * 24.0));`,
  }, { vertexColors: true });
  const tie = new THREE.MeshStandardMaterial({ color: '#a88c6a', roughness: 0.92 });
  for (const [x0, x1, seed, outer, held, drawn] of [[-4.03, -3.70, 2.1, -1, CURTAIN_TIE + 0.03, 0.50], [-3.07, -2.674, 6.4, 1, CURTAIN_TIE - 0.035, 0.58]] as const) {
    const hung = clothSheet(88, 104, curtainSurface(x0, x1, 2.917, 1.16, -3.82, seed, outer, held, drawn), 0.004, [1.4, 1.9]), facing = hung.attributes.normal;
    // Light soaks through linen: a fold is never lit on one side only.
    for (let i = 0; i < facing.count; i++) { const n = new THREE.Vector3().fromBufferAttribute(facing, i); n.z += (outer > 0 ? 3.2 : 1.6) * THREE.MathUtils.smoothstep(n.z, -0.75, 0.05); n.normalize(); facing.setXYZ(i, n.x, n.y, n.z); }
    // Hollows between the folds are dim; toward the glass the evening shines through the weave.
    const dye = new Float32Array(facing.count * 3), hp = hung.attributes.position;
    for (let i = 0; i < facing.count; i++) {
      const drop = (2.917 - hp.getY(i)) / 1.757, deep = CURTAIN_DEPTH(drop), proud = THREE.MathUtils.smoothstep(hp.getZ(i) + 3.82, -1.05 * deep, 0.95 * deep);
      const toGlass = THREE.MathUtils.smoothstep(outer < 0 ? hp.getX(i) - x0 : x1 - hp.getX(i), (x1 - x0) * 0.42, (x1 - x0) * 0.98) * (1 - THREE.MathUtils.smoothstep(drop, 0.86, 0.96)), fold = (0.34 + 0.82 * proud) * (1 - 0.34 * Math.exp(-(((drop - 0.955) / 0.009) ** 2))) * (1 + 0.06 * noise3(hp.getX(i) * 3, hp.getY(i) * 9, seed));
      dye.set([fold * (1.02 - 0.26 * toGlass), fold * (0.98 + 0.06 * toGlass), fold * (0.92 + 0.46 * toGlass)].map(c => c * (i < 2 * 89 * 105 ? 1 : 0.96)), i * 3);
      // Two woven bands above the hem, madder and ochre.
      const row = (a: number, b: number) => THREE.MathUtils.smoothstep(drop, a - 0.004, a + 0.004) * (1 - THREE.MathUtils.smoothstep(drop, b - 0.004, b + 0.004)), broadBand = row(0.862, 0.892), slim = row(0.903, 0.911) + row(0.843, 0.851);
      dye[i * 3] *= 1 - 0.20 * broadBand - 0.12 * slim; dye[i * 3 + 1] *= 1 - 0.58 * broadBand - 0.36 * slim; dye[i * 3 + 2] *= 1 - 0.66 * broadBand - 0.64 * slim; // the hem's own edge stays quiet
    }
    hung.setAttribute('color', new THREE.BufferAttribute(dye, 3));
    add(hung, curtain);
    const band = new THREE.TorusGeometry(1, 0.13, 20, 96); band.rotateX(Math.PI / 2);
    // A ribbon of the same linen, creased along its length and a little slack across the front.
    for (let i = 0, p = band.attributes.position; i < p.count; i++) p.setXYZ(i, p.getX(i) * (x1 - x0) * 0.212, p.getY(i) * (0.200 + 0.045 * noise3(p.getX(i) * 4, seed, 2)) - 0.020 * Math.max(0, p.getZ(i)) * (1 - p.getX(i) ** 2), p.getZ(i) * (0.050 + 0.004 * Math.sin(p.getY(i) * 48 + 3 * noise3(p.getX(i) * 3, seed, 7))));
    band.computeVertexNormals();
    add(place(band, outer < 0 ? x0 + (x1 - x0) * 0.22 : x1 - (x1 - x0) * 0.22, 2.93 - 1.77 * held - 0.02, -3.815, 0, 0, outer * 0.16), tie, false);
    // Hung from rings, one to a pleat.
    for (let k = 0; k < CURTAIN_PLEATS; k++) add(place(new THREE.TorusGeometry(0.0225, 0.0034, 8, 24), x0 + (x1 - x0) * (k + 0.5) / CURTAIN_PLEATS, 2.936, -3.82, 0, Math.PI / 2 - 0.3), brass, false);
  }
  add(place(new THREE.CylinderGeometry(0.012, 0.012, 1.40, 12), -3.380, 2.95, -3.82, 0, 0, Math.PI / 2), brass);
  for (const x of [-4.085, -2.672]) add(place(new THREE.SphereGeometry(0.0205, 18, 12), x, 2.95, -3.82), brass, false);
  add(place(stoneBlock(0.64, 0.045, 0.205, 628, 0, 0.012), win.x - 0.040, win.y - win.h / 2 - 0.0845, -3.8975), painted); // deeper between the curtains
  // A little pale stoneware on the sill, against the evening.
  add(place(thrown([[0, 0], [0.05, 0.004], [0.053, 0.038], [0.050, 0.092], [0.029, 0.128], [0.023, 0.162], [0.030, 0.172], [0.023, 0.172], [0.018, 0.155], [0, 0.145]], 64), win.x - 0.17, win.y - win.h / 2 - 0.0625, -3.853), vaseGlaze);
  // A plate rail over the window: old stoneware leaning on the wall, a jug at its end.
  const railY = 3.30;
  add(place(stoneBlock(1.42, 0.034, 0.15, 640, 0, 0.008), -3.25, railY, -3.915), beam);
  add(place(stoneBlock(1.42, 0.040, 0.018, 641, 0, 0.005), -3.25, railY + 0.034, -3.849), beam); // a low lip keeps them from sliding
  for (const x of [-3.951, -2.549]) add(place(stoneBlock(0.018, 0.040, 0.142, 644, 0, 0.005), x, railY + 0.034, -3.913), beam);
  for (const x of [-3.77, -2.73]) add(place(stoneBlock(0.045, 0.13, 0.11, 642 + x, 0, 0.012), x, railY - 0.08, -3.935), beam);
  const plate = (r: number) => thrown([[0, 0], [r * 0.52, 0.002], [r * 0.62, 0.014], [r * 0.82, 0.030], [r * 0.98, 0.046], [r, 0.051], [r * 0.97, 0.053], [r * 0.875, 0.0445], [r * 0.80, 0.038], [r * 0.70, 0.027], [r * 0.60, 0.018], [r * 0.57, 0.0145], [r * 0.54, 0.0125], [r * 0.30, 0.012], [0, 0.012]], 72);
  // Lips a pixel wide: no glint may sit on them.
  const plateGlaze = createGlazeMaterial('#ffffff', { key: 'hearth-plate', flow: 0, speckle: 0.2, scale: 1.6, calmRims: true, glow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.74, 0.50) * 0.085;' }, { roughness: 0.50, clearcoat: 0.45, clearcoatRoughness: 0.34, vertexColors: true });
  const cream = new THREE.Color('#e8d8b4'), slate = new THREE.Color('#66889f'), sage = new THREE.Color('#748a78');
  for (const [x, r, body, lip] of [[-3.75, 0.135, cream, slate], [-3.45, 0.150, slate, cream], [-3.14, 0.138, cream, sage], [-2.88, 0.112, sage, cream]] as const) {
    const g = plate(r).scale(1, 0.55, 1), p = g.attributes.position, dye = new Float32Array(p.count * 3), c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const at = Math.hypot(p.getX(i), p.getZ(i)) / r;
      // The lip is dipped in the second glaze; the well is a shade deeper where it pools.
      c.copy(body).lerp(lip, Math.max(THREE.MathUtils.smoothstep(at, 0.825, 0.865), 0.8 * THREE.MathUtils.smoothstep(at, 0.690, 0.710) * (1 - THREE.MathUtils.smoothstep(at, 0.735, 0.755))));
      // Firelight comes up from the right: the far slope of the dish catches it, the near one lies in shade.
      const toward = at > 0.05 ? (p.getZ(i) * 0.80 + p.getX(i) * 0.60) / (at * r) : 0, slope = at > 0.53 && at < 0.965 ? -toward : 0;
      const glint = at >= 0.965 ? 2.2 * Math.max(0, toward) ** 3 : at > 0.80 && at < 0.90 ? 0.9 * Math.max(0, -toward) ** 4 : 0; // the outer lip toward the fire, the inner one across from it
      c.multiplyScalar((1 + 0.42 * slope + glint) * (1 - 0.30 * Math.exp(-(((at - 0.56) / 0.035) ** 2))) * (at > 0.965 ? 1.22 : 1)).toArray(dye, i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(dye, 3));
    add(place(g, x, railY + 0.052 + r * 0.985, -3.925, Math.PI / 2 - 0.13, 0, 0), plateGlaze);
    const cast = new THREE.Mesh(new THREE.CircleGeometry(r * 1.85, 40), contactShade);
    cast.position.set(x - 0.070, railY + 0.096 + r, -3.972); cast.renderOrder = 1; cast.name = 'hearth-contact'; scene.add(cast);
  }
  add(place(thrown([[0, 0], [0.050, 0.003], [0.064, 0.045], [0.060, 0.105], [0.038, 0.150], [0.034, 0.178], [0.042, 0.196], [0.035, 0.196], [0.028, 0.170], [0, 0.160]], 56), -2.680, railY + 0.017, -3.915), blueGlaze);
  // Skylight reaches a little way in: a cool edge on the sill, curtains and log store.
  const dusk = new THREE.PointLight('#a9b8dd', 0.84, 0, 2); dusk.position.set(win.x, win.y - 0.05, -3.42); scene.add(dusk);

  yield;
  // --- Foreground: rug, pouf and side table ----------------------------------------
  const rugGeometry = clothSheet(90, 90, (u, v, target) => {
    const x = -1.85 + u * 3.6, z = 1.55 - v * 3.98; // its far edge lies under the hearth stone
    const wrinkle = Math.max(0, noise3(x * 0.9, 1.3, z * 0.9)) * 0.020 + noise3(x * 4, 2, z * 4) * 0.0024;
    target.set(x, 0.017 + wrinkle, z);
  }, 0.016, [3.6, 3.98]);
  const rugMesh = add(rugGeometry, rug, false); rugMesh.rotation.y = -0.03; rugMesh.name = 'hearth-rug';
  // Knotted fringe along both sides.
  const fringe = [-1, 1].map(side => {
    const strip = new THREE.PlaneGeometry(0.15, 3.74, 6, 60), p = strip.attributes.position, uv = strip.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const out = p.getX(i) + 0.075, along = p.getY(i) - 0.36;
      p.setXYZ(i, (side < 0 ? -1.848 : 1.748) + side * out, 0.004 + 0.015 * (1 - out / 0.15) ** 2, along); uv.setXY(i, out, along + side * 7.3);
    }
    if (side > 0) strip.setIndex(Array.from(strip.index!.array).reverse());
    strip.computeVertexNormals(); return strip;
  });
  const wool = patchSurface(new THREE.MeshStandardMaterial({ color: '#b0855c', roughness: 0.95, transparent: true, depthWrite: false, side: THREE.DoubleSide }), {
    key: 'hearth-fringe',
    // x: how much of the pixel is thread, y: light on it. Tassels of a few loose strands, tied at the rug.
    fragmentHeader: `
vec2 fringe(vec2 p, float px) {
  float cover = 0.0, tone = 0.0, farCover = 0.0, farTone = 0.9, blend = 0.0, under = 0.0;
  for (int j = -1; j <= 1; j++) {
    float id = floor(p.y / 0.032) + float(j), h = bwHash1(vec3(id, 1.0, 2.0)), g = bwHash1(vec3(id, 5.0, 9.0));
    float reach = 0.092 + 0.030 * h, t = p.x / reach, mid = (id + 0.5 + 0.30 * (g - 0.5)) * 0.032; // combed out: none curls back on itself
    for (int k = 0; k < 6; k++) {
      float s = float(k) - 2.5, r = bwHash1(vec3(id, float(k), 13.0));
      float at = mid + s * mix(0.0014, 0.0042, smoothstep(0.16, 0.7, t)) + ((h - 0.5) * 0.022 + (r - 0.5) * 0.013) * t * t + 0.0016 * sin(p.x * 95.0 + r * 40.0) * t;
      float wide = 0.0024, d = abs(p.y - at), soft = max(px, 0.0008);
      float a = clamp(1.0 - (d - max(0.0, wide - soft * 0.5)) / soft, 0.0, 1.0) * min(1.0, 2.0 * wide / soft) * (1.0 - smoothstep(0.86 - 0.22 * r, 1.0 - 0.18 * r, t));
      float ply = 0.5 + 0.5 * sin(p.x * 1400.0 + (p.y - at) * 900.0 + r * 30.0); // two yarns twisted together
      tone = mix(tone, (0.62 + 0.50 * r) * (1.0 - 0.52 * smoothstep(0.15, 1.0, d / wide)) * (1.0 - 0.26 * ply * (1.0 - smoothstep(0.0008, 0.0020, px))) * (1.0 - 0.34 * (1.0 - smoothstep(0.05, 0.42, t))), a); cover = cover + a * (1.0 - cover);
    }
    // The knot at the hem.
    float far = smoothstep(0.0022, 0.0060, px), t1 = p.x / (reach * 0.93);
    float body = mix(0.0066, 0.0108, smoothstep(0.05, 0.45, t1)) * (1.0 - 0.60 * smoothstep(0.60, 1.0, t1)), lock = abs(p.y - mid - (h - 0.5) * 0.024 * t * t);
    float whole = clamp((body - lock) / max(px, 0.0008) + 0.5, 0.0, 1.0) * (1.0 - smoothstep(0.50, 1.0, t1));
    farCover = max(farCover, whole * 0.86); farTone = mix(farTone, (0.72 + 0.34 * g) * (1.0 - 0.42 * smoothstep(0.2, 1.0, lock / body)) * (1.0 - 0.30 * (1.0 - smoothstep(0.02, 0.10, t1))), whole);
    under = max(under, (1.0 - smoothstep(body * 0.6, body * 1.9, abs(p.y - mid - 0.009 - (h - 0.5) * 0.024 * t * t))) * (1.0 - smoothstep(0.70, 1.1, t1)));
    blend = far;
    vec2 bead = (p - vec2(0.0125, mid)) * vec2(0.70, 1.0); float round0 = length(bead) / 0.0070;
    float knot = clamp((1.0 - round0) * 0.0070 / max(px, 0.0010) + 0.5, 0.0, 1.0);
    knot *= 1.0 - smoothstep(0.0040, 0.0090, px); // from afar the knots are only the root of the tassel
    tone = mix(tone, 1.16 - 0.62 * round0 * round0 - 0.20 * smoothstep(-0.004, 0.006, bead.y), knot); cover = max(cover, knot); farTone = mix(farTone, 1.0, knot); farCover = max(farCover, knot);
  }
  float haze = smoothstep(0.0036, 0.0085, px), along = p.x / 0.105, locks = clamp(0.5 + 0.95 * bwNoise(vec3(p.y * 8.5, 4.0, 2.0)), 0.0, 1.0);
  farTone *= mix(1.0, 0.86, haze); farCover = mix(farCover, max(farCover * 0.62, (0.12 + 0.38 * locks) * (1.0 - smoothstep(0.20 + 0.50 * locks, 0.62 + 0.55 * locks, along))), haze);
  farTone = mix(farTone, 0.80 + 0.35 * (farTone - 0.80), haze);
  vec2 thread = mix(vec2(cover, tone), vec2(farCover, farTone), blend);
  // Each tassel throws a little shade on the boards beside it.
  float whole = thread.x + 0.30 * under * (1.0 - thread.x);
  return vec2(whole, thread.y * thread.x / max(whole, 0.001));
}`,
    color: `
vec2 frAt = fringe(vec2(vSurfaceUv.x * 0.88, vSurfaceUv.y * 0.56), 0.80 * length(vec2(dFdx(vSurfaceUv.y), dFdy(vSurfaceUv.y))));
diffuseColor.rgb *= frAt.y; diffuseColor.a = frAt.x * step(0.001, vSurfaceUv.x);`,
  });
  const fringeMesh = add(mergeGeometries(fringe, false)!, wool, false); fringe.forEach(g => g.dispose());
  fringeMesh.rotation.y = -0.03; fringeMesh.renderOrder = 1; fringeMesh.name = 'hearth-fringe';
  const stuffed = createPouf(0.39, 0.4);
  const footrest = new THREE.Mesh(stuffed.hide, leather);
  footrest.position.set(-1.5, 0.205, 0.02); footrest.rotation.y = 0.16; footrest.name = 'hearth-pouf'; footrest.userData.dynamic = true; scene.add(footrest);
  const seams = new THREE.Mesh(stuffed.piping, piping), button = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 14), leather);
  button.scale.set(0.026, 0.012, 0.026); button.position.y = stuffed.buttonY + 0.004; footrest.add(seams, button);
  footrest.castShadow = true;
  const footrestShade = contact(0.47, -1.5, 0.02, 0.02); footrestShade.userData.dynamic = true;

  const steamNoise = createNoiseVolume(32, 77);
  const table = new THREE.Group(); table.userData.dynamic = true; scene.add(table); table.position.set(1.2, 0, -0.3);
  const top = new THREE.Mesh(new THREE.LatheGeometry([[0, 0.612], [0.44, 0.612], ...Array.from({ length: 9 }, (_, i) => { const a = (i / 8 - 1) * Math.PI / 2; return [0.505 + 0.018 * Math.cos(a), 0.630 + 0.018 * Math.sin(a)]; }), [0.5235, 0.638], ...Array.from({ length: 12 }, (_, i) => { const a = i / 11 * Math.PI / 2; return [0.5085 + 0.015 * Math.cos(a), 0.640 + 0.015 * Math.sin(a)]; }), [0.49, 0.655], [0, 0.655]].map(([r, h]) => new THREE.Vector2(r, h)), 128), tabletop);
  top.castShadow = true; table.add(top); // its contact shade lives in the material
  const legs = new THREE.Group(); table.add(legs);
  for (const a of [0.2, 2.3, 4.4]) {
    const leg = new THREE.Mesh(new THREE.LatheGeometry(new THREE.SplineCurve([[0.03, 0], [0.034, 0.05], [0.022, 0.2], [0.03, 0.34], [0.026, 0.45], [0.034, 0.56], [0.028, 0.6]].map(([r, h]) => new THREE.Vector2(r, h))).getPoints(24), 28), turned);
    leg.position.set(Math.sin(a) * 0.34, 0, Math.cos(a) * 0.34); leg.rotation.set(Math.cos(a) * 0.1, 0, -Math.sin(a) * 0.1); leg.castShadow = leg.receiveShadow = true; legs.add(leg);
    contact(0.10, Math.sin(a) * 0.34, 0.021, Math.cos(a) * 0.34, legs);
  }
  const cupProfile = [[0.060, 0], [0.069, 0.001], [0.078, 0.005], [0.0855, 0.012], [0.0905, 0.021], [0.0935, 0.032], [0.0955, 0.05], [0.0975, 0.08], [0.1, 0.11], [0.1022, 0.126], [0.1032, 0.1318], ...Array.from({ length: 11 }, (_, i) => { const a = i / 10 * Math.PI; return [0.0988 + 0.0046 * Math.cos(a), 0.1342 + 0.0046 * Math.sin(a)]; }), [0.0940, 0.1310], [0.0932, 0.122], [0.092, 0.1], [0.09, 0.05], [0.08, 0.03], [0, 0.026]].map(([r, h]) => new THREE.Vector2(r, h));
  const saucer = new THREE.Mesh(new THREE.LatheGeometry([[0, 0], [0.1, 0], [0.118, 0.001], [0.137, 0.0085], [0.153, 0.0172], [0.1635, 0.0246], [0.1658, 0.0274], [0.1642, 0.0298], [0.1605, 0.0300], [0.15, 0.0260], [0.135, 0.0195], [0.118, 0.0140], [0.1, 0.012], [0, 0.012]].map(([r, h]) => new THREE.Vector2(r, h)), 120), saucerGlaze);
  { const p = saucer.geometry.attributes.position, shade = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) shade.fill(1, i * 3, i * 3 + 3);
    saucer.geometry.setAttribute('color', new THREE.BufferAttribute(shade, 3)); }
  saucer.position.set(-0.16, 0.655, -0.2); table.add(saucer);
  const cupBody = new THREE.LatheGeometry(cupProfile, 144);
  { // The glaze breaks to the clay where it ran thin, along the lip.
    const p = cupBody.attributes.position, coat = new Float32Array(p.count * 3), clay = [1.55, 0.62, 0.36];
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i), bare = Math.max(0.60 * THREE.MathUtils.smoothstep(y, 0.1335, 0.1372), 0);
      coat.set(clay.map(c => 1 + (c - 1) * bare), i * 3);
    }
    cupBody.setAttribute('color', new THREE.BufferAttribute(coat, 3));
  }
  const cup = new THREE.Mesh(cupBody, mugGlaze); cup.position.set(-0.16, 0.668, -0.2); cup.castShadow = true; table.add(cup); // the handle turns with it
  // The handle is a pulled strap: both ends start inside the wall and flare into it.
  const strap = new THREE.CatmullRomCurve3([[0.0945, 0.108], [0.112, 0.114], [0.134, 0.108], [0.147, 0.086], [0.142, 0.060], [0.122, 0.041], [0.104, 0.036], [0.0875, 0.036]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const handleShape = new THREE.TubeGeometry(strap, 56, 0.0100, 18, false), hp = handleShape.attributes.position, on = new THREE.Vector3();
  for (let i = 0; i < hp.count; i++) {
    const t = Math.floor(i / 19) / 56, grow = 1 + 0.42 * Math.exp(-(Math.min(t, 1 - t) ** 2) * 240);
    strap.getPointAt(t, on); hp.setXYZ(i, on.x + (hp.getX(i) - on.x) * grow, on.y + (hp.getY(i) - on.y) * grow, hp.getZ(i) * grow * 1.15);
  }
  handleShape.computeVertexNormals();
  { const n = handleShape.attributes.normal; for (let i = 0; i < hp.count; i += 19) { on.set(n.getX(i) + n.getX(i + 18), n.getY(i) + n.getY(i + 18), n.getZ(i) + n.getZ(i + 18)).normalize(); n.setXYZ(i, on.x, on.y, on.z); n.setXYZ(i + 18, on.x, on.y, on.z); } }
  handleShape.setAttribute('color', new THREE.BufferAttribute(new Float32Array(handleShape.attributes.position.count * 3).fill(1), 3));
  cup.add(new THREE.Mesh(handleShape, mugGlaze));
  const coffee = patchSurface(new THREE.MeshPhysicalMaterial({ color: '#2c160b', roughness: 0.30, specularIntensity: 0.10, specularColor: '#ffb27a', clearcoat: 0.05, clearcoatRoughness: 0.20 }), {
    key: 'hearth-coffee', color: 'diffuseColor.rgb *= 1.0 + vec3(3.2, 2.0, 1.3) * smoothstep(0.076, 0.093, length(vSurface.xz));', objectSpace: true,
    emissive: `vec3 cfRay = normalize(vSurfaceWorld - cameraPosition), cfUp = vec3(0.022 * bwNoise(vec3(vSurfaceWorld.xz * 15.0, 1.0)), 1.0, 0.026 * bwNoise(vec3(vSurfaceWorld.xz * vec2(13.0, 17.0), 7.0)) + 0.005 * bwNoise(vec3(vSurfaceWorld.xz * 48.0, 4.0)));
vec3 cfBack = reflect(cfRay, normalize(cfUp)), cfHit = vSurfaceWorld + cfBack * ((-3.40 - vSurfaceWorld.z) / min(cfBack.z, -0.05));
float cfShare = 0.03 + 0.97 * pow(1.0 - abs(cfRay.y), 5.0);
// The fire itself, the lit brick above it, then the pale stones over the arch.
totalEmissiveRadiance += cfShare * vec3(1.0, 0.38, 0.11) * (4.6 * exp(-pow(abs(cfHit.x / 0.86), 2.0) - pow(abs((cfHit.y - 0.80) / 0.50), 2.0)) * (0.85 + 0.4 * bwNoise(vec3(cfHit.x * 5.0, cfHit.y * 1.2, 2.0))) + 0.13 * exp(-pow(abs(cfHit.x / 1.4), 2.0)) * (1.0 - smoothstep(1.6, 3.4, cfHit.y)));`,
  });
  const tea = new THREE.Mesh(new THREE.LatheGeometry([[0.0932, 0.0012], [0.0912, 0.0005], [0.088, 0.0001], [0.084, 0], [0, 0]].map(([r, h]) => new THREE.Vector2(r, h)), 120), coffee);
  tea.position.set(-0.16, 0.785, -0.2); table.add(tea);
  const steam = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.36), createSteam(steamNoise, detailTime));
  steam.position.set(-0.16, 0.785, -0.2); steam.geometry.translate(0, 0.18, 0); steam.renderOrder = 5; steam.name = 'hearth-steam'; table.add(steam);
  // The evening's book, laid on the table beside the mug.
  const drink = [saucer, cup, tea, steam];
  const tableBook = new THREE.Group(); tableBook.position.set(0.1, 0.655, 0.2); tableBook.rotation.y = 1.02; tableBook.scale.setScalar(0.86); table.add(tableBook);
  const boards = [new RoundedBoxGeometry(0.27, 0.006, 0.37, 3, 0.0026).translate(0, 0.004, 0), new RoundedBoxGeometry(0.27, 0.006, 0.37, 3, 0.0026).translate(0, 0.042, 0), new RoundedBoxGeometry(0.0090, 0.0395, 0.3685, 3, 0.0034).translate(-0.1318, 0.0229, 0)];
  // The gilt is drawn in the cover itself: lines thinner than a pixel dim instead of breaking up.
  const gilded = patchSurface(new THREE.MeshStandardMaterial({ color: '#4d7690', roughness: 0.78 }), {
    key: 'hearth-gilded', objectSpace: true,
    fragmentHeader: `
// A line narrower than the pixels becomes a soft one of the same weight, never a row of dashes.
float gildLine(float d, float w) { float px = 1.5 * max(length(vec2(dFdx(d), dFdy(d))), 1e-6); return clamp(1.0 - (abs(d) - max(0.0, 0.5 * (w - px))) / px, 0.0, 1.0) * min(1.0, w / px); }
// Each side is measured along its own axis, or the lines would swell where they meet.
float gildRect(vec2 p, vec2 b, float w) {
  vec2 px = 1.5 * max(vec2(length(vec2(dFdx(p.x), dFdy(p.x))), length(vec2(dFdx(p.y), dFdy(p.y)))), vec2(1e-6)), d = abs(p) - b;
  vec2 l = clamp(1.0 - (abs(d) - max(vec2(0.0), 0.5 * (w - px))) / px, 0.0, 1.0) * min(vec2(1.0), w / px);
  l *= clamp(0.5 - (d.yx - 0.5 * w) / px.yx, 0.0, 1.0);
  return max(l.x, l.y);
}
float gildFrame(vec2 p, vec2 b) { vec2 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }`,
    color: `
vec2 gdP = vSurface.xz - vec2(0.004, 0.0);
float gdRing = length(gdP + vec2(0.0, 0.03));
float gdGold = max(max(gildRect(gdP, vec2(0.108, 0.158), 0.0060), 0.8 * gildRect(gdP, vec2(0.099, 0.149), 0.0016)), gildLine(gdRing - 0.036, 0.0046));
gdGold = max(gdGold, gildLine(abs(gdP.x) + abs(gdP.y + 0.03) - 0.008, 0.0170)) * step(0.0445, vSurface.y);
float gdCloth = bwSeen(vSurface * 420.0, bwResolve(length(fwidth(vSurface)) * 420.0));
float gdSeen = bwResolve(length(fwidth(vSurface)) * 330.0) * smoothstep(0.975, 0.998, abs(vSurfaceNormal.y)), gdWeave = sin(vSurface.x * 1700.0 + 0.6 * bwNoise(vSurface * 60.0)) * sin(vSurface.z * 1700.0 + 0.6 * bwNoise(vSurface * 60.0 + 4.0)) * gdSeen;
// Cloth lightens where hands have rubbed it, along the edges most.
float gdRub = smoothstep(-0.010, 0.0, gildFrame(vSurface.xz, vec2(0.135, 0.185)) + 0.006 * bwNoise(vSurface * 45.0)) + 0.08 * smoothstep(0.05, 0.55, bwFbm3(vSurface * 13.0));
// Buckram: slubs run both ways through the cloth, coarse enough to be seen from the chair.
float gdAt = sqrt(length(dFdx(vSurface)) * length(dFdy(vSurface)));
float gdSlub = (bwNoise(vec3(vSurface.x * 20.0, vSurface.z * 230.0, 3.0)) + bwNoise(vec3(vSurface.x * 230.0, vSurface.z * 20.0, 7.0))) * bwResolve(gdAt * 230.0)
  + 0.7 * (bwNoise(vec3(vSurface.x * 12.0, vSurface.z * 105.0, 13.0)) + bwNoise(vec3(vSurface.x * 105.0, vSurface.z * 12.0, 17.0))) * bwResolve(gdAt * 105.0);
gdSlub *= smoothstep(0.30, 0.85, abs(normalize(vSurfaceNormal).y)); // on the spine it would run in bars
// The hinge: a groove pressed beside the spine, with the board's edge lit behind it.
// Thinner than a pixel, it is spread over one and dimmed to match.
float gdHingePx = max(0.0036, 1.1 * length(vec2(dFdx(vSurface.x), dFdy(vSurface.x)))), gdHinge = (vSurface.x + 0.1195) / gdHingePx, gdGroove = (exp(-gdHinge * gdHinge) - 0.45 * exp(-(gdHinge - 1.9) * (gdHinge - 1.9))) * 0.0036 / gdHingePx;
diffuseColor.rgb = mix(mix(diffuseColor.rgb, vec3(0.200, 0.285, 0.330), 0.42 * gdRub) * (1.0 + 0.26 * gdWeave + 0.20 * gdCloth + 0.15 * gdSlub + 0.06 * bwNoise(vSurface * 19.0)) * (1.0 - 0.52 * gdGroove * step(0.0445, vSurface.y)), vec3(0.62, 0.40, 0.13) * (1.0 + 0.22 * gdSlub), gdGold * (0.86 + 0.14 * gdWeave));`,
    height: 'gdWeave * 0.00010',
    roughness: 'roughnessFactor = mix(roughnessFactor, 0.38, gdGold);',
  });
  const cover = new THREE.Mesh(mergeGeometries(boards, false)!, gilded); boards.forEach(g => g.dispose());
  // Only the three open sides of the page block: the rest is bound in, and seen edge-on would glint through the cloth.
  const block = new THREE.BoxGeometry(0.255, 0.033, 0.352), sides = Array.from(block.index!.array);
  block.setIndex([...sides.slice(0, 6), ...sides.slice(24, 36)]); block.clearGroups();
  const leaves = new THREE.Mesh(block, paper); leaves.position.y = 0.023;
  cover.castShadow = leaves.castShadow = true; cover.receiveShadow = leaves.receiveShadow = true;
  tableBook.add(cover, leaves);

  yield;
  // --- Lights ----------------------------------------------------------------------
  // The fire light lives in the fire group. Warm floor bounce off hearth and rug;
  // a faint cool ambient so the deepest shadows keep their form.
  const floorBounce = new THREE.PointLight('#ffa368', 2.9, 0, 2); floorBounce.position.set(0.0, 1.0, -1.15); scene.add(floorBounce);
  // Sky from the window above, warm floor below: shadows keep both form and hue.
  scene.add(new THREE.HemisphereLight('#8b97b0', '#a56a42', 0.72));
  // A low reading lamp behind the right shoulder (out of view) pools on the lap.
  const readingLamp = new THREE.SpotLight('#ffd3a0', 7.5, 0, 0.78, 0.95, 2);
  readingLamp.position.set(1.35, 2.25, 3.7); readingLamp.target.position.set(0.5, 0.5, 1.0);
  readingLamp.castShadow = true; readingLamp.shadow.mapSize.set(1024, 1024); readingLamp.shadow.radius = 5;
  readingLamp.shadow.bias = -0.0008; readingLamp.shadow.normalBias = 0.02; readingLamp.shadow.camera.near = 0.3; readingLamp.shadow.camera.far = 8;
  readingLamp.shadow.autoUpdate = false; readingLamp.shadow.needsUpdate = true;
  scene.add(readingLamp, readingLamp.target);
  // Candles and bulbs together: a low, raking glow that finds the relief of the stone.
  for (const x of [-0.98, 0.92]) { const glow = new THREE.PointLight('#ffc48a', 0.60, 0, 2); glow.position.set(x, 2.98, -2.66); scene.add(glow); }

  relief.uniforms.uStoneNear.value.setRGB(1.0, 0.64, 0.34).multiplyScalar(0.46);
  relief.uniforms.uStoneFire.value.setRGB(1.5, 0.75, 0.33);
  batchStatic(scene);

  let response = 0;
  let probe: THREE.WebGLRenderTarget | null = null, plain = false;
  const fireOpening = { centre: new THREE.Vector3(0, 1.0, BREAST.front + 0.02), right: new THREE.Vector3(OPENING.rx, 0, 0), up: new THREE.Vector3(0, 1.0, 0) };
  // Evergreen along the mantel, spilling a little over both ends, with lights woven in.
  const swag = new THREE.CatmullRomCurve3([[-2.00, 2.43, -2.84], [-1.995, 2.7, -2.86], [-1.86, 2.8, -2.95], [-1.2, 2.775, -2.93], [-0.5, 2.8, -2.95], [0.25, 2.775, -2.93], [0.95, 2.8, -2.95], [1.6, 2.775, -2.93], [1.93, 2.8, -2.95], [2.07, 2.71, -2.93], [2.10, 2.47, -2.96]].map(p => new THREE.Vector3(...p)));
  const garland = createGarland(random, swag, 540, 1.22);
  const needles = new THREE.Mesh(garland.needles, new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.75, side: THREE.DoubleSide }));
  const cones = new THREE.Mesh(garland.props, new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.62 }));
  needles.receiveShadow = cones.receiveShadow = true; needles.name = 'hearth-garland'; scene.add(needles, cones);
  const bulbPoints = Array.from({ length: 34 }, (_, i) => swag.getPointAt((i + 0.5 + (random() - 0.5) * 0.7) / 34).add(new THREE.Vector3((random() - 0.5) * 0.03, (random() - 0.6) * 0.12, 0.085 + random() * 0.05))).filter((p, i, all) => all.every((q, j) => j >= i || q.distanceTo(p) > 0.085) && [0.13, 0.31, 0.46, 0.55, 0.71, 0.88].every(t => swag.getPointAt(t).add(new THREE.Vector3(0, 0.015, 0.09)).distanceTo(p) > 0.062) && [0.07, 0.24, 0.39, 0.63, 0.8, 0.95].every(t => { const cone = swag.getPointAt(t); return Math.hypot(cone.x - p.x, cone.y + 0.03 - p.y) > 0.085; }));
  { const p = garland.needles.attributes.position, c = garland.needles.attributes.color, at = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      at.fromBufferAttribute(p, i); let lit = 0;
      for (const b of bulbPoints) if (Math.abs(b.x - at.x) < 0.14) lit += Math.exp(-b.distanceToSquared(at) / 0.0034);
      c.setXYZ(i, c.getX(i) * (1 + 2.6 * lit), c.getY(i) * (1 + 1.7 * lit), c.getZ(i) * (1 + 0.6 * lit));
    } }
  scene.add(createBulbs(bulbPoints, random, detailTime));
  // The cord they hang on, dipping between one bulb and the next.
  const cordPoints = bulbPoints.flatMap((p, i) => { const q = bulbPoints[i + 1]; return q ? [p.clone().add(new THREE.Vector3(0, 0.006, -0.008)), p.clone().lerp(q, 0.5).add(new THREE.Vector3(0, -0.018 - 0.02 * bell(i * 3.7), 0.01))] : [p]; });
  const cord = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cordPoints), 420, 0.0030, 5, false).toNonIndexed(); cord.deleteAttribute('uv');
  const cordMesh = new THREE.Mesh(colorize(cord, new THREE.Color('#2b2a1b')), cones.material); cordMesh.receiveShadow = true; cordMesh.name = 'hearth-cord'; scene.add(cordMesh);
  // Dust turning slowly in the firelight.
  lights(scene, detailTime, 119, { center: [0, 1.05, -2.75], spread: [0.72, 0.62, 0.35], count: 12, radius: .02, color: '#ffac6a', drift: .18, power: .20 });

  steadyNormals(scene);

  // The viewer never leaves their seat: what looks away from it is not kept, unless its shadow is seen.
  for (const object of [scene.getObjectByName('cozy-fire-coals'), scene.getObjectByName('cozy-fire-logs'), ...scene.children.filter(o => (o as THREE.Mesh).material === firebrick)]) keepFacing(object as THREE.Mesh, Object.values(SEATS));

  // Near things are drawn first, so that what they hide is never shaded: the furniture, the hearth, and last
  // the joints between the stones, the walls and the floor. The picture is the same in any order.
  scene.updateMatrixWorld(true);
  { const box = new THREE.Box3(), centre = new THREE.Vector3(), size = new THREE.Vector3(), eye = SEATS.square;
    scene.traverse(object => {
      if (!(object instanceof THREE.Mesh) || Array.isArray(object.material) || object.material.transparent) return;
      box.setFromObject(object).getCenter(centre); box.getSize(size);
      object.renderOrder = -1000 + Math.round(10 * eye.distanceTo(centre)) + (Math.max(size.x, size.z) > 5 || object.material === mortar ? 500 : 0);
    }); }

  return {
    scene, camera,
    post: {
      air: ['#3d3236', 4, 5, .06],
      exposure: 1.33, bloomStrength: 0.13, bloomThreshold: 0, smoothEdges: 1, glowHidesAo: true, aoStrength: 0.8, aoRadius: 0.24,
      saturation: 1.04, contrast: 1.1, shadowTint: [0.86, 0.94, 1.1], highlightTint: [1.07, 1.0, 0.9], vignette: 0.27, grain: 0.008,
    },
    createVolume() {
      return createRoomVolume({
        haze: 0.035, dust: 0.7, anisotropy: 0.3, maxDistance: 10,
        glow: { position: fire.flameCentre.clone().add(new THREE.Vector3(0, 0.15, 0)), color: new THREE.Color(1.0, 0.33, 0.07).multiplyScalar(0.20), opening: fireOpening },
        ambient: new THREE.Color(0.004, 0.0035, 0.003),
      });
    },
    directScale: 0.64,
    setPostActive(active) { plain = !active; },
    *prepare(renderer) {
      grain.prepare(renderer); yield;
      relief.prepare(renderer, scene); yield;
      // The room lights itself: capture its radiance once for reflections and bounce.
      // Without the table: its glazes would mirror the lamp straight into the capture,
      // and one overflowing pixel is enough to spoil the light of the whole room.
      probe = yield* captureRoomProbeInParts(renderer, scene, camera, new THREE.Vector3(0.2, 1.4, 0.2), 0.9, { hide: [...candleFlames, table], plain });
    },
    resize(aspect) {
      camera.aspect = aspect;
      if (aspect < 0.8) {
        camera.fov = 55;
        camera.position.copy(SEATS.narrow);
        camera.lookAt(0.02, 1.02, -2.95);
      } else if (aspect < 1.25) {
        camera.fov = 50;
        camera.position.copy(SEATS.square);
        camera.lookAt(0.05, 1.37, -2.95);
      } else {
        camera.fov = 45.4;
        camera.position.copy(SEATS.wide);
        camera.lookAt(0.05, 1.36, -3.0);
      }
      // The narrow composition keeps the mug and the mantel pieces, not the furniture.
      footrest.visible = footrestShade.visible = aspect >= 0.8;
      if (aspect < 0.8) { tableBook.position.set(-0.268, 0.655, 0.166); tableBook.rotation.y = -0.62; tableBook.scale.setScalar(0.77); } else { tableBook.position.set(-0.075, 0.655, 0.215); tableBook.rotation.y = -0.2; tableBook.scale.setScalar(0.86); }
      for (const part of drink) { part.position.x = aspect < 0.8 ? -0.063 : -0.16; part.position.z = aspect < 0.8 ? -0.158 : -0.2; }
      readingLamp.angle = aspect < 0.8 ? 0.78 : 0.50; readingLamp.intensity = aspect < 0.8 ? 7.4 : 16; readingLamp.position.set(aspect < 0.8 ? -2.55 : 1.35, 2.25, aspect < 0.8 ? 2.7 : 3.7); readingLamp.target.position.set(aspect < 0.8 ? 0.25 : 0.85, 0.5, aspect < 0.8 ? 0.4 : 1.0); readingLamp.target.updateMatrixWorld();
      if (aspect < 0.8) { table.position.set(0.38, 0, 0.75); table.rotation.y = 0.45; legs.rotation.y = cup.rotation.y = 0; boardsTurn.value.set(Math.cos(0.75), Math.sin(0.75)); } else { table.position.set(1.12, 0, 0.20); table.rotation.y = 0.9; legs.rotation.y = -1.22; cup.rotation.y = -1.2; boardsTurn.value.set(1, 0); } // the mug stands clear of the bookcase
      steam.scale.set(0.58, aspect < 0.8 ? 0.84 : 0.70, 1); // seen close, a wisp and no cloud
      mantelLeft.position.x = aspect < 0.8 ? 0.42 : 0; mantelRight.position.x = aspect < 0.8 ? -0.3 : 0;
      table.updateMatrixWorld(); { const at = cup.getWorldPosition(new THREE.Vector3()); mugAt.value.set(at.x, at.z); tableAt.value.set(table.position.x, table.position.z); tableBook.getWorldPosition(at); bookAt.value.set(at.x, at.z, table.rotation.y + tableBook.rotation.y); }
      // Moved furniture needs its shadows redrawn once.
      readingLamp.shadow.needsUpdate = true; fire.light.shadow.needsUpdate = true;
      camera.updateProjectionMatrix();
    },
    update(time, dt) {
      detailTime.value = time;
      response = Math.max(0, response - dt * 0.28);
      const flicker = fire.update(time, response);
      floorBounce.intensity = 2.9 * flicker;
      relief.uniforms.uStoneFire.value.setRGB(1.0, 0.50, 0.22).multiplyScalar(1.15 * flicker);
      flameMaterial.uniforms.uTime.value = time;
    },
    interact(action) {
      if (action !== 'log') return null;
      response = 1;
      return { type: 'ember', intensity: 0.2 };
    },
    dispose() { probe?.dispose(); probe = null; relief.dispose(); grain.dispose(); },
  };
}
