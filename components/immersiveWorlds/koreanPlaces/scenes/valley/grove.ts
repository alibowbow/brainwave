import * as THREE from 'three';
import { farm, fieldTrees, lane, stream, type Valley } from './land';
import { treeMaterial } from './treeMaterial';

const V = THREE.Vector3;
type Point = THREE.Vector3;
type Joint = { p: Point; flex: number };
type Offset = [number, number, number];
const up = new V(0, 1, 0);
const forward = new V(0, 0, 1);
const root = (x: number, z: number): Joint => ({ p: new V(x, -0.16, z), flex: 0 });

class Batch {
  positions: number[] = [];
  joints: number[] = [];
  uv: number[] = [];
  shade: number[] = [];
  flutter: number[] = [];
  normals: number[] = [];
  indices: number[] = [];
  point(v: Point, joint: Joint, u: number, w: number, light: number) {
    this.positions.push(v.x, v.y, v.z);
    this.joints.push(joint.p.x, joint.p.y, joint.p.z, joint.flex);
    this.uv.push(u, w);
    this.shade.push(light);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('joint', new THREE.Float32BufferAttribute(this.joints, 4));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('shade', new THREE.Float32BufferAttribute(this.shade, 1));
    if (this.flutter.length) g.setAttribute('flutter', new THREE.Float32BufferAttribute(this.flutter, 2));
    g.setIndex(this.indices);
    if (this.normals.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    else g.computeVertexNormals();
    return g;
  }
}

// Build just two indexed meshes, including the close branches over the viewer.
// Positions, attachment points and exposure are immutable after construction.
export function groveGeometry() {
  const wood = new Batch(),
    leaves = new Batch();
  const rnd = stream(7199);
  const jitter = () => rnd() - 0.5;
  // Transport the ring around bends. The flared ridges stay continuous
  // along each limb, as do its bark coordinates and wind response.
  function limb(base: Joint, offsets: Offset[], r: number, tip: number, flex: number, sides: number) {
    const nodes = [base];
    for (const [x, y, z] of offsets) {
      const t = nodes.length / offsets.length;
      nodes.push({ p: base.p.clone().add(new V(x, y, z)), flex: base.flex + (flex - base.flex) * t });
    }
    const smooth = sides >= 7;
    const path = smooth ? new THREE.CatmullRomCurve3(nodes.map(n => n.p)) : null;
    const rings = path
      ? path
          .getPoints(offsets.length * 3)
          .map((p, i) => ({ p, flex: base.flex + ((flex - base.flex) * i) / (offsets.length * 3) }))
      : nodes;
    let across = forward.clone();
    let length = 0;
    const twist = rnd() * 6.28;
    for (let i = 0; i < rings.length; i++) {
      const j = rings[i],
        t = i / (rings.length - 1);
      const axis = rings[Math.min(i + 1, rings.length - 1)].p
        .clone()
        .sub(rings[Math.max(i - 1, 0)].p)
        .normalize();
      if (Math.abs(axis.dot(across)) > 0.985) across.copy(up);
      const side = axis.clone().cross(across).normalize();
      across = side.clone().cross(axis).normalize();
      const radius =
        (r + (tip - r) * t) * (smooth ? 1 + 0.076 * Math.sin(19 * t + twist) - 0.114 * Math.sin(t * Math.PI) : 1);
      if (i) length += rings[i - 1].p.distanceTo(j.p);
      const first = wood.shade.length;
      for (let k = 0; k <= sides; k++) {
        const a = (k * Math.PI * 2) / sides;
        const n = across.clone().multiplyScalar(Math.cos(a)).addScaledVector(side, Math.sin(a));
        const ridges =
          1 + 0.133 * Math.sin(3 * a + 0.73 * length + twist) + 0.067 * Math.sin(7 * a + twist + 0.5 * length);
        const light =
          0.13 +
          0.75 * Math.max(0, n.y * 0.51 - n.z * 0.76 - Math.sign(base.p.x) * n.x * 0.44) +
          0.24 * (1 - Math.abs(n.z));
        wood.point(j.p.clone().addScaledVector(n, radius * ridges), j, a * r, length + twist, light);
        if (i && k < sides) {
          const u = first + k,
            v = u + 1;
          wood.indices.push(u - sides - 1, u, v, v, v - sides - 1, u - sides - 1);
        }
      }
    }
    return nodes;
  }
  // Fold the nearest leaves and sprays along their spine. A sheet cell
  // contains one leaf, an alternating twig or a larger distant spray.
  function foliage(base: Joint, dir: Point, len: number, light: number, tile: number) {
    const axis = dir.clone().normalize();
    const right = axis
      .clone()
      .cross(forward)
      .normalize()
      .applyAxisAngle(axis, jitter() * 1.94);
    const curl = axis
      .clone()
      .cross(right)
      .multiplyScalar(len * (0.065 + rnd() * 0.096));
    // A spray is lit as part of the rounded mass it belongs to, not as a card.
    const soft = axis.clone().multiplyScalar(0.85).addScaledVector(up, 0.42).addScaledVector(curl.clone().normalize(), 0.45).normalize();
    const start = leaves.shade.length;
    const segments = tile === 0 ? 3 : tile === 1 ? 2 : 1;
    const phase = rnd() * 6.28;
    const swing = tile === 0 ? 0.44 : tile === 1 ? 0.31 : 0.219;
    const half = tile === 0 ? 0.289 : tile === 1 ? 0.421 : 0.5;
    const u = (tile % 2) * 0.5 + 0.25,
      v = tile < 2 ? 0.5 : 0;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const p = base.p
        .clone()
        .addScaledVector(axis, len * t)
        .addScaledVector(curl, 4 * t * (1 - t));
      for (const w of [-1, 1]) {
        leaves.point(
          p.clone().addScaledVector(right, w * len * half),
          base,
          u + 0.492 * half * w,
          v + 0.004 + 0.492 * t,
          light * (0.68 + 0.32 * t)
        );
        leaves.flutter.push(phase, swing);
        leaves.normals.push(soft.x, soft.y, soft.z);
      }
      if (i) {
        const k = start + 2 * i;
        leaves.indices.push(k - 2, k - 1, k, k - 1, k + 1, k);
      }
    }
  }
  // Loose tiers of leaves, with lighter, younger shoots at the top and
  // small hanging sprays breaking the lower silhouette against the sky.
  function fan(j: Joint, dir: Point, size: number, count: number, light: number, near = false) {
    const seed = rnd() * 6.28;
    for (let i = 0; i < count; i++) {
      const a = seed + i * 2.4;
      const shoot = new V(Math.cos(a), Math.sin(a) * 0.89 - 0.24, jitter() * 1.48)
        .addScaledVector(dir, 0.58)
        .normalize();
      const lit = light * (0.52 + 0.45 * rnd() + 0.46 * shoot.y);
      const fine = near && i % 3 === 1;
      foliage(j, shoot, size * (0.74 + 0.52 * rnd()) * (fine ? 0.84 : 1), lit, fine ? 1 : 2 + (i % 2));
    }
  }

  function crown(j: Joint, dir: Point, size: number, light: number, near: boolean) {
    const n = near ? 8 : 6;
    for (let k = 0; k < n; k++) {
      const a = k * 2.4 + rnd() * 0.7;
      const offset = new V(Math.cos(a), rnd() * 1.32 - 0.58, Math.sin(a)).addScaledVector(dir, 0.73).normalize();
      const { x, y, z } = offset.multiplyScalar(size * (0.35 + 0.47 * rnd()));
      const fork = limb(
        j,
        [
          [x * 0.48, y * 0.54 + 0.085 * size, z * 0.61],
          [x, y, z],
        ],
        0.026 * size,
        0.006,
        j.flex + 0.21,
        3
      );
      const exposure = light * (0.87 + (0.36 * y) / size);
      fan(fork[2], offset, size * (0.34 + 0.26 * rnd()), near ? 9 : 6, exposure, near);
      if (near) fan(fork[1], offset, 0.34 * size, 4, 0.62 * exposure, true);
    }
  }

  // Old field zelkovas. The heavy boughs fork at different heights, growing
  // outwards into the open field, then bending under the mass of new shoots.
  function fieldTree(x: number, z: number, size: number, mirror: number, near: boolean) {
    const spread = near ? (x < 0 ? 1 : 0.84) : 0.79;
    const scale = (dx: number, y: number, dz: number): Offset => [dx * size * mirror * spread, y * size, dz * size];
    const lean = near ? (x < 0 ? 0.11 : -0.6) : -0.24;
    const trunk = limb(
      root(x, z),
      [
        scale(0.09, 0.37, 0),
        scale(0.175 + lean * 0.18, 1.14, -0.18),
        scale(0.05 + lean * 0.58, 1.77, -0.13),
        scale(-0.097 + lean * 0.72, 2.25, -0.06),
        scale(-0.02 + lean, 2.66, 0.04),
        scale(-0.13 + lean, 3.19, 0.11),
        scale(-0.26 + lean, 3.45, 0.17),
        scale(-0.14 + lean * 0.84, 3.89, 0.09),
      ],
      0.287 * size,
      0.051 * size,
      0.16,
      near ? 12 : 7
    );
    const arms: [number, number, number, number, number][] = [
      [3, 2.04, 0.99, -1.34, 0.65],
      [4, -2.35, 1.16, 0.29, 0.68],
      [4, 2.36, 1.21, 0.61, 0.92],
      [5, -0.41, 1.64, 1.55, 0.78],
      [6, 0.67, 1.72, -1.58, 0.67],
      [6, -1.54, 1.46, -0.58, 0.94],
      [7, 1.58, 1.25, 0.83, 1.13],
      [8, -0.57, 1.34, 0.32, 1.16],
    ];
    for (const [i, dx, y, dz, light] of arms) {
      const u = dx + 0.57 * jitter(),
        v = y + 0.71 * jitter(),
        w = dz + 0.52 * jitter();
      const bough = limb(
        trunk[i],
        [
          scale(0.25 * u, 0.49 * v + 0.16, 0.32 * w),
          scale(0.47 * u, 0.6 * v + 0.48 * jitter(), 0.52 * w),
          scale(0.72 * u, 0.82 * v + 0.06, 0.75 * w + 0.19 * jitter()),
          scale(u, v, w),
        ],
        size * (0.157 - 0.011 * i),
        0.026 * size,
        0.49,
        near ? 7 : 5
      );
      for (const k of [2, 3, 4]) {
        const a = k * 2.38 + u * 1.5;
        const f = new V(
          0.85 * Math.cos(a) + u * 0.33 * mirror,
          0.31 + jitter() * 1.28,
          0.94 * Math.sin(a)
        ).normalize();
        const reach = (0.49 + rnd() * 0.54) * size * (near ? 1 : 0.86);
        const twig = limb(
          bough[k],
          [
            [f.x * reach * 0.61, (f.y + 0.34) * reach * 0.53, f.z * reach * 0.54],
            [f.x * reach, f.y * reach, f.z * reach],
          ],
          0.044 * size,
          0.014 * size,
          0.68,
          4
        );
        crown(twig[2], f, size * (0.8 + 0.29 * rnd()), light * (k === 2 ? 0.71 : 1), near);
        if (near && k === 3) {
          const s = Math.sign(u) * mirror;
          const fringe = limb(
            twig[1],
            [
              [0.25 * s, -0.13, 0.23],
              [0.33 * s, -0.36, 0.32],
            ],
            0.014,
            0.004,
            0.81,
            3
          );
          fan(fringe[2], new V(s, -0.24, 0.41), 0.36, 4, light * 0.92, true);
          pendant(fringe[1], new V(0.56 * s, -0.27, 0.14), 0.45, light * 1.22);
        }
      }
      if (near && i < 6) {
        const side = Math.sign(u);
        const shoot = limb(
          bough[1],
          [scale(0.41 * side, 0.16, 0.29), scale(0.54 * side, 0.43, 0.51), scale(0.78 * side, 0.59, 0.57)],
          0.036,
          0.009,
          0.64,
          4
        );
        fan(shoot[3], new V(side * mirror, 0.33, 0.2), 0.45, 6, 0.79, true);
        pendant(shoot[2], new V(0.65 * side * mirror, -0.14, 0.2), 0.54, 0.94);
      }
    }
  }

  // A few hand-placed hanging twigs nearest the lens carry individual blades.
  function pendant(j: Joint, dir: Point, size: number, light: number) {
    const offsets: Offset[] = [];
    for (let i = 1; i <= 6; i++) {
      const t = i / 6;
      offsets.push([
        size * (dir.x * t + 0.028 * jitter()),
        size * (dir.y * t - 0.42 * t * t),
        size * (dir.z * t + 0.056 * jitter()),
      ]);
    }
    const shoot = limb(j, offsets, 0.009, 0.0018, 0.98, 3);
    for (let i = 1; i <= 6; i++) {
      const side = i % 2 ? 1 : -1;
      const spread = new V(0.76 * side + dir.x * 0.63, -0.43 - 0.53 * rnd(), jitter() * 0.9);
      foliage(shoot[i], spread, 0.105 + 0.083 * rnd(), light * (0.61 + 0.67 * rnd()), 0);
      if (i === 6) foliage(shoot[i], new V(0.38 * dir.x, -1, 0.3), 0.137, light, 0);
    }
  }
  function overhang(j: Joint, span: number, count: number) {
    for (let i = 0; i < count; i++) {
      const a = i * 2.4 + rnd();
      const v = new V(0.36 + 0.8 * Math.cos(a), jitter() * 0.79 - 0.15, jitter() * 1.74)
        .normalize()
        .multiplyScalar(span * (0.44 + 0.56 * rnd()));
      const nodes = limb(
        j,
        [
          [v.x * 0.55, v.y * 0.38 + 0.06, v.z * 0.61],
          [v.x, v.y, v.z],
        ],
        0.023,
        0.005,
        0.66,
        4
      );
      const light = 0.65 + 0.4 * rnd() + 0.25 * v.y;
      fan(nodes[1], v, 0.236, 4, light * 0.77, true);
      fan(nodes[2], v, 0.33, 5, light, true);
      pendant(
        nodes[2],
        new V(0.83 * Math.sin(a), -0.26 + rnd() * 0.6, 0.43 * Math.cos(a)),
        0.31 + 0.24 * rnd(),
        light
      );
    }
  }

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

  // At the horizon, one bent stem and several sprays suffice per tier.
  function thicket(x: number, z: number, h: number) {
    const lean = h * jitter() * 0.68;
    const nodes = limb(
      root(x, z),
      [
        [lean * 0.38, h * 0.38, h * 0.06],
        [lean, h * 0.71, -h * 0.04],
      ],
      h * 0.044,
      h * 0.012,
      0.45,
      4
    );
    const angle = rnd() * 6.28;
    for (let i = 0; i < 7; i++) {
      const a = angle + i * 2.4;
      const dx = 0.33 * Math.cos(a),
        dz = 0.33 * Math.sin(a);
      const dir = new V(dx, 0.09 + rnd() * 0.26, dz);
      const twig = limb(nodes[i < 4 ? 1 : 2], [[dx * h, dir.y * h, dz * h]], 0.024 * h, 0.004, 0.74, 3);
      fan(twig[1], dir, h * (0.24 + 0.12 * rnd()), 6, i < 4 ? 0.47 : 0.91);
    }
  }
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
  return { wood: wood.geometry(), leaves: leaves.geometry() };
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
