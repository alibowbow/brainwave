import * as THREE from 'three';
import { seeded } from '../../shared/render/noise';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { applyFoliageShading, type FoliageWind } from '../../shared/render/foliageShading';

/*
 * Rain-soaked foliage for the shelters' gardens and fields, built on the shared
 * tree and foliage modules: leaf-cluster cards cut from code-drawn atlases, a
 * water film (clearcoat) that mirrors the overcast in the radiance probe, slow
 * coherent sway, and dense clipped shrubs made of the same cards on an
 * ellipsoid. Original implementation.
 */

export interface WetLeafOptions {
  key: string;
  map: THREE.Texture;
  wind: FoliageWind | null;
  /** Light passing through thin leaves toward the bright sky. */
  translucency?: { tint: THREE.ColorRepresentation; back: number; forward: number };
  /** Roughness of the leaf surface under its water film. */
  roughness?: number;
  /** Strength of the water film (clearcoat). */
  film?: number;
}

/** Cut-out leaf cards with a glossy water film. */
export function wetLeafMaterial(options: WetLeafOptions) {
  const material = new THREE.MeshPhysicalMaterial({
    map: options.map, vertexColors: true, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true,
    roughness: options.roughness ?? 0.42, clearcoat: options.film ?? 0.55, clearcoatRoughness: 0.14,
  });
  return applyFoliageShading(material, {
    key: options.key, wind: options.wind, sharedNormals: true, coverage: true,
    translucency: options.translucency ?? { tint: '#cfe89a', back: 0.3, forward: 0.4 },
  });
}

/**
 * A clipped shrub (azalea, box): leaf cards facing out of an ellipsoid, with
 * normals from the ellipsoid so the mound shades as one soft volume, darker in
 * its core and underside. Same attributes as treeGeometry leaves (`aWind`,
 * `aWindPhase`), so one material serves trees and shrubs.
 */
export function shrubGeometry(seed: number, centre: THREE.Vector3, radii: THREE.Vector3, cards: number, size: number, columns = 2) {
  const random = seeded(seed * 4099 + 7);
  const range = (a: number, b: number) => a + random() * (b - a);
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], colors: number[] = [], wind: number[] = [], phases: number[] = [], indices: number[] = [];
  const phase = random() * Math.PI * 2;
  const n = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(), right = new THREE.Vector3(), corner = new THREE.Vector3(), normal = new THREE.Vector3();
  for (let c = 0; c < cards; c++) {
    // Cards cover the upper shell more than the shaded underside.
    n.set(range(-1, 1), Math.pow(random(), 0.7) * 1.15 - 0.2, range(-1, 1)).normalize();
    const depth = Math.pow(random(), 0.45);
    p.set(n.x * radii.x, n.y * radii.y, n.z * radii.z).multiplyScalar(0.55 + 0.45 * depth).add(centre);
    up.copy(n).multiplyScalar(0.6).add(new THREE.Vector3(range(-0.5, 0.5), 0.5, range(-0.5, 0.5))).normalize();
    right.crossVectors(up, n).normalize();
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    const face = new THREE.Vector3().crossVectors(right, up).normalize();
    const s = size * range(0.7, 1.25);
    const tint = range(0.85, 1.12);
    const column = Math.floor(random() * columns);
    const base = positions.length / 3;
    for (let row = 0; row <= 1; row++) for (let col = 0; col <= 1; col++) {
      const u = col, w = row;
      corner.copy(p).addScaledVector(right, (u - 0.5) * s).addScaledVector(up, (w - 0.15) * s).addScaledVector(face, -w * s * 0.1);
      positions.push(corner.x, corner.y, corner.z);
      normal.copy(corner).sub(centre).divide(radii).normalize();
      normals.push(normal.x, normal.y, normal.z);
      uvs.push((column + u) / columns, w);
      const radial = Math.min(1.2, corner.clone().sub(centre).divide(radii).length());
      const ao = THREE.MathUtils.lerp(0.32, 1, THREE.MathUtils.smoothstep(radial, 0.35, 1)) * (0.7 + 0.3 * THREE.MathUtils.clamp(normal.y * 0.5 + 0.5, 0, 1)) * tint;
      colors.push(ao, ao, ao);
      const height = Math.max(0, corner.y - (centre.y - radii.y)) / (2 * radii.y);
      wind.push(0.15 * height * height, 0.15 * height, 0.3 + 0.7 * w);
      phases.push(phase, phase + c * 0.37);
    }
    indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aWind', new THREE.Float32BufferAttribute(wind, 3));
  geometry.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(phases, 2));
  geometry.setIndex(indices);
  return geometry;
}

export interface SprayCard {
  /** Where the spray leaves its branch. */
  base: THREE.Vector3;
  /** Direction the spray grows (it droops further under its own weight). */
  along: THREE.Vector3;
  length: number;
  width: number;
  /** Downward bend at the tip, metres. */
  droop: number;
  /** Baked occlusion (0 dark core .. 1 open). */
  shade: number;
  /** Sway weight at the tip and phase. */
  sway: number;
  phase: number;
}

/**
 * Hanging sprays (cedar, hemlock) as bent cut-out cards: a tall atlas laid along
 * the spray, arching down toward its tip, with the treeGeometry leaf attributes.
 */
export function sprayGeometry(cards: SprayCard[]) {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], colors: number[] = [], wind: number[] = [], phases: number[] = [], indices: number[] = [];
  const side = new THREE.Vector3(), normal = new THREE.Vector3(), point = new THREE.Vector3(), down = new THREE.Vector3(0, -1, 0);
  const ROWS = 3;
  for (const card of cards) {
    const along = card.along.clone().normalize();
    side.crossVectors(along, down);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.normalize();
    // Sprays hang flattish, facing up and a little outward.
    normal.crossVectors(side, along).normalize();
    if (normal.y < 0) normal.negate();
    const base = positions.length / 3;
    for (let row = 0; row <= ROWS; row++) {
      const t = row / ROWS;
      for (let col = 0; col <= 1; col++) {
        const u = col - 0.5;
        point.copy(card.base).addScaledVector(along, t * card.length).addScaledVector(side, u * card.width * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, t + 0.15))));
        point.y -= card.droop * t * t;
        point.addScaledVector(normal, -Math.abs(u) * card.width * 0.25);
        positions.push(point.x, point.y, point.z);
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(col, t);
        const ao = card.shade * (0.75 + 0.25 * t);
        colors.push(ao, ao, ao);
        wind.push(0.02 * t, card.sway * t * t, 0.3 + 0.7 * t);
        phases.push(card.phase, card.phase * 1.7 + row);
      }
    }
    for (let row = 0; row < ROWS; row++) {
      const a = base + row * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aWind', new THREE.Float32BufferAttribute(wind, 3));
  geometry.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(phases, 2));
  geometry.setIndex(indices);
  return geometry;
}

/**
 * A tuft of arching, folded blades (mondo grass, sedge) in unit height: blades
 * lean out and fall back over, darker at the base. Template for instancing.
 */
export function tuftGeometry(seed: number, blades = 10, rows = 4, arch = 0.6) {
  const random = seeded(seed * 613 + 5);
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  for (let b = 0; b < blades; b++) {
    const dir = b / blades * Math.PI * 2 + random() * 0.6;
    const lean = 0.2 + random() * arch, h = 0.55 + random() * 0.45, w = 0.025 + random() * 0.02;
    const start = positions.length / 3;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      // Rises, then arches over and droops at the tip.
      const out = lean * t * t * 1.4, y = h * (t - lean * 0.55 * t * t * t);
      const cx = Math.cos(dir) * out, cz = Math.sin(dir) * out;
      const ww = w * (1 - t * 0.85);
      const fold = ww * 0.45 * Math.sin(Math.PI * t);
      positions.push(cx - Math.sin(dir) * ww, y, cz + Math.cos(dir) * ww, cx + Math.cos(dir) * fold, y + fold, cz + Math.sin(dir) * fold, cx + Math.sin(dir) * ww, y, cz - Math.cos(dir) * ww);
      const shade = 0.35 + 0.65 * Math.pow(t, 0.7);
      colors.push(shade * 0.9, shade * 0.9, shade * 0.9, shade, shade, shade, shade * 0.9, shade * 0.9, shade * 0.9);
      if (j < rows) {
        const k = start + j * 3;
        indices.push(k, k + 1, k + 3, k + 1, k + 4, k + 3, k + 1, k + 2, k + 4, k + 2, k + 5, k + 4);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Drops leaf cards that stand alone at a crown's edge (fewer than `neighbours`
 * other cards within `radius`): seen against the sky they read as stray flecks
 * floating beside the tree. Cards are runs of `verticesPerCard` vertices (9 for
 * treeGeometry cards, 4 for shrub cards); only the index changes.
 */
export function pruneStrayCards(geometry: THREE.BufferGeometry, verticesPerCard: number, radius: number, neighbours = 3, envelope = 0) {
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const index = geometry.getIndex();
  if (!index) return 0;
  const cards = Math.floor(position.count / verticesPerCard);
  const centres = new Float32Array(cards * 3);
  for (let c = 0; c < cards; c++) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < verticesPerCard; k++) { const i = c * verticesPerCard + k; x += position.getX(i); y += position.getY(i); z += position.getZ(i); }
    centres[c * 3] = x / verticesPerCard; centres[c * 3 + 1] = y / verticesPerCard; centres[c * 3 + 2] = z / verticesPerCard;
  }
  const cell = radius;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let c = 0; c < cards; c++) {
    const k = key(centres[c * 3], centres[c * 3 + 1], centres[c * 3 + 2]);
    const list = grid.get(k); if (list) list.push(c); else grid.set(k, [c]);
  }
  const keep = new Uint8Array(cards);
  const r2 = radius * radius;
  for (let c = 0; c < cards; c++) {
    const x = centres[c * 3], y = centres[c * 3 + 1], z = centres[c * 3 + 2];
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell);
    let count = 0;
    for (let dx = -1; dx <= 1 && count < neighbours; dx++) for (let dy = -1; dy <= 1 && count < neighbours; dy++) for (let dz = -1; dz <= 1 && count < neighbours; dz++) {
      for (const o of grid.get(`${gx + dx},${gy + dy},${gz + dz}`) ?? []) {
        if (o === c) continue;
        const ex = centres[o * 3] - x, ey = centres[o * 3 + 1] - y, ez = centres[o * 3 + 2] - z;
        if (ex * ex + ey * ey + ez * ez < r2 && ++count >= neighbours) break;
      }
    }
    keep[c] = count >= neighbours ? 1 : 0;
  }
  // Optionally also drop clusters on twigs that stick out of the crown's main mass:
  // outside an ellipsoid `envelope` times the 80th-percentile spread on each axis.
  if (envelope > 0 && cards > 8) {
    const mean = [0, 0, 0];
    for (let c = 0; c < cards; c++) for (let a = 0; a < 3; a++) mean[a] += centres[c * 3 + a] / cards;
    const spread = [0, 1, 2].map(a => {
      const d = Array.from({ length: cards }, (_, c) => Math.abs(centres[c * 3 + a] - mean[a])).sort((x, y) => x - y);
      return Math.max(radius, d[Math.floor(cards * 0.8)] * envelope);
    });
    for (let c = 0; c < cards; c++) {
      let q = 0;
      for (let a = 0; a < 3; a++) q += ((centres[c * 3 + a] - mean[a]) / spread[a]) ** 2;
      if (q > 1) keep[c] = 0;
    }
  }
  const kept: number[] = [];
  let removed = 0;
  for (let t = 0; t < index.count; t += 3) {
    const c = Math.floor(index.getX(t) / verticesPerCard);
    if (keep[c]) kept.push(index.getX(t), index.getX(t + 1), index.getX(t + 2)); else removed++;
  }
  geometry.setIndex(kept);
  return removed;
}

/** Recolours a leaf geometry's baked occlusion by a tint (per tree or shrub variety). */
export function tintLeaves(geometry: THREE.BufferGeometry, tint: THREE.Color) {
  const color = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!color) return geometry;
  for (let i = 0; i < color.count; i++) color.setXYZ(i, color.getX(i) * tint.r, color.getY(i) * tint.g, color.getZ(i) * tint.b);
  return geometry;
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * A fern clump (sword fern, lady fern) of arching frond cards cut from a frond
 * atlas (stipe at v = 0): each frond rises from the crown, arches out and droops
 * at its tip, its blade turned up to the sky and slightly twisted. Normals blend
 * toward the clump's dome so it shades as one soft volume; the crown is dark.
 * Same leaf attributes as treeGeometry (`aWind`, `aWindPhase`).
 */
export function fernClumpGeometry(seed: number, centre: THREE.Vector3, size: number, fronds: number, options: { rise?: number; spread?: number; width?: number; segments?: number } = {}) {
  const random = seeded(seed * 7919 + 13);
  const range = (a: number, b: number) => a + random() * (b - a);
  const segments = options.segments ?? 6;
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], colors: number[] = [], wind: number[] = [], phases: number[] = [], indices: number[] = [];
  const phase = random() * Math.PI * 2;
  const point = new THREE.Vector3(), tangent = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), normal = new THREE.Vector3(), dome = new THREE.Vector3();
  for (let f = 0; f < fronds; f++) {
    const azimuth = f / fronds * Math.PI * 2 + range(-0.3, 0.3);
    const length = size * range(0.7, 1.15);
    // Some fronds stand up, others arch over and lie low.
    const elevation = range(0.6, 1.2) * (options.rise ?? 1);
    const droop = (options.spread ?? 1) * range(0.8, 1.2);
    const width = length * (options.width ?? 0.26) * range(0.85, 1.1);
    const twist = range(-0.35, 0.35);
    const dir = new THREE.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
    const base = positions.length / 3;
    point.copy(centre);
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      // The frond leaves the crown at `elevation` and gravity bends it over toward the tip.
      const angle = elevation - t * t * (elevation + 0.7) * droop;
      tangent.copy(dir).multiplyScalar(Math.cos(angle)).setY(Math.sin(angle)).normalize();
      if (i > 0) point.addScaledVector(tangent, length / segments);
      side.crossVectors(tangent, UP).normalize();
      side.applyAxisAngle(tangent, twist * t);
      up.crossVectors(side, tangent).normalize();
      if (up.y < 0) up.negate();
      dome.copy(point).sub(centre).setY(Math.max(0.15 * size, point.y - centre.y + 0.25 * size)).normalize();
      normal.copy(up).lerp(dome, 0.55).normalize();
      const shade = (0.35 + 0.65 * Math.pow(t, 0.6)) * range(0.92, 1.06);
      for (const u of [0, 1]) {
        const x = (u - 0.5) * width;
        // Pinnae angle up from the rachis a little: a shallow V across the blade.
        positions.push(point.x + side.x * x, point.y + side.y * x + Math.abs(x) * 0.25, point.z + side.z * x);
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(u, t);
        colors.push(shade, shade, shade);
        wind.push(0.02 * t, 0.12 * t * t, 0.25 + 0.75 * t);
        phases.push(phase, phase + f * 0.61);
      }
    }
    for (let i = 0; i < segments; i++) {
      const a = base + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aWind', new THREE.Float32BufferAttribute(wind, 3));
  geometry.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(phases, 2));
  geometry.setIndex(indices);
  return geometry;
}

/**
 * Soaked cushion moss for instanced cushions: dense, dark and saturated, with a
 * velvet sheen at grazing angles (sheen), fine stems and paler tips at close
 * range that fade before they alias, a darker damp skirt where it meets the
 * ground and beads of water catching the sky. Instance colour tints each cushion.
 */
export function mossMaterial(options: { key: string; color?: THREE.ColorRepresentation; tips?: THREE.ColorRepresentation; sheen?: THREE.ColorRepresentation }) {
  const material = new THREE.MeshPhysicalMaterial({
    color: options.color ?? '#ffffff', roughness: 0.78, sheen: 1, sheenColor: new THREE.Color(options.sheen ?? '#7fa458'), sheenRoughness: 0.42,
    clearcoat: 0.12, clearcoatRoughness: 0.35,
  });
  const tips = new THREE.Color(options.tips ?? '#8ca848');
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMossWorld;\nvarying float vMossH;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
{
  vec4 mw = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  mw = instanceMatrix * mw;
  #endif
  vMossWorld = (modelMatrix * mw).xyz;
  vMossH = position.y;
}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vMossWorld;\nvarying float vMossH;\nfloat mossBump;\n${GLSL_NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 p = vMossWorld;
  float foot = length(fwidth(p));
  float clump = bwFbm3(p * 9.0) * 0.5 + 0.5;
  float stems = bwNoise(p * 70.0) * 0.5 + 0.5;
  stems = mix(0.5, stems, 1.0 - smoothstep(0.004, 0.012, foot));
  // Paler, yellower tips on the tops of the clumps; a damp dark skirt at the base.
  float tip = smoothstep(0.55, 0.85, clump * 0.7 + stems * 0.5) * smoothstep(0.02, 0.2, vMossH);
  diffuseColor.rgb *= 0.6 + 0.55 * clump;
  diffuseColor.rgb = mix(diffuseColor.rgb, ${`vec3(${tips.r.toFixed(4)}, ${tips.g.toFixed(4)}, ${tips.b.toFixed(4)})`} * (0.7 + 0.3 * clump), tip * 0.35);
  diffuseColor.rgb *= mix(0.45, 1.0, smoothstep(-0.03, 0.12, vMossH));
  mossBump = clump * 0.6 + stems * 0.4;
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
  vec2 dh = vec2(dFdx(mossBump), dFdy(mossBump)) * 0.006;
  vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
  float det = dot(dpx, r1);
  normal = normalize(abs(det) * normal - sign(det) * (dh.x * r1 + dh.y * r2));
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor *= 0.85 + 0.3 * mossBump;');
  };
  material.customProgramCacheKey = () => `rain-moss-v1|${options.key}`;
  return material;
}

/**
 * A moss cushion in unit size, for instancing: a low lumpy dome that hugs the
 * ground (its rim dips just below y = 0 so it never floats), built on a polar
 * grid so the silhouette is soft and irregular rather than a sphere.
 */
export function mossCushionGeometry(seed: number, rings = 7, sectors = 20) {
  const random = seeded(seed * 3301 + 1);
  const lumps = Array.from({ length: 5 }, () => ({ a: random() * Math.PI * 2, r: 0.2 + random() * 0.6, h: 0.08 + random() * 0.14, w: 0.25 + random() * 0.25 }));
  const wobble = Array.from({ length: 3 }, () => random() * Math.PI * 2);
  const height = (x: number, z: number, edge: number) => {
    let h = 0.42 * Math.sqrt(Math.max(0, 1 - edge * edge));
    for (const l of lumps) {
      const dx = x - Math.cos(l.a) * l.r, dz = z - Math.sin(l.a) * l.r;
      h += l.h * Math.exp(-(dx * dx + dz * dz) / (l.w * l.w)) * (1 - edge * edge);
    }
    return h - 0.04;
  };
  const positions: number[] = [0, height(0, 0, 0), 0], indices: number[] = [];
  for (let i = 1; i <= rings; i++) {
    const t = i / rings;
    for (let j = 0; j < sectors; j++) {
      const a = j / sectors * Math.PI * 2;
      const rim = 1 + 0.16 * Math.sin(a * 2 + wobble[0]) + 0.08 * Math.sin(a * 3 + wobble[1]) + 0.05 * Math.sin(a * 5 + wobble[2]);
      const x = Math.cos(a) * t * rim, z = Math.sin(a) * t * rim;
      positions.push(x, i === rings ? -0.05 : height(x, z, t), z);
    }
  }
  for (let j = 0; j < sectors; j++) indices.push(0, 1 + (j + 1) % sectors, 1 + j);
  for (let i = 1; i < rings; i++) {
    for (let j = 0; j < sectors; j++) {
      const a = 1 + (i - 1) * sectors + j, b = 1 + (i - 1) * sectors + (j + 1) % sectors;
      const c = a + sectors, d = b + sectors;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
