import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createNoiseVolume } from '../shared/render/fireFlame';
import { patchSurface } from '../shared/render/interiorSurface';
import { fbm3, noise3, seeded } from '../shared/render/noise';
import { fireFlicker } from './fireDetail';

/*
 * The fire of 불멍 힐링, made to be looked at for a long time:
 *  - split and round firewood with bark, sawn ends and grain; only the parts
 *    that touch the coals are charred, crusted with ash and glowing,
 *  - a deep bed of coals whose heat wanders slowly from piece to piece,
 *  - flames as real sheets standing between the logs. Each one is evaluated
 *    once per pixel, so there is no marching noise, tongues keep a crisp edge
 *    at any resolution, and the logs hide what is behind them by depth.
 * Sheets are translucent rather than purely additive: where they overlap the
 * fire turns golden, never flat white, and its inner folds stay visible.
 */

type Triple = [number, number, number];
interface Firewood { radius: number; /** Axis end points. */ from: Triple; to: Triple; roll?: number; /** Split faces: outward angle and distance as a share of the radius. */ splits?: Array<[number, number]>; /** The end at `from` was sawn: a clean round face. */ sawn?: boolean }

const BED = { y: 0.115, z: -3.49, width: 1.6, depth: 0.86 };
// Two billets lie in the coals with their sawn ends toward the room, meeting behind;
// two more are laid across them, so there is a glowing hollow at the heart of the stack.
const LOGS: Firewood[] = [
  { radius: 0.112, from: [-0.462, 0.292, -3.315], to: [-0.100, 0.275, -3.80], sawn: true },
  { radius: 0.104, from: [0.478, 0.284, -3.330], to: [0.105, 0.270, -3.80], roll: 0.35, sawn: true },
  { radius: 0.088, from: [-0.47, 0.474, -3.47], to: [0.40, 0.482, -3.62], roll: 0.9 },
  { radius: 0.074, from: [-0.13, 0.755, -3.585], to: [0.51, 0.430, -3.43], roll: 0.4, splits: [[2.6, 0.92]] },
  // The backlog: it lies against the wall, half burnt, and closes the stack from behind.
  { radius: 0.112, from: [-0.50, 0.324, -3.846], to: [0.47, 0.312, -3.850], roll: 1.7 },
];
const axisOf = (log: Firewood) => new THREE.Vector3(...log.to).sub(new THREE.Vector3(...log.from));

/** One billet along x: bark on the round side, torn grain on the split faces, sawn ends. */
function firewood(log: Firewood, index: number) {
  const around = 84, along = 84, rings = 4, axis = axisOf(log), length = axis.length();
  const positions: number[] = [], locals: number[] = [], kinds: number[] = [], indices: number[] = [];
  const s = index * 5.37 + 1.9;
  const outline = (a: number, x: number) => {
    let r = log.radius * (1 + (index === 3 ? 0.19 : 0.12) * noise3(Math.cos(a) * 1.3 + s, x * 2.4, Math.sin(a) * 1.3) + (index === 2 ? 0.20 * noise3(Math.cos(a) * 0.9 + s, x * 8.5, Math.sin(a) * 0.9 + 4) : 0));
    let bark = 1;
    for (const [angle, distance] of log.splits ?? []) {
      const c = Math.cos(a - angle);
      if (c < 0.05) continue;
      const wander = noise3(x * 1.8 + s, angle, 2.2) * 0.09 + fbm3(x * 5 + s, Math.sin(a) * 6, angle * 3, 3) * 0.1;
      const flat = log.radius * (distance + wander) / c;
      // A smooth minimum: the arris between bark and split wood is worn, never saw-toothed.
      const k = log.radius * 0.16, blend = Math.max(k - Math.abs(flat - r), 0) / k;
      bark = Math.min(bark, THREE.MathUtils.smoothstep(flat / r, 0.86, 1.12));
      r = Math.min(flat, r) - blend * blend * k * 0.25;
    }
    // Plates of bark with fissures running along the grain; torn fibres on split wood.
    const plates = Math.abs(noise3(Math.cos(a) * 5.2 + s, x * 4.6, Math.sin(a) * 5.2)) + 0.45 * Math.abs(noise3(Math.cos(a) * 11 + s, x * 10, Math.sin(a) * 11));
    const kept = log.sawn ? 0.30 + 0.70 * THREE.MathUtils.smoothstep(x, -length / 2, -length / 2 + 0.10) : 1;
    r += kept * bark * (Math.min(0.5, plates) - 0.28) * log.radius * (index === 3 ? 0.15 : 0.25) + (1 - bark) * noise3(Math.cos(a) * 5, x * 2.6 + s, Math.sin(a) * 5) * log.radius * 0.03;
    return [r, bark] as const;
  };
  // Ends gnawed by the fire: unevenly rounded, more on the burnt billets than on the fresh one.
  const clean = (end: number) => log.sawn && end < 0 ? 0.16 : 1;
  const burnt = (a: number, x: number) => 1 - clean(x) * (index ? 0.30 : 0.16) * Math.exp(-((length / 2 - Math.abs(x)) / (index ? 0.038 : 0.026))) * (0.75 + 0.55 * noise3(Math.cos(a) * 1.7 + s, Math.sign(x) * 3, Math.sin(a) * 1.7));
  // Broken, not sawn, ends: each rim runs in and out as it goes round.
  const torn = (a: number, end: number) => clean(end) * (index === 3 ? 0.012 : 0.026) * noise3(Math.cos(a) * 1.3 + s, end * 4, Math.sin(a) * 1.3) + clean(end) * 0.008 * noise3(Math.cos(a) * 6 + s, end * 4, Math.sin(a) * 6);
  const push = (x: number, a: number, r: number, bark: number, end: number) => {
    const bend = Math.sin((x / length + 0.5) * Math.PI) * log.radius * 0.14;
    positions.push(x, Math.cos(a) * r + bend, Math.sin(a) * r);
    locals.push(x + index * 3.1, Math.cos(a) * r, Math.sin(a) * r);
    kinds.push(bark, end);
  };
  const grid = (columns: number, start: number, flip: boolean) => {
    for (let j = 0; j < columns; j++) for (let i = 0; i < around; i++) {
      const a = start + j * (around + 1) + i, b = a + around + 1;
      if (flip) indices.push(a, b, a + 1, a + 1, b, b + 1); else indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  };
  for (let j = 0; j <= along; j++) for (let i = 0; i <= around; i++) {
    const x = (j / along - 0.5) * length, a = i / around * Math.PI * 2;
    const [r, bark] = outline(a, x);
    push(x + Math.sign(x) * torn(a, Math.sign(x)) * THREE.MathUtils.smoothstep(Math.abs(x), length / 2 - 0.09, length / 2), a, r * burnt(a, x), bark, 0);
  }
  grid(along, 0, false);
  for (const side of [-1, 1]) {
    const start = positions.length / 3;
    for (let j = 0; j <= rings; j++) for (let i = 0; i <= around; i++) {
      const a = i / around * Math.PI * 2, x = side * length / 2;
      const [r, bark] = outline(a, x);
      push(x + side * (noise3(j + s, i * 0.21, side) * 0.0025 * (j / rings) - 0.004 * Math.min(1, j) + torn(a, side) * (1 - 0.6 * j / rings)), a, r * burnt(a, x) * (1 - j / rings), 1 - j / rings, 1); // on an end, how far out from the pith
    }
    grid(rings, start, side < 0);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('surfaceLocal', new THREE.Float32BufferAttribute(locals, 3));
  geometry.setAttribute('kind', new THREE.Float32BufferAttribute(kinds, 2));
  geometry.setIndex(indices);
  geometry.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...log.from).addScaledVector(axis, 0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), axis.clone().normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), log.roll ?? 0)), new THREE.Vector3(1, 1, 1)));
  geometry.computeVertexNormals();
  geometry.setAttribute('surfaceLocalNormal', geometry.getAttribute('normal').clone());
  return geometry;
}

/** Glowing carbon: dull red through orange to straw, radiance rising steeply with heat. */
const GLSL_EMBER = /* glsl */ `
uniform float uFireTime;
uniform float uFireHeat;
vec3 emberGlow(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c = mix(vec3(0.62, 0.028, 0.003), vec3(1.0, 0.15, 0.014), smoothstep(0.05, 0.45, t));
  c = mix(c, vec3(1.0, 0.36, 0.06), smoothstep(0.4, 0.8, t));
  c = mix(c, vec3(1.0, 0.6, 0.2), smoothstep(0.8, 1.0, t));
  return c * t * t * (0.6 + 2.6 * t);
}
// Charcoal shrinks into blocks: cracks across the grain, checks along it.
// x: distance to the nearest gap (0 in the gap), y: the block's own tone.
float shut = 0.0; // how firmly the nearest joint of the last call still holds
bool onEnd = false; // set where a billet is seen end on: its blocks lie across the face there
vec2 blocks(vec3 p, float along, float around) {
  vec2 q = onEnd ? p.yz * around * 1.7 : vec2(p.x * along, atan(p.z, p.y) / 6.2831853 * around);
  q += 0.75 * vec2(bwNoise(p * 8.0), bwNoise(p * 8.0 + 7.0)) + 0.16 * vec2(bwNoise(p * 47.0), bwNoise(p * 47.0 + 3.0));
  vec2 c = floor(q), f = q - c, near = vec2(9.0);
  float tone = 0.0, next = 0.0, third = 9.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 o = vec2(float(i), float(j)), k = c + o;
    if (!onEnd) k.y = mod(k.y, around);
    vec3 h = fract(sin(vec3(dot(k, vec2(127.1, 311.7)), dot(k, vec2(269.5, 183.3)), dot(k, vec2(419.2, 371.9)))) * 43758.5453);
    vec2 d = o + 0.5 + (h.xy - 0.5) * 0.82 - f;
    float e = dot(d, d);
    if (e < near.x) { third = near.y; near = vec2(e, near.x); next = tone; tone = h.z; }
    else if (e < near.y) { third = near.y; near.y = e; next = h.z; } else third = min(third, e);
  }
  shut = step(0.52, fract((tone + next) * 17.31)) * smoothstep(0.0, 0.16, sqrt(third) - sqrt(near.y));
  return vec2(sqrt(near.y) - sqrt(near.x), tone);
}
// x: distance to the nearest gap or craze, y: the block's tone, z: distance to the blocks' own gaps only.
vec3 charBlocks(vec3 p) {
  vec2 block = p.x > 8.4 ? blocks(p + vec3(0.117, 0.0, 0.0), 21.0, 13.0) : p.x > 5.4 ? blocks(p, 17.0, 12.0) : blocks(p, 13.5, 17.0); float held = shut;
  // Neighbouring blocks still hold together here and there: not every joint has opened.
  float gap = block.x + 0.24 * smoothstep(0.0, 0.5, bwNoise(p * 23.0 + 9.0));
  // Long checks follow the grain; short ones craze the hottest wood between them.
  gap = min(gap, 2.8 * abs(bwNoise(BW_ROT * vec3(p.x * 6.5, p.yz * 22.0))) + 0.05 + 0.5 * smoothstep(-0.1, 0.4, bwNoise(p * 9.0 + 2.0)));
  gap = min(gap, 1.5 * abs(bwNoise(vec3(p.x * 40.0, p.yz * 26.0) + 4.0)) + 0.24);
  return vec3(gap, block.y, block.x + 0.55 * held);
}
`;

/*
 * The room's key light stands in front of the fire so that it reaches the
 * walls; the fuel itself is lit from the flames behind and above it. Surfaces
 * turned toward the viewer therefore stay dark and let their embers read.
 */
const FLAME_FACING = /* glsl */ `
{
  vec3 flameSide = normalize(vec3(vSurfaceWorld.x * 0.55, 0.66, -3.66) - vSurfaceWorld);
  float turned = dot(normalize((vec4(normal, 0.0) * viewMatrix).xyz), flameSide);
  float share = mix(BILLET_FLOOR, 0.44, smoothstep(-0.25, 0.95, turned));
  // The lamp inside the fire stands for a whole volume of flame: at arm's length
  // a point's inverse square would bleach the charcoal next to it.
  vec3 toCore = vec3(0.0, 0.66, -3.66) - vSurfaceWorld;
  share *= clamp(dot(toCore, toCore) / 0.24, 0.16, 1.0);
  material.diffuseColor *= share; material.diffuseContribution *= share;
  // Soot hardly shines: without this the grazing sheen turns black char to milky brown.
  float sheen = SHEEN * share;
  material.specularColor *= sheen; material.specularColorBlended *= sheen; material.specularF90 = sheen * sheen;
}`;

const FLAME_VERTEX = /* glsl */ `
attribute vec4 sheet;
varying vec2 vPoint;
varying vec4 vSheet;
varying vec3 vPlace;
void main() {
  vPoint = uv;
  vPlace = position;
  vSheet = sheet;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// vSheet: seed, half-width, height, brightness. vPoint: metres across and up from the coals.
const FLAME_FRAGMENT = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uNoise;
uniform float uTime;
uniform float uIntensity;
uniform float uResponse;
uniform vec4 uLogStart[4];
uniform vec3 uLogEnd[4];
varying vec2 vPoint;
varying vec4 vSheet;
varying vec3 vPlace;
float broad(vec3 p) { return texture(uNoise, p).r * 2.0 - 1.0; }
float mid(vec3 p) { return texture(uNoise, p).g * 2.0 - 1.0; }
float fine(vec3 p) { return texture(uNoise, p).b * 2.0 - 1.0; }
// A rounded ridge: a plain 1 - |n| would leave a hair-thin crease through the flame.
float ridge(float n) { return 1.105 - sqrt(n * n + 0.011); }
// Rounder still, for the crests: a sharp one would draw its tongue out into a wire.
float crown(float n) { return 1.190 - sqrt(n * n + 0.036); }
void main() {
  float seed = vSheet.x, halfWidth = vSheet.y, tall = vSheet.z;
  float t = uTime * 0.67 + 3.84;
  vec2 p = vPoint;
  float h = p.y / tall, lick = 1.0 - step(0.8, tall); // lick: the small flames in front of the billets
  // Gas accelerates as it climbs, so patterns stretch and hurry toward the tips.
  float rise = pow(max(p.y, 0.0) + 0.02, 0.72);
  float free = smoothstep(0.02, 0.75, h);
  // Curls keep their size in metres: a short flame is not folded up like a tall one.
  float supple = clamp(tall / 1.35, 0.4, 1.0) * free;
  // Lazy sway of the whole sheet, then curls that travel up its flanks.
  float x = p.x + broad(vec3(seed, rise * 0.17 - t * 0.055, seed * 1.7 + 0.21)) * 0.30 * supple;
  x += broad(vec3(p.x * 0.42 + seed, rise * 0.42 - t * 0.180, seed + 0.13)) * 0.17 * supple;
  x += mid(vec3(p.x * 0.55 - seed, rise * 0.62 - t * 0.30, seed + 0.47)) * 0.075 * (0.15 + supple);
  // High up it curls: no tip stands there like a drawn line.
  x += (1.0 - lick) * (0.072 * broad(vec3(seed * 3.7 + p.x * 1.25, p.y * 0.60 - t * 0.21, 0.52)) + 0.020 * mid(vec3(seed * 1.3 + p.x * 0.9, p.y * 1.1 - t * 0.34, 0.18))) * smoothstep(0.45, 1.05, p.y);
  // Near the wood the flow is still ragged: feet of flame step sideways as they catch.
  x += 0.075 * broad(vec3(seed * 2.0 + p.x * 0.4, p.y * 0.9 - t * 0.16, 0.77)) * (1.0 - smoothstep(0.15, 0.75, p.y));
  // The draught drags every root toward the heart of the stack: a tongue at the side slants in and goes down behind the wood, it never ends in the air.
  x += (1.0 - lick) * 0.62 * vPlace.x * (1.0 - smoothstep(0.16, 0.98, p.y));
  // The burning stretch of wood wanders, so the foot of the fire never sits still.
  float middle = x - 0.17 * broad(vec3(seed * 2.0, t * 0.085, 0.37)), flankOf = 2.0 * smoothstep(-0.07, 0.07, middle) - 1.0;
  float s = abs(middle) / (halfWidth * (1.0 + 0.24 * broad(vec3(0.61, t * 0.08, seed))));
  // Drawn in at the foot, where the draught feeds it, so no flame starts from a straight edge.
  s *= 1.10 + 0.16 * (1.0 - smoothstep(0.24, 1.15, p.y + 0.12 * mid(vec3(seed, p.y * 0.8 - t * 0.16, 0.41)))) + 0.72 * smoothstep(0.08, 0.72, h) + 0.46 * smoothstep(0.26, 0.62, p.y);
  // Its sides are never a wall: lobes of air climb along them and peel wisps away.
  s += 0.52 * smoothstep(0.24, 0.85, s) * smoothstep(0.10, 0.36, p.y) * max(mid(vec3(seed * 3.0 + 0.31 * flankOf, rise * 1.02 - t * 0.33, seed + 0.53)), -0.16); // air eats in, no lobe steps out
  // A flame is a drop, fullest a hand above the wood: where the great ones stand behind the billet they lean in.
  s += 0.34 * (1.0 - smoothstep(0.22, 0.86, p.y + 0.22 * mid(vec3(seed * 5.0 + 0.27 * flankOf, t * 0.11, 0.83)))) * smoothstep(0.30, 0.90, s);
  // Each side draws in and swells out in its own time.
  s *= 1.0 + (0.58 * broad(vec3(flankOf * 2.7 + seed * 1.9, p.y * 0.62 - t * 0.15, 0.29)) + 0.15 * mid(vec3(flankOf * 1.9 + seed * 4.1, p.y * 0.80 - t * 0.24, 0.63)));
  // The side turned away from the heart of the fire slants inward as it climbs, and lobes travel up it.
  float outer = smoothstep(0.0, 0.035, middle * vPlace.x) * smoothstep(0.10, 0.45, p.y);
  s *= 1.0 + outer * (0.12 + 0.56 * smoothstep(0.12, 0.80, p.y) + 0.66 * mid(vec3(seed * 7.0 + 0.23 * flankOf, p.y * 1.20 - t * 0.31, 0.37)));
  float reach = 1.0 - smoothstep(0.22, 1.0, s);
  if (lick < 0.5 && reach < 0.10) discard; // no gas so far out: nothing more to work out
  // Tongues: slow swellings along the fuel, drawn to pointed crests with clefts between.
  float swell = 0.5 + 0.5 * broad(vec3(x * 0.52 + seed * 3.1, t * 0.031, seed + 0.71));
  float crest = crown(mid(vec3(x * 0.60 + seed * 1.3, t * 0.043, seed + 0.33)));
  vec3 combAt = vec3(x * 0.55 - seed, rise * 0.05 - t * 0.075, seed + 0.83);
  float comb = crown(mid(combAt));
  // A crest that its own neighbourhood does not share would draw out into a wire: it burns lower.
  float left = crown(mid(combAt - vec3(0.055, 0.0, 0.0))), right = crown(mid(combAt + vec3(0.055, 0.0, 0.0)));
  comb = min(comb, 0.10 + 0.5 * (left + right));
  // And where two crests stand close the gas between them burns as well: one flame with a fold in it, not two ribbons.
  left = max(left, max(crown(mid(combAt - vec3(0.110, 0.0, 0.0))), 0.97 * crown(mid(combAt - vec3(0.170, 0.0, 0.0)))));
  right = max(right, max(crown(mid(combAt + vec3(0.110, 0.0, 0.0))), 0.97 * crown(mid(combAt + vec3(0.170, 0.0, 0.0)))));
  float fold = min(left, right) - 0.02 - 0.26 * smoothstep(0.55, 1.05, h), joined = smoothstep(0.02, 0.20, fold - comb);
  comb = max(comb, fold);
  float top = reach * (0.08 + 0.47 * swell * crest * crest + 0.65 * comb * comb * mix(comb, 0.85, 0.5) * (0.55 + 0.6 * swell) * mix(0.22, 1.0, smoothstep(0.12, 0.62, reach)) + 0.10 * uResponse);
  top *= mix(0.42, 1.0, smoothstep(0.10, 0.66, reach)) * mix(0.12, 1.0, smoothstep(0.24, 0.84, reach + 0.14 * mid(vec3(x * 1.3 + seed, t * 0.06, 0.77)))) * (1.12 + 0.24 * broad(vec3(seed * 0.2, t * 0.024, 0.15))); // the outermost tongues stay low, never a lone thread
  if (lick < 0.5 && top - h * 0.92 < -0.34) discard; // nor so far above the tips
  // Folds rising through the sheet: long threads along the flow, eating into the tips.
  float threads = mid(vec3(x * 1.05 + seed, rise * 0.40 - t * 0.275, seed + 0.59));
  // The finest threads are thinner than a pixel from across the room: there they would break into dots.
  float pixel = length(vec2(dFdx(p.x), dFdy(p.y))), seen = 1.0 - 0.92 * smoothstep(0.0018, 0.0052, pixel);
  float wisps = seen * fine(vec3(x * 1.15 - seed, rise * 0.55 - t * 0.43, seed + 0.09));
  float body = top - h * 0.92 + (threads * 0.21 + wisps * 0.055) * (0.18 + 0.9 * free * (1.0 - 0.82 * smoothstep(0.36, 0.86, h))) * mix(0.30, 1.0, smoothstep(0.10, 0.62, reach)) - 0.27 * free * free * (1.0 - comb) * (0.62 + 0.76 * smoothstep(-0.28, 0.28, mid(vec3(x * 0.42 - seed * 1.9, p.y * 0.80 - t * 0.29, 0.69))));
  // Clefts part a broad crest into several points.
  float parting = 0.30 + 1.05 * smoothstep(-0.26, 0.30, mid(vec3(x * 0.55 + seed * 2.3, p.y * 0.95 - t * 0.33, 0.44)));
  body -= 0.24 * parting * (1.0 - 0.75 * joined) * free * smoothstep(0.15, 0.60, reach) * smoothstep(0.22, 0.78, h / max(top, 0.05)) * smoothstep(-0.16, 0.40, mid(vec3(x * 1.6 + seed * 5.0, rise * 0.20 - t * 0.125, seed + 0.19)));
  body -= 0.86 * (1.0 - smoothstep(0.10, 0.66, reach)) * (1.0 - smoothstep(0.60, 1.10, p.y)); // and no foot steps out beside it
  // The foot of the fire is several fires: each root burns by itself, with dark between.
  float low = (1.0 - lick) * (1.0 - smoothstep(0.36, 1.00, p.y));
  float bent = x + 0.075 * mid(vec3(seed * 3.0, p.y * 1.05 - t * 0.24, 0.91)); // no root stands up straight
  float roots = mid(vec3(bent * 1.75 + seed * 11.0, p.y * 0.22 - t * 0.050, seed + 0.66));
  // Each narrows as it climbs: away from the heart of the fire nothing stands up like a wall.
  float lean = 1.6 * max(p.y - 0.18, 0.0) * (1.0 - smoothstep(0.80, 0.98, reach));
  // They thin out toward each other; a gap that cut the sheet would leave petals hanging in the air.
  float between = low * smoothstep(-0.24, 0.50, roots + lean) * mix(0.35, 1.0, step(-3.86, vPlace.z)); // the hindmost stays whole and closes the gaps in the others
  body -= 0.26 * between;
  // The small flames are drawn one by one: each is rooted in the coals and pulled out to a single point that leans and
  // whips. They come in groups that share a foot, and every one has its own clock: some die back while others stretch.
  if (lick > 0.5) {
    float perch = step(0.45, vPlace.y - p.y); // those along the crest of the billet across never all go out: the fire behind is rooted there
    float pitch = 0.036 + 0.085 * tall, apart = 1.0;
    float torn = mid(vec3(p.x * 1.7 + seed * 3.0, p.y * 1.25 - t * 0.46, seed + 0.4)), wander = broad(vec3(p.x * 0.5 + seed, p.y * 0.8 - t * 0.24, seed + 0.7));
    float upright = p.x - 0.50 * p.y * wander, home = floor(upright / pitch); // they lean together in the draught
    body = -1.0; top = 0.0;
    for (int k = -2; k <= 2; k++) {
      float id = home + float(k), lot = fract(sin(id * 91.7 + floor(seed * 1000.0 + 0.5) * 7.13) * 43758.5), mate = fract(lot * 57.31);
      float foot = (id + 0.5 + 0.7 * (lot - 0.5)) * pitch, side = foot / halfWidth;
      float group = smoothstep(-0.30, 0.24, broad(vec3(foot * 0.95 + seed * 3.0, t * 0.040, seed + 0.15)) + 0.12 - 0.30 * side * side); group = max(group, 0.92 * perch);
      float life = smoothstep(-0.30, 0.40, broad(vec3(lot * 7.0, t * 0.075 + mate, seed + 0.2)) + 0.35 * mid(vec3(mate * 5.0, t * 0.15, lot))); life = max(life, 0.66 * perch);
      float high = tall * max(1.0 - 0.8 * side * side, 0.0) * group * mix(0.24, 1.0, life) * mix(0.34, 1.06, mate) * (1.0 + 0.22 * uResponse);
      float v = clamp(p.y / max(high, 0.02), 0.0, 1.4);
      float lean = high * v * (0.24 * (mate - 0.5) * v + 0.17 * v * mid(vec3(mate * 3.0, p.y * 0.95 - t * 0.40, lot)));
      float wide = pitch * mix(0.56, 1.30, fract(lot * 23.7)) * (0.16 + 0.84 * high / tall) * (0.52 + 2.20 * v) * pow(max(1.0 - v, 0.0), 1.32) * (1.0 + 0.75 * torn * smoothstep(0.05, 0.35, v));
      float mine = v > 1.0 ? -1.0 : 0.5 * (wide - abs(upright - foot - lean)) / (wide + 0.014 + 0.030 * (1.0 - smoothstep(0.008, 0.030, wide))) - 0.5 * (1.0 - smoothstep(0.12, 0.30, high / tall)) - 0.46 * smoothstep(0.66, 1.0, v); // a point, never a hair
      float join = max(0.30 - abs(body - mine), 0.0) / 0.30;
      float over = smoothstep(-0.09, 0.09, mine - body); top = mix(top, high / tall, over); apart = mix(apart, v, over);
      body = max(body, mine) + 0.075 * join * join; // two that touch share one skin
    }
    h = clamp(apart, 0.0, 1.0); between = 0.0; reach = 1.0;
  }
  // Seen from the room the great flames rise from behind the billets. Just over the wood the gas is thin and
  // dark orange, and burns up yellow a hand higher: no pale sheet ends in the wood's own outline.
  float rooted = 1.0;
  if (lick < 0.5) for (int i = 2; i < 4; i++) {
    vec3 along = uLogEnd[i] - uLogStart[i].xyz, off = vPlace - uLogStart[i].xyz, over = normalize(cross(along, vPlace - cameraPosition));
    over *= sign(over.y);
    float share = dot(off, along) / dot(along, along), gap = dot(off, over) - uLogStart[i].w;
    float ends = smoothstep(-0.12, 0.10, share) * (1.0 - smoothstep(0.90, 1.12, share));
    float far = smoothstep(0.0, i == 2 ? 0.17 : 0.09, gap + 0.20 * threads + 0.09 * wisps + 0.04);
    rooted *= mix(1.0, i == 2 ? mix(0.12, 1.0, far) : mix(0.62, 1.0, far), ends * step(-0.03, gap));
  }
  // Gas has no outline: its skin spans a few pixels. Measured on the sheet itself, since the slope of the flame is only known in blocks of two by two.
  float px = pixel, edge = 16.0 * px, skin = smoothstep(0.0, mix(46.0, 26.0, lick) * px + 0.012 + 1.2 * min(fwidth(body), 0.04) + 0.24 * (1.0 - lick) * smoothstep(0.06, 0.55, abs(left - right)), body); // where a fold makes the flank steep, wider still; no more than this, or the blocks show
  // Out on the flanks the gas is thin: stray threads and lobes fade instead of standing alone.
  float cover = smoothstep(0.0, lick * 0.10 + (1.0 - lick) * (0.040 + 0.135 * h + 0.30 * (1.0 - lick) * h * h + 0.15 * low) * mix(2.9, 1.0, smoothstep(0.10, 0.72, reach)) + edge, body);
  cover *= mix(smoothstep(0.17, 0.44, reach + 0.05 * threads), 1.0, lick);
  if (cover < 0.003) discard;
  // Thin gas: transparent just above the fuel, fullest at a third of its height.
  float root = smoothstep(mix(0.05, -0.01, lick), mix(0.36, 0.13, lick), p.y + 0.09 * threads);
  float depth = clamp(body * 2.0, 0.0, 1.0);
  // Heat gathers inside the folds; the skin of the flame is cooler and redder.
  // Toward the root it cools as well: dim yellow would turn olive, dim orange stays fire.
  // A slender tongue has a core of its own, golden low down and red toward its tip.
  float core = clamp(body / (0.55 * max(top, 0.12)), 0.0, 1.0);
  float heat = 0.12 + 0.72 * max(depth, 0.60 * core * core) + 0.38 * threads + 0.02 * wisps - 0.34 * h - 0.36 * smoothstep(0.50, 1.0, h * 0.92 / max(top, 0.10));
  heat = clamp(heat, 0.0, 1.0) * mix(0.10, 1.0, smoothstep(0.02, 0.46, p.y + 0.10 * threads)) * mix(0.86, 1.0, smoothstep(0.55, 0.9, vSheet.w));
  // A small flame is dim at its foot, straw in its belly and red toward the point.
  heat = mix(heat, clamp(0.26 + 0.74 * depth + 0.42 * threads + 0.16 * wisps - 0.50 * h * h, 0.0, 0.92) * mix(0.25, 1.0, smoothstep(-0.02, 0.14, p.y + 0.09 * threads)), lick);
  heat *= mix(1.0, 0.58 + 0.42 * smoothstep(0.25, 0.75, reach), low); // starved at the sides, it burns red
  heat *= 0.55 + 0.45 * rooted;
  // Between two threads of fire the gas is cooler: orange, and red where it is thinnest.
  float warm = heat, strand = ridge(mid(vec3(x * 1.15 + seed * 4.1, rise * 0.36 - t * 0.25, seed + 0.91)));
  // The brightest gas is in the middle of a sheet: a flank that shone would hang there like a flame of its own.
  strand *= mix(1.0, 0.62 + 0.38 * smoothstep(0.34, 0.86, reach), 1.0 - lick);
  heat *= mix(1.0, 0.54 + 0.54 * smoothstep(0.26, 1.0, strand), (1.0 - lick) * smoothstep(0.30, 0.60, p.y));
  // Broad folds of cooler gas climb through the great flames: gold and orange lie beside the pale heart.
  float drape = mid(vec3(x * 0.95 - seed * 2.7, rise * 0.46 - t * 0.27, 0.37)) + 0.45 * mid(vec3(x * 1.9 + seed * 1.3, rise * 0.70 - t * 0.33, 0.68));
  heat *= 1.0 - 0.58 * (1.0 - lick) * smoothstep(-0.10, 0.32, drape) * smoothstep(0.22, 0.55, p.y);
  vec3 color = mix(vec3(0.90, 0.062, 0.004), vec3(1.0, 0.170, 0.012), smoothstep(0.05, 0.43, heat));
  color = mix(color, vec3(1.0, 0.365, 0.046), smoothstep(0.40, 0.78, heat));
  color = mix(color, vec3(1.0, 0.600, 0.155), smoothstep(0.70, 1.0, heat));
  // Low in the fire the skin of one tongue lies against the body of the next: no dark seam between them.
  float close = (1.0 - lick) * (1.0 - smoothstep(0.42, 0.95, p.y)) * smoothstep(0.46, 0.84, reach);
  color = mix(color, vec3(1.0, 0.275, 0.030), 0.40 * close * (1.0 - smoothstep(0.30, 0.60, heat)));
  float radiance = mix(mix(0.46, 0.66, close), 2.6, heat * heat);
  // Bright filaments climb through the body of the flame with darker gas between.
  float thread = mix(0.62, ridge(fine(vec3(x * 1.5 - seed * 2.7, rise * 0.26 - t * 0.27, seed + 0.37))), seen);
  radiance *= mix(1.0, 0.34 + 0.86 * strand * strand * strand + 0.11 * thread * thread * thread, mix(mix(0.95 * mix(0.62, 1.0, depth), 1.0, 0.7 * low), 0.42, lick));
  // Low on the flanks the sheet is a few separate threads of fire, dim between them.
  float flank = low * (1.0 - smoothstep(0.42, 1.02, reach));
  radiance *= mix(1.0, 0.24 + 1.45 * strand * strand * strand, 0.92 * flank);
  // A brighter line where air meets fuel gives each fold its outline.
  float rim = smoothstep(0.0, 0.05, body) * (1.0 - smoothstep(0.05, 0.19, body));
  radiance += 0.03 * rim * (1.0 - 0.5 * h) * mix(1.0, smoothstep(0.30, 0.85, reach), low);
  float streams = smoothstep(0.42, 0.92, 1.0 - abs(mid(vec3(x * 1.45 + seed * 2.3, rise * 0.16 - t * 0.12, seed + 0.27))));
  float opacity = cover * mix(0.04, 1.0, root * root) * mix(streams, 1.0, max(lick, smoothstep(0.16, 0.52, p.y)));
  // Out at the sides the fire has little to burn: low, sheer licks and no wall.
  opacity *= mix(1.0, smoothstep(0.12, 0.70, reach + 0.36 * threads), (1.0 - lick) * (1.0 - smoothstep(0.40, 0.95, p.y)));
  opacity *= mix(1.0, (0.16 + 0.95 * strand * strand) * smoothstep(0.05, 0.30, p.y + 0.12 * threads + 0.06 * wisps), 0.92 * flank);
  // The lowest reach of the great flames is broken by the billet they rise behind: tongues, not a bank.
  opacity *= mix(1.0, smoothstep(0.34, 0.80, reach + 0.26 * threads) * mix(0.30 + 0.95 * strand, 1.0, smoothstep(0.62, 0.95, reach)), (1.0 - lick) * (1.0 - smoothstep(0.38, 0.72, p.y)));
  opacity *= mix(1.0, smoothstep(0.20, 0.50, heat), low * (1.0 - smoothstep(0.55, 0.90, reach))); // no cool curl stays behind at the sides
  // Gas too thin and cool to fill its sheet falls apart into threads: never a pane with an upright edge. Only the gas
  // itself counts, not the folds laid over it: a dark fold in a full flame is orange, not a hole.
  float sparse = (1.0 - lick) * max(1.0 - smoothstep(0.24, 0.62, warm), 1.0 - smoothstep(0.22, 0.86, depth)) * smoothstep(0.30, 0.75, p.y);
  opacity *= mix(1.0, smoothstep(0.46, 1.04, strand + 0.12 * wisps), 0.94 * sparse);
  opacity *= mix(1.0, smoothstep(0.08, 0.50, heat), 0.72 * (1.0 - lick) * smoothstep(0.55, 0.95, p.y));
  opacity *= 1.0 - 0.90 * between;
  opacity *= 1.0 - (1.0 - lick) * smoothstep(0.27, 0.40, abs(vPlace.x - 0.05) + 0.10 * threads) * (1.0 - smoothstep(0.26, 0.62, p.y)); // past the ends of the stack nothing feeds it
  opacity = mix(opacity, smoothstep(0.16, 0.66, opacity), low); // a tongue or nothing: no veil with the wall showing through
  opacity *= mix(0.62, 1.0, rooted); // thinner there, but it never lets go of the wood
  // High up the cool skin of a tongue is all but clear: its tip has no outline.
  opacity *= mix(1.0, smoothstep(0.02, 0.30, heat + 0.10 * wisps), 0.72 * (1.0 - lick) * smoothstep(0.42, 0.85, h));
  // A sheet thins to nothing where it meets a billet, so no cut line shows on the wood.
  float fray = 0.055 + 0.13 * smoothstep(-0.35, 0.45, threads + 0.5 * wisps), veil = min(1.0, 0.27 + 0.50 * smoothstep(0.45, 0.95, streams) + 0.45 * lick);
  for (int i = 0; i < 4; i++) {
    vec3 along = uLogEnd[i] - uLogStart[i].xyz, off = vPlace - uLogStart[i].xyz;
    float share = clamp(dot(off, along) / dot(along, along), 0.0, 1.0);
    vec3 away = off - along * share;
    // In front of a billet only a veil of gas passes: the wood keeps its dark shape.
    float beside = length(vec3(away.xy, away.z * (away.z > 0.0 ? 0.30 : 1.0))) - uLogStart[i].w;
    float thin = i == 2 ? mix(veil, 0.16 * veil, smoothstep(0.62, 0.82, share)) : veil; // the short end behind stays solid wood
    opacity *= smoothstep(0.0, i == 2 ? fray * mix(1.0, 0.30, lick * step(0.0, away.z)) : fray, length(away) - uLogStart[i].w) * mix(thin, 1.0, smoothstep(-0.05, 0.11, beside + 0.05 * threads));
  }
  // Thin yellow gas over dark wood would look olive: what is faint burns orange.
  color = mix(vec3(1.0, 0.200, 0.018), color, mix(1.0, smoothstep(0.30, 0.85, opacity), lick));
  // Between two small flames the wood shows: the coolest gas there is all but clear.
  opacity *= mix(1.0, smoothstep(0.02, 0.34, heat), 0.85 * lick);
  color *= mix(vec3(1.0), vec3(1.0, 0.80, 0.56), lick); // close to the embers it burns a deeper orange
  // Yellow that hardly glows turns olive against the bricks: what is dim is red.
  color = mix(vec3(1.0, 0.150, 0.010), color, smoothstep(0.30, 1.15, radiance));
  vec3 light = color * radiance * opacity;
  // Dense where it is hot, sheer along its skin.
  float solid = opacity * mix(mix(0.62, 0.56, close), 0.985, smoothstep(0.0, 0.34, depth)) * mix(1.0, 0.10 + 0.90 * smoothstep(0.06, 0.60, depth), lick) * mix(1.0, 0.06 + 0.94 * smoothstep(0.16, 0.52, heat), lick); // a cool tip never darkens the fire behind it
  // Nor does the skin of a nearer tongue draw a dark line across the bright gas behind it.
  float nearer = (1.0 - lick) * smoothstep(-3.86, -3.76, vPlace.z);
  solid *= mix(1.0, 0.05 + 0.95 * smoothstep(0.10, 0.62, depth) * smoothstep(0.20, 0.80, radiance), nearer);
  solid *= 1.0 - 0.10 * nearer * smoothstep(0.55, 0.95, p.y); // high up it only adds its light
  solid *= mix(1.0, smoothstep(0.20, 0.95, radiance), low);
  float sheer = solid;
  solid = mix(solid, 1.0 - pow(1.0 - min(solid, 0.999), mix(9.0, 7.0, nearer)), (1.0 - 0.6 * lick) * smoothstep(0.08, 0.32, solid) * smoothstep(0.12, 0.32, heat)); // the body of the fire hides the wall behind it
  // What covers more also shines more, or its edge would be a dark line; never more than the gas itself, or it would be a bright one.
  light *= min(solid / max(sheer, 1e-3), max(solid, opacity) / max(opacity, 1e-3)) * skin; solid *= skin;
  gl_FragColor = vec4(light * vSheet.w * uIntensity, solid);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Back to front: x, z, seed, half-width, height, brightness. */
const SHEETS: Array<[number, number, number, number, number, number, number?]> = [
  [-0.03, -3.88, 0.137, 1.00, 2.06, 0.86],
  [-0.24, -3.72, 0.421, 0.80, 2.18, 0.84],
  [0.22, -3.68, 0.733, 0.76, 2.06, 0.90],
  [0.00, -3.62, 0.287, 0.92, 1.96, 0.98],
  // Two lesser fires at its sides, so it stands broad and uneven.
  [-0.30, -3.78, 0.291, 0.54, 1.38, 0.88],
  [0.30, -3.76, 0.867, 0.54, 1.34, 0.90],
  // Tongues that rise from just behind the billets: the great flames have their roots in these.
  [-0.12, -3.69, 0.377, 0.28, 0.74, 0.92, 0.42],
  [0.10, -3.71, 0.569, 0.46, 0.78, 0.92, 0.40],
  [0.14, -3.51, 0.713, 0.27, 0.52, 0.84, 0.43],
  // Licks that come round the front of the billets.
  // In the hollow of the stack, and climbing out of it round the billet across.
  [0.02, -3.66, 0.353, 0.36, 0.70, 0.86],
  [0.03, -3.36, 0.271, 0.20, 0.79, 0.86, 0.22],
  [0.10, -3.27, 0.911, 0.26, 0.37, 0.64],
  [-0.22, -3.23, 0.613, 0.36, 0.40, 0.66],
  [-0.06, -3.25, 0.189, 0.42, 0.33, 0.60],
  // One that burns on the face of the billet across and folds over its upper edge.
  [-0.06, -3.33, 0.803, 0.36, 0.79, 0.86, 0.20],
  // Single tongues curl up over its upper edge, each from its own height, so the great flames behind never end in a straight line.
  [-0.21, -3.447, 0.533, 0.24, 0.42, 0.84, 0.535],
  [-0.24, -3.345, 0.123, 0.24, 0.72, 0.84, 0.21],
  [-0.19, -3.315, 0.883, 0.19, 0.74, 0.86, 0.20],
  [0.18, -3.300, 0.637, 0.18, 0.62, 0.82, 0.20],
  [-0.02, -3.478, 0.457, 0.22, 0.44, 0.86, 0.545],
  [-0.11, -3.425, 0.747, 0.18, 0.72, 0.84, 0.23],
];

function flameSheets() {
  const geometries = SHEETS.map(([cx, z, seed, half, tall, power, base = 0.19]) => {
    const w = half * 1.5;
    const g = new THREE.PlaneGeometry(w * 2, tall * 1.18);
    g.translate(0, tall * 0.59, 0);
    const p = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i), p.getY(i));
    g.translate(cx, base, z);
    g.setAttribute('sheet', new THREE.BufferAttribute(new Float32Array(p.count * 4).map((_, i) => [seed, half, tall, power][i % 4]), 4));
    return g;
  });
  const merged = mergeGeometries(geometries, false)!;
  geometries.forEach(g => g.dispose());
  return merged;
}

export function createHearthFire(light: { intensity: number; inner: number }) {
  const random = seeded(0x58251);
  const group = new THREE.Group();
  const time = { value: 0 }, heat = { value: 1 };
  const flameCentre = new THREE.Vector3(0, 0.52, -3.6);

  // --- Firewood -------------------------------------------------------------------
  const billets = LOGS.map(firewood);
  const woodGeometry = mergeGeometries(billets, false)!;
  billets.forEach(g => g.dispose());
  // Centred on its own origin so the touch target projects onto the stack itself.
  woodGeometry.computeBoundingBox();
  const centre = woodGeometry.boundingBox!.getCenter(new THREE.Vector3());
  woodGeometry.translate(-centre.x, -centre.y, -centre.z);
  const wood = patchSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.94, metalness: 0, emissive: '#ffffff' }), {
    key: 'hearth-firewood', localAttribute: true, uniforms: { uFireTime: time, uFireHeat: heat },
    fragmentHeader: `${GLSL_EMBER}\nvarying vec2 vKind;\nfloat reliefBark = 0.0, reliefChar = 0.0, billetEnd = 0.0, fibreSeen = 0.0, fissureSeen = 0.0, reliefSeen = 1.0;
float fwHighAsh(vec3 at, float up, float tone, float block) { return 0.62 * smoothstep(0.30, 0.85, up) * smoothstep(-0.05, 0.42, bwFbm3(at * 11.0) + 0.30 * tone + 0.35 * (block - 0.5)); }
// Fissured bark: every layer runs with the grain, and none is finer than the pixels.
float barkFissures(vec3 p) {
  vec3 q = vec3(p.x * 12.0, p.yz * 30.0);
  float a = 1.0 - abs(bwNoise(q)), b = 1.0 - abs(bwNoise(q * vec3(1.6, 2.2, 2.2) + 4.0));
  return 0.62 * a * a + 0.38 * mix(0.6, b * b, fissureSeen);
}`,
    color: `
vec3 fwP = vSurface; onEnd = vKind.y > 0.5;
fibreSeen = bwResolve(length(fwidth(fwP)) * 110.0); fissureSeen = bwResolve(length(fwidth(fwP)) * 80.0); // fibres finer than the pixels would break into dashes
vec3 fwView = normalize(cameraPosition - vSurfaceWorld), fwRound = normalize(vSurfaceNormal);
if (fwP.x > 5.4) { vec3 fwFrom = fwP.x > 8.4 ? vec3(${LOGS[3].from.map(v => v.toFixed(3)).join(', ')}) : vec3(${LOGS[2].from.map(v => v.toFixed(3)).join(', ')}), fwAxis = (fwP.x > 8.4 ? vec3(${LOGS[3].to.map(v => v.toFixed(3)).join(', ')}) : vec3(${LOGS[2].to.map(v => v.toFixed(3)).join(', ')})) - fwFrom, fwOff = vSurfaceWorld - fwFrom;
  fwRound = normalize(fwOff - fwAxis * dot(fwOff, fwAxis) / dot(fwAxis, fwAxis)); }
float fwTurned = clamp(dot(fwRound, fwView), 0.0, 1.0); fibreSeen *= smoothstep(0.25, 0.70, fwTurned);
float fwEnd = vKind.y, fwRadius = length(fwP.yz);
// Three woods in one billet: grey-brown bark, pale split grain, ringed sawn ends.
float fwFibre = bwSeen(vec3(fwP.x * 9.0, fwP.yz * 85.0), fibreSeen);
// Torn edge between bark and split wood: ragged along the fibres, not along the mesh.
float fwBark = smoothstep(0.30, 0.70, vKind.x + 0.22 * fwFibre + 0.20 * bwNoise(fwP * 21.0)) * (1.0 - fwEnd);
float fwFissure = fwBark > 0.002 ? barkFissures(fwP) : 0.0, fwCut = step(0.002, fwEnd); // what only the sawn ends show is worked out only there
float fwRing = 0.5 + 0.5 * sin((fwRadius + 0.004 * bwSeen(fwP * 24.0, fwCut)) * 430.0);
// Bark breaks into long plates: dark in the furrows, paler where their edges lift.
vec2 fwPlate = fwBark > 0.002 ? blocks(fwP, 9.5, 9.0) : vec2(0.0);
float fwFurrow = (1.0 - smoothstep(0.0, 0.26, fwPlate.x)) * mix(0.45, 1.0, smoothstep(-0.25, 0.25, bwNoise(fwP * 17.0 + 3.0))), fwLift = smoothstep(0.14, 0.24, fwPlate.x) * (1.0 - smoothstep(0.24, 0.46, fwPlate.x));
vec3 fwColor = mix(vec3(0.062, 0.042, 0.030), vec3(0.128, 0.094, 0.070), 0.25 + 0.6 * smoothstep(0.30, 0.90, fwFissure)) * (0.70 + 0.55 * fwPlate.y);
fwColor = mix(fwColor, vec3(0.200, 0.175, 0.150), 0.30 * fwLift) * (1.0 - 0.50 * fwFurrow);
fwColor = mix(vec3(0.215, 0.130, 0.074) * (0.78 + 0.42 * fwFibre + 0.16 * bwNoise(fwP * 9.0)), fwColor, fwBark);
fwColor = mix(fwColor, vec3(0.115, 0.076, 0.050) * (0.46 + 0.62 * fwRing), fwEnd);
// The two lower billets show the saw's clean face, checked from the pith and paler toward the bark.
float fwSawn = fwEnd * step(fwP.x, 4.2), fwRim = vKind.x + 0.035 * bwSeen(fwP * 26.0, fwCut), fwOther = step(1.5, fwP.x);
vec2 fwFace = fwP.yz - mix(vec2(0.012, -0.008), vec2(-0.020, 0.017), fwOther); // each has its own pith
float fwTurn = atan(fwFace.y, fwFace.x) + 3.14159;
float fwYears = 0.5 + 0.5 * sin((length(fwFace) + 0.0070 * bwSeen(fwP * 15.0, fwCut) + 0.0022 * bwSeen(fwP * 47.0, fwCut)) * mix(560.0, 470.0, fwOther));
// Hair checks run out from the pith, a few long and the rest short.
float fwEvery = mix(3.0, 5.0, fwOther) / 6.28318, fwSpoke = fwTurn * fwEvery + 0.16 * bwSeen(fwP * 34.0, fwCut), fwRay = floor(fwSpoke), fwOff = abs(fract(fwSpoke) - 0.5 - 0.5 * (bwHash1(vec3(fwRay, floor(fwP.x), 3.0)) - 0.5)) / fwEvery * length(fwFace);
float fwLong = 0.34 + 0.66 * bwHash1(vec3(fwRay, floor(fwP.x), 8.0)), fwFine = length(fwidth(fwP)) * 0.6;
float fwCheck = fwEnd * (1.0 - smoothstep(0.0004, 0.0022 + fwFine, fwOff)) * smoothstep(0.02, 0.10, fwRim) * (1.0 - smoothstep(fwLong, fwLong + 0.10, fwRim));
fwColor = mix(fwColor, mix(vec3(0.074, 0.046, 0.029), vec3(0.150, 0.098, 0.062), smoothstep(0.10, 0.70, fwRim + 0.18 * bwSeen(fwP * 18.0, fwCut))) * mix(0.88, 0.52 + 0.56 * fwYears, bwResolve(length(fwidth(fwP)) * 78.0)) * (0.92 + 0.10 * bwSeen(fwP * 60.0, fwCut) + 0.22 * (fwCut > 0.5 ? bwFbm3(fwP * 12.0) : 0.0)) * (1.0 - 0.78 * fwCheck), fwSawn);
// Where it meets the coals and the flames it is charcoal, then a skin of ash.
float fwLow = 1.0 - smoothstep(0.20, 0.44, vSurfaceWorld.y + 0.05 * bwNoise(vSurfaceWorld * 8.0));
float fwReach = abs(vSurfaceWorld.x) + 0.14 * bwFbm3(vSurfaceWorld * 5.0);
float fwMiddle = 1.0 - smoothstep(0.24, 0.62, fwReach);
fwLow *= 1.0 - smoothstep(0.36, 0.56, fwReach);
float fwUnder = 0.5 - 0.5 * normalize(vSurfaceNormal).y;
float fwChar = clamp(fwLow * 0.75 + fwMiddle * (0.55 + 0.45 * fwUnder) + 0.35 * bwFbm3(vSurfaceWorld * 7.0), 0.0, 1.0);
// The billet laid across has its upper end in the flames: burnt there, still sound at its foot.
float fwUpper = step(8.4, fwP.x) * (1.0 - smoothstep(0.06, 0.62, fwP.x - 9.3 + 0.10 * bwFbm3(vSurfaceWorld * 6.0) - 0.16 * fwUnder));
// So is the far end of the billet behind it, and every face that looks down into the coals.
float fwStub = smoothstep(6.36, 6.52, fwP.x) * step(fwP.x, 7.4), fwFacing = step(5.4, fwP.x) * step(fwP.x, 7.4) * smoothstep(0.40, 0.78, fwUnder + 0.16 * bwFbm3(vSurfaceWorld * 9.0)) * (1.0 - smoothstep(0.30, 0.62, fwReach));
fwChar = smoothstep(0.25, 0.72, fwChar + 0.62 * fwUpper + 0.70 * step(5.4, fwP.x) * (1.0 - smoothstep(5.99, 6.13, fwP.x + 0.07 * bwNoise(fwP * 13.0))) + 0.8 * fwStub + 0.55 * fwFacing);
// Fire eats into the sawn face from its rim, deepest where it lies in the coals.
fwChar = mix(fwChar, 0.98 * smoothstep(0.02, 0.50, fwRim * 0.55 + 2.8 * max(0.0, 0.320 - vSurfaceWorld.y) + 0.55 * (fwCut > 0.5 ? bwFbm3(vSurfaceWorld * 10.0) : 0.0) + 0.10 * bwSeen(vSurfaceWorld * 46.0, fwCut) + 0.10 * fwOther), fwSawn);
vec3 fwBlock = charBlocks(fwP); fwBlock.x = mix(fwBlock.x, 0.5, 0.62 * fwSawn); // across the grain it splits from the pith more than into blocks
// Cracks narrower than a pixel dim and widen instead of breaking into dots.
float fwBlur = length(fwidth(fwP)) * 14.0, fwCrackSeen = 0.17 / (0.17 + fwBlur);
float fwCrack = (1.0 - smoothstep(0.02, 0.17 + fwBlur, fwBlock.x)) * fwCrackSeen;
float fwTone = bwNoise(BW_ROT * fwP * 19.0);
vec3 fwCoal = vec3(0.0165, 0.0148, 0.0140) * (0.7 + 0.7 * fwBlock.y + 0.5 * fwTone) * mix(1.0, 0.62 + 1.30 * fwYears * fwYears, fwSawn * bwResolve(length(fwidth(fwP)) * 78.0));
float fwAsh = smoothstep(0.05, 0.55, bwFbm3(vSurfaceWorld * 15.0) + 0.34 * vSurfaceNormal.y) * fwChar;
fwCoal = mix(fwCoal, vec3(0.30, 0.275, 0.255), fwAsh * (1.0 - fwCrack) * (0.10 + mix(0.30, 0.95, step(5.4, fwP.x)) * smoothstep(0.10, 0.90, vSurfaceNormal.y) * smoothstep(0.08, 0.42, dot(normalize(vSurfaceNormal), normalize(cameraPosition - vSurfaceWorld))) + 0.20 * fwBlock.y * fwBlock.y + 0.30 * fwCrackSeen * (1.0 - smoothstep(0.14, 0.32 + fwBlur, fwBlock.x))));
fwColor = mix(fwColor, fwCoal * (1.0 - 0.6 * fwCrack) * (1.0 - 0.75 * fwCheck * fwSawn), fwChar);
// A crust of ash rings the sawn face just inside the bark.
fwColor = mix(fwColor, vec3(0.300, 0.284, 0.270), 0.52 * fwSawn * smoothstep(0.76, 0.82, fwRim) * (1.0 - smoothstep(0.88, 0.94, fwRim)) * smoothstep(-0.34, 0.20, fwTone + 0.5 * bwSeen(fwP * 47.0, fwCut)));
float fwDust = fwHighAsh(vSurfaceWorld, normalize(vSurfaceNormal).y, fwTone, fwBlock.y);
fwColor = mix(fwColor, vec3(0.215, 0.202, 0.190) * (0.75 + 0.5 * fwBlock.y), fwDust * step(8.4, fwP.x) * (1.0 - 0.8 * fwCrack));
fwColor *= mix(0.58, 1.0, max(step(4.8, fwP.x), fwEnd)); // the two that lie in the coals are the most burnt
diffuseColor.rgb = fwColor;
reliefSeen = smoothstep(0.16, 0.66, min(dot(normalize(vSurfaceNormal), fwView), fwTurned + 0.10)); reliefBark = fwBark; reliefChar = fwChar; billetEnd = fwEnd;
// Heat pools underneath and in patches that swell and dim over several seconds.
float fwPool = bwFbm3(BW_ROT * vSurfaceWorld * 5.2 + vec3(0.0, uFireTime * 0.05, 3.0));
float fwPhase = 6.0 * bwNoise(BW_ROT * vSurfaceWorld * 3.0);
float fwBreath = 0.80 + 0.20 * sin(uFireTime * 0.95 + fwPhase) + 0.13 * sin(uFireTime * 2.7 + 2.3 * fwPhase);
float fwDeep = (1.0 - smoothstep(0.14, 0.53, vSurfaceWorld.y - 0.09 * fwPool)) * (1.0 - 0.40 * smoothstep(0.18, 0.56, fwReach + 0.10 * fwPool)); // cooler toward the ends, never a cut edge
// The billets laid across smoulder where they face the heart of the fire.
vec3 fwTo = (vSurfaceWorld - vec3(0.04, 0.44, -3.60)) * vec3(1.0, 1.25, 1.0);
float fwCore = 1.75 * exp(-dot(fwTo, fwTo) * 5.0) * smoothstep(0.10, 0.75, fwUnder) * (0.70 + 1.0 * fwPool) * smoothstep(0.36, 0.42, vSurfaceWorld.y);
// Deep in the stack, where billet meets billet, the wood glows right through its crust.
float fwNest = exp(-dot(fwTo * vec3(0.62, 1.7, 1.0), fwTo * vec3(0.62, 1.7, 1.0)) * 11.0) * smoothstep(0.42, 0.88, fwUnder) * clamp(0.42 + 1.7 * fwPool + 0.35 * fwTone, 0.0, 1.5);
float fwHeat = fwChar * uFireHeat * fwBreath * clamp(fwDeep * fwDeep * (1.06 + 0.46 * fwPool) + 0.46 * fwUnder * fwDeep + fwCore + fwUpper * (0.40 + 0.60 * smoothstep(0.30, 0.90, fwUnder)) * (0.70 + 1.1 * fwPool), 0.0, 1.0);
// The glow sits down in the gaps and spills onto the flanks of the hottest blocks.
float fwGap = mix(0.040, 0.22, fwHeat * fwHeat), fwGapSeen = sqrt(fwGap * fwGap + fwBlur * fwBlur);
float fwOpen = exp(-fwBlock.z / fwGapSeen) * fwGap / fwGapSeen * mix(0.03, 1.0, smoothstep(-0.10, 0.34, bwNoise(BW_ROT * fwP * 11.0 + 5.0) + 0.5 * bwNoise(BW_ROT * fwP * 27.0)));
// On the upper billets only some of the cracks glow, wide where the heat pools, closed elsewhere.
float fwHigh = smoothstep(0.38, 0.44, vSurfaceWorld.y);
fwGap = mix(0.035, 0.225, clamp(fwHeat, 0.0, 1.0)); fwGapSeen = sqrt(fwGap * fwGap + 1.7 * fwBlur * fwBlur);
fwOpen = mix(fwOpen, exp(-fwBlock.z / fwGapSeen) * fwGap / fwGapSeen * smoothstep(-0.02, 0.36, bwNoise(BW_ROT * fwP * 6.5 + 8.0) + 0.45 * bwNoise(BW_ROT * fwP * 21.0 + 1.0)), fwHigh);
// Low down whole blocks have caught; between them others are still crusted dark.
float fwCaught = mix(smoothstep(-0.34, 0.62, fwHeat * 1.25 - 0.36 - 0.60 * fwBlock.y) * mix(1.0, 0.42, smoothstep(0.06, 0.50, fwBlock.x)), 0.02 + 0.54 * smoothstep(0.36, 0.90, fwUnder) * smoothstep(-0.42, 0.44, fwPool + 0.30 * fwTone) * (1.0 - 0.6 * smoothstep(0.10, 0.60, fwBlock.x)), fwHigh);
// Ash gathers in a pale fringe just where the glow gives out.
float fwFringe = fwChar * smoothstep(0.03, 0.14, fwHeat) * (1.0 - smoothstep(0.20, 0.46, fwHeat)) * smoothstep(0.12, 0.40, fwBlock.x);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.31, 0.285), mix(0.42, 0.84, fwHigh) * fwFringe * (0.6 + 0.8 * fwTone));`,
    relief: `
  if (reliefSeen < 0.002) return 0.0;
  float barked = smoothstep(0.15, 0.85, reliefBark), rise = 0.0;
  if (reliefChar < 0.998) rise = mix(bwSeen(vec3(p.x * 9.0, p.yz * 85.0), fibreSeen) * 0.0006, barked < 0.002 ? 0.0 : barkFissures(p) * 0.0013 + smoothstep(0.0, 0.40, blocks(p, 9.5, 9.0).x) * 0.0042 + bwNoise(p * 60.0) * 0.0007, barked);
  if (reliefChar > 0.002) rise = mix(rise, bwNoise(BW_ROT * p * 40.0) * 0.0008 + smoothstep(0.0, 0.52, charBlocks(p).x) * 0.0031 + bwSeen(vec3(p.x * 9.0, p.yz * 90.0), fibreSeen) * 0.00012, reliefChar);
  return reliefSeen * rise;`,
    // Last term: the flames behind catch the upper edges of the wood.
    emissive: 'totalEmissiveRadiance = diffuseColor.rgb * vec3(1.0, 0.46, 0.17) * 0.40 * uFireHeat * fwBreath * fwSawn * (1.0 - fwChar) + emberGlow(fwChar * (0.62 * smoothstep(-0.45, 0.75, bwFbm3(vSurfaceWorld * 15.0 + 4.0) + 6.0 * (0.262 - vSurfaceWorld.y)) + 0.42 * fwCheck * smoothstep(-0.10, 0.45, fwTone + 0.7 * bwNoise(fwP * 33.0 + 2.0)) * smoothstep(0.30, 0.75, fwRim) + 0.40 * smoothstep(0.66, 0.94, fwRim) * smoothstep(-0.30, 0.30, fwTone + 0.6 * bwNoise(fwP * 41.0)))) * 0.9 * uFireHeat * fwBreath * fwSawn * (0.55 + 0.45 * smoothstep(0.0, 0.30, fwBlock.x)) + vec3(1.0, 0.17, 0.016) * 1.0 * uFireHeat * fwBreath * step(8.4, fwP.x) * exp(-max(fwP.x - 8.935, 0.0) / 0.013) * smoothstep(-0.20, 0.35, bwNoise(fwP * 31.0)) + vec3(1.0, 0.125, 0.009) * 0.80 * uFireHeat * fwBreath * max(fwNest, 0.0) * (0.10 + 1.9 * exp(-fwBlock.z / sqrt(0.0196 + fwBlur * fwBlur)) * smoothstep(-0.25, 0.30, bwNoise(BW_ROT * fwP * 13.0 + 2.0))) * mix(0.55, 1.0, smoothstep(0.0, 0.40, fwBlock.x)) + mix(emberGlow(fwHeat * (0.70 + 0.20 * fwTone)) * 0.95, vec3(1.0, 0.150, 0.012) * uFireHeat * fwBreath * (0.30 + 0.62 * smoothstep(-0.30, 0.40, fwTone + 0.6 * bwNoise(BW_ROT * fwP * 17.0 + 4.0))) * clamp(fwHeat * 1.3, 0.0, 1.0), fwHigh) * fwCaught + emberGlow(fwHeat * (mix(0.94, 0.50, fwHigh) + 0.26 * smoothstep(-0.1, 0.5, fwPool))) * mix(1.9, mix(1.20, 2.8, smoothstep(0.40, 0.88, fwUnder)), fwHigh) * fwOpen + vec3(1.0, 0.25, 0.034) * 0.70 * uFireHeat * (pow(1.0 - fwTurned, 2.6) + step(5.4, fwP.x) * step(fwP.x, 7.4) * 2.1 * pow(1.0 - fwTurned, 1.7) * smoothstep(-0.12, 0.42, bwNoise(vec3(fwP.x * 13.0, 2.0, 4.0)) + 0.55 * bwNoise(fwP * 31.0))) * smoothstep(0.05, 0.75, fwRound.y) * exp(-vSurfaceWorld.x * vSurfaceWorld.x * 3.4) * mix(0.72, 0.45 + 0.55 * smoothstep(0.02, 0.3, fwBlock.x), smoothstep(0.15, 0.50, clamp(dot(normalize(vSurfaceNormal), normalize(cameraPosition - vSurfaceWorld)), 0.0, 1.0)));',
    lights: FLAME_FACING.replace('SHEEN', '0.015').replace('BILLET_FLOOR', '(0.12 + 0.10 * (1.0 - reliefChar) + 0.20 * billetEnd * (1.0 - 0.7 * reliefChar))'),
  });
  const compile = wood.onBeforeCompile;
  wood.onBeforeCompile = (shader, renderer) => {
    compile.call(wood, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 kind;\nvarying vec2 vKind;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKind = kind;');
  };
  const logs = new THREE.Mesh(woodGeometry, wood);
  logs.position.copy(centre);
  logs.receiveShadow = true; logs.name = 'cozy-fire-logs';
  logs.userData.cozyAction = 'log';
  group.add(logs);

  // --- Coals ------------------------------------------------------------------------
  const pieces: THREE.BufferGeometry[] = [], lying: Triple[] = []; // x, z and radius of what rests on the ash
  const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), at = new THREE.Vector3(), size = new THREE.Vector3();
  // Welded, so that each lump is shaded as one worn body and not as a cut gem.
  const lumps = new Map<number, THREE.BufferGeometry>(), lumpOf = (detail: number) => { if (!lumps.has(detail)) { const cut = new THREE.IcosahedronGeometry(1, detail); cut.deleteAttribute('uv'); cut.deleteAttribute('normal'); lumps.set(detail, mergeVertices(cut, 1e-4)); cut.dispose(); } return lumps.get(detail)!.clone(); };
  // The rake leaves the front of the bed bowed and ragged: how far it draws back from its furthest reach.
  const foreEdge = (x: number) => 0.150 * (x / (BED.width * 0.5)) ** 2 + 0.070 * (0.5 + noise3(x * 4.3, 1.7, 9.2)) + 0.030 * noise3(x * 12.0, 6.1, 2.4);
  for (let i = 0; i < 900; i++) {
    // Packed toward the front, where they are seen; thinner and smaller at the ends.
    const across = (random() + random() * 0.7 - 0.85) / 0.85, back = random() ** 1.25;
    const x = across * BED.width * 0.5, z = (0.5 - back) * BED.depth - foreEdge(x) * (1 - THREE.MathUtils.smoothstep(back, 0.0, 0.55)) + 0.050 * noise3(across * 3.3, 4.2, 1.0) * (1 - THREE.MathUtils.smoothstep(back, 0.0, 0.42)), ragged = 1 + 0.30 * noise3(across * 4.6, 7.7, back > 0.34 ? 9 : 0) + 0.14 * noise3(across * 13, 2.1, 5), reach = Math.min(1, Math.hypot(across, (back - 0.34) * 1.35) * ragged);
    const r = (0.0075 + random() ** 3.2 * 0.056) * (1.22 - 0.86 * THREE.MathUtils.smoothstep(reach, 0.25, 1));
    const g = lumpOf(r > 0.036 ? 3 : r > 0.018 ? 2 : 1);
    const p = g.attributes.position;
    const chance = (n: number) => { const f = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453; return f - Math.floor(f); };
    const breaks = Array.from({ length: 8 }, (_, n) => { const up = chance(n) * 2 - 1, a = (n + chance(n + 20)) * 2.4, flatOf = Math.sqrt(1 - up * up); return [Math.cos(a) * flatOf, up, Math.sin(a) * flatOf, 0.40 + 0.40 * chance(n + 40)] as const; });
    for (let k = 0; k < p.count; k++) {
      const px = p.getX(k), py = p.getY(k), pz = p.getZ(k);
      // Broken charcoal: blunt facets, not pebbles.
      const facet = Math.max(Math.abs(px), Math.abs(py) * 1.1, Math.abs(pz));
      // Each has split along planes of its own, and only the arrises are worn.
      let flat = 9;
      for (const [nx, ny, nz, away] of breaks) { const toward = px * nx + py * ny + pz * nz; if (toward > 0.05) flat = Math.min(flat, away / toward); }
      const cut = 0.93, w = Math.min(0.86 / facet, flat * 1.12, 1.15) * cut + 0.86 * (1 - cut) + fbm3(px * 3.4 + i, py * 3.4, pz * 3.4, 3) * 0.12 - 0.08 * Math.abs(noise3(px * 3.1 + i, py * 3.1, pz * 3.1));
      p.setXYZ(k, px * w, py * w, pz * w);
    }
    const mound = (1 - reach * reach) * (0.132 + 0.034 * noise3(x * 4.2, 3.1, z * 4.2)) * (0.20 + 0.80 * THREE.MathUtils.smoothstep(back, 0, 0.30)) * (1 - 0.75 * THREE.MathUtils.smoothstep(Math.abs(across), 0.46, 0.76));
    if (r > 0.012) lying.push([x, BED.z + z, r * 1.25]);
    matrix.compose(at.set(x, BED.y + mound + r * 0.3, BED.z + z), turn.setFromEuler(new THREE.Euler(random() * 3, random() * 3, random() * 3)), size.set(r * (1 + random() * 0.7), r * (0.65 + random() * 0.35), r));
    g.applyMatrix4(matrix); g.computeVertexNormals();
    // Red: this lump's own heat. Green: 1 on its crown, 0 where it sits in the bed. Blue: how burnt out it is.
    const heatOf = random(), burnt = random(), lump = new Float32Array(p.count * 3);
    for (let k = 0; k < p.count; k++) lump.set([heatOf, THREE.MathUtils.clamp((p.getY(k) - at.y) / (r * 1.5) + 0.5, 0, 1), burnt], k * 3);
    g.setAttribute('color', new THREE.BufferAttribute(lump, 3));
    pieces.push(g);
  }
  // Embers heaped in the hollow between the lower billets, the hottest of the bed.
  for (let i = 0; i < 120; i++) {
    const x = (random() + random() - 1) * 0.20, z = -3.64 + (random() - 0.5) * 0.17, r = 0.007 + random() ** 2.2 * 0.030, high = 1 - (x / 0.24) ** 2, cold = random() * 0.8;
    const g = lumpOf(r > 0.026 ? 2 : 1), p = g.attributes.position;
    for (let k = 0; k < p.count; k++) { const px = p.getX(k), py = p.getY(k), pz = p.getZ(k), w = 0.42 / Math.max(Math.abs(px), Math.abs(py) * 1.1, Math.abs(pz)) + 0.44 + fbm3(px * 1.5 + i * 2, py * 1.5, pz * 1.5 + 5, 3) * 0.40; p.setXYZ(k, px * w, py * w, pz * w); }
    matrix.compose(at.set(x, 0.20 + 0.165 * high * random() ** 0.55, z), turn.setFromEuler(new THREE.Euler(random() * 3, random() * 3, random() * 3)), size.set(r * (1 + random() * 0.6), r * (0.7 + random() * 0.3), r));
    g.applyMatrix4(matrix); g.computeVertexNormals();
    const heatOf = random() ** 1.4 * 0.85, lump = new Float32Array(p.count * 3);
    for (let k = 0; k < p.count; k++) lump.set([heatOf, THREE.MathUtils.clamp((p.getY(k) - at.y) / (r * 1.5) + 0.5, 0, 1), cold], k * 3);
    g.setAttribute('color', new THREE.BufferAttribute(lump, 3)); pieces.push(g);
  }
  // Where the bed spills forward it climbs onto the hearthstone and thins out there.
  const spill = (x: number, z: number, r: number) => THREE.MathUtils.smoothstep(z, -3.37, -3.30) * (0.031 + 0.034 * fbm3(x * 6.5, 8, z * 9, 3)) * (1 - THREE.MathUtils.smoothstep(r, 0.80, 0.98));
  // Strays that rolled out of the bed: small, cold, grey with ash.
  for (let i = 0; i < 250; i++) {
    const a = random() * Math.PI * 2, out = 0.84 + random() ** 2.3 * 0.62, x = Math.cos(a) * out * BED.width * 0.5, z = BED.z + Math.sin(a) * out * BED.depth * 0.5;
    const r = 0.0078 + random() ** 2.4 * 0.0150;
    const ember = out < 1.1 && random() < 0.5 && Math.abs(x) < 0.44 ? 0.7 + random() * 0.3 : 0; // some near the bed are still alight
    if (z > (Math.abs(x) > 0.52 ? -3.19 : -3.3) || z < -3.9) continue; // few on the swept hearthstone
    const g = lumpOf(r < 0.010 ? 1 : 2), p = g.attributes.position;
    for (let k = 0; k < p.count; k++) { const w = 0.8 + fbm3(p.getX(k) * 1.6 + i, p.getY(k) * 1.6, p.getZ(k) * 1.6 + 7, 3) * 0.5; p.setXYZ(k, p.getX(k) * w, p.getY(k) * w, p.getZ(k) * w); }
    lying.push([x, z, r]);
    const lies = Math.min(1, Math.hypot(x / (BED.width * 0.68), (z - BED.z) / (BED.depth * 0.6)));
    matrix.compose(at.set(x, BED.y - 0.014 + (1 - lies * lies) * 0.09 + r * 0.35 + spill(x, z, lies), z), turn.setFromEuler(new THREE.Euler(random() * 3, random() * 3, random() * 3)), size.set(r * (1 + random() * 0.6), r * 0.75, r));
    g.applyMatrix4(matrix); g.computeVertexNormals();
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3).map((_, k) => [ember, 0.8 - 0.6 * ember, (1 - ember) * (0.55 + 0.45 * ((i * 0.618) % 1))][k % 3]), 3));
    pieces.push(g);
  }
  // A few lumps have slid down the front of the bed and lie half buried, so it has no straight edge.
  const lot = (n: number) => { const s = Math.sin(n * 91.7 + 17.3) * 43758.5453; return s - Math.floor(s); };
  for (let i = 0; i < 118; i++) {
    const x = (lot(i) + lot(i + 0.31) - 1) * BED.width * 0.50, slid = lot(i + 0.57) ** 1.3, z = BED.depth * (0.40 + 0.35 * slid + 0.055 * noise3(x * 4.6, 2.0, 7.0)) - foreEdge(x);
    const r = (0.0065 + lot(i + 0.83) ** 2.2 * 0.0225) * (1.18 - 0.50 * slid), lies = Math.min(1, Math.hypot(x / (BED.width * 0.68), z / (BED.depth * 0.6)));
    const g = lumpOf(r > 0.018 ? 2 : 1), p = g.attributes.position;
    for (let k = 0; k < p.count; k++) { const px = p.getX(k), py = p.getY(k), pz = p.getZ(k), w = 0.36 / Math.max(Math.abs(px), Math.abs(py) * 1.1, Math.abs(pz)) + 0.50 + fbm3(px * 1.5 + i * 3, py * 1.5, pz * 1.5 + 11, 3) * 0.42; p.setXYZ(k, px * w, py * w, pz * w); }
    lying.push([x, BED.z + z, r * 1.15]);
    matrix.compose(at.set(x, BED.y - 0.016 + (1 - lies * lies) * 0.09 + r * 0.16, BED.z + z), turn.setFromEuler(new THREE.Euler(lot(i + 1.1) * 3, lot(i + 1.3) * 3, lot(i + 1.7) * 3)), size.set(r * (1 + 0.6 * lot(i + 1.9)), r * 0.8, r));
    g.applyMatrix4(matrix); g.computeVertexNormals();
    const alight = Math.abs(x) < 0.50 && lot(i + 2.3) < 0.45 * (1 - 0.6 * slid) ? 0.75 + 0.25 * lot(i + 2.9) : 0.15, lump = new Float32Array(p.count * 3);
    for (let k = 0; k < p.count; k++) lump.set([alight, THREE.MathUtils.clamp((p.getY(k) - at.y) / (r * 1.5) + 0.5, 0, 1), alight > 0.5 ? 0.2 : 0.75], k * 3);
    g.setAttribute('color', new THREE.BufferAttribute(lump, 3)); pieces.push(g);
  }
  const ASH_X = 224, ASH_Z = 104, ash = new THREE.PlaneGeometry(2, 2, ASH_X, ASH_Z); ash.rotateX(-Math.PI / 2);
  const ap = ash.attributes.position;
  for (let i = 0; i < ap.count; i++) {
    const x = ap.getX(i), z = ap.getZ(i);
    const wx = x * BED.width * 0.68, wz = z * BED.depth * 0.6;
    // Raked and trodden: it runs out in tongues, not along an oval.
    const r = Math.min(1, Math.hypot(x, z) * (1 + 0.42 * THREE.MathUtils.smoothstep(Math.hypot(x, z), 0.5, 0.9) * (0.35 + fbm3(wx * 7, 5, wz * 11, 3))));
    ap.setXYZ(i, wx, BED.y - 0.016 + (1 - r * r) * 0.09 + fbm3(wx * 9, 0, wz * 9, 3) * (0.016 - 0.012 * THREE.MathUtils.smoothstep(r, 0.45, 0.8)) + spill(wx, BED.z + wz, r), BED.z + wz);
  }
  ash.deleteAttribute('uv'); ash.computeVertexNormals();
  // Blue above 2 is the shade under a lump: dark at its foot, drawn out away from the flames.
  const shade = new Float32Array(ap.count), cellX = BED.width * 1.36 / ASH_X, cellZ = BED.depth * 1.2 / ASH_Z;
  for (const [x, z, r] of lying) {
    const u = (x + BED.width * 0.68) / cellX, v = (z + r * 0.45 - BED.z + BED.depth * 0.6) / cellZ, nu = Math.ceil(r * 2.4 / cellX), nv = Math.ceil(r * 2.9 / cellZ);
    for (let j = Math.max(0, Math.floor(v - nv)); j <= Math.min(ASH_Z, v + nv); j++) for (let i = Math.max(0, Math.floor(u - nu)); i <= Math.min(ASH_X, u + nu); i++) {
      const d = Math.hypot((i - u) * cellX, (j - v) * cellZ * 0.84) / r, k = j * (ASH_X + 1) + i;
      shade[k] = Math.max(shade[k], (1 - THREE.MathUtils.smoothstep(d, 0.75, 2.3)) * THREE.MathUtils.smoothstep(r, 0.004, 0.016));
    }
  }
  ash.setAttribute('color', new THREE.BufferAttribute(new Float32Array(ap.count * 3).map((_, i) => i % 3 === 0 ? 0.1 : i % 3 === 1 ? 0.9 : 2 + shade[(i - 2) / 3]), 3));
  pieces.push(ash);
  const coalMaterial = patchSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, metalness: 0, emissive: '#ffffff', vertexColors: true }), {
    key: 'hearth-coals', uniforms: { uFireTime: time, uFireHeat: heat }, fragmentHeader: `${GLSL_EMBER}\nfloat clInBed = 0.0;`,
    color: `
vec3 clP = vSurfaceWorld, clLump = vColor.rgb;
float clBed = smoothstep(1.2, 1.8, clLump.z); float clShade = clamp(clLump.z - 2.0, 0.0, 1.0); clLump.z = min(clLump.z, 0.9); // the ash they lie in
clInBed = clBed;
float clUp = normalize(vSurfaceNormal).y;
float clGrain = bwSeen(clP * 70.0, bwResolve(length(fwidth(clP)) * 70.0)), clPatch = bwFbm3(BW_ROT * clP * 13.0);
float clAsh = smoothstep(0.50, 0.96, clUp * 0.42 + clLump.y * 0.35 + clLump.z * 0.42 + clPatch * 0.55 + 0.10 * clGrain);
float clMid = exp(-pow(abs(clP.x / 0.27), 2.0)) * (1.0 - smoothstep(1.2, 1.8, vColor.b)); // hottest right under the flames
clAsh *= 1.0 - 0.46 * clMid;
float clReach = length((clP.xz - vec2(0.0, ${BED.z.toFixed(3)})) / vec2(${(BED.width * 0.5).toFixed(3)}, ${(BED.depth * 0.62).toFixed(3)}));
diffuseColor.rgb = mix(vec3(0.016, 0.014, 0.013), vec3(0.470, 0.475, 0.490) * (0.70 + 0.60 * clGrain), clAsh * mix(0.36, 1.25, smoothstep(0.35, 0.78, clLump.z)));
// Powder, crumbs and black specks of the bed itself, with a few live embers in it.
vec3 clQ = clP * vec3(1.0, 1.0, mix(1.0, 0.42, clBed)); // drawn out toward the room by the rake, so it does not lie in streaks
float clPx = length(fwidth(clP)), clArea = sqrt(length(dFdx(clP)) * length(dFdy(clP))); // it is seen at a slant: judged by its length the powder would blur away
float clCrumb = bwSeen(clQ * 120.0, bwResolve(clArea * 120.0)) + 0.8 * bwSeen(clQ * 48.0, bwResolve(clArea * 48.0)) + 0.9 * bwSeen(clQ * 260.0, bwResolve(clArea * 200.0));
float clSpeck = smoothstep(0.34, 0.52, bwNoise(clP * 85.0 + 6.0)) * bwResolve(clArea * 85.0);
// It runs out in loose grains, never along the line where two surfaces cross.
float clThin = clP.y - 0.1 + 0.009 * clCrumb + 0.012 * clPatch; if (clBed > 0.5 && clThin < 0.006) discard; clThin = 1.0 - smoothstep(0.006, 0.034, clThin);
diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.034, 0.045, 0.060), vec3(0.158, 0.202, 0.252), smoothstep(-0.62, 0.62, 0.55 * clPatch + 1.25 * clCrumb)) * (1.0 - 0.70 * clSpeck) * mix(0.40, 1.0, smoothstep(0.74, 1.12, clReach)) * (1.0 - 0.80 * clShade) * (1.0 - 0.34 * clThin), clBed);
// Where it runs out it is pale powder on the stone, not a dark skin.
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.245, 0.238, 0.232) * (0.80 + 0.55 * clCrumb) * (1.0 - 0.62 * clShade), 0.86 * clBed * smoothstep(0.74, 1.04, clReach + 0.22 * clPatch));
// Draught passing over the bed: slow bright patches crossing from lump to lump.
float clDraught = 0.5 + 1.0 * bwNoise(vec3(clP.x * 2.9 + uFireTime * 0.26, uFireTime * 0.23, clP.z * 5.0));
float clHeat = (1.0 - smoothstep(0.70, 1.30 - 0.12 * clLump.z, clReach + 0.26 * clPatch)) * (0.30 + 0.42 * clLump.x + 0.46 * clDraught + 0.30 * clMid) * uFireHeat;
// The bed keeps its heat between the lumps; their crowns cool under a skin of ash.
// One lump in three has caught right through and glows on its faces too.
float clCaught = smoothstep(0.38, 0.66, clLump.x) * (1.0 - 0.45 * clAsh);
float clWarm = clamp(clHeat, 0.0, 1.1); // what a lump takes from the fire round it, before its own crust
float clLive = clBed * smoothstep(0.40, 0.62, bwSeen(clP * vec3(38.0, 1.0, 38.0) + 3.0, step(0.002, clBed))) * smoothstep(-0.2, 0.35, bwSeen(clP * vec3(7.0, 1.0, 7.0), step(0.002, clBed))) * exp(-max(clReach - 0.60, 0.0) * 5.0) * (0.6 + 0.6 * clDraught);
// The crust is opaque: light comes out of its cracks and from between the lumps, never through it.
float clCrack = (1.0 - smoothstep(0.0, 0.17 + clPx * 26.0, abs(bwSeen(clP * 34.0, step(clBed, 0.998)) + 0.35 * bwSeen(clP * 71.0, step(clBed, 0.998))))) * (1.0 - clBed) * smoothstep(-0.22, 0.30, bwNoise(clP * 19.0 + 4.0));
clHeat *= mix(mix(0.62, 0.92, clCrack) * (0.50 + 0.85 * smoothstep(-0.34, 0.36, bwNoise(clP * 41.0 + 9.0) + 0.55 * bwSeen(clP * 88.0, bwResolve(clPx * 88.0)))), 1.0, clBed);
// What lies in the ash is dusted with it, and cold where it is covered.
vec2 clAt = (clP.xz - vec2(0.0, ${BED.z.toFixed(3)})) / vec2(${(BED.width * 0.68).toFixed(3)}, ${(BED.depth * 0.6).toFixed(3)});
float clSunk = (1.0 - smoothstep(0.010, 0.062, clP.y - (${(BED.y - 0.016).toFixed(3)} + 0.09 * max(0.0, 1.0 - dot(clAt, clAt))) + 0.014 * clPatch)) * (1.0 - clBed);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.120, 0.128, 0.138) * (0.9 + 0.4 * clCrumb), 0.80 * clSunk);
clHeat *= 1.0 - 0.82 * clSunk * smoothstep(0.45, 0.80, clReach);
clHeat *= mix(mix(1.0, 0.34, clAsh) * (1.0 - 0.42 * smoothstep(0.35, 0.95, clUp)) * mix(1.42, 0.66, smoothstep(0.05, 0.60, clLump.y)), mix(1.12, 0.30, smoothstep(-0.10, 0.62, clUp + 0.35 * clPatch)), 0.80 * clCaught) * (0.94 + 0.34 * clPatch);
// Heat stands in the gaps: each lump cools from its foot to its crown, without an edge.
clHeat *= mix(mix(1.34, 0.66, smoothstep(-0.40, 0.80, clUp + 0.20 * clPatch)), 1.0, clBed);
clHeat *= mix(0.64, 1.05, smoothstep(-0.30, 0.34, bwNoise(clP * 23.0 + 17.0) + 0.45 * bwNoise(clP * 58.0 + 3.0)));`,
    relief: 'float crust = 1.0 - abs(bwNoise(p * 44.0)); return bwNoise(p * 90.0) * mix(0.0007, 0.0024, clInBed) + bwNoise(p * 31.0) * 0.0015 - crust * crust * crust * 0.0012 * (1.0 - clInBed);',
    // Ash round the bed takes the colour of the coals beside it.
    emissive: 'float clHot = max(clHeat, 0.0) * 1.16; clHot *= pow(1.0 + max(clHot * clHot * clHot, 0.0), -0.3333) * (0.90 + 0.17 * clPatch + 0.10 * clGrain); totalEmissiveRadiance = emberGlow(clHot) * mix(1.75, 2.1, clBed) + vec3(0.42, 0.030, 0.0020) * clWarm * clWarm * (1.0 - clBed) * (1.0 - 0.94 * smoothstep(-0.35, 0.55, clUp + 0.25 * clPatch)) * smoothstep(-0.20, 0.40, clPatch + 0.4 * clGrain) + vec3(0.20, 0.036, 0.003) * clBed * (1.0 - 0.80 * clShade) * (0.85 + 0.3 * clCrumb) * exp(-max(clReach - 0.70, 0.0) * 9.0) * (0.62 + 0.6 * clDraught) * uFireHeat + emberGlow(clLive * 0.62) * 1.7;',
    lights: FLAME_FACING.replace('SHEEN', '0.16').replace('BILLET_FLOOR', '(0.055 + 0.075 * clInBed)'),
  });
  const coals = new THREE.Mesh(mergeGeometries(pieces, false)!, coalMaterial);
  pieces.forEach(g => g.dispose());
  coals.receiveShadow = true; coals.name = 'cozy-fire-coals';
  group.add(coals);

  // --- Flames -------------------------------------------------------------------------
  const gas: THREE.ShaderMaterialParameters = {
    transparent: true, depthWrite: false, premultipliedAlpha: true, side: THREE.DoubleSide,
    // Light adds, what the gas covers is taken away; the target's alpha keeps how much of the wall still shows.
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    uniforms: { uNoise: { value: createNoiseVolume(80, 0x5825) }, uTime: time, uIntensity: { value: 1 }, uResponse: { value: 0 },
      uLogStart: { value: LOGS.slice(0, 4).map(log => new THREE.Vector4(...log.from, log.radius * 1.08)) }, uLogEnd: { value: LOGS.slice(0, 4).map(log => new THREE.Vector3(...log.to)) } },
    vertexShader: FLAME_VERTEX, fragmentShader: FLAME_FRAGMENT,
  };
  const flameMaterial = new THREE.ShaderMaterial(gas);
  // Each sheet hides the wall, and with it the hotter gas behind: its cool skin would cut a dark outline into the fire.
  // So the hindmost sheets are laid over the rest once more, and only what is brighter there comes through.
  const glowThrough = new THREE.ShaderMaterial({ ...gas, uniforms: flameMaterial.uniforms, blendEquation: THREE.MaxEquation, blendEquationAlpha: THREE.AddEquation, blendDstAlpha: THREE.OneFactor });
  const sheets = flameSheets(), great = SHEETS.findIndex(sheet => sheet[4] < 0.8) * 6;
  sheets.addGroup(0, great, 0); sheets.addGroup(0, 3 * 6, 1); sheets.addGroup(great, sheets.index!.count - great, 0);
  const flames = new THREE.Mesh(sheets, [flameMaterial, glowThrough]);
  flames.renderOrder = 2; flames.frustumCulled = false; flames.name = 'cozy-fire-flames';
  group.add(flames);

  // --- Sparks: a few, slow, never a burst. ----------------------------------------------
  const count = 26, seeds = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) seeds.set([(random() - 0.5) * 0.9, (random() - 0.5) * 0.3, random(), 0.5 + random() * 0.5], i * 4);
  const sparkGeometry = new THREE.BufferGeometry();
  sparkGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  sparkGeometry.setAttribute('seed', new THREE.BufferAttribute(seeds, 4));
  const sparkMaterial = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    // Only their light is added. The target's alpha says how much of the wall shows: a spark that wrote its whole square there would print the shade between the bricks onto the fire.
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, uniforms: { uTime: time, uPixel: { value: 1 } },
    vertexShader: `uniform float uTime, uPixel; attribute vec4 seed; varying float vGlow, vSize; varying vec2 vLean;
      void main() {
        float clock = uTime * 0.40 * seed.w + fract(seed.z * 5.31 + seed.x * 3.7), life = fract(clock);
        vec3 p = vec3(seed.x * (1.0 - 0.45 * life), 0.34 + (1.25 * life + 0.45 * life * (1.0 - life)) * (0.75 + 0.5 * fract(seed.z * 17.3)), ${BED.z.toFixed(2)} + seed.y);
        p.x += sin(uTime * 1.7 * seed.w + seed.z * 40.0) * 0.10 * life + sin(life * (9.0 + 5.0 * seed.w) + seed.z * 61.0) * 0.055 * life + sin(seed.z * 91.0) * 0.22 * life;
        p.z += cos(uTime * 0.53 + seed.z * 23.0) * 0.04 * life;
        float alight = step(0.74, fract(seed.z * 7.13 + floor(clock) * 0.618));
        vGlow = alight * smoothstep(0.36, 0.60, life) * 2.0 * pow(max(1.0 - life, 0.0), 1.4);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vSize = 14.0; float lean = 0.75 * sin(uTime * 1.3 * seed.w + seed.z * 51.0); vLean = vec2(sin(lean), cos(lean));
        vGlow *= 0.55 + 0.75 * fract(seed.z * 31.7);
        gl_PointSize = vSize * uPixel;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying float vGlow, vSize; varying vec2 vLean; void main() {
      // A hot fleck drawn out along its path, in a small red halo.
      vec2 q = (gl_PointCoord - 0.5) * vSize; q = vec2(q.x * vLean.y + q.y * vLean.x, q.y * vLean.y - q.x * vLean.x);
      float hot = exp(-0.5 * (q.x * q.x / 0.42 + q.y * q.y / 2.6)), halo = exp(-0.5 * dot(q, q) / 4.8);
      gl_FragColor = vec4((vec3(5.6, 1.75, 0.32) * hot + vec3(3.0, 0.50, 0.05) * 0.16 * halo) * vGlow * 0.80 * (1.0 - smoothstep(0.36, 0.5, length(gl_PointCoord - 0.5))), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  const sparks = new THREE.Points(sparkGeometry, sparkMaterial);
  sparks.frustumCulled = false; sparks.renderOrder = 3; sparks.name = 'cozy-fire-sparks';
  group.add(sparks);

  // --- Light: the flames are the key light of the room. -----------------------------------
  const key = new THREE.PointLight('#ffb27c', light.intensity, 0, 2);
  key.position.set(0, 0.9, -3.02);
  key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 9; key.shadow.bias = -0.003; key.shadow.normalBias = 0.046;
  // The bias is taken in the map's own depth, where far things lie close together: with the near plane at 8 cm
  // it let light through 60 cm behind whatever stands on the table.
  key.shadow.camera.near = 0.3; key.shadow.camera.far = 14;
  // Its position is fixed; only its strength breathes, so the shadow map is drawn once.
  key.shadow.autoUpdate = false; key.shadow.needsUpdate = true;
  // The firebox's own light: warm walls behind the flames, embers under the logs.
  const inner = new THREE.PointLight('#ff8c42', light.inner, 0, 2); inner.position.set(0, 0.66, -3.66);
  group.add(key, inner);

  let flicker = 1;
  return {
    group, light: key, flameCentre,
    get flicker() { return flicker; },
    update(now: number, response: number) {
      time.value = now;
      flicker = fireFlicker(now) + response * 0.05;
      flameMaterial.uniforms.uIntensity.value = 1 + (flicker - 1) * 0.8;
      flameMaterial.uniforms.uResponse.value = response;
      heat.value = 0.97 + (flicker - 1) * 0.5 + response * 0.12;
      key.intensity = light.intensity * flicker;
      inner.intensity = light.inner * (1 + (flicker - 1) * 1.4);
      return flicker;
    },
    setPixelRatio(ratio: number) { sparkMaterial.uniforms.uPixel.value = ratio; },
  };
}
