import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { SanctuaryBuilder } from './worldTypes';
import { applyTranslucency } from '../shared/render/translucentSurface';
import { applyFabricSurface } from '../shared/render/fabricSurface';
import { createNoiseVolume } from '../shared/render/fireFlame';
import { fbm3, noise3, seeded } from '../shared/render/noise';
import { createSnowfall } from '../shared/render/snowFall';
import { createWarmHaze } from './atmosphere';
import { createVesselAtlas } from './warmVessels';

/*
 * 포근한 심장 — an original, code-only shelter of living, translucent tissue. No external assets.
 * A soft tunnel of folded membrane narrows toward a glowing heart. Five iris folds arch
 * over it, one behind another: bands of tissue with ruffled, scalloped rims and radial
 * vessels. Light from beyond the walls and from the heart crosses them layer after layer
 * (Beer-Lambert: thin rims pass warm gold, roots, vessels and stacked layers deepen to rose
 * and crimson), drifts slowly through the tissue in soft patches and pours through their
 * openings as cones of light in the haze. Plump velvet pillows make a nest for the viewer.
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
  return g;
}

/** Two continuous faces and a closed, thin rounded edge: no alpha cut-outs or floating rims. */
function membrane(nu: number, nv: number, at: (u: number, v: number) => THREE.Vector3, thickness: Field = (u, v) => .012 + .014 * Math.sin(u * Math.PI) ** 2 + .004 * Math.sin(v * 11 + u * 5) ** 2, thin: Field = () => 1, uvOf?: (u: number, v: number) => [number, number]) {
  const base = surface(nu, nv, at, thin);
  const p = base.getAttribute('position'), n = base.getAttribute('normal'), uv = base.getAttribute('uv'), th = base.getAttribute('thin');
  const positions: number[] = [], uvs: number[] = [], lift: number[] = [], thins: number[] = [], indices: number[] = [];
  for (let face = 0; face < 2; face++) for (let i = 0; i < p.count; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    const t = thickness(u, v) * (face === 0 ? 1 : -1);
    const mapped = uvOf ? uvOf(u, v) : [u, v];
    positions.push(p.getX(i) + n.getX(i) * t, p.getY(i) + n.getY(i) * t, p.getZ(i) + n.getZ(i) * t);
    uvs.push(mapped[0], mapped[1]); lift.push(n.getX(i), n.getY(i), n.getZ(i)); thins.push(th.getX(i));
  }
  const src = base.getIndex()!;
  for (let i = 0; i < src.count; i++) indices.push(src.getX(i));
  const faceCount = indices.length;
  for (let i = 0; i < src.count; i += 3) indices.push(src.getX(i) + p.count, src.getX(i + 2) + p.count, src.getX(i + 1) + p.count);
  const edgeStart = indices.length;
  const edge = (a: number, b: number) => { indices.push(a, a + p.count, b, b, a + p.count, b + p.count); };
  for (let i = 0; i < nu; i++) { edge(i + 1, i); edge(nv * (nu + 1) + i, nv * (nu + 1) + i + 1); }
  for (let j = 0; j < nv; j++) { edge(j * (nu + 1), (j + 1) * (nu + 1)); edge((j + 1) * (nu + 1) + nu, j * (nu + 1) + nu); }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('lift', new THREE.Float32BufferAttribute(lift, 3));
  geometry.setAttribute('thin', new THREE.Float32BufferAttribute(thins, 1));
  geometry.setIndex(indices);
  // Front face, reverse face and the rounded edge take materials 0, 1 and 2.
  geometry.addGroup(0, faceCount, 0); geometry.addGroup(faceCount, faceCount, 1); geometry.addGroup(edgeStart, indices.length - edgeStart, 2);
  geometry.computeVertexNormals(); base.dispose();
  return geometry;
}

const glsl = (c: THREE.ColorRepresentation) => {
  const color = new THREE.Color(c);
  return `vec3(${color.r.toFixed(4)}, ${color.g.toFixed(4)}, ${color.b.toFixed(4)})`;
};
const f = (n: number) => n.toFixed(4);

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
  const core = point(-.05, 1.6, -11.6);

  /*
   * Living membrane: smooth tissue with subtle mottling, and sparse branching vessels beneath
   * it, read from a vessel atlas grown on the CPU (`warmVessels.ts`): trees rising from the
   * root and forking toward the rim on the folds and petals, a meandering network in the walls
   * and floor. Vessels barely touch the reflected colour; they thicken the tissue the light
   * crosses, so they show as soft, slightly darker red lines only where light passes through
   * thin tissue, and blur away where it is thick. A satin sheen, never a wet film. Broad
   * structure comes from the shared noise volume, so the shader needs no per-pixel ALU noise.
   * A touch spreads a ring of light.
   */
  interface TissueOptions {
    key: string; color: string; vein: string; thin: number; roughness: number; lift: number;
    scale?: number; sheen?: number; sheenRoughness?: number; bump?: number; outside?: number; satin?: number; specular?: number; coreGlow?: number; env?: number;
    /** Vessels from the atlas: 'tree' (rooted at uv.y = 0) or 'net'; uv scale; strength; how much of the surface has none (0..1). */
    vessels: { channel: 'tree' | 'net'; scale: [number, number]; strength: number; sparse?: number };
    /** Amplitude (m) of a slow travelling wave that deforms the sheet (more toward uv.y = 1) and moves its highlights. */
    wave?: number;
    /** Up to four resting objects (x, z, radius x, radius z) that shade the surface beneath them. */
    contact?: Array<[number, number, number, number]>;
    /** Optical depth of tissue the light crosses: thin sheets glow gold, thick or stacked layers deep rose and red. */
    depth?: number;
    /** Extra optical depth on the vessels, which read as darker rose lines against the light. */
    veinDepth?: number;
    /** Extra outside light where the surface rises above the floor (the floor curling into the walls). */
    outsideRise?: number;
    /** Back light gathering where a thin sheet turns edge-on to the eye: the glowing rims of back-lit petals. */
    edgeGlow?: number;
  }
  function tissue(o: TissueOptions) {
    const material = new THREE.MeshPhysicalMaterial({
      color: o.color, roughness: o.roughness, metalness: 0, clearcoat: o.satin ?? 0,
      sheen: o.sheen ?? .4, sheenColor: new THREE.Color('#ffd8c8'), sheenRoughness: o.sheenRoughness ?? .75, specularIntensity: o.specular ?? .5,
      clearcoatRoughness: .3, envMapIntensity: o.env ?? 1.4,
      side: THREE.DoubleSide,
    });
    const v = o.vessels;
    const [sharp, soft] = v.channel === 'tree' ? ['r', 'g'] : ['b', 'a'];
    applyTranslucency(material, {
      key: `warm-tissue-${o.key}`, color: new THREE.Color(1.0, .76, .5), forward: 1.3, diffuse: 1.0, distortion: .22, power: 3,
      wrap: .6, wrapTint: new THREE.Color(.9, .22, .2),
      uniforms: { ...life, uTissueNoise: { value: noise }, uVessels: { value: vessels }, uCorePos: { value: core }, uContact: { value: Array.from({ length: 4 }, (_, i) => new THREE.Vector4(...(o.contact?.[i] ?? [0, 1e3, 1, 1]))) } },
      declarations: 'precision highp sampler3D; uniform sampler3D uTissueNoise; uniform sampler2D uVessels; uniform vec3 uCorePos; uniform float uLifeTime; uniform float uBreath; uniform vec3 uTouchPos; uniform float uTouchAge; uniform vec4 uContact[4]; varying float vTissueThin; varying vec2 vTissueUv;'
        // The travelling wave that deforms the folds (vertex) and tilts their shading normal (fragment) alike.
        + `float tissueWave(vec3 p, float rim) { return ${f(o.wave ?? 0)} * (.35 + .65 * rim) * (sin(dot(p, vec3(.8, .55, .35)) * 1.7 - uLifeTime * .55) * .7 + sin(dot(p, vec3(-.4, .9, .2)) * 2.9 + uLifeTime * .37) * .3); }`,
      thickness: `
vec3 tp = vTranslucentWorld * ${f(o.scale ?? 1)};
vec4 tn = texture(uTissueNoise, tp * .085);
// Subtle mottling: broad and a little finer, never a pattern.
float tMottle = (tn.r - .5) * 1.0 + (tn.g - .5) * .5 + (texture(uTissueNoise, tp * .31 + .17).b - .5) * .35;
float tThinNow = clamp(vTissueThin, 0.0, 1.0);
vec4 tAtlas = texture(uVessels, vTissueUv * vec2(${f(v.scale[0])}, ${f(v.scale[1])}));
// Through thick tissue only a vessel's blurred shadow shows; through a thin sheet, its sharper line.
float tVein = mix(tAtlas.${soft} * .42, max(tAtlas.${sharp} * .85, tAtlas.${soft} * .45), tThinNow * tThinNow) * ${f(v.strength)};
${v.sparse ? `tVein *= smoothstep(${f(v.sparse - .12)}, ${f(v.sparse + .12)}, texture(uTissueNoise, tp * .028 + .61).a);` : ''}
diffuseColor.rgb *= .92 + .16 * tMottle;
diffuseColor.rgb = mix(diffuseColor.rgb, ${glsl(o.vein)}, tVein * .05);
// Resting cushions shade the tissue beneath and around them.
float tContact = 1.0;
for (int i = 0; i < 4; i++) {
  vec2 cd = (tp.xz / ${f(o.scale ?? 1)} - uContact[i].xy) / uContact[i].zw;
  tContact *= 1.0 - .72 * exp(-max(dot(cd, cd) - .55, 0.0) * 2.2);
}
diffuseColor.rgb *= tContact;
translucentThin = ${f(o.thin)} * vTissueThin * (1.0 - .3 * tVein) * (.92 + .16 * tMottle) * tContact;
// Beer-Lambert through the tissue: red survives longest, so stacked or thick layers deepen to rose
// and crimson while thin margins pass warm gold; vessels darken the light that crosses them.
float tDepth = ${f(o.depth ?? 1)} * (1.9 - vTissueThin * 1.55) * (1.0 - .28 * tMottle) + tVein * ${f(o.veinDepth ?? 1)};
vec3 tThrough = exp(-vec3(.42, 1.3, 2.4) * max(tDepth, 0.0));
`,
    });
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 lift;\nattribute float thin;\nvarying float vTissueThin;\nvarying vec2 vTissueUv;\nuniform float uLifeTime; uniform float uBreath; uniform vec3 uTouchPos; uniform float uTouchAge;')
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
  vTissueUv = uv;
}`).replace('void main() {', `float tissueWave(vec3 p, float rim) { return ${f(o.wave ?? 0)} * (.35 + .65 * rim) * (sin(dot(p, vec3(.8, .55, .35)) * 1.7 - uLifeTime * .55) * .7 + sin(dot(p, vec3(-.4, .9, .2)) * 2.9 + uLifeTime * .37) * .3); }\nvoid main() {`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor * (.94 + .1 * tMottle), .2, 1.0);
// Transmitted light takes the colour of the tissue it crossed (see tDepth).
translucentTransmit = tThrough * clamp(translucentThin, 0.0, 1.0) * mix(diffuseColor.rgb, vec3(1.0), .45);
`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal = bwSurfaceBump(-vViewPosition, normal, tVein * .0005 + tMottle * .0035, ${f(o.bump ?? .5)});
${o.wave ? `normal = bwSurfaceBump(-vViewPosition, normal, tissueWave(vTranslucentWorld, vTissueUv.y), 1.0);` : ''}
`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  // Honey light filtering in from beyond the cocoon: brighter overhead and toward the core,
  // in soft patches where the membrane thins.
  vec3 wp = vTranslucentWorld;
  float field = (.5 + .5 * smoothstep(-.2, 4.2, wp.y)) * (.6 + .6 * smoothstep(1.0, 10.0, -wp.z));
  float drift = texture(uTissueNoise, wp * .05 + vec3(uLifeTime * .006, .3, uLifeTime * .004)).r * .65
    + texture(uTissueNoise, wp * .11 + vec3(-uLifeTime * .004, uLifeTime * .005, .37)).g * .35;
  field *= .42 + .95 * smoothstep(.32, .68, drift);
  float outside = ${f(o.outside ?? 0)} + ${f(o.outsideRise ?? 0)} * smoothstep(.05, .75, wp.y);
  totalEmissiveRadiance += vec3(1.6, 1.15, .8) * outside * field * translucentTransmit * (.82 + .25 * uBreath);
  ${o.edgeGlow ? `{
    // Where the sheet turns edge-on, the eye looks along it toward the light behind: a back-lit
    // rim glow that outlines each lobe against the one beyond it.
    float edgeOn = 1.0 - abs(dot(normal, normalize(vViewPosition)));
    totalEmissiveRadiance += vec3(1.5, .95, .5) * ${f(o.edgeGlow)} * edgeOn * edgeOn * edgeOn * field * translucentTransmit * (.85 + .2 * uBreath);
  }` : ''}
  // The core's light passing through the membranes closest to it: the glow of a sun in a bud.
  vec3 toCore = uCorePos - wp;
  totalEmissiveRadiance += vec3(2.4, 1.25, .5) * ${f(o.coreGlow ?? .25)} * translucentTransmit * (.82 + .3 * uBreath) / (dot(toCore, toCore) * .9 + .35);
  if (uTouchAge >= 0.0 && uTouchAge < 14.0) {
    float d = distance(vTranslucentWorld, uTouchPos);
    float r = uTouchAge * .5;
    float ring = exp(-pow((d - r) / (.2 + uTouchAge * .04), 2.0)) * exp(-uTouchAge * .26) * smoothstep(0.0, .5, uTouchAge);
    float bloom = exp(-d * d / (.12 + uTouchAge * .2)) * exp(-uTouchAge * .42) * smoothstep(0.0, .35, uTouchAge);
    totalEmissiveRadiance += vec3(1.0, .56, .3) * (ring * 1.3 + bloom * .6) * (.7 + .5 * translucentThin);
  }
}
`);
    };
    const base = material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey = () => `${base()}|warm-tissue-life-v6|${o.key}`;
    return material;
  }

  // Walls and floor are thick and stacked: maroon and crimson in shade, rose where lit, gold only where thin.
  const wallTissue = tissue({ key: 'wall', color: '#8e3c42', vein: '#5a1420', thin: .5, roughness: .62, specular: .4, satin: .25, sheen: .25, bump: .3, outside: 1.1, coreGlow: 3, lift: .018, wave: .012, scale: .9, depth: 1.85, veinDepth: 1.1,
    vessels: { channel: 'net', scale: [9, 6], strength: .6, sparse: .58 } });
  // The floor is padded and soft, never polished: low specular, a dim reflection and a broad velvet sheen.
  const floorTissue = tissue({ key: 'floor', color: '#a24e4e', vein: '#5a1622', thin: .45, roughness: .88, specular: .12, satin: 0, sheen: .5, sheenRoughness: .62, env: .4, bump: .3, outside: 1.0, outsideRise: .6, coreGlow: 3.0, lift: .008, scale: 1.2, depth: 1.7, veinDepth: 1.0,
    contact: [[-1.45, 1.35, 1.05, .78], [1.5, 1.05, 1.0, .72], [.05, 2.55, 1.75, .45], [-1.7, .55, .55, .45]],
    vessels: { channel: 'net', scale: [3.2, 5.5], strength: .7, sparse: .55 } });
  // Iris folds: overlapping lobes of tissue, thick at the root, thin and translucent toward a rolled lip.
  const veilHoney = tissue({ key: 'veil-honey', color: '#98444c', vein: '#5a1424', thin: 1, roughness: .32, specular: .72, satin: .65, sheen: .35, bump: .5, outside: 2.6, edgeGlow: 1.6, coreGlow: 1.3, lift: .025, wave: .035, depth: 1.2, veinDepth: 1.3,
    vessels: { channel: 'tree', scale: [1, 1], strength: .85 } });
  const veilRose = tissue({ key: 'veil-rose', color: '#8c3c46', vein: '#521220', thin: .95, roughness: .34, specular: .72, satin: .65, sheen: .35, bump: .5, outside: 2.5, edgeGlow: 1.6, coreGlow: 1.3, lift: .025, wave: .035, depth: 1.35, veinDepth: 1.4,
    vessels: { channel: 'tree', scale: [1, 1], strength: .85 } });
  const budPetal = tissue({ key: 'bud', color: '#c46a58', vein: '#7a2430', thin: .8, roughness: .5, specular: .3, satin: .2, sheen: .35, bump: .3, outside: .12, coreGlow: .16, lift: .012, wave: .008, depth: 1.0, veinDepth: 1.2,
    vessels: { channel: 'tree', scale: [1, 1], strength: .4 } });
  // The innermost petals wrap the seed closely and are lit through from within by it.
  const budInner = tissue({ key: 'bud-inner', color: '#cc6a4c', vein: '#8a2a2a', thin: 1, roughness: .45, specular: .3, satin: .2, sheen: .35, bump: .25, outside: 0, coreGlow: .7, lift: .006, depth: .85, veinDepth: 1.0,
    vessels: { channel: 'tree', scale: [1, 1], strength: .3 } });
  // Plump velvet pillows to rest on: deep rose pile with a soft sheen at their rims.
  const pillowVelvet = applyFabricSurface(new THREE.MeshPhysicalMaterial({
    color: '#a8424a', roughness: .7, sheen: 1, sheenColor: new THREE.Color('#ffbca8'), sheenRoughness: .32, envMapIntensity: 1,
  }), { key: 'warm-pillow', weave: 'velvet', threads: [60, 60], heather: .45, fuzz: .5, depth: .0004 });
  const pillowVelvetLight = applyFabricSurface(new THREE.MeshPhysicalMaterial({
    color: '#c06656', roughness: .68, sheen: 1, sheenColor: new THREE.Color('#ffccb4'), sheenRoughness: .3, envMapIntensity: 1,
  }), { key: 'warm-pillow-light', weave: 'velvet', threads: [60, 60], heather: .5, fuzz: .5, depth: .0004 });

  const habitat = new THREE.Group(); scene.add(habitat);
  const targets: THREE.Object3D[] = [];
  function add(geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], touch = true) {
    const mesh = new THREE.Mesh(geometry, material);
    habitat.add(mesh); if (touch) targets.push(mesh); return mesh;
  }

  // The cocoon: one continuous lofted wall with soft noise folds, narrowing to a throat
  // before the core's alcove and closing behind it. More rings near the viewer.
  const centreY = 1.35;
  const profile = (z: number) => {
    let p = THREE.MathUtils.lerp(1, .58, smooth(-z, 3.2, 9.4));
    p = THREE.MathUtils.lerp(p, .8, smooth(-z, 10.2, 12.4));
    return p * Math.sqrt(THREE.MathUtils.clamp((z + 16.6) / 3.6, 0, 1));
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
    // Below the sides the wall sinks well under the padded floor, so the two never cross in terraces.
    const sink = .8 * smooth(-s, .25, .85);
    return point(cx + c * 4.35 * prof * r, cy + s * ry * prof * r - sink, z + fbm3(c * 2, s * 2, z * .4, 2) * .3 * floorCalm);
  };
  add(surface(180, 150, (u, v) => wallAt(-Math.PI / 2 + u * TAU, 6.4 - 23.2 * Math.pow(v, 1.18))), wallTissue);

  // A broad floor of padded membrane: rounded cushions creased softly where they meet, in gentle
  // swells, curving up into the walls. The cushions are thinner on top (they glow a little where
  // the light comes through) and thick in the creases.
  const hash2 = (x: number, z: number) => { const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return h - Math.floor(h); };
  /** 1 inside a cushion, 0 along the soft crease where two cushions meet. */
  const cushion = (x: number, z: number) => {
    // Warped, so the cushions never line up in rows.
    x += fbm3(x * .35, z * .35, 6.1, 2) * .55; z += fbm3(x * .35 + 3, z * .35, 2.7, 2) * .7;
    const cw = 1.05, cd = 1.3;
    const gx = Math.floor(x / cw), gz = Math.floor(z / cd);
    let f1 = 9, f2 = 9;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const ix = gx + dx, iz = gz + dz;
      const px = (ix + .15 + .7 * hash2(ix, iz)) * cw, pz = (iz + .15 + .7 * hash2(iz + 31.7, ix - 7.3)) * cd;
      const d = Math.hypot(x - px, (z - pz) * .85);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    const c = smooth(f2 - f1, 0, .7);
    return (1 - (1 - c) * (1 - c)) * (.7 + .3 * noise3(x * .6, z * .6, 4.4));
  };
  const floorHeight = (x: number, z: number) => -.16 + .05 * Math.sin(z * .53 + x * .39) + .04 * Math.cos(x * 1.1)
    + fbm3(x * .5, z * .5, 3.3, 3) * .1 + Math.pow(Math.abs(x) / 4.4, 3) * .9 + smooth(-z, 4, 10) * .55 + .06 * cushion(x, z) * (1 - .6 * smooth(-z, 1, 8));
  const floorX = (u: number) => (u - .5) * 9.6, floorZ = (v: number) => 6.4 - 18.9 * Math.pow(v, 1.12);
  add(surface(170, 190, (u, v) => point(floorX(u), floorHeight(floorX(u), floorZ(v)), floorZ(v)), (u, v) => .45 + .55 * cushion(floorX(u), floorZ(v))), floorTissue);

  const wallBase = (theta: number, z: number) => {
    const s = Math.sin(theta), c = Math.cos(theta);
    const prof = profile(z);
    const ry = THREE.MathUtils.lerp(1.75, 3.25, smooth(s, -.4, .4));
    const cx = .22 * Math.sin(z * .21), cy = centreY + .18 * Math.sin(z * .17 + 1) + (1 - prof) * .35;
    return { centre: new THREE.Vector2(cx, cy), offset: new THREE.Vector2(c * 4.35 * prof, s * ry * prof) };
  };
  // Iris folds: bands of tissue arching over the tunnel from the wall to a soft, ruffled rim,
  // each funnelled toward the heart and gathered in broad pleats. Seen through one another they
  // are the layers the light crosses; the haze shows the cones of light their openings let through.
  const ringSpecs = [
    { z: 1.5, inner: .52, lobes: 5, seed: 3 },
    { z: -1.3, inner: .5, lobes: 6, seed: 7 },
    { z: -4.1, inner: .52, lobes: 5, seed: 11 },
    { z: -6.8, inner: .5, lobes: 7, seed: 17 },
    { z: -9.1, inner: .42, lobes: 6, seed: 23 },
  ];
  const rimOf = (spec: typeof ringSpecs[number], theta: number) => spec.inner + .06 * Math.sin(theta * spec.lobes + spec.seed) + .03 * Math.sin(theta * (spec.lobes * 2 + 1) + spec.seed * 1.7)
    + .06 * fbm3(theta * 2.2 + spec.seed, spec.seed * .7, .5, 3);
  const archStart = -.38, archEnd = Math.PI + .38;
  // Lobes are merged per material: two draws for all the folds.
  const lobeParts = new Map<THREE.Material, THREE.BufferGeometry[]>([[veilHoney, []], [veilRose, []]]);
  ringSpecs.forEach((spec, index) => {
    const random = seeded(3300 + spec.seed * 13);
    // Each fold is a ring of overlapping lobes, alternately in front and behind, so their rims
    // overlap like gathered tissue. Every lobe has its own shape: fullest off-centre, a notch or
    // two cut into its margin, a ruffled edge that rolls back, away from the viewer, into a
    // thickened, rounded lip (a doubled layer that reads deeper rose against the light).
    const lobes = 9;
    const span = (archEnd - archStart) / lobes * 1.6;
    for (let j = 0; j < lobes; j++) {
      const centre = archStart + (archEnd - archStart) * (j + .5) / lobes + (random() - .5) * .1;
      const behind = j % 2 ? .15 + random() * .07 : random() * .05;
      const pleats = 2 + Math.floor(random() * 2), phase = random() * TAU, wrinkle = random() * 40;
      const reach = .85 + random() * .3;
      const peak = .32 + random() * .36;
      const frills = 4 + Math.floor(random() * 5), frillPhase = random() * TAU, frillAmp = .02 + random() * .025;
      const notches = Array.from({ length: 1 + Math.floor(random() * 2.2) }, () => [.15 + random() * .7, .018 + random() * .02, .012 + random() * .018] as const);
      const roll = .6 + random() * .5, bead = .004 + random() * .004, beadSeed = random() * 20;
      const offset = random();
      const material = (index + j) % 2 ? veilRose : veilHoney;
      lobeParts.get(material)!.push(membrane(46, 28, (u, v) => {
        const theta = centre + (u - .5) * span * (1 - .18 * v * v);
        const ends = smooth(theta, archStart - .05, archStart + .5) * (1 - smooth(theta, archEnd - .5, archEnd + .05));
        // A rounded lobe, fullest off-centre: its rim reaches furthest in there and recedes at the sides.
        const warped = u < peak ? .5 * u / peak : .5 + .5 * (u - peak) / (1 - peak);
        const across = Math.sin(Math.PI * warped);
        let notch = 0;
        for (const [at, width, depth] of notches) notch += depth * Math.exp(-(((u - at) / width) ** 2));
        const rim = THREE.MathUtils.lerp(1, rimOf(spec, theta) + (1 - across) * .18 + (1 - reach) * .2, ends);
        // The margin rolls back, away from the viewer, into a lip; notches cut back into it.
        const margin = smooth(v, .72, 1);
        const lip = smooth(v, .9, 1) ** 2 * roll;
        const frac = THREE.MathUtils.lerp(1.3, rim, Math.pow(v, .85)) + (.022 * lip + notch * across * margin) * ends;
        const funnel = .55 * Math.pow(v, 1.2) * ends;
        const { centre: c, offset: o } = wallBase(theta, spec.z - funnel - behind);
        // Gathers in the sheet; a ruffled margin; the sides cup forward over the lobe behind.
        const gather = Math.sin(u * Math.PI * pleats + phase + v * 1.2) * .07 * Math.pow(v, .8);
        const wrinkles = fbm3(u * 3 + spec.seed + j, v * 3, 2.2, 3) * .045 * v;
        // Fine gathers running from root to rim, like silk drawn together: they catch the light in narrow creases.
        const pleats2 = fbm3(u * 15 + spec.seed * 2 + j, v * 2.2, 7.7, 2) * .014 * Math.sqrt(v);
        const frill = Math.sin(u * Math.PI * frills + frillPhase + noise3(u * 4 + wrinkle, v, 1.3) * 1.4) * frillAmp * smooth(v, .5, 1) * Math.sqrt(across);
        const cup = (1 - across) * .14 * Math.pow(v, 1.3);
        const z = spec.z - funnel - behind + (gather + wrinkles + pleats2 + cup + frill - .05 * lip) * ends;
        return point(c.x + o.x * frac, c.y + o.y * frac, z);
      },
      // Thick at the root, a thin translucent sheet, then a thickened rolled lip at the margin.
      (u, v) => .004 + .05 * Math.pow(1 - v, 2) * Math.sin(Math.PI * u) + bead * smooth(v, .9, 1) * (.65 + .35 * noise3(u * 9 + beadSeed, 1.7, 0)),
      (u, v) => (.22 + .78 * Math.pow(v, 1.8)) * (1 - .32 * smooth(v, .93, 1)),
      // Each lobe reads its own window of the vessel trees: trunks at the root, twigs toward the rim.
      (u, v) => [offset + u * .34, v]));
    }
  });
  for (const [material, parts] of lobeParts) {
    const merged = mergeGeometries(parts, false)!;
    parts.forEach((g) => g.dispose());
    add(merged, material);
  }
  // Warm daylight beyond the cocoon: broad sources well outside the wall, so their light
  // reaches the folds softly through wall and fold alike, never as a hot spot.
  const outsideLights = ([[Math.PI - .7, -2.6, 1.9], [.62, -4.2, 1.8], [Math.PI / 2 + .1, -7.5, 1.7]] as const).map(([theta, z, out]) => {
    const { centre, offset } = wallBase(theta, z);
    return point(centre.x + offset.x * out, centre.y + offset.y * out, z);
  });

  // The bud around the heart: three whorls of smooth, spoon-shaped petals, each cupped across
  // and rolling back a little at its tip. The outer whorl opens wide, the middle one half-open,
  // and the inner one wraps closely around the glowing seed and is lit through from within.
  // Its axis tips up and a little aside, so the seated viewer sees into a rounded bloom.
  const budAxis = new THREE.Quaternion().setFromEuler(new THREE.Euler(-.42, .22, 0));
  const budLocal = new THREE.Vector3();
  const whorls = [
    { count: 7, base: .3, reach: .8, open: 1.25, len: 2.05, width: .6, cup: .07, start: -.8, phase: .2, material: budPetal, seed: 4400 },
    { count: 5, base: .24, reach: .5, open: 1.15, len: 1.5, width: .72, cup: .06, start: -.72, phase: .2 + Math.PI / 7, material: budPetal, seed: 4500 },
    { count: 4, base: .25, reach: .36, open: 1.0, len: 1.1, width: .9, cup: .05, start: -.64, phase: .95, material: budInner, seed: 4600 },
  ];
  whorls.forEach((whorl) => {
    for (let k = 0; k < whorl.count; k++) {
      const random = seeded(whorl.seed + k * 17);
      const phi = whorl.phase + k / whorl.count * TAU + (random() - .5) * .2;
      const reach = whorl.reach * (.9 + random() * .2), len = whorl.len * (.92 + random() * .14);
      const offset = random();
      // One smooth sheet per petal (double-sided): two faces a few millimetres apart fought in the
      // depth buffer at this distance and striped the petals as if crumpled.
      add(surface(30, 40, (u, v) => {
        // A spoon: a narrow claw, a broad rounded blade and a soft tip that rolls back a little.
        const width = whorl.width * Math.pow(Math.sin(Math.PI * (.07 + .8 * v)), .55);
        const a = phi + (u - .5) * 2 * width;
        const across = (u - .5) * 2;
        const tip = smooth(v, .76, 1);
        const r = whorl.base + reach * Math.pow(v, whorl.open) + whorl.cup * (1 - across * across) * Math.sin(Math.PI * Math.min(v * 1.1, 1)) + .05 * tip * tip;
        budLocal.set(Math.cos(a) * r, Math.sin(a) * r * 1.05, whorl.start + len * v - .06 * tip * tip).applyQuaternion(budAxis);
        return budLocal.clone().add(core);
      }, (u, v) => .55 + .45 * v, (u, v) => [offset + u * .3, v]), whorl.material);
    }
  });

  // The nest: plump velvet pillows resting on the floor, dented where one would lie.
  const pillow = (cx: number, cz: number, sx: number, sy: number, sz: number, yaw: number, seed: number, dent: [number, number]) => {
    const geometry = new THREE.SphereGeometry(1, 72, 44);
    const position = geometry.getAttribute('position');
    const q = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      q.fromBufferAttribute(position, i);
      // A rounded box of filling: square-ish in plan, softly domed, thinning toward its sewn edge.
      const px = Math.sign(q.x) * Math.pow(Math.abs(q.x), .42), pz = Math.sign(q.z) * Math.pow(Math.abs(q.z), .42);
      const edge = Math.max(Math.abs(px), Math.abs(pz));
      let py = Math.sign(q.y) * Math.pow(Math.abs(q.y), .75) * (1 - .62 * Math.pow(edge, 3.2));
      // It rests: the underside flattens on the floor, the top sinks where a head would lie.
      if (py < 0) py *= .4;
      else {
        py -= .32 * Math.exp(-((px - dent[0]) ** 2 + (pz - dent[1]) ** 2) / .22) * py;
        py += fbm3(px * 2.5 + seed, pz * 2.5, seed, 3) * .07 * py + Math.sin(px * 9 + seed) * Math.sin(pz * 7) * .015 * edge;
      }
      position.setXYZ(i, px * sx, py * sy, pz * sz);
    }
    geometry.rotateY(yaw);
    geometry.translate(cx, floorHeight(cx, cz) + sy * .4 - .03, cz);
    geometry.computeVertexNormals();
    return geometry;
  };
  add(pillow(-1.45, 1.35, 1.0, .36, .72, -.38, 3, [.15, -.1]), pillowVelvet);
  add(pillow(1.5, 1.05, .95, .34, .66, .42, 7, [-.1, .05]), pillowVelvetLight);
  add(pillow(-1.7, .55, .5, .22, .4, .25, 11, [0, 0]), pillowVelvetLight);
  // A long bolster at the viewer's knees, along the front edge of the nest.
  add(pillow(.05, 2.55, 1.7, .3, .42, .04, 13, [.3, 0]), pillowVelvet);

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
      const lobe = .08 * Math.cos(5 * angle + 2.6 * z + .4) * (1 - z * z);
      const tip = 1 - .08 * z * z;
      const scale = 1 + lobe + noise3(x * 1.7, y * 1.7, z * 1.7) * .025;
      position.setXYZ(i, x * scale * .47, y * scale * .47, z * scale * tip * .5);
    }
    seedGeometry.computeVertexNormals();
  }
  const coreMesh = new THREE.Mesh(seedGeometry, new THREE.ShaderMaterial({
    uniforms: seedUniforms,
    vertexShader: /* glsl */ `
varying vec3 vNormalV; varying vec3 vViewV; varying vec3 vLocal;
void main() {
  vLocal = position;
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
  float lobe = pow(.5 + .5 * cos(5.0 * atan(vLocal.y, vLocal.x) + 5.2 * vLocal.z + .4), .7);
  // Light moving slowly inside, seen through the skin.
  float inner = dot(texture(uNoise, vLocal * 1.3 + vec3(0.0, uLifeTime * .012, uLifeTime * .007)), vec4(.5, .3, .2, 0.0));
  float through = pow(facing, 1.3);
  vec3 limb = vec3(.7, .07, .03), body = vec3(2.3, .48, .1), heart = vec3(3.5, 1.15, .2);
  vec3 c = mix(limb, body, smoothstep(.0, .55, through));
  c = mix(c, heart, smoothstep(.4, 1.0, through) * (.5 + .5 * lobe) * (.7 + .6 * inner));
  c *= mix(.66, 1.0, lobe);
  c *= .84 + .26 * uPulse;
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }));
  coreMesh.position.copy(core);
  coreMesh.quaternion.copy(budAxis);
  scene.add(coreMesh);

  // One strong, motivated key (the core); fake bounce from the lit petals and walls; a dim ambient.
  const coreLight = new THREE.PointLight('#ffb98a', 18, 0, 2); coreLight.position.copy(core).add(point(0, .5, 3.4)); scene.add(coreLight);
  const foldLights = outsideLights.map((position, i) => {
    const light = new THREE.PointLight(['#ffc490', '#ffb884', '#ffc08c'][i], [9, 8, 10][i], 0, 2);
    light.position.copy(position); scene.add(light); return light;
  });
  // A softer source behind the bud warms the alcove and shines through the bud's petals.
  const alcoveLight = new THREE.PointLight('#ffb884', 6, 0, 2); alcoveLight.position.copy(core).add(point(0, .15, -1.7)); scene.add(alcoveLight);
  // Warm light from the heart grazing the nest, so the pillows' pile and rims catch it.
  const nearBounce = new THREE.PointLight('#ffa888', 4.5, 0, 2); nearBounce.position.set(.1, 2.1, 2.0); scene.add(nearBounce);
  // Shade is maroon and deep crimson, never grey.
  scene.add(new THREE.HemisphereLight('#ffc4ac', '#2a060c', .1));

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
      { count: 380, min: point(-3.4, -.1, -12), max: point(3.4, 4.2, 3.6), size: [.012, .03], speed: [-.035, .03], sway: .35, softness: .5, opacity: .8, brightness: 1.6, focus: 1.6 },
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
    if (aspect < .85) { camera.fov = 60; camera.position.set(.1, 1.2, 4.6); camera.lookAt(-.08, 1.6, -5.2); }
    else { camera.fov = aspect > 1.9 ? 46 : 50; camera.position.set(.1, 1.24, 4.55); camera.lookAt(-.12, 1.62, -4.9); }
    camera.updateProjectionMatrix();
  }
  resize(1);
  return {
    scene, camera, resize,
    post: {
      // Screen-space AO separates the folds where they overlap, where they meet the floor and
      // under the pillows; the folds face the viewer, so it has no grazing-angle stripes.
      exposure: .96, bloomStrength: .14, bloomThreshold: 0, aoStrength: 1.0, aoRadius: .45,
      saturation: 1.04, contrast: 1.12, shadowTint: [1.08, .78, .86], highlightTint: [1.04, .98, .88], vignette: .5, grain: .02,
    },
    prepare(renderer) {
      // A warm radiance probe: the chamber's glow for wet reflections, never a flat fill.
      const probe = new THREE.Scene();
      const dome = new THREE.Mesh(new THREE.SphereGeometry(20, 48, 24), new THREE.ShaderMaterial({
        side: THREE.BackSide, uniforms: { uCore: { value: core.clone().sub(point(0, 1.2, 4.5)).normalize() } },
        vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `uniform vec3 uCore; varying vec3 vDir;
void main(){
  vec3 d = normalize(vDir);
  vec3 c = mix(vec3(.09, .05, .035), vec3(.3, .2, .12), smoothstep(-.6, .5, d.y));
  float toward = max(dot(d, uCore), 0.0);
  c += vec3(2.4, 1.7, .95) * pow(toward, 24.0) + vec3(.35, .24, .12) * pow(toward, 4.0);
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
        noise, core: core.clone(), coreColor: new THREE.Color(1.0, .45, .2).multiplyScalar(2.1), coreGlow: .016,
        ambient: new THREE.Color(.05, .018, .016), density: .045, floorDensity: .6, gain: 1, maxDistance: 24,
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
      life.uLifeTime.value = elapsed;
      life.uBreath.value = breath;
      life.uTouchAge.value = touchAt < 0 ? -1 : elapsed - touchAt;
      coreLight.intensity = 18 * (.86 + .22 * breath);
      alcoveLight.intensity = 6 * (.86 + .22 * breath);
      // The fold lights drift on their own slow phases, never in step with the core.
      foldLights[0].intensity = 9 * (.85 + .18 * warmBreath(elapsed * .83 + 2.1));
      foldLights[1].intensity = 8 * (.85 + .18 * warmBreath(elapsed * .71 + 4.4));
      foldLights[2].intensity = 10 * (.85 + .18 * warmBreath(elapsed * .77 + 3.3));
      // The heart swells with the breath and carries a faint, slow heartbeat.
      const beat = heartBeat(elapsed);
      seedUniforms.uPulse.value = .72 * breath + .28 * beat;
      coreMesh.scale.setScalar(1 + .03 * (breath - .5) + .008 * beat);
      motes.update(elapsed);
      if (haze) {
        haze.uniforms.uBreath.value = breath;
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
