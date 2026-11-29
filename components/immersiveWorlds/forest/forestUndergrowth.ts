import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { seeded } from '../shared/render/noise';
import { patchSurface } from '../shared/render/interiorSurface';
import { applyForestSurface, fbm2, valueNoise2, WATER_LEVEL, type ForestLightUniforms } from './forestLight';
import { frondGeometry, grassClumpGeometry, litterLeafGeometry } from './forestFoliage';
import { GLSL_GROUND, groundHeight, pondRadius, streamDistance, streamMask, streamX } from './forestMath';

/** Inside the brook's water (or right at its edge). */
const inBrook = (x: number, z: number, margin = 0.55) => streamMask(z) > 0.2 && streamDistance(x, z) < margin;

/*
 * The forest floor in layers: a world-space litter/moss/soil ground shader,
 * thousands of instanced fern fronds, grass and sedge tufts, fallen leaves and
 * twigs, plus leaves floating on the pool. Every repeated element is one
 * instanced draw; nothing uses line primitives.
 */

const TAU = Math.PI * 2;

/** Ground under the seat and out to the far trees: denser near the camera. A
 * coarser grid of the same surface serves the pool's mirror, which sees the
 * banks only as slivers through moving ripples. */
export function createGroundGeometry(columns = 220, rows = 250) {
  const positions: number[] = [], indices: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    const z = 9 - 100 * Math.pow(v, 1.55);
    const halfWidth = 14 + 46 * Math.pow(v, 0.9);
    for (let c = 0; c <= columns; c++) {
      const u = c / columns * 2 - 1;
      const x = Math.sign(u) * Math.pow(Math.abs(u), 1.25) * halfWidth;
      positions.push(x, groundHeight(x, z), z);
    }
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const a = r * (columns + 1) + c, b = a + columns + 1;
    indices.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * World-space forest floor: leaf litter in several browns, cushion moss in
 * damp hollows, dark humus, a wet muddy margin and a silty pool bed. Relief
 * is a height field turned into a surface-gradient bump.
 */
export function createGroundMaterial(uniforms: ForestLightUniforms) {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, metalness: 0 });
  patchSurface(material, {
    key: 'forest-floor',
    fragmentHeader: `${GLSL_GROUND}
// Overlapping fallen leaves, one per cell, stacked by a per-leaf layer order:
// returns (coverage, tone, edge darkening, height of the top leaf).
vec4 forestLeafLitter(vec2 p) {
  vec2 cell = floor(p), f = fract(p);
  float top = -1.0;
  vec4 result = vec4(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 r = bwHash3(vec3(cell + vec2(i, j), 3.0));
    vec2 d = f - vec2(i, j) - r.xy;
    float a = r.z * 6.2832;
    vec2 q = vec2(cos(a) * d.x + sin(a) * d.y, -sin(a) * d.x + cos(a) * d.y);
    float len = 0.62 + 0.3 * fract(r.x * 7.31);
    float t = q.x / len;
    // A pointed, slightly asymmetric blade with a stalk-end notch.
    float halfWidth = len * (0.3 + 0.16 * fract(r.y * 5.17)) * sqrt(max(0.0, 1.0 - t * t)) * (1.0 - 0.3 * t);
    float inside = smoothstep(0.0, 0.035, halfWidth - abs(q.y)) * step(abs(t), 1.0);
    float layer = fract(r.x * 13.7 + r.y * 3.1);
    if (inside > 0.02 && layer > top) {
      top = layer;
      float rib = exp(-q.y * q.y * 900.0) * (1.0 - abs(t));
      float veins = exp(-pow(fract(abs(q.y) * 9.0 - t * 4.0) - 0.5, 2.0) * 60.0) * 0.4;
      float rim = 1.0 - smoothstep(0.0, 0.05, halfWidth - abs(q.y));
      result = vec4(inside, fract(r.y * 9.13 + r.z * 2.7), clamp(rim * 0.7 + veins * 0.3 - rib * 0.4, -0.4, 1.0), layer * 0.004 + rib * 0.0008 + (1.0 - rim) * 0.001);
    }
  }
  return result;
}`,
    color: `
vec3 gP = vSurface;
float gPix = length(fwidth(gP));
float gMacro = bwNoise(vec3(gP.xz * 0.11, 2.0));
float gMid = bwNoise(vec3(gP.xz * 0.7, 5.0));
float gLeafCells = bwNoise(vec3(gP.xz * 7.5, 1.0));
float gLeafTone = bwNoise(vec3(gP.xz * 3.1, 9.0));
float gFine = bwNoise(vec3(gP.xz * 24.0, 3.0)) * bwResolve(gPix * 24.0);
float gAbove = gP.y - forestWaterSurface(gP.xz);
float gPond = forestPondRadius(gP.xz);
float gBrook = forestStreamMask(gP.z) > 0.0 ? forestStreamDistance(gP.xz) : 99.0;
// Leaf litter: overlapping leaves of last autumn, from ochre to dark umber.
vec3 litterA = vec3(0.2, 0.12, 0.05), litterB = vec3(0.1, 0.065, 0.03), litterC = vec3(0.26, 0.17, 0.07);
vec3 litter = mix(litterB, litterA, smoothstep(-0.5, 0.5, gLeafTone));
litter = mix(litter, litterC, smoothstep(0.35, 0.7, gLeafCells) * 0.6);
litter *= 0.72 + 0.45 * smoothstep(-0.6, 0.6, gLeafCells) * bwResolve(gPix * 7.5) + 0.12 * gFine;
// Individual leaves where they resolve: each its own colour, with dark gaps between.
float gLeafResolve = bwResolve(gPix * 13.0);
vec4 gLeaf = vec4(0.0);
if (gLeafResolve > 0.01) {
  gLeaf = forestLeafLitter(gP.xz * 13.0 + vec2(gMid * 0.6, gLeafTone * 0.6));
  vec3 leafPalette = mix(mix(vec3(0.3, 0.17, 0.06), vec3(0.17, 0.09, 0.035), smoothstep(0.2, 0.5, gLeaf.y)),
    mix(vec3(0.36, 0.24, 0.09), vec3(0.2, 0.15, 0.06), smoothstep(0.75, 0.95, gLeaf.y)), step(0.6, gLeaf.y));
  vec3 leafColor = leafPalette * (0.85 + 0.3 * gFine) * (1.0 - 0.35 * gLeaf.z);
  vec3 gap = vec3(0.035, 0.026, 0.017);
  litter = mix(litter, mix(gap, leafColor, gLeaf.x), gLeafResolve * 0.85);
}
// Moss cushions, greener in hollows, near the water and along the brook.
float mossMask = smoothstep(0.1, 0.45, gMacro * 0.7 + gMid * 0.5 + 0.25 * smoothstep(1.9, 1.05, gPond) + 0.3 * smoothstep(1.3, 0.6, gBrook));
mossMask *= 0.55 + 0.45 * smoothstep(-0.3, 0.3, bwNoise(vec3(gP.xz * 2.6, 4.0)));
vec3 moss = mix(vec3(0.04, 0.07, 0.015), vec3(0.13, 0.18, 0.035), smoothstep(-0.4, 0.6, gMid + gFine * 0.6));
vec3 humus = vec3(0.055, 0.042, 0.03) * (0.8 + 0.4 * gMid);
vec3 gColor = mix(humus, litter, smoothstep(-0.55, -0.15, gMacro + 0.3 * gLeafTone));
gColor = mix(gColor, moss, mossMask * 0.85);
// Muddy margin and silty bed under the water; clean gravel in the running brook.
float gShore = smoothstep(-0.03, 0.22, gAbove + 0.05 * gMid);
vec3 silt = mix(vec3(0.075, 0.062, 0.042), vec3(0.13, 0.11, 0.07), smoothstep(-0.4, 0.6, gMid + 0.3 * gFine));
float gGravelN = bwNoise(vec3(gP.xz * 22.0, 8.0));
vec3 gravel = mix(vec3(0.16, 0.14, 0.1), vec3(0.06, 0.055, 0.045), smoothstep(-0.2, 0.4, gGravelN)) * (0.8 + 0.4 * gFine);
silt = mix(silt, gravel, smoothstep(0.7, 0.35, gBrook));
gColor = mix(silt, gColor, gShore);
float gWet = (1.0 - smoothstep(0.0, 0.32, gAbove + 0.06 * gMid)) * gShore;
gColor *= mix(1.0, 0.55, gWet);
diffuseColor.rgb = gColor;`,
    height: '((smoothstep(-0.6, 0.6, gLeafCells) * 0.006 * bwResolve(gPix * 7.5)) * (1.0 - gLeafResolve * 0.8) + gLeaf.w * gLeafResolve * (1.0 - mossMask) + gMid * 0.02 + mossMask * bwNoise(vec3(gP.xz * 13.0, 7.0)) * 0.006 * bwResolve(gPix * 13.0) + gFine * 0.0015) * gShore',
    roughness: 'roughnessFactor = clamp(mix(mix(0.92, 0.98, mossMask), 0.32, gWet), 0.04, 1.0) * mix(0.9, 1.0, gShore);',
  });
  return applyForestSurface(material, uniforms, { key: 'forest-floor', underwater: true });
}

function scatter(count: number, random: () => number, place: () => [number, number] | null) {
  const result: Array<[number, number]> = [];
  for (let i = 0; i < count * 6 && result.length < count; i++) { const p = place(); if (p) result.push(p); }
  return result;
}

export interface Undergrowth { group: THREE.Group; dispose(): void }

/** `anchors`: trunk bases (x, z, radius) that gather moss cushions between their roots. */
/** Blades and seed of the grass tuft. */
export const GRASS_CLUMP = { blades: 7, seed: 11 } as const;
/** Pinnae per side of near and far fern fronds. */
export const FERN_PINNAE = { near: 22, far: 11 } as const;

export function createUndergrowth(uniforms: ForestLightUniforms, seed: number, anchors: ReadonlyArray<readonly [number, number, number]> = []): Undergrowth {
  const random = seeded(seed);
  const group = new THREE.Group(); group.name = 'forest-undergrowth';
  const dummy = new THREE.Object3D();
  const plantMaterial = (key: string, translucency: number, sway: number, roughness = 0.72) => applyForestSurface(
    new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness, side: THREE.DoubleSide }),
    uniforms, { key, translucency, sway, rooted: true, flutter: sway * 0.25 });

  // --- Ferns: rosettes of arched fronds, densest along the banks and in damp shade.
  const fernSpots = scatter(170, random, () => {
    const angle = random() * TAU, distance = 2.9 + Math.pow(random(), 0.8) * 22;
    const x = Math.cos(angle) * distance * 1.1 - 0.2, z = Math.sin(angle) * distance - 6;
    // A clear sight line runs up the brook from the seat; ferns frame it further back.
    if (z > 4.2 || pondRadius(x, z) < 1.12 || inBrook(x, z, z > -9.5 ? 1.8 : 0.62)) return null;
    // Avoid the seat and the line of sight to the pool.
    if (z > 1.5 && Math.abs(x) < 1.6) return null;
    if (fbm2(x * 0.18 + 4.1, z * 0.18 + 2.2, 2) < -0.12 && pondRadius(x, z) > 1.8) return null;
    return [x, z];
  });
  // Ferns crowd the brook's damp banks.
  for (let i = 0; i < 40; i++) {
    const z = -9.5 - random() * 7, side = random() > 0.5 ? 1 : -1;
    const x = streamX(z) + side * (0.7 + random() * 0.9);
    if (pondRadius(x, z) > 1.12 && !inBrook(x, z, 0.62)) fernSpots.push([x, z]);
  }
  const near: THREE.Matrix4[] = [], far: THREE.Matrix4[] = [], nearColor: THREE.Color[] = [], farColor: THREE.Color[] = [];
  for (const [x, z] of fernSpots) {
    const size = (0.55 + random() * 0.65) * (pondRadius(x, z) < 1.8 ? 1.15 : 1);
    const fronds = 7 + Math.floor(random() * 5);
    const tint = new THREE.Color().setHSL(0.2 + random() * 0.06, 0.6 + random() * 0.2, 0.82 + random() * 0.2);
    const isNear = Math.hypot(x, z - 5) < 9;
    for (let f = 0; f < fronds; f++) {
      const yaw = f / fronds * TAU + random() * 0.5;
      dummy.position.set(x, groundHeight(x, z) - 0.01, z);
      dummy.rotation.set(0, yaw, 0.15 + random() * 0.45, 'YXZ');
      const length = size * (0.75 + random() * 0.45);
      dummy.scale.set(length, length * (0.85 + random() * 0.3), length);
      dummy.updateMatrix();
      (isNear ? near : far).push(dummy.matrix.clone());
      (isNear ? nearColor : farColor).push(tint.clone().offsetHSL((random() - 0.5) * 0.02, 0, (random() - 0.5) * 0.08));
    }
  }
  const fernMaterial = plantMaterial('forest-fern', 0.9, 0.05);
  for (const [matrices, colors, pinnae, name] of [[near, nearColor, FERN_PINNAE.near, 'forest-ferns-near'], [far, farColor, FERN_PINNAE.far, 'forest-ferns-far']] as const) {
    const mesh = new THREE.InstancedMesh(frondGeometry(pinnae), fernMaterial, Math.max(1, matrices.length));
    mesh.count = matrices.length; mesh.name = name;
    matrices.forEach((m, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, colors[i]); });
    mesh.castShadow = name === 'forest-ferns-near'; mesh.receiveShadow = true; mesh.computeBoundingSphere();
    group.add(mesh);
  }

  // --- Grass and sedge tufts: in the open, sunnier ground and at the water's edge.
  const grassSpots = scatter(1500, random, () => {
    const x = (random() - 0.5) * 44, z = 5 - Math.pow(random(), 0.85) * 46;
    const pond = pondRadius(x, z);
    if (pond < 1.06 || (z > 2.2 && Math.abs(x) < 1.3) || inBrook(x, z, z > -9 ? 0.75 : 0.55)) return null;
    const open = valueNoise2(x * 0.3 + 7, z * 0.3 + 1) * 0.5 + 0.5;
    if (random() > open * 0.9 + (pond < 1.5 ? 0.5 : 0)) return null;
    return [x, z];
  });
  const grass = new THREE.InstancedMesh(grassClumpGeometry(GRASS_CLUMP.blades, GRASS_CLUMP.seed), plantMaterial('forest-grass', 0.8, 0.04, 0.68), grassSpots.length);
  grass.name = 'forest-grass';
  grassSpots.forEach(([x, z], i) => {
    dummy.position.set(x, groundHeight(x, z) - 0.02, z); dummy.rotation.set(0, random() * TAU, 0);
    const h = (0.18 + random() * 0.4) * (pondRadius(x, z) < 1.4 ? 1.5 : 1);
    dummy.scale.set(h * (0.8 + random() * 0.6), h, h * (0.8 + random() * 0.6)); dummy.updateMatrix();
    grass.setMatrixAt(i, dummy.matrix);
    grass.setColorAt(i, new THREE.Color().setHSL(0.17 + random() * 0.08, 0.55, 0.75 + random() * 0.35));
  });
  grass.receiveShadow = true; grass.computeBoundingSphere(); group.add(grass);

  // --- Fallen leaves: curled, multi-coloured, densest near the viewer.
  const leafGeometry = litterLeafGeometry(0.1);
  const litterMaterial = applyForestSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.86, side: THREE.DoubleSide }), uniforms, { key: 'forest-litter', translucency: 0.25 });
  const litterSpots = scatter(3200, random, () => {
    const x = (random() - 0.5) * 26, z = 5.5 - Math.pow(random(), 1.4) * 30;
    if (pondRadius(x, z) < 1.04 || inBrook(x, z, 0.5)) return null;
    return [x, z];
  });
  const litter = new THREE.InstancedMesh(leafGeometry, litterMaterial, litterSpots.length); litter.name = 'forest-litter';
  const palette = ['#7a4a1e', '#94622a', '#5c3a1a', '#a67a34', '#6b5a2a', '#4e3618', '#8a3e1c', '#6f7a34'];
  litterSpots.forEach(([x, z], i) => {
    dummy.position.set(x, groundHeight(x, z) + 0.012, z);
    dummy.rotation.set((random() - 0.5) * 0.3, random() * TAU, (random() - 0.5) * 0.3);
    dummy.scale.setScalar(0.05 + random() * 0.07); dummy.updateMatrix();
    litter.setMatrixAt(i, dummy.matrix);
    litter.setColorAt(i, new THREE.Color(palette[Math.floor(random() * palette.length)]).multiplyScalar(0.75 + random() * 0.4));
  });
  litter.receiveShadow = true; litter.computeBoundingSphere(); group.add(litter);

  // --- Twigs: thin three-sided sticks lying in the litter.
  const twigGeometry = new THREE.CylinderGeometry(0.5, 0.7, 1, 4, 1, true); twigGeometry.rotateZ(Math.PI / 2);
  const twigMaterial = applyForestSurface(new THREE.MeshStandardMaterial({ color: '#3a2c1e', roughness: 0.9 }), uniforms, { key: 'forest-twig' });
  const twigSpots = scatter(320, random, () => {
    const x = (random() - 0.5) * 22, z = 5 - Math.pow(random(), 1.3) * 24;
    return pondRadius(x, z) < 1.05 || inBrook(x, z, 0.5) ? null : [x, z];
  });
  const twigs = new THREE.InstancedMesh(twigGeometry, twigMaterial, twigSpots.length); twigs.name = 'forest-twigs';
  twigSpots.forEach(([x, z], i) => {
    const length = 0.15 + random() * 0.5, radius = 0.006 + random() * 0.012;
    dummy.position.set(x, groundHeight(x, z) + radius * 0.6, z); dummy.rotation.set(0, random() * TAU, (random() - 0.5) * 0.08);
    dummy.scale.set(length, radius * 2, radius * 2); dummy.updateMatrix(); twigs.setMatrixAt(i, dummy.matrix);
  });
  twigs.receiveShadow = true; twigs.computeBoundingSphere(); group.add(twigs);

  // --- Cushion moss: soft, lumpy mounds between the roots, on the banks and in damp hollows.
  const cushionSpots: Array<[number, number, number]> = [];
  for (const [tx, tz, radius] of anchors) {
    const mounds = 5 + Math.floor(random() * 4);
    for (let i = 0; i < mounds; i++) {
      const a = random() * TAU, d = radius * (1.4 + random() * 2.2);
      cushionSpots.push([tx + Math.cos(a) * d, tz + Math.sin(a) * d, 0.18 + random() * 0.3]);
    }
  }
  for (let i = 0; i < 70; i++) {
    const z = -4.4 - random() * 12, side = random() > 0.5 ? 1 : -1;
    cushionSpots.push([streamX(z) + side * (0.5 + random() * 0.5), z, 0.12 + random() * 0.22]);
  }
  for (let i = 0; i < 60; i++) {
    const angle = random() * TAU, distance = 1.15 + random() * 0.5;
    cushionSpots.push([Math.cos(angle) * 2.55 * distance - 0.18, Math.sin(angle) * 3.45 * distance - 0.55, 0.12 + random() * 0.25]);
  }
  const cushionsKept = cushionSpots.filter(([x, z]) => z < 4.4 && pondRadius(x, z) > 1.08 && !inBrook(x, z, 0.5) && !(z > 1.5 && Math.abs(x) < 1.5));
  const cushionMaterial = applyForestSurface(patchSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, metalness: 0 }), {
    key: 'forest-cushion-moss',
    color: `
vec3 cmP = vSurfaceWorld;
float cmPix = length(fwidth(cmP));
float cmTuft = bwNoise(cmP * 55.0) * bwResolve(cmPix * 55.0);
float cmClump = bwNoise(cmP * 9.0);
float cmTip = smoothstep(0.0, 0.7, cmTuft);
// Living tips are bright yellow-green; the packed base between them is dark.
vec3 cmColor = mix(vec3(0.03, 0.045, 0.012), vec3(0.15, 0.19, 0.045), 0.4 + 0.35 * cmClump + 0.4 * cmTip);
cmColor = mix(cmColor, vec3(0.15, 0.12, 0.05), smoothstep(0.4, 0.8, bwNoise(cmP * 3.1 + 2.0)) * 0.45);
// Packed cushions are dark at their feet where light cannot reach between the stems.
cmColor *= 0.45 + 0.55 * smoothstep(-0.2, 0.8, normalize(vSurfaceNormal).y);
diffuseColor.rgb *= cmColor * 1.8;`,
    height: 'cmTuft * 0.004 + cmClump * 0.006',
  }), uniforms, { key: 'forest-cushion-moss', translucency: 0.22 });
  const cushionGeometry = cushionGeometryFor(1931);
  const cushions = new THREE.InstancedMesh(cushionGeometry, cushionMaterial, Math.max(1, cushionsKept.length));
  cushions.count = cushionsKept.length; cushions.name = 'forest-cushion-moss';
  cushionsKept.forEach(([x, z, size], i) => {
    dummy.position.set(x, groundHeight(x, z) - size * 0.08, z);
    dummy.rotation.set((random() - 0.5) * 0.2, random() * TAU, (random() - 0.5) * 0.2);
    dummy.scale.set(size * (0.8 + random() * 0.6), size * (0.35 + random() * 0.25), size * (0.8 + random() * 0.6)); dummy.updateMatrix();
    cushions.setMatrixAt(i, dummy.matrix);
    cushions.setColorAt(i, new THREE.Color().setHSL(0.18 + random() * 0.07, 0.32, 0.42 + random() * 0.14));
  });
  cushions.receiveShadow = true; cushions.computeBoundingSphere(); group.add(cushions);

  // --- Wood sorrel: tiny trefoil herbs scattered through the litter, bright where the sun lands.
  const herbSpots = scatter(700, random, () => {
    const x = (random() - 0.5) * 20, z = 4.6 - Math.pow(random(), 1.2) * 24;
    if (pondRadius(x, z) < 1.1 || inBrook(x, z, 0.6) || (z > 1.8 && Math.abs(x) < 1.4)) return null;
    if (valueNoise2(x * 0.7 + 3, z * 0.7 + 9) < -0.05) return null;
    return [x, z];
  });
  const herbs = new THREE.InstancedMesh(trefoilGeometry(), plantMaterial('forest-sorrel', 1.0, 0.012, 0.6), herbSpots.length);
  herbs.name = 'forest-sorrel';
  herbSpots.forEach(([x, z], i) => {
    dummy.position.set(x, groundHeight(x, z) - 0.005, z); dummy.rotation.set((random() - 0.5) * 0.2, random() * TAU, (random() - 0.5) * 0.2);
    dummy.scale.setScalar(0.7 + random() * 0.7); dummy.updateMatrix();
    herbs.setMatrixAt(i, dummy.matrix);
    herbs.setColorAt(i, new THREE.Color().setHSL(0.22 + random() * 0.04, 0.55, 0.85 + random() * 0.25));
  });
  herbs.receiveShadow = true; herbs.computeBoundingSphere(); group.add(herbs);

  return { group, dispose() { /* All geometry and materials are owned by the scene graph. */ } };
}

/** A soft, lumpy moss mound (unit radius, flat base at y = 0). */
function cushionGeometryFor(seed: number) {
  const base = new THREE.IcosahedronGeometry(1, 2);
  base.deleteAttribute('normal'); base.deleteAttribute('uv');
  const geometry = mergeVertices(base); base.dispose();
  const p = geometry.attributes.position as THREE.BufferAttribute;
  const random = seeded(seed), o = random() * 10;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const lump = 1 + 0.16 * Math.sin(x * 5 + o) * Math.cos(z * 4.3 - o) + 0.1 * Math.sin((x + z) * 9 + o * 2);
    x *= lump; z *= lump; y = Math.max(y * lump, -0.15);
    p.setXYZ(i, x, y + 0.15, z);
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Wood sorrel: three folded, heart-shaped leaflets on a thin stalk (about 9 cm tall). */
function trefoilGeometry() {
  const positions: number[] = [], colors: number[] = [], uvs: number[] = [], indices: number[] = [];
  const push = (x: number, y: number, z: number, v: number, shade: number) => {
    positions.push(x, y, z); uvs.push(0.5, v);
    const c = new THREE.Color().setHSL(0.24, 0.6, 0.16 + 0.14 * shade); colors.push(c.r, c.g, c.b);
    return positions.length / 3 - 1;
  };
  const top = 0.085;
  // Stalk: a narrow ribbon.
  const s0 = push(-0.0015, 0, 0, 0, 0.3), s1 = push(0.0015, 0, 0, 0, 0.3), s2 = push(-0.0012, top, 0, 0.8, 0.5), s3 = push(0.0012, top, 0, 0.8, 0.5);
  indices.push(s0, s1, s2, s1, s3, s2);
  for (let k = 0; k < 3; k++) {
    const a = k / 3 * TAU + 0.3, ca = Math.cos(a), sa = Math.sin(a);
    const base = push(0, top, 0, 0.85, 0.6);
    // Obcordate outline, folded slightly along the midrib and drooping at the rim.
    const ring: number[] = [];
    for (let j = 0; j <= 8; j++) {
      const t = j / 8 * Math.PI;
      // Outward reach with a notch at the tip (the heart's cleft).
      const lx = Math.sin(t) * 0.032 * (1 - 0.3 * Math.exp(-Math.pow((t - Math.PI / 2) * 2.5, 2)));
      const ly = -Math.cos(t) * 0.019;
      const droop = -0.007 * lx / 0.032 - 0.004 * Math.abs(ly) / 0.019;
      ring.push(push(ca * lx - sa * ly, top + droop + 0.004, sa * lx + ca * ly, 1, 1));
    }
    for (let j = 0; j < 8; j++) indices.push(base, ring[j], ring[j + 1]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const n = geometry.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) {
    const v = new THREE.Vector3(n.getX(i) * 0.4, Math.abs(n.getY(i)) + 0.8, n.getZ(i) * 0.4).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * A handful of leaves floating on the pool, drifting very slowly in small
 * loops on the shader clock. They never travel toward the viewer.
 */
export function createFloatingLeaves(uniforms: ForestLightUniforms, seed: number) {
  const random = seeded(seed);
  const geometry = litterLeafGeometry(0.06);
  const count = 22;
  const drift = new Float32Array(count * 4);
  const material = applyForestSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.45, side: THREE.DoubleSide }), uniforms, { key: 'forest-floating-leaf', translucency: 0.3 });
  const chained = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    chained.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aDrift;')
      .replace('#ifdef USE_INSTANCING\nmvPosition = instanceMatrix * mvPosition;\n#endif', `#ifdef USE_INSTANCING
mvPosition = instanceMatrix * mvPosition;
#endif
{
  // Slow loops (minutes per cycle) and a slight bob on the pool surface.
  float a = uForestTime * aDrift.z + aDrift.x;
  vec2 loopOffset = vec2(cos(a), sin(a) * 0.6) * aDrift.y;
  mvPosition.xz += loopOffset - vec2(cos(aDrift.x), sin(aDrift.x) * 0.6) * aDrift.y;
  mvPosition.y += sin(uForestTime * 0.7 + aDrift.w) * 0.0025;
}`);
  };
  const leaves = new THREE.InstancedMesh(geometry, material, count); leaves.name = 'forest-floating-leaves';
  const dummy = new THREE.Object3D();
  const palette = ['#9a6a2a', '#7c8a34', '#b07a2a', '#6b4a1e', '#5f7a2a'];
  for (let i = 0; i < count; i++) {
    const angle = random() * TAU, r = Math.sqrt(random()) * 0.72;
    const x = Math.cos(angle) * 2.55 * r - 0.18, z = Math.sin(angle) * 3.45 * r - 0.55;
    dummy.position.set(x, WATER_LEVEL + 0.004, z); dummy.rotation.set(0, random() * TAU, 0);
    dummy.scale.setScalar(0.08 + random() * 0.06); dummy.updateMatrix();
    leaves.setMatrixAt(i, dummy.matrix);
    leaves.setColorAt(i, new THREE.Color(palette[i % palette.length]).multiplyScalar(0.8 + random() * 0.3));
    drift.set([random() * TAU, 0.08 + random() * 0.12, (random() > 0.5 ? 1 : -1) * (0.012 + random() * 0.01), random() * TAU], i * 4);
  }
  geometry.setAttribute('aDrift', new THREE.InstancedBufferAttribute(drift, 4));
  leaves.receiveShadow = true; leaves.renderOrder = 2; leaves.computeBoundingSphere();
  return leaves;
}
