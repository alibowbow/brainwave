import * as THREE from 'three';
import { createNoiseVolume } from '../shared/render/fireFlame';
import { lights } from '../shared/render/lanterns';
import { seeded } from '../shared/render/noise';
import type { WorldBuild } from './contracts';
import { fireFlicker } from './fireDetail';
import { createCandleFlame, createSparks, createSteam } from './hearthDecor';
import film from './hearthFilm.json';
import { TURN, seatFor, type FlameLayer, type SeatName } from './hearthSeats';

/*
 * 불멍 힐링 as the app shows it. The room never moves and the viewer never leaves the seat, so all of
 * it but the fire was drawn ahead of time (scripts/bake-hearth.mjs), with far more care than a phone
 * has time for in every frame, down to the last colour. Here one picture is laid out in front of the
 * eye, and only what lives is worked out: the flames, their light on the room, the embers' breath,
 * sparks, candles, steam and snow. A pixel of the room costs two texture reads and a multiplication.
 *
 * Everything hangs in front of the camera in the seat's own axes; one unit ahead of the eye the
 * picture spans ±x, ±y of the film. Turning the head turns the camera, and the picture stays exact.
 */

const HOME = `${import.meta.env.BASE_URL}immersive-worlds/hearth/v2/`;
type Seat = (typeof film)[SeatName];

// The pictures are read from their top left corner. `parts` holds three grey ones, one under the other.
const GLSL_FILM = /* glsl */ `
float part(sampler2D parts, vec2 uv, float which) { return textureLod(parts, vec2(uv.x, (clamp(uv.y, 0.002, 0.998) + which) / 3.0), 0.0).r; }
`;

const LAID_OUT = /* glsl */ `
varying vec2 vAt;
void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

const ROOM = /* glsl */ `
${GLSL_FILM}
varying vec2 vAt;
uniform sampler2D tRoom, tParts;
uniform vec2 uSpan;
uniform float uGlow;
/** The still room, a little brighter or darker where the fire lights it. */
vec3 still(vec2 uv) { return texture2D(tRoom, uv, -0.6).rgb * (1.0 + uGlow * part(tParts, uv, 0.0)); }
#ifdef FIRE
struct Sheet { vec4 rect; vec4 grid; vec2 tile; float frame; };
uniform sampler2D tGreat, tGreatMoves, tLick, tLickMoves;
uniform Sheet uGreat, uLick;
uniform float uTime, uHeat, uResponse, uLively;
/** Fire between two frames of its loop: each is carried along the way the flames move, then they are blended. The brightest channel is also how much of the room it hides. */
vec3 burning(sampler2D frames, sampler2D moves, Sheet s, vec2 at) {
  vec2 p = (at - s.rect.xy) / (s.rect.zw - s.rect.xy); p.y = 1.0 - p.y;
  if (min(p.x, p.y) < 0.0 || max(p.x, p.y) > 1.0) return vec3(0.0);
  float first = floor(s.frame), k = s.frame - first, second = first + 1.0 < s.grid.z ? first + 1.0 : 0.0;
  vec2 a = vec2(mod(first, s.grid.x), floor(first / s.grid.x)), b = vec2(mod(second, s.grid.x), floor(second / s.grid.x));
  vec2 edge = 0.5 / s.tile, coarse = min(edge * 8.0, 0.25);
  vec2 move = (textureLod(moves, (a + clamp(p, coarse, 1.0 - coarse)) / s.grid.xy, 0.0).rg * 255.0 - 128.0) / 5.0 / s.tile;
  return mix(textureLod(frames, (a + clamp(p - k * move, edge, 1.0 - edge)) / s.grid.xy, 0.0).rgb,
    textureLod(frames, (b + clamp(p + (1.0 - k) * move, edge, 1.0 - edge)) / s.grid.xy, 0.0).rgb, k);
}
vec3 over(vec3 c, vec3 fire) { return c * (1.0 - min(max(fire.r, max(fire.g, fire.b)), 1.0)) + fire; }
#endif
void main() {
  vec2 uv = vec2(0.5) + vec2(0.5, -0.5) * vAt / uSpan;
  vec3 c = still(uv);
#ifdef FIRE
  // Embers brighten and dim a handful at a time.
  vec2 q = vAt * 58.0;
  float wander = sin(q.x * 1.3 + uTime * 0.41 + 1.7 * sin(q.y * 1.1 - uTime * 0.23)) * sin(q.y * 1.7 - uTime * 0.33 + 1.3 * sin(q.x * 0.9 + uTime * 0.19));
  c *= max(1.0 + 4.4 * part(tParts, uv, 1.0) * (uHeat + 0.050 * wander), 0.4);
  // A stirred fire stretches from its roots, and the air bends it a little, never twice the same way.
  vec2 at = vAt; float up = max(at.y - uGreat.rect.y - 0.055, 0.0);
  at.y -= up * 0.09 * uResponse; at.x += up * (0.020 * sin(uTime * 0.31) + 0.016 * sin(uTime * 0.83 + at.y * 21.0));
  c = over(c, burning(tGreat, tGreatMoves, uGreat, at) * uLively);
  c = over(c, burning(tLick, tLickMoves, uLick, vAt) * uLively);
#endif
  // Half a step of noise, so that dim walls never show bands.
  c += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  gl_FragColor = vec4(c, 1.0);
}
`;

// A few flakes drifting past the window, near and far, only where its glass is seen.
const SNOW = /* glsl */ `
${GLSL_FILM}
uniform sampler2D tParts;
uniform vec2 uSpan;
uniform float uTime;
varying vec2 vPane;
varying vec3 vRay;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float glass = part(tParts, vec2(0.5) + vec2(0.5, -0.5) * vRay.xy / -vRay.z / uSpan, 2.0), flakes = 0.0;
  for (int k = 0; k < 3; k++) {
    float cells = k == 0 ? 13.0 : k == 1 ? 8.0 : 5.0, near = float(k) * 0.5;
    vec2 s = vPane * vec2(1.02, 1.4) * cells + vec2(0.35 * sin(uTime * 0.21 + float(k)) + near * 3.3, uTime * mix(0.36, 0.26, near));
    vec2 cell = floor(s); s -= cell + 0.5;
    float lot = h2(cell + 4.4), grain = h2(cell + 6.3);
    vec2 at = (vec2(h2(cell + 1.7), h2(cell + 9.2)) - 0.5) * 0.7; at.x += 0.12 * sin(uTime * 0.6 + lot * 40.0);
    float size = mix(0.040, 0.095, grain * grain) + 0.02 * near;
    flakes += smoothstep(size, size * 0.25, length(s - at)) * step(0.55, lot) * mix(0.26, 0.46, near) * (0.5 + 0.6 * h2(cell + 8.8));
  }
  gl_FragColor = vec4(vec3(0.86, 0.93, 1.0) * flakes * glass, 1.0);
}
`;

// The little lamps in the evergreen are part of the picture; this is only their twinkle.
const TWINKLE = {
  vertexShader: `attribute float phase; uniform float uTime, uHeight; varying float vGlow;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
      gl_PointSize = max(0.075 * uHeight * projectionMatrix[1][1] / -mv.z, 3.0);
      float beat = 0.5 + 0.5 * sin(uTime * (0.55 + 0.35 * fract(phase * 3.7)) + phase * 6.283); vGlow = 0.30 * beat * beat * beat;
    }`,
  fragmentShader: `varying float vGlow;
    void main() { float r = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vec3(1.0, 0.66, 0.30) * vGlow * (exp(-r * r * 9.0) + 0.35 * exp(-r * 3.0)) * smoothstep(1.0, 0.6, r), 1.0); }`,
};

/** The first release's pictures, 2 to 3 MB that a phone may still keep; the app never asks for them again. */
async function forgetOldPictures() {
  const cache = await globalThis.caches?.open('immersive-worlds-v1');
  for (const kept of await cache?.keys() ?? []) if (kept.url.includes('/hearth/v1/')) await cache!.delete(kept);
}

async function fetchPicture(name: string, signal: AbortSignal, priority: RequestPriority) {
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = await fetch(`${HOME}${name}.webp`, { signal, priority });
      if (!answer.ok) throw new Error(`Hearth picture ${name}: ${answer.status}`);
      return await createImageBitmap(await answer.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    } catch (error) {
      if (signal.aborted || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
}

/** What the first picture needs: the room, and one still moment of the fire. */
const FIRST = ['room', 'parts', 'great-first', 'lick-first'] as const;
/** The moving fire follows while that is already on the screen. */
const LATER = ['great', 'great-moves', 'lick', 'lick-moves'] as const;
type Picture = (typeof FIRST)[number] | (typeof LATER)[number];

/** The pictures of one seat, handed to the GPU one at a time. */
class SeatFilm {
  pictures: Partial<Record<Picture, THREE.Texture>> = {};
  error: unknown = null;
  private waiting: Array<[Picture, ImageBitmap]> = [];
  private stop = new AbortController();
  constructor(readonly name: SeatName) { this.fetch(FIRST); }
  private fetch(pictures: readonly Picture[]) {
    const first = pictures === FIRST;
    return Promise.all(pictures.map(picture => fetchPicture(`${this.name}-${picture}`, this.stop.signal, first ? 'high' : 'low').then(
      image => { if (this.stop.signal.aborted) image.close(); else this.waiting.push([picture, image]); },
      // Without the moving fire the still one stays; the room is not given up for it.
      error => { if (first) this.error ??= error; })));
  }
  /** Uploads what has arrived, one picture a call; says which. */
  step(renderer: THREE.WebGLRenderer) {
    const next = this.waiting.shift(); if (!next) return null;
    const [picture, image] = next, texture = new THREE.Texture(image as unknown as HTMLImageElement);
    texture.flipY = false; texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping; texture.minFilter = texture.magFilter = THREE.LinearFilter; texture.generateMipmaps = false;
    if (picture === 'parts') texture.format = THREE.RedFormat; // grey, so a quarter of the memory
    if (picture === 'room') { texture.generateMipmaps = true; texture.minFilter = THREE.LinearMipmapLinearFilter; }
    texture.needsUpdate = true; renderer.initTexture(texture); image.close(); this.pictures[picture] = texture;
    if (this.has(FIRST) && (FIRST as readonly string[]).includes(picture)) void this.fetch(LATER).then(forgetOldPictures).catch(() => {});
    return picture;
  }
  has(pictures: readonly Picture[]) { return pictures.every(picture => this.pictures[picture]); }
  dispose() {
    this.stop.abort(); this.waiting.forEach(([, image]) => image.close()); this.waiting = [];
    Object.values(this.pictures).forEach(texture => texture.dispose()); this.pictures = {};
  }
}

/** Half the view, one unit ahead: the seat's own framing, drawn in where the picture would end before the head is fully turned. */
export function viewOf(seat: { x: number; y: number; fov: number }, aspect: number) {
  let y = Math.tan(THREE.MathUtils.degToRad(seat.fov / 2));
  const corner = new THREE.Vector3(), turned = new THREE.Euler(TURN.pitch, TURN.yaw, 0, 'YXZ');
  const seen = () => [[-1, 1], [-1, -1], [1, 1], [1, -1]].every(([sx, sy]) => {
    corner.set(sx * y * aspect, sy * y, -1).applyEuler(turned);
    return Math.abs(corner.x / -corner.z) <= seat.x && Math.abs(corner.y / -corner.z) <= seat.y;
  });
  while (!seen()) y *= 0.985;
  return { x: y * aspect, y };
}

export function createHearthRoom(): WorldBuild {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1, 0.05, 40);
  const time = { value: 8 }, random = seeded(5);
  /** The room's metres, seen from the seat: the camera itself stays at the origin and only turns. */
  const stage = new THREE.Group(); stage.matrixAutoUpdate = false; scene.add(stage);

  const uniforms: Record<string, THREE.IUniform> = {
    tRoom: { value: null }, tParts: { value: null }, tGreat: { value: null }, tGreatMoves: { value: null }, tLick: { value: null }, tLickMoves: { value: null },
    uSpan: { value: new THREE.Vector2(1, 1) }, uGlow: { value: 0 }, uLively: { value: 1 }, uHeat: { value: 0 }, uResponse: { value: 0 }, uTime: time,
    uGreat: { value: { rect: new THREE.Vector4(), grid: new THREE.Vector4(), tile: new THREE.Vector2(), frame: 0 } },
    uLick: { value: { rect: new THREE.Vector4(), grid: new THREE.Vector4(), tile: new THREE.Vector2(), frame: 0 } },
  };
  const laidOut = (name: string, order: number, fire: boolean) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({ uniforms, vertexShader: LAID_OUT, fragmentShader: ROOM, defines: fire ? { FIRE: '' } : {}, depthTest: false, depthWrite: false, blending: THREE.NoBlending }));
    mesh.name = name; mesh.renderOrder = order; mesh.frustumCulled = false; mesh.raycast = () => {}; scene.add(mesh); return mesh;
  };
  const room = laidOut('hearth-room', -2, false), flames = laidOut('cozy-fire-flames', -1, true);
  const buffer = new THREE.Vector2(1, 1), standing = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); standing.needsUpdate = true;
  room.onBeforeRender = renderer => { renderer.getDrawingBufferSize(buffer); };

  const add = <T extends THREE.Object3D>(object: T, name: string) => { object.name = name; object.frustumCulled = false; object.raycast = () => {}; stage.add(object); return object; };
  const quiet = { transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending };
  const sparks = add(createSparks(time, random), 'cozy-fire-sparks');
  const dust = lights(stage, time, 119, { center: [0, 1.05, -2.75], spread: [0.72, 0.62, 0.35], count: 12, radius: .02, color: '#ffac6a', drift: .18, power: .20 });
  const steam = add(new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.36).translate(0, 0.18, 0), createSteam(createNoiseVolume(32, 77), time)), 'hearth-steam');
  const candle = createCandleFlame(time), candles = [0, 1].map(i => add(new THREE.Mesh(candle.geometry, candle.material), `hearth-candle-${i}`));
  const snow = add(new THREE.Mesh(new THREE.PlaneGeometry(1.02, 1.4), new THREE.ShaderMaterial({
    ...quiet, uniforms: { tParts: uniforms.tParts, uSpan: uniforms.uSpan, uTime: time }, fragmentShader: SNOW,
    vertexShader: 'varying vec2 vPane; varying vec3 vRay; void main() { vPane = uv; vRay = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vRay, 1.0); }',
  })), 'hearth-snow');
  const bulbCount = film.wide.places.bulbs.length, bulbAt = new THREE.BufferAttribute(new Float32Array(bulbCount * 3), 3), bulbHeight = { value: 900 };
  const bulbs = add(new THREE.Points(new THREE.BufferGeometry().setAttribute('position', bulbAt).setAttribute('phase', new THREE.Float32BufferAttribute(Array.from({ length: bulbCount }, () => random()), 1)),
    new THREE.ShaderMaterial({ ...quiet, uniforms: { uTime: time, uHeight: bulbHeight }, ...TWINKLE })), 'hearth-fairy-lights');
  bulbs.onBeforeRender = () => { bulbHeight.value = 0.5 * buffer.y; };
  [snow, bulbs, dust, sparks, ...candles, steam].forEach((object, i) => { object.renderOrder = i; });
  // What a finger can reach: the burning logs.
  const logs = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.2, 0.5), new THREE.MeshBasicMaterial({ visible: false }));
  logs.position.set(0, 0.7, -3.4); logs.userData.cozyAction = 'log'; logs.name = 'hearth-logs'; stage.add(logs);

  let wanted: SeatName = 'wide', shown: SeatFilm | null = null, coming: SeatFilm | null = null, aspect = 1, response = 0;
  /** Seconds the loops are shifted by, so that each sets out from the still moment already shown. */
  const lead = { great: 0, lick: 0 }, moving = { great: false, lick: false };

  // The two loops differ in length and neither keeps strict time, so the fire hardly ever comes round to the same picture.
  const drift = {
    great: (now: number) => 0.55 * Math.sin(now * 0.29) + 0.30 * Math.sin(now * 0.47 + 1),
    lick: (now: number) => 0.40 * Math.sin(now * 0.37 + 2) + 0.25 * Math.sin(now * 0.61),
  };

  const place = (name: SeatName) => {
    const seat = film[name], { places } = seat;
    uniforms.uSpan.value.set(seat.x, seat.y); room.scale.set(1, 1, 1);
    const lay = (mesh: THREE.Mesh, x0: number, x1: number, y0: number, y1: number) => { (mesh.geometry.getAttribute('position') as THREE.BufferAttribute).copyArray([x0, y1, -1, x1, y1, -1, x0, y0, -1, x1, y0, -1]).needsUpdate = true; };
    lay(room, -seat.x, seat.x, -seat.y, seat.y);
    const [a, b] = [seat.great.rect, seat.lick.rect];
    lay(flames, Math.min(a[0], b[0]) - 0.004, Math.max(a[2], b[2]) + 0.004, Math.min(a[1], b[1]), Math.max(a[3], b[3]) + 0.012);
    stage.matrix.compose(new THREE.Vector3().fromArray(places.eye), new THREE.Quaternion().fromArray(places.turn), new THREE.Vector3(1, 1, 1)).invert();
    stage.matrixWorldNeedsUpdate = true;
    steam.position.fromArray(places.steam); snow.position.fromArray(places.pane); candles.forEach((mesh, i) => mesh.position.fromArray(places.candles[i]));
    bulbAt.copyArray(places.bulbs.flat()).needsUpdate = true;
  };
  const frameUp = () => {
    const view = viewOf(film[shown?.name ?? wanted], aspect);
    camera.aspect = aspect; camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(view.y)); camera.quaternion.identity(); camera.updateProjectionMatrix();
  };
  /** Puts a sheet of flames in: its one still moment, or the whole loop. */
  const thread = (layer: FlameLayer, loop: boolean) => {
    const { pictures, name } = shown!, about = film[name][layer], key = layer === 'great' ? 'Great' : 'Lick', into = uniforms[`u${key}`].value;
    uniforms[`t${key}`].value = pictures[loop ? layer : `${layer}-first`]; uniforms[`t${key}Moves`].value = loop ? pictures[`${layer}-moves`] : standing;
    into.rect.fromArray(about.rect); into.tile.fromArray(about.tile); into.grid.set(loop ? about.columns : 1, loop ? about.rows : 1, loop ? about.frames : 1, 0);
    moving[layer] = loop; into.frame = 0; lead[layer] = -(time.value + drift[layer](time.value));
  };
  const show = (next: SeatFilm) => {
    const old = shown; shown = next; coming = null; old?.dispose();
    uniforms.tRoom.value = next.pictures.room; uniforms.tParts.value = next.pictures.parts;
    (['great', 'lick'] as const).forEach(layer => thread(layer, false));
    place(next.name); frameUp();
  };
  place(wanted);

  return {
    scene, camera, turn: TURN,
    resize(next) { aspect = next; wanted = seatFor(aspect); if (!shown) place(wanted); frameUp(); },
    /** Fetches the seat this screen looks from; until it is here, the one already shown stays. */
    settle(renderer) {
      if (shown?.name === wanted) {
        coming?.dispose(); coming = null;
        const arrived = shown.step(renderer);
        if (arrived) for (const layer of ['great', 'lick'] as const) if (!moving[layer] && shown.has([layer, `${layer}-moves`])) thread(layer, true);
        return true;
      }
      if (coming?.name !== wanted) { coming?.dispose(); coming = new SeatFilm(wanted); }
      if (coming.error) {
        const { error } = coming; coming.dispose(); coming = null;
        if (!shown) throw error;
        wanted = shown.name; return true; // offline after a turn of the phone: the other seat will do
      }
      if (coming.step(renderer) && coming.has(FIRST)) show(coming);
      return shown?.name === wanted;
    },
    update(now, dt) {
      time.value = now; response = Math.max(0, response - dt * 0.28);
      const flicker = fireFlicker(now) + response * 0.05;
      // The pictures are finished ones: light half again as strong looks about a quarter brighter there.
      uniforms.uGlow.value = 0.55 * (flicker - 1); uniforms.uLively.value = 1 + 0.40 * (flicker - 1) + 0.07 * response;
      uniforms.uHeat.value = (flicker - 1) * 0.5 + response * 0.12; uniforms.uResponse.value = response;
      for (const [layer, sheet] of [['great', uniforms.uGreat.value], ['lick', uniforms.uLick.value]] as const) {
        const { seconds, frames } = film[shown?.name ?? wanted][layer];
        sheet.frame = moving[layer] ? THREE.MathUtils.euclideanModulo((now + drift[layer](now) + lead[layer]) / seconds * frames, frames) : 0;
      }
    },
    interact(action) { if (action !== 'log') return null; response = 1; return { type: 'ember', intensity: 0.2 }; },
    dispose() { shown?.dispose(); coming?.dispose(); standing.dispose(); shown = coming = null; },
  };
}
createHearthRoom.flat = true;
