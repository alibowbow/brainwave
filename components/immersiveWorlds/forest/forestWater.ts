import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { seeded } from '../shared/render/noise';
import { applyForestSurface, GLSL_CANOPY_LIGHT, WATER_LEVEL, type ForestLightUniforms } from './forestLight';
import { GLSL_GROUND, STREAM, streamSurface, streamX } from './forestMath';

/*
 * Living water. The pool is a planar reflection kept crisp, Fresnel-weighted
 * against what lies below; a brook runs down the valley floor, riffles around
 * the stones in its bed and spills over a stone lip into the pool. Its current
 * spreads across the pool, carrying ripples, a little foam and a dust film.
 * Ripple normals come from gradient noise advected along the flow in two
 * cross-faded phases (the pattern travels without stretching). Wherever a
 * canopy gap lets the sun onto the water, the moving facets sparkle.
 */

/** Stones in the brook that break its surface: (x, z, radius). The stone mesh and the water's wakes share it. */
export function brookStones(): Array<[number, number, number]> {
  const random = seeded(4471);
  const stones: Array<[number, number, number]> = [];
  // The lip: a row of stones the brook pours between into the pool.
  for (const [offset, size] of [[-0.46, 0.17], [-0.2, 0.13], [0.1, 0.19], [0.38, 0.14], [0.6, 0.16]] as const) {
    const z = STREAM.lip - 0.02 + (random() - 0.5) * 0.1;
    stones.push([streamX(z) + offset, z, size]);
  }
  // Scattered riffle stones up the bed.
  for (let i = 0; i < 11; i++) {
    const z = -4.4 - i * 1.05 - random() * 0.6;
    stones.push([streamX(z) + (random() - 0.5) * 0.62, z, 0.09 + random() * 0.11]);
  }
  return stones;
}

const GLSL_WATER_NOISE = /* glsl */ `
vec2 fwHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy) * 2.0 - 1.0;
}
/** 2D gradient noise with its analytic derivatives: (value, d/dx, d/dy). */
vec3 fwNoised(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = fwHash(i), gb = fwHash(i + vec2(1.0, 0.0)), gc = fwHash(i + vec2(0.0, 1.0)), gd = fwHash(i + vec2(1.0, 1.0));
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0)), vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));
  float k = va - vb - vc + vd;
  float v = va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * k;
  vec2 d = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) + du * (u.yx * k + vec2(vb, vc) - va);
  return vec3(v, d);
}
/** Two octaves; derivatives in noise space. */
vec3 fwOctaves(vec2 p) {
  vec3 b = fwNoised(p * 2.13 + 7.1);
  return fwNoised(p) + vec3(0.5 * b.x, b.yz * 1.065);
}
/**
 * Ripples carried by a current: two phases of the same noise, each advected
 * for one cycle, cross-faded so neither is seen stretched. Returns
 * (height, slope x, slope z) with slopes per metre for a unit amplitude.
 */
vec3 fwFlow(vec2 p, vec2 vel, float t, float freq) {
  float ph0 = fract(t * 0.3), ph1 = fract(t * 0.3 + 0.5);
  float w0 = 1.0 - abs(2.0 * ph0 - 1.0);
  vec3 a = fwOctaves((p - vel * ph0 * 3.333) * freq + vec2(0.0, 0.0));
  vec3 b = fwOctaves((p - vel * ph1 * 3.333) * freq + vec2(13.7, 4.1));
  vec3 r = a * w0 + b * (1.0 - w0);
  // Cross-fading two uncorrelated fields lowers contrast mid-way; restore it.
  r *= inversesqrt(w0 * w0 + (1.0 - w0) * (1.0 - w0));
  return vec3(r.x, r.yz * freq);
}
`;

/** Ambient and sun light shared by foam and film (they scatter, they do not mirror). */
const GLSL_WATER_SCATTER = /* glsl */ `
vec3 fwScatter(vec3 n, float lit) {
  return vec3(0.12, 0.14, 0.1) + uSunRadiance * lit * (max(dot(n, uForestSun), 0.0) * 0.8 + 0.12);
}
`;

const POOL_FRAGMENT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float time;
uniform vec3 ripple;
uniform vec3 uSunRadiance;
uniform vec2 uInlet;
varying vec4 vReflection;
varying vec3 vWorld;
${GLSL_GROUND}
${GLSL_CANOPY_LIGHT}
${GLSL_WATER_NOISE}
${GLSL_WATER_SCATTER}
// Gentle wavelets: a few directional trains, each with an analytic gradient.
vec2 waveGradient(vec2 p, float t) {
  vec2 g = vec2(0.0);
  const int N = 7;
  for (int i = 0; i < N; i++) {
    float fi = float(i);
    float angle = fi * 2.39996 + 0.4;
    vec2 k = vec2(cos(angle), sin(angle)) * (7.0 + fi * 4.3);
    float amplitude = 0.0009 / (1.0 + fi * 0.45);
    float w = sqrt(9.81 * length(k)) * 0.22;
    g += k * amplitude * cos(dot(k, p) - w * t + fi * 1.7);
  }
  return g;
}
void main() {
  vec2 p = vWorld.xz;
  vec2 g = waveGradient(p, time);
  // The brook's current fans out from the lip and slows across the pool,
  // curling gently toward the outflow on the right.
  vec2 fromInlet = p - uInlet;
  float di = length(fromInlet);
  vec2 dir = fromInlet / max(di, 1e-3);
  float reach = exp(-di * 0.6);
  vec2 vel = dir * (0.2 * reach + 0.025) + vec2(-dir.y, dir.x) * 0.02;
  vec3 current = fwFlow(p, vel, time, 2.4);
  g += current.yz * (0.0035 + 0.02 * reach);
  // Rings spreading from where the riffle lands.
  float rings = cos(di * 24.0 - time * 2.1 + current.x * 1.5) * exp(-di * 1.5);
  g += dir * rings * 0.022;
  // A touch sends one slow ring across the pool.
  float age = time - ripple.z;
  vec2 rd = p - ripple.xy;
  float dist = length(rd);
  float front = dist - age * 0.42;
  float ring = cos(front * 24.0) * exp(-front * front * 7.0) * exp(-age * 0.75) * step(0.0, age);
  g += rd / max(dist, 1e-3) * ring * 0.06;
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 toEye = cameraPosition - vWorld;
  float eyeDistance = length(toEye);
  vec3 v = toEye / eyeDistance;
  float cosV = max(dot(n, v), 0.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  // Reflection: distortion grows with the wavelet slope, shrinks with distance.
  vec2 uv = vReflection.xy / vReflection.w + g * (0.35 / (1.0 + eyeDistance * 0.3));
  vec3 reflected = texture2D(tDiffuse, uv).rgb;
  // Refracted path length through the water column decides what of the bed shows.
  float depth = max(${WATER_LEVEL.toFixed(3)} - forestGroundHeight(p), 0.0);
  float cosT = sqrt(max(1.0 - (1.0 - cosV * cosV) / 1.777, 0.04));
  float transmit = exp(-depth / cosT * 1.25);
  float lit = forestCanopyLight(vec3(p.x, ${WATER_LEVEL.toFixed(3)}, p.y));
  // Suspended tannin and silt scatter a little light back up, warmer in the sun.
  vec3 body = vec3(0.012, 0.016, 0.008) + uSunRadiance * vec3(0.016, 0.014, 0.007) * lit;
  // A faint film of pollen and dust drifts on the slow water and breaks the mirror.
  vec3 film = fwFlow(p * 0.9 + 3.0, vel * 0.6, time * 0.7 + 0.4, 0.55);
  float filmMask = smoothstep(0.05, 0.6, film.x) * (1.0 - reach) * 0.55;
  float alpha = fresnel + (1.0 - fresnel) * (1.0 - transmit);
  vec3 color = reflected * fresnel * (1.0 - 0.35 * filmMask) + body * (1.0 - fresnel) * (1.0 - transmit);
  color += fwScatter(vec3(0.0, 1.0, 0.0), lit) * 0.035 * filmMask;
  alpha = max(alpha, 0.04 * filmMask);
  // Sun glitter on sunlit water: every moving facet that tilts the sun to the eye flashes.
  vec3 h = normalize(v + uForestSun);
  float nh = max(dot(n, h), 0.0);
  float spec = pow(nh, 1400.0) * 160.0 + pow(nh, 160.0) * 0.25;
  color += uSunRadiance * spec * lit * fresnel * 4.0;
  // Foam carried in from the riffle: streaks that thin out as they spread.
  vec3 froth = fwFlow(p, vel, time + 1.7, 6.5);
  float foam = smoothstep(0.62, 0.95, froth.x * 0.5 + 0.5 + reach * 0.75 - 0.32) * smoothstep(0.08, 0.5, reach);
  color = mix(color, fwScatter(n, lit) * 0.62, foam * 0.85);
  alpha = mix(alpha, 1.0, foam * 0.85);
  // Feather the edge against the bank so the waterline reads as wet mud.
  float edge = smoothstep(0.0, 0.03, depth);
  gl_FragColor = vec4(color * edge, alpha * edge);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const BROOK_VERTEX = /* glsl */ `
uniform mat4 textureMatrix;
varying vec4 vReflection;
varying vec3 vWorld;
void main() {
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  // The pool's reflection texture maps the pool plane's local frame (rotated -90 degrees about x).
  vReflection = textureMatrix * vec4(vWorld.x, -vWorld.z, vWorld.y - ${WATER_LEVEL.toFixed(3)}, 1.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const brookFragment = (stones: number) => /* glsl */ `
uniform sampler2D tDiffuse;
uniform float time;
uniform vec3 uSunRadiance;
uniform vec3 uStones[${stones}];
varying vec4 vReflection;
varying vec3 vWorld;
${GLSL_GROUND}
${GLSL_CANOPY_LIGHT}
${GLSL_WATER_NOISE}
${GLSL_WATER_SCATTER}
void main() {
  vec2 p = vWorld.xz;
  float z = p.y;
  float slopeX = 0.595 * cos((z + 4.0) * 0.7);
  float stretch = inversesqrt(1.0 + slopeX * slopeX);
  vec2 down = vec2(slopeX, 1.0) * stretch;
  float across = (p.x - forestStreamX(z)) * stretch;
  float u = clamp(across / 0.5, -1.0, 1.0);
  // Surface fall per metre: gentle in the bed, steep over the lip.
  float fall = (forestStreamSurface(z - 0.05) - forestStreamSurface(z + 0.05)) * 10.0;
  float lip = smoothstep(0.08, 0.3, fall);
  float speed = (0.3 + fall * 1.6) * (1.0 - 0.55 * u * u);
  vec2 vel = down * speed;
  float eyeDistance0 = length(cameraPosition - vWorld);
  // Stones: a white collar where water piles against them, a wake behind.
  float collar = 0.0, wake = 0.0;
  vec2 wakeSlope = vec2(0.0);
  for (int i = 0; i < ${stones}; i++) {
    vec3 s = uStones[i];
    vec2 d = p - s.xy;
    float a = dot(d, down), c = d.x * down.y - d.y * down.x;
    float r = s.z;
    float len = length(d);
    collar += exp(-pow((len - r * 0.95) / (r * 0.32), 2.0)) * (0.6 + 0.4 * smoothstep(r, -r, a));
    float spread = r * (0.8 + max(a, 0.0) * 0.55);
    float w = exp(-c * c / (spread * spread)) * (a > 0.0 ? exp(-a / (r * 7.0)) : exp(-a * a / (r * r * 0.5)));
    wake += w;
    // Standing V-waves trail from each stone.
    float vee = abs(c) - max(a, 0.0) * 0.45;
    wakeSlope += vec2(-down.y, down.x) * sign(c) * cos(vee * 34.0) * w * 0.9;
  }
  collar = min(collar, 1.0); wake = min(wake, 1.0);
  // Riffle bars: shallow gravel across the bed where the surface stands in fixed ripples.
  float bar = smoothstep(0.55, 0.9, 0.5 + 0.5 * sin(z * 1.7 + 0.6) * cos(z * 0.63));
  vec3 f1 = fwFlow(p, vel, time, 3.4);
  vec3 f2 = fwFlow(p + 11.0, vel * 1.15, time + 0.37, 9.5);
  float rough = (0.016 + 0.07 * lip + 0.05 * wake + 0.03 * bar) * mix(1.0, 0.55, smoothstep(6.0, 16.0, eyeDistance0));
  vec2 g = f1.yz * rough + f2.yz * rough * 0.4;
  g += wakeSlope * 0.06;
  g += down * cos(dot(p, down) * 16.0 + abs(across) * 9.0 + sin(time * 0.6) * 0.5) * 0.05 * bar;
  // The bed's own slope tilts the surface toward the pool.
  g += vec2(0.0, -fall);
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 toEye = cameraPosition - vWorld;
  float eyeDistance = length(toEye);
  vec3 v = toEye / eyeDistance;
  float cosV = max(dot(n, v), 0.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  vec2 uv = vReflection.xy / vReflection.w + (g - vec2(0.0, -fall)) * (0.3 / (1.0 + eyeDistance * 0.25));
  vec3 reflected = texture2D(tDiffuse, uv).rgb;
  // Above the pool level the planar mirror would show the brook its own banks,
  // so further up the brook reflects the forest analytically: bright haze toward
  // the low sun, dark trunk columns, the canopy overhead.
  vec3 R = reflect(-v, n);
  float el = max(R.y, 0.0);
  float toSun = max(dot(normalize(R.xz + 1e-4), normalize(uForestSun.xz)), 0.0);
  vec3 haze = vec3(1.05, 0.92, 0.68) * (0.35 + 1.4 * pow(toSun, 5.0)) * (0.55 + 0.45 * exp(-el * 6.0));
  vec3 forest = mix(haze, vec3(0.035, 0.055, 0.022), smoothstep(0.12, 0.5, el));
  float az = atan(R.z, R.x) * 9.0 + p.y * 0.25;
  float trunks = smoothstep(0.25, 0.6, sin(az) * 0.5 + sin(az * 2.7 + 1.3) * 0.35 + 0.2) * (1.0 - smoothstep(0.3, 0.55, el));
  forest = mix(forest, vec3(0.03, 0.03, 0.022), trunks * 0.75);
  reflected = mix(reflected, forest, smoothstep(0.03, 0.12, vWorld.y - ${WATER_LEVEL.toFixed(3)}));
  float depth = vWorld.y - forestGroundHeight(p);
  float cosT = sqrt(max(1.0 - (1.0 - cosV * cosV) / 1.777, 0.04));
  float transmit = exp(-max(depth, 0.0) / cosT * 1.6);
  float lit = forestCanopyLight(vWorld);
  vec3 body = vec3(0.012, 0.016, 0.009) + uSunRadiance * vec3(0.014, 0.013, 0.007) * lit;
  float alpha = fresnel + (1.0 - fresnel) * (1.0 - transmit);
  vec3 color = reflected * fresnel + body * (1.0 - fresnel) * (1.0 - transmit);
  vec3 h = normalize(v + uForestSun);
  float nh = max(dot(n, h), 0.0);
  color += uSunRadiance * (pow(nh, 2400.0) * 90.0 + pow(nh, 140.0) * 0.3) * lit * fresnel * 4.0;
  // Foam: over the lip, around stones, in riffles; it travels with the current.
  vec3 froth = fwFlow(p * 1.3, vel, time + 0.8, 7.5);
  float cover = clamp(lip * 0.95 + collar * 0.9 + wake * 0.45 + bar * 0.12, 0.0, 1.0);
  float foam = smoothstep(0.75, 1.05, froth.x * 0.5 + 0.5 + cover * 0.75 - 0.15) * cover;
  // Bubbles: tiny bright flecks riding the foam lines.
  foam = max(foam, smoothstep(0.82, 0.92, f2.x * 0.5 + 0.5) * cover * 0.6);
  color = mix(color, fwScatter(n, lit) * 0.66, foam * 0.9);
  alpha = mix(alpha, 1.0, foam * 0.9);
  // Feather into the banks, fade upstream into the mist and into the pool below the lip.
  float edge = smoothstep(0.0, 0.025, depth) * smoothstep(${STREAM.start.toFixed(2)}, ${(STREAM.start + 1.4).toFixed(2)}, z) * (1.0 - smoothstep(-3.5, -3.32, z));
  gl_FragColor = vec4(color * edge, alpha * edge);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** A ribbon following the brook's centreline, flat across so the waterline finds its own banks. */
function brookGeometry() {
  const positions: number[] = [], indices: number[] = [];
  const columns = 10, half = 0.66;
  const zs: number[] = [];
  for (let z = STREAM.end; z > STREAM.start; z -= z > -4.3 ? 0.04 : 0.11) zs.push(z);
  zs.push(STREAM.start);
  zs.forEach((z) => {
    const y = streamSurface(z) + 0.002, cx = streamX(z);
    for (let c = 0; c <= columns; c++) positions.push(cx + (c / columns * 2 - 1) * half, y, z);
  });
  for (let r = 0; r < zs.length - 1; r++) for (let c = 0; c < columns; c++) {
    const a = r * (columns + 1) + c, b = a + columns + 1;
    indices.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

export function createForestWater(uniforms: ForestLightUniforms) {
  const shape = new THREE.Shape();
  for (let i = 0; i <= 120; i++) {
    const a = i / 120 * Math.PI * 2, r = 1.04 + 0.045 * Math.sin(a * 5) + 0.025 * Math.sin(a * 9);
    const x = Math.cos(a) * 2.6 * r - 0.18, y = Math.sin(a) * 3.48 * r + 0.55;
    if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
  }
  const inletZ = STREAM.lip + 0.2;
  const shader = {
    name: 'ForestWater',
    uniforms: {
      color: { value: new THREE.Color('#ffffff') }, tDiffuse: { value: null }, textureMatrix: { value: new THREE.Matrix4() }, time: { value: 0 },
      ripple: { value: new THREE.Vector3(0, 0, -100) }, uInlet: { value: new THREE.Vector2(streamX(inletZ), inletZ) },
    },
    vertexShader: 'uniform mat4 textureMatrix; varying vec4 vReflection; varying vec3 vWorld; void main(){vReflection=textureMatrix*vec4(position,1.); vWorld=(modelMatrix*vec4(position,1.)).xyz; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: POOL_FRAGMENT,
  };
  const reflection = new Reflector(new THREE.ShapeGeometry(shape, 64), { textureWidth: 1024, textureHeight: 1024, clipBias: 0.003, multisample: 0, shader });
  reflection.rotation.x = -Math.PI / 2; reflection.position.y = WATER_LEVEL;
  const material = reflection.material as THREE.ShaderMaterial;
  // Shared uniform objects, assigned after construction (the Reflector clones its initial uniforms).
  Object.assign(material.uniforms, {
    uForestCookie: uniforms.uForestCookie, uForestCookieRect: uniforms.uForestCookieRect,
    uForestSun: uniforms.uForestSun, uSunRadiance: uniforms.uForestSunRadiance,
  });
  const premultiplied = (m: THREE.Material) => {
    m.transparent = true; m.depthWrite = false;
    m.blending = THREE.CustomBlending;
    m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor;
    m.blendSrcAlpha = THREE.OneFactor; m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  };
  premultiplied(material);
  reflection.renderOrder = 1;

  // The brook hangs under the reflector, so the reflector hides it (and its
  // drifting leaves) while it renders its own mirror image: no feedback loop.
  reflection.updateMatrix();
  const world = new THREE.Group(); world.name = 'forest-brook-frame';
  world.applyMatrix4(reflection.matrix.clone().invert());
  const stones = brookStones();
  const brookMaterial = new THREE.ShaderMaterial({
    name: 'forest-brook',
    uniforms: {
      tDiffuse: material.uniforms.tDiffuse, textureMatrix: material.uniforms.textureMatrix, time: material.uniforms.time,
      uStones: { value: stones.map(([x, z, r]) => new THREE.Vector3(x, z, r)) },
      uForestCookie: uniforms.uForestCookie, uForestCookieRect: uniforms.uForestCookieRect,
      uForestSun: uniforms.uForestSun, uSunRadiance: uniforms.uForestSunRadiance,
    },
    vertexShader: BROOK_VERTEX, fragmentShader: brookFragment(stones.length),
  });
  premultiplied(brookMaterial);
  const brook = new THREE.Mesh(brookGeometry(), brookMaterial);
  brook.name = 'forest-brook';
  // Drawn after the pool, whose render refreshes the shared reflection texture.
  brook.renderOrder = 2;
  world.add(brook, createBrookLeaves(uniforms));
  reflection.add(world);
  return reflection;
}

/**
 * Leaves riding the brook down to the pool: they appear out of the mist
 * upstream, turn slowly in the current, tip over the lip and settle. The whole
 * journey is evaluated in the vertex shader on the scene clock.
 */
function createBrookLeaves(uniforms: ForestLightUniforms) {
  const random = seeded(919);
  const count = 7;
  const geometry = new THREE.BufferGeometry();
  // A small curled leaf: six triangles around a raised midrib.
  const outline = [[0, -0.5, 0], [0.18, -0.25, 0.02], [0.24, 0.05, 0.03], [0.12, 0.35, 0.02], [0, 0.5, 0], [-0.12, 0.35, 0.02], [-0.24, 0.05, 0.03], [-0.18, -0.25, 0.02]];
  const positions = [0, 0.012, 0, ...outline.flatMap(([x, z, y]) => [x, y, z])];
  const indices: number[] = [];
  for (let i = 0; i < outline.length; i++) indices.push(0, 1 + i, 1 + (i + 1) % outline.length);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const phases = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) phases.set([i / count + random() * 0.06, (random() - 0.5) * 0.5, 0.05 + random() * 0.04, random() * 6.28], i * 4);
  const instanced = new THREE.InstancedBufferGeometry().copy(geometry as THREE.InstancedBufferGeometry);
  instanced.instanceCount = count;
  instanced.setAttribute('aRide', new THREE.InstancedBufferAttribute(phases, 4));
  geometry.dispose();
  const colors = ['#9a6a2a', '#b07a2a', '#7c8a34', '#6b4a1e'];
  const colorAttribute = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) new THREE.Color(colors[i % colors.length]).multiplyScalar(0.8 + random() * 0.3).toArray(colorAttribute, i * 3);
  instanced.setAttribute('aTint', new THREE.InstancedBufferAttribute(colorAttribute, 3));
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.5, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aRide;
attribute vec3 aTint;
varying vec3 vTint;
${GLSL_GROUND}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vTint = aTint;
// One trip from the mist to the pool takes about 50 s, every leaf on its own phase.
float rideS = fract(uForestTime / 52.0 + aRide.x);
float rideZ = mix(${(STREAM.start + 0.6).toFixed(2)}, -2.7, rideS);
float rideFade = smoothstep(0.0, 0.04, rideS) * (1.0 - smoothstep(0.93, 1.0, rideS));
float spin = aRide.w + uForestTime * aRide.z;
float rideCos = cos(spin), rideSin = sin(spin);
transformed = vec3(transformed.x * rideCos - transformed.z * rideSin, transformed.y, transformed.x * rideSin + transformed.z * rideCos) * aRide.z * 1.3 * rideFade;
vec3 ridePos = vec3(forestStreamX(min(rideZ, -3.3)) + aRide.y * (rideZ > -3.4 ? 0.6 : 0.25) * (1.0 + 0.3 * sin(uForestTime * 0.2 + aRide.w)), 0.0, rideZ);
ridePos.y = forestStreamSurface(rideZ) + 0.006;
transformed += ridePos;`)
      .replace('#include <defaultnormal_vertex>', 'vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);\n#ifdef FLIP_SIDED\ntransformedNormal = - transformedNormal;\n#endif');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTint;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vTint;');
  };
  material.customProgramCacheKey = () => 'forest-brook-leaves-v1';
  applyForestSurface(material, uniforms, { key: 'forest-brook-leaf', translucency: 0.3 });
  const leaves = new THREE.Mesh(instanced, material);
  leaves.name = 'forest-brook-leaves'; leaves.frustumCulled = false; leaves.renderOrder = 3;
  return leaves;
}
