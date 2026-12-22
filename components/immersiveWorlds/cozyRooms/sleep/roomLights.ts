import * as THREE from 'three';
import { seeded } from '../../shared/render/noise';
import { GLASS_Z, MOON_TRAVEL, ROOM, WIN } from './plan';

/*
 * The lights the still pictures add up. A lamp, its glowing shade, the night
 * in the window and the moonbeam are each split into many points; short light
 * paths are then followed through a simple model of the room, and every place
 * they land becomes a small light of its own. That is the warm wash on the
 * ceiling and the pale lift a moonlit bed gives the wall behind it.
 */

export interface LightSample {
  /** `patch` glows from a surface, `bulb` shines through the shade's rims, `far` is parallel light. */
  kind: 'far' | 'patch' | 'bulb';
  position: THREE.Vector3;
  direction: THREE.Vector3;
  color: THREE.Color;
  /** Strength of its highlight on polished things. */
  gloss: number;
  camera: THREE.PerspectiveCamera | (THREE.OrthographicCamera & { fov?: undefined });
  nearest?: number;
  spread?: number;
}
export interface LightPlan { lamp: LightSample[]; night: LightSample[]; moon: LightSample[] }

/** A box light paths can meet: bed, table, chair. */
export interface Block { min: THREE.Vector3; max: THREE.Vector3; color: THREE.Color }
export interface LampShape { at: THREE.Vector3; bulb: number; bottom: number; top: number; radiusBottom: number; radiusTop: number }

export const LAMP_COLOUR = new THREE.Color(1, .62, .31);
export const SHADE_COLOUR = new THREE.Color(1, .54, .23);
export const MOON_COLOUR = new THREE.Color(.5, .68, 1);
export const SKY_COLOUR = new THREE.Color(.3, .47, 1);

const WALL = new THREE.Color('#c2b8a9'), FLOOR = new THREE.Color('#7d5a3d'), CEILING = new THREE.Color('#d8d2c8');
const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

const perspective = (at: THREE.Vector3, toward: THREE.Vector3, fov: number) => {
  const camera = new THREE.PerspectiveCamera(fov, 1, .02, 9);
  camera.up.set(0, Math.abs(toward.y) > .9 ? 0 : 1, Math.abs(toward.y) > .9 ? 1 : 0);
  camera.position.copy(at); camera.lookAt(at.clone().add(toward)); camera.updateMatrixWorld();
  return camera;
};
const parallel = (toward: THREE.Vector3) => {
  const camera = new THREE.OrthographicCamera(-4.3, 4.3, 4.3, -4.3, .1, 14);
  camera.up.set(0, Math.abs(toward.y) > .9 ? 0 : 1, Math.abs(toward.y) > .9 ? 1 : 0);
  camera.position.set((ROOM.x0 + ROOM.x1) / 2, 1.2, .1).addScaledVector(toward, -6.5);
  camera.lookAt(camera.position.clone().add(toward)); camera.updateMatrixWorld();
  return camera;
};

/** First surface a ray meets inside the room: a block's outside or the shell's inside. */
export function trace(from: THREE.Vector3, d: THREE.Vector3, blocks: Block[]) {
  let t = Infinity, color = WALL; const normal = v();
  const low = [ROOM.x0, 0, ROOM.z0], high = [ROOM.x1, ROOM.height, ROOM.z1], o = from.toArray(), r = d.toArray();
  for (let a = 0; a < 3; a++) {
    if (Math.abs(r[a]) < 1e-6) continue;
    const hit = ((r[a] > 0 ? high[a] : low[a]) - o[a]) / r[a];
    if (hit > 0 && hit < t) { t = hit; normal.set(0, 0, 0).setComponent(a, -Math.sign(r[a])); color = a === 1 ? (r[1] > 0 ? CEILING : FLOOR) : WALL; }
  }
  for (const block of blocks) {
    let enter = -Infinity, leave = Infinity, axis = 0;
    for (let a = 0; a < 3; a++) {
      const inv = 1 / (Math.abs(r[a]) < 1e-6 ? 1e-6 : r[a]), one = (block.min.getComponent(a) - o[a]) * inv, two = (block.max.getComponent(a) - o[a]) * inv;
      if (Math.min(one, two) > enter) { enter = Math.min(one, two); axis = a; }
      leave = Math.min(leave, Math.max(one, two));
    }
    if (enter > .001 && enter < leave && enter < t) { t = enter; normal.set(0, 0, 0).setComponent(axis, -Math.sign(r[axis])); color = block.color; }
  }
  return { point: from.clone().addScaledVector(d, t), normal, color };
}

export function planLights(lamp: LampShape, blocks: Block[]): LightPlan {
  const random = seeded(0x51ee9);
  /** Evenly spread pairs, so few points already cover their source. */
  const even = (i: number, shift: number): [number, number] => [(i * .7548776662 + shift) % 1, (i * .5698402910 + shift * 1.7) % 1];
  const around = (n: THREE.Vector3, [a, b]: [number, number]) => {
    const side = Math.abs(n.y) > .9 ? v(1) : v(0, 1), t = v().crossVectors(side, n).normalize(), s = v().crossVectors(n, t), r = Math.sqrt(a), angle = b * Math.PI * 2;
    return v().addScaledVector(t, r * Math.cos(angle)).addScaledVector(s, r * Math.sin(angle)).addScaledVector(n, Math.sqrt(Math.max(0, 1 - a))).normalize();
  };
  const patch = (position: THREE.Vector3, direction: THREE.Vector3, color: THREE.Color, gloss: number, nearest = .12, fov = 142): LightSample =>
    ({ kind: 'patch', position, direction, color, gloss, nearest, camera: perspective(position, direction, fov) });
  /** Follow one ray for two landings; each becomes a patch of light. */
  const bounce = (into: LightSample[], from: THREE.Vector3, d: THREE.Vector3, flux: THREE.Color, turn: number) => {
    let at = from, way = d; const left = flux.clone();
    for (let k = 0; k < 2; k++) {
      const hit = trace(at, way, blocks);
      left.multiply(hit.color);
      const place = hit.point.clone().addScaledVector(hit.normal, .015);
      into.push(patch(place, hit.normal.clone(), left.clone().multiplyScalar(1 / Math.PI), .35, .3));
      at = place; way = around(hit.normal, even(turn * 3 + k, .37));
    }
  };
  /** Light that has bounced too often to follow: even, but still kept out of corners by its shadows. */
  const fill = (into: LightSample[], color: THREE.Color, count: number, shift: number) => {
    for (let i = 0; i < count; i++) {
      const [a, b] = even(i, shift), y = 1 - 2 * a, r = Math.sqrt(Math.max(0, 1 - y * y));
      const d = v(r * Math.cos(b * 6.2832), y, r * Math.sin(b * 6.2832));
      into.push({ kind: 'far', position: v(), direction: d, color: color.clone().multiplyScalar(1 / count), gloss: .25, spread: 5, camera: parallel(d) });
    }
  };
  const shuffled = (list: LightSample[]) => {
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    return list;
  };

  // --- The lamp: a bulb seen through the open rims, and the shade it lights from inside.
  const BULB = 1.6, warm: LightSample[] = [], centre = lamp.at.clone().setY(lamp.bulb);
  const DOWN = 14, UP = 14, SHADE = 24, PATHS = 34;
  for (let i = 0; i < DOWN + UP; i++) {
    const up = i >= DOWN, [a, b] = even(i, .21), y = 1 - 2 * a, r = Math.sqrt(Math.max(0, 1 - y * y));
    const position = centre.clone().add(v(r * Math.cos(b * 6.2832), y * 1.4, r * Math.sin(b * 6.2832)).multiplyScalar(.036)), direction = v(0, up ? 1 : -1);
    warm.push({ kind: 'bulb', position, direction, color: LAMP_COLOUR.clone().multiplyScalar(BULB / (up ? UP : DOWN)), gloss: 1, nearest: .01, camera: perspective(position, direction, up ? 118 : 138) });
  }
  const height = lamp.top - lamp.bottom, radius = (t: number) => lamp.radiusBottom + (lamp.radiusTop - lamp.radiusBottom) * t;
  const lean = (lamp.radiusBottom - lamp.radiusTop) / height;
  const onShade = (i: number, shift: number) => {
    const [a, b] = even(i, shift), angle = b * Math.PI * 2, n = v(Math.cos(angle), lean, Math.sin(angle)).normalize();
    return { n, p: lamp.at.clone().setY(lamp.bottom + height * a).add(v(Math.cos(angle), 0, Math.sin(angle)).multiplyScalar(radius(a) + .006)) };
  };
  const SHADE_FLUX = BULB * 4 * Math.PI * .3;
  for (let i = 0; i < SHADE; i++) {
    const { n, p } = onShade(i, .43);
    warm.push(patch(p, n, SHADE_COLOUR.clone().multiplyScalar(SHADE_FLUX / Math.PI / SHADE), .8, .02));
  }
  for (let i = 0; i < PATHS; i++) {
    const third = i % 3;
    if (third === 0) { const { n, p } = onShade(i, .11); bounce(warm, p, around(n, even(i, .77)), SHADE_COLOUR.clone().multiplyScalar(SHADE_FLUX / PATHS * 3), i); }
    else {
      // Rays through a rim, weighted by the solid angle it opens.
      const up = third === 1, rise = (up ? lamp.top : lamp.bottom) - lamp.bulb, rim = up ? lamp.radiusTop : lamp.radiusBottom, edge = Math.abs(rise) / Math.hypot(rise, rim);
      const [a, b] = even(i, .59), y = edge + (1 - edge) * a, r = Math.sqrt(1 - y * y), d = v(r * Math.cos(b * 6.2832), up ? y : -y, r * Math.sin(b * 6.2832));
      bounce(warm, centre.clone().addScaledVector(d, (Math.abs(rise) + .01) / y), d, LAMP_COLOUR.clone().multiplyScalar(BULB * 2 * Math.PI * (1 - edge) / PATHS * 3), i);
    }
  }
  fill(warm, LAMP_COLOUR.clone().multiplyScalar(.12), 14, .3);

  // --- The night: sky in the window, softened by the curtains, and what the moonbeam lights in passing.
  const cool: LightSample[] = [], width = WIN.x1 - WIN.x0, tall = WIN.y1 - WIN.y0, area = width * tall, SKY = 28, BEAM = 16;
  for (let i = 0; i < SKY; i++) {
    const [a, b] = even(i, .17), p = v(WIN.x0 + width * (.04 + .92 * a), WIN.y0 + tall * (.04 + .92 * b), ROOM.z0 + .06);
    cool.push(patch(p, v(0, -.1, 1).normalize(), SKY_COLOUR.clone().multiplyScalar(.5 * area / SKY), .8, .1));
  }
  for (let i = 0; i < BEAM; i++) {
    const [a, b] = even(i, .83), from = v(WIN.x0 + width * a, WIN.y0 + tall * b, GLASS_Z + .02), inside = from.clone().addScaledVector(MOON_TRAVEL, (ROOM.z0 + .02 - from.z) / MOON_TRAVEL.z);
    bounce(cool, inside, MOON_TRAVEL, MOON_COLOUR.clone().multiplyScalar(2.1 * area * MOON_TRAVEL.z / BEAM), i + 90);
  }
  fill(cool, SKY_COLOUR.clone().multiplyScalar(.16), 14, .6);

  // --- The moon itself: nearly a point, so only the furniture's own shadow is drawn; the window's is worked out as it moves.
  const moon: LightSample[] = [];
  for (let i = 0; i < 12; i++) {
    const [a, b] = even(i, .29), r = Math.sqrt(a) * .012, d = MOON_TRAVEL.clone().add(v(r * Math.cos(b * 6.2832), r * Math.sin(b * 6.2832))).normalize();
    moon.push({ kind: 'far', position: v(), direction: d, color: MOON_COLOUR.clone().multiplyScalar(1 / 12), gloss: 1, spread: 1.6, camera: parallel(d) });
  }
  return { lamp: shuffled(warm), night: shuffled(cool), moon };
}
