import * as THREE from 'three';
import { noise3 } from '../../../shared/render/noise';

/*
 * Where everything stands on the fresh morning: a seat on the wooden porch of
 * a house halfway up a valley side. In front of the porch lies a small garden
 * that ends at a low stone wall; beyond it the land drops to paddies, a stream
 * and a hamlet, and interlocking wooded spurs climb to the far ridges.
 *
 * Metres, y up, looking along -z. `d` is the distance in front of the seat.
 */

/** Low sun, straight to the left: it lights the hills from the side and comes in under the eaves. */
export const TO_SUN = new THREE.Vector3(-0.86, 0.46, -0.1).normalize();

export const SEAT_Z = 5;
export const WALL_Z = -9.4;
export const FLOOR_Y = 0.13;

export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const srgb = (h: number, s: number, l: number) => new THREE.Color().setHSL(h, s, l, THREE.SRGBColorSpace);

/** The stepping-stone path from the porch to the gap in the wall. */
export const pathX = (z: number) => 0.55 + Math.sin(clamp01((-z - 0.2) / 9.2) * 3.6) * 0.95;
export const GAP = { x: pathX(WALL_Z), half: 0.72 };

/** The garden: nearly level by the porch, falling gently to the wall and steeply past it. */
export function gardenHeight(x: number, z: number) {
  const fall = smooth(0, WALL_Z, z);
  let y = -0.16 - 0.72 * fall + noise3(x * 0.22, 3.1, z * 0.22) * 0.09 + noise3(x * 0.7, 7.7, z * 0.7) * 0.02;
  if (z < WALL_Z - 0.5) y -= (WALL_Z - 0.5 - z) * 0.24;
  return y;
}

// ---- The valley ----------------------------------------------------------------------------------------

interface Spur { x: number; d: number; dir: [number, number]; length: number; height: number; width: number }
/** Shoulders of the hills, each reaching into the valley from one side, one behind another. */
const SPURS: Spur[] = [
  { x: -46, d: 395, dir: [-1, 0.2], length: 270, height: 78, width: 88 },
  { x: 84, d: 560, dir: [1, 0.16], length: 330, height: 118, width: 118 },
  { x: -40, d: 900, dir: [-1, 0.18], length: 460, height: 190, width: 180 },
  { x: 135, d: 1320, dir: [1, 0.12], length: 640, height: 285, width: 250 },
  { x: -10, d: 1950, dir: [-1, 0.1], length: 950, height: 400, width: 340 },
  { x: 260, d: 2850, dir: [1, 0.05], length: 1400, height: 560, width: 480 },
];
const NORMALISED = SPURS.map(s => { const l = Math.hypot(...s.dir); return { ...s, ux: s.dir[0] / l, ud: s.dir[1] / l }; });

/** The stream's course across the valley floor. */
export const streamX = (d: number) => 22 * Math.sin(d / 96 + 0.4) + 14 * Math.sin(d / 41 + 2.1) + (d - 420) * 0.055;
export const STREAM_HALF = 7.5;

const ridge = (x: number, y: number, z: number) => 1 - Math.abs(noise3(x, y, z));

export interface Land { y: number; /** 0 field .. 1 forest */ forest: number; /** height of the smooth land the terraces follow */ base: number }

/** Height and cover of the land beyond the garden. */
export function valley(x: number, d: number, out: Land): Land {
  const floor = -37 + Math.max(0, d - 300) * 0.016;
  const sx = streamX(d);
  const across = x - sx;
  // A gently dished floor; the terraces follow this and the feet of the hills.
  let base = floor + Math.min(26, 0.0011 * across * across) + noise3(x * 0.006, 1.7, d * 0.006) * 3.2;
  let hill = 0;
  for (const s of NORMALISED) {
    const px = x - s.x, pd = d - s.d;
    const along = px * s.ux + pd * s.ud;
    if (along < -s.width) continue;
    const perp = -px * s.ud + pd * s.ux;
    const w = s.width * (0.75 + 0.5 * clamp01(along / s.length));
    const t = clamp01((along + s.width * 0.35) / (s.length + s.width * 0.35));
    const h = s.height * t * (1.55 - 0.55 * t) * Math.exp(-(perp * perp) / (w * w));
    hill = Math.max(hill, h) + Math.min(hill, h) * 0.18;
  }
  // Two far walls of mountains close the view.
  const back = smooth(3300, 4300, d), far = smooth(5200, 6600, d);
  if (back > 0) {
    const shape = 0.62 + 0.38 * noise3(x * 0.00055 + 4.2, 0.3, 1.1) + 0.24 * noise3(x * 0.0016, 2.3, 0.4) + 0.1 * noise3(x * 0.0043, 5.3, 0.9);
    hill = Math.max(hill, 640 * back * shape * (1 - smooth(4300, 5400, d) * 0.7));
  }
  if (far > 0) {
    const shape = 0.72 + 0.34 * noise3(x * 0.00036 + 9.1, 3.3, 2.1) + 0.2 * noise3(x * 0.0011 + 2, 4.3, 0.7) + 0.09 * noise3(x * 0.0031, 6.3, 0.2);
    hill = Math.max(hill, 1120 * far * shape);
  }
  // Gullies and shoulders grow with the hill they are cut into.
  const rough = Math.min(1, hill / 46) * (1 - 0.62 * smooth(2900, 3700, d));
  if (rough > 0.01) {
    const s = 1 / Math.max(120, Math.min(420, hill * 1.25));
    const r1 = ridge(x * s, 0.7, d * s), r2 = ridge(x * s * 2.3 + 5, 3.7, d * s * 2.3), r3 = noise3(x * s * 5.1, 8.1, d * s * 5.1);
    hill *= 1 + rough * ((r1 - 0.72) * 0.5 + (r2 - 0.72) * 0.24 + r3 * 0.075);
  }
  const foot = Math.min(hill, 15);
  base += foot * 0.8;
  let y = base + hill - foot * 0.8;
  // The slope below the garden drops out of sight behind the wall.
  const near = -1.2 - 0.25 * (d - 14);
  if (near > y) { y = near; base = near; }
  const bed = (1 - smooth(STREAM_HALF * 0.7, STREAM_HALF * 2.1, Math.abs(across))) * (1 - smooth(1500, 2100, d));
  y -= bed * 1.8;
  const edge = noise3(x * 0.021, 2.2, d * 0.021) * 6 + noise3(x * 0.006 + 3, 5.2, d * 0.006) * 7;
  out.y = y; out.base = base;
  out.forest = smooth(9, 15, hill + edge) * (1 - bed);
  return out;
}
