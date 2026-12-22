import * as THREE from 'three';
import { fbm3, noise3 } from '../../shared/render/noise';
import { glslFloat, patchSurface } from '../../shared/render/interiorSurface';
import { stillSurface, type StillFinish } from './stillRoom';

/*
 * Bedding that is really draped. A sheet of points, held together the way
 * cloth is, falls onto the mattress and the sleeper's legs once while the
 * world loads, so it folds where cloth would, instead of where a formula says.
 */

/** Signed distance to whatever lies under the cloth, and which way is out. */
export type Support = (x: number, y: number, z: number, out: Float64Array) => number;

export interface DrapeOptions {
  /** Points across (u) and along (v). */
  cols: number; rows: number;
  /** Size of the cloth in metres. */
  width: number; length: number;
  /** Where a point of the cloth starts, before it falls. */
  start(u: number, v: number, out: THREE.Vector3): void;
  support: Support;
  /** Distance the middle of the cloth keeps from what it lies on: half its thickness. */
  thick?: number;
  /** How strongly it resists small folds (0..1); a filled quilt bends in broad ones. */
  stiff?: number;
  /** Friction against what it lies on (0..1). */
  grip?: number;
  steps?: number;
}

/** Lets the cloth fall and come to rest. Returns its points, row by row. */
export function drape({ cols, rows, width, length, start, support, thick = .006, stiff = .1, grip = .35, steps = 130 }: DrapeOptions): Float64Array {
  const count = cols * rows, p = new Float64Array(count * 3), q = new Float64Array(count * 3);
  const at = new THREE.Vector3(), out = new Float64Array(3), ex = width / (cols - 1), ez = length / (rows - 1);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const k = j * cols + i; start(i / (cols - 1), j / (rows - 1), at);
    p[k * 3] = q[k * 3] = at.x; p[k * 3 + 1] = q[k * 3 + 1] = at.y; p[k * 3 + 2] = q[k * 3 + 2] = at.z;
  }
  /** Pull every pair (i, j)-(i+di, j+dj) back toward its own length. */
  const hold = (di: number, dj: number, rest: number, stiff: number, onlyShort = false) => {
    const step = (dj * cols + di) * 3;
    for (let j = Math.max(0, -dj); j < rows - Math.max(0, dj); j++) for (let i = Math.max(0, -di); i < cols - Math.max(0, di); i++) {
      const a = (j * cols + i) * 3, b = a + step;
      const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9;
      if (onlyShort && d > rest) continue;
      const c = (d - rest) / d * .5 * stiff;
      p[a] += dx * c; p[a + 1] += dy * c; p[a + 2] += dz * c; p[b] -= dx * c; p[b + 1] -= dy * c; p[b + 2] -= dz * c;
    }
  };
  const diagonal = Math.hypot(ex, ez), dt2 = 1 / 3600;
  for (let step = 0; step < steps; step++) {
    const calm = step > steps * .75 ? .9 : .975;
    for (let k = 0; k < count; k++) {
      const a = k * 3;
      for (let c = 0; c < 3; c++) {
        const now = p[a + c], move = (now - q[a + c]) * calm;
        q[a + c] = now; p[a + c] = now + Math.max(-.02, Math.min(.02, move)) - (c === 1 ? 9.8 : 0) * dt2;
      }
    }
    for (let round = 0; round < 3; round++) {
      hold(1, 0, ex, 1); hold(0, 1, ez, 1); hold(1, 1, diagonal, .55); hold(-1, 1, diagonal, .55);
      hold(2, 0, ex * 2, .3, true); hold(0, 2, ez * 2, .3, true); hold(4, 0, ex * 4, stiff, true); hold(0, 4, ez * 4, stiff, true);
    }
    for (let k = 0; k < count; k++) {
      const a = k * 3, push = thick - support(p[a], p[a + 1], p[a + 2], out);
      if (push > 0) {
        p[a] += out[0] * push; p[a + 1] += out[1] * push; p[a + 2] += out[2] * push;
        // Whatever slid along the surface in this step is mostly taken back, so gathers stay where they fell.
        const x = p[a] - q[a], y = p[a + 1] - q[a + 1], z = p[a + 2] - q[a + 2], up = x * out[0] + y * out[1] + z * out[2];
        p[a] -= (x - up * out[0]) * grip; p[a + 1] -= (y - up * out[1]) * grip; p[a + 2] -= (z - up * out[2]) * grip;
      }
    }
  }
  return p;
}

/** A finer, smooth surface through draped points (uniform cubic B-spline), with uv in metres. */
export function clothSurface(points: Float64Array, cols: number, rows: number, width: number, length: number, fine = 2, lift: number | ((x: number, z: number) => number) = 0) {
  const w = (cols - 1) * fine + 1, h = (rows - 1) * fine + 1, position = new Float32Array(w * h * 3), uv = new Float32Array(w * h * 2);
  const weight = (t: number) => [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6];
  const table = Array.from({ length: fine }, (_, i) => weight(i / fine)), clamp = (n: number, top: number) => n < 0 ? 0 : n > top ? top : n;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = Math.min(rows - 1, Math.floor(y / fine)), i = Math.min(cols - 1, Math.floor(x / fine)), wy = table[y % fine], wx = table[x % fine];
    let a = 0, b = 0, c = 0;
    for (let m = 0; m < 4; m++) for (let n = 0; n < 4; n++) {
      const k = (clamp(j + m - 1, rows - 1) * cols + clamp(i + n - 1, cols - 1)) * 3, f = wy[m] * wx[n];
      a += points[k] * f; b += points[k + 1] * f; c += points[k + 2] * f;
    }
    position.set([a, b, c], (y * w + x) * 3); uv.set([x / (w - 1) * width, y / (h - 1) * length], (y * w + x) * 2);
  }
  const index = new Uint32Array((w - 1) * (h - 1) * 6);
  for (let y = 0, k = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { const a = y * w + x; index.set([a, a + w, a + 1, a + 1, a + w, a + w + 1], k); k += 6; }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3)); geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1)); geometry.computeVertexNormals();
  if (lift) {
    const n = geometry.attributes.normal;
    for (let i = 0; i < n.count; i++) {
      const by = typeof lift === 'number' ? lift : lift(uv[i * 2], uv[i * 2 + 1]);
      for (let c = 0; c < 3; c++) position[i * 3 + c] += n.getComponent(i, c) * by;
    }
    if (typeof lift !== 'number') geometry.computeVertexNormals();
  }
  return geometry;
}

export interface LinenOptions extends StillFinish {
  key: string;
  /** Height of the crumpled creases in metres; washed linen about 0.004. */
  crumple?: number;
  /** Creases per metre. */
  creases?: number;
  /** Threads per metre. */
  threads?: number;
  /** Irregular thick threads (0..1). */
  slub?: number;
  /** GLSL expression in metres, added to the relief; may use `lnUv` and what `pattern` declares. */
  relief?: string;
  /** Extra GLSL that may change `lnColour` from `vSurfaceUv` (metres). */
  pattern?: string;
  side?: THREE.Side;
}

/** Washed linen: crumpled creases, irregular threads and a weave that fades before it can shimmer. */
export function linen(color: THREE.ColorRepresentation, { key, crumple = .004, creases = 7, threads = 1100, slub = .5, pattern = '', relief = '0.0', side = THREE.DoubleSide, ...finish }: LinenOptions, mode?: { lit: boolean }) {
  const material = patchSurface(new THREE.MeshStandardMaterial({ color, roughness: .93, side }), {
    key: `linen|${key}`,
    fragmentHeader: /* glsl */ `
float lnCrease(vec2 p, float seed) {
  vec2 bend = vec2(bwNoise(vec3(p * 0.43, seed)), bwNoise(vec3(p * 0.43 + 5.2, seed)));
  float n = 1.0 - abs(bwNoise(vec3(p + bend * 1.3, seed + 2.0)));
  // Creases start, deepen and die out; a line that closed on itself would read as a map.
  float strength = smoothstep(-0.15, 0.55, bwNoise(vec3(p * 0.61 - 3.1, seed + 5.0)));
  return mix(0.35, n * n, strength);
}`,
    color: /* glsl */ `
vec2 lnUv = vSurfaceUv;
float lnBroad = lnCrease(lnUv * ${glslFloat(creases)}, 1.0), lnFine = lnCrease(lnUv.yx * ${glslFloat(creases * 2.3)} + 3.0, 4.0);
vec2 lnT = lnUv * ${glslFloat(threads)};
float lnSeen = bwResolve(max(length(dFdx(lnT)), length(dFdy(lnT))));
vec2 lnCell = floor(lnT), lnIn = fract(lnT);
float lnOver = mod(lnCell.x + lnCell.y, 2.0);
float lnWeave = mix(sin(lnIn.y * 3.14159), sin(lnIn.x * 3.14159), lnOver);
// Thick places in the yarn run for a hand's breadth and then thin out again.
vec2 lnRun = lnUv * vec2(260.0, 9.0), lnFall = lnUv * vec2(9.0, 260.0);
float lnSlub = smoothstep(0.3, 0.75, bwNoise(vec3(lnRun, 7.0))) * bwResolve(length(fwidth(lnRun)) * 0.7) + smoothstep(0.3, 0.75, bwNoise(vec3(lnFall, 9.0))) * bwResolve(length(fwidth(lnFall)) * 0.7);
vec3 lnColour = diffuseColor.rgb * (0.97 + 0.07 * bwFbm3(vec3(lnUv * 3.0, 6.0)));
${pattern}
lnColour *= 1.0 - ${glslFloat(slub)} * 0.11 * lnSlub;
lnColour *= mix(1.0, 0.8 + 0.3 * lnWeave, lnSeen);
diffuseColor.rgb = lnColour;`,
    height: `(lnBroad * 0.7 + lnFine * 0.3) * ${glslFloat(crumple)} + lnSlub * ${glslFloat(.00016 * slub)} + lnWeave * lnSeen * 0.00012 + (${relief})`,
  });
  return stillSurface(material, { sheen: .35, ...finish }, mode);
}

/** Loose, unhurried unevenness for hand-made things: roughly -1..1. */
export const wander = (a: number, b: number, seed: number) => fbm3(a, b, seed, 3) * 1.4;
export { noise3 };
