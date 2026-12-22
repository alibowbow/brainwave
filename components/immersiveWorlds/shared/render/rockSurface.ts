import * as THREE from 'three';
import { GLSL_SURFACE_BUMP } from './interiorSurface';
import { materialNoise } from './materialNoise';

/*
 * Procedural rock surface for MeshStandardMaterial. Everything is evaluated in
 * world space, so large meshes never show UV seams or stretching:
 *  - albedo: broad mineral blotches, sediment strata, downward mineral stains,
 *    darkened crevices and a wet/algae band at the waterline,
 *  - roughness: dry stone versus wet film, with drip streaks that catch light,
 *  - normal: a world-space height field (pits, grain, cracks) differentiated
 *    once per pixel quad and applied as a surface-gradient bump.
 */

export interface RockSurfaceOptions {
  /** World-space feature scale; 1 suits metre-sized rock faces. */
  scale?: number;
  /** Strength of the bump (0..~2). */
  bump?: number;
  /** Colour multiplied into stained streaks (iron, manganese). */
  stain?: THREE.ColorRepresentation;
  stainAmount?: number;
  /** Crevice darkening (0..1). */
  cavity?: number;
  /** Sediment layering amplitude (0..1). */
  strata?: number;
  dryRoughness?: number;
  wetRoughness?: number;
  /** Baseline wetness everywhere (0..1). */
  wetness?: number;
  /** Fraction of the surface covered by wet drip streaks (0..1). */
  drips?: number;
  /** Water surface height; stone below and just above it is wet and tinted. */
  waterY?: number;
  wetBand?: number;
  algae?: THREE.ColorRepresentation;
  algaeAmount?: number;
  /** Moss on upward-facing stone, e.g. where daylight reaches (0..1). */
  moss?: { color: THREE.ColorRepresentation; amount: number };
  /** Light reflected off sunlit water, dancing on nearby stone. */
  caustics?: { centre: THREE.Vector3; radius: number; color: THREE.Color; time: { value: number } };
  /** Pale quartz veins (default 1). */
  veins?: number;
  /** Relief sampled per pixel instead of per 2x2 quad: smoother up close, more texture fetches. */
  crisp?: boolean;
  /** Darkens small hollows so a face lit head-on keeps its grain (0..1). */
  pitted?: number;
  /** Share of the sparse dark fractures (default 1): hair-thin ones break into dots on small stones. */
  cracks?: number;
  /** Faces that run back from the plane `z` are only seen foreshortened: their grain is drawn out by `depth` (below 1) to match. */
  receding?: { z: number; depth: number };
  /** Feature scale along z relative to the other axes (default 1): below 1 for faces only ever seen foreshortened. */
  depth?: number;
  /** Round pits, pale flecks and patches of tone on a slab seen at a low angle: drawn out along z so they read as round (0..1). */
  chips?: number;
  /** How far the pits are drawn out along z (default 0.3, for a slab; 1 leaves them round). */
  chipDepth?: number;
  /** Broad planes struck off with a chisel, meeting in creases; their arrises worn pale, a rare hair crack (0..~1.5). */
  hewn?: number;
  /** How strongly the fine grit stands in relief beside the broad form (default 1). */
  grain?: number;
  /** Share of the hair cracks that `hewn` brings (0..1). */
  seams?: number;
  /** Unique key: each distinct option set compiles to its own program. */
  key: string;
}

const vec3 = (c: THREE.ColorRepresentation) => {
  const color = new THREE.Color(c);
  return `vec3(${color.r.toFixed(4)}, ${color.g.toFixed(4)}, ${color.b.toFixed(4)})`;
};
const f = (n: number) => n.toFixed(5);

export function createRockMaterial(color: THREE.ColorRepresentation, options: RockSurfaceOptions, params: THREE.MeshStandardMaterialParameters = {}) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: options.dryRoughness ?? 0.86, metalness: 0, ...params });
  applyRockSurface(material, options);
  return material;
}

export function applyRockSurface(material: THREE.MeshStandardMaterial, options: RockSurfaceOptions) {
  const o = {
    scale: 1, bump: 1, stain: '#8a5a32', stainAmount: 0.35, cavity: 0.55, strata: 0.35,
    dryRoughness: 0.86, wetRoughness: 0.22, wetness: 0, drips: 0.25, waterY: -1e3, wetBand: 0.6,
    algae: '#3d4a2c', algaeAmount: 0.25, ...options,
  };
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    const caustics = options.caustics;
    if (caustics) {
      shader.uniforms.uRockTime = caustics.time;
      shader.uniforms.uCausticCentre = { value: caustics.centre };
      shader.uniforms.uCausticColor = { value: caustics.color };
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRockWorld;\nvarying vec3 vRockNormal;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvRockWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvRockNormal = normalize(mat3(modelMatrix) * objectNormal);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vRockWorld;
varying vec3 vRockNormal;
${GLSL_SURFACE_BUMP}
${materialNoise(renderer, material, shader)}
${options.caustics ? 'uniform float uRockTime; uniform vec3 uCausticCentre; uniform vec3 uCausticColor;' : ''}
float rockCrackAt(vec3 p) {
  // Sparse fractures: a low-frequency mask keeps them from tiling into a net.
  return pow(1.0 - abs(bwNoise(p * 1.15 + 3.1)), 22.0) * smoothstep(0.05, 0.45, bwNoise(p * 0.31 + 8.3))${options.cracks === undefined ? '' : ` * ${f(options.cracks)}`};
}
${options.hewn ? `// Three slow fields of bent waves; the lowest one is the surface, so shallow scoops meet in
// ridges as they do on split stone. (A noise texture magnified this far would show its grid.)
vec3 rockWaves(vec3 q) {
  return sin(vec3(dot(q, vec3(1.9, 1.1, 0.7)), dot(q, vec3(-1.3, 1.6, 1.2)), dot(q, vec3(0.5, -1.9, 1.4))) + vec3(1.3, 4.1, 2.2)
    + 1.2 * sin(vec3(dot(q, vec3(-0.8, 1.7, 0.9)), dot(q, vec3(1.5, 0.6, -0.7)), dot(q, vec3(1.1, 1.3, 0.8))) + vec3(0.4, 2.7, 5.2)));
}
// The lowest of three, with a worn ridge in place of a crease.
float rockSoft(vec3 w, float k) { return -log(exp(-k * w.x) + exp(-k * w.y) + exp(-k * w.z)) / k; }
float rockHewn(vec3 p) {
  vec3 wide = rockWaves(p * vec3(1.9, 2.3, 1.9)), close = rockWaves(p.zxy * vec3(4.3, 4.7, 5.3) + 7.0);
  return rockSoft(wide, 4.2) + 0.30 * rockSoft(close, 4.2);
}
` : ''}float rockHeight(vec3 p) {
  float crack = rockCrackAt(p);
  float grit = bwNoise(p * 84.0) * bwResolve(${options.crisp ? 'sqrt(length(dFdx(p)) * length(dFdy(p)))' : 'length(fwidth(p))'} * 84.0);
  return bwFbm3(p * 2.6) * .035 + ${options.grain ? `${f(options.grain)} * (bwNoise(p * 11.) * .006 + bwNoise(p * 37.) * .0018 + grit * .0009)` : 'bwNoise(p * 11.) * .006 + bwNoise(p * 37.) * .0018 + grit * .0009'} - crack * .012${options.hewn ? ` + rockHewn(p) * ${f(0.052 * options.hewn)}` : ''};
}
`)
      .replace('#include <color_fragment>', `#include <color_fragment>
${options.receding ? `vec3 rockW = vec3(vRockWorld.xy, (vRockWorld.z - ${f(options.receding.z)}) * mix(${f(options.receding.depth)}, 1.0, smoothstep(0.20, 0.70, abs(normalize(vRockNormal).z))));` : 'vec3 rockW = vRockWorld;'}
vec3 rockP = rockW * ${options.depth ? `vec3(${f(o.scale)}, ${f(o.scale)}, ${f(o.scale * options.depth)})` : f(o.scale)};
float rockMacro = bwFbm3(rockP * 0.16 + 11.0);
float rockMid = bwNoise(rockP * 0.9 + 4.0);
float rockStrata = sin(rockP.y * 3.4 + bwFbm3(rockP * 0.22) * 5.0);
float rockStain = smoothstep(0.05, 0.6, bwFbm3(vec3(rockP.x * 0.85, rockP.y * 0.09, rockP.z * 0.85) + 7.0));
float rockCrack = rockCrackAt(rockP);
float rockPit = smoothstep(0.35, 0.75, bwNoise(rockP * 4.3 + 1.7));
float seam = abs(rockMid + .18 * rockStrata + .13 * bwNoise(rockP * 6.));
float quartz = (1. - smoothstep(.0, .04 + fwidth(seam), seam)) * smoothstep(-.05, .27, rockMacro);
vec3 rockColor = diffuseColor.rgb * (.76 + .43 * rockMacro + .15 * rockMid) + quartz * vec3(.085, .079, .067)${options.veins === undefined ? '' : ` * ${f(options.veins)}`};
rockColor *= 1.0 + ${f(o.strata)} * 0.12 * rockStrata;
rockColor = mix(rockColor, rockColor * ${vec3(o.stain)} * 1.6, rockStain * ${f(o.stainAmount)});
rockColor *= 1.0 - ${f(o.cavity)} * (0.35 * rockCrack + 0.22 * rockPit);
${options.pitted ? `float rockPixel = sqrt(length(dFdx(rockP)) * length(dFdy(rockP)));
float rockHollow = 0.22 * smoothstep(0.10, -0.60, bwFbm3(rockP * 7.0)) + 0.62 * smoothstep(0.10, -0.60, 0.60 * bwNoise(rockP * 29.0) + 0.55 * bwNoise(BW_ROT * rockP * 53.0 + 3.0) * bwResolve(rockPixel * 53.0)) * bwResolve(rockPixel * 29.0) + 0.35 * bwNoise(rockP * 6.0 + 9.0);
rockColor *= 1.0 - ${f(options.pitted)} * clamp(rockHollow, -0.3, 1.0);
` : ''}${options.chips ? `vec3 chipAt = rockW * vec3(1.0, 1.0, ${f(options.chipDepth ?? 0.3)});
float chipPixel = max(length(dFdx(vRockWorld)), length(dFdy(vRockWorld))), chipSeen = bwResolve(chipPixel * 40.0);
rockColor *= (1.0 + ${f(options.chips)} * 0.42 * bwFbm3(chipAt * 5.0 + 3.0)) * (1.0 - ${f(options.chips)} * chipSeen * (0.30 * smoothstep(0.05, 0.62, bwNoise(chipAt * 41.0 + 2.0) + 0.45 * bwResolve(chipPixel * 97.0) * bwNoise(chipAt * 97.0) + 0.55 * bwFbm3(chipAt * 9.0)) + 0.16 * bwResolve(chipPixel * 83.0) * smoothstep(0.0, 0.55, bwNoise(chipAt * 83.0 + 5.0)))) * (1.0 + ${f(options.chips)} * 0.20 * bwResolve(chipPixel * 71.0) * smoothstep(0.05, 0.60, bwNoise(chipAt * 71.0 + 9.0)));
` : ''}${options.hewn ? `{
  vec3 rn = abs(normalize(vRockNormal));
  float arris = 1.0 - smoothstep(0.72, 0.93, max(rn.x, max(rn.y, rn.z)));
  rockColor *= 1.0 + ${f(0.24 * options.hewn)} * arris * (0.55 + 0.9 * smoothstep(-0.3, 0.4, bwNoise(rockP * 2.4 + 13.0)));
  // Each plane has weathered to its own tone, so the stone keeps its form where light falls straight on it.
  vec3 share = exp(-2.2 * rockWaves(rockP * vec3(1.9, 2.3, 1.9)));
  rockColor *= 1.0 + ${f(0.075 * options.hewn)} * dot(share, vec3(1.0, -0.15, -1.0)) / (share.x + share.y + share.z);
  // A hair crack in one stone out of several, never finer than the pixels.
  float line = abs(bwNoise(rockP * 0.72 + 21.0) + 0.10 * bwNoise(rockP * 5.0 + 2.0)), wide = 0.010 + 1.3 * fwidth(line);
  rockColor *= 1.0 - ${f(0.55 * options.hewn * (options.seams ?? 1))} * (0.010 / wide) * 1.6 * (1.0 - smoothstep(0.0, wide, line)) * smoothstep(0.10, 0.34, bwNoise(rockP * 0.42 + 33.0));
}
` : ''}float rockAbove = vRockWorld.y - ${f(o.waterY)};
float rockBand = 1.0 - smoothstep(0.0, ${f(o.wetBand)}, rockAbove + 0.12 * bwNoise(rockP * 1.7));
float rockDrip = smoothstep(0.42, 0.72, bwFbm3(vec3(rockP.x * 2.2, rockP.y * 0.11, rockP.z * 2.2) + 19.0)) * ${f(o.drips)} * 2.0;
float rockWet = clamp(max(max(${f(o.wetness)}, rockBand), rockDrip), 0.0, 1.0);
rockColor = mix(rockColor, ${vec3(o.algae)} * (0.8 + 0.4 * rockMid), rockBand * ${f(o.algaeAmount)} * smoothstep(-0.4, 0.2, rockAbove));
rockColor *= mix(1.0, 0.58, rockWet);
float rockMoss = 0.0;
${options.moss ? `rockMoss = smoothstep(0.3, 0.75, normalize(vRockNormal).y + 0.3 * bwNoise(rockP * 2.3 + 6.0)) * smoothstep(0.05, 0.3, rockAbove) * ${f(options.moss.amount)};
rockColor = mix(rockColor, ${vec3(options.moss.color)} * (0.65 + 0.5 * rockMid + 0.25 * bwNoise(rockP * 9.0)), rockMoss);` : ''}
diffuseColor.rgb = rockColor;
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(${f(o.dryRoughness)}, ${f(o.wetRoughness)}, rockWet) * (0.9 + 0.2 * rockMid);
roughnessFactor = clamp(mix(roughnessFactor + rockCrack * 0.15, 0.92, rockMoss), 0.04, 1.0);
`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  float relief = rockHeight(rockP) / max(0.001, ${f(o.scale)});
  ${options.crisp ? `vec2 slope = vec2(rockHeight(rockP + dFdx(rockP)), rockHeight(rockP + dFdy(rockP))) / ${f(o.scale)} - relief;
  vec3 chipped = bwSurfaceSlope(-vViewPosition, normal, slope, faceDirection);
  // Split faces are coarse, weathered ones worn: relief varies from stone to stone.
  chipped = mix(normal, chipped, 0.45 + 0.75 * smoothstep(-0.35, 0.45, bwNoise(rockP * 0.45 + 2.0)));` : 'vec3 chipped = bwSurfaceBump(-vViewPosition, normal, relief, faceDirection);'}
  normal = normalize(mix(normal, chipped, ${f(o.bump)} * mix(1.0, .65, rockWet)));
}
`)
      .replace('#include <emissivemap_fragment>', options.caustics ? `#include <emissivemap_fragment>
{
  // Two drifting ridge layers make the bright filaments of reflected caustics.
  vec3 cp = vRockWorld * 1.45;
  float c1 = 1.0 - abs(bwNoise(cp + vec3(0.0, uRockTime * 0.22, uRockTime * 0.16)));
  float c2 = 1.0 - abs(bwNoise(cp * 1.7 + vec3(uRockTime * 0.19, 0.0, -uRockTime * 0.14) + 5.0));
  float pattern = pow(c1, 9.0) + 0.7 * pow(c2, 9.0);
  vec3 toPool = uCausticCentre - vRockWorld;
  float reach = exp(-dot(toPool, toPool) / ${f((options.caustics?.radius ?? 1) ** 2)});
  vec3 worldNormal = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  float facing = max(dot(worldNormal, normalize(toPool)), 0.0);
  float aboveWater = smoothstep(0.05, 0.5, vRockWorld.y - ${f(o.waterY)});
  totalEmissiveRadiance += uCausticColor * pattern * reach * facing * aboveWater * diffuseColor.rgb * 2.5;
}
` : '#include <emissivemap_fragment>');
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|bw-rock-v1|${options.key}`;
  return material;
}
