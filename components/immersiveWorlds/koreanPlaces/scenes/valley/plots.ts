import { lane, shoulder, yard } from './land';

// Continuous planting rows at a slight angle to the viewing direction.
export const skew = 0.17;
// Include the edges of a wide landscape view at the limit of a look gesture.
export const fieldSpan = 1.84;

export function fieldPoint(u: number, v: number) {
  const scale = 1 / (1 + skew * skew);
  return { x: (u - skew * v) * scale, depth: (v + skew * u) * scale };
}

export function inPlot(x: number, depth: number, clearance = 0) {
  if (Math.abs(x - lane(depth)) < shoulder(depth) + clearance) return false;
  return depth < yard.near - clearance || depth > yard.far + clearance
    || x < yard.left - clearance || x > yard.right + clearance;
}
