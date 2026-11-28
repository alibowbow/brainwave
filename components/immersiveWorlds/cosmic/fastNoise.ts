/*
 * Fast CPU value noise for start-up geometry (original implementation).
 * A periodic 32³ table of seeded random values, sampled with quintic
 * trilinear interpolation: about a tenth of the cost of the shared hashed
 * gradient noise, which matters when tens of thousands of vertices and grass
 * blades are placed while the world loads. Shapes only need plausible,
 * deterministic variation; the shaders add the fine detail.
 */

const SIZE = 32, MASK = SIZE - 1;
const TABLE = (() => {
  const table = new Float32Array(SIZE * SIZE * SIZE);
  let state = 0x9e3779b9;
  for (let i = 0; i < table.length; i++) {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
    state ^= state >>> 12;
    table[i] = (state / 4294967296) * 2 - 1;
  }
  return table;
})();

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** Value noise in roughly [-1, 1]. */
export function vnoise3(x: number, y: number, z: number): number {
  const xf = Math.floor(x), yf = Math.floor(y), zf = Math.floor(z);
  const u = fade(x - xf), v = fade(y - yf), w = fade(z - zf);
  const x0 = xf & MASK, y0 = yf & MASK, z0 = zf & MASK;
  const x1 = (x0 + 1) & MASK, y1 = (y0 + 1) & MASK, z1 = (z0 + 1) & MASK;
  const a0 = (z0 * SIZE + y0) * SIZE, a1 = (z0 * SIZE + y1) * SIZE, b0 = (z1 * SIZE + y0) * SIZE, b1 = (z1 * SIZE + y1) * SIZE;
  const c00 = TABLE[a0 + x0] + (TABLE[a0 + x1] - TABLE[a0 + x0]) * u;
  const c10 = TABLE[a1 + x0] + (TABLE[a1 + x1] - TABLE[a1 + x0]) * u;
  const c01 = TABLE[b0 + x0] + (TABLE[b0 + x1] - TABLE[b0 + x0]) * u;
  const c11 = TABLE[b1 + x0] + (TABLE[b1 + x1] - TABLE[b1 + x0]) * u;
  const c0 = c00 + (c10 - c00) * v, c1 = c01 + (c11 - c01) * v;
  return c0 + (c1 - c0) * w;
}

/** Fractal sum of value noise, roughly [-1, 1]; octaves are rotated to hide the lattice. */
export function vfbm3(x: number, y: number, z: number, octaves = 3): number {
  let sum = 0, amp = .5;
  for (let i = 0; i < octaves; i++) {
    sum += amp * vnoise3(x, y, z);
    const nx = (-.80 * y - .60 * z) * 2.03 + 17.1;
    const ny = (.80 * x + .36 * y - .48 * z) * 2.03 + 3.7;
    const nz = (.60 * x - .48 * y + .64 * z) * 2.03 + 9.3;
    x = nx; y = ny; z = nz; amp *= .5;
  }
  return sum * 1.25;
}

/** Sharp-crested ridges in [0, ~1]. */
export function vridged3(x: number, y: number, z: number, octaves = 2): number {
  let sum = 0, amp = .5;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(vnoise3(x, y, z));
    sum += amp * n * n;
    const nx = (-.80 * y - .60 * z) * 2.07 + 5.3;
    const ny = (.80 * x + .36 * y - .48 * z) * 2.07 + 11.9;
    const nz = (.60 * x - .48 * y + .64 * z) * 2.07 + 2.2;
    x = nx; y = ny; z = nz; amp *= .5;
  }
  return sum;
}

function mulberry(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Byte-for-byte the same tileable volume as the shared `createNoiseVolume`
 * (periodic gradient noise; RGBA = 4/8/16/4-cell octaves), computed with the
 * lattice cell, fade weights and gradient rows hoisted out of the inner loop:
 * a few times faster, which matters while the world loads.
 */
export function noiseVolumeData(size: number, seed: number): Uint8Array {
  const periods = [4, 8, 16, 4];
  const data = new Uint8Array(size * size * size * 4);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  periods.forEach((period, channel) => {
    const grads = new Float32Array(period * period * period * 3);
    const random = mulberry(seed * 7919 + channel * 104729 + 17);
    for (let i = 0; i < period * period * period; i++) {
      const x = random() * 2 - 1, y = random() * 2 - 1, z = random() * 2 - 1;
      const length = Math.hypot(x, y, z) || 1;
      grads[i * 3] = x / length; grads[i * 3 + 1] = y / length; grads[i * 3 + 2] = z / length;
    }
    const scale = period / size;
    // Per-axis lattice cells, fractions and fade weights.
    const cell0 = new Int32Array(size), cell1 = new Int32Array(size), frac = new Float64Array(size), weight = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      const p = i * scale, f = Math.floor(p);
      cell0[i] = f % period; cell1[i] = (f + 1) % period; frac[i] = p - f; weight[i] = fade(p - f);
    }
    for (let z = 0; z < size; z++) {
      const fz = frac[z], w = weight[z], z0 = cell0[z], z1 = cell1[z];
      for (let y = 0; y < size; y++) {
        const fy = frac[y], v = weight[y], y0 = cell0[y], y1 = cell1[y];
        // Rows of the gradient table for the four (y, z) corners.
        const r00 = (y0 * period + z0), r10 = (y1 * period + z0), r01 = (y0 * period + z1), r11 = (y1 * period + z1);
        let o = ((z * size + y) * size) * 4 + channel;
        for (let x = 0; x < size; x++, o += 4) {
          const fx = frac[x], u = weight[x], x0 = cell0[x] * period * period, x1 = cell1[x] * period * period;
          let g = (x0 + r00) * 3; const a = grads[g] * fx + grads[g + 1] * fy + grads[g + 2] * fz;
          g = (x1 + r00) * 3; const b = grads[g] * (fx - 1) + grads[g + 1] * fy + grads[g + 2] * fz;
          g = (x0 + r10) * 3; const c = grads[g] * fx + grads[g + 1] * (fy - 1) + grads[g + 2] * fz;
          g = (x1 + r10) * 3; const d = grads[g] * (fx - 1) + grads[g + 1] * (fy - 1) + grads[g + 2] * fz;
          g = (x0 + r01) * 3; const e = grads[g] * fx + grads[g + 1] * fy + grads[g + 2] * (fz - 1);
          g = (x1 + r01) * 3; const f = grads[g] * (fx - 1) + grads[g + 1] * fy + grads[g + 2] * (fz - 1);
          g = (x0 + r11) * 3; const gg = grads[g] * fx + grads[g + 1] * (fy - 1) + grads[g + 2] * (fz - 1);
          g = (x1 + r11) * 3; const h = grads[g] * (fx - 1) + grads[g + 1] * (fy - 1) + grads[g + 2] * (fz - 1);
          const x1v = a + (b - a) * u, x2v = c + (d - c) * u, x3v = e + (f - e) * u, x4v = gg + (h - gg) * u;
          const y1v = x1v + (x2v - x1v) * v, y2v = x3v + (x4v - x3v) * v;
          const n = (y1v + (y2v - y1v) * w) * 1.25;
          data[o] = Math.max(0, Math.min(255, Math.round(127.5 + n * 127.5)));
        }
      }
    }
  });
  return data;
}
