import * as THREE from 'three';
import { GLSL_NOISE } from '../../shared/render/glsl';

/**
 * Distant rain veils: tall soft sheets of falling rain gathered into bands that
 * drift downwind. Lighter than the dark woods behind them and greyer than a
 * bright sky, as real veils are, with fine slanted streaks inside. Sheets face
 * the viewer (+z) and stand on y = `base`.
 */
export interface RainVeilSheet { z: number; width: number; height: number; opacity: number; seed: number; x?: number }

export function createRainVeils(time: { value: number }, color: THREE.Color, sheets: RainVeilSheet[], options: { base?: number; drift?: number; streakScale?: number } = {}) {
  const group = new THREE.Group();
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.translate(0, 0.5, 0);
  const materials = sheets.map(sheet => {
    const material = new THREE.ShaderMaterial({
      uniforms: { uTime: time, uColor: { value: color }, uOpacity: { value: sheet.opacity }, uSeed: { value: sheet.seed }, uDrift: { value: options.drift ?? 1.7 }, uStreak: { value: options.streakScale ?? 1.3 } },
      vertexShader: 'varying vec2 vUv;\nvarying vec3 vWorld;\nvoid main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */ `
${GLSL_NOISE}
uniform float uTime, uOpacity, uSeed, uDrift, uStreak;
uniform vec3 uColor;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  float x = vWorld.x - uTime * uDrift;
  float band = bwNoise(vec3(x * 0.022, uSeed, uTime * 0.012)) * 0.7 + bwNoise(vec3(x * 0.07, uSeed + 3.0, uTime * 0.025)) * 0.3;
  band = smoothstep(-0.05, 0.5, band);
  // Fine streaks falling inside the veil, slanted by the wind.
  float streak = bwNoise(vec3((vWorld.x - vWorld.y * 0.12) * uStreak, vWorld.y * 0.06 + uTime * 0.8, uSeed)) * 0.5 + 0.5;
  float top = 1.0 - smoothstep(0.5 + 0.25 * bwNoise(vec3(x * 0.05, uSeed, 1.0)), 1.0, vUv.y);
  float sides = smoothstep(0.0, 0.18, vUv.x) * (1.0 - smoothstep(0.82, 1.0, vUv.x));
  float a = band * (0.65 + 0.35 * streak) * top * smoothstep(0.0, 0.05, vUv.y) * sides * uOpacity;
  if (a < 0.002) discard;
  gl_FragColor = vec4(uColor * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(sheet.x ?? 0, options.base ?? -2, sheet.z); mesh.scale.set(sheet.width, sheet.height, 1);
    mesh.renderOrder = 4; mesh.frustumCulled = false;
    group.add(mesh);
    return material;
  });
  return { group, dispose() { geometry.dispose(); materials.forEach(m => m.dispose()); } };
}
