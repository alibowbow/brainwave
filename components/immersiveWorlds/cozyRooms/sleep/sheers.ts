import * as THREE from 'three';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { MOON_GATE, SHEER_Z, WIN, type GateUniforms } from './plan';

/*
 * The sheer curtains. They hang in soft folds from the rod, breathe with the
 * night air, and part when asked. Drawn live: the window's bars and the
 * branch outside fall across them as moving shadow, and the thread count
 * along the line of sight decides how much of the lake still shows through.
 */

const HEM = .03, TOP = 2.834, SIDE = { left: -1.27, right: .98 };

const HANG = /* glsl */ `
uniform vec2 uGap;
uniform float uTime;
uniform float uBreeze;
/** u runs from the wall to the free edge, v from the rod down to the hem. */
vec3 hang(float u, float v, float side) {
  float edge = side < 0.0 ? uGap.x : uGap.y, wall = side < 0.0 ? ${SIDE.left.toFixed(3)} : ${SIDE.right.toFixed(3)}, span = edge - wall, t = uTime;
  float loose = v * v;
  // A slow breath of air travels in from the window and dies out along the cloth.
  float breath = (0.5 + 0.5 * sin(t * 0.52 + side * 0.9)) * (0.6 + 0.4 * sin(t * 0.23 + side * 2.0));
  float ripple = sin(v * 4.2 - t * 1.15 + u * 2.6 + side) * 0.5 + sin(v * 7.0 - t * 1.9 + u * 5.0) * 0.2;
  float along = u + 0.02 * loose * sin(u * 9.0 + t * 0.7) ;
  float x = wall + span * along + sign(span) * loose * u * uBreeze * (0.1 * breath + 0.034 * ripple);
  float phase = u * 52.0 + 1.9 * sin(u * 7.0 + side) + 0.8 * sin(u * 17.0 + v * 1.8) * v + 0.22 * uBreeze * sin(t * 0.8 + u * 8.0) * v;
  float deep = clamp(0.034 / (0.35 + abs(span)), 0.02, 0.042) * mix(0.3, 1.0, smoothstep(0.03, 0.22, v)) * (1.0 + 0.35 * sin(u * 23.0 + side * 3.0));
  float z = ${SHEER_Z.toFixed(4)} + deep * sin(phase) + 0.25 * deep * sin(phase * 2.0 + v * 2.0) * v;
  z += uBreeze * loose * (0.19 * breath * (0.25 + 0.75 * u) + 0.045 * ripple * (0.4 + u));
  return vec3(x, mix(${TOP.toFixed(3)}, ${HEM.toFixed(3)}, v) + 0.018 * uBreeze * loose * breath * u, z);
}`;

const FRAGMENT = /* glsl */ `
${GLSL_NOISE}
${MOON_GATE}
uniform vec3 uMoon;
uniform vec3 uNight;
uniform vec3 uLamp;
uniform vec3 uLampAt;
varying vec3 vWorld;
varying vec3 vN;
varying vec2 vCloth;
void main() {
  vec3 n = vN / max(length(vN), 1e-4), v = normalize(cameraPosition - vWorld);
  float facing = max(abs(dot(n, v)), 0.14);
  // Doubled where it is turned back and stitched.
  float hem = max(smoothstep(0.968, 0.972, vCloth.y), smoothstep(0.978, 0.982, vCloth.x)) + smoothstep(0.024, 0.02, vCloth.y);
  vec2 yarn = vCloth * vec2(900.0, 1500.0); float seen = 1.0 - smoothstep(0.3, 0.8, max(length(fwidth(yarn)), 1e-4));
  float slub = bwNoise(vec3(vCloth.x * 700.0, vCloth.y * 9.0, 1.0)) * 0.5 + bwNoise(vec3(vCloth.x * 9.0, vCloth.y * 420.0, 2.0));
  float weave = mix(0.0, (abs(fract(yarn.x) - 0.5) + abs(fract(yarn.y) - 0.5) - 0.5) * 0.5, seen);
  float bare = clamp(0.6 - 0.26 * clamp(hem, 0.0, 1.0) - 0.035 * slub + 0.2 * weave, 0.05, 0.95);
  float through = exp(log(bare) / facing), cover = 1.0 - through;
  // The moon stands behind the cloth; the lamp in front of it.
  float gate = moonGate(vec3(vWorld.xy, ${(SHEER_Z - .012).toFixed(4)}));
  vec3 l = -MOON_TRAVEL; float glow = 0.35 + 0.65 * abs(dot(n, l));
  vec3 to = uLampAt - vWorld; float d2 = max(dot(to, to), 0.2);
  float face = dot(n, v) < 0.0 ? -1.0 : 1.0, front = max(dot(n * face, to / sqrt(d2)), 0.0);
  vec3 c = uMoon * gate * glow * 0.145;
  c += uNight * (0.35 + 0.65 * abs(n.z));
  c += uLamp * (front * 0.75 + 0.35) / d2;
  c *= vec3(0.86, 0.85, 0.82) * (1.0 + 0.04 * slub);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor *= cover;
}
`;

export function hangSheers(uniforms: GateUniforms & Record<'uTime' | 'uBreeze', THREE.IUniform<number>> & Record<'uMoon' | 'uNight' | 'uLamp', THREE.IUniform<THREE.Color>> & { uLampAt: THREE.IUniform<THREE.Vector3> }) {
  const cols = 260, rows = 40, geometry = new THREE.BufferGeometry(), at: number[] = [], index: number[] = [];
  for (const side of [-1, 1]) {
    const base = at.length / 3;
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      at.push(i / cols, j / rows, side);
      if (i < cols && j < rows) { const k = base + j * (cols + 1) + i; index.push(k, k + cols + 1, k + 1, k + 1, k + cols + 1, k + cols + 2); }
    }
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(at, 3)); geometry.setIndex(index);
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    name: 'SleepSheer', uniforms: { ...uniforms }, side: THREE.DoubleSide, transparent: true, depthWrite: false, premultipliedAlpha: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: `${HANG}
varying vec3 vWorld; varying vec3 vN; varying vec2 vCloth;
void main() {
  float u = position.x, v = position.y, s = position.z; vec3 p = hang(u, v, s);
  vec3 a = hang(u + 0.0015, v, s) - hang(u - 0.0015, v, s), b = hang(u, min(v + 0.01, 1.0), s) - hang(u, max(v - 0.01, 0.0), s);
  vN = cross(a, b); vWorld = p; vCloth = vec2(u, v);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`, fragmentShader: FRAGMENT,
  }));
  mesh.name = 'sleep-sheers'; mesh.frustumCulled = false; mesh.renderOrder = 6; mesh.raycast = () => {};
  return mesh;
}

/** Free edges of the curtains, at rest and drawn aside. */
export const GAP = { rest: new THREE.Vector2(-.74, .3), open: new THREE.Vector2(WIN.x0 + .1, WIN.x1 - .1) };
