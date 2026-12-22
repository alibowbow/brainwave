import * as THREE from 'three';
import { fbm3, noise3, ridged3, seeded } from '../../shared/render/noise';

/*
 * The shape of the gorge. One wall follows a plan-view curve from the viewer's
 * left shoulder, behind the falls and back past the right shoulder. Its relief
 * is built the way such cliffs form: beds of stone of uneven thickness, each
 * stepping in or out, split by joints into blocks, undercut below and rounded
 * above, with broad buttresses and a hollow worn behind the main fall.
 * Everything is plain deterministic CPU geometry, shared by the mesh, by the
 * plants that grow on its ledges and by the water that has to clear it.
 */

const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** Water level of the plunge pool (metres). */
export const POOL_Y = 0.025;
/** The main lip: centre x, half width and height of the river's notch in the rim. */
export const LIP = { x: .7, half: 2.75, y: 17.4 };

const PLAN = new THREE.CatmullRomCurve3([
  [-15.5, 15], [-13.6, 5], [-13.4, -4], [-11.6, -12.5], [-8.2, -18.8], [-6.1, -23.4], [-2.6, -26.2],
  [.7, -26.9], [4.0, -26.1], [7.2, -23.2], [9.0, -18.4], [12.0, -12.6], [14.2, -4], [15.2, 5], [18, 15],
].map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');

const COLUMNS = 460, ROWS = 200, SHOULDER = 10;
const FLOOR = -1.6;

/** Uneven beds: heights of the bedding planes, and how far each bed steps out. */
const BEDS = (() => {
  const random = seeded(90217), top: number[] = [FLOOR - 1], step: number[] = [];
  while (top[top.length - 1] < 34) {
    const thick = random() < .32 ? .35 + random() * .5 : 1.1 + random() * 2.1;
    top.push(top[top.length - 1] + thick);
    step.push((random() - .5) * 1.25 + (thick < .9 ? .28 : 0));
  }
  return { top, step };
})();

const hash = (a: number, b: number) => { const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return n - Math.floor(n); };

// Broad shapes change slowly with height, so each column samples them this far
// apart (metres) and fills in between.
const COARSE = 1.15, COARSE_ROWS = Math.ceil(36 / COARSE) + 2;
const broad = { form: new Float32Array(COARSE_ROWS), bend: new Float32Array(COARSE_ROWS), split: new Float32Array(COARSE_ROWS), stray: new Float32Array(COARSE_ROWS) };
const bedStep = new Float32Array(BEDS.step.length);

/** Fixes the arc length `a`; the returned function gives the offset of the rock
 * face toward the viewer at height `y`. `centre` is the arc length of the fall. */
function reliefAt(a: number, centre: number) {
  for (let i = 0; i < COARSE_ROWS; i++) {
    const y = FLOOR + i * COARSE;
    // Buttresses and gullies, a few metres deep, leaning slightly with height.
    broad.form[i] = fbm3(a * .085, y * .03, 4.2, 3) * 3.3 + (ridged3(a * .05 + 3.7, y * .022, 9.1, 2) - .42) * 1.9;
    // Bedding dips gently and wavers.
    broad.bend[i] = noise3(a * .06, 2.2, y * .05) * 2.3 + noise3(a * .21, 8.1, y * .13) * .7 + a * .03;
    broad.split[i] = smoothstep(noise3(a * .17, 6.4, y * .13), -.35, .3);
    broad.stray[i] = noise3(a * .5, y * .5, 3.3) * .3;
  }
  BEDS.step.forEach((step, k) => { bedStep[k] = step * (.55 + .8 * noise3(a * .12, k * 5.3, 1.9)) + noise3(a * .3, k * 7.7, 5.5) * .5; });
  const scree = .7 + .5 * noise3(a * .28, 3, 3);
  // The river has worn a smooth-backed hollow behind the main fall, deepest near the pool.
  const chute = Math.exp(-Math.pow((a - centre) / 3.5, 2));
  return (y: number) => {
    const row = clamp((y - FLOOR) / COARSE, 0, COARSE_ROWS - 1.001), i = Math.floor(row), f = row - i, at = (v: Float32Array) => v[i] + (v[i + 1] - v[i]) * f;
    let out = at(broad.form);
    const bent = y + at(broad.bend), split = at(broad.split);
    let k = 0;
    while (k < BEDS.step.length - 1 && BEDS.top[k + 1] < bent) k++;
    const thick = BEDS.top[k + 1] - BEDS.top[k], t = (bent - BEDS.top[k]) / thick;
    // Blocks between vertical joints: uneven widths, each pushed in or out and turned a little.
    const width = 1.0 + 1.7 * hash(k, 3.1), s = (a + at(broad.stray)) / width + hash(k, 9.7) * 7, cell = Math.floor(s);
    let nearest = 9, second = 9, owner = 0, side = 0;
    for (let n = -1; n <= 1; n++) {
      const seed = cell + n + .18 + .64 * hash(cell + n, k * 1.7), d = Math.abs(s - seed);
      if (d < nearest) { second = nearest; nearest = d; owner = cell + n; side = s - seed; } else if (d < second) second = d;
    }
    const block = ((hash(owner, k + 41.3) - .5) * .95 + side * (hash(owner, k + 77.1) - .5) * 1.2) * (.35 + .65 * split);
    const joint = (1 - smoothstep(second - nearest, 0, .16)) * (.08 + .42 * hash(owner + k, 5.9)) * split;
    // A bed's upper edge is worn round, its foot is undercut.
    const round = Math.pow(smoothstep(t, .72, 1), 2) * .34, undercut = Math.pow(1 - smoothstep(t, 0, .3), 2) * .3 * Math.min(1, thick);
    out += bedStep[k] + block * Math.min(1, thick * .8) - joint - round - undercut;
    out += (ridged3(a * .55, y * .7, 2.3, 3) - .45) * .5 + noise3(a * 1.7, y * 2.1, 6.1) * .09;
    out = lerp(out, out * .3, chute) - chute * (.5 + 1.9 * smoothstep(9 - y, 0, 9));
    // Scree and fallen blocks thicken the foot of the side walls.
    return out + Math.pow(clamp((2.6 - y) / 4, 0, 1), 1.4) * 2.3 * (1 - chute) * scree;
  };
}

/** Height of the rim along the wall; it dips into the river's notch. */
function rim(a: number, centre: number) {
  const across = a - centre;
  const open = 19.6 + noise3(a * .09, 7.1, 2.2) * 3.4 + noise3(a * .27, 1.1, 6.2) * 1.3 + Math.min(3.2, Math.abs(across) * .07);
  const notch = 1 - smoothstep(Math.abs(across), LIP.half * .92, LIP.half + 1.5);
  // Stones in the river part the water before it leaves the edge.
  return lerp(open, LIP.y + noise3(a * .8, 4.4, .7) * .34 + noise3(a * 2.3, 1.4, 3.7) * .16, notch);
}

export interface Ledge { position: THREE.Vector3; normal: THREE.Vector3; depth: number; column: number }

export interface GorgeWall {
  geometry: THREE.BufferGeometry;
  /** Flat steps in the face wide enough for plants, bottom to top. */
  ledges: Ledge[];
  /** Points along the top edge, left to right, with the inward direction. */
  rim: Ledge[];
  /** Arc length along the wall of the main fall. */
  centre: number;
  /** Arc length whose foot is nearest to a world position. */
  arcNear(x: number, z: number): number;
  rimAt(arc: number): number;
  /** Bilinear distance of the stone in front of the plan curve, and that point in the world. */
  faceAt(arc: number, y: number): number;
  pointAt(arc: number, y: number, out: number, into: THREE.Vector3): THREE.Vector3;
  normalAt(arc: number, into: THREE.Vector3): THREE.Vector3;
}

/**
 * Attribute `aField`: x sky visibility (ambient occlusion), y concavity in
 * metres (joints negative, edges positive), z how much of the slope above
 * drains here, w distance from the fall along the wall in metres.
 */
export function buildGorgeWall(): GorgeWall {
  const length = PLAN.getLength(), centre = (() => {
    let best = 0, gap = Infinity;
    for (let i = 0; i <= 2000; i++) { const p = PLAN.getPointAt(i / 2000); const d = Math.abs(p.x - LIP.x) + (p.z < -24 ? 0 : 99); if (d < gap) { gap = d; best = i / 2000 * length; } }
    return best;
  })();
  const nc = COLUMNS + 1, nr = ROWS + 1 + SHOULDER, stride = nc;
  const face = new Float32Array(nc * (ROWS + 1)), heights = new Float32Array(nc * (ROWS + 1));
  const px = new Float32Array(nc), pz = new Float32Array(nc), nx = new Float32Array(nc), nz = new Float32Array(nc), arc = new Float32Array(nc);
  const point = new THREE.Vector3(), tangent = new THREE.Vector3();
  for (let c = 0; c < nc; c++) {
    // Columns crowd toward the back wall, which fills the middle of the view.
    const v = c / COLUMNS * 2 - 1, u = .5 + .5 * (v * .62 + v * v * v * .38), mid = centre / length;
    const at = u < .5 ? u * 2 * mid : mid + (u - .5) * 2 * (1 - mid);
    PLAN.getPointAt(at, point); PLAN.getTangentAt(at, tangent);
    px[c] = point.x; pz[c] = point.z; nx[c] = -tangent.z; nz[c] = tangent.x; arc[c] = at * length;
    const top = rim(arc[c], centre), relief = reliefAt(arc[c], centre);
    for (let r = 0; r <= ROWS; r++) {
      const y = FLOOR + (top - FLOOR) * r / ROWS;
      heights[r * stride + c] = y;
      face[r * stride + c] = relief(y);
    }
  }
  // Mean face depth in windows of three sizes, from a summed-area table: where
  // the stone stands behind its surroundings it sees less sky.
  const rows = ROWS + 1, sums = new Float64Array((nc + 1) * (rows + 1));
  for (let r = 0; r < rows; r++) for (let c = 0; c < nc; c++) sums[(r + 1) * (nc + 1) + c + 1] = face[r * stride + c] + sums[r * (nc + 1) + c + 1] + sums[(r + 1) * (nc + 1) + c] - sums[r * (nc + 1) + c];
  const mean = (r: number, c: number, radius: number) => {
    const r0 = Math.max(0, r - radius), r1 = Math.min(rows, r + radius + 1), c0 = Math.max(0, c - radius), c1 = Math.min(nc, c + radius + 1);
    return (sums[r1 * (nc + 1) + c1] - sums[r0 * (nc + 1) + c1] - sums[r1 * (nc + 1) + c0] + sums[r0 * (nc + 1) + c0]) / ((r1 - r0) * (c1 - c0));
  };
  const positions = new Float32Array(nc * nr * 3), field = new Float32Array(nc * nr * 4);
  const indices = new Uint32Array(COLUMNS * (nr - 1) * 6);
  const ledges: Ledge[] = [], edge: Ledge[] = [];
  const random = seeded(5521);
  for (let c = 0; c < nc; c++) {
    let drip = 0;
    for (let r = nr - 1; r >= 0; r--) {
      const i = r * stride + c;
      if (r > ROWS) {
        // The rim rolls back into a rough shoulder that carries the forest.
        const t = (r - ROWS) / SHOULDER, d = face[ROWS * stride + c], across = Math.abs(arc[c] - centre);
        const back = Math.pow(t, 1.35) * 7.5, bank = smoothstep(across, LIP.half * .9, LIP.half + 2.4);
        const rise = (Math.sqrt(t) * 1.35 + t * 1.5 + noise3(arc[c] * .4, t * 3, 5) * .5 * t) * bank - (1 - bank) * .12 * t;
        positions[i * 3] = px[c] + nx[c] * (d - back); positions[i * 3 + 1] = heights[ROWS * stride + c] + rise; positions[i * 3 + 2] = pz[c] + nz[c] * (d - back);
        field[i * 4] = .95; field[i * 4 + 1] = .1; field[i * 4 + 2] = 0; field[i * 4 + 3] = across;
        continue;
      }
      const d = face[i], y = heights[i];
      positions[i * 3] = px[c] + nx[c] * d; positions[i * 3 + 1] = y; positions[i * 3 + 2] = pz[c] + nz[c] * d;
      // Overhead cover: the steepest step out above this point, up to about four metres.
      let cover = 0;
      for (const k of [2, 4, 8, 15, 26, 40]) if (r + k <= ROWS) cover = Math.max(cover, (face[i + k * stride] - d) / (heights[i + k * stride] - y));
      const near = mean(r, c, 3) - d, broad = mean(r, c, 11) - d, wide = mean(r, c, 30) - d;
      const sky = (1 / (1 + Math.max(0, cover) * 1.15)) * clamp(1 - Math.max(0, broad) * .55, .25, 1) * clamp(1 - Math.max(0, wide) * .2, .35, 1);
      // The bottom of a gorge sees a narrow strip of sky.
      const deep = .66 + .34 * smoothstep(y, -2, 16);
      field[i * 4] = sky * deep; field[i * 4 + 1] = -near;
      drip = clamp(drip * .994 + (near > .08 ? .05 : -.012), 0, 1);
      field[i * 4 + 2] = drip; field[i * 4 + 3] = Math.abs(arc[c] - centre);
      if (r > 3 && r < ROWS - 3 && c % 3 === 0) {
        const step = face[i - 2 * stride] - face[i + 3 * stride];
        const isLip = step > .34 && face[i - 1 * stride] - face[i + 1 * stride] > step * .3;
        if (isLip && random() < .5) ledges.push({ position: new THREE.Vector3(px[c] + nx[c] * (d - .08), y, pz[c] + nz[c] * (d - .08)), normal: new THREE.Vector3(nx[c], 0, nz[c]), depth: step, column: c });
      }
    }
    if (c % 4 === 0) edge.push({ position: new THREE.Vector3(px[c] + nx[c] * (face[ROWS * stride + c] - .5), heights[ROWS * stride + c], pz[c] + nz[c] * (face[ROWS * stride + c] - .5)), normal: new THREE.Vector3(nx[c], 0, nz[c]), depth: Math.abs(arc[c] - centre), column: c });
  }
  let write = 0;
  for (let r = 0; r < nr - 1; r++) for (let c = 0; c < COLUMNS; c++) {
    const a = r * stride + c, b = a + stride;
    indices[write++] = a; indices[write++] = a + 1; indices[write++] = b; indices[write++] = a + 1; indices[write++] = b + 1; indices[write++] = b;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aField', new THREE.BufferAttribute(field, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const columnAt = (at: number) => {
    let low = 0, high = COLUMNS;
    while (high - low > 1) { const mid = (low + high) >> 1; if (arc[mid] <= at) low = mid; else high = mid; }
    return low + clamp((at - arc[low]) / Math.max(1e-6, arc[high] - arc[low]), 0, 1);
  };
  const mixColumn = (values: Float32Array, column: number) => { const c = Math.min(COLUMNS - 1, Math.floor(column)); return lerp(values[c], values[c + 1], column - c); };
  const faceAt = (at: number, y: number) => {
    const column = columnAt(at), c = Math.min(COLUMNS - 1, Math.floor(column)), row = (k: number) => {
      const top = heights[ROWS * stride + k], r = clamp((y - FLOOR) / (top - FLOOR) * ROWS, 0, ROWS - 1e-3), r0 = Math.floor(r);
      return lerp(face[r0 * stride + k], face[(r0 + 1) * stride + k], r - r0);
    };
    return lerp(row(c), row(c + 1), column - c);
  };
  return {
    geometry, ledges, rim: edge, centre, faceAt,
    arcNear(x, z) { let best = 0, gap = Infinity; for (let c = 0; c < nc; c++) { const d = Math.hypot(px[c] - x, pz[c] - z); if (d < gap) { gap = d; best = arc[c]; } } return best; },
    rimAt(at) { return mixColumn(heights.subarray(ROWS * stride) as Float32Array, columnAt(at)); },
    pointAt(at, y, out, into) { const c = columnAt(at); return into.set(mixColumn(px, c) + mixColumn(nx, c) * out, y, mixColumn(pz, c) + mixColumn(nz, c) * out); },
    normalAt(at, into) { const c = columnAt(at); return into.set(mixColumn(nx, c), 0, mixColumn(nz, c)).normalize(); },
  };
}

// --- Valley floor -----------------------------------------------------------

/** Signed distance-like measure to the pool's edge; positive inside the water. */
function basin(x: number, z: number) {
  const wander = noise3(x * .22, 3.3, z * .22) * 1.5 + noise3(x * .7, 1.3, z * .7) * .42;
  // The plunge pool, and the narrower reach that carries it past the viewer.
  const pool = 1 - Math.hypot((x - .9) / 8.7, (z + 15.5) / 10.8);
  const reach = (4.9 + .9 * Math.sin(z * .24) + 1.4 * smoothstep(-z, 0, 10) - Math.abs(x - .25 - .5 * Math.sin(z * .16))) / 5.6;
  const outlet = reach - 1.6 * smoothstep(-z, 9, 19);
  const k = 5, blend = Math.log(Math.exp(pool * k) + Math.exp(outlet * k)) / k;
  return blend * 6.4 + wander * .8;
}

/** Ground height of the valley floor, shore and pool bed. */
export function groundHeight(x: number, z: number) {
  const inside = basin(x, z);
  if (inside > 0) {
    // Shelving gravel at the rim, a deep bowl under the fall, shallower toward the viewer.
    const reach = lerp(1, .5, smoothstep(z, -9, 5));
    const plunge = 1.9 * Math.exp(-((x - LIP.x) ** 2 + (z + 21) ** 2) / 34);
    return POOL_Y - (.30 * inside + .12 * Math.pow(inside, 1.35)) * reach - plunge * smoothstep(inside, 0, 2.5) + noise3(x * .9, 7.7, z * .9) * .13 * Math.min(1, inside);
  }
  const land = -inside;
  return POOL_Y + .24 * land + .055 * land * land * smoothstep(land, 0, 5) + (noise3(x * .55, 2.7, z * .55) * .34 + noise3(x * 1.6, 5.1, z * 1.6) * .1) * smoothstep(land, .1, 2.2);
}

export interface ValleyFloor { geometry: THREE.BufferGeometry; /** RGBA8 over `bounds`: r depth / 5, g height above water / 5, b fine depth at the waterline, a direct sun on the water. */ bed: THREE.DataTexture; bounds: THREE.Vector4 }

export function buildValleyFloor(wall: GorgeWall, toSun: THREE.Vector3): ValleyFloor {
  const x0 = -17, x1 = 18, z0 = 15, z1 = -28, columns = 176, rows = 214;
  const positions = new Float32Array((columns + 1) * (rows + 1) * 3), field = new Float32Array((columns + 1) * (rows + 1) * 4), indices = new Uint32Array(columns * rows * 6);
  let write = 0;
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= columns; c++) {
    const i = r * (columns + 1) + c, x = lerp(x0, x1, c / columns), z = lerp(z0, z1, r / rows), y = groundHeight(x, z);
    positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = z;
    field[i * 4] = .62; field[i * 4 + 1] = 0; field[i * 4 + 2] = 0; field[i * 4 + 3] = Math.hypot(x - LIP.x, z + 23);
    if (r < rows && c < columns) { const b = i + columns + 1; indices[write++] = i; indices[write++] = i + 1; indices[write++] = b; indices[write++] = i + 1; indices[write++] = b + 1; indices[write++] = b; }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aField', new THREE.BufferAttribute(field, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  const w = 192, h = 240, data = new Uint8Array(w * h * 4);
  // The left wall's shadow line where it falls across the water, row by row.
  const shadow = new Float32Array(h).fill(-99), a = new THREE.Vector3(), b = new THREE.Vector3();
  const cast = (at: number, drop: number, into: THREE.Vector3) => {
    const y = wall.rimAt(at) * drop + (drop === 1 ? 2.2 + noise3(at * .5, 9.9, 1.7) * 1.8 : 0);
    wall.pointAt(at, y, wall.faceAt(at, Math.min(y, wall.rimAt(at))), into);
    return into.addScaledVector(toSun, -(y - POOL_Y) / toSun.y);
  };
  for (const drop of [1, .8, .55]) for (let at = 0; at < wall.centre; at += .3) {
    cast(at, drop, a); cast(at + .3, drop, b);
    const j0 = (a.z - z0) / (z1 - z0) * h - .5, j1 = (b.z - z0) / (z1 - z0) * h - .5;
    for (let j = Math.max(0, Math.ceil(Math.min(j0, j1))); j <= Math.min(h - 1, Math.floor(Math.max(j0, j1))); j++) shadow[j] = Math.max(shadow[j], lerp(a.x, b.x, clamp((j - j0) / (j1 - j0 || 1), 0, 1)));
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const y = groundHeight(lerp(x0, x1, (i + .5) / w), lerp(z0, z1, (j + .5) / h)) - POOL_Y, k = (j * w + i) * 4;
    data[k] = Math.round(clamp(-y / 5, 0, 1) * 255); data[k + 1] = Math.round(clamp(y / 5, 0, 1) * 255);
    // Fine depth near the waterline, where a byte over five metres would step.
    data[k + 2] = Math.round(clamp(.5 - y / 1.2, 0, 1) * 255); data[k + 3] = Math.round(smoothstep(lerp(x0, x1, (i + .5) / w), shadow[j] - .35, shadow[j] + .5) * 255);
  }
  const bed = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  bed.magFilter = bed.minFilter = THREE.LinearFilter; bed.needsUpdate = true;
  return { geometry, bed, bounds: new THREE.Vector4(x0, z0, x1 - x0, z1 - z0) };
}
