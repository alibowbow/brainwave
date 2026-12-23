import * as THREE from 'three';
import { materialNoise } from './materialNoise';

/*
 * Interior surfaces for MeshStandardMaterial / MeshPhysicalMaterial, evaluated
 * procedurally in the fragment shader so they never tile or blur up close:
 *  - plaster: broad trowel relief, faint stains and grime near the floor,
 *  - glaze: fired ceramic with iron speckle, pooled colour and a glossy coat.
 * Relief is a height in metres turned into a normal with screen-space
 * derivatives (surface-gradient bump), so it is scale-correct and cheap.
 * The building blocks (`patchSurface`, `GLSL_SURFACE_BUMP`) are shared by the
 * wood and fabric surfaces.
 */

/** Surface-gradient bump: perturbs a view-space normal by a height field given in metres. */
export const GLSL_SURFACE_BUMP = /* glsl */ `
vec3 bwSurfaceSlope(vec3 viewPosition, vec3 n, vec2 slope, float faceDir) {
  vec3 dpdx = dFdx(viewPosition), dpdy = dFdy(viewPosition);
  vec3 r1 = cross(dpdy, n), r2 = cross(n, dpdx);
  float det = dot(dpdx, r1) * faceDir;
  vec3 grad = sign(det) * (slope.x * r1 + slope.y * r2);
  // A surface seen exactly edge-on has no measurable slope: keep its own normal, never 0/0.
  vec3 bent = abs(det) * n - grad;
  return dot(bent, bent) > 0.0 ? normalize(bent) : n;
}
vec3 bwSurfaceBump(vec3 viewPosition, vec3 n, float height, float faceDir) {
  return bwSurfaceSlope(viewPosition, n, vec2(dFdx(height), dFdy(height)), faceDir);
}
/** 0 where a pattern of the given screen-space frequency would alias, 1 where it resolves. */
float bwResolve(float frequencyPerPixel) { return 1.0 - smoothstep(0.2, 0.6, frequencyPerPixel); }
`;

export interface SurfacePatch {
  /** Unique key: each distinct option set compiles to its own program. */
  key: string;
  /** GLSL helpers placed after <common> in the fragment shader. */
  fragmentHeader?: string;
  /** Code after <color_fragment>; may modify diffuseColor and declare surface variables used later. */
  color?: string;
  /** Code after <roughnessmap_fragment>; may modify roughnessFactor. */
  roughness?: string;
  /** Expression (float, metres) for relief; applied after <normal_fragment_maps>. */
  height?: string;
  /**
   * Body of `float surfaceRelief(vec3 p)` (metres), an alternative to `height`
   * for coarse relief seen up close. It is sampled at the pixel and its two
   * neighbours, so shading has no 2x2 blocks; it may read globals from the header.
   */
  relief?: string;
  /** Code after <emissivemap_fragment>; may add to totalEmissiveRadiance. */
  emissive?: string;
  /** Code after <lights_physical_fragment>; may adjust `material` (e.g. clearcoat under USE_CLEARCOAT). */
  lights?: string;
  /** Use object-space position (geometry units) instead of world space for vSurface. */
  objectSpace?: boolean;
  /**
   * Read the object-space frame from `surfaceLocal` / `surfaceLocalNormal`
   * attributes, so props merged into one mesh keep their own grain or pattern.
   */
  localAttribute?: boolean;
  uniforms?: Record<string, THREE.IUniform>;
}

/**
 * Patches a lit material. `vSurface` (position) and `vSurfaceNormal` (normal)
 * are available in the fragment code in the chosen space, `vSurfaceWorld` is
 * always the world position and `vSurfaceUv` mirrors the geometry uv.
 */
export function patchSurface<T extends THREE.MeshStandardMaterial>(material: T, patch: SurfacePatch): T {
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, patch.uniforms ?? {});
    const space = patch.localAttribute
      ? 'vSurface = surfaceLocal; vSurfaceNormal = normalize(surfaceLocalNormal);'
      : patch.objectSpace
      ? 'vSurface = transformed; vSurfaceNormal = normalize(objectNormal);'
      : `#ifdef USE_INSTANCING
mat4 surfaceModel = modelMatrix * instanceMatrix;
#else
mat4 surfaceModel = modelMatrix;
#endif
vSurface = (surfaceModel * vec4(transformed, 1.0)).xyz; vSurfaceNormal = normalize(mat3(surfaceModel) * objectNormal);`;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
varying vec3 vSurface;
varying vec3 vSurfaceNormal;
varying vec3 vSurfaceWorld;
varying vec2 vSurfaceUv;
${patch.localAttribute ? 'attribute vec3 surfaceLocal;\nattribute vec3 surfaceLocalNormal;' : ''}`)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvSurfaceUv = uv;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
#ifdef USE_INSTANCING
vSurfaceWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
vSurfaceWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
${space}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vSurface;
varying vec3 vSurfaceNormal;
varying vec3 vSurfaceWorld;
varying vec2 vSurfaceUv;
${materialNoise(renderer, material, shader)}
${GLSL_SURFACE_BUMP}
${patch.fragmentHeader ?? ''}
${patch.relief ? `float surfaceRelief(vec3 p) { ${patch.relief} }` : ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float surfaceHeight = 0.0;
${patch.color ?? ''}
${patch.height ? `surfaceHeight = ${patch.height};` : ''}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${patch.roughness ?? ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
${patch.height ? 'normal = bwSurfaceBump(-vViewPosition, normal, surfaceHeight, faceDirection);' : ''}
${patch.relief ? `{
  float reliefHere = surfaceRelief(vSurface);
  vec2 reliefSlope = vec2(surfaceRelief(vSurface + dFdx(vSurface)), surfaceRelief(vSurface + dFdy(vSurface))) - reliefHere;
  normal = bwSurfaceSlope(-vViewPosition, normal, reliefSlope, faceDirection);
}` : ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${patch.emissive ?? ''}`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>\n${patch.lights ?? ''}`);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|bw-surface-v1|${patch.key}`;
  return material;
}

export const glslVec3 = (c: THREE.ColorRepresentation) => {
  const color = new THREE.Color(c);
  return `vec3(${color.r.toFixed(4)}, ${color.g.toFixed(4)}, ${color.b.toFixed(4)})`;
};
export const glslFloat = (n: number) => n.toFixed(5);

export interface PlasterOptions {
  key: string;
  /** Feature scale; 1 suits room walls in metres. */
  scale?: number;
  /** Relief strength multiplier. */
  bump?: number;
  /** Overlapping sweeps of the plasterer's trowel (0..1), felt where light rakes the wall. */
  trowel?: number;
  /** Faint water/age stains (0..1). */
  stains?: number;
  /** Floor height: walls darken slightly toward it (scuffs, settled dust). */
  floorY?: number;
  /** Soot or smoke darkening above a point (fireplace), radius in metres. */
  soot?: { centre: THREE.Vector3; radius: number; amount: number };
}

/** Lime plaster: broad trowel relief, faint stains, grime at the skirting. */
export function createPlasterMaterial(color: THREE.ColorRepresentation, options: PlasterOptions, params: THREE.MeshStandardMaterialParameters = {}) {
  const o = { scale: 1, bump: 1, stains: 0.5, floorY: -1e3, ...options };
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...params });
  const soot = o.soot;
  return patchSurface(material, {
    key: `plaster|${o.key}`,
    color: `
vec3 plP = vSurface * ${glslFloat(o.scale)};
float plBroad = bwFbm3(plP * 0.55 + 7.1);
float plTrowel = bwNoise(vec3(plP.x * 1.6 + plP.y * 0.7, plP.y * 2.1 - plP.z * 0.4, plP.z * 1.6 + plP.x * 0.3) + 2.3);
float plFineFreq = length(fwidth(plP)) * 34.0;
float plFine = bwNoise(plP * 34.0) * bwResolve(plFineFreq);
float plStain = smoothstep(0.15, 0.75, bwFbm3(vec3(plP.x * 0.4, plP.y * 0.18, plP.z * 0.4) + 3.0)) * ${glslFloat(o.stains)};
vec3 plColor = diffuseColor.rgb * (0.92 + 0.08 * plBroad + 0.04 * plTrowel + 0.025 * plFine);
plColor *= 1.0 - 0.1 * plStain;
plColor *= mix(0.78, 1.0, smoothstep(0.0, 0.55, vSurface.y - ${glslFloat(o.floorY)} + 0.08 * plBroad));
${soot ? `{
  vec3 sd = (vSurface - ${glslVec3(new THREE.Color(soot.centre.x, soot.centre.y, soot.centre.z))});
  float sootMask = exp(-dot(sd.xz, sd.xz) / ${glslFloat(soot.radius * soot.radius)}) * smoothstep(-0.4, 0.6, sd.y) * (0.75 + 0.25 * plBroad);
  plColor *= 1.0 - ${glslFloat(soot.amount)} * sootMask;
}` : ''}
${o.trowel ? `// Each pass leaves a shallow swathe that turns a little and overlaps the last.
vec2 plAt = vec2(plP.x + plP.z, plP.y) + 0.22 * vec2(bwNoise(plP * 1.7 + 3.0), bwNoise(plP * 1.7 + 8.0));
float plSweep = bwNoise(vec3(plAt.x * 3.1 + plAt.y * 2.6, plAt.y * 5.6 - plAt.x * 3.0, 5.0)) + 0.55 * bwNoise(vec3(plAt.x * 5.6 - plAt.y * 4.2, plAt.y * 9.8 + plAt.x * 5.2, 9.0));
plColor *= 1.0 + ${glslFloat(0.055 * o.trowel)} * plSweep + ${glslFloat(0.05 * o.trowel)} * bwNoise(plP * 13.0);
` : ''}diffuseColor.rgb = plColor;`,
    height: `(plTrowel * 0.0011 + plBroad * 0.0016 + plFine * 0.00008${o.trowel ? ` + plSweep * ${glslFloat(0.00055 * o.trowel)}` : ''}) * ${glslFloat(o.bump)}`,
    roughness: 'roughnessFactor = clamp(roughnessFactor * (0.94 + 0.08 * plTrowel) - 0.05 * plStain, 0.3, 1.0);',
  });
}

export interface GlazeOptions {
  key: string;
  /** Dark iron speckle density (0..1); 0 leaves the glaze clean. */
  speckle?: number;
  /** Colour where glaze pools thicker (rims, low areas use world height bands). */
  pool?: THREE.ColorRepresentation;
  scale?: number;
  /** Calm the reflection where the surface turns away within a pixel or two (thin rims). */
  calmRims?: boolean;
  /** Extra GLSL adding to `totalEmissiveRadiance`, for light that no lamp in the scene stands for. */
  glow?: string;
  /** Extra GLSL after the material is set up, scaling `material.diffuseContribution` where no shadow map reaches. */
  shade?: string;
  /** How far the pooled colour takes over (0..1). */
  flow?: number;
  /** Uniforms that `shade` or `glow` read, and their GLSL declarations. */
  uniforms?: Record<string, { value: unknown }>;
  header?: string;
}

/** Fired stoneware glaze: speckles, pooled depth and a glassy clearcoat. */
export function createGlazeMaterial(color: THREE.ColorRepresentation, options: GlazeOptions, params: THREE.MeshPhysicalMaterialParameters = {}) {
  const o = { speckle: 0.5, pool: color, scale: 1, flow: 0.55, ...options };
  const material = new THREE.MeshPhysicalMaterial({ color, roughness: 0.32, metalness: 0, clearcoat: 0.8, clearcoatRoughness: 0.12, ...params });
  return patchSurface(material, {
    key: `glaze|${o.key}`,
    objectSpace: true,
    uniforms: o.uniforms, fragmentHeader: o.header,
    color: `
vec3 glP = vSurface * ${glslFloat(o.scale)};
float glFlow = bwFbm3(vec3(glP.x * 9.0, glP.y * 3.0, glP.z * 9.0));
float glSpeck = ${o.speckle > 0 ? `step(0.86 - 0.12 * ${glslFloat(o.speckle)}, bwValue(glP * 160.0)) * bwResolve(length(fwidth(glP)) * 160.0)` : '0.0'};
vec3 glColor = mix(diffuseColor.rgb, ${glslVec3(o.pool)}, smoothstep(-0.2, 0.5, glFlow) * ${glslFloat(o.flow)});
glColor *= 0.94 + 0.08 * bwNoise(glP * 40.0);
glColor = mix(glColor, glColor * 0.32, glSpeck);
diffuseColor.rgb = glColor;`,
    height: 'glFlow * 0.0004',
    emissive: o.glow,
    roughness: 'roughnessFactor = clamp(roughnessFactor + 0.06 * glFlow, 0.05, 1.0);',
    lights: `${o.calmRims ? 'float glRim = 1.0 - smoothstep(0.08, 0.42, length(fwidth(vSurfaceNormal))); material.clearcoat *= glRim; material.specularF90 *= glRim; material.specularColor *= 0.35 + 0.65 * glRim;' : ''}${o.shade ?? ''}` || undefined,
  });
}

/**
 * The stock filter turns five taps by a random angle at every pixel, for a temporal resolve this
 * renderer has not got: narrow shadows break into dots. Nine taps that stand still cross any edge evenly.
 */
function stillShadows(chunk: string) {
  const taps = Array.from({ length: 9 }, (_, i) => { const r = Math.sqrt((i + 0.5) / 9), a = i * 2.399963 + 0.4; return [Math.cos(a) * r, Math.sin(a) * r].map(v => v.toFixed(4)); });
  const sum = (tap: (x: string, y: string) => string) => `shadow = (${taps.map(([x, y]) => `texture( shadowMap, ${tap(x, y)} )`).join(' + ')}) / 9.0;`;
  return chunk
    .replace(/float phi = interleavedGradientNoise\( gl_FragCoord\.xy \) \* PI2;/g, '')
    .replace(/vec2 sample\d = vogelDiskSample\( \d, 5, phi \);/g, '')
    .replace(/shadow = \(\s*texture\( shadowMap, vec3\([\s\S]*?\) \* 0\.2;/, sum((x, y) => `vec3( shadowCoord.xy + vec2( ${x}, ${y} ) * radius, shadowCoord.z )`))
    .replace(/shadow = \(\s*texture\( shadowMap, vec4\([\s\S]*?\) \* 0\.2;/, sum((x, y) => `vec4( bd3D + ( tangent * ( ${x} ) + bitangent * ( ${y} ) ) * texelSize, dp )`));
}

/**
 * Samples normals and vertex colours of every lit material under `root` inside the covered part of
 * each pixel. Where triangles are about as small as pixels, a value taken at the pixel's centre is
 * extrapolated past the edge and comes out as a string of dark or bright dots. Shadows are filtered without noise.
 */
export function steadyNormals(root: THREE.Object3D) {
  const seen = new Set<THREE.Material>();
  root.traverse(object => {
    const held = (object as THREE.Mesh).material;
    for (const material of Array.isArray(held) ? held : held ? [held] : []) {
      if (seen.has(material) || !(material instanceof THREE.MeshStandardMaterial)) continue;
      seen.add(material);
      const previous = material.onBeforeCompile, base = material.customProgramCacheKey.bind(material);
      const within = (chunk: string) => chunk.replace(/varying vec([34]) (vNormal|vColor);/g, 'centroid varying vec$1 $2;');
      material.onBeforeCompile = (shader, renderer) => {
        previous.call(material, shader, renderer);
        shader.vertexShader = shader.vertexShader.replace('#include <normal_pars_vertex>', within(THREE.ShaderChunk.normal_pars_vertex)).replace('#include <color_pars_vertex>', within(THREE.ShaderChunk.color_pars_vertex));
        shader.fragmentShader = shader.fragmentShader.replace('#include <normal_pars_fragment>', within(THREE.ShaderChunk.normal_pars_fragment)).replace('#include <color_pars_fragment>', within(THREE.ShaderChunk.color_pars_fragment)).replace('#include <shadowmap_pars_fragment>', stillShadows(THREE.ShaderChunk.shadowmap_pars_fragment));
      };
      material.customProgramCacheKey = () => `${base()}|bw-steady`;
    }
  });
}
