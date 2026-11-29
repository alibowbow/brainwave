import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { SanctuaryBuilder } from './worldTypes';
import { applyTranslucency } from '../shared/render/translucentSurface';
import { createNoiseVolume } from '../shared/render/fireFlame';
import { fbm3, noise3, seeded } from '../shared/render/noise';
import { createSnowfall } from '../shared/render/snowFall';
import { createWarmHaze } from './atmosphere';
import { createVesselAtlas } from './warmVessels';

/*
 * 포근한 심장 — an original, code-only shelter of living, translucent tissue. No external assets.
 * A soft tunnel of folded membrane narrows toward a glowing heart. Four iris folds arch over
 * it, one behind another: rings of thin, glowing membrane petals with soft rolled rims, lit
 * from behind like the walls of a lantern. Light crosses them (thin sheets pass gold and
 * peach, roots and stacked layers deepen to crimson and wine), and each sheet lets the ones
 * behind show through as soft silhouettes. A moist floor of soft folds leads the eye to the
 * heart: a twisting seed in a bud of petals, glowing gold, with a slow, calm heartbeat.
 * The space breathes: light swells and ebbs over seconds, membranes lift a centimetre or
 * two, never in step. A touch sends a slow ring of light and a soft ripple from the fingertip.
 */

const point = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const smooth = THREE.MathUtils.smoothstep;
const TAU = Math.PI * 2;

/** Gentle breathing in [0, 1]: two incommensurate periods, no sharp beats. */
export const warmBreath = (t: number) => 0.5 + 0.5 * (0.78 * Math.sin(t * 0.62) + 0.22 * Math.sin(t * 0.23 + 1.3));
/** A faint, slow heartbeat in [0, ~1]: two soft swells about 52 times a minute, never a flash. */
export const heartBeat = (t: number) => {
  const p = (t / 1.15) % 1;
  return Math.exp(-(((p - .16) / .1) ** 2)) + .55 * Math.exp(-(((p - .44) / .12) ** 2));
};

type Field = (u: number, v: number) => number;
/**
 * A lofted grid surface. `lift` (the surface normal) drives breathing on both faces alike;
 * `thin` scales how much light passes through (thin free edges, thicker roots).
 */
function surface(nu: number, nv: number, at: (u: number, v: number) => THREE.Vector3, thin: Field = () => 1, uvOf: (u: number, v: number) => [number, number] = (u, v) => [u, v]) {
  const positions: number[] = [], uvs: number[] = [], thins: number[] = [], indices: number[] = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const p = at(i / nu, j / nv);
    positions.push(p.x, p.y, p.z); uvs.push(...uvOf(i / nu, j / nv)); thins.push(thin(i / nu, j / nv));
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + nu + 1;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); g.setIndex(indices);
  g.setAttribute('thin', new THREE.Float32BufferAttribute(thins, 1));
  g.computeVertexNormals();
  g.setAttribute('lift', g.getAttribute('normal').clone());
  g.userData.columns = nu + 1;
  return g;
}
/**
 * Per-vertex `shape` for see-through sheets: x is the sheet's tone (0..1, one value per sheet), y is
 * 1 across the middle of the sheet and falls to 0 at its two side edges, where it fades out.
 */
function veilShape(geometry: THREE.BufferGeometry, tone: number) {
  const count = geometry.getAttribute('position').count, columns = geometry.userData.columns as number;
  const data = new Float32Array(count * 2);
  // The grid's own u (uv may be remapped for the vessel atlas), from the vertex index.
  for (let i = 0; i < count; i++) { data[i * 2] = tone; data[i * 2 + 1] = Math.sin(Math.PI * (i % columns) / (columns - 1)); }
  geometry.setAttribute('shape', new THREE.Float32BufferAttribute(data, 2));
  return geometry;
}

const glsl = (c: THREE.ColorRepresentation) => {
  const color = new THREE.Color(c);
  return `vec3(${color.r.toFixed(4)}, ${color.g.toFixed(4)}, ${color.b.toFixed(4)})`;
};
const f = (n: number) => n.toFixed(4);

/*
 * The colour of light after it has crossed `d` of tissue (an art-directed Beer-Lambert ramp):
 * warm gold through the thinnest film, peach and coral through a thin sheet, crimson through
 * thick tissue and deep wine through roots, folds and stacked layers.
 */
const TISSUE_TINT = /* glsl */ `
vec3 tissueTint(float d) {
  vec3 c = mix(vec3(1.0, .76, .42), vec3(1.0, .56, .38), smoothstep(.12, .55, d));
  c = mix(c, vec3(.96, .37, .29), smoothstep(.5, .95, d));
  c = mix(c, vec3(.62, .09, .14), smoothstep(.9, 1.45, d));
  c = mix(c, vec3(.3, .04, .12), smoothstep(1.4, 2.2, d));
  return c * exp(-.35 * d);
}
`;

export const buildWarmHeart: SanctuaryBuilder = () => {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#3a1f14');
  // Direct (non-HDR) fallback keeps a warm fog; the volume pass replaces it.
  const fallbackFog = new THREE.FogExp2('#c08a68', .035);
  scene.fog = fallbackFog;
  const camera = new THREE.PerspectiveCamera(49, 1, .06, 80);
  const noise = createNoiseVolume(48, 23);
  // Sparse branching vessels, grown once on the CPU (see warmVessels.ts).
  const vessels = createVesselAtlas(512, 29);
  const life = {
    uLifeTime: { value: 0 },
    uBreath: { value: warmBreath(0) },
    uTouchPos: { value: point(0, -50, 0) },
    uTouchAge: { value: -1 },
  };
  // The heart sits in an alcove at the end of the chamber, close enough to hold the eye.
  const core = point(-.05, 1.72, -9.4);

  /*
   * Living membrane: smooth tissue with subtle mottling, and sparse branching vessels beneath
   * it, read from a vessel atlas grown on the CPU (`warmVessels.ts`): trees rising from the
   * root and forking toward the rim on the folds and petals, a meandering network in the walls
   * and floor. Vessels barely touch the reflected colour; they thicken the tissue the light
   * crosses, so they show as soft, slightly darker red lines only where light passes through
   * thin tissue, and blur away where it is thick. Broad structure comes from the shared noise
   * volume, so the shader needs no per-pixel ALU noise. Far surfaces lose their fine detail,
   * as if slightly out of focus in the warm air. A touch spreads a ring of light.
   */
  interface TissueOptions {
    key: string; color: string; vein: string; thin: number; roughness: number; lift: number;
    scale?: number; sheen?: number; sheenColor?: string; sheenRoughness?: number; bump?: number; outside?: number; satin?: number; coatRoughness?: number; specular?: number; coreGlow?: number; env?: number;
    /** Vessels from the atlas: 'tree' (rooted at uv.y = 0) or 'net'; uv scale; strength; how much of the surface has none (0..1). */
    vessels: { channel: 'tree' | 'net'; scale: [number, number]; strength: number; sparse?: number };
    /** Amplitude (m) of a slow travelling wave that deforms the sheet (more toward uv.y = 1) and moves its highlights. */
    wave?: number;
    /** Optical depth of tissue the light crosses: thin sheets glow gold, thick or stacked layers crimson and wine. */
    depth?: number;
    /** Extra optical depth on the vessels, which read as darker rose lines against the light. */
    veinDepth?: number;
    /** Extra outside light where the surface rises above the floor (the floor curling into the walls). */
    outsideRise?: number;
    /** Back light gathering where a thin sheet turns edge-on to the eye: the glowing rims of back-lit petals. */
    edgeGlow?: number;
    /** The heart's light through the tissue falls off as 1 / (k d^2 + c): [k, c]. */
    coreFalloff?: [number, number];
    /** Tissue far from the heart deepens toward crimson and wine, near it toward gold (0 = off). */
    coreTint?: number;
    /** Soft light bounced around the chamber (linear radiance): a cooler rose-mauve that only shows in shade. */
    ambientGlow?: [number, number, number];
    /** Tissue down by the floor lies in shade: this much less light at floor level (0..1). */
    floorShade?: number;
    /** Strength of the forward-scattering lobe for light from behind the sheet (default 1.3). */
    forward?: number;
    /** How much of the transmitted light keeps its own colour instead of the albedo's (0..1). */
    transmitWhite?: number;
    /**
     * A thin, see-through sheet: coverage follows the optical path through it (1 - e^(-density * thickness / cos)),
     * so thin margins are clear, roots and edge-on folds dense, and the sheets behind show through.
     * Needs the per-vertex `shape` from `veilShape`.
     */
    veil?: { density: number; base: number };
  }
  function tissue(o: TissueOptions) {
    const material = new THREE.MeshPhysicalMaterial({
      color: o.color, roughness: o.roughness, metalness: 0, clearcoat: o.satin ?? 0,
      sheen: o.sheen ?? .4, sheenColor: new THREE.Color(o.sheenColor ?? '#ffb8a0'), sheenRoughness: o.sheenRoughness ?? .75, specularIntensity: o.specular ?? .5,
      clearcoatRoughness: o.coatRoughness ?? .3, envMapIntensity: o.env ?? 1.4,
      side: THREE.DoubleSide,
    });
    if (o.veil) {
      // Premultiplied "over": the sheet adds its own glow and lets (1 - coverage) of what lies behind through.
      material.transparent = true;
      material.depthWrite = true;
      material.forceSinglePass = true;
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor;
      material.blendDst = THREE.OneMinusSrcAlphaFactor;
    }
    const v = o.vessels;
    const [sharp, soft] = v.channel === 'tree' ? ['r', 'g'] : ['b', 'a'];
    applyTranslucency(material, {
      key: `warm-tissue-${o.key}`, color: new THREE.Color(1.0, .76, .5), forward: o.forward ?? 1.3, diffuse: 1.0, distortion: .22, power: 3,
      wrap: .6, wrapTint: new THREE.Color(.9, .22, .2),
      uniforms: { ...life, uTissueNoise: { value: noise }, uVessels: { value: vessels }, uCorePos: { value: core } },
      declarations: 'precision highp sampler3D; uniform sampler3D uTissueNoise; uniform sampler2D uVessels; uniform vec3 uCorePos; uniform float uLifeTime; uniform float uBreath; uniform vec3 uTouchPos; uniform float uTouchAge; varying float vTissueThin; varying vec2 vTissueUv;'
        + (o.veil ? ' varying vec2 vTissueShape;' : '')
        + TISSUE_TINT
        // The travelling wave that deforms the folds (vertex) and tilts their shading normal (fragment) alike.
        + `float tissueWave(vec3 p, float rim) { return ${f(o.wave ?? 0)} * (.35 + .65 * rim) * (sin(dot(p, vec3(.8, .55, .35)) * 1.7 - uLifeTime * .55) * .7 + sin(dot(p, vec3(-.4, .9, .2)) * 2.9 + uLifeTime * .37) * .3); }`,
      thickness: `
vec3 tp = vTranslucentWorld * ${f(o.scale ?? 1)};
vec4 tn = texture(uTissueNoise, tp * .085);
// Far surfaces soften, as if slightly out of focus in the warm air.
float tFar = smoothstep(7.0, 16.0, length(vViewPosition));
// Subtle mottling: broad and a little finer, never a pattern.
float tMottle = ((tn.r - .5) * 1.0 + (tn.g - .5) * .5 + (texture(uTissueNoise, tp * .31 + .17).b - .5) * .35) * (1.0 - .55 * tFar);
float tThinNow = clamp(vTissueThin, 0.0, 1.0);
vec4 tAtlas = texture(uVessels, vTissueUv * vec2(${f(v.scale[0])}, ${f(v.scale[1])}));
// Through thick tissue only a vessel's blurred shadow shows; through a thin sheet, its sharper line.
float tVein = mix(tAtlas.${soft} * .42, max(tAtlas.${sharp} * .85, tAtlas.${soft} * .45), tThinNow * tThinNow) * ${f(v.strength)} * (1.0 - .5 * tFar);
${v.sparse ? `tVein *= smoothstep(${f(v.sparse - .12)}, ${f(v.sparse + .12)}, texture(uTissueNoise, tp * .028 + .61).a);` : ''}
diffuseColor.rgb *= .92 + .16 * tMottle;
${o.floorShade ? `float tLow = mix(${f(1 - o.floorShade)}, 1.0, smoothstep(-.2, 1.8, vTranslucentWorld.y));
diffuseColor.rgb *= tLow;` : 'float tLow = 1.0;'}
diffuseColor.rgb = mix(diffuseColor.rgb, ${glsl(o.vein)}, tVein * .05);
translucentThin = ${f(o.thin)} * vTissueThin * (1.0 - .3 * tVein) * (.92 + .16 * tMottle);
// Light crossing the tissue takes the colour of the depth it crossed (see tissueTint); vessels deepen it.
float tDepth = ${f(o.depth ?? 1)} * (1.9 - vTissueThin * 1.55) * (1.0 - .28 * tMottle) + tVein * ${f(o.veinDepth ?? 1)};
${o.veil ? 'tDepth *= mix(.78, 1.28, vTissueShape.x);' : ''}
${o.coreTint ? `tDepth *= mix(${f(1 - .3 * o.coreTint)}, ${f(1 + .35 * o.coreTint)}, smoothstep(2.5, 11.0, distance(vTranslucentWorld, uCorePos)));` : ''}
vec3 tThrough = tissueTint(max(tDepth, 0.0));
${o.veil ? '// Some sheets lean rose rather than amber.\ntThrough *= mix(vec3(.95, .86, 1.22), vec3(1.0), smoothstep(.1, .45, vTissueShape.x));' : ''}
`,
    });
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nattribute vec3 lift;\nattribute float thin;\nvarying float vTissueThin;\nvarying vec2 vTissueUv;\nuniform float uLifeTime; uniform float uBreath; uniform vec3 uTouchPos; uniform float uTouchAge;${o.veil ? '\nattribute vec2 shape;\nvarying vec2 vTissueShape;' : ''}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
{
  // Breathing lift along the mid-surface normal, phased across the chamber; a touch ripple.
  float phase = dot(position, vec3(.11, .17, -.29));
  float breathe = (uBreath - .5) * ${f(o.lift)} + sin(uLifeTime * .41 + phase * 2.0) * ${f(o.lift * .35)};
  float touch = 0.0;
  if (uTouchAge >= 0.0 && uTouchAge < 14.0) {
    float d = distance(position, uTouchPos);
    float r = uTouchAge * .5;
    touch = exp(-pow((d - r) / .4, 2.0)) * exp(-uTouchAge * .3) * smoothstep(0.0, .5, uTouchAge) * .045;
  }
  transformed += lift * (breathe + touch + tissueWave(position, uv.y));
  vTissueThin = thin;
  vTissueUv = uv;${o.veil ? '\n  vTissueShape = shape;' : ''}
}`).replace('void main() {', `float tissueWave(vec3 p, float rim) { return ${f(o.wave ?? 0)} * (.35 + .65 * rim) * (sin(dot(p, vec3(.8, .55, .35)) * 1.7 - uLifeTime * .55) * .7 + sin(dot(p, vec3(-.4, .9, .2)) * 2.9 + uLifeTime * .37) * .3); }\nvoid main() {`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor * (.94 + .1 * tMottle), .12, 1.0);
// Transmitted light takes the colour of the tissue it crossed (see tDepth).
translucentTransmit = tThrough * clamp(translucentThin, 0.0, 1.0) * mix(diffuseColor.rgb, vec3(1.0), ${f(o.transmitWhite ?? .45)});
`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal = bwSurfaceBump(-vViewPosition, normal, tVein * .0005 + tMottle * .0035, ${f(o.bump ?? .5)} * (1.0 - .7 * tFar));
${o.wave ? `normal = bwSurfaceBump(-vViewPosition, normal, tissueWave(vTranslucentWorld, vTissueUv.y), 1.0);` : ''}
`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  // Honey light filtering in from beyond the cocoon: brighter overhead and toward the core,
  // in soft patches where the membrane thins.
  vec3 wp = vTranslucentWorld;
  float field = (.5 + .5 * smoothstep(-.2, 4.2, wp.y)) * (.6 + .6 * smoothstep(1.0, 9.0, -wp.z));
  float drift = texture(uTissueNoise, wp * .05 + vec3(uLifeTime * .006, .3, uLifeTime * .004)).r * .65
    + texture(uTissueNoise, wp * .11 + vec3(-uLifeTime * .004, uLifeTime * .005, .37)).g * .35;
  field *= .42 + .95 * smoothstep(.32, .68, drift);
  float outside = ${f(o.outside ?? 0)} + ${f(o.outsideRise ?? 0)} * smoothstep(.05, .75, wp.y);
  totalEmissiveRadiance += vec3(1.6, 1.15, .8) * outside * field * translucentTransmit * (.82 + .25 * uBreath) * tLow;
  ${o.ambientGlow ? `totalEmissiveRadiance += vec3(${o.ambientGlow.map(f).join(', ')}) * tLow * (.9 + .2 * tMottle);` : ''}
  ${o.edgeGlow ? `{
    // Where the sheet turns edge-on, the eye looks along it toward the light behind: a back-lit
    // rim glow that outlines each lobe against the one beyond it.
    float edgeOn = 1.0 - abs(dot(normal, normalize(vViewPosition)));
    totalEmissiveRadiance += vec3(1.5, .95, .5) * ${f(o.edgeGlow)} * edgeOn * edgeOn * edgeOn * field * translucentTransmit * (.85 + .2 * uBreath);
  }` : ''}
  // The heart's light passing through the tissue closest to it: gold near the heart, fading outward.
  vec3 toCore = uCorePos - wp;
  totalEmissiveRadiance += vec3(2.4, 1.25, .5) * ${f(o.coreGlow ?? .25)} * translucentTransmit * (.82 + .3 * uBreath) / (dot(toCore, toCore) * ${f(o.coreFalloff?.[0] ?? .9)} + ${f(o.coreFalloff?.[1] ?? .35)});
  if (uTouchAge >= 0.0 && uTouchAge < 14.0) {
    float d = distance(vTranslucentWorld, uTouchPos);
    float r = uTouchAge * .5;
    float ring = exp(-pow((d - r) / (.2 + uTouchAge * .04), 2.0)) * exp(-uTouchAge * .26) * smoothstep(0.0, .5, uTouchAge);
    float bloom = exp(-d * d / (.12 + uTouchAge * .2)) * exp(-uTouchAge * .42) * smoothstep(0.0, .35, uTouchAge);
    totalEmissiveRadiance += vec3(1.0, .56, .3) * (ring * 1.3 + bloom * .6) * (.7 + .5 * translucentThin);
  }
}
`);
      if (o.veil) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `{
  // Coverage of a thin sheet: the optical path through it grows as it turns edge-on.
  float veilCos = abs(dot(normalize(vNormal), normalize(vViewPosition)));
  float veilAlpha = 1.0 - exp(-${f(o.veil.density)} * (${f(o.veil.base)} + (1.0 - tThinNow) + tVein * .5) / max(veilCos, .2));
  // The sheet's side edges, where it meets its neighbours and the wall, dissolve softly.
  float veilSide = smoothstep(0.0, .45, vTissueShape.y);
  veilAlpha *= veilSide;
  // Nothing there: write no depth, so nothing behind is cut away by an invisible edge.
  if (veilAlpha < .015) discard;
  outgoingLight *= veilSide;
  // Only the covered fraction scatters diffusely; reflections and the transmitted glow stay whole.
  outgoingLight -= totalDiffuse * (1.0 - veilAlpha);
  gl_FragColor = vec4(max(outgoingLight, 0.0), veilAlpha);
}`);
      }
    };
    const base = material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey = () => `${base()}|warm-tissue-life-v7|${o.key}`;
    return material;
  }

  // Walls are thick and stacked: wine and crimson in the folds, coral where lit, gold only where thin,
  // and a cooler rose-mauve where only the ambient light reaches.
  const wallTissue = tissue({ key: 'wall', color: '#7e3e58', vein: '#3e0c18', thin: .5, roughness: .55, specular: .45, satin: .3, sheen: .25, sheenColor: '#d8a0c0', bump: .3, outside: .8, coreGlow: 3, floorShade: .8, ambientGlow: [.05, .022, .06], lift: .018, wave: .012, scale: .9, depth: 1.85, veinDepth: 1.1,
    vessels: { channel: 'net', scale: [9, 6], strength: .6, sparse: .58 } });
  // The floor is moist: a thin clear film over soft tissue catches the heart's glow in broken glints.
  const floorTissue = tissue({ key: 'floor', color: '#6e2230', vein: '#4a0f1c', thin: .6, roughness: .55, specular: .3, satin: .3, coatRoughness: .42, sheen: 0, env: .9, bump: .3, outside: 1.8, outsideRise: .4, coreGlow: 3.0, forward: .3, ambientGlow: [.026, .008, .03], lift: .008, scale: 1.2, depth: 1.7, veinDepth: 1.0,
    vessels: { channel: 'net', scale: [3.2, 5.5], strength: .7, sparse: .55 } });
  // Iris folds: thin, see-through membrane petals, thick at the root, thin toward a rolled lip.
  // Little diffuse body and a faint moist sheen: what the eye reads is the light coming through.
  const veil = tissue({ key: 'veil', color: '#5e1c2c', vein: '#4a0e1e', thin: 1, roughness: .4, specular: .45, satin: .22, coatRoughness: .25, sheen: .12, env: .6, bump: .45, outside: .5, edgeGlow: 1.5, coreGlow: 2.0, coreFalloff: [.12, .6], coreTint: 1, ambientGlow: [.014, .005, .016], lift: .025, wave: .035, depth: 1.0, veinDepth: 1.3, transmitWhite: .6,
    veil: { density: 1.0, base: .15 }, vessels: { channel: 'tree', scale: [1, 1], strength: .85 } });
  // The bud's petals are lanterns around the seed: lit through from within, the seed glowing through them.
  const budPetal = tissue({ key: 'bud', color: '#6a2030', vein: '#5a1424', thin: .95, roughness: .45, specular: .35, satin: .15, sheen: .1, env: .5, bump: .3, outside: .15, edgeGlow: 2.0, coreGlow: 1.0, lift: .01, wave: .008, depth: .95, veinDepth: 1.2, transmitWhite: .6,
    veil: { density: 1.2, base: .2 }, vessels: { channel: 'tree', scale: [1, 1], strength: .45 } });

  const habitat = new THREE.Group(); scene.add(habitat);
  const targets: THREE.Object3D[] = [];
  function add(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], touch = true) {
    const mesh = new THREE.Mesh(geometry, material);
    habitat.add(mesh); if (touch) targets.push(mesh); return mesh;
  }

  // The cocoon: one continuous lofted wall with soft noise folds, narrowing to a throat
  // before the heart's alcove and closing behind it. More rings near the viewer.
  const centreY = 1.35;
  const profile = (z: number) => {
    let p = THREE.MathUtils.lerp(1, .6, smooth(-z, 3.0, 8.2));
    p = THREE.MathUtils.lerp(p, .7, smooth(-z, 7.5, 11));
    return p * Math.sqrt(THREE.MathUtils.clamp((z + 14.6) / 3.4, 0, 1));
  };
  const wallAt = (theta: number, z: number) => {
    const s = Math.sin(theta), c = Math.cos(theta);
    const prof = profile(z);
    const ry = THREE.MathUtils.lerp(1.75, 3.25, smooth(s, -.4, .4));
    const floorCalm = smooth(s, -.95, -.45);
    const folds = fbm3(c * 1.25 + 4, s * 1.25, z * .2, 4) * .6 + fbm3(c * 3.1, s * 3.1 + 2, z * .55 + 9, 3) * .16 + Math.sin(Math.atan2(s, c) * 14 + z * .4) * .05;
    // Folds recess outward freely but barely bulge inward, so they never pierce the iris folds.
    const r = 1 + (folds > 0 ? folds : folds * .18) * floorCalm * .4;
    const cx = .22 * Math.sin(z * .21), cy = centreY + .18 * Math.sin(z * .17 + 1) + (1 - prof) * .35;
    // Below the sides the wall sinks well under the floor, so the two never cross in terraces.
    const sink = .8 * smooth(-s, .25, .85);
    return point(cx + c * 4.35 * prof * r, cy + s * ry * prof * r - sink, z + fbm3(c * 2, s * 2, z * .4, 2) * .3 * floorCalm);
  };
  add(surface(180, 150, (u, v) => wallAt(-Math.PI / 2 + u * TAU, 6.4 - 21.4 * Math.pow(v, 1.18))), wallTissue);

  // A moist floor of soft folds running along the chamber and converging on the heart: a shallow
  // path down the middle, rounded rolls either side that swell beside the viewer like a nest, all
  // curving up into the walls. The crests are thinner (they glow a little where light comes
  // through) and the valleys thick.
  /** 0 in a valley, 1 on a crest. */
  const foldCrest = (x: number, z: number) => {
    const prof = Math.max(profile(z), .45);
    const s = x / prof + fbm3(x * .28, z * .22, 8.1, 2) * .7;
    return .5 - .5 * Math.cos(s * 3.1);
  };
  const floorHeight = (x: number, z: number) => {
    const near = smooth(z, -3.5, 1.5);
    // Two rolls either side of the path; farther out the floor lies smooth and curves up into the walls.
    const lateral = 1 - smooth(Math.abs(x) / Math.max(profile(z), .45), 1.7, 2.9);
    const folds = Math.pow(foldCrest(x, z), 1.5) * (.16 + .22 * near) * (.7 + .3 * noise3(x * .5, z * .3, 1.7)) * (1 - .6 * smooth(-z, 7.5, 10.5)) * lateral;
    // It curves up into the walls as the chamber narrows, and beyond the heart rises into the closing
    // wall, so it never ends in an edge.
    return -.16 + .035 * Math.sin(z * .5 + x * .35) + fbm3(x * .45, z * .45, 3.3, 3) * .07
      + Math.pow(Math.abs(x) / (4.4 * Math.max(profile(z), .5)), 3) * .9 + smooth(-z, 4, 11) * .42 + smooth(-z, 11, 14.5) * .5 + folds;
  };
  const floorX = (u: number) => (u - .5) * 9.6, floorZ = (v: number) => 6.4 - 21.6 * Math.pow(v, 1.12);
  add(surface(200, 220, (u, v) => point(floorX(u), floorHeight(floorX(u), floorZ(v)), floorZ(v)), (u, v) => .25 + .75 * Math.pow(foldCrest(floorX(u), floorZ(v)), 1.5)), floorTissue);

  const wallBase = (theta: number, z: number) => {
    const s = Math.sin(theta), c = Math.cos(theta);
    const prof = profile(z);
    const ry = THREE.MathUtils.lerp(1.75, 3.25, smooth(s, -.4, .4));
    const cx = .22 * Math.sin(z * .21), cy = centreY + .18 * Math.sin(z * .17 + 1) + (1 - prof) * .35;
    return { centre: new THREE.Vector2(cx, cy), offset: new THREE.Vector2(c * 4.35 * prof, s * ry * prof) };
  };
  // Iris folds: rings of membrane petals arching over the tunnel from the wall, each funnelled
  // toward the heart. Seen through one another they are the layers the light crosses; the haze
  // shows the cones of light their openings let through.
  const ringSpecs = [
    { z: 1.5, inner: .5, lobes: 5, seed: 3, petals: 6 },
    { z: -1.4, inner: .5, lobes: 6, seed: 7, petals: 7 },
    { z: -4.2, inner: .53, lobes: 5, seed: 11, petals: 8 },
    { z: -6.6, inner: .57, lobes: 7, seed: 17, petals: 7 },
  ];
  const rimOf = (spec: typeof ringSpecs[number], theta: number) => spec.inner + .05 * Math.sin(theta * spec.lobes + spec.seed) + .05 * fbm3(theta * 1.6 + spec.seed, spec.seed * .7, .5, 2);
  const archStart = .1, archEnd = Math.PI - .1;
  ringSpecs.forEach((spec, index) => {
    const random = seeded(3300 + spec.seed * 13);
    // Each fold is a ring of overlapping petals, alternately in front and behind. Every petal is
    // a single thin sheet with its own shape: a broad rounded crown, fullest a little off-centre,
    // a gentle wave along the margin, which rolls softly back, away from the viewer, into a lip.
    const behindParts: THREE.BufferGeometry[] = [], frontParts: THREE.BufferGeometry[] = [];
    // Rings differ in petal count and phase, so petals never line up from one fold to the next.
    const count = spec.petals, stagger = index % 2 ? .18 : -.18;
    const baseSpan = (archEnd - archStart) / count * 1.55;
    for (let j = 0; j < count; j++) {
      const centre = archStart + (archEnd - archStart) * THREE.MathUtils.clamp((j + .5 + stagger) / count, .03, .97) + (random() - .5) * .08;
      const isBehind = j % 2 === 1;
      const behind = isBehind ? .16 + random() * .06 : random() * .04;
      const pleats = 2 + Math.floor(random() * 2), phase = random() * TAU, wrinkle = random() * 40;
      const peak = .38 + random() * .24;
      // No two petals the same size.
      const span = baseSpan * (.86 + random() * .28), reachJitter = (random() - .5) * .12;
      const waves = 1.4 + random() * 1.2, wavePhase = random() * TAU, waveAmp = .018 + random() * .014;
      const roll = .045 + random() * .03;
      const offset = random(), tone = random();
      // Petals near the arch's ends are shorter, and stay symmetric, so they tuck into the wall
      // instead of curling into hooks.
      const endC = smooth(centre, archStart + .1, archStart + .7) * (1 - smooth(centre, archEnd - .7, archEnd - .1));
      const tipFrac = THREE.MathUtils.lerp(1, rimOf(spec, centre) + reachJitter, .38 + .62 * endC);
      const funnelDepth = .55 * (.5 + .5 * endC);
      // Rows gather toward the rim, where the sheet rolls.
      const rimV = (v: number) => 1 - Math.pow(1 - v, 1.35);
      const sheet = surface(52, 34, (u, vRaw) => {
        const v = rimV(vRaw);
        const theta = centre + (u - .5) * span * (.45 + .55 * endC) * (1 - .14 * v * v);
        const warped = u < peak ? .5 * u / peak : .5 + .5 * (u - peak) / (1 - peak);
        // A broad, rounded crown (a superellipse across the petal) that sweeps steeply back to the wall at the sides.
        const across = Math.pow(1 - Math.pow(Math.abs(2 * warped - 1), 2.1), 1 / 2.1);
        const rimHere = THREE.MathUtils.lerp(1, tipFrac, across);
        const curl = smooth(v, .84, 1);
        const frac = THREE.MathUtils.lerp(1.3, rimHere, Math.pow(v, .85)) + .025 * curl * curl;
        const funnel = funnelDepth * Math.pow(v, 1.2);
        const { centre: c, offset: o } = wallBase(theta, spec.z - funnel - behind);
        // Broad gathers in the sheet; a gentle wave along the margin; the sides cup forward over the petal behind.
        const gather = Math.sin(u * Math.PI * pleats + phase + v * 1.2) * .06 * Math.pow(v, .8);
        const wrinkles = fbm3(u * 2.5 + spec.seed + j, v * 2.5, 2.2 + wrinkle, 3) * .035 * v;
        const wave = Math.sin(u * Math.PI * waves + wavePhase) * waveAmp * smooth(v, .45, 1) * across;
        const cup = (1 - across) * .14 * Math.pow(v, 1.3);
        // The margin rolls back, away from the viewer, in a soft round lip.
        const z = spec.z - funnel - behind + gather + wrinkles + wave + cup - roll * curl * curl;
        return point(c.x + o.x * frac, c.y + o.y * frac, z);
      },
      // Thick at the root, a thin glowing sheet, then a doubled, denser rolled lip.
      (u, vRaw) => { const v = rimV(vRaw); return (.15 + .85 * Math.pow(v, 1.4)) * (1 - .4 * smooth(v, .9, 1)) * (.8 + .2 * Math.sin(Math.PI * u)); },
      // Each petal reads its own window of the vessel trees: trunks at the root, twigs toward the rim.
      (u, vRaw) => [offset + u * .34, rimV(vRaw)]);
      (isBehind ? behindParts : frontParts).push(veilShape(sheet, tone));
    }
    // Sheets blend in draw order: farther folds first, and in each fold the petals behind first.
    const parts = [...behindParts, ...frontParts];
    const merged = mergeGeometries(parts, false)!;
    parts.forEach((g) => g.dispose());
    add(merged, veil).renderOrder = -10 - index;
  });
  // Warm daylight beyond the cocoon: broad sources well outside the wall, so their light
  // reaches the folds softly through wall and fold alike, never as a hot spot.
  const outsideLights = ([[Math.PI - .7, -2.6, 1.9], [.62, -4.2, 1.8], [Math.PI / 2 + .1, -6.6, 1.7]] as const).map(([theta, z, out]) => {
    const { centre, offset } = wallBase(theta, z);
    return point(centre.x + offset.x * out, centre.y + offset.y * out, z);
  });

  // The bud around the heart: three whorls of smooth, spoon-shaped petals, each cupped across
  // and rolling back a little at its tip. The outer whorl opens wide, the middle one half-open,
  // and the inner one wraps closely around the glowing seed and is lit through from within.
  // Its mouth turns toward the viewer, a little upward and aside.
  const budAxis = new THREE.Quaternion().setFromEuler(new THREE.Euler(-.24, .16, 0));
  const budScale = 1.5;
  const budLocal = new THREE.Vector3();
  const whorls = [
    { count: 7, base: .3, reach: .8, open: 1.25, len: 2.05, width: .6, cup: .07, start: -.8, phase: .2, tone: [.45, 1], seed: 4400 },
    { count: 5, base: .24, reach: .5, open: 1.15, len: 1.5, width: .72, cup: .06, start: -.72, phase: .2 + Math.PI / 7, tone: [.25, .7], seed: 4500 },
    // The innermost petals wrap the seed closely; thinner, they glow gold with its light.
    { count: 4, base: .25, reach: .36, open: 1.0, len: 1.1, width: .9, cup: .05, start: -.64, phase: .95, tone: [0, .3], seed: 4600 },
  ];
  const budParts: Array<{ geometry: THREE.BufferGeometry; distance: number }> = [];
  const budEye = point(.1, 1.24, 4.55);
  whorls.forEach((whorl) => {
    for (let k = 0; k < whorl.count; k++) {
      const random = seeded(whorl.seed + k * 17);
      const phi = whorl.phase + k / whorl.count * TAU + (random() - .5) * .2;
      const reach = whorl.reach * (.9 + random() * .2), len = whorl.len * (.92 + random() * .14);
      const offset = random();
      // One smooth sheet per petal (double-sided): two faces a few millimetres apart fought in the
      // depth buffer at this distance and striped the petals as if crumpled.
      const tone = THREE.MathUtils.lerp(whorl.tone[0], whorl.tone[1], random());
      const geometry = veilShape(surface(30, 40, (u, v) => {
        // A spoon: a narrow claw, a broad rounded blade and a soft tip that rolls back a little.
        const width = whorl.width * Math.pow(Math.sin(Math.PI * (.07 + .8 * v)), .55);
        const a = phi + (u - .5) * 2 * width;
        const across = (u - .5) * 2;
        const tip = smooth(v, .76, 1);
        const r = whorl.base + reach * Math.pow(v, whorl.open) + whorl.cup * (1 - across * across) * Math.sin(Math.PI * Math.min(v * 1.1, 1)) + .05 * tip * tip;
        budLocal.set(Math.cos(a) * r, Math.sin(a) * r * 1.05, whorl.start + len * v - .06 * tip * tip).multiplyScalar(budScale).applyQuaternion(budAxis);
        return budLocal.clone().add(core);
      }, (u, v) => .35 + .65 * v, (u, v) => [offset + u * .3, v]), tone);
      geometry.computeBoundingSphere();
      budParts.push({ geometry, distance: geometry.boundingSphere!.center.distanceTo(budEye) });
    }
  });
  // The camera barely moves, so the petals are merged once in back-to-front order: on the cup's far
  // side the outer petals lie behind the inner ones, on its near side in front of them.
  budParts.sort((a, b) => b.distance - a.distance);
  add(mergeGeometries(budParts.map((p) => p.geometry), false)!, budPetal).renderOrder = -22;
  budParts.forEach((p) => p.geometry.dispose());

  // The heart: a soft seed nested in the bud, its lobes twisting like a closed bud, lit from inside. Its
  // light is deepest gold where the eye looks through most of it and deep rose at its limb and
  // in the creases between lobes; it never reaches white. It swells with the breath and carries
  // a faint, slow heartbeat.
  const seedUniforms = { uLifeTime: life.uLifeTime, uPulse: { value: .5 }, uNoise: { value: noise } };
  const seedGeometry = new THREE.SphereGeometry(1, 96, 64);
  // Turn the sphere's poles onto local z, the bud's axis.
  seedGeometry.rotateX(Math.PI / 2);
  {
    const position = seedGeometry.getAttribute('position');
    const q = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      q.fromBufferAttribute(position, i);
      const { x, y, z } = q;
      const angle = Math.atan2(y, x);
      const lobe = .055 * Math.cos(5 * angle + 1.8 * z + .4) * (1 - z * z);
      const tip = 1 - .08 * z * z;
      const scale = 1 + lobe + noise3(x * 1.7, y * 1.7, z * 1.7) * .025;
      position.setXYZ(i, x * scale * .78, y * scale * .78, z * scale * tip * .83);
    }
    seedGeometry.computeVertexNormals();
  }
  const coreMesh = new THREE.Mesh(seedGeometry, new THREE.ShaderMaterial({
    uniforms: seedUniforms,
    vertexShader: /* glsl */ `
varying vec3 vNormalV; varying vec3 vViewV; varying vec3 vLocal;
void main() {
  vLocal = position / .8;
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  vViewV = -view.xyz; vNormalV = normalMatrix * normal;
  gl_Position = projectionMatrix * view;
}`,
    fragmentShader: /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise; uniform float uLifeTime; uniform float uPulse;
varying vec3 vNormalV; varying vec3 vViewV; varying vec3 vLocal;
void main() {
  float facing = clamp(dot(normalize(vNormalV), normalize(vViewV)), 0.0, 1.0);
  // 1 on a lobe, 0 down in the crease between two lobes.
  float lobe = pow(.5 + .5 * cos(5.0 * atan(vLocal.y, vLocal.x) + 2.2 * vLocal.z + .4), .7);
  // Light moving slowly inside, seen through the skin.
  float inner = dot(texture(uNoise, vLocal * 1.3 + vec3(0.0, uLifeTime * .012, uLifeTime * .007)), vec4(.5, .3, .2, 0.0));
  float through = pow(facing, 1.3);
  // Slow filaments of brighter light drifting inside, seen through the skin.
  float strands = smoothstep(.45, .8, texture(uNoise, vLocal * vec3(.9, .9, 2.2) + vec3(uLifeTime * .01, 0.0, -uLifeTime * .008)).g);
  vec3 limb = vec3(.7, .07, .03), body = vec3(2.3, .48, .1), heart = vec3(3.5, 1.15, .2);
  vec3 c = mix(limb, body, smoothstep(.0, .55, through));
  c = mix(c, heart, smoothstep(.4, 1.0, through) * (.5 + .5 * lobe) * (.7 + .6 * inner));
  c *= .82 + .36 * strands * smoothstep(.2, .8, through);
  c *= mix(.8, 1.0, lobe);
  c *= .84 + .26 * uPulse;
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }));
  coreMesh.position.copy(core);
  // Tipped toward the viewer, so its lobes are seen twisting up its side to a soft crown.
  coreMesh.quaternion.setFromEuler(new THREE.Euler(-.72, .2, .15));
  scene.add(coreMesh);

  // One strong, motivated key (the heart, just in front of the seed, so it lights the bud from
  // within and the nearest folds from behind); light from beyond the walls; a dim ambient.
  const coreLight = new THREE.PointLight('#ffb070', 16, 0, 2); coreLight.position.copy(core).add(point(0, .1, 1.4)); scene.add(coreLight);
  const foldLights = outsideLights.map((position, i) => {
    const light = new THREE.PointLight(['#ffc490', '#ffb884', '#ffc08c'][i], [9, 8, 10][i], 0, 2);
    light.position.copy(position); scene.add(light); return light;
  });
  // A softer source behind the bud warms the alcove and shines through the bud's petals.
  const alcoveLight = new THREE.PointLight('#ffb884', 6, 0, 2); alcoveLight.position.copy(core).add(point(0, .15, -1.9)); scene.add(alcoveLight);
  // The heart's glow reaching the near floor, so the moist folds beside the viewer catch it.
  const nearBounce = new THREE.PointLight('#ff9c80', 2.4, 0, 2); nearBounce.position.set(-1.6, 2.4, -1.2); scene.add(nearBounce);
  // The glowing folds overhead and to one side light the floor softly, so its moist folds model.
  const ceilingGlow = new THREE.DirectionalLight('#ff9f86', .8); ceilingGlow.position.set(-3.5, 6, -2); ceilingGlow.target.position.set(0, 0, 0);
  scene.add(ceilingGlow, ceilingGlow.target);
  // Ambient shade is a cooler rose-mauve over deep wine, never grey.
  scene.add(new THREE.HemisphereLight('#b99ac8', '#2c0712', .45));

  // Drifting motes, lit by the core when near it.
  const motes = createSnowfall({
    seed: 7713,
    keyDirection: core.clone().sub(point(0, 1.2, 4.5)).normalize(),
    keyColor: new THREE.Color(.03, .022, .012),
    ambient: new THREE.Color(.07, .05, .03),
    // Motes only ever add light: specks of glow, never dark dust against bright petals.
    additive: true,
    lights: [{ position: core.clone(), color: new THREE.Color(20, 13, 6) }],
    layers: [
      { count: 380, min: point(-3.4, -.1, -10), max: point(3.4, 4.2, 3.6), size: [.012, .03], speed: [-.035, .03], sway: .35, softness: .5, opacity: .8, brightness: 1.6, focus: 1.6 },
      { count: 70, min: point(-1.6, .4, .6), max: point(1.8, 2.6, 3.4), size: [.012, .026], speed: [-.025, .02], sway: .25, softness: .9, opacity: .4, brightness: 1.4, focus: 2.2 },
    ],
  });
  scene.add(motes.group);

  let environment: THREE.WebGLRenderTarget | null = null;
  let haze: ReturnType<typeof createWarmHaze> | null = null;
  const raycaster = new THREE.Raycaster();
  let now = 0, touchAt = -100;
  function resize(aspect: number) {
    camera.aspect = aspect;
    if (aspect < .85) { camera.fov = 60; camera.position.set(.1, 1.2, 4.6); camera.lookAt(-.06, 1.62, -5.2); }
    else { camera.fov = aspect > 1.9 ? 46 : 50; camera.position.set(.1, 1.24, 4.55); camera.lookAt(-.08, 1.66, -5); }
    camera.updateProjectionMatrix();
  }
  resize(1);
  return {
    scene, camera, resize,
    post: {
      // Screen-space AO only hints where the folds overlap and meet the floor: the membranes are
      // see-through, so a dark contact line under every edge would read as stacked card.
      exposure: .92, bloomStrength: .16, bloomThreshold: 0, aoStrength: .6, aoRadius: .4,
      saturation: 1.05, contrast: 1.22, shadowTint: [.93, .8, 1.08], highlightTint: [1.05, .97, .86], vignette: .5, grain: .02,
    },
    prepare(renderer) {
      // A warm radiance probe: the chamber's glow for moist reflections, never a flat fill.
      const probe = new THREE.Scene();
      const dome = new THREE.Mesh(new THREE.SphereGeometry(20, 48, 24), new THREE.ShaderMaterial({
        side: THREE.BackSide, uniforms: { uCore: { value: core.clone().sub(point(0, 1.2, 4.5)).normalize() } },
        vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `uniform vec3 uCore; varying vec3 vDir;
void main(){
  vec3 d = normalize(vDir);
  // The chamber as a moist surface sees it: deep wine below, crimson walls banded by the glowing
  // folds, rose overhead, and the heart's gold ahead.
  vec3 c = mix(vec3(.05, .01, .016), vec3(.22, .05, .06), smoothstep(-.5, .05, d.y));
  c = mix(c, vec3(.3, .09, .09), smoothstep(.1, .8, d.y));
  float bands = .5 + .5 * sin(atan(d.x, -d.z) * 9.0 + d.y * 4.0);
  c += vec3(.22, .08, .05) * bands * smoothstep(-.1, .3, d.y) * (1.0 - smoothstep(.6, .95, d.y));
  float toward = max(dot(d, uCore), 0.0);
  c += vec3(2.4, 1.5, .7) * pow(toward, 24.0) + vec3(.45, .2, .1) * pow(toward, 4.0);
  gl_FragColor = vec4(c, 1.0);
}`,
      }));
      probe.add(dome);
      const pmrem = new THREE.PMREMGenerator(renderer);
      environment = pmrem.fromScene(probe, 0, .1, 60);
      pmrem.dispose();
      dome.geometry.dispose(); (dome.material as THREE.Material).dispose();
      scene.environment = environment.texture;
      scene.environmentIntensity = .55;
    },
    createVolume() {
      haze = createWarmHaze({
        // Denser air: farther folds sink into warm haze, so the layers separate in depth.
        noise, core: core.clone(), coreColor: new THREE.Color(1.0, .4, .19).multiplyScalar(2.0), coreGlow: .08,
        ambient: new THREE.Color(.04, .02, .05), density: .032, floorDensity: .9, gain: 1, maxDistance: 24,
        // Soft shafts escape between the bud's petals and fan out through the haze.
        rings: ringSpecs.map((spec) => {
          const { centre, offset } = wallBase(0, spec.z - .3);
          const prof = profile(spec.z - .3);
          return { z: spec.z - .3, centre: centre.clone(), radii: new THREE.Vector3(Math.abs(offset.x), 3.25 * prof, 1.75 * prof), inner: spec.inner, lobes: spec.lobes, seed: spec.seed };
        }),
        shafts: {
          basis: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(budAxis)),
          // Gaps between the seven bud petals (petal k is centred on k / 7 turns + 0.2 rad).
          count: 7, phase: .2 + Math.PI / 7, strength: 1.2,
        },
      });
      return haze;
    },
    setPostActive(active) { scene.fog = active ? null : fallbackFog; },
    update(elapsed) {
      now = elapsed;
      const breath = warmBreath(elapsed);
      // The heart swells with the breath and carries a faint, slow heartbeat.
      const beat = heartBeat(elapsed);
      life.uLifeTime.value = elapsed;
      life.uBreath.value = breath;
      life.uTouchAge.value = touchAt < 0 ? -1 : elapsed - touchAt;
      coreLight.intensity = 16 * (.86 + .22 * breath) * (1 + .05 * beat);
      alcoveLight.intensity = 6 * (.86 + .22 * breath);
      // The fold lights drift on their own slow phases, never in step with the core.
      foldLights[0].intensity = 9 * (.85 + .18 * warmBreath(elapsed * .83 + 2.1));
      foldLights[1].intensity = 8 * (.85 + .18 * warmBreath(elapsed * .71 + 4.4));
      foldLights[2].intensity = 10 * (.85 + .18 * warmBreath(elapsed * .77 + 3.3));
      seedUniforms.uPulse.value = .72 * breath + .28 * beat;
      coreMesh.scale.setScalar(1 + .03 * (breath - .5) + .012 * beat);
      motes.update(elapsed);
      if (haze) {
        haze.uniforms.uBreath.value = breath;
        haze.uniforms.uPulse.value = beat;
        haze.uniforms.uTouchAge.value = life.uTouchAge.value;
        haze.uniforms.uTouchPos.value.copy(life.uTouchPos.value);
      }
    },
    interact(ndc) {
      scene.updateMatrixWorld(true); camera.updateMatrixWorld(true); raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit) return undefined;
      touchAt = now; life.uTouchPos.value.copy(hit.point); life.uTouchAge.value = 0;
      return { kind: 'warmth', strength: .27, x: THREE.MathUtils.clamp(ndc.x, -1, 1) };
    },
    dispose() {
      environment?.dispose(); environment = null;
      // The haze material belongs to the pipeline; the noise volume it shares is released here (a repeat dispose is a no-op).
      noise.dispose();
    },
  };
};
