import * as THREE from 'three';
import { seeded } from '../shared/render/noise';

/*
 * Vessels for the warm heart (original, code-only): sparse, branching vessel trees grown once
 * on the CPU and painted into a small data texture, so the tissue reads real vessels instead
 * of a periodic shader pattern (which looked like wood grain or contour lines).
 *  R / G: trees rooted along v = 0 that wander and fork toward v = 1, tiling across u only.
 *         Fold lobes and bud petals map their root to v = 0 and their rim to v = 1, so trunks
 *         rise from the thick root and fork into twigs toward the thin rim.
 *  B / A: a meandering, branching network that tiles in both directions (walls and floor).
 * R and B hold the vessel as seen just beneath a thin sheet; G and A hold the same vessel
 * blurred as if seen through thick tissue (wider, fainter, twigs all but gone). The shader
 * blends them by the local thinness, so vessels sharpen only where light passes through.
 */

interface Layer { sharp: Float32Array; soft: Float32Array; wrapY: boolean }
interface Tip { x: number; y: number; a: number; r: number; lean: number }

export function createVesselAtlas(size = 512, seed = 1) {
  const random = seeded(seed);
  const tree: Layer = { sharp: new Float32Array(size * size), soft: new Float32Array(size * size), wrapY: false };
  const net: Layer = { sharp: new Float32Array(size * size), soft: new Float32Array(size * size), wrapY: true };
  const wrap = (n: number) => ((n % size) + size) % size;

  // One soft disc of vessel: a Gaussian core (sharp) and its depth-blurred shadow (soft).
  const disc = (target: Float32Array, wrapY: boolean, x: number, y: number, radius: number, gain: number) => {
    const ext = Math.ceil(radius * 2.3), inv = 1 / (radius * radius), limit = ext * ext;
    const cx = Math.floor(x), cy = Math.floor(y);
    for (let dy = -ext; dy <= ext; dy++) {
      let yy = cy + dy;
      if (wrapY) yy = wrap(yy); else if (yy < 0 || yy >= size) continue;
      const fy = cy + dy + .5 - y, row = yy * size;
      for (let dx = -ext; dx <= ext; dx++) {
        const fx = cx + dx + .5 - x;
        const d2 = fx * fx + fy * fy;
        if (d2 > limit) continue;
        const i = row + wrap(cx + dx);
        const value = Math.exp(-d2 * inv) * gain;
        if (value > target[i]) target[i] = value;
      }
    }
  };
  const stamp = (layer: Layer, x: number, y: number, r: number) => {
    disc(layer.sharp, layer.wrapY, x, y, r, 1);
    disc(layer.soft, layer.wrapY, x, y, r * 1.7 + 2.4, .25 + .75 * Math.min(1, r / 2.4));
  };

  // Grow vessels: each tip wanders, tapers, and now and then forks; the parent thins at a fork.
  const grow = (layer: Layer, starts: Tip[], branching: number, maxSteps: number) => {
    const stack = [...starts];
    let guard = 0;
    while (stack.length && guard++ < 4000) {
      const tip = stack.pop()!;
      let { x, y, a, r } = tip;
      for (let s = 0; s < maxSteps && r > .7; s++) {
        stamp(layer, x, y, r);
        const step = Math.max(.9, r * .75);
        a += (random() - .5) * .3 + (Math.PI / 2 - a) * .022 * tip.lean;
        x += Math.cos(a) * step; y += Math.sin(a) * step;
        r *= .9973;
        if (!layer.wrapY && (y > size + 6 || y < -10)) break;
        if (random() < branching * step) {
          const side = random() < .5 ? -1 : 1;
          stack.push({ x, y, a: a + side * (.38 + random() * .5), r: r * (.55 + random() * .25), lean: tip.lean });
          r *= .9; a -= side * (.08 + random() * .14);
        }
      }
    }
  };

  // Trees: a few trunks entering at the root edge, spaced unevenly across u.
  const trunks = 5;
  const treeStarts: Tip[] = [];
  for (let k = 0; k < trunks; k++) {
    treeStarts.push({ x: (k + .2 + random() * .6) / trunks * size, y: -2, a: Math.PI / 2 + (random() - .5) * .5, r: 2.4 + random() * 1.2, lean: 1 });
  }
  grow(tree, treeStarts, .0125, 460);
  // Network: long meandering vessels in any direction, forking rarely.
  const netStarts: Tip[] = [];
  for (let k = 0; k < 8; k++) netStarts.push({ x: random() * size, y: random() * size, a: random() * Math.PI * 2, r: 2.0 + random() * 1.1, lean: 0 });
  grow(net, netStarts, .006, 520);

  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = Math.round(255 * Math.min(1, tree.sharp[i]));
    data[i * 4 + 1] = Math.round(255 * Math.min(1, tree.soft[i]));
    data[i * 4 + 2] = Math.round(255 * Math.min(1, net.sharp[i]));
    data[i * 4 + 3] = Math.round(255 * Math.min(1, net.soft[i]));
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
