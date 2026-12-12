import { atGate, lane, shoulder, yard } from './land';

// A survey grid turned slightly away from the lane. The rice, earth banks
// and little paths share these coordinates, measured in metres.
export const skew = 0.17;
// Include the edges of a wide landscape view at the limit of a look gesture.
export const fieldSpan = 1.84;
export const crossBanks = [7.05, 13.6, 21.8, 30.2];
export const longBanks = [-13.2, -5.45, 7.9, 15.7];
export const bankRadius = 0.305;

export function fieldPoint(u: number, v: number) {
  const scale = 1 / (1 + skew * skew);
  return { x: (u - skew * v) * scale, depth: (v + skew * u) * scale };
}

export function onFieldBank(u: number, v: number) {
  return longBanks.some(b => Math.abs(u - b) < bankRadius)
    || crossBanks.some(b => Math.abs(v - b) < bankRadius);
}

export function inPlot(x: number, depth: number, clearance = 0) {
  if (Math.abs(x - lane(depth)) < shoulder(depth) + clearance) return false;
  if (atGate(x, depth, clearance)) return false;
  return depth < yard.near - clearance || depth > yard.far + clearance
    || x < yard.left - clearance || x > yard.right + clearance;
}
