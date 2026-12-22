import * as THREE from 'three';
import { VOLUME_PRELUDE, type VolumeEffect } from '../../shared/render/hdrPipeline';
import { seeded } from '../../shared/render/noise';
import { MOON_COLOUR } from './roomLights';
import { GLASS_Z, MOON_GATE, ROOM, type GateUniforms } from './plan';

/*
 * Clean night air: the moonbeam is barely there, no haze anywhere else, and a
 * few specks of dust turn over as they cross it.
 */

type Shared = GateUniforms & { uMoonLevel: THREE.IUniform<number> };

export function moonBeam(shared: Shared): VolumeEffect {
  return { material: new THREE.ShaderMaterial({
    name: 'SleepBeam', depthTest: false, depthWrite: false, toneMapped: false, uniforms: { ...shared },
    vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `${VOLUME_PRELUDE}
${MOON_GATE}
uniform float uMoonLevel;
void main() {
  vec3 o, d; float surface; bwSceneRay(vUv, o, d, surface);
  // Only the stretch between the glass and the bed can hold any of the beam.
  float far = min(surface, d.z < -1e-3 ? (${(GLASS_Z + .2).toFixed(3)} - o.z) / d.z : surface), near = min(0.6, far);
  float stride = (far - near) / 14.0, at = near + stride * bwIgn(gl_FragCoord.xy), sum = 0.0;
  for (int i = 0; i < 14; i++) { vec3 p = o + d * at; sum += moonGate(p) * stride; at += stride; }
  float phase = bwPhase(dot(-d, -MOON_TRAVEL), 0.35) * 12.566;
  gl_FragColor = vec4(vec3(${MOON_COLOUR.toArray().map(n => n.toFixed(3)).join(', ')}) * sum * phase * uMoonLevel * 0.0042, 1.0);
}`,
  }) };
}

export function motes(shared: Shared & { uTime: THREE.IUniform<number>; uPixel: THREE.IUniform<number> }) {
  const random = seeded(0xd057), count = 150, at = new Float32Array(count * 3), seed = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const z = ROOM.z0 + .5 + random() * 4.2;
    at.set([-1.4 + random() * 2.1, .5 + random() * 1.9, z], i * 3); seed.set([random(), random(), random()], i * 3);
  }
  const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.BufferAttribute(at, 3)); geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
  const points = new THREE.Points(geometry, new THREE.ShaderMaterial({
    name: 'SleepMotes', uniforms: { ...shared }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `${MOON_GATE}
uniform float uTime; uniform float uPixel; uniform float uMoonLevel; attribute vec3 aSeed; varying float vLit;
void main() {
  float t = uTime * (0.6 + 0.6 * aSeed.x);
  vec3 p = position + vec3(0.16 * sin(t * 0.19 + aSeed.y * 6.28) + 0.03 * sin(t * 0.7 + aSeed.z * 9.0), 0.12 * sin(t * 0.13 + aSeed.x * 6.28) + 0.03 * sin(t * 0.53 + aSeed.y * 7.0), 0.14 * sin(t * 0.17 + aSeed.z * 6.28));
  vec4 view = viewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * view;
  float glint = 0.45 + 0.55 * sin(t * (0.9 + aSeed.y) + aSeed.z * 20.0);
  vLit = moonGate(p) * uMoonLevel * (0.25 + 0.75 * glint * glint) * smoothstep(0.7, 1.6, -view.z);
  // A speck smaller than a few pixels is drawn wider and fainter: at one pixel it would hop, not drift.
  float size = uPixel * (0.0022 + 0.0026 * aSeed.x * aSeed.x) / max(-view.z, 0.5);
  gl_PointSize = clamp(size, 3.2, 6.0); vLit *= clamp(size * size / 10.24, 0.3, 1.0);
}`,
    fragmentShader: `varying float vLit; void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; float a = max(0.0, 1.0 - dot(q, q));
  gl_FragColor = vec4(vec3(0.62, 0.78, 1.0) * vLit * a * a * 0.32, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }));
  points.name = 'sleep-motes'; points.frustumCulled = false; points.renderOrder = 10; points.raycast = () => {};
  return points;
}
