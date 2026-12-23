import * as THREE from 'three';
import { bakeEarth, TRODDEN } from '../../shared/countryside/ground';
import { beam, BUILT, BUILT_VERTEX, coal, house, Joinery, pine, plaster, stone, type Point, type RGB } from '../../shared/countryside/house';
import { COUNTRY, fieldTexture, stream, type Countryside } from '../../shared/countryside/kit';
import { drawMoonShade, nightLight, type Caster } from '../../shared/countryside/light';
import { RICE, tussock } from '../../shared/countryside/rice';
import { FOLIAGE, leafTexture } from '../../shared/countryside/treeMaterial';
import { growTrees, root } from '../../shared/countryside/trees';
import { supportsHdrTargets } from '../../shared/render/hdrPipeline';
import { FullscreenPass, passMaterial } from '../../shared/render/targets';

/*
 * The countryside outside the bedroom window, built for real: terraced rice,
 * a farm road, poles and wires, a pavilion under an old zelkova, a village
 * of tiled houses and wooded hills behind it. Nothing in it comes nearer
 * than twenty metres and the viewer never leaves the bed, so it is drawn a
 * few times into one wide picture and then taken down again; wind and sky
 * are added live by fieldView.
 *
 * Metres; the window looks along -z from EYE above the paddies.
 */

/** Part of the view the picture covers, as slopes to the right and up. */
export const LAND = { x0: -.27, x1: .27, y0: -.17, y1: .23 } as const;
export const LAND_SIZE = [1600, 1185] as const;
/** Height of the eye over the paddies, and of the standing rice. */
export const EYE = 3.9, RICE_TOP = .86;

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Middle of the farm road at a depth, and half its breadth. */
const road = (d: number) => -.9 + 2.3 * Math.sin((d - 20) / 70 * 2.83), HALF = 1.25;

// Low dikes part the paddies into long plots that lie a little across the view.
const TILT = .19, PLOT = { u: 21, v: 13.5 };
const plotAt = (x: number, d: number) => {
  const u = x + TILT * d + .5 * Math.sin(d * .09), v = d - TILT * x + .7 * Math.sin(x * .13 + 1), row = Math.floor(v / PLOT.v);
  const column = Math.floor((u + row * 8.3) / PLOT.u), a = u + row * 8.3 - column * PLOT.u, b = v - row * PLOT.v;
  return { row, column, edge: Math.min(a, PLOT.u - a, b, PLOT.v - b) };
};
const FIELD_END = 101;

/** The wooded hill: spurs come down toward the village, with hollows between them. */
const woods = (x: number, d: number) => {
  const s = x / d, spur = .5 + .5 * Math.sin(s * 34 + 1.1 + 1.3 * Math.sin(s * 13)), rise = smooth(190 + 45 * spur, 520, d);
  return rise * (25 + 7 * Math.sin(s * 15 + .6) + 4 * Math.sin(s * 41) - 9 * Math.exp(-(((s + .075) / .06) ** 2))) + 5.5 * spur * rise * (1 - rise) * 4 * .5;
};

/** The ground: level paddies, then the slope the village stands on and the wooded hill behind it. */
function ground(x: number, d: number) {
  const hill = 6.2 * smooth(98, 172, d) + woods(x, d);
  const off = Math.abs(x - road(d)), way = .42 * (1 - smooth(HALF, HALF + .75, off)) * (1 - smooth(120, 140, d));
  const bank = d < FIELD_END ? .34 * (1 - smooth(.34, .74, plotAt(x, d).edge)) : .3;
  return hill + Math.max(way, bank);
}

/** Everything is lit by the same shared night; only the air is this valley's own. */
const NIGHT = /* glsl */ `
${COUNTRY}
/** Clear summer air: hills pale with distance, a breath of mist lies in the hollows. */
vec3 nightAir(vec3 c, vec3 p) {
  vec3 way = p - cameraPosition; float far = length(way);
  float dim = 1.0 - exp(-far * 0.00072), low = (1.0 - exp(-max(far - 90.0, 0.0) * 0.0046)) * exp(-max(p.y - 4.0, 0.0) * 0.075) * 0.5;
  float under = way.x / max(-way.z, 1.0) + 0.07, glow = exp(-under * under * 45.0);
  vec3 tint = mix(vec3(0.021, 0.036, 0.070), vec3(0.040, 0.061, 0.104), glow);
  return mix(c, tint, 1.0 - (1.0 - dim) * (1.0 - low));
}
`;

const SOLID = '0.5', TREE = '0.64', FREE = '1.0';

const plainVertex = (declare: string, body: string) => /* glsl */ `
${declare}
varying vec3 vWorld; varying vec3 vNormalAt;
void main() {
  vec4 p = vec4(position, 1.0); vec3 n = normal;
  #ifdef USE_INSTANCING
    p = instanceMatrix * p; n = mat3(instanceMatrix) * n;
  #endif
  vWorld = p.xyz; vNormalAt = n; ${body}
  gl_Position = projectionMatrix * viewMatrix * p;
}
`;

type Uniforms = Countryside & { uSoil: THREE.IUniform<THREE.Texture | null>; uSpray: THREE.IUniform<THREE.Texture>; uCut: THREE.IUniform<number> };

function materials(uniforms: Uniforms) {
  const make = (name: string, vertexShader: string, fragmentShader: string, more: THREE.ShaderMaterialParameters = {}) => new THREE.ShaderMaterial({ name, uniforms, vertexShader, fragmentShader, side: THREE.DoubleSide, ...more });
  return {
    earth: make('FieldEarth', plainVertex('attribute vec4 aLie; varying vec4 vLie;', 'vLie = aLie;'), /* glsl */ `
${NIGHT}
${TRODDEN}
varying vec3 vWorld; varying vec3 vNormalAt; varying vec4 vLie; // across and along the road, how open to the sky, how trodden
void main() {
  vec3 p = vWorld; Earth e = trodden(p, vec2(mix(vLie.x, 0.3, vLie.w), vLie.y), vNormalAt, 0.0);
  vec4 patches = texture2D(uField, p.xz * 0.021 + 0.4);
  float grass = smoothstep(0.75, 1.1, abs(vLie.x)) * (1.0 - vLie.w);
  vec3 albedo = mix(e.albedo * vec3(1.15, 1.08, 0.98), mix(vec3(0.034, 0.05, 0.026), vec3(0.075, 0.086, 0.042), patches.g), grass * 0.8);
  float moon = moonReach(p + vec3(0.0, 0.05, 0.0), 0.0016);
  float rut = exp(-sq((abs(vLie.x) - 0.52 + 0.05 * sin(vLie.y * 0.7)) / 0.2)); vec4 grit = texture2D(uField, p.xz * vec2(0.9, 0.42)), clod = texture2D(uField, p.xz * vec2(0.31, 0.12) + 0.6);
  albedo *= mix(vec3(1.0), vec3(1.08, 0.98, 0.86) * (0.6 + 0.6 * rut * (0.55 + 0.9 * clod.g)) * (0.62 + 0.5 * grit.b + 0.5 * grit.a * clod.b), 1.0 - grass);
  vec3 c = albedo * (uMoonLight * moon * max(dot(e.n, uMoonWay), 0.0) * mix(1.0, 0.75, grass) + skyOn(e.n) * 1.2 + lampsOn(p, e.n, 0.2)) * vLie.z * mix(1.0, e.open, 0.6);
  gl_FragColor = vec4(nightAir(c, p), ${SOLID});
}`),
    rice: make('FieldRice', /* glsl */ `
${NIGHT}
${RICE}
attribute vec4 detail; attribute vec4 aTint;
centroid varying vec3 vColor; centroid varying vec2 vBlade;
void main() {
  vec3 root = instanceMatrix[3].xyz, p = (instanceMatrix * vec4(position, 1.0)).xyz; float h = detail.x;
  p.x += 0.045 * h * h; // it leans a little with the evening wind
  vec3 look = unit(cameraPosition - p), n = unit(mat3(instanceMatrix) * normal); if (dot(n, look) < 0.0) n = -n;
  vec3 albedo, glow, c = riceLit(n, look, root, h, detail.z, detail.w, riceMoon(p, root, h, detail.z), albedo, glow);
  c += (albedo + 0.35 * glow) * lampsOn(p, n, 0.75) * mix(0.35, 1.0, h);
  vColor = nightAir(c * aTint.rgb, p); vBlade = vec2(detail.y, detail.w);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`, /* glsl */ `
centroid varying vec3 vColor; centroid varying vec2 vBlade;
void main() { gl_FragColor = vec4(vColor * (0.82 + 0.25 * (1.0 - smoothstep(0.0, 0.13, abs(vBlade.x))) + 0.44 * smoothstep(0.63, 1.0, vBlade.x)), ${FREE}); }`),
    ...Object.fromEntries((['leaf', 'wood'] as const).map(kind => [kind, make('Field' + kind, plainVertex('attribute float shade; attribute vec4 aTint; centroid varying vec2 vUv; centroid varying float vLight; varying float vOwn;', `vUv = uv; vLight = shade; vOwn = 1.5;
  #ifdef USE_INSTANCING
    vOwn = aTint.x;
  #endif`), /* glsl */ `
${NIGHT}
${FOLIAGE}
uniform sampler2D uSpray; uniform float uCut;
varying vec3 vWorld; varying vec3 vNormalAt; centroid varying vec2 vUv; centroid varying float vLight; varying float vOwn;
void main() {
  vec3 p = vWorld, v = unit(cameraPosition - p), n = unit(vNormalAt);
  ${kind === 'leaf' ? `vec4 leaf = texture2D(uSpray, vUv); if (leaf.a < uCut) discard;
  vec3 c = leafLit(p, n, v, leaf, vLight, 0.4);` : 'vec3 c = barkLit(p, n, v, vUv, vLight);'}
  gl_FragColor = vec4(nightAir(c * vOwn, p), ${kind === 'leaf' ? TREE : SOLID});
}`)])) as Record<'leaf' | 'wood', THREE.ShaderMaterial>,
    built: make('FieldBuilt', BUILT_VERTEX, /* glsl */ `
${NIGHT}
${BUILT}
varying vec3 vWorld; varying vec3 vAlbedo; varying vec3 vNormal; varying vec2 vPlace;
void main() {
  vec3 p = vWorld, n = unit(vNormal), v = unit(cameraPosition - p), c = vAlbedo; if (!gl_FrontFacing) n = -n;
  n = unit(n - v * min(dot(n, v), 0.0));
  vec2 lie = abs(n.y) > 0.6 ? p.xz : vec2(p.x + 0.62 * p.z, p.y);
  vec4 grain = texture2D(uField, lie * vec2(0.29, 0.14)), fine = texture2D(uField, lie * vec2(1.3, 0.31) + 0.2);
  float moon = moonReach(p + n * 0.08 + uMoonWay * 0.08, 0.0011);
  vec3 lamps = lampsOn(p, n, 0.1), shown = c.r < 0.0 ? tiled(c.gb, p, n, v, grain, moon, lamps) : c.r < 1.0 ? built(c, p, roughened(n, fine), v, grain, fine, moon, 0.0, lamps) : papered(c, vPlace, grain, fine);
  gl_FragColor = vec4(nightAir(shown, p), ${SOLID});
}`, { vertexColors: true }),
    range: make('FieldRange', plainVertex('attribute float shade; varying float vLight;', 'vLight = shade;'), /* glsl */ `
${NIGHT}
varying vec3 vWorld; varying vec3 vNormalAt; varying float vLight;
void main() {
  vec3 p = vWorld; vec2 q = vec2(p.x, p.y * 2.2 + p.z * 0.4);
  vec4 wide = texture2D(uField, q * 0.0021), fine = texture2D(uField, q * 0.0093);
  vec3 n = unit(unit(vNormalAt) + vec3(wide.b - 0.5, 0.7 * (fine.b - 0.5), 0.0) * 1.1);
  vec3 leaf = mix(vec3(0.022, 0.036, 0.026), vec3(0.05, 0.062, 0.036), fine.g);
  vec3 c = leaf * (uMoonLight * max(dot(n, uMoonWay) + 0.12, 0.0) + skyOn(n) * 1.3) * (0.5 + 0.9 * fine.a) * vLight;
  gl_FragColor = vec4(nightAir(c, p), ${SOLID});
}`),
  };
}

/** A grid over the ground: finer the nearer it lies, because it is laid out in the directions one sees it in. */
function terrain() {
  const columns = 260, rows = 420, near = 15, far = 540, position: number[] = [], lie: number[] = [], index: number[] = [];
  for (let j = 0; j <= rows; j++) {
    const d = near * (far / near) ** (j / rows);
    for (let i = 0; i <= columns; i++) {
      const x = (i / columns * 2 - 1) * .33 * d, plot = plotAt(x, d), across = (x - road(d)) / HALF;
      position.push(x, ground(x, d), -d);
      const inside = d < FIELD_END && Math.abs(across) > 1.35 ? smooth(.3, .8, plot.edge) : 0;
      // Swept yards around the houses.
      const yard = YARDS.reduce((most, [hx, hd, w]) => Math.max(most, 1 - smooth(.75, 1.15, Math.hypot((x - hx) / (w * .75 + 1.5), (d - hd + 5) / 5.5))), 0);
      lie.push(across, d, 1 - .86 * inside - .5 * smooth(170, 215, d), yard);
      if (i < columns && j < rows) { const k = j * (columns + 1) + i; index.push(k, k + 1, k + columns + 1, k + columns + 1, k + 1, k + columns + 2); }
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('aLie', new THREE.Float32BufferAttribute(lie, 4)); g.setIndex(index); g.computeVertexNormals();
  return g;
}

/** Houses of the village: across, depth, width, yaw, bays, whether anyone is still up. */
const YARDS: readonly (readonly [number, number, number, number, number, boolean])[] = [
  [-16.5, 113, 9.2, .24, 4, true], [-5.4, 127, 7.8, -.12, 3, true], [5.6, 119, 8.4, -.2, 4, true],
  [17.6, 128, 9, -.3, 4, true], [-28.5, 131, 9.4, .2, 4, false], [-15.5, 146, 7.4, .05, 3, false], [4.2, 148, 7, .1, 3, true], [30, 142, 8.6, -.2, 3, false],
];
const LAMP = { x: road(74) + 2.1, d: 74, y: 5.1 }, PAVILION = { x: -5.9, d: 80 }, POLES = [22, 49, 74, 97, 118];
/** Where the smoke rises, as slopes: the kitchen chimney of the second house. */
export const CHIMNEY = new THREE.Vector2(-.2 / 129, (ground(-.2, 129) + 4.1 - EYE) / 129);

/** Everything that was built: houses with their walls, the pavilion, poles, wires and one lamp. */
function buildVillage() {
  const m = new Joinery(), dice = stream(5150);
  const stand = (x: number, d: number, yaw: number, make: () => void) => { const start = m.points.length; make(); if (yaw) m.turn(start, x, -d, yaw); const y = ground(x, d); for (let i = start + 1; i < m.points.length; i += 3) m.points[i] += y; };
  for (const [x, d, width, yaw, bays, awake] of YARDS) stand(x, d, yaw, () => {
    house(m, x, -d, width, .62, bays, awake);
    // The back row stands behind the walls of the front one.
    if (d > 140) return;
    // Rubble walls capped with tiles, open at the gate.
    const front = -d + 7.4, half = width / 2 + 3.6, gate = (dice() - .5) * width * .6;
    for (const [a, b] of [[-half, gate - 1.1], [gate + 1.1, half]]) m.box(x + (a + b) / 2, .62, front, b - a, 1.2, .3, [.2, .172, .138]);
    for (let row = 0; row < 4; row++) for (let u = -half + .2 * dice(); u < half;) {
      const w = .2 + .36 * dice() ** 1.4, high = .19 + .12 * dice(); if (Math.abs(u - gate) > 1.15 + w / 2) m.box(x + u, .17 + row * .29 + .07 * (dice() - .5), front + .05 * dice(), w, high, .4, [.27, .25, .225].map(c => c * (.7 + .5 * dice())) as RGB);
      u += w + .05;
    }
    for (let u = -half; u < half; u += .3) if (Math.abs(u - gate) > 1.05) m.box(x + u, 1.27, front, .27, .09, .74, coal.map(c => c * 2.2) as RGB);
    for (const side of [-1, 1]) m.box(x + side * half, .62, front - 4, .4, 1.2, 8, stone.map(c => c * .7) as RGB);
    // A row of storage jars by the kitchen.
    for (let i = 0; i < 6; i++) { const jx = x - width / 2 - 1.4 + (i % 3) * .72, jz = -d + 3 + Math.floor(i / 3) * .7, h = .5 + .35 * dice(); m.bar([jx, 0, jz], [jx, h, jz], .3, [.075, .045, .032]); m.bar([jx, h, jz], [jx, h + .07, jz], .24, [.09, .055, .04]); }
  });
  stand(-.2, 129, 0, () => { m.box(-.2, 1.7, -129, .5, 3.4, .5, [.2, .13, .1]); m.box(-.2, 3.5, -129, .7, .14, .7, coal); });

  const { x: px, d: pd } = PAVILION;
  stand(px, pd, .3, () => {
    m.box(px, .62, -pd, 3.3, .16, 3.3, pine); for (let i = -5; i <= 5; i++) m.box(px + i * .3, .705, -pd, .27, .03, 3.34, pine.map(c => c * (.8 + .3 * dice())) as RGB);
    for (const a of [-1, 1]) for (const b of [-1, 1]) { m.bar([px + a * 1.5, 0, -pd + b * 1.5], [px + a * 1.5, 3, -pd + b * 1.5], .11, beam); m.box(px + a * 1.5, .16, -pd + b * 1.5, .4, .34, .4, stone); }
    for (const a of [-1, 1]) { m.box(px, 2.86, -pd + a * 1.5, 3.4, .22, .15, beam); m.box(px + a * 1.5, 2.86, -pd, .15, .22, 3.4, beam); m.box(px + a * 1.52, 1.14, -pd, .06, .07, 3, pine); m.box(px, 1.14, -pd - 1.52, 3, .07, .06, pine); }
    for (let i = -6; i <= 6; i++) m.box(px + i * .23, .94, -pd - 1.52, .04, .42, .04, pine);
    m.roof(px, -pd, 1.7, 2.94);
    m.bar([px, 2.72, -pd], [px, 2.45, -pd], .09, [6.5, 2.7, .7]);
  });

  // The wires run with the road to the village and sag between their poles.
  const heads: Point[] = POLES.map((d, i) => {
    // The first one stands beside the window, out of sight.
    const x = i ? road(d) + 2.1 : 12, y = ground(x, d); if (!i) return [x, y, -d];
    m.bar([x, y - .2, -d], [x, y + 3.6, -d], .15, [.2, .2, .19]); m.bar([x, y + 3.5, -d], [x, y + 7.2, -d], .115, [.2, .2, .19]);
    for (const h of [6.9, 6.25]) { m.box(x, y + h, -d, 1.5, .09, .09, [.13, .12, .11]); for (const k of [-.66, -.3, .3, .66]) m.bar([x + k, y + h + .04, -d], [x + k, y + h + .2, -d], .045, [.42, .44, .44]); }
    return [x, y, -d];
  });
  for (let i = 1; i < heads.length; i++) for (const [k, h] of [[-.66, 7.1], [.66, 7.1], [-.3, 6.45], [.3, 6.45]]) {
    const [a, b] = [heads[i - 1], heads[i]], at = (t: number): Point => [a[0] + (b[0] - a[0]) * t + k, a[1] + (b[1] - a[1]) * t + h - 2.2 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
    for (let s = 0; s < 12; s++) m.bar(at(s / 12), at((s + 1) / 12), .02, [.03, .032, .036]);
  }
  const y = ground(LAMP.x, LAMP.d); m.bar([LAMP.x, y + 5.35, -LAMP.d], [LAMP.x - .95, y + 5.5, -LAMP.d], .035, [.12, .12, .12]); m.bar([LAMP.x - .95, y + 5.52, -LAMP.d], [LAMP.x - .95, y + 5.36, -LAMP.d], .26, [.1, .12, .11]); m.bar([LAMP.x - .95, y + 5.36, -LAMP.d], [LAMP.x - .95, y + 5.24, -LAMP.d], .1, [9, 5, 2]);
  // Stones that work their way up out of the road: low, uneven domes.
  for (let i = 0; i < 1500; i++) {
    const d = 17 * (80 / 17) ** dice(), x = road(d) + (dice() * 2 - 1) * HALF * 1.05, y = ground(x, d) - .004, r = .012 + .05 * dice() ** 4, c = .13 + .15 * dice(), turn = dice() * 6.28;
    const ring = Array.from({ length: 6 }, (_, k) => { const a = turn + k * 1.047, w = r * (.75 + .5 * dice()); return [Math.cos(a) * w, Math.sin(a) * w] as const; });
    ring.forEach((p, k) => { for (const q of [null, ring[(k + 1) % 6], p]) { m.points.push(x + (q?.[0] ?? 0), y + (q ? 0 : r * .62), -d + (q?.[1] ?? 0)); m.normals.push(q ? q[0] / r * .75 : 0, q ? .6 : 1, q ? q[1] / r * .75 : 0); m.colors.push(c * 1.06, c, c * .9); m.places.push(0, 0); } });
  }
  return m.finish();
}

/** The zelkova by the pavilion, the garden trees and the brush at the edge of the fields. */
function plantVillage() {
  const trees = growTrees(3307), { rnd, thicket, fieldTree } = trees;
  // An old one that forked at the root: two stems, one crown.
  fieldTree(-10.3, -86, 1.85, 1, true); fieldTree(-10.7, -86.4, 1.62, -1, true);
  for (const [x, d, size, mirror] of [[-22.6, 121, 1.25, 1], [-10.4, 121.5, 1, -1], [.4, 126, 1.2, 1], [11.6, 131, 1.3, -1], [24, 126, 1.35, 1], [-1, 142, 1.3, -1], [-33, 124, 1.5, 1], [-9.8, 139, 1.4, 1], [10.6, 146, 1.3, 1], [-22, 143, 1.4, -1]] as const) fieldTree(x, -d, size, mirror, false);
  for (let i = 0; i < 46; i++) { const x = -40 + i * 1.8 + rnd(), d = 157 + rnd() * 9; thicket(x, -d, 3.4 + 3.2 * rnd()); }
  for (let i = 0; i < 22; i++) { const x = -34 + i * 3.2 + rnd() * 2, d = 102.5 + rnd() * 2.5; if (Math.abs(x - road(d)) > 2.6) thicket(x, -d, .9 + 1.2 * rnd() ** 2); }
  return trees.finish();
}

/** One woodland tree, a few hundred of which make a hillside. */
function woodlandTree(seed: number, tall: boolean) {
  const { rnd, limb, fan, finish } = growTrees(seed), h = tall ? 7.6 : 6.2, lean = (rnd() - .5) * .9;
  const trunk = limb(root(0, 0), [[lean * .3, h * .3, 0], [lean * .7, h * .55, .1], [lean, h * .8, 0]], .19, .05, .3, 4);
  for (let i = 0; i < 15; i++) {
    const t = (i + .5) / 15, a = i * 2.4 + rnd() * .6, y = h * (tall ? .5 : .34) + h * (tall ? .5 : .66) * t, r = (tall ? 2 : 2.7) * Math.sqrt(Math.max(.05, 1 - (2 * t - .85) ** 2 * .8)) * (.7 + .4 * rnd());
    const dir = new THREE.Vector3(Math.cos(a) * r, y - trunk[2].p.y, Math.sin(a) * r), bough = limb(trunk[2], [[dir.x, dir.y, dir.z]], .05, .02, .5, 3);
    fan(bough[1], dir.clone().normalize().add(new THREE.Vector3(0, .5, 0)).normalize(), h * (.15 + .07 * rnd()), 6, .34 + .75 * t);
  }
  return finish();
}

/** Crests of the ranges beyond, one behind the other: depth, height, roughness, breadth of its trees. */
const RANGES = [[900, 58, 13, 1.7], [1650, 128, 27, 0], [2900, 262, 58, 0]] as const;
const crest = (i: number, x: number) => { const [d, h, rough] = RANGES[i], s = x / d; return (h + rough * (Math.sin(s * 11 + i * 2.1) + .55 * Math.sin(s * 27 + i * 4.7) + .3 * Math.sin(s * 61 + i) + .13 * Math.sin(s * 143 + i * 3))) * (1 - .24 * Math.exp(-(((s + .07) / .06) ** 2))); };
/** Surface of a range: spurs run down from its crest toward the valley. */
const slope = (i: number, x: number, t: number) => { const [d, , rough] = RANGES[i], s = x / d, run = d * (.34 + .07 * Math.sin(s * 23 + i)); return new THREE.Vector3(x * (1 - t * .3), crest(i, x + Math.sin(t * 5 + s * 30) * d * .012) * (1 - t) ** 1.25 + rough * .35 * Math.sin(s * 47 + i * 2) * t * (1 - t) * 2 - 2 * t, -d + t * run); };
function rangeGeometry() {
  const position: number[] = [], shade: number[] = [], index: number[] = [], columns = 340, rows = 26;
  RANGES.forEach(([d], i) => {
    const base = position.length / 3;
    for (let j = 0; j <= rows; j++) for (let k = 0; k <= columns; k++) {
      const x = (k / columns * 2 - 1) * .31 * d, p = slope(i, x, j / rows);
      // Tree tops fray the crest of the farthest range.
      if (i > 0 && j === 0) p.y += 3 * i * Math.abs(Math.sin(k * 2.7) * Math.sin(k * 1.3 + 1));
      position.push(p.x, p.y, p.z); shade.push(1 - .45 * (j / rows));
      if (j < rows && k < columns) { const a = base + j * (columns + 1) + k; index.push(a, a + 1, a + columns + 1, a + columns + 1, a + 1, a + columns + 2); }
    }
  });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('shade', new THREE.Float32BufferAttribute(shade, 1)); g.setIndex(index); g.computeVertexNormals();
  return g;
}

/** Warm air around the bare bulbs. It adds light and hides nothing, so its alpha stays nought. */
function halos(uniforms: Uniforms) {
  const position: number[] = [], disc: number[] = [], index: number[] = [];
  ([[0, 3.4, 1], [1, 1.9, .5]] as const).forEach(([i, r, power], k) => { const { x, y, z } = uniforms.uLampAt.value[i]; for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { position.push(x + a * r, y + b * r, z + 1); disc.push(a, b, power); } index.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3); });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('aDisc', new THREE.Float32BufferAttribute(disc, 3)); g.setIndex(index);
  return new THREE.Mesh(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    vertexShader: 'attribute vec3 aDisc; varying vec3 vDisc; void main() { vDisc = aDisc; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 vDisc; void main() { float r = length(vDisc.xy), rim = max(1.0 - r, 0.0); gl_FragColor = vec4(vec3(1.0, 0.5, 0.17) * vDisc.z * (0.05 * rim * rim + 0.5 * exp(-r * r * 160.0) + 0.16 * exp(-r * 9.0) * rim), 0.0); }',
  }));
}

type Plant = { x: number; y: number; z: number; w: number; h: number; tint?: [number, number, number] };
function planted(geometry: THREE.BufferGeometry, material: THREE.Material, plants: Plant[], dice: () => number) {
  const mesh = new THREE.InstancedMesh(geometry, material, plants.length), one = new THREE.Object3D(), tint = new Float32Array(plants.length * 4).fill(1);
  plants.forEach((p, i) => { one.position.set(p.x, p.y, p.z); one.rotation.y = dice() * 6.28; one.scale.set(p.w, p.h, p.w); one.updateMatrix(); mesh.setMatrixAt(i, one.matrix); if (p.tint) tint.set(p.tint, i * 4); });
  geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4)); mesh.frustumCulled = false;
  return mesh;
}

/** Rice in rows on every plot, each plot a little further on than its neighbour, and grass on the dikes and verges. */
function sow(material: THREE.Material) {
  const dice = stream(909), levels: Plant[][] = [[], [], [], [], []], grass: Plant[] = [];
  for (let d = 17; d < FIELD_END;) {
    const pitch = d < 30 ? .25 : d < 46 ? .3 : d < 68 ? .42 : .62, level = d < 27 ? 0 : d < 38 ? 1 : d < 58 ? 2 : d < 80 ? 3 : 4, reach = .29 * d + 1;
    for (let x = -reach; x < reach; x += pitch) {
      const px = x + (dice() - .5) * pitch * .5, pd = d + (dice() - .5) * pitch * .5, plot = plotAt(px, pd), off = Math.abs(px - road(pd));
      if (off < HALF + .55) continue;
      if (plot.edge < .68) continue;
      const own = Math.abs(Math.sin(plot.row * 12.9 + plot.column * 78.2) * 43758.5) % 1, ripe = Math.abs(Math.sin(plot.row * 39.3 + plot.column * 11.1) * 24634.6) % 1;
      const light = .82 + .4 * own, spread = [1, 1.05, 1.25, 1.6, 2.3][level] * (.9 + .2 * dice());
      levels[level].push({ x: px, y: 0, z: -pd, w: spread, h: RICE_TOP * (.86 + .16 * own + .12 * dice()), tint: [light * (1.02 + .3 * ripe), light * (.92 + .08 * ripe), light * (1.04 - .2 * ripe)] });
    }
    d += pitch * .92;
  }
  for (let i = 0; i < 15000; i++) {
    const d = 17 * (150 / 17) ** Math.sqrt(dice()), x = (dice() * 2 - 1) * .29 * d, off = Math.abs(x - road(d)), edge = plotAt(x, d).edge;
    const verge = off > HALF * .9 && off < HALF + .7, dike = d < FIELD_END ? edge < .7 && off > HALF : off > HALF + .3 && !YARDS.some(([hx, hd, w]) => Math.hypot((x - hx) / (w * .75 + 1.5), (d - hd + 3) / 8) < 1);
    if (!verge && !dike) continue;
    const s = (.2 + .24 * dice() ** 2) * (1 + d / 160); grass.push({ x, y: ground(x, d) - .02, z: -d, w: s * 1.9, h: s, tint: [1.22, .98, .9] });
  }
  // Tufts that survive between the wheels.
  for (let i = 0; i < 5200; i++) { const d = 17 * (104 / 17) ** Math.sqrt(dice()), bare = Math.sin(d * .9) + Math.sin(d * .37 + 2); if (bare < -.5) continue; const x = road(d) + (dice() + dice() - 1) * .3, s = .05 + .09 * dice() ** 2; grass.push({ x, y: ground(x, d) - .01, z: -d, w: s * 2.6, h: s, tint: [1.3, 1, .9] }); }
  return [...levels.map((plants, i) => planted(tussock(i), material, plants, dice)), planted(tussock(2, true), material, grass, dice)];
}

/** Hill behind the village and the nearer ranges, tree by tree. */
function forest(leaf: THREE.Material, wood: THREE.Material) {
  const dice = stream(2718), kinds: Plant[][] = [[], [], []];
  // The moon rakes over the slopes: the far side of each spur stays dark.
  const lit = (height: (x: number, d: number) => number, x: number, d: number, step: number): [number, number, number] => { const a = (height(x + step, d) - height(x - step, d)) / (2 * step), b = (height(x, d + step) - height(x, d - step)) / (2 * step), share = (.42 * a - .86 * b + .6) / Math.hypot(a, b, 1); return [Math.min(1.5, .28 + 1.5 * Math.max(0, share) ** 1.2 * (.75 + .5 * dice())), 1, 1]; };
  for (let d = 178; d < 530; d *= 1.0185) for (let x = -.3 * d; x < .3 * d; x += 4.4) {
    const px = x + (dice() - .5) * 3.6, pd = d + (dice() - .5) * 4.4, s = .72 + .6 * dice() ** 1.5; kinds[Math.floor(dice() * 3)].push({ x: px, y: ground(px, pd) - .4, z: -pd, w: s, h: s * (.85 + .35 * dice()), tint: lit(ground, px, pd, 9) });
  }
  RANGES.forEach(([d, h, , size], i) => {
    if (!size) return;
    for (let t = 0; t < .62; t += 5.2 * size / Math.hypot(h, d * .34)) for (let x = -.3 * d; x < .3 * d; x += 4.9 * size) {
      const p = slope(i, x + (dice() - .5) * 5 * size, Math.max(0, t + (dice() - .5) * .03)), s = size * (.8 + .6 * dice()); kinds[Math.floor(dice() * 3)].push({ x: p.x, y: p.y - 1.2 * s, z: p.z, w: s * 1.15, h: s, tint: [.5 + .9 * dice() * (1 - t) * (.6 + .5 * Math.sin(x / d * 47 + i * 2)), 1, 1] });
    }
  });
  return kinds.flatMap((plants, i) => { const tree = woodlandTree(60 + i * 7, i === 1), seat = stream(i + 5), again = stream(i + 5); return [planted(tree.leaves, leaf, plants, seat), planted(tree.wood, wood, plants.filter(p => p.z > -300), again)]; });
}

const COAT = /* glsl */ `
uniform sampler2D tCoat; varying vec2 vUv;
void main() { vec4 c = texture2D(tCoat, vUv); gl_FragColor = vec4(sqrt(max(c.rgb, 0.0) * 0.5), c.a) * 0.25; }
`;

/**
 * Builds the countryside, draws it into `land` and takes it down again. What
 * is kept are square roots of the light, already weighed by cover; alpha is 0
 * for sky, a half for what stands firm and one for what the wind may move.
 */
export function drawLand(renderer: THREE.WebGLRenderer, land: THREE.WebGLRenderTarget) {
  const soil = bakeEarth(renderer), lampY = ground(LAMP.x, LAMP.d);
  const at = (x: number, d: number, up: number): [number, number, number] => [x, ground(x, d) + up, -d];
  const uniforms: Uniforms = {
    uSeconds: { value: 0 }, uField: { value: fieldTexture() }, uSoil: { value: soil.texture }, uSpray: { value: leafTexture() }, uCut: { value: .4 },
    ...nightLight({
      way: new THREE.Vector3(-.42, .6, -.86), moon: new THREE.Vector3(.62, .83, 1.08), sky: new THREE.Vector3(.046, .08, .128), ground: new THREE.Vector3(.011, .018, .02), mistTint: new THREE.Vector3(), mist: new THREE.Vector3(),
      lamps: [
        { at: [LAMP.x - .95, lampY + 5.2, -LAMP.d], radius: -1.4, tint: [23, 11.5, 4] }, { at: at(PAVILION.x, PAVILION.d, 2.4), radius: .5, tint: [6, 2.5, .7] },
        { at: at(-5.8, 123, 1.7), radius: 1.6, tint: [9, 3.6, .9] }, { at: at(4.8, 115, 1.7), radius: 1.6, tint: [9, 3.6, .9] },
      ],
    }),
  };
  const scene = new THREE.Scene(), paints = materials(uniforms), casters: Caster[] = [], garden = plantVillage();
  for (const g of [garden.wood, garden.leaves]) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + ground(p.getX(i), Math.max(20, -p.getZ(i))) * (p.getZ(i) < -98 ? 1 : 0)); }
  const wood = new THREE.Mesh(garden.wood, paints.wood), leaves = new THREE.Mesh(garden.leaves, paints.leaf), built = new THREE.Mesh(buildVillage(), paints.built), rice = sow(paints.rice);
  // From near to far, so that what is hidden is never worked out.
  [...rice, built, wood, leaves, new THREE.Mesh(terrain(), paints.earth), ...forest(paints.leaf, paints.wood), new THREE.Mesh(rangeGeometry(), paints.range), halos(uniforms)].forEach((mesh, i) => { mesh.renderOrder = i; scene.add(mesh); });
  casters.push({ mesh: wood }, { mesh: leaves, cut: uniforms.uSpray.value }, { mesh: built }, ...rice.map(mesh => ({ mesh })));

  const before = renderer.getRenderTarget(), auto = renderer.autoClear, clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), hdr = supportsHdrTargets(renderer);
  const shade = drawMoonShade(renderer, uniforms, casters, new THREE.Box3(new THREE.Vector3(-34, 0, -152), new THREE.Vector3(34, 6, -17)));
  const coat = new THREE.WebGLRenderTarget(...LAND_SIZE, { type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, samples: 4, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const pass = new FullscreenPass(), add = passMaterial(COAT, { tCoat: { value: coat.texture } }, { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor });
  const camera = new THREE.PerspectiveCamera(), near = 10; camera.position.set(0, EYE, 0); camera.updateMatrixWorld();
  try {
    renderer.setClearColor(0x000000, 0); renderer.setRenderTarget(land); renderer.clear();
    // Four coats, each a fraction of a pixel aside and cutting the leaves a little differently, leave smooth edges.
    [[.125, .375], [-.375, .125], [.375, -.125], [-.125, -.375]].forEach(([x, y], i) => {
      const dx = x * (LAND.x1 - LAND.x0) / LAND_SIZE[0], dy = y * (LAND.y1 - LAND.y0) / LAND_SIZE[1];
      camera.projectionMatrix.makePerspective((LAND.x0 + dx) * near, (LAND.x1 + dx) * near, (LAND.y1 + dy) * near, (LAND.y0 + dy) * near, near, 3200); camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      uniforms.uCut.value = .28 + .1 * i;
      renderer.autoClear = true; renderer.setRenderTarget(coat); renderer.render(scene, camera);
      renderer.autoClear = false; pass.render(renderer, add, land);
    });
  } finally {
    renderer.autoClear = auto; renderer.setClearColor(clear, alpha); renderer.setRenderTarget(before);
    scene.traverse(o => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); if (o instanceof THREE.InstancedMesh) o.dispose(); } });
    for (const t of [uniforms.uField.value, uniforms.uSpray.value]) t.dispose();
    soil.dispose(); shade.dispose(); coat.dispose(); add.dispose(); pass.dispose();
  }
}
