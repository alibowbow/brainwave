import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createPlasterMaterial, glslFloat, patchSurface } from '../../shared/render/interiorSurface';
import { applyFabricSurface } from '../../shared/render/fabricSurface';
import { createWoodMaterial } from '../../shared/render/woodSurface';
import { seeded } from '../../shared/render/noise';
import { cushion, taperedTube, withLocalFrame } from '../geometry';
import { BARS, BED, GLASS_Z, ROOM, SHEER_Z, WIN } from './plan';
import { clothSurface, linen, wander } from './cloth';
import { stillSurface } from './stillRoom';

/*
 * The bedroom around the bed: plastered walls with a panelled dado, a deep
 * timber window, floor-length linen curtains, an oak floor and a wool rug, a
 * tub chair with a plant beside it, and the bedside table.
 */

export type Mode = { lit: boolean };
export type Add = (geometry: THREE.BufferGeometry, material: THREE.Material, shadow?: boolean) => THREE.Mesh;

const euler = new THREE.Euler(), turn = new THREE.Quaternion(), matrix = new THREE.Matrix4();
export function place<T extends THREE.BufferGeometry>(geometry: T, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  geometry.applyMatrix4(matrix.compose(new THREE.Vector3(x, y, z), turn.setFromEuler(euler.set(rx, ry, rz)), new THREE.Vector3(sx, sy, sz)));
  return geometry;
}
/** Joinery: a true box with softened edges. */
export const board = (w: number, h: number, d: number, edge = .004, steps = 2) => new RoundedBoxGeometry(w, h, d, steps, Math.min(edge, w * .49, h * .49, d * .49));
export const lathe = (profile: Array<[number, number]>, around = 64, smooth = 0) => {
  const points = profile.map(([r, y]) => new THREE.Vector2(r, y));
  return new THREE.LatheGeometry(smooth ? new THREE.SplineCurve(points).getPoints(smooth).map(p => p.setX(Math.max(0, p.x))) : points, around);
};
/** A flat sheet with enough points to take relief and shadow evenly. */
const sheet = (w: number, h: number) => new THREE.PlaneGeometry(w, h);

/** Brushed eggshell paint over timber: thin brush lines, a soft shine. */
const paintedTimber = (key: string, color: string, mode: Mode) => stillSurface(patchSurface(new THREE.MeshPhysicalMaterial({ color, roughness: .46, clearcoat: .25, clearcoatRoughness: .3 }), {
  key: `sleep-paint|${key}`,
  color: `float pnBrush = bwNoise(vec3(vSurface.x * 90.0, vSurface.y * 90.0, vSurface.z * 90.0) * vec3(1.0, 0.06, 1.0)) * bwResolve(length(fwidth(vSurface)) * 90.0);
float pnAge = bwFbm3(vSurface * 2.3);
diffuseColor.rgb *= 0.98 + 0.05 * pnAge + 0.02 * pnBrush;`,
  height: 'pnBrush * 0.00005 + pnAge * 0.0003',
  roughness: 'roughnessFactor = clamp(roughnessFactor + 0.08 * pnAge, 0.2, 1.0);',
}), {}, mode);

export function buildRoom(add: Add, mode: Mode) {
  const width = ROOM.x1 - ROOM.x0, depth = ROOM.z1 - ROOM.z0, midX = (ROOM.x0 + ROOM.x1) / 2, midZ = (ROOM.z0 + ROOM.z1) / 2;
  const wall = stillSurface(createPlasterMaterial('#bfb4a4', { key: 'sleep-wall-2', floorY: 0, stains: .25, bump: .75 }), {}, mode);
  const ceiling = stillSurface(createPlasterMaterial('#cfc8bc', { key: 'sleep-ceiling-2', stains: .12, bump: .5 }), {}, mode);
  const trim = paintedTimber('trim', '#bdb4a6', mode), sash = paintedTimber('sash', '#d2cabd', mode);
  const oak = stillSurface(createWoodMaterial('#8d6c4e', { key: 'sleep-floor-2', axis: 'z', rings: 11, figure: .5, pores: .35, wear: .3, varnish: .4, roughness: .46, planks: { width: .165, length: 1.9, bevel: .003, tone: .34 } }), {}, mode);

  // Window wall in four pieces around the opening, then its deep reveal.
  const z = ROOM.z0;
  add(place(sheet(WIN.x0 - ROOM.x0, ROOM.height), (ROOM.x0 + WIN.x0) / 2, ROOM.height / 2, z), wall, false);
  add(place(sheet(ROOM.x1 - WIN.x1, ROOM.height), (ROOM.x1 + WIN.x1) / 2, ROOM.height / 2, z), wall, false);
  add(place(sheet(WIN.x1 - WIN.x0, WIN.y0), (WIN.x0 + WIN.x1) / 2, WIN.y0 / 2, z), wall, false);
  add(place(sheet(WIN.x1 - WIN.x0, ROOM.height - WIN.y1), (WIN.x0 + WIN.x1) / 2, (ROOM.height + WIN.y1) / 2, z), wall, false);
  add(place(sheet(depth, ROOM.height), ROOM.x0, ROOM.height / 2, midZ, 0, Math.PI / 2), wall, false);
  add(place(sheet(depth, ROOM.height), ROOM.x1, ROOM.height / 2, midZ, 0, -Math.PI / 2), wall, false);
  add(place(sheet(width, depth), midX, 0, midZ, -Math.PI / 2), oak, false).name = 'sleep-floor';
  add(place(sheet(width, depth), midX, ROOM.height, midZ, Math.PI / 2), ceiling, false);
  const reveal = z - GLASS_Z + .02, inner = z - reveal / 2;
  for (const [x, ry] of [[WIN.x0, Math.PI / 2], [WIN.x1, -Math.PI / 2]] as const) add(place(sheet(reveal, WIN.y1 - WIN.y0), x, (WIN.y0 + WIN.y1) / 2, inner, 0, ry), trim, false);
  add(place(sheet(WIN.x1 - WIN.x0, reveal), (WIN.x0 + WIN.x1) / 2, WIN.y1, inner, Math.PI / 2), trim, false);

  // Architrave, sill and apron.
  const wx = (WIN.x0 + WIN.x1) / 2, wy = (WIN.y0 + WIN.y1) / 2, ww = WIN.x1 - WIN.x0, wh = WIN.y1 - WIN.y0;
  for (const x of [WIN.x0 - .05, WIN.x1 + .05]) { add(place(board(.1, wh + .1, .026, .008), x, wy + .05, z + .013), trim, false); add(place(board(.022, wh + .1, .04, .008), x + Math.sign(x - wx) * .042, wy + .05, z + .02), trim, false); }
  add(place(board(ww + .24, .11, .03, .008), wx, WIN.y1 + .055, z + .015), trim, false); add(place(board(ww + .3, .026, .055, .01), wx, WIN.y1 + .12, z + .027), trim, false);
  add(place(board(ww + .26, .035, reveal + .06, .012, 3), wx, WIN.y0 - .012, z - reveal / 2 + .03), trim, false);
  add(place(board(ww + .16, .08, .022, .008), wx, WIN.y0 - .07, z + .011), trim, false);
  // Two casements: stiles, rails and slim glazing bars, with a brass catch between them.
  const g = GLASS_Z + .02;
  for (const side of [-1, 1]) {
    const outer = side < 0 ? WIN.x0 : WIN.x1, meet = wx, x = (outer + meet) / 2, w = Math.abs(meet - outer);
    add(place(board(.055, wh, .05, .007), outer - side * .0275, wy, g), sash, false);
    add(place(board(.05, wh, .056, .007), meet + side * .0255, wy, g + .004), sash, false);
    for (const y of [WIN.y0 + .035, WIN.y1 - .03]) add(place(board(w - .1, y < wy ? .07 : .06, .05, .007), x, y, g), sash, false);
    add(place(board(.022, wh - .12, .036, .006), BARS.x[side < 0 ? 1 : 2][0], wy, g), sash, false);
    for (const [y] of BARS.y) add(place(board(w - .1, .022, .036, .006), x, y, g), sash, false);
  }
  const brass = metal('#b98f52', .3, mode);
  add(place(lathe([[0, 0], [.017, .001], [.017, .006], [.007, .01], [.007, .03], [0, .031]], 24), wx + .025, wy - .16, g + .032, Math.PI / 2), brass, false);
  add(place(taperedTube([new THREE.Vector3(0, 0, 0), new THREE.Vector3(.01, -.03, .004), new THREE.Vector3(.006, -.085, .006)], t => .0065 - t * .002, 14, 10), wx + .025, wy - .16, g + .062), brass, false);

  // Skirting, dado panels and cornice.
  const runs: Array<[number, number, number, number, number]> = [[(ROOM.x0 + WIN.x0 - .1) / 2, z, WIN.x0 - .1 - ROOM.x0, 0, 1], [(ROOM.x1 + WIN.x1 + .1) / 2, z, ROOM.x1 - WIN.x1 - .1, 0, 1], [ROOM.x0, midZ, depth, Math.PI / 2, 9], [ROOM.x1, midZ, depth, -Math.PI / 2, 9], [wx, z, ww + .2, 0, 2]];
  for (const [x, at, length, ry, panels] of runs) {
    const put = (piece: THREE.BufferGeometry, along: number, y: number, out: number) => add(place(place(piece, along, y, out), x, 0, at, 0, ry), trim, false);
    put(board(length, .15, .02, .005), 0, .075, .01); put(board(length, .022, .03, .009), 0, .155, .015);
    const low = panels === 2;
    if (!low) { put(board(length, .03, .034, .011), 0, .93, .017); put(board(length, .05, .014, .005), 0, .895, .007); }
    const each = length / panels;
    for (let i = 0; i < panels; i++) {
      const middle = (i + .5) * each - length / 2, w = each - .16, h = low ? 0 : .54, y = .53;
      if (h < .1 || w < .12) continue;
      for (const s of [-1, 1]) { put(board(.02, h, .014, .006), middle + s * w / 2, y, .007); put(board(w + .02, .02, .014, .006), middle, y + s * h / 2, .007); }
    }
    for (const [h, out, y] of [[.05, .05, .025], [.03, .034, .062], [.035, .02, .092]]) put(board(length, h, out * 2, .012), 0, ROOM.height - y, 0);
  }
  return { trim, brass, wall };
}

export const metal = (color: string, roughness: number, mode: Mode) => stillSurface(patchSurface(new THREE.MeshStandardMaterial({ color, metalness: 1, roughness }), {
  key: `sleep-metal|${color}`, color: 'float mtN = bwFbm3(vSurfaceWorld * 21.0); diffuseColor.rgb *= 0.86 + 0.2 * mtN;', roughness: 'roughnessFactor = clamp(roughnessFactor + 0.16 * mtN, 0.14, 1.0);',
}), {}, mode);

/** Heavy linen curtains that fall to the floor in deep, uneven folds, on rings along a slim rod. */
export function hangCurtains(add: Add, mode: Mode) {
  const cloth = linen('#8b8f92', { key: 'drapes', crumple: .0022, creases: 5, threads: 900, slub: 1, sheen: .3, through: .06, pattern: `lnColour *= mix(0.86, 1.0, smoothstep(0.0, 0.004, abs(lnUv.y - 2.62) - 0.001));` }, mode);
  const brass = metal('#8f7043', .34, mode), z = ROOM.z0 + .285, top = 2.8, rod = z + .015;
  for (const [x0, x1, seed] of [[-1.86, -1.12, 3.1], [.82, 1.5, 9.4]] as const) {
    const cols = 150, rows = 46, folds = 7, points = new Float64Array(cols * rows * 3), width = (x1 - x0) * 2.1, wide = x1 - x0;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const u = i / (cols - 1), v = j / (rows - 1), head = THREE.MathUtils.smoothstep(v, .0, .13), foot = THREE.MathUtils.smoothstep(v, .86, 1);
      // Folds drift and merge on the way down; each has its own depth. None tucks behind the next: the sliver left showing would be thinner than a pixel and break up.
      const turnAt = (u * folds + .3 * wander(u * 3.1, v * 1.1, seed) * head + .1 * wander(u * 9, v * 2.2, seed + 2) * head) * Math.PI * 2;
      const deep = (.028 + head * .027) * (1 + .5 * wander(Math.floor(u * folds + .25) * 1.7, v * .8, seed + 5)) * (1 + foot * .25);
      const x = x0 + wide * u + Math.sin(turnAt * 2) * deep * .08 * head + (u - .5) * .07 * foot + .02 * wander(v * 1.3, u, seed + 8) * head;
      points.set([x, Math.max(.012, top - v * (top - .006) + .012 * wander(u * 6, 1, seed) * foot), z + Math.sin(turnAt) * deep + foot * .02], (j * cols + i) * 3);
    }
    add(clothSurface(points, cols, rows, width, top, 2), cloth).name = 'sleep-curtain';
    for (let i = 0; i < folds; i++) {
      const x = x0 + wide * (i + .25) / folds;
      add(place(new THREE.TorusGeometry(.021, .0028, 8, 28), x, 2.835, rod, 0, Math.PI / 2 + .25 * wander(i * 3.3, 1, seed)), brass);
    }
  }
  add(place(new THREE.CylinderGeometry(.0125, .0125, 3.62, 20), -.17, 2.85, rod, 0, 0, Math.PI / 2), brass);
  // A slimmer rod behind it carries the sheers.
  add(place(new THREE.CylinderGeometry(.007, .007, 3.44, 14), -.17, 2.812, SHEER_Z - .026, 0, 0, Math.PI / 2), brass);
  for (const s of [-1, 1]) {
    add(place(lathe([[0, -.03], [.019, -.028], [.021, -.012], [.013, -.004], [.026, .012], [.029, .03], [.02, .05], [0, .058]], 28, 40), -.17 + s * 1.82, 2.85, rod, 0, 0, -s * Math.PI / 2), brass);
    add(place(board(.018, .018, rod - ROOM.z0, .005), -.17 + s * 1.72, 2.85, (rod + ROOM.z0) / 2), brass); add(place(lathe([[0, 0], [.034, 0], [.034, .006], [.02, .012], [0, .012]], 28), -.17 + s * 1.72, 2.85, ROOM.z0, Math.PI / 2), brass);
  }
}

/** Bed frame under the bedding: only its foot and rails are ever seen. */
export function buildBedFrame(add: Add, mode: Mode) {
  const walnut = stillSurface(createWoodMaterial('#6a452c', { key: 'sleep-bed', axis: 'x', rings: 34, figure: .75, pores: .5, wear: .1, varnish: .35, roughness: .42 }), {}, mode);
  const cotton = linen('#c9c4ba', { key: 'mattress', crumple: .001, slub: .2 }, mode), x = (BED.x0 + BED.x1) / 2, w = BED.x1 - BED.x0;
  add(place(board(w + .1, .17, .045, .014, 4), x, .25, BED.z0 - .045), walnut);
  for (const s of [-1, 1]) { add(place(board(.045, .17, BED.z1 - BED.z0, .014, 4), x + s * (w / 2 + .028), .25, (BED.z0 + BED.z1) / 2), walnut); add(place(board(.075, .3, .075, .02, 4), x + s * (w / 2 + .012), .15, BED.z0 - .03), walnut); }
  add(place(board(w - .03, .3, BED.z1 - BED.z0 - .03, .06, 5), x, .4, (BED.z0 + BED.z1) / 2), cotton);
}

export function layRug(add: Add, mode: Mode) {
  const wool = applyFabricSurface(new THREE.MeshStandardMaterial({ color: '#a4998a', roughness: .98, side: THREE.DoubleSide }), {
    key: 'sleep-rug-2', weave: 'knit', threads: [58, 96], heather: 1, threadContrast: 1, fuzz: 1, depth: .004,
    pattern: `// Two quiet bands near each end and a fine diamond lattice between them.
vec2 rgAt = fbUv; float rgEnd = min(rgAt.x, ${glslFloat(3.5)} - rgAt.x);
float rgBand = smoothstep(0.006, 0.0, abs(abs(rgEnd - 0.3) - 0.05)) + smoothstep(0.02, 0.012, abs(rgEnd - 0.3));
vec2 rgCell = abs(fract(rgAt * vec2(2.6, 2.6)) - 0.5); float rgLine = smoothstep(0.016, 0.006, abs(rgCell.x + rgCell.y - 0.5)) * step(0.46, rgEnd);
fbBase *= 1.0 - 0.42 * clamp(rgBand + rgLine * 0.8, 0.0, 1.0);`,
  });
  const cols = 90, rows = 60, points = new Float64Array(cols * rows * 3);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const u = i / (cols - 1), v = j / (rows - 1), x = -2.45 + u * 3.5, z = -1.78 + v * 2.6;
    points.set([x + .008 * wander(v * 6, 3, 1), .016 + .006 * Math.max(0, wander(u * 5, v * 5, 2)), z + .01 * wander(u * 7, 5, 1)], (j * cols + i) * 3);
  }
  add(clothSurface(points, cols, rows, 3.5, 2.6, 1), stillSurface(wool, { sheen: .5 }, mode)).name = 'sleep-rug';
}

/** A tub chair in looped wool, turned a little toward the window. */
export function buildChair(add: Add, mode: Mode, at: THREE.Vector3, ry: number) {
  const loops = stillSurface(patchSurface(new THREE.MeshStandardMaterial({ color: '#b3a796', roughness: .97 }), {
    key: 'sleep-boucle',
    color: `vec3 bcP = vSurfaceWorld * 105.0; float bcSeen = bwResolve(length(fwidth(bcP)) * 0.8);
float bcLoop = 1.0 - abs(bwNoise(bcP + 0.8 * bwNoise(bcP * 0.4))); bcLoop = mix(0.62, bcLoop * bcLoop, bcSeen);
diffuseColor.rgb *= 0.55 + 0.6 * bcLoop + 0.1 * bwFbm3(vSurfaceWorld * 5.0);`,
    height: 'bcLoop * 0.004',
  }), { sheen: .6 }, mode);
  const oak = stillSurface(createWoodMaterial('#7c5535', { key: 'sleep-leg', axis: 'y', localFrame: true, rings: 40, figure: .6, varnish: .3, roughness: .45 }), {}, mode);
  const set = (geometry: THREE.BufferGeometry, material: THREE.Material) => add(place(geometry, at.x, at.y, at.z, 0, ry), material);
  // The shell: a padded wall swept round the seat, high behind and falling to the arms.
  const steps = 72, ring = 28, position: number[] = [], index: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const s = i / steps * 2 - 1, angle = s * 2.02, back = Math.cos(angle * .5) ** 2, high = .5 + .27 * THREE.MathUtils.smoothstep(back, .22, .85), end = Math.sqrt(Math.max(0, 1 - Math.max(0, (Math.abs(s) - .93) / .07) ** 2));
    for (let j = 0; j < ring; j++) {
      const a = j / ring * Math.PI * 2, c = Math.cos(a), n = Math.sin(a), round = (value: number, power: number) => Math.sign(value) * Math.abs(value) ** power;
      const thick = .066 * (.35 + .65 * end) * (1 + .12 * n), half = (high - .17) / 2 * (.9 + .1 * end), r = .375 + round(c, .75) * thick + Math.max(0, n) * .035 * back;
      position.push(Math.sin(angle) * r * 1.04, .17 + half + round(n, .55) * half, -Math.cos(angle) * r);
      if (i < steps) { const k = i * ring + j, m = i * ring + (j + 1) % ring; index.push(k, m, k + ring, m, m + ring, k + ring); }
    }
  }
  for (const [first, flip] of [[0, false], [steps * ring, true]] as const) {
    const centre = position.length / 3; let x = 0, y = 0, zz = 0;
    for (let j = 0; j < ring; j++) { x += position[(first + j) * 3] / ring; y += position[(first + j) * 3 + 1] / ring; zz += position[(first + j) * 3 + 2] / ring; }
    position.push(x, y, zz);
    for (let j = 0; j < ring; j++) { const k = first + j, m = first + (j + 1) % ring; index.push(...(flip ? [centre, k, m] : [centre, m, k])); }
  }
  const shell = new THREE.BufferGeometry(); shell.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); shell.setIndex(index); shell.computeVertexNormals();
  shell.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(position.length / 3 * 2), 2));
  set(shell, loops);
  set(place(cushion(.66, .19, .66, .34, 48, 4), 0, .37, .05), loops); set(place(cushion(.64, .14, .6, .3, 40, 7), 0, .24, .03), loops);
  for (const x of [-.24, .24]) for (const zz of [-.22, .27]) set(place(withLocalFrame(place(new THREE.CylinderGeometry(.021, .013, .2, 20, 4), 0, .1, 0)), x, 0, zz, zz > 0 ? .12 : -.12, 0, x > 0 ? .12 : -.12), oak);
  // A cushion and a folded shawl, so somebody lives here.
  set(place(cushion(.4, .36, .14, .42, 44, 11), .03, .57, -.13, -.32, .1, .06), linen('#6f7f86', { key: 'cushion', crumple: .002, creases: 9, slub: .8 }, mode));
}

/** Bedside table with two drawers and turned legs. */
export function buildTable(add: Add, mode: Mode, group: (geometry: THREE.BufferGeometry, material: THREE.Material, shadow?: boolean) => THREE.Mesh) {
  void add;
  const walnut = (axis: 'x' | 'y') => stillSurface(createWoodMaterial('#93683f', { key: `sleep-table-${axis}`, axis, localFrame: true, rings: 14, figure: .6, pores: .35, wear: .15, varnish: .45, roughness: .4 }), {}, mode);
  const across = walnut('x'), up = walnut('y'), brass = metal('#b98f52', .28, mode);
  const put = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, material: THREE.Material) => group(place(withLocalFrame(geometry), x, y, z), material);
  put(board(.56, .026, .46, .011, 4), 0, .577, 0, across);
  put(board(.5, .012, .4, .004), 0, .558, 0, across);
  put(board(.5, .3, .018, .004), 0, .402, -.19, across); put(board(.5, .016, .4, .004), 0, .26, 0, across);
  for (const s of [-1, 1]) put(board(.02, .3, .4, .005), s * .24, .402, 0, across);
  for (const y of [.478, .333]) {
    put(board(.448, .132, .02, .006, 3), 0, y, .192, across);
    group(place(lathe([[0, 0], [.008, 0], [.006, .008], [.012, .015], [.0125, .021], [.008, .026], [0, .027]], 28, 30), 0, y, .202, Math.PI / 2), brass);
  }
  for (const x of [-.215, .215]) for (const z of [-.165, .165]) put(lathe([[0, 0], [.009, 0], [.011, .04], [.018, .2], [.02, .25], [0, .25]], 24), x, 0, z, up);
}

/** A framed brush drawing, warm in the lamplight. */
export function hangPicture(add: Add, mode: Mode, x: number, y: number, w: number, h: number) {
  const frame = stillSurface(createWoodMaterial('#7a5232', { key: 'sleep-frame-2', axis: 'y', rings: 40, figure: .6, varnish: .3, roughness: .42 }), {}, mode), z = ROOM.z0;
  for (const s of [-1, 1]) { add(place(board(.022, h, .026, .004), x + s * (w / 2 - .011), y, z + .013), frame); add(place(board(w - .04, .022, .026, .004), x, y + s * (h / 2 - .011), z + .013), frame); }
  const paper = stillSurface(patchSurface(new THREE.MeshStandardMaterial({ color: '#d8cfbd', roughness: .95 }), {
    key: 'sleep-drawing',
    fragmentHeader: `float dwStroke(vec2 p, vec2 a, vec2 b, float w) { vec2 d = b - a; float t = clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0); return smoothstep(w, w * 0.4, length(p - a - d * t)); }`,
    color: `vec2 dwP = (vSurfaceWorld.xy - vec2(${glslFloat(x)}, ${glslFloat(y)})) / ${glslFloat(w)};
float dwMount = step(0.36, abs(dwP.x)) + step(0.52, abs(dwP.y)); vec3 dwInk = vec3(0.09, 0.1, 0.11);
float dwGrain = bwNoise(vec3(dwP * 60.0, 1.0)) * bwResolve(length(fwidth(dwP)) * 60.0);
// Far hills in thin washes and a moon left as bare paper.
vec3 dwC = diffuseColor.rgb * (0.97 + 0.03 * dwGrain);
for (int i = 0; i < 3; i++) { float k = float(i); float ridge = -0.08 - k * 0.11 + 0.1 * bwFbm3(vec3(dwP.x * (2.2 + k), k * 5.0, 2.0));
  dwC = mix(dwC, mix(dwC, dwInk, 0.24 + 0.17 * k), smoothstep(0.012, -0.004, dwP.y - ridge) * exp(-max(0.0, ridge - dwP.y) * 5.0)); }
float dwMoon = length(dwP - vec2(0.12, 0.24)); dwC = mix(dwC, dwC * vec3(0.86, 0.85, 0.83), smoothstep(0.24, 0.09, dwMoon) * step(0.088, dwMoon));
diffuseColor.rgb = mix(dwC, vec3(0.62, 0.59, 0.53) * (0.98 + 0.02 * dwGrain), clamp(dwMount, 0.0, 1.0));
diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(0.006, 0.0, min(abs(abs(dwP.x) - 0.36), abs(abs(dwP.y) - 0.52)) );`,
  }), {}, mode);
  add(place(sheet(w - .03, h - .03), x, y, z + .008), paper, false);
}

/** A rubber fig in a woven basket. */
export function growPlant(add: Add, mode: Mode, at: THREE.Vector3) {
  const random = seeded(77), leafMaterial = stillSurface(patchSurface(new THREE.MeshPhysicalMaterial({ color: '#3d5a3c', roughness: .42, clearcoat: .35, clearcoatRoughness: .3, side: THREE.DoubleSide }), {
    key: 'sleep-fig', color: `vec2 fgP = vSurfaceUv; float fgVein = smoothstep(0.05, 0.0, abs(fgP.x)); float fgSide = abs(fract((fgP.y - abs(fgP.x) * 0.35) * 9.0) - 0.5);
float fgRib = smoothstep(0.1, 0.0, fgSide) * (1.0 - fgVein); diffuseColor.rgb = mix(diffuseColor.rgb * (0.85 + 0.3 * bwNoise(vSurfaceWorld * 9.0)), vec3(0.3, 0.38, 0.2), clamp(fgVein * 0.8 + fgRib * 0.25, 0.0, 1.0));`,
    height: '-fgVein * 0.0008 - fgRib * 0.0004',
  }), { through: .3 }, mode);
  const bark = stillSurface(new THREE.MeshStandardMaterial({ color: '#5a4938', roughness: .9 }), {}, mode), blades: number[] = [], uvs: number[] = [], faces: number[] = [];
  const leaf = (root: THREE.Vector3, way: THREE.Vector3, size: number, droop: number) => {
    const side = new THREE.Vector3().crossVectors(way, new THREE.Vector3(0, 1, 0)).normalize(), up = new THREE.Vector3().crossVectors(side, way).normalize(), first = blades.length / 3, n = 9, m = 6, twist = (random() - .5) * .6;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
      const t = i / n, s = j / m * 2 - 1, half = size * .29 * Math.sin(Math.PI * t ** .82) ** .8 * (1 - .25 * t), p = root.clone().addScaledVector(way, size * t).addScaledVector(side, half * s);
      p.addScaledVector(up, half * Math.abs(s) * .32 - droop * size * t * t + half * s * twist * t); p.y -= droop * size * .5 * t * t;
      blades.push(p.x, p.y, p.z); uvs.push(s, t);
      if (i < n && j < m) { const k = first + i * (m + 1) + j; faces.push(k, k + 1, k + m + 1, k + 1, k + m + 2, k + m + 1); }
    }
  };
  for (let k = 0; k < 5; k++) {
    const a = k * 1.35 + .4, lean = .1 + random() * .16, high = .85 + random() * .75, foot = new THREE.Vector3(Math.cos(a) * .05, .3, Math.sin(a) * .05);
    const stem = [0, .35, .7, 1].map(t => foot.clone().add(new THREE.Vector3(Math.cos(a) * lean * t * (1 + t), high * t, Math.sin(a) * lean * t * (1 + t)))), curve = new THREE.CatmullRomCurve3(stem);
    add(place(taperedTube(stem, t => .011 - t * .006, 24, 8), at.x, at.y, at.z), bark);
    const count = 11;
    for (let i = 0; i < count; i++) {
      const t = .26 + i / count * .74, angle = i * 2.4 + k, rise = .15 + t * .75, way = new THREE.Vector3(Math.cos(angle), rise, Math.sin(angle)).normalize();
      leaf(curve.getPoint(Math.min(1, t)).add(at), way, .17 + random() * .1, .25 + random() * .4);
    }
  }
  const leaves = new THREE.BufferGeometry(); leaves.setAttribute('position', new THREE.Float32BufferAttribute(blades, 3)); leaves.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); leaves.setIndex(faces); leaves.computeVertexNormals();
  add(leaves, leafMaterial).name = 'sleep-plant';
  const straw = stillSurface(patchSurface(new THREE.MeshStandardMaterial({ color: '#a07f55', roughness: .85 }), {
    key: 'sleep-basket', color: `vec2 bkP = vSurfaceUv * vec2(46.0, 15.0); float bkRow = floor(bkP.y); float bkX = fract(bkP.x + 0.5 * mod(bkRow, 2.0)); float bkY = fract(bkP.y);
float bkH = sin(bkX * 3.14159) * (0.4 + 0.6 * sin(bkY * 3.14159)); diffuseColor.rgb *= (0.45 + 0.75 * bkH) * (0.85 + 0.3 * bwHash1(vec3(floor(bkP.x + 0.5 * mod(bkRow, 2.0)), bkRow, 1.0)));`, height: 'bkH * 0.006',
  }), {}, mode);
  add(place(lathe([[0, .004], [.15, .004], [.175, .05], [.19, .16], [.18, .28], [.172, .31], [.16, .31], [.165, .27]], 64, 40), at.x, at.y, at.z), straw);
  add(place(new THREE.CircleGeometry(.166, 40), at.x, at.y + .275, at.z, -Math.PI / 2), stillSurface(new THREE.MeshStandardMaterial({ color: '#2b2119', roughness: 1 }), {}, mode));
}
