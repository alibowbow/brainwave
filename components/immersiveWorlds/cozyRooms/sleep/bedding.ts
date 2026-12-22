import * as THREE from 'three';
import { applyFabricSurface } from '../../shared/render/fabricSurface';
import { BED } from './plan';
import { clothSurface, drape, linen, wander, type Support } from './cloth';
import { stillSurface } from './stillRoom';

const COLS = 117, ROWS = 117, WIDTH = 2.66, LENGTH = 3.1, NEAR = 3.06;
/** Side of one sewn box. */
const BOX = .34;

/** Two legs from the hips toward the foot of the bed, one knee drawn up a little, the feet standing at the end: start, run, thickness and its change. */
const LIMBS = new Float64Array([
  -.52, BED.top + .08, 2.75, -.1, .07, -.66, .11, -.03, -.62, BED.top + .15, 2.09, -.05, -.1, -.62, .085, -.03, -.67, BED.top + .05, 1.47, -.05, .16, -.05, .055, -.012,
  -.22, BED.top + .08, 2.75, .07, .0, -.68, .115, -.03, -.15, BED.top + .08, 2.07, .05, -.03, -.64, .085, -.03, -.1, BED.top + .05, 1.42, .03, .18, -.06, .055, -.012,
]);

/** Mattress with rounded edges, two legs and a pair of feet: distance to it and the way out. */
const under: Support = (x, y, z, out) => {
  const r = .075, cx = (BED.x0 + BED.x1) / 2, hx = (BED.x1 - BED.x0) / 2 - r, cz = (BED.z0 + BED.z1) / 2, hz = (BED.z1 - BED.z0) / 2 - r, cy = BED.top / 2, hy = BED.top / 2 - r;
  const lx = x - cx, ly = y - cy, lz = z - cz, qx = Math.abs(lx) - hx, qy = Math.abs(ly) - hy, qz = Math.abs(lz) - hz;
  let d: number;
  if (qx <= 0 && qy <= 0 && qz <= 0) {
    d = Math.max(qx, qy, qz) - r; out[0] = out[1] = out[2] = 0;
    if (qy >= qx && qy >= qz) out[1] = Math.sign(ly); else if (qx >= qz) out[0] = Math.sign(lx); else out[2] = Math.sign(lz);
  } else {
    const a = Math.max(qx, 0), b = Math.max(qy, 0), c = Math.max(qz, 0), n = Math.sqrt(a * a + b * b + c * c);
    d = n - r; out[0] = a / n * Math.sign(lx); out[1] = b / n * Math.sign(ly); out[2] = c / n * Math.sign(lz);
  }
  if (y > BED.top - .1 && z > 1.1) for (let i = 0; i < LIMBS.length; i += 8) {
    const ox = LIMBS[i], oy = LIMBS[i + 1], oz = LIMBS[i + 2], dx = LIMBS[i + 3], dy = LIMBS[i + 4], dz = LIMBS[i + 5];
    const t = Math.max(0, Math.min(1, ((x - ox) * dx + (y - oy) * dy + (z - oz) * dz) / (dx * dx + dy * dy + dz * dz)));
    const px = x - ox - dx * t, py = y - oy - dy * t, pz = z - oz - dz * t, n = Math.sqrt(px * px + py * py + pz * pz) + 1e-9, e = n - LIMBS[i + 6] - LIMBS[i + 7] * t;
    if (e < d) { d = e; out[0] = px / n; out[1] = py / n; out[2] = pz / n; }
  }
  if (y < .012 && y < d) { d = y; out[0] = out[2] = 0; out[1] = 1; }
  return d;
};

/** The quilt as it fell, kept for the life of the page: every visit finds the same bed. */
let fallen: Float64Array | undefined;
function fall() {
  if (fallen) return fallen;
  const cloth = { width: WIDTH, length: LENGTH, support: under, thick: .03, stiff: .25, grip: .55 };
  // Every other point first, for the fall itself; then all of them, for the finer folds.
  const half = (COLS + 1) / 2, rough = drape({ ...cloth, cols: half, rows: half, steps: 100,
    start(u, v, out) {
      // Across runs toward -x so the sheet's own front faces up. Gathered lengthwise and pushed about, as a bed someone has just climbed into.
      const x = (.5 - u) * WIDTH, z = v * LENGTH, wide = wander(x * 1.3, z * 1.3, 1.3), deep = wander(x * 1.3, z * 1.3, 8.1);
      out.set(-.36 + x * .91 + wide * .13, BED.top + .36 + wander(x * 2.4, z * 2.4, 4.4) * .14, NEAR - z * .82 + deep * .16);
    },
  });
  return fallen = drape({ ...cloth, cols: COLS, rows: ROWS, steps: 36,
    start(u, v, out) {
      const x = u * (half - 1), y = v * (half - 1), i = Math.min(half - 2, Math.floor(x)), j = Math.min(half - 2, Math.floor(y)), s = x - i, t = y - j;
      const at = (c: number) => { const k = (j * half + i) * 3 + c, m = k + half * 3; return (rough[k] * (1 - s) + rough[k + 3] * s) * (1 - t) + (rough[m] * (1 - s) + rough[m + 3] * s) * t; };
      out.set(at(0), at(1), at(2));
    },
  });
}

export function makeBed(add: (geometry: THREE.BufferGeometry, material: THREE.Material, shadow?: boolean) => THREE.Mesh, mode: { lit: boolean }) {
  const points = fall();
  // Boxes sewn through the filling: it swells between the seams and puckers along them.
  const swell = (x: number, z: number) => { const a = Math.abs(((x / BOX) % 1) - .5) * BOX, b = Math.abs(((z / BOX) % 1) - .5) * BOX, d = Math.min(a, b); return .0115 * (1 - Math.exp(-d / .04)); };
  const quilt = add(clothSurface(points, COLS, ROWS, WIDTH, LENGTH, 2, swell), linen('#cfc6b8', {
    key: 'quilt', crumple: .0022, creases: 6.5, slub: .7,
    pattern: `vec2 qtIn = abs(fract(lnUv / ${BOX.toFixed(4)}) - 0.5) * ${BOX.toFixed(4)}; float qtD = min(qtIn.x, qtIn.y), qtAlong = qtIn.x < qtIn.y ? lnUv.y : lnUv.x;
float qtPucker = bwNoise(vec3(qtAlong * 34.0, floor(lnUv / ${BOX.toFixed(4)}) * 3.0)) * exp(-qtD / 0.03);
lnColour *= 1.0 - 0.14 * smoothstep(0.004, 0.0, qtD);`,
    relief: 'qtPucker * 0.0036 - 0.0018 * exp(-qtD / 0.004)',
  }, mode));
  quilt.name = 'sleep-quilt';
  quilt.userData.caster = clothSurface(points, COLS, ROWS, WIDTH, LENGTH, 1, swell);

  // A knitted throw across the foot of the bed. It follows the quilt, bridging its smaller folds.
  const cols = 100, rows = 44, wide = 2.42, deep = .66, smooth = new Float64Array(points.length);
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
    let n = 0, a = 0, b = 0, c = 0;
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      const jj = j + y, ii = i + x; if (jj < 0 || ii < 0 || jj >= ROWS || ii >= COLS) continue;
      const k = (jj * COLS + ii) * 3, f = Math.exp(-(x * x + y * y) / 5); n += f; a += points[k] * f; b += points[k + 1] * f; c += points[k + 2] * f;
    }
    smooth.set([a / n, b / n, c / n], (j * COLS + i) * 3);
  }
  const lay = new Float64Array(cols * rows * 3), sample = (m: number, n: number, c: number) => {
    const x = Math.min(COLS - 1.001, Math.max(0, m)), y = Math.min(ROWS - 1.001, Math.max(0, n)), i = Math.floor(x), j = Math.floor(y), s = x - i, t = y - j, at = (a: number, b: number) => smooth[(b * COLS + a) * 3 + c];
    return (at(i, j) * (1 - s) + at(i + 1, j) * s) * (1 - t) + (at(i, j + 1) * (1 - s) + at(i + 1, j + 1) * s) * t;
  };
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const u = i / (cols - 1), v = j / (rows - 1), x = (u - .5) * wide, z = 1.52 + v * deep + x * .075 + .035 * wander(x * 1.6, v, 3) + (v - .5) * .05 * wander(x * 3, 2, 6);
    for (let c = 0; c < 3; c++) lay[(j * cols + i) * 3 + c] = sample((x / WIDTH + .5) * (COLS - 1), z / LENGTH * (ROWS - 1), c);
  }
  const knit = applyFabricSurface(new THREE.MeshStandardMaterial({ color: '#ab937a', roughness: .96, side: THREE.DoubleSide }), { key: 'sleep-throw', weave: 'knit', threads: [38, 45], heather: .7, threadContrast: .32, fuzz: 1, depth: .0034 });
  const throwOver = add(clothSurface(lay, cols, rows, wide, deep, 2, (x, z) => .0125 + .0095 * Math.min(1, Math.min(z, deep - z) / .04)), stillSurface(knit, { sheen: .6 }, mode));
  throwOver.name = 'sleep-throw';
  throwOver.userData.caster = clothSurface(lay, cols, rows, wide, deep, 1, .018);
  return { quilt, throwOver };
}
