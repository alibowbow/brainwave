import * as THREE from 'three';
import { growTrees, root, up } from '../../../shared/countryside/trees';
import { treeMaterial } from '../../../shared/countryside/treeMaterial';
import { farm, fieldTrees, lane, type Valley } from './land';

const V = THREE.Vector3;

// Build just two indexed meshes, including the close branches over the viewer.
// Positions, attachment points and exposure are immutable after construction.
export function groveGeometry() {
  const trees = growTrees(7199);
  const { rnd, jitter, limb, fan, crown, fieldTree, pendant, overhang, thicket } = trees;

  const trunk = limb(
    root(-7.6, -6.05),
    [
      [0.12, 0.67, 0.07],
      [0.08, 1.33, -0.08],
      [0.48, 2.14, 0.03],
      [0.78, 2.38, 0.15],
      [0.93, 2.78, 0.27],
      [1.56, 3.31, 0.32],
      [1.89, 3.58, 0.56],
      [2.66, 3.83, 0.38],
      [3.09, 4.26, 0.49],
      [3.63, 4.38, 0.55],
      [4.26, 4.46, 0.41],
      [4.64, 4.55, 0.56],
      [5.08, 4.67, 0.33],
    ],
    0.284,
    0.011,
    0.42,
    14
  );
  const fork = limb(
    trunk[4],
    [
      [-0.24, 0.44, 0.07],
      [-0.21, 0.91, -0.27],
      [-0.56, 1.71, -0.59],
      [-0.28, 2.22, -0.76],
    ],
    0.23,
    0.07,
    0.34,
    10
  );
  crown(fork[2], up, 1.22, 0.76, true);
  crown(fork[4], up, 1.43, 0.87, true);
  for (const i of [7, 8, 10, 11, 13]) overhang(trunk[i], i === 13 ? 0.46 : 0.59, 4);
  const west = limb(
    trunk[8],
    [
      [0.31, 0.35, -0.02],
      [0.46, 0.55, -0.086],
      [0.97, 0.81, -0.13],
      [1.46, 0.83, -0.05],
    ],
    0.043,
    0.008,
    0.61,
    6
  );
  for (const i of [1, 3, 4]) {
    fan(west[i], new V(0.11, 0.6, 0.2), 0.5, 6, 0.92, true);
    pendant(west[i], new V(0.53, -0.49, 0.06), 0.61, 1.07);
  }
  const fringe = limb(
    trunk[10],
    [
      [0.58, 0.02, -0.03],
      [0.83, -0.12, -0.14],
      [1.16, -0.15, -0.21],
      [1.41, -0.27, -0.17],
    ],
    0.027,
    0.004,
    0.71,
    5
  );
  for (const i of [2, 3, 4]) {
    fan(fringe[i], new V(0.82, 0.36, 0.33), 0.333, 5, 1.03, true);
    pendant(fringe[i], new V(0.44 * i - 0.67, -0.14, 0.2), 0.49, 1.16);
  }
  const high = limb(
    trunk[8],
    [
      [-0.35, 0.53, 0.65],
      [0.31, 1.43, 1.04],
      [1.58, 1.59, 1.33],
      [2.92, 1.64, 1.88],
      [3.84, 1.61, 2.26],
      [4.62, 2.08, 2.57],
    ],
    0.128,
    0.021,
    0.45,
    8
  );
  for (const i of [3, 4, 5, 6]) overhang(high[i], 0.54, 4);

  for (const { x, z, size, mirror, near } of fieldTrees) fieldTree(x, z, size, mirror, near);

  for (let i = -13; i <= 13; i++) {
    const z = -38 - rnd() * 9;
    const x = i * 3.5;
    const edge = lane(-z);
    const h = (Math.abs(x) < 10 ? 0.59 : 0.81) * (2.61 + 2.63 * rnd());
    if (Math.abs(x - edge) > 1.7) thicket(x, z, h);
  }
  // The edge of the woods, where the fields end.
  for (let i = -19; i <= 19; i++) thicket(i * 3.1 + jitter() * 2, -51 - rnd() * 5, 2.3 + 1.7 * rnd());
  for (const [x, z, h] of [
    [-18, -22, 5.3],
    [-16.36, -17.6, 3.4],
    [-11, -24, 3.6],
    [-12, -28, 3.9],
    [-0.15, -35, 1.91],
    [3, -36, 2.75],
    [18.7, -25, 3.44],
    [21, -21, 4.6],
    [20, -18, 2.8],
    [22, -22, 4.9],
    [-9.8, -23, 1.14],
    [-8.3, -21.32, 1.26],
  ])
    thicket(x, z, h);
  for (const [dx, dz] of [
    [-5.7, 6.1],
    [-4.6, 6.9],
    [-4, 6.3],
    [-3.45, 6.56],
    [3.92, 6.65],
    [5.12, 6.1],
    [6.34, 6.46],
  ]) {
    thicket(farm.x + dx, dz - farm.depth, 0.91 + 0.74 * rnd());
  }
  // A light outer fork hangs higher, visible from the taller portrait lens.
  const tip = limb(
    high[4],
    [
      [0.22, -0.09, 0.21],
      [0.49, -0.15, 0.29],
      [0.72, -0.12, 0.37],
    ],
    0.018,
    0.003,
    0.73,
    4
  );
  for (const i of [1, 2, 3]) {
    fan(tip[i], new V(0.72, 0.08, 0.18), 0.34, 6, 1.13, true);
    pendant(tip[i], new V(0.47, -0.18, 0.08), 0.47, 1.09);
  }
  return trees.finish();
}

export function grove({ scene, uniforms, casters }: Valley) {
  const { wood, leaves } = groveGeometry();
  const stems = new THREE.Mesh(wood, treeMaterial(uniforms, false));
  const canopy = new THREE.Mesh(leaves, treeMaterial(uniforms, true));
  stems.name = 'Valley branches';
  canopy.name = 'Valley foliage';
  scene.add(stems, canopy);
  casters?.push({ mesh: stems }, { mesh: canopy, cut: (canopy.material as THREE.ShaderMaterial).uniforms.uSpray.value });
}
