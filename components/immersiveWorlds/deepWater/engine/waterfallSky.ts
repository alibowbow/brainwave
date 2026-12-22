import * as THREE from 'three';
import type { GorgeMaps } from './waterfallBake';
import { LAYERS } from './waterfallStill';

/*
 * What stands above the rim: a clear morning sky with slow fair-weather cloud,
 * and two forested ridges that recede into the haze upstream of the falls. The
 * ridges and the colour of the air behind them hold still, so they are painted
 * once into the still pictures; only the clouds are drawn anew.
 */
const VERTEX = 'varying vec3 vSky;varying vec4 vStill;uniform mat4 uStill;void main(){vSky=position;vec4 world=modelMatrix*vec4(position,1.);vStill=uStill*world;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}';
const AIR = /* glsl */ `
varying vec3 vSky;
varying vec4 vStill;
uniform vec3 uToSun;
uniform sampler2D tNoise;
vec3 air(vec3 d) {
  vec3 color = mix(vec3(0.62, 0.92, 1.18), vec3(0.07, 0.27, 0.78), pow(max(d.y, 0.0), 0.55));
  return color + vec3(0.5, 0.42, 0.28) * pow(max(dot(d, uToSun), 0.0), 6.0) * 0.5;
}
`;
const STILL = /* glsl */ `
${AIR}
// Ridge line height against azimuth, with a fringe of tree tops.
float ridge(float x, float scale, float seed) {
  float broad = texture2D(tNoise, vec2(x * scale, seed)).r, crowns = texture2D(tNoise, vec2(x * scale * 9.0, seed + 0.4)).b;
  return broad * 0.8 + crowns * 0.045;
}
void main() {
  vec3 d = normalize(vSky), color = air(d);
  float open = 1.0;
  float azimuth = atan(d.x, -d.z), elevation = d.y / max(length(d.xz), 1e-3);
  for (int i = 0; i < 2; i++) {
    float far = 1.0 - float(i);
    float line = mix(0.50, 0.585, far) + (ridge(azimuth, mix(0.42, 0.3, far), mix(0.37, 0.12, far)) - 0.5) * mix(0.42, 0.34, far);
    float body = smoothstep(0.004, -0.004, elevation - line);
    float canopy = texture2D(tNoise, vec2(azimuth * 5.0, elevation * 7.0) + far * 0.3).b;
    vec3 forest = mix(vec3(0.075, 0.135, 0.085), vec3(0.16, 0.23, 0.09), smoothstep(0.42, 0.66, canopy)) * 1.6;
    forest = mix(forest, vec3(0.52, 0.70, 0.84), mix(0.24, 0.52, far) + 0.2 * smoothstep(0.0, -0.35, elevation - line));
    color = mix(color, forest, body); open *= 1.0 - body;
  }
  // Alpha is how much open sky is left for cloud; stone keeps its distance there, always above one.
  gl_FragColor = vec4(color, open);
}
`;
const CLOUDS = /* glsl */ `
${AIR}
uniform sampler2D tStill;
uniform float uTime;
float clouds(vec2 q) {
  float a = texture2D(tNoise, q * 0.045).r, b = texture2D(tNoise, q * 0.13 + 0.31).g, c = texture2D(tNoise, q * 0.42 + 0.7).b;
  return a * 0.62 + b * 0.27 + c * 0.11;
}
void main() {
  vec3 d = normalize(vSky);
  vec2 q = d.xz / max(0.16, d.y + 0.08) + vec2(uTime * 0.0035, uTime * 0.0012);
  vec2 uv = vStill.xy / vStill.w * 0.5 + 0.5;
  vec4 still = textureLod(tStill, uv, 0.0);
  if (still.a > 1.001) {
    // The pixel's own texel shows the rim: take the sky beside it.
    ivec2 size = textureSize(tStill, 0), cell = ivec2(uv * vec2(size));
    still = vec4(air(d), 1.0);
    float best = 9.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 other = texelFetch(tStill, clamp(cell + ivec2(x, y), ivec2(0), size - 1), 0);
      float gap = float(x * x + y * y);
      if (other.a <= 1.001 && gap < best) { best = gap; still = other; }
    }
  }
  float density = clouds(q), lit = clouds(q + uToSun.xz * 0.22);
  float cover = smoothstep(0.52, 0.66, density) * smoothstep(0.02, 0.2, d.y);
  vec3 cloud = mix(vec3(0.66, 0.76, 0.86), vec3(2.05, 1.98, 1.85), clamp(0.72 + (density - lit) * 5.0 - (density - 0.55) * 1.6, 0.0, 1.0));
  gl_FragColor = vec4(still.rgb + (cloud - air(d)) * cover * 0.88 * still.a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createGorgeSky(time: { value: number }, toSun: THREE.Vector3, maps: GorgeMaps) {
  const dome = new THREE.SphereGeometry(110, 32, 20), sun = { value: toSun.clone() }, noise = { value: maps.noise };
  const paint = (name: string, layer: number, fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => {
    const mesh = new THREE.Mesh(dome, new THREE.ShaderMaterial({
      name, side: THREE.BackSide, depthWrite: false, vertexShader: VERTEX, fragmentShader, uniforms: { uToSun: sun, tNoise: noise, uStill: { value: new THREE.Matrix4() }, ...uniforms },
    }));
    mesh.name = name; mesh.layers.set(layer); mesh.frustumCulled = false; mesh.raycast = () => {};
    return mesh;
  };
  const clouds = (name: string, layer: number) => paint(name, layer, CLOUDS, { uTime: time, tStill: { value: null } });
  return { still: paint('still-sky', LAYERS.still, STILL, {}), view: clouds('gorge-sky', LAYERS.view), mirror: clouds('mirrored-sky', LAYERS.mirror) };
}
