/** Only measure submitted animation frames. Never accumulate time spent loading,
 * paused, resizing, in a background tab, or waiting on a static screenshot. */
export class FrameBudget {
  tier = 0;
  private previous = 0;
  private clock = -1;
  private slow = 0;
  private fast = 0;
  private count = 0;
  private cooldown = 0;

  resetTiming() {
    this.previous = this.slow = this.fast = this.count = 0;
    this.cooldown = 8;
  }

  sample(now: number, clock: number): boolean {
    const dt = now - this.previous;
    const running = this.previous > 0 && clock > this.clock;
    this.previous = now;
    this.clock = clock;
    if (!running || dt > 500 || dt < 4) {
      this.slow = this.fast = this.count = 0;
      return false;
    }
    if (this.cooldown > 0) { this.cooldown--; return false; }
    // A single long task must never reallocate targets. Require a sequence
    // of slow draws, but react to severe saturation before the view stalls.
    this.count++;
    if (dt > 26) {
      this.slow += Math.min(dt, 100);
      this.fast = 0;
    } else {
      this.slow = Math.max(0, this.slow - dt * 2);
      this.fast = dt <= 19.5 ? this.fast + dt : Math.max(0, this.fast - dt * 4);
    }
    if (this.count >= 12 && this.slow >= 1100 && this.tier < 3) {
      this.tier++;
    } else if (this.fast >= 12000 && this.tier > 0) {
      this.tier--;
    } else return false;
    this.resetTiming();
    return true;
  }
}

export function renderPlan(tier: number, pixels: number) {
  return {
    // The canvas and interface stay at device resolution. Keep enough pixels
    // for thin detail on small displays even on the last tier.
    scale: Math.min(1, Math.max([1, .85, .7, .56][tier], Math.sqrt(230400 / Math.max(1, pixels)))),
    effectsDivisor: [2, 3, 3, 4][tier],
    bloomLevels: [6, 5, 4, 4][tier],
    maxSamples: [4, 2, 0, 0][tier],
  };
}
