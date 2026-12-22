import * as THREE from 'three';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { supportsHdrTargets } from '../../shared/render/hdrPipeline';
import { seeded } from '../../shared/render/noise';
import { FullscreenPass, passMaterial } from '../../shared/render/targets';
import { taperedTube } from '../geometry';
import { GLASS_Z, MOON_TRAVEL, WIN } from './plan';

/*
 * The night outside. Everything beyond the garden is so far away that only
 * the direction of view matters, so ridges, mist and the lit village are
 * painted once into a wide picture; sky, clouds and water are drawn live
 * around it. A leafy branch hangs just outside the glass, close enough to be
 * real geometry and to throw its shadow into the room.
 */

/** Part of the view the painted land covers, as slopes to the right and up. */
const LAND = { x0: -.27, x1: .27, y0: -.17, y1: .23 };
const SHORE = -.036;
const f = (n: number) => n.toFixed(5);

const LAND_FRAGMENT = /* glsl */ `
${GLSL_NOISE}
varying vec2 vUv;
const vec3 MIST = vec3(0.062, 0.092, 0.152);
float ridge(float x, float seed, float rough) {
  float h = bwNoise(vec3(x * 6.0, seed, 0.5)) * 0.6, a = 0.32, k = 14.0;
  for (int i = 0; i < 5; i++) { h += a * (0.5 - abs(bwNoise(vec3(x * k, seed + float(i) * 3.7, 1.5)))) * rough; a *= 0.5; k *= 2.1; }
  return h;
}
/** Height of a wood's skyline above its ground: pointed firs of many sizes standing close. */
float firs(float x, float every, float tall, float seed, float y) {
  float best = -1.0;
  for (int k = -2; k <= 2; k++) {
    float cell = floor(x / every) + float(k); vec3 h = bwHash3(vec3(cell, seed, 3.0));
    float at = (cell + 0.5 + (h.x - 0.5) * 0.9) * every, high = tall * (0.45 + 0.75 * h.y * h.y), side = abs(x - at);
    // Boughs step outward as they go down.
    float down = clamp((high - y) / high, 0.0, 1.0), tier = fract(down * 7.0 + h.z);
    float wide = every * 0.95 * down * (0.62 + 0.38 * tier);
    best = max(best, min(high - y, (wide - side) * 1.6));
  }
  return best;
}
vec4 over(vec4 back, vec3 paint, float cover) { return vec4(mix(back.rgb, paint, cover), max(back.a, cover)); }
void main() {
  vec2 p = mix(vec2(${f(LAND.x0)}, ${f(LAND.y0)}), vec2(${f(LAND.x1)}, ${f(LAND.y1)}), vUv);
  float px = ${f((LAND.x1 - LAND.x0) / 1400)}, shore = ${f(SHORE)};
  vec4 c = vec4(MIST, 0.0);
  float veil = bwFbm3(vec3(p.x * 9.0, p.y * 46.0, 4.0));
  // Three ranges, each darker and nearer than the last, with mist pooled between them.
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float top = mix(0.046, -0.004, k * 0.5) + ridge(p.x + k * 0.31, 11.0 + k * 9.0, 1.0 - 0.25 * k) * (0.05 - 0.012 * k) + (k == 0.0 ? 0.03 * exp(-pow2(p.x * 7.0 + 0.9)) : 0.0) + (k == 2.0 ? 0.022 * smoothstep(-0.02, -0.2, p.x) : 0.0);
    float rise = k > 0.5 ? firs(p.x, 0.0021 + 0.0016 * k, 0.0042 + 0.0035 * k, 5.0 + k, p.y - top + 0.002) : top - p.y;
    float inside = max(top - p.y, rise), cover = smoothstep(-px, px, inside);
    vec3 rock = mix(vec3(0.034, 0.053, 0.094), vec3(0.006, 0.011, 0.019), k * 0.5);
    // Gullies catch a little of the sky.
    float gully = bwFbm3(vec3(p.x * 70.0 + p.y * 55.0, p.y * 60.0 - p.x * 20.0, 7.0 + k));
    rock *= 1.0 + (0.34 - 0.1 * k) * gully;
    float edge = exp(-max(top - p.y, 0.0) * 240.0) * (1.0 - k * 0.35);
    rock += vec3(0.024, 0.036, 0.058) * edge * (0.8 + 0.6 * gully);
    float pool = smoothstep(mix(shore, top, 0.72 - 0.1 * k), shore, p.y) * (0.92 - 0.3 * k) * clamp(0.75 + veil * 1.1, 0.0, 1.0);
    c = over(c, mix(rock, MIST * (1.12 - 0.2 * k), pool), cover);
  }
  // The far bank with its wood, and a handful of houses still awake.
  float bank = shore + 0.0022 + 0.0016 * bwNoise(vec3(p.x * 40.0, 2.0, 2.0));
  float wood = firs(p.x, 0.0046, 0.0125 * (0.45 + 0.55 * smoothstep(-0.35, 0.3, bwNoise(vec3(p.x * 16.0, 8.0, 3.0)))), 21.0, p.y - bank);
  c = over(c, vec3(0.0035, 0.0065, 0.0105), smoothstep(-px, px, max(wood, bank - p.y)) * step(shore, p.y));
  for (int i = 0; i < 9; i++) {
    vec3 h = bwHash3(vec3(float(i), 31.0, 5.0)); vec2 at = vec2(0.02 + 0.13 * h.x + (i > 6 ? -0.19 : 0.0), shore + 0.0022 + 0.0062 * h.y * h.y);
    vec2 d = (p - at) / vec2(0.00085, 0.00105); float r = dot(d, d);
    c.rgb += vec3(1.0, 0.56, 0.2) * ((r < 1.0 ? 1.7 : 0.0) + 0.16 * exp(-r * 0.07)) * (0.5 + 0.7 * h.z);
    c.a = max(c.a, r < 9.0 ? 1.0 : c.a);
  }
  // This side of the water: the garden's own shrubs and grasses, almost black.
  if (p.y < shore) {
    float slope = -0.118 - 0.05 * smoothstep(-0.16, 0.02, p.x) + 0.03 * smoothstep(0.04, 0.2, p.x) + 0.012 * bwFbm3(vec3(p.x * 22.0, 3.0, 9.0));
    float leaves = 0.006 * bwNoise(vec3(p * 190.0, 1.0)) + 0.004 * bwNoise(vec3(p * 420.0, 2.0));
    float blade = 0.012 * pow4(1.0 - abs(bwNoise(vec3(p.x * 150.0 + p.y * 30.0, 5.0, 5.0)))) * step(0.25, bwNoise(vec3(p.x * 14.0, 6.0, 2.0)) + 0.4);
    float d = slope + leaves + blade - p.y, cover = smoothstep(-px, px, d);
    vec3 paint = vec3(0.004, 0.007, 0.0085) + vec3(0.018, 0.027, 0.038) * smoothstep(0.004, 0.0, d) * (0.5 + 0.5 * bwNoise(vec3(p * 300.0, 4.0)));
    c = vec4(paint, cover);
  }
  gl_FragColor = vec4(sqrt(max(c.rgb, 0.0) * 0.5), c.a);
}
`.replace('varying vec2 vUv;', 'varying vec2 vUv;\nfloat pow2(float x) { return x * x; }\nfloat pow4(float x) { return x * x * x * x; }');

const VIEW_FRAGMENT = /* glsl */ `
${GLSL_NOISE}
uniform sampler2D tLand;
uniform float uTime;
uniform vec2 uMoonAt;
varying vec3 vWorld;
const float SHORE = ${f(SHORE)};
/** The painted land, kept as square roots so that eight bits are enough where floats are missing. */
vec4 landAt(vec2 uv, float blur) { vec4 c = textureLod(tLand, uv, blur); return vec4(c.rgb * c.rgb * 2.0, clamp(c.a, 0.0, 1.0)); }
vec2 landUv(vec2 p) { return (p - vec2(${f(LAND.x0)}, ${f(LAND.y0)})) / vec2(${f(LAND.x1 - LAND.x0)}, ${f(LAND.y1 - LAND.y0)}); }
/** Sky without the moon's own disc, so that water can use it too. */
vec3 sky(vec2 p, bool fine, out float cloud) {
  vec2 off = p - uMoonAt; float away = length(off * vec2(1.0, 1.15));
  vec3 c = mix(vec3(0.03, 0.05, 0.1), vec3(0.0075, 0.0145, 0.04), smoothstep(-0.02, 0.26, p.y));
  c += vec3(0.05, 0.072, 0.115) * exp(-away * 13.0) + vec3(0.1, 0.13, 0.18) * exp(-away * 46.0);
  // Long, thin cloud drawn out by a slow high wind.
  float depth = 0.34 / max(p.y + 0.12, 0.06); vec2 q = vec2(p.x * depth * 5.5 - uTime * 0.0075, depth * 3.1);
  float body = bwFbm5(vec3(q * vec2(0.7, 1.7), uTime * 0.004)) + 0.4 * bwNoise(vec3(q * vec2(0.35, 0.6) + 7.0, 2.0));
  cloud = smoothstep(0.02, 0.62, body) * smoothstep(-0.03, 0.05, p.y);
  float thin = cloud * (1.0 - cloud) * 4.0;
  vec3 lit = vec3(0.018, 0.027, 0.05) + vec3(0.3, 0.37, 0.48) * (exp(-away * 24.0) * (0.35 + 0.65 * thin)) + vec3(0.055, 0.075, 0.115) * exp(-away * 6.0) * (0.4 + 0.6 * thin);
  c = mix(c, lit, cloud * 0.8);
  if (fine) {
    vec2 cell = floor(p * 74.0); vec3 h = bwHash3(vec3(cell, 9.0)); vec2 d = (fract(p * 74.0) - 0.2 - 0.6 * h.xy) / 74.0;
    float size = 0.00075, twinkle = 0.75 + 0.25 * sin(uTime * (0.7 + h.x * 1.6) + h.y * 40.0);
    c += vec3(0.75, 0.86, 1.0) * step(0.74, h.z) * (h.z - 0.7) * 2.2 * exp(-dot(d, d) / (size * size)) * twinkle * (1.0 - cloud) * smoothstep(0.02, 0.09, away);
  }
  return c;
}
vec4 moon(vec2 p, float cloud) {
  const float R = 0.0142; vec2 d = (p - uMoonAt) / R; float r = length(d), w = max(fwidth(r), 1e-4);
  if (r > 1.0 + w) return vec4(0.0);
  vec3 n = vec3(d, sqrt(max(0.0, 1.0 - r * r)));
  float seas = smoothstep(-0.12, 0.3, bwFbm3(n * vec3(1.35, 1.6, 1.3) + vec3(4.3, 1.2, 0.4))) * smoothstep(1.0, 0.55, length(d - vec2(-0.2, 0.12)));
  float pits = bwNoise(n * 7.0 + 3.0) * 0.07 + smoothstep(0.16, 0.0, length(d - vec2(0.12, -0.62))) * 0.16;
  float day = smoothstep(-0.1, 0.35, dot(n, normalize(vec3(0.42, 0.2, 0.9))));
  vec3 c = vec3(1.0, 0.965, 0.89) * (1.0 - 0.52 * seas + pits) * (0.1 + 0.9 * day) * 0.92;
  return vec4(c, smoothstep(1.0 + w, 1.0 - w, r) * (1.0 - 0.72 * cloud));
}
vec3 scene(vec2 p, bool fine) {
  float cloud; vec3 c = sky(p, fine, cloud);
  if (fine) { vec4 m = moon(p, cloud); c = mix(c, m.rgb, m.a); }
  vec4 land = landAt(landUv(p), fine ? 0.0 : 1.6);
  return mix(c, land.rgb, land.a);
}
void main() {
  vec3 way = vWorld - cameraPosition; vec2 p = way.xy / max(-way.z, 1e-3);
  vec3 c;
  if (p.y > SHORE) {
    c = scene(p, true);
    // Low mist breathing along the far bank.
    float low = bwFbm3(vec3(p.x * 13.0 - uTime * 0.02, p.y * 70.0, uTime * 0.03));
    c = mix(c, vec3(0.055, 0.082, 0.135), exp(-(p.y - SHORE) * 95.0) * clamp(0.35 + low * 0.9, 0.0, 0.75));
  } else {
    float near = -1.0 / min(p.y, -0.01);
    vec2 q = vec2(p.x * near * 5.2, 24.0 * log(near)); float t = uTime;
    float px = max(max(length(dFdx(q)), length(dFdy(q))), 1e-4), seen = 1.0 - smoothstep(0.35, 0.9, px), seenFine = 1.0 - smoothstep(0.35, 0.9, px * 2.4);
    float swell = bwNoise(vec3(q.x * 0.45 + t * 0.12, q.y * 0.4 + t * 0.32, t * 0.13));
    float chop = bwNoise(vec3(q.x + t * 0.21, q.y + t * 0.62, t * 0.31)) * seen + 0.6 * bwNoise(vec3(q.x * 2.3 - t * 0.17, q.y * 2.4 + t * 0.9, t * 0.5)) * seenFine;
    float gust = smoothstep(-0.25, 0.45, bwNoise(vec3(q.x * 0.12 + t * 0.03, q.y * 0.13 + t * 0.05, t * 0.03)));
    float drop = SHORE - p.y, stir = (0.35 + 0.65 * gust);
    vec2 back = vec2(p.x + chop * 0.006 * stir * smoothstep(0.0, 0.05, drop), SHORE + drop * (1.0 + 0.24 * swell * stir) + (0.0015 + drop * 0.34) * chop * stir);
    back.y = max(back.y, SHORE + 0.0004);
    c = scene(back, false) * vec3(0.66, 0.76, 0.86) * (0.72 + 0.12 * chop);
    // The moon's road: each wavelet tilted the right way shows a scrap of it.
    float span = 0.006 + drop * 0.2, off = (p.x - uMoonAt.x) / span, road = exp(-off * off * 1.4) * smoothstep(0.004, 0.05, drop);
    float glint = smoothstep(0.3, 0.72, chop * 1.15 + swell * 0.32 + 0.42 * road - 0.12);
    float mean = 0.2 * (1.0 - seen);
    c += vec3(0.86, 0.94, 1.0) * road * (glint * (0.45 + 0.85 * stir) * mix(0.55, 1.0, seen) + mean * 0.7) * 0.85;
    c += vec3(0.05, 0.075, 0.12) * exp(-drop * 90.0) * 0.6;
    vec4 garden = landAt(landUv(p), 0.0);
    c = mix(c, garden.rgb, garden.a);
  }
  gl_FragColor = vec4(c * vec3(0.93, 0.97, 1.0), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Wind in the branch, the same for what is seen and for its shadow. */
const BRANCH_SWAY = /* glsl */ `
uniform float uTime;
attribute vec2 aSway; // how loose, and when it moves
vec3 swayed(vec3 p) {
  float t = uTime, gust = 0.55 + 0.45 * sin(t * 0.31 + 0.7) * sin(t * 0.17);
  vec3 q = p; float loose = aSway.x;
  q.y += gust * loose * (0.06 * sin(t * 0.83 + aSway.y * 0.6) + 0.012 * sin(t * 2.3 + aSway.y * 6.0));
  q.x += gust * loose * (0.042 * sin(t * 0.61 + 1.3 + aSway.y * 0.4) + 0.008 * sin(t * 2.9 + aSway.y * 9.0));
  q.z += gust * loose * 0.03 * sin(t * 0.71 + aSway.y);
  return q;
}`;

/** A leafy branch reaching in from the upper right of the window. */
function growBranch() {
  const random = seeded(0x3a11), position: number[] = [], normal: number[] = [], sway: number[] = [], kind: number[] = [], index: number[] = [];
  const take = (g: THREE.BufferGeometry, loose: (p: THREE.Vector3) => number, phase: number) => {
    const base = position.length / 3, p = new THREE.Vector3(), at = g.attributes.position, n = g.attributes.normal, faces = g.index!;
    for (let i = 0; i < at.count; i++) { p.fromBufferAttribute(at, i); position.push(p.x, p.y, p.z); normal.push(n.getX(i), n.getY(i), n.getZ(i)); sway.push(loose(p), phase); kind.push(0, 0); }
    for (let i = 0; i < faces.count; i++) index.push(base + faces.getX(i));
    g.dispose();
  };
  const root = new THREE.Vector3(1.35, 2.5, GLASS_Z - .75), loose = (p: THREE.Vector3) => Math.min(1.4, p.distanceTo(root) / 1.25);
  const leaf = (at: THREE.Vector3, way: THREE.Vector3, size: number) => {
    const face = new THREE.Vector3(random() - .5, .75 + random() * .5, .5 + random() * .7).normalize(), side = new THREE.Vector3().crossVectors(way, face).normalize(), up = new THREE.Vector3().crossVectors(side, way).normalize(), base = position.length / 3, rows = 6, phase = random() * 6.28;
    for (let i = 0; i <= rows; i++) for (let j = -1; j <= 1; j++) {
      const t = i / rows, half = size * .3 * Math.sin(Math.PI * Math.min(1, t * 1.02) ** .7) * (1 - .25 * t), p = at.clone().addScaledVector(way, size * t).addScaledVector(side, half * j).addScaledVector(up, half * Math.abs(j) * .35 - size * .22 * t * t);
      position.push(p.x, p.y, p.z); const n = up.clone().addScaledVector(side, -j * .35).normalize(); normal.push(n.x, n.y, n.z); sway.push(loose(at) + t * .22, phase); kind.push(1, j);
      if (i < rows && j < 1) { const k = base + i * 3 + j + 1; index.push(k, k + 3, k + 1, k + 1, k + 3, k + 4); }
    }
  };
  const twig = (from: THREE.Vector3, way: THREE.Vector3, length: number, radius: number, depth: number) => {
    const points: THREE.Vector3[] = [], step = way.clone(), p = from.clone();
    for (let i = 0; i <= 5; i++) { points.push(p.clone()); step.add(new THREE.Vector3((random() - .5) * .35, (random() - .56) * .32, (random() - .5) * .3)).normalize(); p.addScaledVector(step, length / 5); }
    take(taperedTube(points, t => radius * (1 - .88 * t), 14, 6), loose, 0);
    const curve = new THREE.CatmullRomCurve3(points);
    if (depth > 0) for (let i = 0; i < 9; i++) {
      const t = i === 8 ? .985 : .2 + i / 8 * .78, side = i % 2 ? 1 : -1, d = curve.getTangent(t), out = new THREE.Vector3(-d.y * side, d.x * side, (random() - .5) * .8).normalize();
      twig(curve.getPoint(t), d.multiplyScalar(.75).add(out.multiplyScalar(.75)).normalize(), length * (.3 + random() * .2) * (1 - .45 * t), radius * .42 * (1 - .4 * t), depth - 1);
    }
    else for (let i = 0; i < 11; i++) {
      const t = i === 10 ? 1 : .1 + i / 10 * .88, side = i % 2 ? 1 : -1, d = curve.getTangent(t), out = new THREE.Vector3(-d.y * side, d.x * side - .25, (random() - .5) * .9).normalize();
      leaf(curve.getPoint(t), d.multiplyScalar(.55).add(out).normalize(), (i === 10 ? .07 : .052) + random() * .032);
    }
  };
  twig(root, new THREE.Vector3(-1, -.02, .1).normalize(), 1.42, .016, 1);
  twig(root.clone().add(new THREE.Vector3(.02, .3, -.25)), new THREE.Vector3(-1, .02, -.05).normalize(), 1.05, .013, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 2)); g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 2)); g.setIndex(index);
  return g;
}

export interface LakeUniforms { uTime: THREE.IUniform<number>; uMoon: THREE.IUniform<THREE.Color>; uMoonAt: THREE.IUniform<THREE.Vector2>; uLamp: THREE.IUniform<number> }

export function createLakeView(shared: LakeUniforms) {
  const group = new THREE.Group(); group.name = 'sleep-lake';
  const land = new THREE.WebGLRenderTarget(1400, 1037, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const shadow = new THREE.WebGLRenderTarget(384, 384, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const far = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 5.6), new THREE.ShaderMaterial({
    name: 'SleepLake', uniforms: { uTime: shared.uTime, uMoonAt: shared.uMoonAt, tLand: { value: land.texture } }, fragmentShader: VIEW_FRAGMENT,
    vertexShader: 'varying vec3 vWorld; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
  }));
  far.position.set((WIN.x0 + WIN.x1) / 2, 1.55, GLASS_Z - 2.3); far.raycast = () => {}; group.add(far);

  const leaves = growBranch();
  const branch = new THREE.Mesh(leaves, new THREE.ShaderMaterial({
    name: 'SleepBranch', side: THREE.DoubleSide, uniforms: { uTime: shared.uTime, uMoon: shared.uMoon, uLamp: shared.uLamp },
    vertexShader: `${BRANCH_SWAY}
attribute vec2 aKind; varying vec3 vN; varying vec3 vWorld; varying vec2 vKind;
void main() { vec3 p = swayed(position); vN = normal; vKind = aKind; vWorld = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform vec3 uMoon; uniform float uLamp; varying vec3 vN; varying vec3 vWorld; varying vec2 vKind;
void main() {
  vec3 n = vN / max(length(vN), 1e-4), v = normalize(cameraPosition - vWorld), l = -vec3(${f(MOON_TRAVEL.x)}, ${f(MOON_TRAVEL.y)}, ${f(MOON_TRAVEL.z)});
  if (dot(n, v) < 0.0) n = -n;
  float nl = dot(n, l), rib = smoothstep(0.12, 0.0, abs(vKind.y)) * vKind.x;
  vec3 green = mix(vec3(0.05, 0.04, 0.03), vec3(0.036, 0.05, 0.038), vKind.x);
  vec3 h = normalize(l + v); float shine = max(dot(n, h), 0.0); shine *= shine; shine *= shine; shine *= shine; shine *= shine;
  vec3 c = green * uMoon * (max(nl, 0.0) * 0.32 + vKind.x * max(-nl, 0.0) * 0.5 * vec3(0.9, 1.15, 0.6)) + uMoon * shine * 0.05 * vKind.x;
  c += green * (vec3(0.02, 0.032, 0.06) + vec3(1.0, 0.56, 0.24) * uLamp * 0.035 * max(n.z, 0.0)) * (1.0 - 0.3 * rib);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }));
  branch.name = 'sleep-branch'; branch.frustumCulled = false; branch.raycast = () => {}; group.add(branch);

  // The same leaves as the moon sees them, laid on the plane of the glass.
  const cast = new THREE.Scene(), caster = new THREE.Mesh(leaves, new THREE.ShaderMaterial({
    side: THREE.DoubleSide, depthTest: false, uniforms: { uTime: shared.uTime },
    vertexShader: `${BRANCH_SWAY}
void main() { vec3 p = swayed(position); vec2 q = p.xy - vec2(${f(MOON_TRAVEL.x / MOON_TRAVEL.z)}, ${f(MOON_TRAVEL.y / MOON_TRAVEL.z)}) * (p.z - ${f(GLASS_Z)});
  gl_Position = vec4((q - vec2(${f(WIN.x0)}, ${f(WIN.y0)})) / vec2(${f(WIN.x1 - WIN.x0)}, ${f(WIN.y1 - WIN.y0)}) * 2.0 - 1.0, 0.0, 1.0); }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  })), eye = new THREE.OrthographicCamera();
  caster.frustumCulled = false; cast.add(caster);

  return {
    group, shadow: shadow.texture,
    /** Paint the land once the renderer exists. */
    prepare(renderer: THREE.WebGLRenderer) {
      if (supportsHdrTargets(renderer)) land.texture.type = THREE.HalfFloatType;
      const pass = new FullscreenPass(), paint = passMaterial(LAND_FRAGMENT, {}), before = renderer.getRenderTarget();
      try { pass.render(renderer, paint, land); } finally { renderer.setRenderTarget(before); paint.dispose(); pass.dispose(); }
      this.castShadow(renderer);
    },
    /** Redraws the branch's shadow; a few small triangles into a small picture. */
    castShadow(renderer: THREE.WebGLRenderer) {
      const before = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
      try { renderer.autoClear = true; renderer.setClearColor(0x000000, 0); renderer.setRenderTarget(shadow); renderer.render(cast, eye); }
      finally { renderer.autoClear = auto; renderer.setClearColor(clear, alpha); renderer.setRenderTarget(before); }
    },
    dispose() { land.dispose(); shadow.dispose(); caster.material.dispose(); },
  };
}
