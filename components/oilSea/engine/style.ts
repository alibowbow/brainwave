import * as THREE from 'three';

/*
 * The look: a clear summer day as a hand-painted animated film would show it. Every
 * material finishes its own colour with anime(), so the frame goes straight
 * to the screen without a single full-screen pass after it.
 */
export const STYLE_GLSL = /* glsl */ `
uniform float uGeo;
// Clean, bright and saturated; whites roll off softly and shade turns blue, never black.
vec3 anime(vec3 c) {
  float peak = max(max(c.r, c.g), c.b);
  if (peak > 0.86) {
    float over = peak - 0.86;
    c *= (0.86 + over / (1.0 + over / 0.14)) / peak;
  }
  float l = dot(c, vec3(0.3, 0.59, 0.11));
  c = mix(vec3(l), c, 1.1);
  // Greens lean to the warm, yellow side of a painted summer; none is neon.
  float green = max(0.0, c.g - max(c.r, c.b));
  c += green * vec3(0.3, -0.1, 0.1);
  c += (1.0 - smoothstep(0.0, 0.42, l)) * vec3(0.0, 0.035, 0.085);
  return clamp(c, 0.0, 1.0);
}
// What a still thing leaves in the kept picture: its colour, or (uGeo) where it
// stands, its kind and how strongly a passing cloud's shadow shows on it. Kind:
// metres inland for bare ground, GRASS for what the wind combs.
const float GRASS = -10.0;
vec4 still(vec3 col, vec3 world, float kind) {
  if (uGeo > 0.5) {
    float dist = distance(world, cameraPosition);
    return vec4(world.xz, kind, exp(-dist / 9000.0) * mix(0.35, 1.0, smoothstep(60.0, 450.0, dist)));
  }
  return vec4(anime(col), 1.0);
}
`;

/** Metres (or units) of noise in one repeat of the noise texture's first two channels. */
export const NOISE_CELLS = 8;

/*
 * Noise worked out once and kept as a repeating, mip-mapped texture, so the
 * moving water costs a few look-ups instead of hundreds of hashes, and fades
 * smoothly instead of shimmering where it is finer than a pixel:
 *  r, g  two cloudy fields, 8 cells across;
 *  b     the net of foam: bright, uneven threads between dark cells;
 *  a     fine grain, 64 cells across, for glints.
 */
export function bakeNoise(renderer: THREE.WebGLRenderer, size = 512) {
  const target = new THREE.WebGLRenderTarget(size, size, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
  });
  const material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      vec2 hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
      float value(vec2 p, float period, float seed) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        float a = hash(mod(i, period) + seed).x;
        float b = hash(mod(i + vec2(1.0, 0.0), period) + seed).x;
        float c = hash(mod(i + vec2(0.0, 1.0), period) + seed).x;
        float d = hash(mod(i + vec2(1.0, 1.0), period) + seed).x;
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }
      float cloudy(vec2 uv, float seed) {
        float sum = 0.0;
        float amp = 0.5;
        float period = 8.0;
        for (int i = 0; i < 5; i++) {
          sum += amp * value(uv * period, period, seed + float(i) * 19.0);
          period *= 2.0;
          amp *= 0.5;
        }
        return clamp((sum - 0.484) * 1.75 + 0.5, 0.0, 1.0);
      }
      // Distance to the border between the two nearest of a repeating scatter of points.
      float border(vec2 p, float period, float seed) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        float d1 = 8.0;
        float d2 = 8.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 g = vec2(float(x), float(y));
          vec2 o = g + 0.1 + 0.8 * hash(mod(i + g, period) + seed) - f;
          float d = dot(o, o);
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
        return sqrt(d2) - sqrt(d1);
      }
      void main() {
        vec2 bend = vec2(value(vUv * 16.0, 16.0, 3.0) + 0.5 * value(vUv * 32.0, 32.0, 5.0), value(vUv * 16.0, 16.0, 7.0) + 0.5 * value(vUv * 32.0, 32.0, 9.0)) - 0.75;
        float big = 1.0 - border(vUv * 8.0 + bend * 0.75, 8.0, 41.0);
        float small = 1.0 - border(vUv * 20.0 + bend * 1.1, 20.0, 67.0);
        float net = max(big, small * 0.94 - 0.03);
        net = net * 0.86 + 0.2 * (value(vUv * 24.0, 24.0, 13.0) - 0.5);
        float grain = value(vUv * 64.0, 64.0, 23.0) * 0.72 + value(vUv * 128.0, 128.0, 29.0) * 0.28;
        gl_FragColor = vec4(cloudy(vUv, 11.0), cloudy(vUv, 53.0), clamp(net, 0.0, 1.0), grain);
      }
    `,
  });
  runOnce(renderer, material, target);
  return target;
}

/** Fill a target with one full-screen drawing of a material, and let the material go. */
export function runOnce(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  renderer.setRenderTarget(target);
  renderer.render(scene, new THREE.Camera());
  renderer.setRenderTarget(null);
  geometry.dispose();
  material.dispose();
}

/** Marks where a thing drawn before the seaside lies in front of it, so what it hides is never shaded. */
export function inFront(material: THREE.Material) {
  material.stencilWrite = true;
  material.stencilRef = 1;
  material.stencilZPass = THREE.ReplaceStencilOp;
}
