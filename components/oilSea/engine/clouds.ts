import * as THREE from 'three';
import { NOISE_GLSL, SKY_GLSL } from './sky';
import { runOnce, STYLE_GLSL } from './style';
import { CAMERA } from './world';

/** Spheres a cloud is modelled from, at most. */
const PUFFS = 72;

type Rand = () => number;

const random = (seed: number): Rand => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

interface Puff { x: number; y: number; z: number; r: number }

/** Smaller heads swelling from the upper side of each of a cloud's great billows. */
function bud(rand: Rand, cores: Puff[]) {
  const puffs = [...cores];
  for (const core of cores) {
    const heads = Math.min(6, Math.floor((PUFFS - cores.length) / cores.length));
    for (let i = 0; i < heads; i++) {
      const a = Math.PI * (0.04 + (0.92 * (i + 0.8 * rand())) / heads);
      const r = core.r * (0.34 + 0.26 * rand());
      const out = core.r * (0.55 + 0.27 * rand());
      puffs.push({ x: core.x + Math.cos(a) * out, y: core.y + Math.sin(a) * out, z: core.z + core.r * (0.1 + 0.55 * rand()), r });
    }
  }
  return puffs;
}

/** A thunderhead: a broad heap from which shoulder climbs on shoulder to a domed crown. */
export function towerPuffs(rand: Rand) {
  const cores: Puff[] = [];
  const lean = (rand() - 0.5) * 0.3;
  for (let i = 0; i < 5; i++) cores.push({ x: (i - 2) * 0.27 + 0.08 * (rand() - 0.5), y: 0.1 + 0.08 * rand(), z: 0.1 * rand(), r: 0.2 - 0.035 * Math.abs(i - 2) + 0.03 * rand() });
  for (let i = 0; i < 3; i++) cores.push({ x: (i - 1) * 0.24 + lean * 0.3 + 0.08 * (rand() - 0.5), y: 0.36 + 0.07 * rand(), z: 0.12 * rand(), r: 0.19 + 0.03 * rand() });
  for (let i = 0; i < 2; i++) cores.push({ x: (i - 0.5) * 0.23 + lean * 0.7, y: 0.61 + 0.1 * rand(), z: 0.1 * rand(), r: 0.165 + 0.03 * rand() });
  cores.push({ x: lean, y: 0.86, z: 0.05, r: 0.17 });
  return bud(rand, cores);
}

/** A fair-weather cumulus: a few billows side by side on a level foot, swelling highest off its middle. */
export function moundPuffs(rand: Rand, billows: number, swell: number) {
  const cores: Puff[] = [];
  const peak = 0.35 + 0.3 * rand();
  let x = 0;
  for (let i = 0; i < billows; i++) {
    const t = billows === 1 ? 0.5 : i / (billows - 1);
    const rise = Math.max(0, 1 - Math.pow(Math.abs(t - peak) / 0.7, 1.5));
    const r = 0.1 + 0.13 * rise * (0.75 + 0.4 * rand());
    x += r * 0.5;
    cores.push({ x, y: r * 0.35, z: 0.08 * rand(), r });
    if (rise > 0.6 && rand() < swell) cores.push({ x: x + 0.05 * (rand() - 0.5), y: r * 1.15, z: 0.06 * rand(), r: r * (0.75 + 0.2 * rand()) });
    x += r * 0.5;
  }
  return bud(rand, cores);
}

/** Where each cloud's foot lies in its image, and the clear margin round it. */
const FOOT = 0.1;
const MARGIN = 0.1;

/** A cloud's image: its place in the picture of them all (0 to 1) and how much of its width and height the cloud fills. */
interface Tile { x: number; y: number; size: number; width: number; height: number }

/** Scale a cloud, keeping its proportions, to fill its image. */
export function fitPuffs(puffs: Puff[]) {
  const left = Math.min(...puffs.map((p) => p.x - p.r));
  const right = Math.max(...puffs.map((p) => p.x + p.r));
  const top = Math.max(...puffs.map((p) => p.y + p.r));
  const scale = Math.min((1 - 2 * MARGIN) / (right - left), (1 - MARGIN - FOOT) / top);
  return {
    puffs: puffs.map((p) => ({ x: 0.5 + (p.x - (left + right) / 2) * scale, y: FOOT + p.y * scale, z: p.z * scale, r: p.r * scale })),
    width: (right - left) * scale,
    height: top * scale,
  };
}

const TOWERS = [0, 1];
const MOUNDS = [2, 3, 4, 5, 6, 7];
const BANKS = [8, 9];

const FLAT_VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/**
 * The clouds, modelled and lit once on the graphics card and kept as images.
 * Each is first worked out as a surface: heaped spheres, covered in rounded
 * billows of ever smaller size like a cauliflower. Then it is lit softly
 * from the upper left, as light spreads through a cloud. The images
 * keep sunlight (r), thickness (g) and cover (a).
 */
function bakeClouds(renderer: THREE.WebGLRenderer, size: number) {
  const rand = random(29);
  const models = [
    towerPuffs(rand), towerPuffs(rand),
    moundPuffs(rand, 5, 1), moundPuffs(rand, 4, 0.8), moundPuffs(rand, 6, 0.7), moundPuffs(rand, 3, 1), moundPuffs(rand, 5, 0.5), moundPuffs(rand, 4, 0.4),
    moundPuffs(rand, 9, 0.15), moundPuffs(rand, 8, 0),
  ].map(fitPuffs);
  // Chosen by eye, for whole outlines without stray scraps.
  const seeds = models.map((_, i) => (i === 0 ? 1.7 : 11.9 + i * 7.3));
  // The two thunderheads get a quarter each, the rest a sixteenth.
  const tiles: Tile[] = models.map(({ width, height }, i) => i < 2
    ? { x: i * 0.5, y: 0, size: 0.5, width, height }
    : { x: ((i - 2) % 4) * 0.25, y: 0.5 + Math.floor((i - 2) / 4) * 0.25, size: 0.25, width, height });

  const smooth = { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter };
  const picture = new THREE.WebGLRenderTarget(size, size, smooth);
  picture.scissorTest = true;
  // A surface at a time, the size of a thunderhead's image, then its light.
  for (const span of [0.5, 0.25]) {
    const side = size * span;
    const surface = new THREE.WebGLRenderTarget(side, side, { ...smooth, type: THREE.HalfFloatType });
    tiles.forEach((tile, i) => {
      if (tile.size !== span) return;
      const puffs = models[i].puffs.slice(0, PUFFS);
      const spheres = Array.from({ length: PUFFS }, (_, k) => (puffs[k] ? new THREE.Vector4(puffs[k].x, puffs[k].y, puffs[k].z, puffs[k].r) : new THREE.Vector4(0, 0, 0, 0)));
      runOnce(renderer, new THREE.ShaderMaterial({
        uniforms: { uPuffs: { value: spheres }, uSeed: { value: seeds[i] }, uScale: { value: span > 0.3 ? 1 : 0.8 } },
        depthTest: false,
        depthWrite: false,
        vertexShader: FLAT_VERTEX,
        fragmentShader: SURFACE_FRAGMENT,
      }), surface);
      picture.viewport.set(tile.x * size, tile.y * size, side, side);
      picture.scissor.set(tile.x * size, tile.y * size, side, side);
      runOnce(renderer, new THREE.ShaderMaterial({
        uniforms: { tSurface: { value: surface.texture }, uTexel: { value: 1 / side }, uSeed: { value: seeds[i] } },
        depthTest: false,
        depthWrite: false,
        vertexShader: FLAT_VERTEX,
        fragmentShader: SUNLIGHT_FRAGMENT,
      }), picture);
    });
    surface.dispose();
  }
  picture.scissorTest = false;
  picture.viewport.set(0, 0, size, size);
  return { picture, tiles };
}

/** The height of a cloud's surface towards the viewer (r) and how far inside its outline a place is (g). */
const SURFACE_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  uniform vec4 uPuffs[${PUFFS}];
  uniform float uSeed;
  uniform float uScale;
  ${NOISE_GLSL}
  vec3 hash33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
  // Soft round heads crowded together, melting into one another: about 0 to 1.
  float billow(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    float sum = 0.0;
    for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec3 g = vec3(float(x), float(y), float(z));
      vec3 o = g + hash33(i + g + uSeed) - f;
      sum += exp(-7.0 * dot(o, o));
    }
    return clamp(1.0 + log(sum + 1e-4) / 3.5, 0.0, 1.2);
  }
  // The heaped spheres, each swollen by more: height, depth inside the outline, and the way out of it.
  vec4 heap(vec2 p, float more) {
    float height = 0.0;
    float crowd = 0.0;
    vec2 away = vec2(0.0);
    for (int i = 0; i < ${PUFFS}; i++) {
      vec4 s = uPuffs[i];
      if (s.w <= 0.0) break;
      float r = s.w + more * min(1.0, s.w * 14.0);
      vec2 q = p - s.xy;
      float d2 = dot(q, q);
      // Where many crowd together there are no gaps between them.
      float d = sqrt(d2);
      float weight = exp(70.0 * (r - d));
      crowd += weight;
      away += weight * q / max(d, 1e-4);
      if (d2 < r * r) {
        // Joined softly where one sinks into another.
        float h = s.z + sqrt(r * r - d2);
        float k = 0.03;
        float t = clamp(0.5 + 0.5 * (h - height) / k, 0.0, 1.0);
        height = mix(height, h, t) + k * t * (1.0 - t);
      }
    }
    return vec4(height, log(crowd + 1e-9) / 70.0, normalize(away + 1e-9));
  }
  void main() {
    vec2 p = vUv;
    vec4 rough = heap(p, 0.03);
    if (rough.y <= 0.0) { gl_FragColor = vec4(0.0, rough.y, 0.0, 1.0); return; }
    vec2 bend = (vec2(vnoise(p * 7.0 + uSeed), vnoise(p * 7.0 + uSeed + 40.0)) - 0.5) * 0.05;
    // Past the plain outline, go by the nearest place on it: heads bulge out from it, and none floats free.
    vec2 on = p - rough.zw * max(0.0, 0.045 - rough.y);
    vec3 at = vec3(on + bend, max(rough.x, 0.09)) * uScale;
    float swell = (billow(at * 10.0) - 0.66) * 0.055;
    swell += (billow(at * 23.0 + 3.0) - 0.66) * 0.036;
    if (rough.y < 0.07) swell += (billow(at * 50.0 + 7.0) - 0.68) * 0.017 * smoothstep(0.07, 0.045, rough.y);
    // Heads swell out freely, but never eat holes or cut pieces off.
    float grown = max(swell, -0.014) / uScale - 0.03;
    // (Less and less past the plain outline.)
    float inside = rough.y + grown - 2.0 * max(0.0, 0.014 - rough.y);
    vec2 cloud = vec2(max(0.0, rough.x + grown) * smoothstep(-0.01, 0.05, inside), inside);
    // Level underneath, only a little uneven.
    float foot = p.y - ${FOOT.toFixed(3)} - 0.012 * (vnoise(vec2(p.x * 9.0, uSeed)) - 0.5) - 0.25 * swell;
    cloud.y = min(cloud.y, foot);
    cloud.x *= smoothstep(-0.02, 0.1, foot);
    gl_FragColor = vec4(cloud, 0.0, 1.0);
  }
`;

const SUNLIGHT_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tSurface;
  uniform float uTexel;
  uniform float uSeed;
  ${NOISE_GLSL}
  // Read between the texels of the small, blurred copies, so that their grid never shows.
  float height(vec2 p, float level) {
    float e = uTexel * exp2(level) * 0.5;
    return 0.25 * (textureLod(tSurface, p + vec2(e, e), level).r + textureLod(tSurface, p + vec2(-e, e), level).r + textureLod(tSurface, p + vec2(e, -e), level).r + textureLod(tSurface, p - e, level).r);
  }
  // How far the surface turns to the sun, from -1 to 1, over a stretch of the cloud (part of its image).
  float facing(vec2 p, float span) {
    float level = log2(span / uTexel) - 0.5;
    const vec2 UP = vec2(-0.62, 0.785);
    return clamp((height(p - UP * span, level) - height(p + UP * span, level)) / (2.0 * span), -1.0, 1.0);
  }
  void main() {
    vec2 p = vUv;
    vec2 here = textureLod(tSurface, p, 0.0).rg;
    // A cloud is light all through: no hard shadows, only a slow turn from
    // the bright side of its heads to their pale side, softer still on the small ones.
    float light = 0.6 + 0.44 * facing(p, 0.05) + 0.24 * facing(p, 0.02) + 0.07 * facing(p, 0.008);
    // Where one head rises behind another, a breath of blue between them.
    light -= 0.5 * clamp(height(p, log2(0.03 / uTexel)) - here.x, 0.0, 0.25) / 0.25;
    // Solid at heart and thinning to nothing at its edge; torn into wisps towards the foot.
    float low = smoothstep(0.42, 0.08, p.y);
    float wisp = fbm3(vec2(p.x * 7.0, p.y * 16.0) + uSeed);
    float soft = mix(0.012, 0.075, low * smoothstep(0.3, 0.6, wisp));
    float cover = smoothstep(0.0, soft, here.y - 0.03 * low * smoothstep(0.35, 0.6, wisp));
    gl_FragColor = vec4(clamp(light, 0.0, 1.0), clamp(here.y * 6.0, 0.0, 1.0), 0.0, cover);
  }
`;

/**
 * The wind on the headland blows to the left of the view, the way the grass
 * is laid over; it carries the clouds and their shadows with it.
 */
const WIND = { x: -Math.cos(CAMERA.yaw), z: -Math.sin(CAMERA.yaw) };

/** How fast the clouds' shadows slide over the ground, in metres per second. */
const SHADOW_SPEED = 7;

/**
 * How fast the clouds themselves cross the sky, in radians per second as
 * seen from the headland: the near ones a little faster than the far ones,
 * as a layer of clouds in perspective moves.
 */
const DRIFT_FAR = 0.0022;
const DRIFT_NEAR = 0.0052;

/**
 * What the wind carries over land and sea alike: the clouds' shadows, soft
 * patches a few hundred metres to a kilometre or two across (0 in the open,
 * 1 deep in one), and gusts sweeping over the headland, broad across the wind
 * and narrow along it. Reads the noise texture; for either kind of shader.
 */
export const CLOUD_SHADOW_GLSL = /* glsl */ `
uniform sampler2D tNoise;
uniform float uTime;
const vec2 WIND = vec2(${WIND.x.toFixed(5)}, ${WIND.z.toFixed(5)});
float cloudShadow(vec2 p) {
  vec2 q = (p - WIND * ${SHADOW_SPEED.toFixed(1)} * uTime) * 0.000215;
  return smoothstep(0.62, 0.7, textureLod(tNoise, q + vec2(0.13, 0.42), 0.0).r);
}
float gustAt(vec2 p) {
  vec2 at = p - WIND * uTime * 7.0;
  return smoothstep(0.52, 0.76, textureLod(tNoise, vec2(dot(at, WIND) * 0.0085, dot(at, vec2(-WIND.y, WIND.x)) * 0.0036), 2.0).g);
}
`;

/*
 * The summer clouds: pictures hung over the sea and the land, upright and
 * turned to the viewer. Great thunderheads stand on the horizon with low
 * banks at their feet, and white cumulus sail across in front of them. The
 * clouds of each layer keep their places, so they never run into each other.
 */
export function createClouds(renderer: THREE.WebGLRenderer, sunDirection: THREE.Vector3, size = 2048) {
  const { picture, tiles } = bakeClouds(renderer, size);
  const rand = random(404);
  const forward = new THREE.Vector3(Math.sin(CAMERA.yaw), 0, -Math.cos(CAMERA.yaw));
  const lateral = new THREE.Vector3(-forward.z, 0, forward.x);
  // Where each hangs, as angles seen from the headland (radians): across, up to its foot, and how wide it is.
  interface Cloud { depth: number; across: number; up: number; width: number; tile: number; drift: number }
  const clouds: Cloud[] = [];
  const add = (depth: number, across: number, up: number, width: number, tile: number, drift: number) => clouds.push({ depth, across, up, width, tile, drift });
  // The thunderheads, over the open sea to the left, behind the mountains and over the hills.
  const SLOW = DRIFT_FAR * 0.3;
  add(54000, -0.4, -0.004, 0.36, 0, SLOW);
  add(54000, 0.17, 0.02, 0.34, 1, SLOW);
  add(54000, 0.62, 0.01, 0.3, 0, SLOW);
  add(54000, -1.0, -0.004, 0.36, 1, SLOW);
  add(54000, 1.08, -0.004, 0.34, 1, SLOW);
  // Low banks and heaps in a row along the horizon.
  const pick = (from: number[], i: number) => from[(i * 5 + 1) % from.length];
  for (let i = 0; i < 15; i++) add(48000, -1.25 + (i + 0.6 * rand()) / 6, 0.002 + 0.012 * rand(), 0.08 + 0.1 * rand(), i % 2 ? pick(BANKS, i) : pick(MOUNDS, i), DRIFT_FAR);
  // Two flights of cumulus, the higher one nearer, larger and farther between.
  for (let i = 0; i < 7; i++) add(26000, -1.17 + (i + 0.5 * rand()) * 0.357, 0.11 + 0.07 * rand(), 0.1 + 0.07 * rand(), pick(MOUNDS, i), (DRIFT_FAR + DRIFT_NEAR) / 2);
  for (let i = 0; i < 6; i++) add(12000, -1.25 + (i + 0.5 * rand()) * 0.417, 0.29 + 0.15 * rand(), 0.2 + 0.09 * rand(), pick(MOUNDS, i + 3), DRIFT_NEAR);
  clouds.sort((a, b) => b.depth - a.depth);

  const quad = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  geometry.setAttribute('uv', quad.getAttribute('uv'));
  const place = new Float32Array(clouds.length * 4);
  const shape = new Float32Array(clouds.length * 4);
  const image = new Float32Array(clouds.length * 3);
  clouds.forEach((cloud, i) => {
    const tile = tiles[cloud.tile];
    place.set([cloud.depth, cloud.across, cloud.depth * Math.tan(cloud.up), -cloud.drift], i * 4);
    // Only the part of the image that the cloud fills, with a little round it.
    const width = Math.min(1, tile.width + 0.05);
    const height = Math.min(1, tile.height + FOOT + 0.03);
    shape.set([(cloud.depth * cloud.width) / tile.width, width, height, TOWERS.includes(cloud.tile) ? 1 : 0], i * 4);
    image.set([tile.x, tile.y, tile.size], i * 3);
  });
  geometry.setAttribute('aPlace', new THREE.InstancedBufferAttribute(place, 4));
  geometry.setAttribute('aShape', new THREE.InstancedBufferAttribute(shape, 4));
  geometry.setAttribute('aImage', new THREE.InstancedBufferAttribute(image, 3));
  geometry.instanceCount = clouds.length;

  const material = new THREE.ShaderMaterial({
    uniforms: {
      tClouds: { value: picture.texture },
      tBase: { value: null },
      uSunDir: { value: sunDirection },
      uTime: { value: 0 },
      uGeo: { value: 0 },
      uForward: { value: forward },
      uLateral: { value: lateral },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uForward;
      uniform vec3 uLateral;
      attribute vec4 aPlace;
      attribute vec4 aShape;
      attribute vec3 aImage;
      varying vec2 vUv;
      varying vec2 vScreen;
      varying vec3 vAir;
      varying vec2 vRise;
      varying float vFade;
      ${SKY_GLSL}
      ${STYLE_GLSL}
      void main() {
        // Drifting with the wind, round and round a band wider than any view.
        const float SPAN = 1.25;
        float across = mod(aPlace.y + uTime * aPlace.w + SPAN, 2.0 * SPAN) - SPAN;
        vFade = smoothstep(SPAN, SPAN * 0.86, abs(across));
        vec2 at = vec2(0.5 + position.x * aShape.y, uv.y * aShape.z);
        vec3 p = vec3(cameraPosition.x, aPlace.z, cameraPosition.z) + (uForward + uLateral * across) * aPlace.x;
        p += uLateral * (at.x - 0.5) * aShape.x + vec3(0.0, (at.y - ${FOOT.toFixed(3)}) * aShape.x, 0.0);
        vUv = aImage.xy + at * aImage.z;
        // How high up the cloud, and how far off through the summer air.
        vRise = vec2((at.y - ${FOOT.toFixed(3)}) / (aShape.z - ${FOOT.toFixed(3)}), smoothstep(9000.0, 54000.0, aPlace.x));
        vec3 dir = normalize(p - cameraPosition);
        vAir = anime(skyLight(vec3(dir.x, max(dir.y, 0.0), dir.z), 1.0));
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        vScreen = gl_Position.xy / gl_Position.w * 0.5 + 0.5;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tClouds;
      uniform sampler2D tBase;
      varying vec2 vUv;
      varying vec2 vScreen;
      varying vec3 vAir;
      varying vec2 vRise;
      varying float vFade;
      void main() {
        vec4 cloud = texture2D(tClouds, vUv);
        float alpha = cloud.a * vFade;
        if (alpha < 0.004) discard;
        // Behind the land, whose edge is already smooth in the kept picture.
        alpha *= 1.0 - texture2D(tBase, vScreen).a;
        // Pure white where the sun has it, and in its shade the clear blue of the sky shining through.
        float rise = clamp(vRise.x, 0.0, 1.0);
        float light = cloud.r + 0.3 * smoothstep(0.05, 0.75, rise) - 0.2;
        vec3 col = mix(vec3(0.6, 0.82, 1.0), vec3(0.88, 0.955, 1.0), smoothstep(0.15, 0.52, light));
        col = mix(col, vec3(1.0, 1.0, 0.99), smoothstep(0.42, 0.78, light));
        // Far clouds, and the feet of all of them, sink into the bright air.
        col = mix(col, vAir, vRise.y * (0.12 + 0.6 * smoothstep(0.45, 0.0, rise)));
        // Their feet dissolve into the sky.
        alpha *= smoothstep(-0.02, mix(0.2, 0.34, vRise.y), rise + 0.25 * cloud.g * (1.0 - vRise.y));
        gl_FragColor = vec4(col * alpha, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 20;
  return { mesh, material, atlas: picture };
}
