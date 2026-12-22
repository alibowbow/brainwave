import { describe, expect, it } from 'vitest';
import { fitPuffs, moundPuffs, towerPuffs } from './clouds';

const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

describe('cloud models', () => {
  it('fill their image without touching its edges, and hang together in one piece', () => {
    for (let seed = 1; seed < 30; seed++) {
      const rand = seeded(seed);
      for (const model of [towerPuffs(rand), moundPuffs(rand, 3, 1), moundPuffs(rand, 6, 0.7), moundPuffs(rand, 9, 0)]) {
        expect(model.length).toBeLessThanOrEqual(72);
        const { puffs, width, height } = fitPuffs(model);
        expect(width).toBeLessThanOrEqual(0.801);
        expect(height).toBeLessThanOrEqual(0.801);
        for (const p of puffs) {
          expect(p.x - p.r).toBeGreaterThan(0.09);
          expect(p.x + p.r).toBeLessThan(0.91);
          expect(p.y + p.r).toBeLessThan(0.91);
        }
        // Every billow is reached from the first through others it overlaps.
        const reached = new Set([0]);
        for (const i of reached) puffs.forEach((p, k) => {
          if (Math.hypot(p.x - puffs[i].x, p.y - puffs[i].y) < p.r + puffs[i].r) reached.add(k);
        });
        expect(reached.size).toBe(puffs.length);
      }
    }
  });
});
