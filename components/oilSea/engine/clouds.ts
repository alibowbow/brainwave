import * as THREE from 'three';
import { NOISE_GLSL, SKY_GLSL } from './sky';
import { runOnce, STYLE_GLSL } from './style';
import { CAMERA } from './world';

/** One cloud image in the atlas, in texels. */
const TILE_W = 512;
const TILE_H = 512;
const COLUMNS = 4;
const ROWS = 2;
const PUFFS = 80;

type Rand = () => number;

const random = (seed: number): Rand => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

/** A towering thunderhead: a broad heap at its foot, billow on billow climbing to a bright crown. */
function tower(rand: Rand) {
  const puffs: number[] = [];
  const lean = (rand() - 0.5) * 0.16;
  for (let i = 0; i < PUFFS; i++) {
    const t = Math.pow(i / PUFFS, 0.85);
    const half = 0.35 * (1 - 0.6 * t) * (0.78 + 0.32 * Math.sin(t * 9 + lean * 40));
    const r = 0.03 + 0.062 * (1 - 0.35 * t) * (0.35 + 0.9 * rand());
    puffs.push(0.5 + lean * t + (rand() * 2 - 1) * half, 0.09 + t * 0.7 + rand() * 0.05, r);
  }
  return puffs;
}

/** A fair-weather cumulus: a mound of billows on a flat foot, taller towards its middle. */
function mound(rand: Rand, height: number) {
  const puffs: number[] = [];
  const peak = 0.36 + 0.28 * rand();
  for (let i = 0; i < PUFFS; i++) {
    const x = 0.11 + 0.78 * rand();
    const rise = Math.max(0, 1 - Math.pow(Math.abs(x - peak) / 0.46, 1.6));
    const r = 0.034 + 0.075 * rise * (0.55 + 0.6 * rand());
    puffs.push(x, 0.1 + rand() * rise * height, r);
  }
  return puffs;
}

/** A low, long bank for along the horizon. */
function bank(rand: Rand) {
  const puffs: number[] = [];
  for (let i = 0; i < PUFFS; i++) {
    const x = 0.08 + 0.84 * rand();
    const r = 0.02 + 0.045 * rand() * (0.5 + 0.5 * Math.sin(x * 11 + rand()));
    puffs.push(x, 0.09 + rand() * 0.07, r);
  }
  return puffs;
}

/** Each kind of cloud's images in the atlas. */
const TOWERS = [0, 1];
const MOUNDS = [2, 3, 4, 5];
const BANKS = [6, 7];

/**
 * The clouds, painted once on the graphics card: round billows with crisp
 * edges, white where the sun strikes them and a clear pale blue in their own
 * shade, laid in distinct tones. The image keeps light (r), how high up the
 * cloud it is (g) and cover (a).
 */
function bakeAtlas(renderer: THREE.WebGLRenderer) {
  const target = new THREE.WebGLRenderTarget(TILE_W * COLUMNS, TILE_H * ROWS, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const rand = random(7);
  const images = [tower(rand), tower(rand), mound(rand, 0.34), mound(rand, 0.26), mound(rand, 0.4), mound(rand, 0.2), bank(rand), bank(rand)];
  images.forEach((puffs, tile) => {
    const x = (tile % COLUMNS) * TILE_W;
    const y = Math.floor(tile / COLUMNS) * TILE_H;
    target.viewport.set(x, y, TILE_W, TILE_H);
    target.scissor.set(x, y, TILE_W, TILE_H);
    target.scissorTest = true;
    runOnce(renderer, new THREE.ShaderMaterial({
      uniforms: { uPuffs: { value: Float32Array.from(puffs) }, uSeed: { value: tile * 7.3 } },
      depthTest: false,
      depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform vec3 uPuffs[${PUFFS}];
        uniform float uSeed;
        ${NOISE_GLSL}
        // The cloud's front surface: billows, with smaller ones budding from
        // them; xy its slope, z its height, w how far inside the edge.
        vec4 surface(vec2 p) {
          float best = -1.0;
          float inside = -1.0;
          vec2 slope = vec2(0.0);
          for (int i = 0; i < ${PUFFS}; i++) {
            vec2 c = uPuffs[i].xy;
            float r = uPuffs[i].z;
            vec2 q = (p - c) / r;
            float d2 = dot(q, q);
            inside = max(inside, (1.0 - sqrt(d2)) * r);
            if (d2 >= 1.0) continue;
            float z = sqrt(1.0 - d2) * r + 0.085 * fract(float(i) * 0.618) - 0.1 * c.y + 0.25 * (0.1 - r);
            if (z > best) { best = z; slope = q; }
          }
          return vec4(slope, best, inside);
        }
        void main() {
          vec2 p = vUv;
          vec2 wobble = vec2(fbm3(p * 9.0 + uSeed), fbm3(p * 9.0 + uSeed + 31.0)) - 0.44;
          vec2 fine = vec2(vnoise(p * 46.0 + uSeed), vnoise(p * 46.0 - uSeed + 9.0)) - 0.5;
          vec4 s = surface(p + wobble * 0.075 + fine * 0.017);
          float cover = smoothstep(0.0, 0.006, s.w);
          // A flat, soft foot.
          float foot = 0.085 + 0.02 * vnoise(vec2(p.x * 14.0, uSeed));
          cover *= smoothstep(foot - 0.02, foot + 0.035, p.y);
          cover *= smoothstep(0.0, 0.03, min(min(p.x, 1.0 - p.x), 1.0 - p.y));
          // Lit from the upper left: each billow by its own roundness, and the
          // whole cloud by its great shape; two clear tones and a rim of light.
          float own = dot(vec3(s.xy, sqrt(max(0.0, 1.0 - dot(s.xy, s.xy)))), normalize(vec3(-0.62, 0.68, 0.4)));
          float whole = clamp((p.y - 0.1) * 1.5 - (p.x - 0.5) * 0.55, -0.4, 0.9);
          float sun = own * 0.62 + whole * 0.62 + (fbm3(p * 17.0 + uSeed) - 0.44) * 0.6;
          float light = smoothstep(0.08, 0.2, sun) * 0.6 + smoothstep(0.34, 0.5, sun) * 0.4;
          gl_FragColor = vec4(light, clamp(p.y * 1.15, 0.0, 1.0), smoothstep(0.03, 0.0, s.w), cover);
        }
      `,
    }), target);
  });
  target.scissorTest = false;
  target.viewport.set(0, 0, TILE_W * COLUMNS, TILE_H * ROWS);
  return target;
}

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
 * The summer clouds: painted images hung over the sea and the land, upright
 * and turned to the viewer. Great thunderheads stand on the horizon, white
 * cumulus sail in front of and above them, and low banks lie far off.
 */
export function createClouds(renderer: THREE.WebGLRenderer, sunDirection: THREE.Vector3, count: number) {
  const atlas = bakeAtlas(renderer);
  const rand = random(404);
  const forward = new THREE.Vector3(Math.sin(CAMERA.yaw), 0, -Math.cos(CAMERA.yaw));
  const lateral = new THREE.Vector3(-forward.z, 0, forward.x);
  // Where each hangs, as angles seen from the headland (radians): across, up, how wide, how tall.
  interface Cloud { depth: number; across: number; up: number; width: number; height: number; tile: number }
  const clouds: Cloud[] = [];
  const add = (depth: number, across: number, up: number, width: number, height: number, tiles: number[]) => clouds.push({ depth, across, up, width, height, tile: tiles[Math.floor(rand() * tiles.length)] });
  // The thunderheads: one stands over the open sea to the left, one over the hills.
  add(52000, -0.34, -0.012, 0.52, 0.4, [0]);
  add(50000, 0.36, -0.01, 0.62, 0.44, [1]);
  add(54000, -0.95, -0.012, 0.5, 0.33, [1]);
  add(54000, 0.98, -0.012, 0.5, 0.36, [0]);
  for (let i = clouds.length; i < count; i++) {
    const t = i / count;
    if (t < 0.45) {
      // Low banks and small heaps along the horizon.
      const width = 0.12 + 0.2 * rand();
      const heap = rand() < 0.55;
      add(46000 - 8000 * rand(), rand() * 2.4 - 1.2, -0.012 + 0.02 * rand(), width, width * (heap ? 0.6 : 0.42), heap ? MOUNDS : BANKS);
    } else {
      // Cumulus sailing overhead: higher ones nearer and larger, and farther between.
      const up = 0.07 + 0.55 * Math.pow(rand(), 1.7);
      if (rand() < up * 1.05) continue;
      const width = (0.1 + 0.36 * up) * (0.7 + 0.8 * rand());
      add(26000 / (1 + 7 * up), rand() * 2.4 - 1.2, up, width, width * (0.62 + 0.2 * rand()), MOUNDS);
    }
  }
  clouds.sort((a, b) => b.depth - a.depth);

  const quad = new THREE.PlaneGeometry(1, 1);
  quad.translate(0, 0.5, 0);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  geometry.setAttribute('uv', quad.getAttribute('uv'));
  const place = new Float32Array(clouds.length * 4);
  const size = new Float32Array(clouds.length * 4);
  clouds.forEach((cloud, i) => {
    const near = 1 - Math.min(1, cloud.depth / 50000);
    const drift = -(DRIFT_FAR + (DRIFT_NEAR - DRIFT_FAR) * near) * (0.85 + 0.3 * rand()) * (cloud.tile < 2 ? 0.35 : 1);
    place.set([cloud.depth, cloud.across, cloud.depth * Math.tan(cloud.up), drift], i * 4);
    size.set([cloud.depth * cloud.width, cloud.depth * cloud.height, cloud.tile, rand()], i * 4);
  });
  geometry.setAttribute('aPlace', new THREE.InstancedBufferAttribute(place, 4));
  geometry.setAttribute('aSize', new THREE.InstancedBufferAttribute(size, 4));
  geometry.instanceCount = clouds.length;

  const material = new THREE.ShaderMaterial({
    uniforms: {
      tClouds: { value: atlas.texture },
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
      attribute vec4 aSize;
      varying vec2 vUv;
      varying vec2 vScreen;
      varying vec3 vAir;
      varying float vFade;
      varying float vFar;
      ${SKY_GLSL}
      ${STYLE_GLSL}
      void main() {
        // Drifting with the wind, round and round a band wider than any view.
        const float SPAN = 1.25;
        float across = mod(aPlace.y + uTime * aPlace.w + SPAN, 2.0 * SPAN) - SPAN;
        vFade = smoothstep(SPAN, SPAN * 0.86, abs(across));
        vec3 centre = vec3(cameraPosition.x, 0.0, cameraPosition.z) + (uForward + uLateral * across) * aPlace.x + vec3(0.0, aPlace.z, 0.0);
        vec3 p = centre + uLateral * position.x * aSize.x + vec3(0.0, position.y * aSize.y, 0.0);
        vec2 cell = vec2(mod(aSize.z, ${COLUMNS.toFixed(1)}), floor(aSize.z / ${COLUMNS.toFixed(1)}));
        vUv = (cell + uv) / vec2(${COLUMNS.toFixed(1)}, ${ROWS.toFixed(1)});
        vec3 dir = normalize(p - cameraPosition);
        vAir = anime(skyLight(vec3(dir.x, max(dir.y, 0.0), dir.z), 1.0));
        vFar = smoothstep(9000.0, 52000.0, aPlace.x);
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
      varying float vFade;
      varying float vFar;
      void main() {
        vec4 cloud = texture2D(tClouds, vUv);
        // Behind the land, whose edge is already smooth in the kept picture.
        float alpha = cloud.a * vFade;
        if (alpha < 0.004) discard;
        alpha *= 1.0 - texture2D(tBase, vScreen).a;
        // Pale blue shade, a clear white in the sun, a glowing rim.
        vec3 shade = mix(vec3(0.55, 0.75, 0.98), vec3(0.7, 0.85, 1.0), cloud.g);
        vec3 col = mix(shade, vec3(1.0, 0.995, 0.975), min(1.0, cloud.r + cloud.b * 0.22));
        // Far clouds, and the feet of all of them, sink into the bright air.
        col = mix(col, vAir, vFar * 0.1 + 0.5 * vFar * smoothstep(0.5, 0.05, cloud.g));
        alpha *= 1.0 - 0.7 * vFar * smoothstep(0.3, 0.05, cloud.g);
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
  return { mesh, material, atlas };
}
