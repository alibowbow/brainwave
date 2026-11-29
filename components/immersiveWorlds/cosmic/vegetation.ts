import * as THREE from 'three';
import { noise3, fbm3, seeded } from '../shared/render/noise';

/*
 * Code-only vegetation for the cosmic garden (original implementation):
 *  - grass carpets: thousands of tapered, curved blades that follow a height
 *    function, with darker roots, sun-bleached tips and a rim fringe that
 *    spills over an edge and breaks the silhouette,
 *  - leaf clusters (shrubs, tree crowns, vines) built from small cupped
 *    leaves whose shading normals blend toward the clump's sphere, so a crown
 *    reads as a soft volume instead of scattered cards,
 *  - hanging strands (roots and vines) as thin tubes that sway from their
 *    attachment point.
 * Everything is geometry with vertex colours: no textures, no canvas, so it
 * builds in Node tests too. One shared material set animates every piece:
 * `aSway` = (sway in metres at full wind, phase), `aThin` = how much key light
 * passes through. The garden's bioluminescent flowers light nearby grass and
 * stone through `GLOW_LIGHTS`.
 */

export const MAX_GLOW_LIGHTS = 8;

/** GLSL: soft local light from glowing plants, as albedo-weighted irradiance. */
export const GLOW_LIGHTS = /* glsl */ `
uniform vec4 uGlowPos[${MAX_GLOW_LIGHTS}];
uniform vec3 uGlowColor[${MAX_GLOW_LIGHTS}];
uniform float uGlowTime;
vec3 cosmicGlowIrradiance(vec3 p, vec3 n) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX_GLOW_LIGHTS}; i++) {
    vec4 g = uGlowPos[i];
    if (g.w <= 0.0) continue;
    vec3 d = g.xyz - p;
    float r2 = dot(d, d);
    // Smooth inverse-square with a soft core, cut off well before it tiles.
    float fall = g.w / (r2 + .06) * (1.0 - smoothstep(g.w * 3.0, g.w * 5.5, r2));
    float facing = .30 + .70 * max(dot(n, d * inversesqrt(max(r2, 1e-4))), 0.0);
    sum += uGlowColor[i] * fall * facing;
  }
  return sum;
}
`;

export interface GlowLights {
  uniforms: { uGlowPos: { value: THREE.Vector4[] }; uGlowColor: { value: THREE.Color[] }; uGlowTime: { value: number } };
}

export function createGlowLights(): GlowLights {
  return {
    uniforms: {
      uGlowPos: { value: Array.from({ length: MAX_GLOW_LIGHTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uGlowColor: { value: Array.from({ length: MAX_GLOW_LIGHTS }, () => new THREE.Color(0, 0, 0)) },
      uGlowTime: { value: 0 },
    },
  };
}

/**
 * Adds the glow-light irradiance to a material that already exposes a world
 * position varying. `lichen` (GLSL float expression) marks where faint
 * luminous lichen specks may grow, e.g. on moss.
 */
export function addGlowLighting<T extends THREE.Material>(material: T, glow: GlowLights, worldVarying: string, key: string, lichen?: string): T {
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, glow.uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${GLOW_LIGHTS}\nvoid main() {`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec3 glowNormal = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  totalEmissiveRadiance += diffuseColor.rgb * cosmicGlowIrradiance(${worldVarying}, glowNormal);
  ${lichen ? `{
    vec3 lp = ${worldVarying} * 9.0;
    float speck = smoothstep(.70, .86, bwNoise(lp)) * smoothstep(.1, .5, bwNoise(lp * .23 + 4.0));
    float breathe = .6 + .4 * sin(uGlowTime * .37 + dot(floor(lp * .5), vec3(1.7, 3.1, 2.3)));
    totalEmissiveRadiance += vec3(.16, .95, .78) * speck * (${lichen}) * breathe * 1.4;
  }` : ''}
}`);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|cosmic-glow-v1|${key}`;
  return material;
}

/** A growing geometry with the vegetation attributes. */
export class VegetationBuffer {
  positions: number[] = [];
  normals: number[] = [];
  colors: number[] = [];
  sway: number[] = [];
  thin: number[] = [];
  indices: number[] = [];
  /** Optional bioluminescence per vertex: (strength, hue, pulse phase). */
  glow: number[] | null = null;
  glowState: [number, number, number] = [0, 0, 0];

  vertex(p: THREE.Vector3, n: THREE.Vector3, c: THREE.Color, sway: number, phase: number, thin: number) {
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    this.colors.push(c.r, c.g, c.b);
    this.sway.push(sway, phase);
    this.thin.push(thin);
    if (this.glow) this.glow.push(this.glowState[0], this.glowState[1], this.glowState[2]);
    return this.positions.length / 3 - 1;
  }

  get triangles() { return this.indices.length / 3; }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute('aSway', new THREE.Float32BufferAttribute(this.sway, 2));
    g.setAttribute('aThin', new THREE.Float32BufferAttribute(this.thin, 1));
    if (this.glow) g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.glow, 3));
    g.setIndex(this.indices);
    g.computeBoundingSphere();
    if (g.boundingSphere) g.boundingSphere.radius += .2;
    return g;
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3(), tmpN = new THREE.Vector3();

/** One grass sample written by a sampler (no allocation per blade). */
export interface GrassSample {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  /** Optional thinning (0..1) and dryness (0..1). */
  density: number;
  dry: number;
}

export interface GrassOptions {
  seed: number;
  count: number;
  /** Writes a ground point for (u, v) in [0,1)² into `out`, or returns false to reject it. */
  sample(u: number, v: number, out: GrassSample): boolean;
  height: [number, number];
  width: [number, number];
  /** Sway at the tip in metres. */
  sway: number;
  palette?: { root: THREE.Color; mid: THREE.Color; tip: THREE.Color; dry: THREE.Color };
  /** Direction blades flop toward (unit, or null for their own facing). */
  lean?: (x: number, y: number, z: number, out: THREE.Vector3) => boolean;
}

const DEFAULT_GRASS = {
  root: new THREE.Color(.020, .034, .016),
  mid: new THREE.Color(.075, .135, .040),
  tip: new THREE.Color(.20, .27, .085),
  dry: new THREE.Color(.30, .26, .12),
};

/**
 * A field of grass drawn as one instanced 5-vertex blade (three triangles):
 * the CPU only chooses where each blade stands and how it is shaped; the
 * vertex shader builds the curved, tapered blade, its colour ramp and sway.
 */
export class GrassField {
  /** Per blade: position + yaw, shape, bend + sway, ground normal, root/mid/tip colours. */
  data = new Float32Array(0);
  count = 0;
  static readonly STRIDE = 24;
  get triangles() { return this.count * 3; }

  reserve(extra: number) {
    const need = (this.count + extra) * GrassField.STRIDE;
    if (need <= this.data.length) return;
    const grown = new Float32Array(Math.max(need, this.data.length * 2));
    grown.set(this.data.subarray(0, this.count * GrassField.STRIDE));
    this.data = grown;
  }

  geometry(): THREE.InstancedBufferGeometry {
    const g = new THREE.InstancedBufferGeometry();
    // Template: (offset across the blade, height fraction).
    g.setAttribute('position', new THREE.Float32BufferAttribute([-.5, 0, 0, .5, 0, 0, -.36, .5, 0, .36, .5, 0, 0, 1, 0], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    g.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    // One interleaved buffer, sized exactly: a single upload per field.
    const buffer = new THREE.InstancedInterleavedBuffer(this.data.slice(0, this.count * GrassField.STRIDE), GrassField.STRIDE, 1);
    const at = (name: string, size: number, offset: number) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, offset));
    at('iPos', 4, 0); at('iShape', 4, 4); at('iBend', 4, 8);
    at('iGround', 3, 12); at('iRoot', 3, 15); at('iMid', 3, 18); at('iTip', 3, 21);
    g.instanceCount = this.count;
    // Bounds of the blades themselves (the template alone would be culled).
    const box = new THREE.Box3();
    for (let i = 0; i < this.count; i++) {
      const k = i * GrassField.STRIDE;
      box.expandByPoint(tmpA.set(this.data[k], this.data[k + 1], this.data[k + 2]));
    }
    if (this.count) { g.boundingBox = box.clone().expandByScalar(.8); g.boundingSphere = box.getBoundingSphere(new THREE.Sphere()); g.boundingSphere.radius += .8; }
    else { g.boundingBox = new THREE.Box3(); g.boundingSphere = new THREE.Sphere(); }
    return g;
  }
}

const grassSample: GrassSample = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, density: 1, dry: 0 };
const grassLean = new THREE.Vector3();

/** Places up to `count` blades (rejection sampling) and returns how many stood. */
export function addGrass(field: GrassField, o: GrassOptions) {
  const random = seeded(o.seed);
  const palette = o.palette ?? DEFAULT_GRASS;
  const { root, mid, tip, dry: dryColor } = palette;
  const hit = grassSample;
  field.reserve(o.count);
  const stride = GrassField.STRIDE;
  let placed = 0;
  for (let attempt = 0; attempt < o.count * 3 && placed < o.count; attempt++) {
    hit.density = 1; hit.dry = 0;
    if (!o.sample(random(), random(), hit)) continue;
    if (hit.density < 1 && random() > hit.density) continue;
    placed++;
    const h = (o.height[0] + (o.height[1] - o.height[0]) * Math.pow(random(), 1.4)) * (.65 + .35 * hit.density);
    const w = o.width[0] + (o.width[1] - o.width[0]) * random();
    const yaw = random() * Math.PI * 2;
    const bendAmount = .18 + random() * .45;
    let bx = Math.cos(yaw), by = 0, bz = Math.sin(yaw);
    if (o.lean && o.lean(hit.x, hit.y, hit.z, grassLean)) {
      const k = .55 + random() * .4;
      bx = grassLean.x * k; by = grassLean.y * k; bz = grassLean.z * k;
    }
    const scale = bendAmount * h;
    const phase = random() * Math.PI * 2 + hit.x * .7 + hit.z * .4;
    const dry = Math.min(1, Math.max(0, hit.dry + (random() - .5) * .3));
    const tint = .8 + random() * .4;
    const d = field.data, k = field.count * stride;
    d[k] = hit.x; d[k + 1] = hit.y; d[k + 2] = hit.z; d[k + 3] = yaw;
    d[k + 4] = h; d[k + 5] = w; d[k + 6] = bendAmount; d[k + 7] = phase;
    d[k + 8] = bx * scale; d[k + 9] = by * scale; d[k + 10] = bz * scale; d[k + 11] = o.sway;
    d[k + 12] = hit.nx; d[k + 13] = hit.ny; d[k + 14] = hit.nz;
    // Colour at the root, middle and tip (the shader interpolates between them).
    const d0 = dry * .3, d1 = dry * .65;
    d[k + 15] = (root.r + (dryColor.r - root.r) * d0) * tint;
    d[k + 16] = (root.g + (dryColor.g - root.g) * d0) * tint;
    d[k + 17] = (root.b + (dryColor.b - root.b) * d0) * tint;
    const mr = root.r + (mid.r - root.r) * .8, mg = root.g + (mid.g - root.g) * .8, mb = root.b + (mid.b - root.b) * .8;
    d[k + 18] = (mr + (dryColor.r - mr) * d1) * tint;
    d[k + 19] = (mg + (dryColor.g - mg) * d1) * tint;
    d[k + 20] = (mb + (dryColor.b - mb) * d1) * tint;
    d[k + 21] = (tip.r + (dryColor.r - tip.r) * dry) * tint;
    d[k + 22] = (tip.g + (dryColor.g - tip.g) * dry) * tint;
    d[k + 23] = (tip.b + (dryColor.b - tip.b) * dry) * tint;
    field.count++;
  }
  return placed;
}

export interface LeafClusterOptions {
  seed: number;
  centre: THREE.Vector3;
  radius: THREE.Vector3;
  leaves: number;
  size: [number, number];
  /** Shading normals bend this far toward the crown sphere (0..1). */
  crown?: number;
  base: THREE.Color;
  light: THREE.Color;
  sway: number;
  /** Flatten the bottom of the clump (0 round, 1 flat). */
  flat?: number;
  /** Fraction of leaves drawn from a warm or silvery accent colour. */
  accent?: { color: THREE.Color; amount: number };
  /** Two-triangle leaves for distant crowns. */
  quad?: boolean;
}

const lp = new THREE.Vector3(), lOut = new THREE.Vector3(), lAxis = new THREE.Vector3(), lAcross = new THREE.Vector3(), lFace = new THREE.Vector3();
const lShade = new THREE.Vector3(), lTip = new THREE.Vector3(), lMid = new THREE.Vector3(), lLeft = new THREE.Vector3(), lRight = new THREE.Vector3();
const lTipColor = new THREE.Color();

/** A soft clump of small cupped leaves (four triangles each, two when `quad`). */
export function addLeafCluster(buffer: VegetationBuffer, o: LeafClusterOptions) {
  const random = seeded(o.seed);
  const color = new THREE.Color();
  const crown = o.crown ?? .7;
  for (let i = 0; i < o.leaves; i++) {
    // Points biased toward the surface of the ellipsoid, not its hidden core.
    const u = random() * 2 - 1, a = random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
    let dx = r * Math.cos(a), dy = u;
    const dz = r * Math.sin(a);
    if (o.flat && dy < 0) dy *= 1 - o.flat;
    const depth = .62 + .38 * Math.pow(random(), .45);
    lp.set(dx * o.radius.x, dy * o.radius.y, dz * o.radius.z).multiplyScalar(depth).add(o.centre);
    lOut.set(dx / o.radius.x, dy / o.radius.y, dz / o.radius.z).normalize();
    const size = o.size[0] + (o.size[1] - o.size[0]) * random();
    // Leaf axis points outward and droops; its face tilts toward the sky.
    lAxis.copy(lOut).multiplyScalar(.7).add(lShade.set((random() - .5) * .8, -.25 - random() * .3, (random() - .5) * .8)).normalize();
    lAcross.crossVectors(lAxis, UP);
    if (lAcross.lengthSq() < 1e-4) lAcross.set(1, 0, 0);
    lAcross.normalize();
    lFace.crossVectors(lAcross, lAxis).normalize();
    if (lFace.y < 0) lFace.negate();
    lShade.copy(lFace).lerp(lOut, crown).normalize();
    // Light from the crown interior is occluded: darker leaves inside.
    const occlusion = .45 + .55 * Math.pow(depth, 2.2) * (.75 + .25 * Math.max(0, dy));
    color.copy(o.base).lerp(o.light, random() * .6 + Math.max(0, dy) * .3);
    if (o.accent && random() < o.accent.amount) color.lerp(o.accent.color, .55 + random() * .3);
    color.multiplyScalar(occlusion);
    lTipColor.copy(color).multiplyScalar(1.08);
    const phase = random() * Math.PI * 2;
    const sway = o.sway * (.4 + .6 * depth);
    lTip.copy(lp).addScaledVector(lAxis, size);
    lMid.copy(lp).addScaledVector(lAxis, size * .45).addScaledVector(lFace, size * .08);
    lLeft.copy(lMid).addScaledVector(lAcross, -size * .32).addScaledVector(lFace, -size * .06);
    lRight.copy(lMid).addScaledVector(lAcross, size * .32).addScaledVector(lFace, -size * .06);
    const i0 = buffer.vertex(lp, lShade, color, sway * .7, phase, .6);
    const i1 = buffer.vertex(lLeft, lShade, color, sway, phase, .9);
    const i2 = buffer.vertex(lRight, lShade, color, sway, phase, .9);
    if (o.quad) {
      const i4 = buffer.vertex(lTip, lShade, lTipColor, sway * 1.1, phase, 1);
      buffer.indices.push(i0, i1, i2, i1, i4, i2);
      continue;
    }
    const i3 = buffer.vertex(lMid, lShade, color, sway, phase, .8);
    const i4 = buffer.vertex(lTip, lShade, lTipColor, sway * 1.1, phase, 1);
    buffer.indices.push(i0, i1, i3, i0, i3, i2, i1, i4, i3, i3, i4, i2);
  }
}

export interface StrandOptions {
  points: THREE.Vector3[];
  radius: [number, number];
  sides: number;
  segments: number;
  color: (t: number, out: THREE.Color) => THREE.Color;
  /** Sway in metres at the free end; grows with the square of the hanging length. */
  sway: number;
  phase: number;
  thin?: number;
}

/**
 * A thin tapered tube along a curve: roots, vines, stems. Uniform curve
 * parameter (no arc-length table) and frames carried along by Gram-Schmidt:
 * these strands are thin and short, and start-up time matters.
 */
const tmpT = new THREE.Vector3(), tmpU = new THREE.Vector3(), tmpB2 = new THREE.Vector3();
export function addStrand(buffer: VegetationBuffer, o: StrandOptions) {
  const curve = new THREE.CatmullRomCurve3(o.points);
  const base = buffer.positions.length / 3;
  const color = new THREE.Color();
  const centres: THREE.Vector3[] = [];
  for (let row = 0; row <= o.segments; row++) centres.push(curve.getPoint(row / o.segments));
  const frameNormal = new THREE.Vector3();
  for (let row = 0; row <= o.segments; row++) {
    const t = row / o.segments;
    const centre = centres[row];
    tmpT.subVectors(centres[Math.min(o.segments, row + 1)], centres[Math.max(0, row - 1)]).normalize();
    if (row === 0) {
      frameNormal.set(0, 1, 0);
      if (Math.abs(tmpT.y) > .9) frameNormal.set(1, 0, 0);
    }
    frameNormal.addScaledVector(tmpT, -frameNormal.dot(tmpT)).normalize();
    tmpB2.crossVectors(tmpT, frameNormal);
    const radius = THREE.MathUtils.lerp(o.radius[0], o.radius[1], t);
    o.color(t, color);
    for (let side = 0; side < o.sides; side++) {
      const angle = side / o.sides * Math.PI * 2;
      const normal = tmpU.copy(frameNormal).multiplyScalar(Math.cos(angle)).addScaledVector(tmpB2, Math.sin(angle));
      const p = tmpC.copy(centre).addScaledVector(normal, radius);
      buffer.vertex(p, normal, color, o.sway * t * t, o.phase, o.thin ?? .15);
    }
  }
  for (let row = 0; row < o.segments; row++) {
    for (let side = 0; side < o.sides; side++) {
      const a = base + row * o.sides + side, b = base + row * o.sides + (side + 1) % o.sides;
      const c = a + o.sides, d = b + o.sides;
      buffer.indices.push(a, c, b, b, c, d);
    }
  }
  return { curve, centres };
}

/** Point and tangent along strand centres sampled at uniform parameter (no curve queries). */
function alongStrand(centres: THREE.Vector3[], t: number, point: THREE.Vector3, tangent: THREE.Vector3) {
  const f = Math.min(.9999, Math.max(0, t)) * (centres.length - 1), i = Math.floor(f), k = f - i;
  point.copy(centres[i]).lerp(centres[i + 1], k);
  tangent.subVectors(centres[i + 1], centres[i]).normalize();
}

/** A hanging vine: a strand with small paired leaves along its lower length. */
export function addVine(buffer: VegetationBuffer, o: { seed: number; start: THREE.Vector3; outward: THREE.Vector3; length: number; leafSize: number; leafColor: THREE.Color; stemColor: THREE.Color; sway: number; wallDistance?: (y: number) => number }) {
  const random = seeded(o.seed);
  const points: THREE.Vector3[] = [];
  const steps = 8;
  const phase = random() * Math.PI * 2;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = o.start.clone().addScaledVector(o.outward, .06 + .18 * Math.sin(t * Math.PI * .5) + (o.wallDistance?.(t) ?? 0));
    p.y -= t * o.length;
    p.x += noise3(o.seed * 1.3, t * 2.2, 0) * .14 * t;
    p.z += noise3(0, t * 2.2, o.seed * 1.7) * .14 * t;
    points.push(p);
  }
  const { centres } = addStrand(buffer, {
    points, radius: [.012, .006], sides: 3, segments: 10, sway: o.sway, phase,
    color: (t, out) => out.copy(o.stemColor).multiplyScalar(.8 + .3 * t),
  });
  const color = new THREE.Color();
  const count = Math.round(o.length / (o.leafSize * .9));
  for (let i = 0; i < count; i++) {
    const t = .08 + .92 * i / count;
    alongStrand(centres, t, lp, lAxis);
    const yaw = random() * Math.PI * 2;
    const dir = lOut.set(Math.cos(yaw), -.35 - random() * .4, Math.sin(yaw)).addScaledVector(o.outward, .8).normalize();
    const across = lAcross.crossVectors(dir, lAxis).normalize();
    const face = lFace.crossVectors(across, dir).normalize();
    if (face.dot(o.outward) < 0) face.negate();
    const size = o.leafSize * (.7 + random() * .6) * (1 - .35 * t);
    color.copy(o.leafColor).multiplyScalar(.75 + random() * .45);
    const sway = o.sway * t * t;
    lTip.copy(lp).addScaledVector(dir, size);
    lMid.copy(lp).addScaledVector(dir, size * .5);
    const i0 = buffer.vertex(lp, face, color, sway, phase, .7);
    const i1 = buffer.vertex(lLeft.copy(lMid).addScaledVector(across, -size * .3), face, color, sway, phase, .9);
    const i2 = buffer.vertex(lRight.copy(lMid).addScaledVector(across, size * .3), face, color, sway, phase, .9);
    const i3 = buffer.vertex(lTip, face, color, sway, phase, 1);
    buffer.indices.push(i0, i1, i2, i1, i3, i2);
  }
}

/** Linear colours of the garden's bioluminescence, by hue index. */
export const GLOW_HUES = [
  new THREE.Color(.16, .95, .78), // sea-glass teal
  new THREE.Color(.46, .42, 1.0), // violet-blue
  new THREE.Color(1.0, .60, .24), // ember amber
  new THREE.Color(.42, 1.0, .40), // spring green
];

/** The shared slow pulse (CPU twin of the shader), 0..1. */
export function glowPulse(time: number, phase: number) {
  return (.58 + .42 * Math.sin(time * .42 + phase)) * (.86 + .14 * Math.sin(time * .13 + phase * .37));
}

export interface VegetationMaterials {
  /** Grass, leaves and vines (double-sided, translucent to the key light). */
  foliage: THREE.MeshStandardMaterial;
  /** Instanced grass blades built in the vertex shader (see GrassField). */
  grass: THREE.MeshStandardMaterial;
  /** Roots and bark-like strands (opaque, stiffer). */
  wood: THREE.MeshStandardMaterial;
  /** Bioluminescent flowers, caps and tendrils: foliage shading plus a soft pulsing glow. */
  glow: THREE.MeshStandardMaterial;
  time: { value: number };
  dispose(): void;
}

// Instanced grass: the blade is built from the template's (offset, t) and the
// per-blade attributes; aSway / aThin are derived so the shared wind and
// translucency code below applies unchanged.
const GRASS_VERTEX_DECLARATIONS = /* glsl */ `
attribute vec4 iPos;
attribute vec4 iShape;
attribute vec4 iBend;
attribute vec3 iGround;
attribute vec3 iRoot;
attribute vec3 iMid;
attribute vec3 iTip;
varying vec3 vGrassColor;
`;
const GRASS_BEGIN_NORMAL = /* glsl */ `
float grassT = position.y;
vec3 grassFacing = vec3(cos(iPos.w), 0.0, sin(iPos.w));
vec3 objectNormal = normalize(iGround * .75 + grassFacing * .25);
#ifdef USE_TANGENT
  vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif
`;
const GRASS_BEGIN = /* glsl */ `
vec3 grassSide = normalize(cross(vec3(0.0, 1.0, 0.0), grassFacing));
vec3 transformed = iPos.xyz + iGround * (iShape.x * grassT * (1.0 - .25 * grassT * iShape.z))
  + iBend.xyz * grassT * grassT + grassSide * position.x * iShape.y;
vGrassColor = grassT < .5 ? mix(iRoot, iMid, grassT * 2.0) : mix(iMid, iTip, grassT * 2.0 - 1.0);
vec2 aSway = vec2(iBend.w * grassT * grassT, iShape.w);
float aThin = .2 + .8 * grassT;
`;

/** One vegetation material set for every island and the terrace. */
export function createVegetationMaterials(options: { sun: THREE.Vector3; sunRadiance: THREE.Color; glow: GlowLights }): VegetationMaterials {
  const time = { value: 0 };
  const sunDir = { value: options.sun.clone() };
  const sunColor = { value: new THREE.Vector3(options.sunRadiance.r, options.sunRadiance.g, options.sunRadiance.b) };
  const make = (kind: 'foliage' | 'wood' | 'glow' | 'grass') => {
    const thinSheet = kind !== 'wood';
    const material = new THREE.MeshStandardMaterial({
      vertexColors: kind !== 'grass', roughness: kind === 'wood' ? .92 : kind === 'glow' ? .5 : .74, metalness: 0,
      side: thinSheet ? THREE.DoubleSide : THREE.FrontSide,
    });
    material.name = `Cosmic vegetation ${kind}`;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { uVegTime: time, uVegSun: sunDir, uVegSunColor: sunColor }, options.glow.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
${kind === 'grass' ? '' : 'attribute vec2 aSway;\nattribute float aThin;'}
uniform float uVegTime;
varying float vVegThin;
varying vec3 vVegWorld;
${kind === 'glow' ? 'attribute vec3 aGlow;\nvarying vec3 vVegGlow;' : ''}
${kind === 'grass' ? GRASS_VERTEX_DECLARATIONS : ''}`)
        .replace('#include <beginnormal_vertex>', kind === 'grass' ? GRASS_BEGIN_NORMAL : '#include <beginnormal_vertex>')
        .replace('#include <begin_vertex>', `${kind === 'grass' ? GRASS_BEGIN : '#include <begin_vertex>'}
{
  vec3 anchor = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 w = (modelMatrix * vec4(transformed, 1.0)).xyz;
  // Slow, unsynchronised breeze: a travelling swell plus a gentle flutter.
  float swell = sin(uVegTime * .55 + w.x * .31 + w.z * .23 + aSway.y) * .65 + sin(uVegTime * .23 + anchor.x * .7 + aSway.y * .5) * .35;
  float flutter = sin(uVegTime * 1.7 + aSway.y * 3.1 + w.y * 2.0) * .18;
  transformed.x += (swell + flutter) * aSway.x;
  transformed.z += (cos(uVegTime * .41 + w.z * .27 + aSway.y * 1.3) * .5 + flutter * .5) * aSway.x;
  vVegThin = aThin;
  ${kind === 'glow' ? 'vVegGlow = aGlow;' : ''}
}`)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
vVegWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform vec3 uVegSun;
uniform vec3 uVegSunColor;
uniform float uVegTime;
varying float vVegThin;
varying vec3 vVegWorld;
${kind === 'grass' ? 'varying vec3 vGrassColor;' : ''}
${kind === 'glow' ? `varying vec3 vVegGlow;
const vec3 GLOW_HUE[4] = vec3[4](${GLOW_HUES.map(c => `vec3(${c.r.toFixed(3)}, ${c.g.toFixed(3)}, ${c.b.toFixed(3)})`).join(', ')});` : ''}
${GLOW_LIGHTS}`)
        .replace('#include <color_fragment>', kind === 'grass' ? '#include <color_fragment>\ndiffuseColor.rgb *= vGrassColor;' : '#include <color_fragment>')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec3 glowNormal = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  totalEmissiveRadiance += diffuseColor.rgb * cosmicGlowIrradiance(vVegWorld, glowNormal);
}`)
        .replace('#include <emissivemap_fragment>', kind === 'glow' ? `#include <emissivemap_fragment>
{
  // A slow, soft pulse per plant (period ~15 s); never a flash.
  float pulse = (.58 + .42 * sin(uVegTime * .42 + vVegGlow.z)) * (.86 + .14 * sin(uVegTime * .13 + vVegGlow.z * .37));
  vec3 hue = GLOW_HUE[int(clamp(vVegGlow.y, 0.0, 3.0) + .5)];
  totalEmissiveRadiance += hue * vVegGlow.x * pulse;
}` : '#include <emissivemap_fragment>')
        .replace('#include <opaque_fragment>', kind !== 'wood' ? `
{
  // Thin blades and leaves pass key light: strongest when lit from behind and
  // when the viewer looks toward the star through them.
  vec3 key = normalize((viewMatrix * vec4(uVegSun, 0.0)).xyz);
  vec3 toEye = normalize(vViewPosition);
  float behind = clamp(dot(-normal, key), 0.0, 1.0);
  float through = pow(clamp(dot(-toEye, key), 0.0, 1.0), 4.0);
  vec3 transmit = diffuseColor.rgb * vec3(1.25, 1.35, .55) + vec3(.004, .007, 0.0);
  outgoingLight += transmit * uVegSunColor * vVegThin * (behind * .22 + through * .65);
}
#include <opaque_fragment>` : '#include <opaque_fragment>');
    };
    material.customProgramCacheKey = () => `cosmic-vegetation-v1-${kind}`;
    return material;
  };
  const foliage = make('foliage'), wood = make('wood'), glow = make('glow'), grass = make('grass');
  return { foliage, wood, glow, grass, time, dispose() { foliage.dispose(); wood.dispose(); glow.dispose(); grass.dispose(); } };
}

/** Deterministic helpers shared by island and terrace planting. */
export function islandNoise(x: number, z: number, seed: number) {
  return fbm3(x * .45 + seed, 2.3, z * .45 - seed, 3);
}
