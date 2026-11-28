import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm3, seeded } from '../../shared/render/noise';
import { beforeMain, withNoise } from '../../shared/render/foliageShading';

/*
 * Moonlit tree crowns for the night worlds (rural summer night, scops-owl
 * porch). Original, code-only. A crown is a solid, lobed mass instead of a
 * cloud of independent leaf cards, so it reads as one coherent volume with
 * sky only in the real gaps between masses:
 *  - geometry: an icosphere pushed out into overlapping lobes and smaller
 *    lumps, flattened underneath, with baked occlusion in vertex colour;
 *  - albedo and relief: a world-space leaf-clump field (deep gaps between
 *    clumps, a derivative bump so each clump catches light on its own);
 *  - silhouette: near the crown's outline the same field cuts the surface
 *    away, so the outline frays into leaf clumps;
 *  - light: wrapped diffuse, thin-leaf transmission and a forward-scattered
 *    rim when the moon is behind the crown (the silver edge of backlit trees).
 */

export interface CrownMassShape {
  /** Icosphere subdivision: 1 (80 triangles) for distant masses, 2 (180) or 3 (320) near. */
  detail?: number;
  /** Number of large lobes pushed out of the sphere. */
  lobes?: number;
  /** Angular size of a lobe (radians-ish). */
  lobeSize?: number;
  /** Height of the lobes relative to the radius. */
  lobeHeight?: number;
  /** Small-scale lumpiness. */
  lump?: number;
  /** Underside flattening height (-1 none). */
  flatBottom?: number;
}

/** A lobed crown mass of unit radius around the origin, with occlusion in its colour attribute. */
export function crownMassGeometry(seed: number, o: CrownMassShape = {}) {
  const random = seeded(seed * 4243 + 7);
  const base = new THREE.IcosahedronGeometry(1, o.detail ?? 2);
  base.deleteAttribute('normal'); base.deleteAttribute('uv');
  const geometry = mergeVertices(base); base.dispose();
  const lobes = Array.from({ length: o.lobes ?? 6 }, () => ({
    d: new THREE.Vector3(random() * 2 - 1, random() * 1.5 - .35, random() * 2 - 1).normalize(),
    h: (o.lobeHeight ?? .22) * (.6 + random() * .8),
    w: (o.lobeSize ?? .55) * (.7 + random() * .6),
  }));
  const position = geometry.attributes.position as THREE.BufferAttribute;
  const p = new THREE.Vector3();
  const radii = new Float32Array(position.count);
  let max = 0;
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).normalize();
    let r = .78;
    for (const lobe of lobes) r += lobe.h * Math.exp(-(1 - p.dot(lobe.d)) / (lobe.w * lobe.w * .5));
    r += fbm3(p.x * 2.4 + seed * .37, p.y * 2.4, p.z * 2.4 - seed * .11, 3) * (o.lump ?? .14);
    radii[i] = r;
    p.multiplyScalar(r);
    const floor = -(o.flatBottom ?? .5);
    if (p.y < floor) p.y = THREE.MathUtils.lerp(p.y, floor, .65);
    position.setXYZ(i, p.x, p.y, p.z);
    max = Math.max(max, p.length());
  }
  geometry.scale(1 / max, 1 / max, 1 / max);
  // Occlusion: the underside and the hollows between lobes stay dark.
  let lo = Infinity, hi = -Infinity;
  radii.forEach(r => { lo = Math.min(lo, r); hi = Math.max(hi, r); });
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i);
    const under = THREE.MathUtils.smoothstep(p.y, -.85, .55);
    const hollow = THREE.MathUtils.smoothstep((radii[i] - lo) / Math.max(hi - lo, 1e-3), 0, .7);
    const ao = (.3 + .7 * under) * (.55 + .45 * hollow);
    colors.set([ao, ao, ao], i * 3);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

export interface CrownMassOptions {
  /** Program cache key. */
  key: string;
  /** Leaf colour in the gaps between clumps and on the clumps. */
  dark: THREE.ColorRepresentation;
  base: THREE.ColorRepresentation;
  /** Leaf-clump size in metres (world space). */
  leaf: number;
  /** Relief strength of the clumps. */
  bump?: number;
  /** How far the outline frays into clumps (0 keeps the solid outline). */
  fray?: number;
  /** Soft wrap of the moonlit side. */
  wrap?: number;
  /** Light through thin leaves on the far side of the crown (multiplies the leaf colour). */
  transmit?: THREE.ColorRepresentation;
  /** Forward-scattered rim when the light is behind the crown. */
  rim?: { color: THREE.ColorRepresentation; strength: number; power?: number };
  roughness?: number;
  /** Extra vertex code after begin_vertex (e.g. a slow sway); `transformed` is object space. */
  vertex?: string;
  uniforms?: Record<string, THREE.IUniform>;
}

const lit = (c: THREE.ColorRepresentation) => {
  const color = new THREE.Color(c);
  return `vec3(${color.r.toFixed(4)}, ${color.g.toFixed(4)}, ${color.b.toFixed(4)})`;
};

/** Shading for crown masses (instanced or not); use vertex colours for occlusion and per-instance tint. */
export function createCrownMassMaterial(o: CrownMassOptions) {
  const fray = o.fray ?? 0;
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff', vertexColors: true, roughness: o.roughness ?? .8, metalness: 0,
    // A binary cut, not alpha to coverage: partial coverage would leave the depth of the background
    // under a crown-coloured pixel and the half-resolution mist would speckle every outline.
    alphaTest: fray > 0 ? .5 : 0,
  });
  material.envMapIntensity = .45;
  const leaf = (1 / o.leaf).toFixed(4);
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, o.uniforms ?? {});
    shader.vertexShader = beforeMain(shader.vertexShader, 'varying vec3 vCmWorld;\nvarying vec3 vCmRadial;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${o.vertex ?? ''}`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
{
  vec4 cmP = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    cmP = instanceMatrix * cmP;
  #endif
  vCmWorld = (modelMatrix * cmP).xyz;
  // Direction from the crown's centre in view space: the whole crown's outline, not each lobe's.
  vec4 cmR = vec4(transformed, 0.0);
  #ifdef USE_INSTANCING
    cmR = instanceMatrix * cmR;
  #endif
  vCmRadial = (modelViewMatrix * cmR).xyz;
}`);
    shader.fragmentShader = beforeMain(shader.fragmentShader, `varying vec3 vCmWorld;
${withNoise(shader.fragmentShader)}
// Each octave fades out before its period reaches a couple of pixels, so distant crowns stay calm
// instead of sparkling (holes in the frayed outline, rim and relief all follow this field).
float cmOctave(float px) { return 1.0 - smoothstep(0.3, 0.8, px); }
float cmLeaf(vec3 p) {
  vec3 q = p * ${leaf};
  float px = length(fwidth(q));
  return bwNoise(q) * 0.58 * cmOctave(px) + bwNoise(q * 2.63 + 3.1) * 0.3 * cmOctave(px * 2.63) + (bwValue(q * 6.9) - 0.5) * 0.24 * cmOctave(px * 6.9);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float cmL = cmLeaf(vCmWorld);
cmField = cmL;
float cmClump = smoothstep(-0.32, 0.38, cmL);
diffuseColor.rgb *= mix(${lit(o.dark)}, ${lit(o.base)}, cmClump);
${fray > 0 ? `{
  // The outline frays into leaf clumps: grazing surface survives only where a clump stands out.
  float cmFacing = abs(dot(normalize(vCmRadial), normalize(vViewPosition)));
  float cmCut = ${(fray * .34).toFixed(3)} * (1.0 - clamp(cmL * 0.8 + 0.5, 0.0, 1.0));
  diffuseColor.a = 0.5 + (cmFacing - cmCut) * 14.0;
}` : ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // Clump relief from screen derivatives of the same field: one evaluation per pixel.
  float cmH = cmL * ${(o.leaf * (o.bump ?? 1) * .5).toFixed(4)};
  vec3 cmSx = dFdx(-vViewPosition), cmSy = dFdy(-vViewPosition);
  vec3 cmR1 = cross(cmSy, normal), cmR2 = cross(normal, cmSx);
  float cmDet = dot(cmSx, cmR1);
  vec3 cmGrad = sign(cmDet) * (dFdx(cmH) * cmR1 + dFdy(cmH) * cmR2);
  normal = normalize(abs(cmDet) * normal - cmGrad);
}`)
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>
float cmField = 0.0;
varying vec3 vCmRadial;
void RE_Direct_CrownMass(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  float ndl = dot(geometryNormal, directLight.direction);
  float wrapped = max((ndl + ${(o.wrap ?? .4).toFixed(3)}) / ${(1 + (o.wrap ?? .4)).toFixed(3)}, 0.0);
  reflectedLight.directDiffuse += wrapped * directLight.color * BRDF_Lambert(material.diffuseColor);
  // Thin leaves pass light to the far side; edges glow when the light is behind the crown.
  float back = max(-ndl, 0.0);
  float behind = pow(max(dot(-geometryViewDir, directLight.direction), 0.0), ${(o.rim?.power ?? 4).toFixed(2)});
  // The crown's own outline (radial from its centre), so lobes and clump relief do not glow across it.
  float outline = 1.0 - clamp(abs(dot(normalize(vCmRadial), geometryViewDir)), 0.0, 1.0);
  float edge = pow(outline, 3.0);
  vec3 through = material.diffuseColor * ${lit(o.transmit ?? '#9db466')} * 2.0;
  // Light passes only through the thin outer leaves, not through the whole crown.
  reflectedLight.directDiffuse += directLight.color * through * back * (0.25 + behind) * (0.08 + 0.92 * outline * outline);
  // Backlit leaves along the outline glow: mostly green transmitted light, a little silver from the sky.
  reflectedLight.directDiffuse += directLight.color * (through * 3.0 + ${lit(o.rim?.color ?? '#9fb2a0')} * 0.015) * ${(o.rim?.strength ?? .3).toFixed(4)} * behind * edge * (0.4 + 0.6 * smoothstep(-0.2, 0.6, cmField));
  // A faint waxy sheen on leaves facing the light.
  ReflectedLight cmSpec = ReflectedLight(vec3(0.0), vec3(0.0), vec3(0.0), vec3(0.0));
  RE_Direct_Physical(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, cmSpec);
  reflectedLight.directSpecular += cmSpec.directSpecular * 0.4;
}
#undef RE_Direct
#define RE_Direct RE_Direct_CrownMass`);
  };
  material.customProgramCacheKey = () => `kp-crown-mass-v1|${o.key}`;
  return material;
}

/** Instances crown masses over a few archetype shapes (by `kind`, else round robin); one mesh per archetype in use. */
export function instanceCrowns(archetypes: THREE.BufferGeometry[], material: THREE.Material, crowns: Array<{ matrix: THREE.Matrix4; color: THREE.Color; kind?: number }>, name: string) {
  const meshes: THREE.InstancedMesh[] = [];
  archetypes.forEach((geometry, k) => {
    const list = crowns.filter((c, i) => (c.kind ?? i) % archetypes.length === k);
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
    list.forEach((c, i) => { mesh.setMatrixAt(i, c.matrix); mesh.setColorAt(i, c.color); });
    mesh.computeBoundingSphere(); mesh.name = `${name} ${k}`;
    meshes.push(mesh);
  });
  return meshes;
}
