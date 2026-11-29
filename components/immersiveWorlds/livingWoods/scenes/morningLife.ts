import * as THREE from 'three';
import { applyFoliageShading, beforeMain, withNoise, type CanopyLight } from '../../shared/render/foliageShading';
import { seeded } from '../../shared/render/noise';

/*
 * The living details of the morning porch: the tea surface (slow ripples, a
 * meniscus at the glaze, the sun glint that rides the ripples, warm amber-green
 * depth, tap rings), the steam rising from the cup, dust and pollen drifting in
 * the sunbeams, and the shifting dapples a porch-side shrub throws across the
 * table. All procedural; every animation is a function of time (no per-frame
 * geometry rebuilds) and slow enough to soothe.
 *
 * GPU safety: no pow() of a possibly negative base, every normalisation is
 * guarded, and the tea's specular output is bounded so a glint can never
 * overflow the half-float scene target.
 */

/** A small tileable noise texture (two independent fBm channels) for steam. */
function tileNoise(size: number, seed: number) {
  const random = seeded(seed);
  const data = new Uint8Array(size * size * 4);
  const channel = (offset: number) => {
    const out = new Float32Array(size * size);
    let amplitude = 0.5, total = 0;
    for (let octave = 0, cells = 4; octave < 5; octave++, cells *= 2) {
      const lattice = new Float32Array(cells * cells).map(() => random());
      const at = (x: number, y: number) => lattice[((y + cells) % cells) * cells + ((x + cells) % cells)];
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const fx = (x / size) * cells, fy = (y / size) * cells;
          const ix = Math.floor(fx), iy = Math.floor(fy);
          let tx = fx - ix, ty = fy - iy;
          tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
          const a = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * tx;
          const b = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * tx;
          out[y * size + x] += (a + (b - a) * ty) * amplitude;
        }
      }
      total += amplitude; amplitude *= 0.5;
    }
    for (let i = 0; i < out.length; i++) data[i * 4 + offset] = Math.round(THREE.MathUtils.clamp(out[i] / total, 0, 1) * 255);
  };
  channel(0); channel(1); channel(2);
  for (let i = 0; i < size * size; i++) data[i * 4 + 3] = 255;
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

// ---- Dappled light through a porch-side shrub ------------------------------------------------------

/**
 * Wraps a canopy with one more leafy crown close to the porch whose leaf gaps
 * sway and flutter with the breeze, so dapples drift across the table, the cup
 * and the boards (and the volume's sunbeams agree). The crown is an ellipsoid
 * around the shrub's leaves; outside its shadow the base canopy is unchanged.
 */
export function porchCanopy(base: CanopyLight, o: { centre: THREE.Vector3; radius: THREE.Vector3; density: number; time: { value: number } }): CanopyLight {
  const v = (x: THREE.Vector3) => `vec3(${x.x.toFixed(4)}, ${x.y.toFixed(4)}, ${x.z.toFixed(4)})`;
  return {
    key: `porch-${base.key}`,
    uniforms: { ...base.uniforms, uBwPorchTime: o.time },
    glsl: `${base.glsl.replace('float bwCanopy(vec3 p)', 'float bwCanopyBase(vec3 p)')}
uniform float uBwPorchTime;
float bwCanopy(vec3 p) {
  float visibility = bwCanopyBase(p);
  vec3 r = ${v(o.radius)};
  vec3 oc = (p - ${v(o.centre)}) / r;
  vec3 d = uBwToSun / r;
  float a = dot(d, d), b = dot(oc, d), c = dot(oc, oc) - 1.0;
  float disc = b * b - a * c;
  if (disc <= 0.0) return visibility;
  float q = sqrt(disc);
  float t1 = (-b + q) / a;
  if (t1 <= 0.0) return visibility;
  float t0 = max((-b - q) / a, 0.0);
  float chord = t1 - t0;
  vec3 mid = p + uBwToSun * (0.5 * (t0 + t1));
  float t = uBwPorchTime;
  // Leaf gaps that sway with the shrub (seconds-long swings) and flutter a little faster.
  vec3 sway = vec3(sin(t * 0.61) * 0.07 + sin(t * 1.37 + 1.3) * 0.025, sin(t * 0.83 + 0.4) * 0.03, cos(t * 0.52) * 0.06 + sin(t * 1.71) * 0.02);
  // Gap scale: spots of sun a hand wide on the table (stretched by the low sun), not broad blotches.
  float gaps = bwNoise(mid * 4.3 + sway * 4.3) * 0.6 + bwNoise(mid * 9.7 + sway * 6.5 + vec3(0.0, t * 0.05, 0.0)) * 0.4;
  float open = smoothstep(0.0, 0.16, gaps);
  float edge = 1.0 - smoothstep(0.55, 1.0, chord / (2.0 * max(max(r.x, r.y), r.z)));
  return visibility * mix(exp(-chord * ${o.density.toFixed(3)}), 1.0, open * (0.35 + 0.6 * edge));
}
`,
  };
}

// ---- Tea ------------------------------------------------------------------------------------------

export interface TeaSurface {
  mesh: THREE.Mesh;
  material: THREE.MeshPhysicalMaterial;
  /** Seconds since the last tap and where it landed (tea-local, metres). */
  tap(local: THREE.Vector2, now: number): void;
  update(now: number): void;
}

/**
 * The tea as a liquid: a height field of slow sloshing, breeze ripples, tap
 * rings (also reflected back off the glaze) and the meniscus climbing the wall
 * gives per-pixel normals, so the sky reflection wobbles and the low sun glints
 * on the meniscus crest and the ripples that run into it. The body is
 * amber-green: deep in the middle, honey-light where the glaze shows through
 * near the wall, with a warm glow on the side the sunlight enters.
 */
export function createTea(o: { radius: number; time: { value: number }; canopy: CanopyLight; toSun: THREE.Vector3; sun: THREE.Color }): TeaSurface {
  const material = applyFoliageShading(new THREE.MeshPhysicalMaterial({
    color: '#ffffff', roughness: 0.12, metalness: 0, ior: 1.34, specularIntensity: 1, envMapIntensity: 0.22,
  }), { key: 'morning-tea', canopy: o.canopy });
  const tap = { value: new THREE.Vector3(0, 0, 1e3) };
  let tapAt = -1e3;
  // The low sun's horizontal direction in the tea's local plane (local y is world -z).
  const sunLocal = new THREE.Vector2(o.toSun.x, -o.toSun.z).normalize();
  const uniforms = {
    uTeaTime: o.time,
    uTeaTap: tap,
    uTeaSunLocal: { value: sunLocal },
    uTeaSun: { value: new THREE.Vector3(o.sun.r, o.sun.g, o.sun.b) },
  };
  const R = o.radius.toFixed(4);
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = beforeMain(shader.vertexShader, 'varying vec2 vTeaP;\nvarying vec3 vTeaT;\nvarying vec3 vTeaB;\nvarying vec3 vTeaN;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vTeaP = position.xy;
vTeaT = normalMatrix * vec3(1.0, 0.0, 0.0);
vTeaB = normalMatrix * vec3(0.0, 1.0, 0.0);
vTeaN = normalMatrix * vec3(0.0, 0.0, 1.0);`);
    shader.fragmentShader = beforeMain(shader.fragmentShader, `${withNoise(shader.fragmentShader)}
uniform float uTeaTime;
uniform vec3 uTeaTap;
uniform vec2 uTeaSunLocal;
uniform vec3 uTeaSun;
varying vec2 vTeaP;
varying vec3 vTeaT;
varying vec3 vTeaB;
varying vec3 vTeaN;
const float TEA_R = ${R};
float teaRing(float d, float s) {
  // A short wave packet travelling out at 11 cm/s, fading over a few seconds.
  float x = d - s * 0.11;
  return exp(-s * 0.75) * exp(-x * x / 0.0011) * cos(x * 150.0);
}
float teaHeight(vec2 p) {
  float r = length(p);
  float t = uTeaTime;
  // The whole surface rocks and breathes very slowly, never still.
  float h = 0.0013 * (p.x * sin(t * 0.9) + p.y * cos(t * 0.71)) / TEA_R + 0.0005 * cos(r * 36.0 - t * 1.4);
  // Fine breeze ripples: short wave trains at different angles, broken up by drifting noise so they never stripe.
  float gust = 0.55 + 0.45 * bwNoise(vec3(p * 9.0, t * 0.21));
  h += gust * (0.00012 * sin(dot(p, vec2(121.0, 39.0)) - t * 2.1)
     + 0.00009 * sin(dot(p, vec2(-63.0, 108.0)) - t * 1.7 + 1.7)
     + 0.00008 * sin(dot(p, vec2(27.0, -139.0)) - t * 2.5 + 4.1))
     + 0.00007 * bwNoise(vec3(p * 48.0, t * 0.35));
  // Tap rings, and their echo off the glaze wall (mirror source outside the wall).
  float s = uTeaTap.z;
  if (s < 7.0) {
    h += 0.0024 * teaRing(distance(p, uTeaTap.xy), s);
    vec2 mirror = uTeaTap.xy * (2.0 * TEA_R / max(length(uTeaTap.xy), 0.03) - 1.0);
    h += 0.0012 * teaRing(distance(p, mirror), s);
  }
  // Meniscus: the tea climbs the glaze in a narrow band, steep enough at the wall to mirror the low sun.
  // A slow swell running round the wall slides that glint along the rim.
  float gap = max(TEA_R - r, 0.0);
  vec2 c = p / max(r, 1e-4);
  float c3 = c.x * (4.0 * c.x * c.x - 3.0), s3 = c.y * (3.0 - 4.0 * c.y * c.y);
  float swell = 1.0 + 0.18 * (s3 * cos(t * 0.8) - c3 * sin(t * 0.8)) + 0.08 * sin(dot(c, vec2(0.6, 0.8)) * 5.0 + t * 0.6);
  h += 0.016 * swell * exp(-gap / 0.009);
  return h;
}
`).replace('#include <color_fragment>', `#include <color_fragment>
{
  float rr = clamp(length(vTeaP) / TEA_R, 0.0, 1.0);
  vec2 dir = vTeaP / max(length(vTeaP), 1e-4);
  // Sunlight entering the tea lights the glaze under the far side; it glows through the liquid.
  float glow = smoothstep(0.35, 1.0, rr) * smoothstep(-0.2, 0.9, dot(dir, -uTeaSunLocal));
  vec3 deep = vec3(0.14, 0.10, 0.012);
  vec3 honey = vec3(0.62, 0.46, 0.07);
  float shallow = smoothstep(0.45, 1.0, rr);
  diffuseColor.rgb = mix(deep, honey, shallow * 0.6 + glow * 0.4);
}`).replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  const float e = 0.0016;
  vec2 g = vec2(teaHeight(vTeaP + vec2(e, 0.0)) - teaHeight(vTeaP - vec2(e, 0.0)), teaHeight(vTeaP + vec2(0.0, e)) - teaHeight(vTeaP - vec2(0.0, e))) / (2.0 * e);
  vec3 n = vTeaN - g.x * vTeaT - g.y * vTeaB;
  normal = dot(n, n) > 1e-12 ? normalize(n) : normalize(vTeaN);
}`).replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  float rr = clamp(length(vTeaP) / TEA_R, 0.0, 1.0);
  vec2 dir = vTeaP / max(length(vTeaP), 1e-4);
  float glow = smoothstep(0.3, 1.0, rr) * smoothstep(-0.1, 0.9, dot(dir, -uTeaSunLocal));
  totalEmissiveRadiance += uTeaSun * vec3(0.55, 0.40, 0.07) * (0.014 + 0.05 * glow) * bwCanopy(vBwWorld);
}`).replace('#include <opaque_fragment>', `// A glint is bright, but never beyond what the half-float scene target can hold.
outgoingLight = min(outgoingLight, vec3(4000.0));
#include <opaque_fragment>`);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|lw-tea-v1`;
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(o.radius, 96), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.receiveShadow = true;
  return {
    mesh, material,
    tap(local, now) { tapAt = now; tap.value.set(local.x, local.y, 0); },
    update(now) { tap.value.z = Math.max(0, now - tapAt); },
  };
}

// ---- Steam ----------------------------------------------------------------------------------------

/**
 * Soft wisps rising off the tea: camera-facing columns whose density is noise
 * advected upward, curled sideways, leaning with the breeze and thinning as
 * it rises. Lit by the low sun (forward-scattering, so it glows against the
 * darker garden) plus a little sky. Premultiplied alpha; no depth writes.
 */
export function createSteam(o: { time: { value: number }; toSun: THREE.Vector3; sun: THREE.Color; sky: THREE.Color; columns: Array<{ position: THREE.Vector3; width: number; height: number; seed: number; strength: number }> }) {
  const noise = tileNoise(128, 4127);
  const strength = { value: 1 };
  const meshes = o.columns.map(column => {
    const geometry = new THREE.PlaneGeometry(column.width, column.height, 1, 1);
    geometry.translate(0, column.height / 2, 0);
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, premultipliedAlpha: true, side: THREE.DoubleSide,
      uniforms: {
        uNoise: { value: noise }, uTime: o.time, uSeed: { value: column.seed }, uStrength: { value: column.strength }, uPulse: strength,
        uToSun: { value: o.toSun.clone().normalize() },
        uSun: { value: new THREE.Vector3(o.sun.r, o.sun.g, o.sun.b) },
        uSky: { value: new THREE.Vector3(o.sky.r, o.sky.g, o.sky.b) },
      },
      vertexShader: /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  // Turn about the vertical toward the camera, keeping the column upright.
  vec3 centre = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 toCamera = cameraPosition - centre;
  vec2 flat2 = toCamera.xz;
  flat2 = dot(flat2, flat2) > 1e-8 ? normalize(flat2) : vec2(0.0, 1.0);
  vec3 right = vec3(flat2.y, 0.0, -flat2.x);
  vec3 world = centre + right * position.x + vec3(0.0, position.y, 0.0);
  vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`,
      fragmentShader: /* glsl */ `
uniform sampler2D uNoise;
uniform float uTime;
uniform float uSeed;
uniform float uStrength;
uniform float uPulse;
uniform vec3 uToSun;
uniform vec3 uSun;
uniform vec3 uSky;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  float h = vUv.y;
  float t = uTime;
  // The breeze leans the column more the higher it rises, in slow swings.
  float lean = (0.1 + 0.06 * sin(t * 0.19 + uSeed)) * h * h + 0.05 * sin(t * 0.47 + uSeed * 2.0 + h * 2.4) * h;
  float x = vUv.x - 0.5 - lean;
  // Curling: a slowly rising warp field pushes the wisps sideways.
  vec2 warp = texture2D(uNoise, vec2(x * 0.9 + uSeed * 0.37, h * 0.55 - t * 0.045)).rg - 0.5;
  x += warp.x * (0.07 + 0.34 * h);
  float width = 0.07 + 0.22 * h;
  float core = exp(-(x * x) / (width * width));
  // Wisps: two octaves advected upward, sharpened into strands that stretch as they rise.
  vec2 q = vec2(x * 2.1 + warp.y * 0.5 + uSeed, h * 1.25 - t * 0.11);
  float n1 = texture2D(uNoise, q).b;
  float n2 = texture2D(uNoise, q * vec2(2.3, 1.7) + vec2(0.31, -t * 0.06)).r;
  float wisps = smoothstep(0.42, 0.82, n1 * 0.75 + n2 * 0.4);
  float density = core * wisps;
  // Born just above the tea, thinning out as it rises and spreads.
  density *= smoothstep(0.02, 0.2, h) * (1.0 - smoothstep(0.15, 0.9, h)) * (1.0 - 0.5 * h);
  float a = clamp(density * uStrength * uPulse, 0.0, 0.8);
  // Forward scattering of the low sun (Henyey-Greenstein, g = 0.6) plus soft sky light.
  vec3 view = normalize(vWorld - cameraPosition);
  float mu = dot(view, normalize(uToSun));
  float phase = 0.64 / (4.0 * 3.14159 * pow(max(1.36 - 1.2 * mu, 1e-3), 1.5));
  vec3 light = uSun * (0.05 + 0.9 * phase) + uSky;
  gl_FragColor = vec4(light * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(column.position);
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    return mesh;
  });
  return { meshes, strength, dispose() { noise.dispose(); } };
}

// ---- Dust and pollen in the sunbeams ----------------------------------------------------------------

/**
 * A few hundred motes drifting very slowly through the porch air. Each is lit
 * only where the sun reaches it (same canopy function as the surfaces and the
 * volume), brightest looking toward the sun, and turns gently so it glints
 * softly rather than flashing. Additive, a couple of pixels wide.
 */
export function createMotes(o: { count: number; min: THREE.Vector3; max: THREE.Vector3; time: { value: number }; canopy: CanopyLight; toSun: THREE.Vector3; sun: THREE.Color; seed: number }) {
  const random = seeded(o.seed);
  const positions = new Float32Array(o.count * 3), seeds = new Float32Array(o.count * 4);
  for (let i = 0; i < o.count; i++) {
    positions.set([THREE.MathUtils.lerp(o.min.x, o.max.x, random()), THREE.MathUtils.lerp(o.min.y, o.max.y, random()), THREE.MathUtils.lerp(o.min.z, o.max.z, random())], i * 3);
    seeds.set([random(), random(), random(), random()], i * 4);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  geometry.boundingSphere = new THREE.Sphere(o.min.clone().add(o.max).multiplyScalar(0.5), o.min.distanceTo(o.max));
  const viewport = { value: 800 };
  const size = o.max.clone().sub(o.min);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: {
      ...o.canopy.uniforms, uMoteTime: o.time, uViewport: viewport,
      uMoteMin: { value: o.min.clone() }, uMoteSize: { value: size },
      uMoteSun: { value: new THREE.Vector3(o.sun.r, o.sun.g, o.sun.b) }, uMoteToSun: { value: o.toSun.clone().normalize() },
    },
    vertexShader: /* glsl */ `${withNoise('')}
${o.canopy.glsl}
uniform float uMoteTime;
uniform float uViewport;
uniform vec3 uMoteMin;
uniform vec3 uMoteSize;
uniform vec3 uMoteSun;
uniform vec3 uMoteToSun;
attribute vec4 aSeed;
varying vec3 vMoteColor;
void main() {
  float t = uMoteTime;
  // Drift: a slow rise and a lazy wander, wrapped inside the box with a fade at its ends.
  vec3 p = position - uMoteMin;
  p.y += t * (0.012 + 0.018 * aSeed.y);
  p.x += t * (0.02 + 0.015 * aSeed.x) + sin(t * (0.21 + 0.2 * aSeed.z) + aSeed.w * 6.28) * 0.18;
  p.z += sin(t * (0.17 + 0.15 * aSeed.w) + aSeed.x * 6.28) * 0.2;
  vec3 cycle = p / uMoteSize;
  vec3 wrapped = fract(cycle);
  vec3 edge = smoothstep(0.0, 0.08, wrapped) * (1.0 - smoothstep(0.92, 1.0, wrapped));
  vec3 world = uMoteMin + wrapped * uMoteSize;
  vec4 view = viewMatrix * modelMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * view;
  float distance = max(-view.z, 0.2);
  // Only motes in the sun show; strongest looking into the light (g = 0.7), turning gently.
  float sun = bwCanopy(world);
  float mu = dot(normalize(world - cameraPosition), uMoteToSun);
  float phase = 0.51 / (4.0 * 3.14159 * pow(max(1.49 - 1.4 * mu, 1e-3), 1.5));
  float turn = 0.55 + 0.45 * sin(t * (0.6 + 0.7 * aSeed.z) + aSeed.y * 40.0);
  float pixels = (0.008 + 0.006 * aSeed.w) * projectionMatrix[1][1] * 0.5 * uViewport / distance;
  gl_PointSize = clamp(pixels, 1.5, 5.0);
  // Brightness is spread over the sprite, so sub-pixel motes do not sparkle.
  float spread = max(pixels, 1.0) / gl_PointSize;
  vMoteColor = uMoteSun * (0.035 + 0.6 * phase) * sun * turn * edge.x * edge.y * edge.z * spread * spread * (0.6 + 0.8 * aSeed.x);
}`,
    fragmentShader: /* glsl */ `
varying vec3 vMoteColor;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = 1.0 - smoothstep(0.15, 0.5, d);
  // Additive blending weights colour by alpha (SRC_ALPHA, ONE).
  gl_FragColor = vec4(vMoteColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const points = new THREE.Points(geometry, material);
  const target = new THREE.Vector2();
  points.onBeforeRender = (renderer) => {
    const bound = renderer.getRenderTarget();
    viewport.value = bound ? bound.height : renderer.getDrawingBufferSize(target).y;
  };
  points.renderOrder = 3;
  return points;
}

// ---- A butterfly over the far flower bed ------------------------------------------------------------

/**
 * One small pale butterfly wandering over a flower bed well out in the garden:
 * a lazy looping path that never leaves the bed (so it never comes toward the
 * viewer), flapping in bursts between short glides. Two wing cards and a body;
 * only its transform changes per frame.
 */
export function createButterfly(o: { centre: THREE.Vector3; reach: THREE.Vector2; height: number; material: THREE.Material }) {
  const group = new THREE.Group();
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0);
  wingShape.bezierCurveTo(0.012, 0.03, 0.04, 0.04, 0.045, 0.018);
  wingShape.bezierCurveTo(0.048, 0.0, 0.03, -0.006, 0.026, -0.012);
  wingShape.bezierCurveTo(0.03, -0.03, 0.012, -0.034, 0, -0.008);
  const wingGeometry = new THREE.ShapeGeometry(wingShape, 6);
  wingGeometry.rotateX(-Math.PI / 2);
  const left = new THREE.Mesh(wingGeometry, o.material);
  const right = new THREE.Mesh(wingGeometry, o.material);
  right.scale.x = -1;
  const bodyMaterial = new THREE.MeshStandardMaterial({ color: '#3d3526', roughness: 0.9 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.0035, 0.022, 2, 5), bodyMaterial);
  body.rotation.x = Math.PI / 2;
  group.add(left, right, body);
  const position = new THREE.Vector3(), ahead = new THREE.Vector3();
  const at = (t: number, out: THREE.Vector3) => out.set(
    o.centre.x + (Math.sin(t * 0.23) * 0.75 + Math.sin(t * 0.61 + 1.1) * 0.25) * o.reach.x,
    o.centre.y + o.height + 0.18 * Math.sin(t * 0.83) + 0.06 * Math.sin(t * 2.3),
    o.centre.z + (Math.cos(t * 0.19) * 0.75 + Math.sin(t * 0.47) * 0.25) * o.reach.y,
  );
  return {
    group,
    update(now: number) {
      at(now, position);
      at(now + 0.15, ahead);
      group.position.copy(position);
      group.rotation.set(0, Math.atan2(ahead.x - position.x, ahead.z - position.z), 0);
      // Bursts of flapping between short glides with the wings half open.
      const burst = 0.5 + 0.5 * Math.sin(now * 0.9);
      const flap = burst > 0.25 ? Math.sin(now * 24) * 0.75 * Math.min(1, (burst - 0.25) * 3) : 0;
      left.rotation.z = 0.35 + flap;
      right.rotation.z = -0.35 - flap;
    },
  };
}
