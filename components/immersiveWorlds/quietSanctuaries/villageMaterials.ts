import * as THREE from 'three';
import { withSharedGlsl } from '../shared/render/translucentSurface';

/*
 * World-space building materials for the snowy village (original, code-only).
 *  - Wood: grain runs along each board's own long axis (a per-vertex `grain`
 *    attribute written before the static geometry is merged), with growth
 *    rings, sparse knots, weathered silver-grey tops and darker, damp feet.
 *    Painted boards (shutters, doors) take one colour per house, faded and
 *    chalky, brushed along the grain and worn back to bare wood in patches,
 *    most of all low down and on the exposed tops.
 *  - Plaster: lime render tinted per house, laid on by trowel (overlapping
 *    smears with soft ridges where strokes overlap, fine drag marks), bulging
 *    gently over the uneven wall behind, with fresher repaired patches and
 *    their feathered edges, broad tonal patches, rain streaks, damp staining
 *    rising from the plinth, spalled patches showing coursed rubble and
 *    sparse hairline cracks.
 * Both chain with other onBeforeCompile hooks (snow cover is added on top).
 */

const glsl = (c: THREE.ColorRepresentation) => {
  const color = new THREE.Color(c);
  return `vec3(${color.r.toFixed(4)}, ${color.g.toFixed(4)}, ${color.b.toFixed(4)})`;
};
const f = (n: number) => n.toFixed(4);

/** The village ground height in GLSL, matching `groundHeight` on the CPU. */
export const GLSL_VILLAGE_GROUND = /* glsl */ `
float villageLane(float z) { return sin((-z + 2.0) * 0.115) * 1.6 + sin(z * 0.037) * 0.4; }
float villageGround(vec3 p) {
  float d = abs(p.x - villageLane(p.z));
  float banks = smoothstep(1.6, 4.5, d);
  return -0.17 + banks * (0.31 + sin(p.z * 0.6 + p.x) * 0.07) + sin(p.x * 0.83 + p.z * 0.39) * 0.024 + cos(p.z * 0.73) * 0.025;
}
`;

/**
 * Warm wall lanterns beside the doors: up to four analytic point lights (xyz, intensity) that
 * only the village plaster, timber and ground snow evaluate, instead of adding scene lights
 * that every material would loop over.
 */
export interface DoorLamps { positions: THREE.Vector4[]; color: THREE.Color }
export function createDoorLamps(): DoorLamps {
  return { positions: Array.from({ length: 4 }, () => new THREE.Vector4(0, -100, 0, 0)), color: new THREE.Color(1, .62, .3) };
}
/** GLSL declarations for `doorLampWash(worldPos, worldNormal)`. */
export const GLSL_DOOR_LAMPS = /* glsl */ `
uniform vec4 uDoorLamp[4];
uniform vec3 uDoorLampColor;
vec3 doorLampWash(vec3 p, vec3 n) {
  vec3 wash = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 l = uDoorLamp[i].xyz - p;
    float d2 = dot(l, l);
    wash += uDoorLamp[i].w * max(dot(n, l * inversesqrt(d2)), 0.0) / (d2 + .04);
  }
  return wash * uDoorLampColor;
}
`;
export function doorLampUniforms(lamps: DoorLamps) {
  return { uDoorLamp: { value: lamps.positions }, uDoorLampColor: { value: lamps.color } };
}
const DOOR_LAMP_LIGHT = /* glsl */ `
reflectedLight.directDiffuse += doorLampWash(vVillageWorld, normalize(inverseTransformDirection(normal, viewMatrix))) * BRDF_Lambert(material.diffuseContribution);
`;

function worldVaryings(shader: THREE.WebGLProgramParametersWithUniforms, extraAttribute = '') {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${extraAttribute}\nvarying vec3 vVillageWorld;\nvarying vec3 vVillageNormal;${extraAttribute ? '\nvarying vec3 vVillageGrain;' : ''}`)
    .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
vVillageWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
vVillageNormal = normalize(mat3(modelMatrix) * objectNormal);
${extraAttribute ? 'vVillageGrain = normalize(mat3(modelMatrix) * grain + 1e-5);' : ''}`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vVillageWorld;\nvarying vec3 vVillageNormal;${extraAttribute ? '\nvarying vec3 vVillageGrain;' : ''}\n${withSharedGlsl(shader.fragmentShader)}`);
}

export interface WoodOptions {
  key: string;
  /** 0..1: silvering and lightening of exposed, weathered wood. */
  weathered?: number;
  /** Strength of the grain bump. */
  bump?: number;
  roughness?: number;
  lamps?: DoorLamps;
  /** Painted boards: the nearest house centre (xz) picks the paint colour. Up to 8. */
  paint?: Array<{ centre: THREE.Vector3; color: THREE.ColorRepresentation }>;
}

/** Boards whose grain follows their own long axis. Geometry must carry a `grain` vec3 attribute. */
export function createWoodMaterial(color: THREE.ColorRepresentation, options: WoodOptions) {
  const o = { weathered: .4, bump: 1, roughness: .82, ...options };
  const material = new THREE.MeshStandardMaterial({ color, roughness: o.roughness, metalness: 0 });
  material.userData.grain = true;
  const paint = (o.paint ?? []).slice(0, 8);
  material.onBeforeCompile = (shader) => {
    worldVaryings(shader, 'attribute vec3 grain;');
    if (paint.length) {
      shader.uniforms.uPaintCentre = { value: Array.from({ length: 8 }, (_, i) => paint[i] ? new THREE.Vector3(paint[i].centre.x, i * 5.17, paint[i].centre.z) : new THREE.Vector3(0, i * 5.17, 1e4)) };
      shader.uniforms.uPaintColor = { value: Array.from({ length: 8 }, (_, i) => { const c = new THREE.Color(paint[i]?.color ?? '#808080'); return new THREE.Vector3(c.r, c.g, c.b); }) };
      shader.fragmentShader = shader.fragmentShader.replace('void main() {', 'uniform vec3 uPaintCentre[8];\nuniform vec3 uPaintColor[8];\nvoid main() {');
    }
    if (o.lamps) {
      Object.assign(shader.uniforms, doorLampUniforms(o.lamps));
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', `${GLSL_DOOR_LAMPS}\nvoid main() {`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${DOOR_LAMP_LIGHT}`);
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${GLSL_VILLAGE_GROUND}
float woodGrain(vec3 p, vec3 axis, out float knot) {
  vec3 helper = abs(axis.y) < .9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 u = normalize(cross(axis, helper)), w = cross(axis, u);
  float along = dot(p, axis), cu = dot(p, u), cw = dot(p, w);
  float warp = bwNoise(vec3(along * .35, cu * 2.0, cw * 2.0)) * 1.6;
  float rings = sin((cu * 31.0 + cw * 9.0) + warp * 6.0 + along * .4);
  float streak = bwNoise(vec3(along * 1.1, cu * 42.0, cw * 42.0));
  vec3 knotCell = floor(vec3(along * 1.4, cu * 3.0, cw * 3.0));
  vec3 kr = bwHash3(knotCell);
  float kd = length(vec2((fract(along * 1.4) - kr.y) * 1.8, (fract(cu * 3.0 + cw * 3.0) - kr.z) * 2.5));
  knot = step(.86, kr.x) * (1.0 - smoothstep(.05, .35, kd));
  return rings * .35 + streak * .65;
}
void main() {`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float woodKnot;
float woodG = woodGrain(vVillageWorld, normalize(vVillageGrain), woodKnot);
float woodFine = clamp(1.4 - length(fwidth(vVillageWorld)) * 30.0, 0.0, 1.0);
vec3 woodColor = diffuseColor.rgb * (.78 + .26 * woodG * mix(.5, 1.0, woodFine) + .12 * bwNoise(vVillageWorld * .9));
woodColor *= 1.0 - woodKnot * .45;
float woodTop = smoothstep(.3, .9, normalize(vVillageNormal).y);
float woodWeather = clamp(${f(o.weathered)} * (.55 + .45 * woodTop + .3 * bwNoise(vVillageWorld * 1.7)), 0.0, 1.0);
woodColor = mix(woodColor, vec3(dot(woodColor, vec3(.33))) * vec3(1.02, 1.0, .97) * 1.15, woodWeather * .55);
float woodDamp = 1.0 - smoothstep(.0, .45, vVillageWorld.y - villageGround(vVillageWorld));
woodColor *= 1.0 - .3 * woodDamp;
float woodPaint = 0.0;
${paint.length ? `{
  // Paint: the nearest house's colour, brushed along the grain, faded and chalky where the
  // weather reaches it, and worn back to bare wood in patches, most of all low down and on tops.
  vec3 paintColor = uPaintColor[0]; float paintSeed = 0.0, best = 1e9;
  for (int i = 0; i < 8; i++) {
    vec2 d = vVillageWorld.xz - uPaintCentre[i].xz;
    float dd = dot(d, d);
    if (dd < best) { best = dd; paintColor = uPaintColor[i]; paintSeed = uPaintCentre[i].y; }
  }
  float wear = bwFbm3(vVillageWorld * 7.0 + paintSeed) * .55 + .5 + .35 * woodDamp + .18 * woodTop + .12 * woodG;
  woodPaint = 1.0 - smoothstep(.66, .72, wear);
  vec3 painted = paintColor * (.84 + .16 * woodG) * (.9 + .2 * bwNoise(vVillageWorld * 3.0 + paintSeed));
  painted = mix(painted, vec3(dot(painted, vec3(.3, .4, .3))) * 1.15 + .02, .22 + .25 * woodWeather);
  // A darker, dirtier line where the paint has broken away.
  painted *= 1.0 - .35 * (smoothstep(.56, .66, wear) * (1.0 - smoothstep(.66, .72, wear)));
  woodColor = mix(woodColor, painted, woodPaint);
}` : ''}
diffuseColor.rgb = woodColor;
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp(mix(roughnessFactor * (.92 + .12 * woodG) - woodDamp * .12, .58, woodPaint), .35, 1.0);
`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal = bwSurfaceBump(-vViewPosition, normal, (woodG * .0016 * (1.0 - .6 * woodPaint) - woodKnot * .002 + woodPaint * .0007) * woodFine, ${f(o.bump)});
`);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|village-wood-v3|${o.key}|${o.lamps ? 'lamps' : ''}|${paint.length}`;
  return material;
}

export interface PlasterOptions {
  key: string;
  /** Damp/grime colour rising from the plinth. */
  grime?: THREE.ColorRepresentation;
  bump?: number;
  /**
   * Per-house limewash: the nearest centre (xz) picks a tint and a weathering seed, so one
   * merged material still gives every house its own colour, stains and bare patches. Up to 8.
   */
  houses?: Array<{ centre: THREE.Vector3; tint: THREE.ColorRepresentation }>;
  lamps?: DoorLamps;
  /**
   * A tiling RGBA noise volume (`createNoiseVolume`, periods 4/8/16/4 per unit): the trowel
   * strokes, bulges and repaired patches read it with four texture samples instead of seven
   * ALU noise evaluations per pixel.
   */
  noise: THREE.Data3DTexture;
}

/**
 * Lime render: per-house tint, tonal patches, rain streaks running down the walls,
 * rising damp, spalled patches showing coursed rubble beneath, sparse hairline cracks, stucco relief.
 */
export function createPlasterMaterial(color: THREE.ColorRepresentation, options: PlasterOptions) {
  const o = { grime: '#5d5648', bump: 1, ...options };
  const houses = (o.houses ?? []).slice(0, 8);
  const centres = Array.from({ length: 8 }, (_, i) => houses[i] ? new THREE.Vector3(houses[i].centre.x, i * 7.31, houses[i].centre.z) : new THREE.Vector3(0, i * 7.31, 1e4));
  const tints = Array.from({ length: 8 }, (_, i) => { const c = new THREE.Color(houses[i]?.tint ?? '#ffffff'); return new THREE.Vector3(c.r, c.g, c.b); });
  const material = new THREE.MeshStandardMaterial({ color, roughness: .94, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    worldVaryings(shader);
    shader.uniforms.uHouseCentre = { value: centres };
    shader.uniforms.uHouseTint = { value: tints };
    shader.uniforms.uPlasterNoise = { value: o.noise };
    if (o.lamps) {
      Object.assign(shader.uniforms, doorLampUniforms(o.lamps));
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', `${GLSL_DOOR_LAMPS}\nvoid main() {`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${DOOR_LAMP_LIGHT}`);
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${GLSL_VILLAGE_GROUND}
uniform vec3 uHouseCentre[8];
uniform vec3 uHouseTint[8];
precision highp sampler3D;
uniform sampler3D uPlasterNoise;
void main() {`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 pp = vVillageWorld;
vec3 pTint = vec3(1.0);
float pSeed = 0.0;
{
  float best = 1e9;
  for (int i = 0; i < 8; i++) {
    vec2 d = pp.xz - uHouseCentre[i].xz;
    float dd = dot(d, d);
    if (dd < best) { best = dd; pTint = uHouseTint[i]; pSeed = uHouseCentre[i].y; }
  }
}
vec3 pq = pp + pSeed;
float pFine = clamp(1.4 - length(fwidth(pp)) * 18.0, 0.0, 1.0);
float pPatch = bwFbm3(pq * .55 + 4.0);
float pStucco = bwNoise(pp * 14.0) * pFine;
float pCrack = pow(1.0 - abs(bwNoise(pq * vec3(1.3, 2.1, 1.3) + 9.0)), 30.0) * smoothstep(.1, .5, bwNoise(pq * .4 + 2.0)) * pFine;
float pHeight = pp.y - villageGround(pp);
float pDamp = (1.0 - smoothstep(.15, .7 + .35 * bwNoise(pp * 1.3), pHeight));
// Rain streaks run straight down the wall, strongest in a few broad stained bands.
vec3 pn = normalize(vVillageNormal);
float pAcross = dot(pp.xz, normalize(vec2(-pn.z, pn.x) + 1e-5));
float pStreak = smoothstep(.15, .75, bwNoise(vec3(pAcross * 7.0, pp.y * .45, pSeed))) * smoothstep(-.2, .45, bwNoise(vec3(pAcross * 1.1, pp.y * .25, pSeed + 3.0)));
pStreak *= (1.0 - abs(pn.y)) * mix(.4, 1.0, pFine);
// Spalled limewash: coursed rubble shows through in a few patches, most often low on the wall.
float pBare = smoothstep(.2, .26, bwFbm3(pq * vec3(.9, 1.4, .9) + 11.0) + .3 * (1.0 - smoothstep(.2, 1.4, pHeight)) - .16) * (1.0 - abs(pn.y));
float pCourse = floor(pp.y * 6.5);
vec2 pBlock = vec2(pAcross * 4.2 + pCourse * .5, pp.y * 6.5);
float pStone = bwHash3(vec3(floor(pBlock), pSeed)).x;
vec2 pJoint = abs(fract(pBlock) - .5);
float pMortar = smoothstep(.36, .46, max(pJoint.x * .6, pJoint.y));
vec3 pStoneColor = mix(vec3(.30, .27, .23), vec3(.46, .41, .34), pStone) * (1.0 - .45 * pMortar);
// Trowel-laid render: overlapping smears with soft ridges where one stroke ends on another,
// fine drag marks within each, and a gentle bulge over the uneven wall behind.
// The stroke edges are crisp (a few centimetres), so grazing lamp light picks them out; they
// soften with distance before they could shimmer.
float pEdge = mix(.25, .05, pFine);
float pTrowelA = texture(uPlasterNoise, vec3(pAcross * .325, pp.y * .425, pSeed * .071)).g * 2.0 - 1.0;
float pTrowelB = texture(uPlasterNoise, vec3(pAcross * .27 + .41, pp.y * .1375, pSeed * .071 + .37)).b * 2.0 - 1.0;
float pTrowel = smoothstep(-pEdge, pEdge, pTrowelA) * .6 + smoothstep(.1 - pEdge, .1 + pEdge, pTrowelB) * .4;
float pDrag = (texture(uPlasterNoise, vec3(pAcross * 1.19, pp.y * .5625, pSeed * .071 + .71)).b * 2.0 - 1.0) * pFine;
vec4 pBroad = texture(uPlasterNoise, vec3(pAcross * .225, pp.y * .1875, pSeed * .071 + .13));
float pBulge = pBroad.r * 2.0 - 1.0;
// Repaired patches: fresher, smoother render, a little lighter, with a feathered raised edge.
float pRepairField = (pBroad.a - .5) * .9;
float pRepair = smoothstep(.24, .27, pRepairField) * (1.0 - abs(pn.y));
float pRepairEdge = (smoothstep(.2, .24, pRepairField) - smoothstep(.24, .27, pRepairField)) * (1.0 - abs(pn.y));
vec3 pColor = diffuseColor.rgb * pTint * (.8 + .34 * pPatch + .07 * pStucco) * (.9 + .16 * pTrowel + .04 * pDrag);
pColor = mix(pColor, pColor * vec3(1.07, 1.06, 1.03), pRepair * .8);
pColor *= 1.0 - .12 * pRepairEdge;
pColor = mix(pColor, pColor * vec3(.66, .66, .62), pStreak * .65);
pColor = mix(pColor, ${glsl(o.grime)} * mix(vec3(1.0), pTint, .5), pDamp * .6);
pColor *= 1.0 - pCrack * .35;
pColor = mix(pColor, pStoneColor, pBare);
diffuseColor.rgb = pColor;
`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal = bwSurfaceBump(-vViewPosition, normal, pStucco * .0012 * (1.0 - .6 * pRepair) + pPatch * .004 + pBulge * .016 + (pTrowel * .004 + pDrag * .0005) * (1.0 - pRepair) + pRepairEdge * .0016 - pCrack * .0012 - pBare * (.006 + pMortar * .004 * pFine), ${f(o.bump)});
`);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|village-plaster-v5|${o.key}|${o.lamps ? 'lamps' : ''}`;
  return material;
}
