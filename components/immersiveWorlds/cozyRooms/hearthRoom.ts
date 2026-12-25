import * as THREE from 'three';
import { createNoiseVolume } from '../shared/render/fireFlame';
import { GLSL_COLOR } from '../shared/render/glsl';
import { GLSL_GRADE } from '../shared/render/grade';
import { lights } from '../shared/render/lanterns';
import { seeded } from '../shared/render/noise';
import type { WorldBuild } from './contracts';
import { fireFlicker } from './fireDetail';
import { createCandleFlame, createSparks, createSteam } from './hearthDecor';
import film from './hearthFilm.json';
import { HEARTH_LOOK } from './hearthLook';
import { TURN, seatFor, type FlameLayer, type SeatName } from './hearthSeats';

/*
 * 불멍 힐링 as the app shows it. The room never moves and the viewer never leaves the seat, so all of
 * it but the fire was drawn ahead of time (scripts/bake-hearth.mjs), with far more care than a phone
 * has time for in every frame. Here one picture is laid out in front of the eye in linear light, and
 * only what lives is worked out: the flames, their light on the room, the embers' breath, sparks,
 * candles, steam and snow. A pixel costs a few texture reads, so it runs at the screen's own resolution.
 *
 * Everything hangs in front of the camera in the seat's own axes; one unit ahead of the eye the
 * picture spans ±x, ±y of the film. Turning the head turns the camera, and the picture stays exact.
 */

const HOME = `${import.meta.env.BASE_URL}immersive-worlds/hearth/v1/`;
type Seat = (typeof film)[SeatName];
type Loop = Seat[FlameLayer];

// Must match `pack` in scripts/bake-hearth.py. The pictures are read from their top left corner.
const GLSL_FILM = /* glsl */ `
vec3 unpack(vec3 c) { c = pow(c, vec3(2.2)); return 0.45 * c / (1.004 - c); }
float part(sampler2D parts, vec2 uv, float which) { return textureLod(parts, vec2(uv.x, (clamp(uv.y, 0.002, 0.998) + which) / 3.0), 0.0).r; }
`;

const LAID_OUT = /* glsl */ `
varying vec2 vAt;
void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

const ROOM = /* glsl */ `
${GLSL_COLOR}
${GLSL_GRADE}
${GLSL_FILM}
varying vec2 vAt;
uniform sampler2D tRoom, tParts;
uniform vec2 uSpan;
uniform float uFlicker, uHeat;
/** The still room, in the light the fire gives at this moment. */
vec3 still(vec2 at) {
  vec2 uv = vec2(0.5, 0.5) + vec2(0.5, -0.5) * at / uSpan;
  vec3 c = unpack(texture2D(tRoom, uv, -0.6).rgb);
  c *= 1.0 + part(tParts, uv, 0.0) * (uFlicker - 1.0);
#ifdef FIRE
  // Embers brighten and dim a handful at a time.
  vec2 p = at * 58.0;
  float wander = sin(p.x * 1.3 + uTime * 0.41 + 1.7 * sin(p.y * 1.1 - uTime * 0.23)) * sin(p.y * 1.7 - uTime * 0.33 + 1.3 * sin(p.x * 0.9 + uTime * 0.19));
  c *= max(1.0 + 8.0 * part(tParts, uv, 1.0) * (uHeat + 0.050 * wander), 0.2);
#endif
  return c;
}
#ifdef FIRE
struct Sheet { vec4 rect; vec4 grid; vec2 tile; float frame; };
uniform sampler2D tGreat, tGreatMoves, tLick, tLickMoves;
uniform Sheet uGreat, uLick;
uniform float uResponse;
/** Fire between two frames of its loop: each is carried along the way the flames move, then they are blended. rgb: light, a: how much it hides. */
vec4 burning(sampler2D frames, sampler2D moves, Sheet s, vec2 at) {
  vec2 p = (at - s.rect.xy) / (s.rect.zw - s.rect.xy); p.y = 1.0 - p.y;
  if (min(p.x, p.y) < 0.0 || max(p.x, p.y) > 1.0) return vec4(0.0);
  float first = floor(s.frame), k = s.frame - first, second = first + 1.0 < s.grid.z ? first + 1.0 : 0.0;
  vec2 a = vec2(mod(first, s.grid.x), floor(first / s.grid.x)), b = vec2(mod(second, s.grid.x), floor(second / s.grid.x));
  vec2 edge = 0.5 / s.tile, coarse = min(edge * 8.0, 0.25);
  vec2 move = (textureLod(moves, (a + clamp(p, coarse, 1.0 - coarse)) / s.grid.xy, 0.0).rg * 255.0 - 128.0) / 5.0 / s.tile;
  vec4 c = mix(textureLod(frames, (a + clamp(p - k * move, edge, 1.0 - edge)) / s.grid.xy, 0.0),
    textureLod(frames, (b + clamp(p + (1.0 - k) * move, edge, 1.0 - edge)) / s.grid.xy, 0.0), k);
  return vec4(unpack(c.rgb), c.a);
}
#endif
void main() {
  vec3 c = still(vAt);
#ifdef FIRE
  // A stirred fire stretches from its roots, and the air bends it a little, never twice the same way.
  vec2 at = vAt; float up = max(at.y - uGreat.rect.y - 0.055, 0.0);
  at.y -= up * 0.09 * uResponse; at.x += up * (0.020 * sin(uTime * 0.31) + 0.016 * sin(uTime * 0.83 + at.y * 21.0));
  vec4 great = burning(tGreat, tGreatMoves, uGreat, at), lick = burning(tLick, tLickMoves, uLick, vAt);
  float lively = 1.0 + 0.8 * (uFlicker - 1.0) + 0.16 * uResponse;
  c = c * (1.0 - great.a) + great.rgb * lively;
  c = c * (1.0 - lick.a) + lick.rgb * lively;
#endif
  gl_FragColor = vec4(graded(c, gl_FragCoord.xy / uResolution), 1.0);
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

/** Joins the two halves of a sheet of flames, light above and cover below, into one texture. */
function joinSheet(renderer: THREE.WebGLRenderer, source: THREE.Texture) {
  const { width, height } = source.image as { width: number; height: number };
  const target = new THREE.WebGLRenderTarget(width, height / 2, { depthBuffer: false, generateMipmaps: false });
  const material = new THREE.ShaderMaterial({
    uniforms: { tSheet: { value: source } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D tSheet; varying vec2 vUv; void main() { vec2 at = vec2(vUv.x, vUv.y * 0.5); gl_FragColor = vec4(texture2D(tSheet, at).rgb, texture2D(tSheet, at + vec2(0.0, 0.5)).g); }',
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material), held = renderer.getRenderTarget(); quad.frustumCulled = false;
  renderer.setRenderTarget(target); renderer.render(quad, new THREE.Camera()); renderer.setRenderTarget(held);
  quad.geometry.dispose(); material.dispose(); source.dispose();
  return target;
}

async function fetchPicture(name: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = await fetch(`${HOME}${name}.webp`, { signal });
      if (!answer.ok) throw new Error(`Hearth picture ${name}: ${answer.status}`);
      return await createImageBitmap(await answer.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    } catch (error) {
      if (signal.aborted || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
}

const PICTURES = ['room', 'parts', 'great', 'great-moves', 'lick', 'lick-moves'] as const;
type Pictures = Record<(typeof PICTURES)[number], THREE.Texture>;

/** The pictures of one seat, fetched together and handed to the GPU one at a time. */
class SeatFilm {
  pictures: Partial<Pictures> = {};
  error: unknown = null;
  private waiting: Array<[keyof Pictures, ImageBitmap]> = [];
  private targets: THREE.WebGLRenderTarget[] = [];
  private stop = new AbortController();
  constructor(readonly name: SeatName) {
    for (const picture of PICTURES) fetchPicture(`${name}-${picture}`, this.stop.signal).then(
      image => { if (this.stop.signal.aborted) image.close(); else this.waiting.push([picture, image]); },
      error => { this.error ??= error; });
  }
  /** Uploads what has arrived, one picture a call. True once all are there. */
  step(renderer: THREE.WebGLRenderer) {
    const next = this.waiting.shift();
    if (next) {
      const [picture, image] = next, texture = new THREE.Texture(image as unknown as HTMLImageElement);
      texture.flipY = false; texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping; texture.minFilter = texture.magFilter = THREE.LinearFilter; texture.generateMipmaps = false;
      if (picture === 'room') { texture.generateMipmaps = true; texture.minFilter = THREE.LinearMipmapLinearFilter; }
      texture.needsUpdate = true; renderer.initTexture(texture);
      if (picture === 'great' || picture === 'lick') { const target = joinSheet(renderer, texture); this.targets.push(target); this.pictures[picture] = target.texture; }
      else this.pictures[picture] = texture;
      image.close();
    }
    return PICTURES.every(picture => this.pictures[picture]);
  }
  dispose() {
    this.stop.abort(); this.waiting.forEach(([, image]) => image.close()); this.waiting = [];
    Object.values(this.pictures).forEach(texture => texture.dispose()); this.targets.forEach(target => target.dispose()); this.pictures = {};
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
  const time = { value: 8 }, tone = HEARTH_LOOK, random = seeded(5);
  /** The room's metres, seen from the seat: the camera itself stays at the origin and only turns. */
  const stage = new THREE.Group(); stage.matrixAutoUpdate = false; scene.add(stage);

  const uniforms: Record<string, THREE.IUniform> = {
    tRoom: { value: null }, tParts: { value: null }, tGreat: { value: null }, tGreatMoves: { value: null }, tLick: { value: null }, tLickMoves: { value: null },
    uSpan: { value: new THREE.Vector2(1, 1) }, uFlicker: { value: 1 }, uHeat: { value: 0 }, uResponse: { value: 0 }, uTime: time,
    uGreat: { value: { rect: new THREE.Vector4(), grid: new THREE.Vector4(), tile: new THREE.Vector2(), frame: 0 } },
    uLick: { value: { rect: new THREE.Vector4(), grid: new THREE.Vector4(), tile: new THREE.Vector2(), frame: 0 } },
    uExposure: { value: tone.exposure }, uSaturation: { value: tone.saturation }, uContrast: { value: tone.contrast },
    uShadowTint: { value: new THREE.Vector3(...tone.shadowTint) }, uHighlightTint: { value: new THREE.Vector3(...tone.highlightTint) },
    uVignette: { value: tone.vignette }, uGrain: { value: tone.grain }, uResolution: { value: new THREE.Vector2(1, 1) },
  };
  const laidOut = (name: string, order: number, fire: boolean) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({ uniforms, vertexShader: LAID_OUT, fragmentShader: ROOM, defines: fire ? { FIRE: '' } : {}, depthTest: false, depthWrite: false, blending: THREE.NoBlending }));
    mesh.name = name; mesh.renderOrder = order; mesh.frustumCulled = false; mesh.raycast = () => {}; scene.add(mesh); return mesh;
  };
  const room = laidOut('hearth-room', -2, false), flames = laidOut('cozy-fire-flames', -1, true);
  room.onBeforeRender = renderer => { renderer.getDrawingBufferSize(uniforms.uResolution.value); };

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
  bulbs.onBeforeRender = () => { bulbHeight.value = 0.5 * uniforms.uResolution.value.y; };
  [snow, bulbs, dust, sparks, ...candles, steam].forEach((object, i) => { object.renderOrder = i; });
  // What a finger can reach: the burning logs.
  const logs = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.2, 0.5), new THREE.MeshBasicMaterial({ visible: false }));
  logs.position.set(0, 0.7, -3.4); logs.userData.cozyAction = 'log'; logs.name = 'hearth-logs'; stage.add(logs);

  let wanted: SeatName = 'wide', shown: SeatFilm | null = null, coming: SeatFilm | null = null, aspect = 1, response = 0;

  const place = (name: SeatName) => {
    const seat = film[name], { places } = seat;
    uniforms.uSpan.value.set(seat.x, seat.y); room.scale.set(1, 1, 1);
    const lay = (mesh: THREE.Mesh, x0: number, x1: number, y0: number, y1: number) => { (mesh.geometry.getAttribute('position') as THREE.BufferAttribute).copyArray([x0, y1, -1, x1, y1, -1, x0, y0, -1, x1, y0, -1]).needsUpdate = true; };
    lay(room, -seat.x, seat.x, -seat.y, seat.y);
    const thread = (into: { rect: THREE.Vector4; grid: THREE.Vector4; tile: THREE.Vector2 }, loop: Loop) => { into.rect.fromArray(loop.rect); into.grid.set(loop.columns, loop.rows, loop.frames, 0); into.tile.fromArray(loop.tile); };
    thread(uniforms.uGreat.value, seat.great); thread(uniforms.uLick.value, seat.lick);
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
  const show = (next: SeatFilm) => {
    const old = shown; shown = next; coming = null; old?.dispose();
    const { room: tRoom, parts, great, lick, 'great-moves': greatMoves, 'lick-moves': lickMoves } = next.pictures as Pictures;
    Object.entries({ tRoom, tParts: parts, tGreat: great, tGreatMoves: greatMoves, tLick: lick, tLickMoves: lickMoves }).forEach(([key, texture]) => { uniforms[key].value = texture; });
    place(next.name); frameUp();
  };
  place(wanted);

  return {
    scene, camera, turn: TURN,
    post: { exposure: tone.exposure },
    resize(next) { aspect = next; wanted = seatFor(aspect); if (!shown) place(wanted); frameUp(); },
    /** Fetches the seat this screen looks from; until it is here, the one already shown stays. */
    settle(renderer) {
      if (shown?.name === wanted) { coming?.dispose(); coming = null; return true; }
      if (coming?.name !== wanted) { coming?.dispose(); coming = new SeatFilm(wanted); }
      if (coming.error) {
        const { error } = coming; coming.dispose(); coming = null;
        if (!shown) throw error;
        wanted = shown.name; return true; // offline after a turn of the phone: the other seat will do
      }
      if (coming.step(renderer)) show(coming);
      return shown?.name === wanted;
    },
    update(now, dt) {
      time.value = now; response = Math.max(0, response - dt * 0.28);
      const flicker = fireFlicker(now) + response * 0.05, { great, lick } = film[shown?.name ?? wanted];
      uniforms.uFlicker.value = flicker; uniforms.uHeat.value = (flicker - 1) * 0.5 + response * 0.12; uniforms.uResponse.value = response;
      // The two loops differ in length and neither keeps strict time, so the fire hardly ever comes round to the same picture.
      const frame = (loop: Loop, drift: number) => THREE.MathUtils.euclideanModulo((now + drift) / loop.seconds * loop.frames, loop.frames);
      uniforms.uGreat.value.frame = frame(great, 0.55 * Math.sin(now * 0.29) + 0.30 * Math.sin(now * 0.47 + 1));
      uniforms.uLick.value.frame = frame(lick, 0.40 * Math.sin(now * 0.37 + 2) + 0.25 * Math.sin(now * 0.61));
    },
    interact(action) { if (action !== 'log') return null; response = 1; return { type: 'ember', intensity: 0.2 }; },
    dispose() { shown?.dispose(); coming?.dispose(); shown = coming = null; },
  };
}
createHearthRoom.flat = true;
