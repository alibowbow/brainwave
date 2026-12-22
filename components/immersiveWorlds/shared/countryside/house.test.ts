import { expect, it } from 'vitest';
import { house, Joinery } from './house';

const build = (awake: boolean) => { const m = new Joinery(); house(m, 0, -40, 8, .6, 3, awake); return m.finish(); };

it('lights the paper windows only where someone is awake', () => {
  // Red above one marks lit paper; negative red marks tiles.
  const count = (awake: boolean, test: (red: number) => boolean) => { const c = build(awake).getAttribute('color'); let n = 0; for (let i = 0; i < c.count; i++) if (test(c.getX(i))) n++; return n; };
  expect(count(true, red => red > 1)).toBeGreaterThan(0);
  expect(count(false, red => red > 1)).toBe(0);
  expect(count(false, red => red < 0)).toBe(count(true, red => red < 0));
});

it('builds a house of finite points that can be turned about its own middle', () => {
  const m = new Joinery(); house(m, 3, -40, 8, .6, 3); const before = m.points.slice(); m.turn(0, 3, -40, .4);
  expect(m.points.every(Number.isFinite)).toBe(true); expect(m.normals.every(Number.isFinite)).toBe(true);
  for (let i = 0; i < before.length; i += 3000) expect(Math.hypot(m.points[i] - 3, m.points[i + 2] + 40)).toBeCloseTo(Math.hypot(before[i] - 3, before[i + 2] + 40), 4);
});
