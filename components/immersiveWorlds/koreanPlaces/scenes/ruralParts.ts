import * as THREE from 'three';
import { GLSL_NIGHT_SKY } from '../../shared/render/skyNight';
import { VOLUME_PRELUDE } from '../../shared/render/hdrPipeline';
import { applyFoliageShading, beforeMain, withNoise } from '../../shared/render/foliageShading';
import { seeded } from '../../shared/render/noise';
import { KP_NOISE } from './kit';

/*
 * Parts of the rural summer night (original, code-only): the farm road and
 * paddy layout shared by CPU placement and GPU shading, moonlit cloud deck,
 * flooded-paddy water, the rutted dirt farm road and the lit panes' spill,
 * earthen paddy ridges, young rice (and its mirrored twin in the water),
 * ridge weeds, a Korean farmhouse's materials and the ground and
 * forest-foot mist volume. Crown masses live in nightCanopy.ts.
 */

/* ---------------------------------------------------------------- layout */

/** Farm road centreline (x for a given z) and half width, metres. */
export const pathX = (z: number) => 2.8 * Math.exp(-(((z + 1) / 10) ** 2)) - 1.2 * Math.exp(-(((z + 13) / 5) ** 2)) + 5.5 * Math.exp(-(((z + 29) / 8) ** 2));
export const ROAD_HALF = 1.45;
export const PATH_GLSL = /* glsl */ `
float ruralPathX(float z) { return 2.8 * exp(-pow((z + 1.0) / 10.0, 2.0)) - 1.2 * exp(-pow((z + 13.0) / 5.0, 2.0)) + 5.5 * exp(-pow((z + 29.0) / 8.0, 2.0)); }
`;
/** The flooded paddies end at the village edge. */
export const PADDY_BACK = -37.5;
/** House yard (raised, dry). */
export const YARD = { x0: .5, x1: 15.5, z0: -38.5, z1: -22.5 };
/** Earthen ridges between paddies: [x0, z0, x1, z1]. Ends meet the road embankment. */
export const RIDGES: Array<[number, number, number, number]> = [
  // Left of the road: transverse (across the view) and longitudinal (receding) bunds.
  [-80, 1.2, -1, 1.2], [-80, -14.5, -1.5, -14.5], [-80, -29.5, -1, -29.5],
  [-12.5, 12, -12.5, PADDY_BACK], [-29, 12, -29, PADDY_BACK], [-50, 12, -50, PADDY_BACK],
  // Right of the road.
  [3.5, -5.2, 80, -5.2], [6.5, -19.5, 80, -19.5],
  [13.5, 12, 13.5, -19.5], [29, 12, 29, PADDY_BACK], [48, 12, 48, PADDY_BACK],
  [YARD.x1, -19.5, YARD.x1, PADDY_BACK],
];

/** Is a ground point inside a flooded paddy (not road, yard or ridge)? */
export function inPaddy(x: number, z: number, margin = 0) {
  if (z < PADDY_BACK + margin || z > 13) return false;
  if (Math.abs(x - pathX(z)) < ROAD_HALF + .95 + margin) return false;
  if (x > YARD.x0 - margin && x < YARD.x1 + margin && z > YARD.z0 - margin && z < YARD.z1 + margin) return false;
  for (const [x0, z0, x1, z1] of RIDGES) {
    const minX = Math.min(x0, x1), maxX = Math.max(x0, x1), minZ = Math.min(z0, z1), maxZ = Math.max(z0, z1);
    if (x > minX - .45 - margin && x < maxX + .45 + margin && z > minZ - .45 - margin && z < maxZ + .45 + margin) return false;
  }
  return true;
}

/* ------------------------------------------------------------- the sky */

/** Moonlit cloud deck, shared by the dome and the paddy reflections. Needs GLSL_NIGHT_SKY. */
export const GLSL_RURAL_CLOUDS = /* glsl */ `
uniform float uCloudTime;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
float ruralCloudField(vec2 q) {
  vec3 p = vec3(q * 0.27 + vec2(uCloudTime * 0.0012, uCloudTime * 0.0005), 0.37);
  float n = skyNoise(p) * 0.62 + skyNoise(p * 2.9 + vec3(0.31, 0.17, 0.53)) * 0.28 + texture(uSkyNoise, p * 7.3 + 0.7).b * 0.1;
  return n;
}
/** Plane coordinates of the deck along a view direction (gently curved toward the horizon). */
vec2 ruralCloudPlane(vec3 d) { return d.xz / (max(d.y, 0.0) + 0.075); }
float ruralCloudCoverage(vec3 d) {
  float cov = 0.535;
  // Broken stratocumulus banks low in the sky, thinner altocumulus overhead.
  cov -= 0.06 * (1.0 - smoothstep(0.04, 0.3, d.y));
  cov -= 0.045 * smoothstep(0.0, 0.7, d.x) * (1.0 - smoothstep(0.2, 0.55, d.y));
  cov += 0.05 * smoothstep(0.55, 0.9, d.y);
  // A small clear patch keeps the moon's disc readable; nearby cloud edges catch its light.
  float m = dot(d, uMoonDir);
  cov += 0.12 * smoothstep(0.992, 0.9985, m);
  vec3 bank = normalize(uMoonDir + vec3(0.16, -0.075, 0.03));
  cov -= 0.075 * smoothstep(0.955, 0.995, dot(d, bank));
  return cov;
}
float ruralCloudDensity(vec3 d) {
  vec2 q = ruralCloudPlane(d);
  float c = ruralCloudCoverage(d);
  return smoothstep(c, c + 0.17, ruralCloudField(q));
}
/** Colour and alpha of the cloud deck. lit=1 marches two samples toward the moon for self-shadow. */
vec4 ruralClouds(vec3 d, float lit) {
  if (d.y <= 0.0) return vec4(0.0);
  vec2 q = ruralCloudPlane(d);
  float c = ruralCloudCoverage(d);
  float n = ruralCloudField(q);
  float density = smoothstep(c, c + 0.17, n);
  if (density <= 0.001) return vec4(0.0);
  vec2 toMoon = normalize(uMoonDir.xz + 1e-4);
  float shadow = 0.0;
  if (lit > 0.5) {
    shadow = smoothstep(c, c + 0.2, ruralCloudField(q + toMoon * 0.55)) + 0.6 * smoothstep(c, c + 0.2, ruralCloudField(q + toMoon * 1.3));
  } else {
    shadow = density * 1.2;
  }
  float towardMoon = exp(-shadow * 1.9);
  float cosT = dot(d, uMoonDir);
  // Forward scattering lights the thin edges near the moon (silver lining); powder darkens thick cores.
  float g = 0.62;
  float phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cosT, 1.5) * 0.08;
  float thin = 1.0 - smoothstep(0.15, 0.9, density);
  float powder = 1.0 - exp(-density * 3.0);
  vec3 col = uCloudShade * (0.55 + 0.45 * smoothstep(0.0, 0.6, d.y)) * (0.75 + 0.25 * n);
  col += uCloudLit * towardMoon * (0.035 * powder + phase * (0.08 + 1.1 * thin * thin));
  float horizon = smoothstep(0.0, 0.07, d.y);
  return vec4(col, density * 0.94 * horizon);
}
`;

const CLOUD_DOME_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + position * 400.0, 1.0);
  clip.z = clip.w * 0.9999985;
  gl_Position = clip;
}`;

const CLOUD_DOME_FRAGMENT = /* glsl */ `
${GLSL_NIGHT_SKY}
${GLSL_RURAL_CLOUDS}
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec4 cloud = ruralClouds(d, 1.0);
  if (cloud.a <= 0.002) discard;
  gl_FragColor = vec4(cloud.rgb, cloud.a);
}`;

export function cloudUniforms() {
  return {
    uCloudTime: { value: 0 },
    uCloudLit: { value: new THREE.Vector3(.5, .56, .68) },
    uCloudShade: { value: new THREE.Vector3(.0095, .0135, .024) },
  };
}

/** Cloud deck dome drawn over the stars (alpha), on the far plane like the sky. */
export function createCloudDome(skyUniforms: Record<string, THREE.IUniform>, clouds: ReturnType<typeof cloudUniforms>) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 24, 0, Math.PI * 2, 0, Math.PI * .52), new THREE.ShaderMaterial({
    uniforms: { ...skyUniforms, ...clouds }, vertexShader: CLOUD_DOME_VERTEX, fragmentShader: CLOUD_DOME_FRAGMENT,
    side: THREE.BackSide, transparent: true, depthWrite: false,
  }));
  mesh.frustumCulled = false; mesh.renderOrder = -8; mesh.name = 'Moonlit cloud deck';
  return mesh;
}

/* ----------------------------------------------------------- paddy water */

export const SKYLINE_BINS = 512;
export const SKYLINE_MAX = .32;

const WATER_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const WATER_FRAGMENT = /* glsl */ `
precision highp float;
${KP_NOISE}
${GLSL_NIGHT_SKY}
${GLSL_RURAL_CLOUDS}
uniform float uTime;
uniform sampler2D uSkyline;
uniform vec3 uTreeline;
uniform vec3 uTreelineHaze;
uniform vec3 uLampPos[3];
uniform vec3 uLampColor[3];
uniform vec3 uMurk;
uniform vec3 uMistGlow;
uniform vec3 uFogColor;
uniform float uFog;
varying vec3 vWorld;
float ripple(vec2 p, float footprint) {
  // Wind ripples drift slowly; cat's-paw patches come and go.
  vec3 q = vec3(p * 0.55, uTime * 0.045);
  float gust = smoothstep(0.35, 0.7, texture(uSkyNoise, vec3(p * 0.012 + vec2(uTime * 0.004, 0.0), 0.71)).r);
  float n = (texture(uSkyNoise, q).g - 0.5) + (texture(uSkyNoise, q * 2.3 + vec3(0.0, 0.0, uTime * 0.03)).b - 0.5) * 0.5;
  return n * (0.25 + 0.75 * gust) / (1.0 + footprint * footprint * 9.0);
}
// Slow, sparse rings where a water strider or a drop disturbs the surface.
float rings(vec2 p) {
  float h = 0.0;
  vec2 cell = floor(p / 2.3);
  for (int k = 0; k < 4; k++) {
    vec2 c = cell + vec2(float(k / 2), float(k % 2));
    vec3 r = bwHash3(vec3(c, 3.0));
    float period = 5.0 + r.z * 6.0;
    float age = mod(uTime + r.x * period, period);
    vec2 o = (c + r.xy) * 2.3;
    float d = length(p - o);
    float front = age * 0.22;
    h += sin((d - front) * 34.0) * exp(-pow((d - front) / 0.05, 2.0)) * exp(-age * 0.7) * step(r.z, 0.55);
  }
  return h;
}
void main() {
  vec2 p = vWorld.xz;
  float footprint = max(length(dFdx(p)), length(dFdy(p)));
  float e = clamp(footprint * 0.7, 0.015, 0.5);
  float h0 = ripple(p, footprint) * 0.018 + rings(p) * 0.0012 / (1.0 + footprint * 30.0);
  float hx = ripple(p + vec2(e, 0.0), footprint) * 0.018 + rings(p + vec2(e, 0.0)) * 0.0012 / (1.0 + footprint * 30.0);
  float hz = ripple(p + vec2(0.0, e), footprint) * 0.018 + rings(p + vec2(0.0, e)) * 0.0012 / (1.0 + footprint * 30.0);
  vec3 n = normalize(vec3(-(hx - h0) / e, 1.0, -(hz - h0) / e));
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 R = reflect(-V, n);
  R.y = max(R.y, 0.002);
  float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  float pixelAngle = max(length(fwidth(R)), 1e-4);
  vec3 reflected = bwNightSkyBase(R) + bwMoon(R, pixelAngle * 2.5);
  vec4 cloud = ruralClouds(R, 0.0);
  reflected = mix(reflected, cloud.rgb, cloud.a);
  // Treeline, hills and the farmhouse mirrored from a skyline table (elevation by azimuth).
  float azimuth = atan(R.x, -R.z);
  vec4 skyline = texture(uSkyline, vec2(azimuth / 6.2831853 + 0.5, 0.5));
  float ridge = skyline.r * ${SKYLINE_MAX.toFixed(3)};
  float soften = 0.004 + pixelAngle * 1.5;
  float elevation = asin(clamp(R.y, 0.0, 1.0));
  float hill = 1.0 - smoothstep(ridge - soften, ridge + soften, elevation);
  vec3 hillColor = mix(uTreeline, uTreelineHaze, skyline.g) * (0.75 + 0.5 * smoothstep(0.0, ridge + 1e-3, elevation));
  reflected = mix(reflected, hillColor, hill);
  // The mist bank along the forest foot, mirrored as a pale band under the trees, brightest toward the moon.
  vec2 rFlat = normalize(R.xz + 1e-4), mFlat = normalize(uMoonDir.xz + 1e-4);
  float toward = pow(max(dot(rFlat, mFlat), 0.0), 3.0);
  reflected += uMistGlow * exp(-elevation / 0.018) * (0.35 + 0.65 * toward) * hill;
  // Warm windows and the yard lamp drawn out into streaks by the ripples.
  vec3 lamps = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec3 toLamp = uLampPos[i] - vWorld;
    float c = max(dot(R, normalize(toLamp)), 0.0);
    lamps += uLampColor[i] * (pow(c, 1800.0) * 1.6 + pow(c, 160.0) * 0.06);
  }
  float murkDepth = 0.6 + 0.4 * texture(uSkyNoise, vec3(p * 0.07, 0.21)).r;
  // The moon's glitter path from capillary ripples.
  vec3 q2 = vec3(p * 2.6, uTime * 0.3);
  vec2 cap = vec2(texture(uSkyNoise, q2).g - 0.5, texture(uSkyNoise, q2 + vec3(0.37, 0.11, 0.5)).g - 0.5) * 0.28 / (1.0 + footprint * footprint * 40.0);
  vec3 Rg = reflect(-V, normalize(n + vec3(cap.x, 0.0, cap.y)));
  float glint = pow(max(dot(Rg, uMoonDir), 0.0), 700.0) * 5.0 + pow(max(dot(Rg, uMoonDir), 0.0), 90.0) * 0.12;
  vec3 color = uMurk * murkDepth + (reflected + lamps) * fresnel + uMoonColor * 0.0035 * glint * (1.0 - hill) * fresnel * 4.0;
  float dist = length(cameraPosition - vWorld);
  color = mix(color, uFogColor, uFog * (1.0 - exp(-dist * 0.012)));
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createPaddyWaterMaterial(skyUniforms: Record<string, THREE.IUniform>, clouds: ReturnType<typeof cloudUniforms>, skyline: THREE.Texture, time: { value: number }) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...skyUniforms, ...clouds, uTime: time, uSkyline: { value: skyline },
      uTreeline: { value: new THREE.Vector3(.0022, .0032, .0036) }, uTreelineHaze: { value: new THREE.Vector3(.009, .013, .022) },
      uLampPos: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      uLampColor: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      uMurk: { value: new THREE.Vector3(.0016, .0021, .0016) },
      uMistGlow: { value: new THREE.Vector3(.008, .011, .017) },
      uFogColor: { value: new THREE.Vector3(.012, .018, .032) }, uFog: { value: 0 },
    },
    vertexShader: WATER_VERTEX,
    fragmentShader: WATER_FRAGMENT,
  });
}

/** A one-row texture of skyline elevation (r) and haze (g) by azimuth, seen from `eye`. */
export function skylineTexture(eye: THREE.Vector3, samples: Array<[number, number, number, number]>) {
  const elevation = new Float32Array(SKYLINE_BINS), haze = new Float32Array(SKYLINE_BINS);
  // samples: x, y, z (top point) and horizontal radius.
  for (const [x, y, z, radius] of samples) {
    const dx = x - eye.x, dz = z - eye.z, distance = Math.max(1, Math.hypot(dx, dz));
    const azimuth = Math.atan2(dx, -dz), spread = Math.atan2(radius, distance);
    const e = Math.atan2(y - eye.y, distance);
    const b0 = Math.floor(((azimuth - spread) / (Math.PI * 2) + .5) * SKYLINE_BINS), b1 = Math.ceil(((azimuth + spread) / (Math.PI * 2) + .5) * SKYLINE_BINS);
    for (let b = b0; b <= b1; b++) {
      const bin = ((b % SKYLINE_BINS) + SKYLINE_BINS) % SKYLINE_BINS;
      // Rounded crowns: lower toward the sides of each sample.
      const u = (((b + .5) / SKYLINE_BINS - .5) * Math.PI * 2 - azimuth) / Math.max(spread, 1e-4);
      const local = e - Math.atan2(y * .18 * u * u, distance);
      if (local > elevation[bin]) { elevation[bin] = local; haze[bin] = THREE.MathUtils.clamp((distance - 30) / 300, 0, 1); }
    }
  }
  const data = new Uint8Array(SKYLINE_BINS * 4);
  for (let i = 0; i < SKYLINE_BINS; i++) {
    data[i * 4] = Math.round(THREE.MathUtils.clamp(elevation[i] / SKYLINE_MAX, 0, 1) * 255);
    data[i * 4 + 1] = Math.round(haze[i] * 255);
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, SKYLINE_BINS, 1, THREE.RGBAFormat);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping; texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return { texture, elevation, haze };
}

/* ------------------------------------------------------------ surfaces */

/** Adds world position/normal varyings to a standard material and returns the patch helper. */
function worldPatch(material: THREE.MeshStandardMaterial, key: string, header: string, patch: (shader: THREE.WebGLProgramParametersWithUniforms) => void) {
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.vertexShader = beforeMain(shader.vertexShader, 'varying vec3 vRwWorld;\nvarying vec3 vRwNormal;').replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
{
  vec4 rwP = vec4(transformed, 1.0);
  vec3 rwN = objectNormal;
  #ifdef USE_INSTANCING
    rwP = instanceMatrix * rwP; rwN = mat3(instanceMatrix) * rwN;
  #endif
  vRwWorld = (modelMatrix * rwP).xyz;
  vRwNormal = normalize(mat3(modelMatrix) * rwN);
}`);
    shader.fragmentShader = beforeMain(shader.fragmentShader, `varying vec3 vRwWorld;\nvarying vec3 vRwNormal;\n${withNoise(shader.fragmentShader)}\n${header}`);
    patch(shader);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|kp-rural-${key}`;
  return material;
}

const bump = (fn: string, scale: string) => /* glsl */ `
{
  float bE = 0.006;
  float bH = ${fn}(vRwWorld);
  vec3 bG = vec3(${fn}(vRwWorld + vec3(bE, 0.0, 0.0)) - bH, ${fn}(vRwWorld + vec3(0.0, bE, 0.0)) - bH, ${fn}(vRwWorld + vec3(0.0, 0.0, bE)) - bH) / bE;
  bG *= ${scale};
  vec3 bV = (viewMatrix * vec4(bG, 0.0)).xyz;
  normal = normalize(normal - (bV - dot(bV, normal) * normal));
}`;

/** Lateral position of the wheel tracks, as a fraction of the road half width. */
export const RUT = .54;
/** Height of the dirt farm road above its base level at a lateral fraction (-1..1): a cambered crown,
 * two worn tyre ruts with soil pushed up beside them and a low grassy hump between them. */
export function roadProfile(lat: number, z: number) {
  const a = Math.abs(lat);
  const crown = .04 * (1 - lat * lat);
  const rut = .048 * Math.exp(-(((a - RUT) / .15) ** 2)) * (.75 + .25 * Math.sin(z * 1.3 + lat * 2.7) * Math.sin(z * .37));
  const berm = .014 * Math.exp(-(((a - RUT - .25) / .09) ** 2)) + .01 * Math.exp(-(((a - RUT + .24) / .08) ** 2));
  const hump = .018 * Math.exp(-((lat / .18) ** 2));
  return crown - rut + berm + hump;
}

/** Lit door and window panes as quads (four corners each), lighting the ground in front of them. */
export interface WindowSpill { corners: THREE.Vector3[]; color: THREE.Vector3 }
export const SPILL_RECTS = 3;
export function windowSpill(): WindowSpill {
  return { corners: Array.from({ length: SPILL_RECTS * 4 }, () => new THREE.Vector3(0, -100, 0)), color: new THREE.Vector3() };
}
/** Irradiance from each lit pane (exact form factor of a polygon light), added to the ground's light. */
const SPILL_GLSL = /* glsl */ `
uniform vec3 uSpillCorner[${SPILL_RECTS * 4}];
uniform vec3 uSpillColor;
float spillEdge(vec3 a, vec3 b, vec3 n) {
  float c = clamp(dot(a, b), -0.9999, 0.9999);
  return acos(c) * dot(n, normalize(cross(a, b)));
}
float spillRect(vec3 p, vec3 n, int k) {
  vec3 a = uSpillCorner[k], b = uSpillCorner[k + 1], c = uSpillCorner[k + 2], d = uSpillCorner[k + 3];
  vec3 facing = cross(b - a, d - a);
  if (dot(p - a, facing) <= 0.0) return 0.0;
  vec3 va = normalize(a - p), vb = normalize(b - p), vc = normalize(c - p), vd = normalize(d - p);
  return abs(spillEdge(va, vb, n) + spillEdge(vb, vc, n) + spillEdge(vc, vd, n) + spillEdge(vd, va, n)) / 6.2831853;
}
vec3 windowSpillLight(vec3 p, vec3 n) {
  if (dot(p - uSpillCorner[0], p - uSpillCorner[0]) > 400.0) return vec3(0.0);
  float e = 0.0;
  for (int k = 0; k < ${SPILL_RECTS}; k++) e += spillRect(p, n, k * 4);
  return uSpillColor * e;
}`;
function spillUniforms(shader: THREE.WebGLProgramParametersWithUniforms, spill: WindowSpill) {
  shader.uniforms.uSpillCorner = { value: spill.corners };
  shader.uniforms.uSpillColor = { value: spill.color };
}
const SPILL_APPLY = /* glsl */ `
totalEmissiveRadiance += diffuseColor.rgb * windowSpillLight(vRwWorld, normalize(vRwNormal));`;

/** Compacted dirt farm road: two tyre ruts polished and damp, gravel and pebbles on the crown, a grassy
 * hump between the tracks, edges breaking into the verge, puddles in the ruts that mirror the sky and lamps. */
export function createRoadMaterial(lamps: { positions: THREE.Vector3[]; colors: THREE.Vector3[] }, spill: WindowSpill) {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: .9, metalness: 0 });
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uRoadLamp = { value: lamps.positions };
    shader.uniforms.uRoadLampColor = { value: lamps.colors };
    spillUniforms(shader, spill);
  };
  return worldPatch(material, 'dirt-road-v1', `${PATH_GLSL}
${SPILL_GLSL}
uniform vec3 uRoadLamp[3];
uniform vec3 uRoadLampColor[3];
float roadLateral(vec3 p) { return (p.x - ruralPathX(p.z)) / ${ROAD_HALF.toFixed(3)}; }
float roadRut(float lat) { return exp(-pow((abs(lat) - ${RUT.toFixed(3)}) / 0.12, 2.0)); }
float roadPuddle(vec3 p, float rut) {
  float low = bwFbm3(vec3(p.x * 0.8, 0.0, p.z * 0.45) + 7.0) * 0.8 + bwNoise(vec3(p.xz * 2.1, 4.0).xzy) * 0.1;
  // Puddles stand only in the deeper stretches of the ruts, farther along the road.
  return smoothstep(0.27, 0.31, low + rut * 0.3 - 0.13) * smoothstep(0.35, 0.8, rut) * smoothstep(1.0, -3.0, p.z);
}
// Gravel: one pebble per small cell, only in some cells, faded before it can alias.
float roadGravel(vec3 p, out vec3 tone) {
  vec2 g = p.xz * 26.0;
  vec2 cell = floor(g), f = fract(g);
  vec3 h = bwHash3(vec3(cell, 5.0));
  vec2 o = 0.25 + h.xy * 0.5;
  float r = 0.18 + 0.22 * h.z;
  float d = length((f - o) * vec2(1.0, 0.8 + 0.4 * h.x));
  float aa = max(fwidth(d), 1e-4);
  tone = mix(vec3(0.2, 0.18, 0.155), vec3(0.34, 0.31, 0.27), h.y) * (0.75 + 0.4 * h.x);
  // Gravel gathers in drifts (thrown off the tracks), sparse elsewhere.
  float drift = smoothstep(-0.25, 0.45, bwNoise(vec3(p.xz * 1.3, 2.7)));
  return (1.0 - smoothstep(r - aa, r + aa, d)) * step(0.88 - 0.3 * drift, h.z);
}`, shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 rp = vRwWorld;
float rLat = roadLateral(rp);
float rA = abs(rLat);
float rRut = roadRut(rLat);
float rPix = length(fwidth(rp.xz)) * 26.0;
vec3 rPebbleTone;
float rPebble = roadGravel(rp, rPebbleTone) * (1.0 - smoothstep(0.35, 0.9, rPix)) * (1.0 - 0.75 * rRut);
// Packed earth: warm grey-brown, mottled by old repairs and dust, finer grit everywhere.
float rMottle = bwFbm3(rp * vec3(0.7, 1.0, 0.45) + 3.0);
vec3 dirt = mix(vec3(0.23, 0.19, 0.145), vec3(0.35, 0.295, 0.225), smoothstep(-0.45, 0.45, rMottle));
dirt *= 0.86 + 0.24 * bwValue(rp * 21.0) * (1.0 - smoothstep(0.4, 1.2, length(fwidth(rp.xz)) * 21.0));
// Ruts: compacted by tyres, darker and damp, with faint tread chevrons in the softer stretches.
float rTread = smoothstep(0.55, 0.95, sin((rp.z + abs(rLat - sign(rLat) * ${RUT.toFixed(3)}) * 2.2) * 28.0)) * (1.0 - smoothstep(0.2, 0.7, length(fwidth(rp.xz)) * 28.0));
float rSoft = smoothstep(-0.1, 0.4, bwNoise(vec3(rp.x * 0.4, 9.0, rp.z * 0.3)));
dirt = mix(dirt, dirt * vec3(0.58, 0.55, 0.52) * (1.0 - 0.12 * rTread * rSoft), rRut * 0.9);
dirt = mix(dirt, rPebbleTone, rPebble);
// The hump between the tracks and the edges are grassed over; the grass breaks up into the dirt.
float rHumpN = bwFbm3(vec3(rp.x * 2.6, 0.0, rp.z * 1.1) + 11.0);
float rHump = 1.0 - smoothstep(0.1, 0.28, rA + rHumpN * 0.12);
float rVerge = smoothstep(0.78, 0.98, rA + bwFbm3(vec3(rp.x * 1.8, 0.0, rp.z * 1.4) + 5.0) * 0.16);
vec3 rGrass = mix(vec3(0.05, 0.07, 0.03), vec3(0.09, 0.115, 0.05), bwValue(rp * 17.0));
dirt = mix(dirt, rGrass, max(rHump * 0.85, rVerge * 0.9));
float rDamp = smoothstep(0.0, 0.5, bwFbm3(rp * vec3(0.4, 1.0, 0.18) + 2.0)) * 0.4 + rVerge * 0.3;
float rPuddle = roadPuddle(rp, rRut) * (1.0 - rHump);
dirt *= 1.0 - rDamp * 0.25;
// Shallow muddy water: the mud shows through; the sheen comes from the reflection.
dirt = mix(dirt, dirt * 0.45, smoothstep(0.0, 1.0, rPuddle * 1.6) * 0.6);
dirt = mix(dirt, dirt * 0.5, rPuddle);
diffuseColor.rgb *= dirt;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(0.92, 0.6, rRut * (0.6 + 0.4 * rSoft)) - rDamp * 0.15;
roughnessFactor = mix(roughnessFactor, 0.85, rPebble);
roughnessFactor = mix(roughnessFactor, 0.97, max(rHump, rVerge));
roughnessFactor = mix(roughnessFactor, 0.04, rPuddle);`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
{
  // Dry dust is matte; the damp, tyre-polished tracks and puddles keep their sheen toward the moon.
  float specK = mix(0.3, 1.0, max(rPuddle, rRut * 0.75));
  material.specularColor *= specK; material.specularColorBlended *= specK; material.specularF90 *= specK;
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  // Puddles mirror the farmhouse windows and yard lamp as wavering streaks.
  vec3 rV = normalize(cameraPosition - vRwWorld);
  vec3 rR = reflect(-rV, vec3(0.0, 1.0, 0.0));
  float rF = 0.02 + 0.98 * pow(1.0 - max(rV.y, 0.0), 5.0);
  vec3 lampR = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float a2 = 2.0 * (1.0 - dot(rR, normalize(uRoadLamp[i] - vRwWorld)));
    lampR += uRoadLampColor[i] * (exp(-a2 / 0.00002) * 1.5 + exp(-a2 / 0.0008) * 0.012);
  }
  totalEmissiveRadiance += lampR * rF * rPuddle;
}
${SPILL_APPLY}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  // Grit, clods and pebble relief from screen derivatives (one evaluation of the field).
  float rH = (rPebble * 0.003 + bwNoise(vRwWorld * 31.0) * 0.0012 * (1.0 - smoothstep(0.5, 1.5, length(fwidth(vRwWorld.xz)) * 31.0)) + bwNoise(vRwWorld * 7.0) * 0.002) * (1.0 - rPuddle);
  vec3 rSx = dFdx(-vViewPosition), rSy = dFdy(-vViewPosition);
  vec3 rR1 = cross(rSy, normal), rR2 = cross(normal, rSx);
  float rDet = dot(rSx, rR1);
  vec3 rGrad = sign(rDet) * (dFdx(rH) * rR1 + dFdy(rH) * rR2);
  normal = normalize(abs(rDet) * normal - rGrad);
}`);
  });
}

/** Earth of the paddy ridges, road shoulders and the yard: wet mud near the water, grass and clover cover above. */
export function createEarthMaterial(key: string, o: { grass: number; mud?: number; packed?: number; spill?: WindowSpill }) {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: .9 });
  if (o.spill) {
    const spill = o.spill, previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => { previous.call(material, shader, renderer); spillUniforms(shader, spill); };
  }
  return worldPatch(material, `earth-${key}`, `
${o.spill ? SPILL_GLSL : ''}
float earthHeight(vec3 p) { return bwNoise(p * 9.0) * 0.5 + bwNoise(p * 27.0) * 0.3 + bwValue(p * 63.0) * 0.2; }`, shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 ep = vRwWorld;
float wetLine = 1.0 - smoothstep(0.02, ${(.14 + (o.mud ?? 0) * .1).toFixed(3)}, ep.y);
vec3 mud = mix(vec3(0.075, 0.06, 0.045), vec3(0.13, 0.105, 0.075), bwValue(ep * 7.0));
float cover = smoothstep(-0.3, 0.35, bwFbm3(ep * 1.3 + 3.0) + ${(o.grass - .5).toFixed(3)});
cover *= 1.0 - wetLine * 0.8;
vec3 grass = mix(vec3(0.07, 0.11, 0.035), vec3(0.13, 0.17, 0.06), bwValue(ep * 13.0)) * (0.8 + 0.4 * bwValue(ep * 41.0));
vec3 earth = mix(mud, grass, cover);
${o.packed ? `float packedPath = ${o.packed.toFixed(3)} * smoothstep(0.2, 0.6, bwFbm3(ep * 0.4)); earth = mix(earth, vec3(0.16, 0.14, 0.11) * (0.85 + 0.3 * bwValue(ep * 19.0)), packedPath);` : ''}
earth *= mix(1.0, 0.55, wetLine);
diffuseColor.rgb *= earth;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(0.92, 0.72, wetLine);`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
// Soil and turf are dull; only a faint sheen survives on the wet mud.
material.specularColor *= mix(0.3, 0.6, wetLine); material.specularColorBlended *= mix(0.3, 0.6, wetLine); material.specularF90 *= mix(0.3, 0.6, wetLine);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
${o.spill ? SPILL_APPLY : ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
${bump('earthHeight', '0.004')}`);
  });
}

/** The wooded hill's surface where crowns thin out: a lumpy, matte canopy rather than bare ground. */
export function createCanopySurfaceMaterial() {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1 });
  return worldPatch(material, 'canopy-surface', `
float canopyLumps(vec3 p) { return bwFbm3(p * 0.32) * 0.7 + bwNoise(p * 1.3) * 0.3; }`, shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float l = canopyLumps(vRwWorld);
  vec3 c = mix(vec3(0.016, 0.026, 0.016), vec3(0.04, 0.055, 0.03), smoothstep(-0.4, 0.5, l));
  diffuseColor.rgb *= c * (0.8 + 0.4 * bwValue(vRwWorld * 2.1));
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
${bump('canopyLumps', '0.6')}`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
material.specularColor *= 0.15; material.specularColorBlended *= 0.15; material.specularF90 *= 0.15;`);
  });
}

/** Plaster over the farmhouse block walls: chalky, rain-streaked from the eaves, grimy at the plinth. */
export function createRenderMaterial(color: THREE.ColorRepresentation, key: string, plinth: number) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: .88 });
  return worldPatch(material, `render-${key}`, `
float renderHeight(vec3 p) { return bwNoise(p * 14.0) * 0.4 + bwValue(p * 70.0) * 0.6; }`, shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 p = vRwWorld;
  float mottle = bwFbm3(p * 0.9 + 4.0);
  float streak = smoothstep(0.1, 0.6, bwFbm3(vec3(p.x * 4.0, p.y * 0.3, p.z * 4.0) + 9.0));
  float grime = 1.0 - smoothstep(0.0, 0.9, p.y - ${plinth.toFixed(3)});
  diffuseColor.rgb *= (0.9 + 0.16 * mottle) * (1.0 - 0.14 * streak) * (1.0 - 0.45 * grime);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.7, 0.78, 0.62), grime * smoothstep(0.0, 0.5, bwNoise(p * 3.0)) * 0.5);
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
${bump('renderHeight', '0.0025')}`);
  });
}

/** Grey cement roof tiles in courses running down the slope, with lichen and moonlit sheen on their crowns. */
export function createRoofTileMaterial(key: string, slope: THREE.Vector3) {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: .62, metalness: 0 });
  const s = slope.clone().normalize();
  return worldPatch(material, `tile-${key}`, `
const vec3 tileDown = vec3(${s.x.toFixed(4)}, ${s.y.toFixed(4)}, ${s.z.toFixed(4)});
vec2 tileUv(vec3 p) {
  vec3 across = normalize(cross(tileDown, vec3(0.0, 1.0, 0.0)));
  return vec2(dot(p, across), dot(p, tileDown));
}
float tileHeight(vec3 p) {
  vec2 uv = tileUv(p);
  float wave = sin(uv.x / 0.29 * 6.2831853);
  float course = fract(uv.y / 0.34);
  return wave * 0.5 + 0.5 - smoothstep(0.86, 1.0, course) * 0.9 + bwNoise(p * 30.0) * 0.08;
}`, shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 p = vRwWorld;
  vec2 uv = tileUv(p);
  vec2 cell = floor(vec2(uv.x / 0.29, uv.y / 0.34));
  vec3 h = bwHash3(vec3(cell, 13.0));
  float wave = sin(uv.x / 0.29 * 6.2831853) * 0.5 + 0.5;
  vec3 tile = mix(vec3(0.17, 0.19, 0.21), vec3(0.26, 0.28, 0.3), h.x) * (0.85 + 0.25 * wave);
  float lichen = smoothstep(0.45, 0.8, bwFbm3(p * 1.8 + h * 3.0)) * 0.5;
  tile = mix(tile, vec3(0.3, 0.32, 0.24), lichen);
  float gap = smoothstep(0.88, 1.0, fract(uv.y / 0.34));
  tile *= 1.0 - gap * 0.6;
  diffuseColor.rgb *= tile;
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  float bE = 0.01;
  float bH = tileHeight(vRwWorld);
  vec3 bG = vec3(tileHeight(vRwWorld + vec3(bE, 0.0, 0.0)) - bH, tileHeight(vRwWorld + vec3(0.0, bE, 0.0)) - bH, tileHeight(vRwWorld + vec3(0.0, 0.0, bE)) - bH) / bE;
  bG *= 0.03;
  vec3 bV = (viewMatrix * vec4(bG, 0.0)).xyz;
  normal = normalize(normal - (bV - dot(bV, normal) * normal));
}`);
  });
}

/** Weathered softwood (posts, boards, the 평상): grain along `axis`, greyed by sun and rain. */
export function createTimberMaterial(key: string, axis: 'x' | 'y' | 'z', color: THREE.ColorRepresentation) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: .82 });
  const across = axis === 'y' ? 'xz' : axis === 'x' ? 'yz' : 'xy';
  return worldPatch(material, `timber-${key}`, `
float timberGrain(vec3 p) { return bwNoise(vec3(p.${axis} * 1.4, p.${across} * 46.0)) * 0.6 + bwNoise(vec3(p.${axis} * 6.0, p.${across} * 140.0)) * 0.4; }`, shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float g = timberGrain(vRwWorld);
  float weather = bwFbm3(vRwWorld * 0.8);
  diffuseColor.rgb *= (0.8 + 0.3 * g) * (0.85 + 0.25 * weather);
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
${bump('timberGrain', '0.0015')}`);
  });
}

/* ---------------------------------------------------------- vegetation */

type Push = (x: number, y: number, z: number, c: THREE.Color) => number;
function builder() {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [], normals: number[] = [];
  const push: Push = (x, y, z, c) => { positions.push(x, y, z); colors.push(c.r, c.g, c.b); return positions.length / 3 - 1; };
  return {
    positions, colors, indices, normals, push,
    geometry(computeNormals = true) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      if (normals.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      g.setIndex(indices);
      if (computeNormals && !normals.length) g.computeVertexNormals();
      return g;
    },
  };
}

/** A hill of young transplanted rice: arching leaf blades from one base. Object y spans 0..~0.36. */
export function riceHill(seed: number, blades: number, segments: number, height: number) {
  const random = seeded(seed);
  const b = builder();
  const base = new THREE.Color('#3f5a20'), tip = new THREE.Color('#a6bf5c');
  for (let k = 0; k < blades; k++) {
    const a = k * 2.39996 + random() * .6;
    const h = height * (.62 + random() * .45);
    const lean = .12 + random() * .38;
    const w0 = .007 + random() * .004;
    const dx = Math.cos(a), dz = Math.sin(a);
    const ox = (random() - .5) * .025, oz = (random() - .5) * .025;
    const row: number[] = [];
    for (let j = 0; j <= segments; j++) {
      const t = j / segments;
      // The blade rises, then arches outward and down toward its tip.
      const out = Math.sin(lean) * h * Math.pow(t, 1.6) * 1.2;
      const y = h * (t - .32 * lean * t * t * t);
      const w = j === segments ? 0 : w0 * (1 - .75 * t);
      const c = base.clone().lerp(tip, Math.pow(t, 1.3) * (.7 + random() * .3));
      const cx = ox + dx * out, cz = oz + dz * out;
      row.push(b.push(cx - dz * w, y, cz + dx * w, c), b.push(cx + dz * w, y, cz - dx * w, c));
    }
    for (let j = 0; j < segments; j++) {
      const i0 = row[j * 2], i1 = row[j * 2 + 1], i2 = row[j * 2 + 2], i3 = row[j * 2 + 3];
      if (j === segments - 1) b.indices.push(i0, i1, i2); else b.indices.push(i0, i1, i3, i0, i3, i2);
    }
  }
  return b.geometry();
}

/** Blade colours: [hue, hue range, saturation, saturation range, lightness, lightness range] and the base colour. */
export interface GrassPalette { tip: [number, number, number, number, number, number]; base: string }
/** Muted moonlit grass for the rural night: less saturated, darker tips. */
export const NIGHT_GRASS: GrassPalette = { tip: [.19, .06, .24, .12, .19, .1], base: '#26361a' };
/** Ridge and shoulder grass: a clump of narrow blades. */
export function grassClump(seed: number, blades: number, height: number, palette: GrassPalette = { tip: [.2, .07, .4, .2, .32, .18], base: '#33471c' }) {
  const random = seeded(seed);
  const b = builder();
  const [h0, hr, s0, sr, l0, lr] = palette.tip;
  for (let k = 0; k < blades; k++) {
    const a = random() * Math.PI * 2, r = random() * .07, h = height * (.5 + random() * .6), lean = .1 + random() * .5;
    const dx = Math.cos(a), dz = Math.sin(a), w = .007 + random() * .006;
    const c0 = new THREE.Color(palette.base), c1 = new THREE.Color().setHSL(h0 + random() * hr, s0 + random() * sr, l0 + random() * lr);
    const x0 = Math.cos(a) * r, z0 = Math.sin(a) * r;
    const m = [b.push(x0 - dz * w, 0, z0 + dx * w, c0), b.push(x0 + dz * w, 0, z0 - dx * w, c0)];
    const mx = x0 + dx * lean * h * .35, mz = z0 + dz * lean * h * .35;
    m.push(b.push(mx - dz * w * .6, h * .55, mz + dx * w * .6, c0.clone().lerp(c1, .6)), b.push(mx + dz * w * .6, h * .55, mz - dx * w * .6, c0.clone().lerp(c1, .6)));
    const tx = x0 + dx * lean * h, tz = z0 + dz * lean * h;
    m.push(b.push(tx, h * (1 - lean * .25), tz, c1));
    b.indices.push(m[0], m[1], m[3], m[0], m[3], m[2], m[2], m[3], m[4]);
  }
  return b.geometry();
}

/** A low rosette of oval leaves (plantain, shepherd's purse) hugging the bank. */
export function rosette(seed: number) {
  const random = seeded(seed);
  const b = builder();
  const leaves = 6 + Math.floor(random() * 4);
  for (let k = 0; k < leaves; k++) {
    const a = k / leaves * Math.PI * 2 + random() * .4, l = .1 + random() * .08, w = l * (.3 + random() * .15), lift = .02 + random() * .05;
    const dx = Math.cos(a), dz = Math.sin(a);
    const c = new THREE.Color().setHSL(.22 + random() * .06, .3 + random() * .15, .13 + random() * .08);
    const tip = c.clone().multiplyScalar(1.25);
    const i0 = b.push(0, .005, 0, c);
    const i1 = b.push(dx * l * .45 - dz * w, lift * .7, dz * l * .45 + dx * w, c), i2 = b.push(dx * l * .45 + dz * w, lift * .7, dz * l * .45 - dx * w, c);
    const i3 = b.push(dx * l, lift, dz * l, tip);
    const i4 = b.push(dx * l * .45, lift * .9, dz * l * .45, c);
    b.indices.push(i0, i4, i1, i0, i2, i4, i1, i4, i3, i4, i2, i3);
  }
  return b.geometry();
}

/** Daisy fleabane (개망초): wiry branching stems with small white ray flowers, common on paddy ridges in early summer. */
export function fleabane(seed: number) {
  const random = seeded(seed);
  const b = builder();
  const stem = new THREE.Color('#3c5524'), ray = new THREE.Color('#cfd2d6'), disc = new THREE.Color('#c9ad3c');
  const h = .45 + random() * .35;
  const ribbon = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number) => {
    const i = b.push(ax - w, ay, az, stem), j = b.push(ax + w, ay, az, stem), k = b.push(bx + w * .6, by, bz, stem), l = b.push(bx - w * .6, by, bz, stem);
    b.indices.push(i, j, k, i, k, l);
    const m = b.push(ax, ay, az - w, stem), n = b.push(ax, ay, az + w, stem), o = b.push(bx, by, bz + w * .6, stem), p = b.push(bx, by, bz - w * .6, stem);
    b.indices.push(m, n, o, m, o, p);
  };
  const top = [(random() - .5) * .06, h, (random() - .5) * .06];
  ribbon(0, 0, 0, top[0], top[1], top[2], .004);
  const heads = 7 + Math.floor(random() * 7);
  for (let k = 0; k < heads; k++) {
    const a = random() * Math.PI * 2, reach = .03 + random() * .11, lift = .02 + random() * .07;
    const sx = top[0] * .8, sy = h * (.72 + random() * .2), sz = top[2] * .8;
    const fx = sx + Math.cos(a) * reach, fy = sy + lift, fz = sz + Math.sin(a) * reach;
    ribbon(sx, sy, sz, fx, fy, fz, .0025);
    // A flat flower head facing up: white ray florets around a yellow disc.
    const r = .0055 + random() * .0025, centre = b.push(fx, fy + .002, fz, disc);
    const ring: number[] = [];
    for (let i = 0; i < 8; i++) { const t = i / 8 * Math.PI * 2; ring.push(b.push(fx + Math.cos(t) * r * .45, fy + .0015, fz + Math.sin(t) * r * .45, disc)); }
    for (let i = 0; i < 8; i++) b.indices.push(centre, ring[(i + 1) % 8], ring[i]);
    const outer: number[] = [];
    for (let i = 0; i < 12; i++) { const t = i / 12 * Math.PI * 2; outer.push(b.push(fx + Math.cos(t) * r * 1.9, fy - .001, fz + Math.sin(t) * r * 1.9, ray)); }
    const inner: number[] = [];
    for (let i = 0; i < 12; i++) { const t = i / 12 * Math.PI * 2; inner.push(b.push(fx + Math.cos(t) * r * .45, fy + .001, fz + Math.sin(t) * r * .45, ray)); }
    for (let i = 0; i < 12; i++) { const n = (i + 1) % 12; b.indices.push(inner[i], inner[n], outer[n], inner[i], outer[n], outer[i]); }
  }
  const g = b.geometry(false);
  // Flowers face the sky: an upward normal everywhere reads as soft petals rather than ribbons.
  const normals = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < normals.length; i += 3) { normals[i + 1] = 1; }
  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return g;
}

/** Foliage-lit, wind-swayed vertex-coloured plant material with an optional local touch bend. */
export function plantMaterial(key: string, time: { value: number }, o: { height: number; sway: number; flutter?: number; translucency?: THREE.ColorRepresentation; transmit?: number; roughness?: number; touch?: { value: THREE.Vector3 }; mirror?: boolean }) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: o.roughness ?? .55 });
  if (o.touch) {
    const touch = o.touch;
    material.onBeforeCompile = shader => {
      shader.uniforms.uRuralTouch = touch;
      shader.vertexShader = beforeMain(shader.vertexShader, 'uniform vec3 uRuralTouch;').replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec3 root = vec3(instanceMatrix[3]);
  vec2 away = root.xz - uRuralTouch.xy;
  float bend = exp(-dot(away, away) * 0.9) * uRuralTouch.z;
  float h = max(position.y, 0.0) / ${o.height.toFixed(3)};
  vec2 dir = normalize(away + vec2(0.001, 0.0));
  vec3 push = mat3(inverse(mat3(instanceMatrix))) * vec3(dir.x, -0.35, dir.y);
  transformed += push * bend * h * h * ${(o.height * .45).toFixed(3)};
}
#endif`);
    };
  }
  const shaded = applyFoliageShading(material, {
    key: `rural-${key}`,
    wind: { time, mode: 'height', height: o.height, sway: o.sway, flutter: o.flutter ?? o.sway * .3, direction: [1, -.35], speed: .8 },
    translucency: { tint: o.translucency ?? '#cde68a', back: .2 * (o.transmit ?? 1), forward: .3 * (o.transmit ?? 1) },
  });
  if (o.mirror) {
    // The plants' reflection in still paddy water: the same blades mirrored below the surface, wavering
    // with the ripples and dimmed by the water's Fresnel reflectance. Drawn right after the water, before
    // everything that stands in front of it, so it needs no depth test.
    const foliage = shaded.onBeforeCompile;
    shaded.onBeforeCompile = (shader, renderer) => {
      foliage.call(shaded, shader, renderer);
      shader.vertexShader = shader.vertexShader.replace('vBwWorld = bwWorldPos.xyz;', `bwWorldPos.y = -bwWorldPos.y;
bwWorldPos.x += sin(bwWorldPos.z * 3.1 + uBwTime * 0.7) * 0.012 * -bwWorldPos.y;
vBwWorld = bwWorldPos.xyz;`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `{
  vec3 mV = normalize(cameraPosition - vBwWorld);
  float mF = 0.02 + 0.98 * pow(1.0 - clamp(mV.y, 0.0, 1.0), 5.0);
  outgoingLight *= mF * 0.85;
}
#include <opaque_fragment>`);
    };
    const base = shaded.customProgramCacheKey.bind(shaded);
    shaded.customProgramCacheKey = () => `${base()}|kp-paddy-mirror`;
    shaded.depthTest = false; shaded.depthWrite = false;
  }
  return shaded;
}

/** Turns each 3x3 leaf card of a treeGeometry crown partly toward a fixed eye (impostor-like), keeping its centre and normals. */
export function faceCards(geometry: THREE.BufferGeometry, eye: THREE.Vector3, amount: number) {
  const position = geometry.attributes.position as THREE.BufferAttribute;
  const centre = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), v = new THREE.Vector3(), offset = new THREE.Vector3();
  const q = new THREE.Quaternion(), identity = new THREE.Quaternion();
  for (let start = 0; start + 9 <= position.count; start += 9) {
    centre.fromBufferAttribute(position, start + 4);
    a.fromBufferAttribute(position, start); b.fromBufferAttribute(position, start + 2); c.fromBufferAttribute(position, start + 6);
    n.crossVectors(b.sub(a), c.sub(a)).normalize();
    v.copy(eye).sub(centre).normalize();
    if (n.dot(v) < 0) n.negate();
    q.setFromUnitVectors(n, v); q.copy(identity.clone().slerp(q, amount));
    for (let i = start; i < start + 9; i++) {
      offset.fromBufferAttribute(position, i).sub(centre).applyQuaternion(q).add(centre);
      position.setXYZ(i, offset.x, offset.y, offset.z);
    }
  }
  position.needsUpdate = true;
  return geometry;
}

/* ---------------------------------------------------------------- mist */

export const RURAL_VOLUME_FRAGMENT = /* glsl */ `
${VOLUME_PRELUDE}
${KP_NOISE}
${PATH_GLSL}
uniform vec3 uMoonDir;
uniform vec3 uMoonColor;
uniform vec3 uAmbient;
uniform vec3 uLamp;
uniform vec3 uLampColor;
uniform float uHaze;
uniform float uMist;
uniform float uFootMist;
void main() {
  vec3 ro, rd; float surface;
  bwSceneRay(vUv, ro, rd, surface);
  // Sky pixels stop at 160 m: the dome already carries the distant glow, and silhouettes keep clean edges.
  float maxT = min(surface, 160.0);
  float cosT = dot(rd, uMoonDir);
  float phase = (0.4 * bwPhase(cosT, 0.5) + 0.6 * bwPhase(cosT, 0.05)) * 12.5663706;
  float jitter = bwIgn(gl_FragCoord.xy);
  const int STEPS = 22;
  vec3 scatter = vec3(0.0);
  float T = 1.0;
  for (int i = 0; i < STEPS; i++) {
    float s = (float(i) + jitter) / float(STEPS);
    float t = maxT * s * s;
    float dt = maxT * 2.0 * max(s, 0.5 / float(STEPS)) / float(STEPS);
    vec3 p = ro + rd * t;
    float haze = uHaze * exp(-max(p.y, 0.0) / 26.0);
    // Thin ground mist lies over the flooded paddies, drifting slowly, thinner over the road.
    vec3 mq = p * vec3(0.075, 0.5, 0.11) + vec3(uTime * 0.018, 0.0, uTime * 0.007);
    float drift = smoothstep(0.52, 0.85, bwValue(mq) * 0.65 + bwValue(mq * 2.3 + 4.1) * 0.35);
    float paddy = smoothstep(-37.0, -33.0, p.z) * smoothstep(0.8, 2.6, abs(p.x - ruralPathX(p.z)));
    float mist = uMist * exp(-max(p.y, 0.0) / 0.4) * drift * paddy * smoothstep(3.0, 12.0, t);
    // A mist bank lies along the forest foot, separating the trunks from the paddies in front.
    float footGround = 0.3 + max(0.0, -p.z - 44.0) * 0.16;
    float footBand = smoothstep(-37.5, -42.0, p.z) * (1.0 - smoothstep(-54.0, -64.0, p.z));
    vec3 fq = p * vec3(0.055, 0.35, 0.09) + vec3(uTime * 0.014, 0.0, uTime * 0.005);
    float footDrift = 0.4 + 0.6 * smoothstep(0.3, 0.78, bwValue(fq) * 0.6 + bwValue(fq * 2.1 + 3.7) * 0.4);
    float foot = uFootMist * exp(-max(p.y - footGround, 0.0) / 1.5) * footBand * footDrift;
    float density = haze + mist + foot;
    vec3 toLamp = uLamp - p;
    vec3 lamp = uLampColor / (1.0 + dot(toLamp, toLamp) * 0.9);
    vec3 radiance = (uMoonColor * phase + uAmbient + lamp) * density;
    float stepT = exp(-density * dt);
    scatter += T * radiance * (1.0 - stepT) / max(density, 1e-6);
    T *= stepT;
  }
  gl_FragColor = vec4(scatter, T);
}`;
