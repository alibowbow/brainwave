import * as THREE from 'three';
import { VOLUME_PRELUDE, type VolumeEffect } from '../../shared/render/hdrPipeline';
import { FULLSCREEN_VERTEX } from '../../shared/render/targets';
import { drawInto } from '../../shared/render/tileBake';
import type { GorgeMaps } from './waterfallBake';
import type { FlowUniforms } from './waterfallFlow';
import { POOL_Y, type ValleyFloor } from './waterfallTerrain';

/*
 * The air of the gorge, marched at half resolution:
 *  - a thin morning haze that the sun cuts across. Whether a parcel of air is
 *    lit is read from the baked shadow of the left wall, by following the sun's
 *    direction down to the water, so the beams line up with the shade on the
 *    stone; the crowns on the rim break them into soft parallel shafts;
 *  - spray that wraps the falling water, billows from the plunge and leans with
 *    the breeze, marched finely inside a box around the falls.
 */
// Where the sun's rays through any air in view come down to the level of the water (metres, x and z).
const SUN_AREA = `
const vec2 SUN_FROM = vec2(-32.0, -80.0);
const vec2 SUN_SPAN = vec2(82.0, 90.0);
`;

/** Sun reaching the water past the wall, broken by the trees along its edge. Nothing in it moves, so it is drawn once. */
const SUNLIGHT = /* glsl */ `
${SUN_AREA}
uniform sampler2D tBed;
uniform vec4 uBedBounds;
uniform sampler2D tNoise;
varying vec2 vUv;
void main() {
  vec2 q = SUN_FROM + vUv * SUN_SPAN;
  float open = textureLod(tBed, clamp((q - uBedBounds.xy) / uBedBounds.zw, vec2(0.002), vec2(0.998)), 0.0).a;
  vec4 crowns = textureLod(tNoise, q * vec2(0.045, 0.085), 0.0);
  gl_FragColor = vec4(open * (0.12 + 0.88 * smoothstep(0.43, 0.58, crowns.r * 0.6 + crowns.b * 0.4)));
}
`;

const FRAGMENT = /* glsl */ `
${VOLUME_PRELUDE}
${SUN_AREA}
uniform sampler2D tSunlight;
uniform sampler2D tNoise;
uniform vec3 uToSun;
uniform vec3 uSun;
uniform vec3 uSky;
uniform vec3 uFoot;
uniform vec4 uFall;      // lip y, half width at the lip, z of the lip, z of the landing
uniform vec3 uWind;
uniform float uSurge;
uniform float uHaze;
uniform float uSpray;
float sunAt(vec3 p) {
  vec2 q = p.xz - uToSun.xz * ((p.y - ${POOL_Y.toFixed(3)}) / uToSun.y);
  return textureLod(tSunlight, (q - SUN_FROM) / SUN_SPAN, 0.0).r;
}
float smoke(vec3 p) {
  float a = textureLod(tNoise, p.xy * vec2(0.105, 0.085) + p.z * 0.037, 0.0).r, b = textureLod(tNoise, p.zy * vec2(0.13, 0.10) + p.x * 0.041 + 0.4, 0.0).g;
  float c = textureLod(tNoise, p.xy * 0.29 + p.z * 0.11 + 0.7, 0.0).b;
  return a * 0.42 + b * 0.36 + c * 0.22;
}
float spray(vec3 p) {
  float h = max(p.y, 0.0);
  // Along the curtain: a sleeve of fine droplets that widens on the way down.
  float t = clamp(1.0 - h / uFall.x, 0.0, 1.0);
  float sheetZ = mix(uFall.z, uFall.w, sqrt(t));
  vec2 sleeve = vec2((p.x - uFoot.x - uWind.x * 1.5 * t) / (uFall.y * (0.9 + 0.55 * t * t)), (p.z - sheetZ - 0.5) / (0.5 + 1.5 * t));
  float density = exp(-dot(sleeve * sleeve, sleeve * sleeve)) * (0.05 + 0.30 * t * t * t) * step(p.y, uFall.x + 0.2);
  // From the plunge: heavy low billows, thinning as they rise and drift out.
  vec3 o = p - uFoot; o.xz -= uWind.xz * h * 1.5;
  vec2 cloud = vec2(o.x / (4.0 + h * 0.8), (o.z - 0.8) / (2.6 + h * 0.6));
  density += exp(-dot(cloud, cloud)) * (exp(-h * 0.62) * 0.95 + exp(-h * 0.22) * 0.22);
  // It hangs in front of the water; the stone behind stays clear.
  density *= smoothstep(sheetZ - 1.1, sheetZ + 0.5, p.z);
  if (density < 0.006) return 0.0;
  vec3 drift = vec3(uWind.x * 1.6, 0.85, uWind.z + 0.35) * uTime;
  float billow = smoke(p - drift);
  return uSpray * density * smoothstep(0.30, 0.66, billow + density * 0.10) * (0.74 + 0.4 * uSurge);
}
void main() {
  vec3 ro, rd; float surface;
  bwSceneRay(vUv, ro, rd, surface);
  float maxT = min(surface, 62.0);
  if (rd.y < -1e-4) maxT = min(maxT, (${POOL_Y.toFixed(3)} - ro.y) / rd.y);
  float cosSun = dot(rd, uToSun);
  float phase = 0.62 + 0.38 * pow(0.5 + 0.5 * cosSun, 3.0) + 0.25 * pow(max(-cosSun, 0.0), 4.0);
  float jitter = bwIgn(gl_FragCoord.xy);
  // Bounds of the spray.
  vec3 low = vec3(uFoot.x - 9.5, 0.0, uFall.z - 0.3), high = vec3(uFoot.x + 10.5, uFall.x + 0.4, uFoot.z + 7.5);
  vec3 ta = (low - ro) / rd, tb = (high - ro) / rd, tn = min(ta, tb), tf = max(ta, tb);
  float m0 = max(max(tn.x, tn.y), max(tn.z, 0.0)), m1 = min(min(tf.x, tf.y), min(tf.z, maxT));
  const int STEPS = 26;
  float dt = maxT / float(STEPS), split = m1 > m0 ? 0.5 * (m0 + m1) : 1e9;
  vec3 before = vec3(0.0), after = vec3(0.0); float tBefore = 1.0, tAfter = 1.0;
  for (int i = 0; i < STEPS; i++) {
    float t = (float(i) + jitter) * dt;
    vec3 p = ro + rd * t;
    float haze = uHaze * (0.35 + 1.9 * smoothstep(2.0, -20.0, p.z)) * (0.5 + 0.8 * exp(-max(p.y, 0.0) * 0.14)) * (0.55 + 0.9 * textureLod(tNoise, p.xz * 0.028 + p.y * 0.02 + uTime * 0.0021, 0.0).a);
    vec3 radiance = uSun * phase * sunAt(p) * 2.4 + uSky * 0.45;
    float stepT = exp(-haze * dt);
    if (t < split) { before += tBefore * radiance * (1.0 - stepT); tBefore *= stepT; }
    else { after += tAfter * radiance * (1.0 - stepT); tAfter *= stepT; }
  }
  vec3 mist = vec3(0.0); float tMist = 1.0;
  if (m1 > m0) {
    const int MIST = 18;
    float mdt = (m1 - m0) / float(MIST);
    for (int i = 0; i < MIST; i++) {
      vec3 p = ro + rd * (m0 + (float(i) + jitter) * mdt);
      float density = spray(p);
      if (density <= 0.0) continue;
      float self = 0.55 + 0.45 * exp(-density * 1.5);
      vec3 radiance = uSun * sunAt(p) * self * (0.75 + 0.35 * phase) + uSky * 1.35;
      float stepT = exp(-density * mdt);
      mist += tMist * radiance * (1.0 - stepT); tMist *= stepT;
    }
  }
  gl_FragColor = vec4(before + tBefore * (mist + tMist * after), tBefore * tMist * tAfter);
}
`;

/** `veils` are soft sheets of mist drawn into the air itself, at its resolution and behind its haze. */
export function createGorgeAir(renderer: THREE.WebGLRenderer, maps: GorgeMaps, floor: ValleyFloor, flow: FlowUniforms, fall: { top: number; half: number; lipZ: number }, veils: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>): VolumeEffect {
  const sunlight = new THREE.WebGLRenderTarget(2048, 2048, { format: THREE.RedFormat, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.NoColorSpace });
  drawInto(renderer, sunlight, SUNLIGHT, { tBed: { value: floor.bed }, uBedBounds: { value: floor.bounds }, tNoise: { value: maps.noise } });
  const material = new THREE.ShaderMaterial({
    name: 'GorgeAir', vertexShader: FULLSCREEN_VERTEX, fragmentShader: FRAGMENT, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: {
      tSunlight: { value: sunlight.texture }, tNoise: { value: maps.noise }, uToSun: flow.toSun,
      uSun: { value: new THREE.Vector3(1.42, 1.34, 1.16) }, uSky: { value: new THREE.Vector3(.30, .40, .50) },
      uFoot: flow.foot, uFall: { value: new THREE.Vector4(fall.top, fall.half, fall.lipZ, flow.foot.value.z) }, uWind: flow.wind, uSurge: flow.surge,
      uHaze: { value: .0021 }, uSpray: { value: .27 },
    },
  });
  material.addEventListener('dispose', () => sunlight.dispose());
  const inAir = new THREE.Scene(); inAir.add(veils);
  return { material, veils: { scene: inAir, material: veils.material } };
}
