import * as THREE from 'three';
import { seeded } from '../../../shared/render/noise';
import { edit } from './kit';
import { gardenHeight, TO_SUN } from './layout';
import { BOWL, DAPPLE_GLSL, underRoof, type PorchLight } from './porch';

/* What moves this morning: the tea, its steam, dust in the sun, butterflies, swallows and the village's breakfast smoke. */

const f = (n: number) => n.toFixed(5);

// ---- Tea ------------------------------------------------------------------------------------------------

/**
 * Tea as a liquid: it rocks slowly in the bowl, shivers in the breeze, climbs
 * the glaze in a thin meniscus and carries the rings of a touch out and back.
 * Clear amber: pale where the bowl shows through at the rim, deep in the middle.
 */
export function createTea(noise: THREE.Texture, light: PorchLight, sun: THREE.Color) {
  const R = BOWL.tea, touch = { value: new THREE.Vector3(0, 0, 1e3) };
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.045, metalness: 0, envMapIntensity: 1 });
  edit(material, 'tea', shader => {
    Object.assign(shader.uniforms, { tNoise: { value: noise }, uTouch: touch, uTeaTime: light.time, uTeaSun: { value: sun } });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vTea; varying vec3 vTeaX, vTeaY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTea = position.xy; vTeaX = normalMatrix * vec3(1.0, 0.0, 0.0); vTeaY = normalMatrix * vec3(0.0, 1.0, 0.0);');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', /* glsl */ `#include <common>
varying vec2 vTea; varying vec3 vTeaX, vTeaY;
uniform sampler2D tNoise; uniform vec3 uTouch, uTeaSun; uniform float uTeaTime;
const float TEA_R = ${f(R)};
float teaRing(float d, float s) { float x = d - s * 0.075; return exp(-s * 0.8) * exp(-x * x / 0.00030) * cos(x * 330.0); }
float teaHeight(vec2 p) {
  float r = length(p), t = uTeaTime;
  float h = 0.00042 * (p.x * sin(t * 1.1) + p.y * cos(t * 0.83)) / TEA_R + 0.00010 * cos(r * 120.0 - t * 2.3);
  h += (texture2D(tNoise, p * 3.1 + vec2(t * 0.021, -t * 0.013)).r + texture2D(tNoise, p * 4.7 - vec2(t * 0.017, t * 0.019)).g - 1.0) * 0.00034;
  float s = uTouch.z;
  if (s < 7.0) {
    h += 0.00085 * teaRing(distance(p, uTouch.xy), s);
    vec2 back = uTouch.xy * (2.0 * TEA_R / max(length(uTouch.xy), 0.012) - 1.0);
    h += 0.00045 * teaRing(distance(p, back), s);
  }
  return h + 0.0016 * exp(-max(TEA_R - r, 0.0) / 0.0016);
}`)
      .replace('#include <color_fragment>', /* glsl */ `
float teaR = clamp(length(vTea) / TEA_R, 0.0, 1.0);
{
  // What the light keeps after going down to the glaze and back through this much tea.
  float depth = 0.036 * (1.0 - teaR * teaR) + 0.0015;
  vec3 clear = exp(-depth * vec3(13.0, 34.0, 128.0));
  diffuseColor.rgb = vec3(0.62, 0.64, 0.50) * clear;
}`)
      .replace('#include <normal_fragment_maps>', /* glsl */ `
{
  const float e = 0.0006;
  vec2 g = vec2(teaHeight(vTea + vec2(e, 0.0)) - teaHeight(vTea - vec2(e, 0.0)), teaHeight(vTea + vec2(0.0, e)) - teaHeight(vTea - vec2(0.0, e))) / (2.0 * e);
  normal = normalize(normal - g.x * vTeaX - g.y * vTeaY);
}`)
      .replace('#include <emissivemap_fragment>', /* glsl */ `
{
  // Sun entering by the near wall lights the tea from within on the far side.
  vec2 side = vTea / max(length(vTea), 1e-4);
  float glow = smoothstep(0.05, 1.0, teaR) * smoothstep(-0.3, 0.9, dot(side, vec2(${f(-TO_SUN.x)}, ${f(TO_SUN.z)})));
  totalEmissiveRadiance += uTeaSun * vec3(0.46, 0.30, 0.055) * (0.05 + 0.26 * glow) * dapple(vPorch);
}`)
      .replace('#include <opaque_fragment>', 'outgoingLight = min(outgoingLight, vec3(60.0));\n#include <opaque_fragment>');
  });
  underRoof(material, light);
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(R, 72), material);
  mesh.rotation.x = -Math.PI / 2; mesh.position.y = BOWL.teaY + 0.0066; mesh.receiveShadow = true;
  let touched = -1e3;
  return {
    mesh, material,
    /** Rings spread from a point on the tea (its own plane, metres). */
    touch(x: number, y: number, now: number) { touched = now; const r = Math.hypot(x, y), k = r > R * 0.8 ? R * 0.8 / r : 1; touch.value.set(x * k, y * k, 0); },
    update(now: number) { touch.value.z = Math.max(0, now - touched); },
  };
}

// ---- Steam and smoke ------------------------------------------------------------------------------------

/** Faces the eye about the vertical, so a column stays upright. */
const COLUMN_VERTEX = /* glsl */ `
varying vec2 vColumn; varying vec3 vWorld;
void main() {
  vColumn = uv;
  vec3 foot = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec2 to = cameraPosition.xz - foot.xz; to /= max(length(to), 1e-4);
  vWorld = foot + vec3(to.y, 0.0, -to.x) * position.x + vec3(0.0, position.y, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;
const column = (width: number, height: number) => { const g = new THREE.PlaneGeometry(width, height); g.translate(0, height / 2, 0); return g; };

/**
 * Steam: thin veils that lift off the tea, fold over themselves and thin out.
 * The folds are ridges of noise carried upward and bent by a slower noise.
 */
export function createSteam(noise: THREE.Texture, light: PorchLight, sun: THREE.Color, sky: THREE.Color) {
  const strength = { value: 1 }, group = new THREE.Group();
  for (const [seed, width, height, amount, offset] of [[0.13, 0.36, 0.60, 0.72, -0.012], [0.61, 0.28, 0.46, 0.62, 0.016]] as const) {
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexShader: COLUMN_VERTEX,
      uniforms: { tNoise: { value: noise }, tDapple: { value: light.dapple }, uDappleTime: light.time, uTime: light.time, uSeed: { value: seed }, uAmount: { value: amount }, uStrength: strength, uSun: { value: sun }, uSky: { value: sky } },
      fragmentShader: /* glsl */ `
uniform sampler2D tNoise; uniform float uTime, uSeed, uAmount, uStrength; uniform vec3 uSun, uSky;
varying vec2 vColumn; varying vec3 vWorld;
${DAPPLE_GLSL}
void main() {
  // Sampling at a triangle's edge can step outside 0..1, where pow() is undefined.
  float h = clamp(vColumn.y, 1e-4, 1.0), t = uTime;
  // The whole column leans with the breeze, and snakes a little.
  float lean = (0.13 + 0.07 * sin(t * 0.31 + uSeed * 9.0)) * h * h + 0.045 * sin(h * 5.0 - t * 1.05 + uSeed * 20.0) * h;
  float x = vColumn.x - 0.5 - lean;
  vec2 p = vec2(x * 1.15 + uSeed, h * 0.62 - t * 0.078);
  vec2 slow = texture2D(tNoise, p * 0.62 + vec2(0.0, -t * 0.011)).rg - 0.5;
  vec2 fast = texture2D(tNoise, p * 1.7 + slow * 0.6 + vec2(t * 0.013, -t * 0.03)).ba - 0.5;
  float n = texture2D(tNoise, p * vec2(1.0, 0.55) + slow * 0.62 + fast * 0.16).r + fast.x * 0.10;
  float veil = 1.0 - smoothstep(0.0, 0.115, abs(n - 0.52));
  float edge = 1.0 - smoothstep(0.0, 0.042, abs(n - 0.52));
  float body = smoothstep(0.36, 0.72, n);
  float width = 0.105 + 0.20 * pow(h, 0.8);
  float bend = x + slow.x * 0.22 * h;
  float core = exp(-bend * bend / (width * width));
  float density = core * (0.42 * veil + 0.44 * edge + 0.20 * body);
  density *= smoothstep(0.0, 0.10, h) * pow(max(1.0 - h, 0.0), 1.25) * (1.0 - smoothstep(0.36, 0.5, abs(vColumn.x - 0.5)));
  float a = clamp(density * uAmount * uStrength, 0.0, 0.85);
  vec3 lit = uSky + uSun * mix(0.35, 1.0, dapple(vWorld));
  gl_FragColor = vec4(lit, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    const mesh = new THREE.Mesh(column(width, height), material);
    mesh.position.set(offset, BOWL.teaY + 0.004, offset * 0.8); mesh.renderOrder = 22; mesh.frustumCulled = false; mesh.raycast = () => {};
    group.add(mesh);
  }
  return { group, strength };
}

/** Breakfast smoke standing over the hamlet. */
export function createSmoke(noise: THREE.Texture, time: { value: number }, tops: THREE.Vector3[]) {
  const group = new THREE.Group();
  tops.forEach((top, i) => {
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexShader: COLUMN_VERTEX,
      uniforms: { tNoise: { value: noise }, uTime: time, uSeed: { value: i * 0.37 + 0.2 } },
      fragmentShader: /* glsl */ `
uniform sampler2D tNoise; uniform float uTime, uSeed; varying vec2 vColumn; varying vec3 vWorld;
void main() {
  // Sampling at a triangle's edge can step outside 0..1, where pow() is undefined.
  float h = clamp(vColumn.y, 1e-4, 1.0), t = uTime;
  float x = vColumn.x - 0.24 - 0.46 * pow(h, 1.35) - 0.03 * sin(h * 7.0 - t * 0.5 + uSeed * 9.0) * h;
  vec2 p = vec2(x * 1.6 + uSeed, h * 1.4 - t * 0.055);
  vec2 bend = texture2D(tNoise, p * 0.7).rg - 0.5;
  float n = texture2D(tNoise, p * vec2(1.4, 0.9) + bend * 0.4).b * 0.6 + texture2D(tNoise, p * 2.7 + bend * 0.7).r * 0.4;
  float width = 0.022 + 0.13 * h;
  float a = exp(-x * x / (width * width)) * smoothstep(0.26, 0.66, n) * smoothstep(0.0, 0.04, h) * pow(max(1.0 - h, 0.0), 1.1) * 0.62;
  vec3 c = mix(vec3(0.62, 0.70, 0.82), vec3(1.02, 0.96, 0.86), smoothstep(0.35, 0.75, n));
  gl_FragColor = vec4(c, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    const mesh = new THREE.Mesh(column(38, 34), material); mesh.position.copy(top); mesh.renderOrder = 12; mesh.frustumCulled = false; mesh.raycast = () => {};
    group.add(mesh);
  });
  return group;
}

// ---- Dust in the sun ------------------------------------------------------------------------------------

export function createMotes(light: PorchLight, sun: THREE.Color) {
  const count = 150, random = seeded(77), low = new THREE.Vector3(-1.9, 0.75, -0.6), size = new THREE.Vector3(3.8, 1.75, 4.3);
  const at = new Float32Array(count * 3), seed = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) { at.set([random(), random(), random()], i * 3); seed.set([random(), random(), random(), random()], i * 4); }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(at, 3)); geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const height = { value: 800 };
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { tDapple: { value: light.dapple }, uDappleTime: light.time, uLow: { value: low }, uSize: { value: size }, uSun: { value: sun }, uHeight: height },
    vertexShader: /* glsl */ `
attribute vec4 aSeed; uniform vec3 uLow, uSize, uSun; uniform float uHeight; varying vec3 vMote;
${DAPPLE_GLSL.replace(/texture2D\((tDapple), ([^;]*)\)\.(r|g);/g, 'textureLod($1, $2, 0.0).$3;')}
void main() {
  float t = uDappleTime;
  vec3 p = position * uSize;
  p += vec3(t * (0.018 + 0.02 * aSeed.x) + sin(t * (0.23 + 0.2 * aSeed.z) + aSeed.w * 6.28) * 0.14, t * (0.008 + 0.014 * aSeed.y), sin(t * (0.19 + 0.15 * aSeed.w) + aSeed.x * 6.28) * 0.16);
  vec3 u = fract(p / uSize), fade = smoothstep(0.0, 0.1, u) * (1.0 - smoothstep(0.9, 1.0, u));
  vec3 world = uLow + u * uSize;
  vec4 view = viewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * view;
  float px = (0.0030 + 0.0030 * aSeed.w * aSeed.w) * projectionMatrix[1][1] * 0.5 * uHeight / max(-view.z, 0.25);
  gl_PointSize = clamp(px, 1.6, 9.0);
  float turn = 0.45 + 0.55 * sin(t * (0.5 + 0.7 * aSeed.z) + aSeed.y * 40.0);
  float spread = min(1.0, px / gl_PointSize);
  vMote = uSun * dapple(world) * max(turn, 0.0) * fade.x * fade.y * fade.z * spread * spread * smoothstep(0.35, 1.0, -view.z) * (0.25 + 0.45 * aSeed.x);
}`,
    fragmentShader: /* glsl */ `
varying vec3 vMote;
void main() {
  gl_FragColor = vec4(vMote, 1.0 - smoothstep(0.10, 0.5, length(gl_PointCoord - 0.5)));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const points = new THREE.Points(geometry, material), drawing = new THREE.Vector2();
  points.onBeforeRender = renderer => { height.value = renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(drawing).y; };
  points.frustumCulled = false; points.renderOrder = 23; points.raycast = () => {};
  return points;
}

// ---- Butterflies and swallows ---------------------------------------------------------------------------

export function createButterflies() {
  const wing = new THREE.Shape();
  wing.moveTo(0, 0.004); wing.bezierCurveTo(0.010, 0.030, 0.036, 0.040, 0.043, 0.026); wing.bezierCurveTo(0.046, 0.012, 0.032, 0.0, 0.022, -0.004);
  wing.bezierCurveTo(0.036, -0.010, 0.034, -0.032, 0.020, -0.032); wing.bezierCurveTo(0.008, -0.031, 0.002, -0.014, 0, -0.006);
  const shape = new THREE.ShapeGeometry(wing, 8); shape.rotateX(-Math.PI / 2);
  const bodyGeometry = new THREE.CapsuleGeometry(0.0026, 0.022, 3, 6); bodyGeometry.rotateX(Math.PI / 2);
  const bodyMaterial = new THREE.MeshLambertMaterial({ color: '#4a4238' });
  const group = new THREE.Group(), here = new THREE.Vector3(), ahead = new THREE.Vector3();
  const flock = ([['#fbf6e6', -0.55, -2.7, 0, 1], ['#f7d96a', 1.35, -3.6, 9.4, 0.85]] as const).map(([color, x, z, phase, scale]) => {
    const material = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, emissive: color, emissiveIntensity: 0.22 });
    const one = new THREE.Group(), left = new THREE.Mesh(shape, material), right = new THREE.Mesh(shape, material);
    right.scale.x = -1; one.add(left, right, new THREE.Mesh(bodyGeometry, bodyMaterial)); one.scale.setScalar(scale); group.add(one);
    // A wandering loop over the daisies that never comes near the porch.
    const path = (t: number, out: THREE.Vector3) => {
      t += phase;
      out.set(x + Math.sin(t * 0.37) * 0.75 + Math.sin(t * 0.91 + 1) * 0.24, 0, z + Math.cos(t * 0.29) * 0.62 + Math.sin(t * 0.73) * 0.2);
      out.y = gardenHeight(out.x, out.z) + 0.52 + Math.sin(t * 0.61) * 0.16 + Math.sin(t * 2.7) * 0.035;
      return out;
    };
    return (now: number) => {
      path(now, here); path(now + 0.12, ahead); one.position.copy(here);
      one.rotation.set(-0.25, Math.atan2(here.x - ahead.x, here.z - ahead.z), Math.sin(now * 0.9 + phase) * 0.18);
      const effort = Math.min(1, Math.max(0, Math.sin(now * 0.8 + phase) * 1.6 + 1.0)), beat = 0.42 + Math.sin(now * 21 + phase) * 0.82 * effort;
      left.rotation.z = beat; right.rotation.z = -beat;
    };
  });
  return { group, update(now: number) { for (const fly of flock) fly(now); } };
}

/** Swallows hunting over the paddies: long glides, quick turns. */
export function createSwallows(time: { value: number }) {
  const position: number[] = [], side: number[] = [], id: number[] = [];
  const outline: [number, number, number][] = [[0, 0.30, 0], [0.10, 0.12, 0], [0.62, -0.02, 1], [0.10, -0.06, 0], [0.04, -0.26, 0], [0.13, -0.52, 0], [0, -0.32, 0]];
  const triangles = [[0, 1, 3], [1, 2, 3], [0, 3, 4], [0, 4, 6], [4, 5, 6]];
  const birds = 7;
  for (let b = 0; b < birds; b++) for (const s of [-1, 1]) for (const t of triangles) for (const k of t) { const [x, z, w] = outline[k]; position.push(x * s, 0, -z); side.push(w * s); id.push(b); }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); geometry.setAttribute('aWing', new THREE.Float32BufferAttribute(side, 1)); geometry.setAttribute('aBird', new THREE.Float32BufferAttribute(id, 1));
  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, uniforms: { uTime: time },
    vertexShader: /* glsl */ `
attribute float aWing, aBird; uniform float uTime; varying float vLit;
vec3 route(float t, float b) {
  float p = b * 2.399;
  return vec3(sin(t * 0.21 + p) * 26.0 + sin(t * 0.47 + p * 1.7) * 9.0 + (b - 3.0) * 4.0, 1.0 + b * 1.3 + sin(t * 0.33 + p * 2.1) * 4.5, -78.0 - b * 7.0 + cos(t * 0.17 + p) * 22.0);
}
void main() {
  vec3 at = route(uTime, aBird), next = route(uTime + 0.12, aBird), later = route(uTime + 0.5, aBird);
  vec3 ahead = normalize(next - at), turn = normalize(later - next) - ahead;
  vec3 right = normalize(cross(ahead, vec3(0.0, 1.0, 0.0)) + vec3(1e-4, 0.0, 0.0));
  vec3 up = normalize(cross(right, ahead) + turn * 3.0); right = normalize(cross(ahead, up));
  float beat = sin(uTime * 15.0 + aBird * 3.0) * smoothstep(-0.2, 0.5, sin(uTime * 0.9 + aBird * 1.9));
  vec3 p = right * position.x - ahead * position.z + up * abs(aWing) * (0.10 + beat * 0.34);
  vLit = 0.5 + 0.5 * up.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(at + p * 0.92, 1.0);
}`,
    fragmentShader: /* glsl */ `
varying float vLit;
void main() {
  gl_FragColor = vec4(mix(vec3(0.055, 0.065, 0.09), vec3(0.10, 0.115, 0.15), vLit), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const mesh = new THREE.Mesh(geometry, material); mesh.frustumCulled = false; mesh.renderOrder = 11; mesh.raycast = () => {};
  return mesh;
}
