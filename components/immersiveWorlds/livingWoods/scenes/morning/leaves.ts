import * as THREE from 'three';
import { seeded } from '../../../shared/render/noise';
import { drawSheets } from './kit';

/*
 * The garden's leaves and flowers. Each spray is modelled leaf by leaf -
 * folded along the midrib, curled, veined - and drawn once from above into an
 * atlas of colour and slope. Crowns and shrubs are then dressed with cards
 * that show these sprays, so a leaf keeps its outline, veins and gloss at a
 * fraction of its triangles.
 */

export const CELL = { broadA: 0, broadB: 1, small: 2, hydrangea: 3, mophead: 4, rose: 5, daisy: 6, ivy: 7 } as const;
const COLUMNS = 4, ROWS = 2, SIZE = 512;

/** Atlas rectangle of a cell: u0, v0, width, height. */
export function cellRect(cell: number): [number, number, number, number] {
  const inset = 0.004;
  return [(cell % COLUMNS) / COLUMNS + inset, Math.floor(cell / COLUMNS) / ROWS + inset, 1 / COLUMNS - inset * 2, 1 / ROWS - inset * 2];
}

function modelSprays() {
  const random = seeded(4711), range = (a: number, b: number) => a + random() * (b - a);
  const position: number[] = [], normal: number[] = [], color: number[] = [], blade: number[] = [], index: number[] = [];
  const v = new THREE.Vector3(), n = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler();
  let ox = 0, oy = 0;
  const point = (x: number, y: number, z: number, nx: number, ny: number, nz: number, c: THREE.Color, across: number, along: number, kind: number) => {
    // Nothing may leave its cell.
    position.push(ox + THREE.MathUtils.clamp(x, -0.97, 0.97), oy + THREE.MathUtils.clamp(y, -0.99, 0.97), z);
    if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
    // Leaves lying under others are in their shade.
    const under = kind === 1 ? 0.74 + 0.40 * THREE.MathUtils.clamp((z + 0.1) / 0.45, 0, 1) : 1;
    normal.push(nx, ny, nz); color.push(c.r * under, c.g * under, c.b * under); blade.push(across, along, kind);
    return position.length / 3 - 1;
  };
  interface Blade { length: number; width: number; fold: number; curl: number; kind: number; teeth?: number; tip?: number; belly?: number }
  /** One leaf or petal growing from (x, y, z) toward `turn` (0 is up), pitched toward the eye by `pitch` and rolled. */
  const leaf = (x: number, y: number, z: number, turn: number, pitch: number, roll: number, c: THREE.Color, o: Blade) => {
    q.setFromEuler(e.set(pitch, roll, -turn, 'ZXY'));
    const rows = 9, sides = [-1, -0.55, 0, 0.55, 1], base = position.length / 3;
    const at = (s: number, t: number, out: THREE.Vector3) => {
      const outline = Math.pow(Math.sin(Math.PI * Math.pow(t, o.belly ?? 0.72)), o.tip ?? 0.8), w = o.width * 0.5 * Math.max(outline, 0) * (1 + (o.teeth ?? 0) * (Math.abs(s) > 0.9 ? (Math.floor(t * 40) % 2 ? 1 : -1) : 0));
      return out.set(s * w, t * o.length, Math.abs(s) * w * o.fold - o.curl * t * t * o.length + Math.sin(t * 9 + s * 2) * o.width * 0.02);
    };
    const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
    for (let r = 0; r <= rows; r++) for (const s of sides) {
      const t = r / rows; at(s, t, v);
      a.copy(at(s, Math.min(1, t + 0.03), d)).sub(at(s, Math.max(0, t - 0.03), b.set(0, 0, 0)));
      // The slope across the blade is that of its half: the fold makes two planes.
      b.set(1, 0, Math.sign(s || 0.0001) * o.fold);
      n.crossVectors(b, a).applyQuaternion(q);
      if (n.lengthSq() < 1e-12) n.set(0, 0, 1); n.normalize();
      v.applyQuaternion(q);
      point(x + v.x, y + v.y, z + v.z, n.x, n.y, n.z, c, s, t, o.kind);
    }
    for (let r = 0; r < rows; r++) for (let k = 0; k < 4; k++) { const i = base + r * 5 + k; index.push(i, i + 1, i + 5, i + 1, i + 6, i + 5); }
  };
  const twig = (points: [number, number, number][], width: number, c: THREE.Color) => {
    for (let i = 0; i < points.length - 1; i++) {
      const [ax, ay, az] = points[i], [bx, by, bz] = points[i + 1], l = Math.hypot(bx - ax, by - ay) || 1, px = -(by - ay) / l * width, py = (bx - ax) / l * width;
      const a = point(ax - px, ay - py, az, -0.5, 0, 0.8, c, 0, 0, 3), b = point(ax + px, ay + py, az, 0.5, 0, 0.8, c, 0, 0, 3), d = point(bx + px * 0.8, by + py * 0.8, bz, 0.5, 0, 0.8, c, 0, 0, 3), f = point(bx - px * 0.8, by - py * 0.8, bz, -0.5, 0, 0.8, c, 0, 0, 3);
      index.push(a, b, d, a, d, f);
    }
  };
  const cell = (id: number) => { ox = (id % COLUMNS) * 2 - (COLUMNS - 1); oy = Math.floor(id / COLUMNS) * 2 - (ROWS - 1); };
  const c = new THREE.Color(), wood = new THREE.Color(0.13, 0.085, 0.045);
  const green = (r: number, g: number, b: number, vary = 0.3) => { const m = 1 + (random() - 0.5) * vary * 2, warm = random() * 0.35; return c.setRGB(r * m * (1 + warm), g * m, b * m); };

  // Glossy oval leaves set by turns along a twig and its side shoots, like a persimmon's.
  for (const id of [CELL.broadA, CELL.broadB]) {
    cell(id);
    const bend = id ? 0.20 : -0.14, spine = (t: number): [number, number, number] => [Math.sin(t * 2.2) * bend, -1 + t * 1.5, -0.1];
    twig([0, 0.25, 0.5, 0.75, 1].map(spine), 0.016, wood);
    const oval = (x: number, y: number, z: number, turn: number, size: number) => leaf(x, y, z, turn, range(-0.85, 0.45), range(-0.75, 0.75), green(0.070, 0.150, 0.032, 0.22), { length: range(0.36, 0.46) * size, width: range(0.21, 0.26) * size, fold: range(0.10, 0.30), curl: range(0.02, 0.30), kind: 1, belly: 0.86, tip: 0.66 });
    const shoot = (from: [number, number, number], turn: number, length: number, count: number, z: number) => {
      const at = (t: number): [number, number, number] => [from[0] + Math.sin(turn + t * 0.3) * length * t, from[1] + Math.cos(turn + t * 0.3) * length * t, from[2] + z * t];
      twig([0, 0.5, 1].map(at), 0.010, wood);
      for (let i = 0; i < count; i++) { const t = (i + 0.7) / count, [x, y, h] = at(t), side = i % 2 ? 1 : -1; oval(x, y, h + random() * 0.1, turn + side * range(0.55, 1.25) * (1 - t * 0.35), 1.02 - t * 0.12); }
      const [x, y, h] = at(1); oval(x, y, h + 0.12, turn + range(-0.2, 0.2), 0.92);
    };
    for (const [t, side, length, count] of [[0.20, 1, 0.62, 4], [0.34, -1, 0.66, 4], [0.52, 1, 0.60, 4], [0.66, -1, 0.50, 3]] as const) shoot(spine(t), side * range(0.85, 1.15), length, count, random() * 0.2);
    for (let i = 0; i < 6; i++) { const t = 0.40 + i * 0.11, [x, y] = spine(Math.min(1, t)); oval(x, y, 0.1 + random() * 0.15, (i % 2 ? 1 : -1) * range(0.4, 1.1), 0.95); }
    oval(...(spine(1).slice(0, 2) as [number, number]), 0.3, 0.08, 0.95);
  }

  // Close-set small leaves for clipped shrubs.
  cell(CELL.small);
  for (let k = 0; k < 9; k++) {
    const lean = (k - 4) * 0.23, length = 1.75 - Math.abs(k - 4) * 0.13, z = random() * 0.25, spine = (t: number): [number, number, number] => [Math.sin(lean) * t * length * 0.85, -1 + Math.cos(lean) * t * length, z];
    twig([0, 0.5, 1].map(spine), 0.010, wood);
    for (let i = 0; i < 17; i++) {
      const t = 0.12 + i * 0.052, [x, y] = spine(t), side = i % 2 ? 1 : -1;
      leaf(x, y, z + random() * 0.12, lean + side * range(0.4, 1.15), range(-0.7, 0.4), range(-0.6, 0.6), green(0.056 + t * 0.022, 0.126 + t * 0.044, 0.034), { length: range(0.15, 0.24), width: range(0.08, 0.115), fold: 0.25, curl: range(0, 0.3), kind: 1, tip: 0.7 });
    }
  }

  // Big toothed hydrangea leaves.
  cell(CELL.hydrangea);
  twig([[0, -1, -0.1], [0.03, -0.3, -0.1], [-0.02, 0.35, -0.1]], 0.02, new THREE.Color(0.10, 0.15, 0.05));
  for (let i = 0; i < 13; i++) {
    const t = i / 12, side = i % 2 ? 1 : -1;
    leaf(side * 0.02, -0.82 + t * 1.15, t * 0.25 + random() * 0.05, side * range(0.55, 1.5) * (1 - t * 0.55), range(-0.7, 0.1), range(-0.4, 0.4), green(0.072, 0.165, 0.040), { length: range(0.66, 0.86) * (1 - t * 0.18), width: range(0.36, 0.46) * (1 - t * 0.2), fold: 0.2, curl: range(0.1, 0.4), kind: 1, teeth: 0.05 });
  }

  // A mophead: florets of four petals crowded over a dome. White, so a card's tint can colour it.
  cell(CELL.mophead);
  for (let i = 0; i < 64; i++) {
    const y = 1 - (i + 0.5) / 64 * 1.02, r = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.39996 + range(-0.12, 0.12), x = Math.cos(a) * r, h = Math.sin(a) * r, away = Math.acos(Math.max(0, y));
    // `y` runs toward the eye here: the dome faces the card, and its florets turn away with it.
    const tone = (0.50 + 0.50 * Math.max(0, y)) * range(0.70, 1.10), cool = range(-0.07, 0.07), spin = random() * 1.57, reach = 0.76;
    for (let p = 0; p < 4; p++) {
      const turn = spin + p * 1.5708, toward = r > 0.01 ? (Math.sin(turn) * x + Math.cos(turn) * h) / r : 0;
      c.setRGB((0.80 + cool) * tone, 0.78 * tone, (0.80 - cool) * tone);
      leaf(x * reach, h * reach, y * 0.62 + i * 0.0006, turn, -toward * away * 0.72 + 0.12, 0, c, { length: range(0.19, 0.225), width: range(0.17, 0.20), fold: 0.10, curl: 0.16, kind: 2.2, tip: 0.42, belly: 1.0 });
    }
    c.setRGB(0.40 * tone, 0.46 * tone, 0.34 * tone);
    leaf(x * reach, h * reach - 0.018, y * 0.62 + 0.09, 0, 0, 0, c, { length: 0.036, width: 0.034, fold: 0, curl: 0, kind: 2, tip: 0.5 });
  }

  // A full garden rose: petals open wide outside and close in the heart.
  cell(CELL.rose);
  for (let ring = 0; ring < 7; ring++) {
    const t = ring / 6, petals = 8 - Math.floor(t * 3.4);
    for (let p = 0; p < petals; p++) {
      const turn = p / petals * 6.283 + ring * 0.83 + range(-0.1, 0.1), start = 0.04 * (1 - t), tone = 0.50 + 0.46 * (1 - t) + range(-0.05, 0.05);
      c.setRGB(0.92 * tone, 0.86 * tone, 0.84 * tone);
      leaf(Math.sin(turn) * start, Math.cos(turn) * start, t * 0.55, turn, 0.10 + t * 0.95, range(-0.12, 0.12), c, { length: 0.90 - t * 0.55, width: 0.78 - t * 0.42, fold: 0.16 + t * 0.35, curl: 0.22 - t * 0.55, kind: 2, tip: 0.42, belly: 1.15 });
    }
  }

  // Shasta daisy.
  cell(CELL.daisy);
  for (let ring = 0; ring < 2; ring++) for (let p = 0; p < 15; p++) {
    const turn = (p + ring * 0.5) / 15 * 6.283 + range(-0.06, 0.06), tone = ring ? 1 : 0.74;
    c.setRGB(0.86 * tone, 0.87 * tone, 0.85 * tone);
    leaf(Math.sin(turn) * 0.16, Math.cos(turn) * 0.16, ring * 0.06, turn, range(-0.14, 0.14), 0, c, { length: range(0.70, 0.79), width: 0.215, fold: 0.10, curl: range(0, 0.18), kind: 2, tip: 0.36, belly: 1.2 });
  }
  for (let i = 0; i < 190; i++) {
    const r = Math.sqrt(i / 190) * 0.27, a = i * 2.39996, tone = 0.65 + 0.4 * (1 - r / 0.27) * random() + 0.2 * random();
    c.setRGB(0.84 * tone, 0.50 * tone, 0.045 * tone);
    leaf(Math.cos(a) * r, Math.sin(a) * r - 0.015, 0.3 - r * 0.4, 0, 0, 0, c, { length: 0.040, width: 0.036, fold: -0.5, curl: 0, kind: 2, tip: 0.5 });
  }

  // Overlapping ivy and ground leaves.
  cell(CELL.ivy);
  for (let i = 0; i < 46; i++) {
    const r = Math.sqrt((i + 0.5) / 46) * 0.74, a = i * 2.39996;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    leaf(x, y + 0.12, random() * 0.3, Math.PI + range(-0.9, 0.9), range(0.1, 0.8), range(-0.4, 0.4), green(0.058, 0.128, 0.034), { length: range(0.26, 0.38), width: range(0.24, 0.33), fold: 0.18, curl: range(0, 0.2), kind: 1, belly: 0.5, tip: 0.75 });
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setAttribute('aBlade', new THREE.Float32BufferAttribute(blade, 3));
  geometry.setIndex(index);
  return geometry;
}

const SURFACE = /* glsl */ `
varying vec3 vN, vC, vBlade;
/** Raised midrib and side veins sweeping toward the tip. */
vec2 veins(vec3 blade) {
  float s = abs(blade.x), t = blade.y;
  float w = max(fwidth(blade.x), 1e-4);
  float mid = 1.0 - smoothstep(0.035, 0.035 + w * 1.5 + 0.03, s);
  float k = (t - s * 0.22) * 9.0, f = abs(fract(k) - 0.5) * 2.0, fw = max(fwidth(k) * 2.0, 1e-4);
  float side = (1.0 - smoothstep(0.10, 0.10 + fw + 0.12, f)) * smoothstep(0.02, 0.12, s) * (1.0 - smoothstep(0.7, 1.0, s));
  return vec2(mid, side);
}
`;

export interface LeafAtlas { map: THREE.Texture; normals: THREE.Texture; draw(renderer: THREE.WebGLRenderer): void; dispose(): void }

export function createLeafAtlas(): LeafAtlas {
  const make = () => new THREE.WebGLRenderTarget(COLUMNS * SIZE, ROWS * SIZE, { samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4 });
  const color = make(), slope = make();
  return {
    map: color.texture, normals: slope.texture,
    draw(renderer) {
      const geometry = modelSprays();
      const program = (body: string) => new THREE.ShaderMaterial({
        vertexColors: true, side: THREE.DoubleSide, toneMapped: false,
        vertexShader: 'attribute vec3 aBlade; varying vec3 vN, vC, vBlade; void main() { vN = normal; vC = color; vBlade = aBlade; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `${SURFACE}\nvoid main() { ${body} }`,
      });
      drawSheets(renderer, geometry, COLUMNS, ROWS, [
        { into: color, background: new THREE.Color(0.30, 0.42, 0.20), material: program(/* glsl */ `
          vec3 c = vC; vec2 v = veins(vBlade);
          if (vBlade.z < 1.5) {
            c = mix(c, c * vec3(1.9, 1.7, 1.5) + vec3(0.02, 0.03, 0.005), v.x * 0.55 + v.y * 0.22);
            c *= 0.90 + 0.18 * smoothstep(0.0, 0.8, abs(vBlade.x)) - 0.10 * (1.0 - smoothstep(0.0, 0.35, vBlade.y));
          } else if (vBlade.z < 2.5) c *= (vBlade.z > 2.1 ? 0.52 + 0.52 * smoothstep(0.05, 0.75, vBlade.y) : 0.80 + 0.22 * smoothstep(0.0, 0.55, vBlade.y)) - 0.05 * sin(vBlade.x * 16.0) * (1.0 - smoothstep(0.2, 0.8, fwidth(vBlade.x) * 8.0));
          gl_FragColor = vec4(sqrt(clamp(c, 0.0, 1.0)), 1.0);`) },
        { into: slope, background: new THREE.Color(0.5, 0.5, 1), material: program(/* glsl */ `
          vec3 n = normalize(vN); vec2 v = veins(vBlade);
          if (vBlade.z > 1.5) n = normalize(vec3(n.xy * (vBlade.z > 2.1 ? 1.0 : 0.55), n.z));
          if (vBlade.z < 1.5) n = normalize(n + vec3(-sign(vBlade.x) * 0.25 * v.x, 0.35 * v.y, 0.0));
          gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);`) },
      ]);
      geometry.dispose();
    },
    dispose() { color.dispose(); slope.dispose(); },
  };
}

// ---- Cards ---------------------------------------------------------------------------------------------

/** Collects cards of many plants into one geometry with one material. */
export class CardBatch {
  private readonly data = { position: [] as number[], normal: [] as number[], uv: [] as number[], color: [] as number[], wind: [] as number[], phase: [] as number[] };
  private readonly index: number[] = [];
  private readonly right = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly n = new THREE.Vector3();

  /**
   * A card rooted at `root`, growing along `up` and showing its face toward
   * `face`. `heart` is the middle of the plant: shading follows the plant's
   * mass, not each card's plane.
   */
  add(o: { root: THREE.Vector3; up: THREE.Vector3; face: THREE.Vector3; size: number; width?: number; cell: number; heart: THREE.Vector3; round: number; color: THREE.Color; wind: [number, number, number]; phase: [number, number]; droop?: number; flip?: boolean; rise?: number; dome?: number }) {
    const { data, index, right, at, n } = this, base = data.position.length / 3, [u0, v0, du, dv] = cellRect(o.cell);
    right.crossVectors(o.up, o.face).normalize();
    const width = o.width ?? o.size, rise = o.rise ?? 0;
    for (let r = 0; r <= 2; r++) for (let c = 0; c <= 2; c++) {
      const u = c / 2, v = r / 2, x = (u - 0.5) * width, bend = -(o.droop ?? 0.14) * v * v * o.size + Math.pow((u - 0.5) * 2, 2) * o.size * 0.07 - (o.dome ?? 0) * o.size * (Math.pow(u * 2 - 1, 2) + Math.pow(v * 2 - 1, 2));
      at.copy(o.root).addScaledVector(right, x).addScaledVector(o.up, (v - rise) * o.size).addScaledVector(o.face, bend);
      n.copy(at).sub(o.heart).normalize().multiplyScalar(o.round).addScaledVector(o.face, 1 - o.round).normalize();
      data.position.push(at.x, at.y, at.z); data.normal.push(n.x, n.y, n.z);
      data.uv.push(u0 + (o.flip ? 1 - u : u) * du, v0 + v * dv);
      data.color.push(o.color.r, o.color.g, o.color.b);
      data.wind.push(o.wind[0], o.wind[1], o.wind[2] * (0.3 + 0.7 * v)); data.phase.push(o.phase[0], o.phase[1]);
    }
    for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) { const a = base + r * 3 + c; index.push(a, a + 1, a + 3, a + 1, a + 4, a + 3); }
  }

  build() {
    const { data } = this, geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(data.color, 3));
    geometry.setAttribute('aWind', new THREE.Float32BufferAttribute(data.wind, 3));
    geometry.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(data.phase, 2));
    geometry.setIndex(this.index);
    return geometry;
  }
}
