import { describe, it, expect } from 'vitest';
import { FrameBudget, renderPlan } from './frameBudget';

describe('HDR frame budget', () => {
  it('ignores stills, brief hitches and long scheduling gaps', () => {
    const budget = new FrameBudget();
    let time = 1;
    for (let i = 0; i < 200; i++) {
      budget.sample(time += 40, 0);
      budget.sample(time += 700, i);
      budget.sample(time += 450, i + .5);
    }
    expect(budget.tier).toBe(0);
    for (let i = 1; i < 300; i++) budget.sample(time += (i % 18 ? 16.7 : 75), 300 + i);
    expect(budget.tier).toBe(0);
  });
  it('backs off gradually on persistent pressure and recovers with hysteresis', () => {
    const budget = new FrameBudget();
    let t = 10;
    const draw = (n: number, dt: number) => { while(n--) { t += dt; budget.sample(t, t / 1000); } };
    draw(33, 35);
    expect(budget.tier).toBe(1);
    budget.resetTiming(); draw(100, 80);
    expect(budget.tier).toBe(3);
    draw(600, 16); expect(budget.tier).toBe(3);
    draw(175, 16); expect(budget.tier).toBe(2);
    draw(1600, 16); expect(budget.tier).toBe(0);
  });
  it('keeps small screens legible and scales the expensive buffers first', () => {
    expect(renderPlan(0, 2e6).scale).toBe(1);
    expect(renderPlan(1, 2e6).effectsDivisor).toBe(3);
    expect(renderPlan(3, 2e6).maxSamples).toBe(0);
    expect(renderPlan(3, 230400).scale).toBe(1);
  });
});
