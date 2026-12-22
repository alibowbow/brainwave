import * as THREE from 'three';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { supportsHdrTargets } from '../../shared/render/hdrPipeline';
import { seeded } from '../../shared/render/noise';
import { taperedTube } from '../geometry';
import { CHIMNEY, drawLand, EYE, LAND, LAND_SIZE, RICE_TOP } from './fieldLand';
import { GLASS_Z, MOON_TRAVEL, WIN } from './plan';

/*
 * The night outside: rice fields under the moon, a farm road, an old zelkova
 * and a village at the foot of the hills. All of it is so far away that only
 * the direction of view matters, so the land is drawn once into a wide
 * picture (fieldLand.ts); sky, clouds, wind over the rice, smoke and fireflies are drawn
 * live. A leafy branch hangs just outside the glass, close enough to be real
 * geometry and to throw its shadow inside.
 */

const f = (n: number) => n.toFixed(5);

const VIEW_FRAGMENT = /* glsl */ `
${GLSL_NOISE}
uniform sampler2D tLand;
uniform float uTime;
uniform vec2 uMoonAt;
varying vec3 vWorld;
/** The land outside, kept as square roots so that eight bits are enough where floats are missing. */
vec4 landAt(vec2 p) { vec4 c = texture2D(tLand, (p - vec2(${f(LAND.x0)}, ${f(LAND.y0)})) / vec2(${f(LAND.x1 - LAND.x0)}, ${f(LAND.y1 - LAND.y0)}), -0.4); return vec4(c.rgb * c.rgb * 2.0, clamp(c.a, 0.0, 1.0)); }
float pow2(float x) { return x * x; }
/** Sky without the moon's own disc. */
vec3 sky(vec2 p, out float cloud) {
  vec2 off = p - uMoonAt; float away = length(off * vec2(1.0, 1.15));
  vec3 c = mix(vec3(0.03, 0.05, 0.1), vec3(0.0075, 0.0145, 0.04), smoothstep(-0.02, 0.26, p.y));
  c += vec3(0.05, 0.072, 0.115) * exp(-away * 13.0) + vec3(0.1, 0.13, 0.18) * exp(-away * 46.0);
  // Long, thin cloud drawn out by a slow high wind.
  float depth = 0.34 / max(p.y + 0.12, 0.06); vec2 q = vec2(p.x * depth * 5.5 - uTime * 0.0075, depth * 3.1);
  float body = bwFbm5(vec3(q * vec2(0.7, 1.7), uTime * 0.004)) + 0.4 * bwNoise(vec3(q * vec2(0.35, 0.6) + 7.0, 2.0));
  cloud = smoothstep(0.02, 0.62, body) * smoothstep(-0.03, 0.05, p.y);
  float thin = cloud * (1.0 - cloud) * 4.0;
  vec3 lit = vec3(0.018, 0.027, 0.05) + vec3(0.3, 0.37, 0.48) * (exp(-away * 24.0) * (0.35 + 0.65 * thin)) + vec3(0.055, 0.075, 0.115) * exp(-away * 6.0) * (0.4 + 0.6 * thin);
  c = mix(c, lit, cloud * 0.8);
  // Most stars are faint; one in many stands out.
  vec3 stars = vec3(0.0); float px = max(fwidth(p.x), 2e-4);
  for (int i = 0; i < 2; i++) {
    float n = i == 0 ? 61.0 : 128.0; vec2 q2 = p * n + 11.0 * float(i), cell = floor(q2); vec3 h = bwHash3(vec3(cell, 9.0 + float(i))), k = bwHash3(vec3(cell, 21.0)); vec2 d = (fract(q2) - 0.06 - 0.88 * h.xy) / n;
    float size = max(0.0003 + 0.0002 * k.x * k.x, px * 0.62), bright = (i == 0 ? 0.25 + 1.5 * k.x * k.x * k.x * k.x : 0.3 * k.x * k.x) * min(1.0, 0.0011 / size), twinkle = 0.78 + 0.22 * sin(uTime * (0.7 + h.x * 1.6) + h.y * 40.0);
    stars += mix(vec3(1.0, 0.86, 0.7), vec3(0.72, 0.85, 1.0), smoothstep(0.1, 0.4, k.y)) * step(i == 0 ? 0.66 : 0.7, h.z) * bright * exp(-dot(d, d) / (size * size)) * twinkle;
  }
  return c + stars * (1.0 - cloud) * smoothstep(0.02, 0.11, away) * smoothstep(0.0, 0.12, p.y);
}
vec4 moon(vec2 p, float cloud) {
  const float R = 0.0142; vec2 d = (p - uMoonAt) / R; float r = length(d), w = max(fwidth(r), 1e-4);
  if (r > 1.0 + w) return vec4(0.0);
  vec3 n = vec3(d, sqrt(max(0.0, 1.0 - r * r)));
  // Lava seas on the upper left, the bright young crater with its rays low down.
  vec2 warp = d + 0.12 * vec2(bwNoise(n * 3.1 + 1.0), bwNoise(n * 3.1 + 9.0)); float seas = 0.0;
  seas = max(seas, smoothstep(0.36, 0.2, length(warp - vec2(-0.3, 0.42)))); seas = max(seas, smoothstep(0.25, 0.12, length(warp - vec2(0.17, 0.4)))); seas = max(seas, smoothstep(0.27, 0.13, length(warp - vec2(0.38, 0.17))));
  seas = max(seas, smoothstep(0.42, 0.2, length((warp - vec2(-0.56, 0.02)) * vec2(1.0, 0.7)))); seas = max(seas, smoothstep(0.2, 0.08, length(warp - vec2(0.62, 0.02)))); seas = max(seas, smoothstep(0.24, 0.1, length(warp - vec2(-0.2, -0.27)))); seas *= 0.8 + 0.5 * bwNoise(n * 5.0);
  vec2 young = d - vec2(-0.1, -0.7); float rays = pow2(0.5 + 0.5 * sin(atan(young.y, young.x + 1e-4) * 9.0 + 2.0 * bwNoise(n * 4.0))) * exp(-length(young) * 2.6);
  float pits = bwNoise(n * 9.0 + 3.0) * 0.08 + bwNoise(n * 21.0) * 0.07 + 0.2 * exp(-dot(young, young) * 90.0) + 0.16 * rays;
  float day = smoothstep(-0.1, 0.4, dot(n, normalize(vec3(0.36, 0.2, 0.9))));
  vec3 c = mix(vec3(1.0, 0.955, 0.87), vec3(0.8, 0.84, 0.92), seas) * (0.86 - 0.44 * seas + pits) * (0.08 + 0.92 * day) * 0.74;
  return vec4(c, smoothstep(1.0 + w, 1.0 - w, r) * (1.0 - 0.72 * cloud));
}
void main() {
  vec3 way = vWorld - cameraPosition; vec2 p = way.xy / max(-way.z, 1e-3); float t = uTime, cloud;
  // Wind runs over the fields in long waves: it lays the rice over and lets it catch the moon, and rocks the crowns.
  float z = ${f(EYE - RICE_TOP)} / max(-p.y, 0.012), x = p.x * z, deep = log(z);
  vec4 land = landAt(p); float loose = max(land.a * 2.0 - 1.0, 0.0);
  if (loose > 0.0) {
    float gust = bwNoise(vec3(x * 0.085 - t * 0.34, deep * 3.6 + t * 0.2, t * 0.05)), wave = bwNoise(vec3(x * 0.3 - t * 0.95, deep * 11.0 + t * 0.55, t * 0.16));
    float bend = smoothstep(-0.36, 0.5, gust), sway = sin(t * 1.35 - x * 0.7 + deep * 5.0), rice = smoothstep(0.4, 0.9, loose);
    vec2 lean = mix(vec2(0.00095 * sin(t * 0.72 + p.x * 41.0 + p.y * 23.0), 0.0004 * sin(t * 0.93 + p.x * 60.0)), vec2(0.085 * bend + 0.03 * sway * bend, -0.03 * bend * bend) / z, rice);
    vec4 moved = landAt(p - lean); float still = max(moved.a * 2.0 - 1.0, 0.0);
    // Only what is loose at both ends moves, so nothing firm is dragged along.
    land = mix(land, moved, smoothstep(0.0, 0.2, min(loose, still)));
    land.rgb *= 1.0 + rice * (0.62 * bend + 0.3 * wave * bend - 0.22);
  }
  vec3 c = vec3(0.0); float cover = min(land.a * 2.0, 1.0);
  if (cover < 1.0) { c = sky(p, cloud); vec4 m = moon(p, cloud); c = mix(c, m.rgb, m.a) * (1.0 - cover); }
  c += land.rgb;
  // Smoke from one chimney, leaning with the wind.
  vec2 d = p - vec2(${f(CHIMNEY.x)}, ${f(CHIMNEY.y)}); float h = d.y / 0.055;
  if (h > 0.0 && h < 1.0) {
    float curl = bwNoise(vec3(d.x * 60.0, d.y * 75.0 - t * 0.28, t * 0.1)), off = d.x - 0.03 * h * h - 0.006 * h * curl - 0.003 * h * sin(t * 0.4 - h * 5.0), wide = 0.0011 + 0.0085 * h;
    c = mix(c, vec3(0.085, 0.112, 0.165), exp(-off * off / (wide * wide)) * (0.55 + 0.45 * curl) * 0.4 * (1.0 - h) * smoothstep(0.0, 0.06, h));
  }
  gl_FragColor = vec4(c * vec3(0.93, 0.97, 1.0), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Wind in the branch, the same for what is seen and for its shadow. */
const BRANCH_SWAY = /* glsl */ `
uniform float uTime;
attribute vec2 aSway; // how loose, and when it moves
vec3 swayed(vec3 p) {
  float t = uTime, gust = 0.55 + 0.45 * sin(t * 0.31 + 0.7) * sin(t * 0.17);
  vec3 q = p; float loose = aSway.x;
  q.y += gust * loose * (0.06 * sin(t * 0.83 + aSway.y * 0.6) + 0.012 * sin(t * 2.3 + aSway.y * 6.0));
  q.x += gust * loose * (0.042 * sin(t * 0.61 + 1.3 + aSway.y * 0.4) + 0.008 * sin(t * 2.9 + aSway.y * 9.0));
  q.z += gust * loose * 0.03 * sin(t * 0.71 + aSway.y);
  return q;
}`;

/** A leafy branch reaching in from the upper right of the window. */
function growBranch() {
  const random = seeded(0x3a11), position: number[] = [], normal: number[] = [], sway: number[] = [], kind: number[] = [], index: number[] = [];
  const take = (g: THREE.BufferGeometry, loose: (p: THREE.Vector3) => number, phase: number) => {
    const base = position.length / 3, p = new THREE.Vector3(), at = g.attributes.position, n = g.attributes.normal, faces = g.index!;
    for (let i = 0; i < at.count; i++) { p.fromBufferAttribute(at, i); position.push(p.x, p.y, p.z); normal.push(n.getX(i), n.getY(i), n.getZ(i)); sway.push(loose(p), phase); kind.push(0, 0); }
    for (let i = 0; i < faces.count; i++) index.push(base + faces.getX(i));
    g.dispose();
  };
  const root = new THREE.Vector3(1.35, 2.5, GLASS_Z - .75), loose = (p: THREE.Vector3) => Math.min(1.4, p.distanceTo(root) / 1.25);
  const leaf = (at: THREE.Vector3, way: THREE.Vector3, size: number) => {
    const face = new THREE.Vector3(random() - .5, .75 + random() * .5, .5 + random() * .7).normalize(), side = new THREE.Vector3().crossVectors(way, face).normalize(), up = new THREE.Vector3().crossVectors(side, way).normalize(), base = position.length / 3, rows = 7, phase = random() * 6.28;
    for (let i = 0; i <= rows; i++) for (let j = -1; j <= 1; j++) {
      const t = i / rows, half = size * .27 * Math.sin(Math.PI * Math.min(1, t * 1.01) ** .62) * (1 - .38 * t) * (1 + (i % 2 ? .06 : -.06)), p = at.clone().addScaledVector(way, size * t).addScaledVector(side, half * j).addScaledVector(up, half * Math.abs(j) * .35 - size * .22 * t * t);
      position.push(p.x, p.y, p.z); const n = up.clone().addScaledVector(side, -j * .35).normalize(); normal.push(n.x, n.y, n.z); sway.push(loose(at) + t * .22, phase); kind.push(1 + t, j);
      if (i < rows && j < 1) { const k = base + i * 3 + j + 1; index.push(k, k + 3, k + 1, k + 1, k + 3, k + 4); }
    }
  };
  const twig = (from: THREE.Vector3, way: THREE.Vector3, length: number, radius: number, depth: number) => {
    const points: THREE.Vector3[] = [], step = way.clone(), p = from.clone();
    for (let i = 0; i <= 5; i++) { points.push(p.clone()); step.add(new THREE.Vector3((random() - .5) * .35, (random() - .56) * .32, (random() - .5) * .3)).normalize(); p.addScaledVector(step, length / 5); }
    // Never thinner than a phone's pixel at this distance, or the tips would break into dashes as they sway.
    take(taperedTube(points, t => Math.max(.0034, radius * (1 - .88 * t)), 14, 6), loose, 0);
    const curve = new THREE.CatmullRomCurve3(points);
    if (depth > 0) for (let i = 0; i < 12; i++) {
      const t = i === 11 ? .985 : .16 + i / 11 * .82, side = i % 2 ? 1 : -1, d = curve.getTangent(t), out = new THREE.Vector3(-d.y * side, d.x * side, (random() - .5) * .8).normalize();
      twig(curve.getPoint(t), d.multiplyScalar(.75).add(out.multiplyScalar(.75)).normalize(), length * (.3 + random() * .2) * (1 - .45 * t), radius * .42 * (1 - .4 * t), depth - 1);
    }
    else for (let i = 0; i < 15; i++) {
      const t = i === 14 ? 1 : .08 + i / 14 * .9, side = i % 2 ? 1 : -1, d = curve.getTangent(t), out = new THREE.Vector3(-d.y * side, d.x * side - .25, (random() - .5) * .9).normalize();
      leaf(curve.getPoint(t), d.multiplyScalar(.55).add(out).normalize(), (i === 14 ? .06 : .04) + random() * .03);
    }
  };
  twig(root, new THREE.Vector3(-1, -.02, .1).normalize(), 1.42, .016, 1);
  twig(root.clone().add(new THREE.Vector3(.02, .3, -.25)), new THREE.Vector3(-1, .02, -.05).normalize(), 1.05, .013, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 2)); g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 2)); g.setIndex(index);
  return g;
}

/** Late fireflies over the banks: a few points far out, placed by the direction they are seen in. */
function fireflies(uTime: THREE.IUniform<number>, uPixel: THREE.IUniform<number>) {
  const random = seeded(0xf1e5), dice = new Float32Array(13 * 3).map(() => random()), geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(dice, 3));
  const points = new THREE.Points(geometry, new THREE.ShaderMaterial({
    name: 'SleepFireflies', uniforms: { uTime, uPixel }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `uniform float uTime; uniform float uPixel; varying float vOn; varying float vCore;
void main() {
  vec3 h = position; float s = uTime * (0.1 + 0.09 * h.x) + h.y * 40.0;
  vec2 at = vec2(mix(-0.2, 0.17, h.x), mix(-0.03, -0.128, h.y)) + vec2(0.016 * sin(s * 1.7 + h.z * 6.0) + 0.006 * sin(s * 4.3), 0.007 * sin(s * 2.6 + h.x * 9.0));
  vOn = smoothstep(0.1, 0.95, sin(uTime * (0.6 + 0.5 * h.z) + h.x * 50.0));
  // The spark is never smaller than a pixel; its glow is ten times as wide.
  float core = max((0.0006 + 0.0006 * h.y) * uPixel, 1.0); gl_PointSize = clamp(core * 20.0, 20.0, 60.0); vCore = gl_PointSize * 0.5 / core;
  gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + vec3(at, -1.0) * (cameraPosition.z - ${f(GLASS_Z - 2.2)}), 1.0);
}`,
    fragmentShader: `varying float vOn; varying float vCore;
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0); if (r >= 1.0 || vOn <= 0.0) discard;
  float d = r * vCore;
  gl_FragColor = vec4(vec3(0.62, 1.0, 0.24) * vOn * (1.1 * exp(-d * d) + 0.05 * exp(-d * 0.45) * (1.0 - r)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }));
  points.name = 'sleep-fireflies'; points.frustumCulled = false; points.renderOrder = 1; points.raycast = () => {};
  return points;
}

export interface FieldUniforms { uTime: THREE.IUniform<number>; uMoon: THREE.IUniform<THREE.Color>; uMoonAt: THREE.IUniform<THREE.Vector2>; uLamp: THREE.IUniform<number>; /** Pixels a slope of one spans on screen. */ uPixel: THREE.IUniform<number> }

export function createFieldView(shared: FieldUniforms) {
  const group = new THREE.Group(); group.name = 'sleep-fields';
  const land = new THREE.WebGLRenderTarget(...LAND_SIZE, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const shadow = new THREE.WebGLRenderTarget(384, 384, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const far = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 5.6), new THREE.ShaderMaterial({
    name: 'SleepFields', uniforms: { uTime: shared.uTime, uMoonAt: shared.uMoonAt, tLand: { value: land.texture } }, fragmentShader: VIEW_FRAGMENT,
    vertexShader: 'varying vec3 vWorld; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
  }));
  far.position.set((WIN.x0 + WIN.x1) / 2, 1.55, GLASS_Z - 2.3); far.raycast = () => {}; group.add(far, fireflies(shared.uTime, shared.uPixel));

  const leaves = growBranch();
  const branch = new THREE.Mesh(leaves, new THREE.ShaderMaterial({
    name: 'SleepBranch', side: THREE.DoubleSide, uniforms: { uTime: shared.uTime, uMoon: shared.uMoon, uLamp: shared.uLamp },
    vertexShader: `${BRANCH_SWAY}
attribute vec2 aKind; varying vec3 vN; varying vec3 vWorld; varying vec3 vKind;
void main() { vec3 p = swayed(position); vN = normal; vKind = vec3(aKind, fract(aSway.y * 7.3)); vWorld = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform vec3 uMoon; uniform float uLamp; varying vec3 vN; varying vec3 vWorld; varying vec3 vKind; // along the leaf from one on (bark: nought), across it, its own die
void main() {
  vec3 n = vN / max(length(vN), 1e-4), v = normalize(cameraPosition - vWorld), l = -vec3(${f(MOON_TRAVEL.x)}, ${f(MOON_TRAVEL.y)}, ${f(MOON_TRAVEL.z)});
  float leaf = step(0.5, vKind.x), along = vKind.x - 1.0, aside = abs(vKind.y);
  // A midrib, and side veins that leave it at a slant; between them the blade is slightly quilted.
  float row = (along - aside * 0.3) * 8.0, wide = max(fwidth(row), 0.04), cell = abs(fract(row) - 0.5) * 2.0;
  float seen = 1.0 - smoothstep(0.35, 1.0, wide), vein = max(smoothstep(0.86 - wide, 0.98, cell) * seen * (1.0 - 0.5 * aside), smoothstep(0.11, 0.03, aside)) * leaf;
  n = n + leaf * seen * vec3(0.0, 0.2 * (fract(row) - 0.5), 0.0); n /= max(length(n), 1e-4);
  if (dot(n, v) < 0.0) n = -n;
  float nl = dot(n, l);
  vec3 blade = mix(vec3(0.030, 0.048, 0.030), vec3(0.052, 0.062, 0.030), vKind.z * vKind.z), skin = mix(vec3(0.055, 0.045, 0.036), blade, leaf);
  // The moon stands behind the branch: thin blades let it through, veins and edges do not.
  vec3 through = mix(vec3(0.050, 0.088, 0.030), vec3(0.092, 0.098, 0.030), vKind.z * vKind.z) * (1.0 - 0.38 * vein) * (0.85 + 0.25 * aside);
  vec3 h = normalize(l + v); float shine = max(dot(n, h), 0.0); shine *= shine; shine *= shine; shine *= shine; shine *= shine;
  float graze = 1.0 - max(dot(n, v), 0.0); graze *= graze * graze;
  vec3 c = uMoon * (skin * max(nl, 0.0) * 0.5 + leaf * through * max(-nl, 0.0) * 0.62 + 0.055 * shine * leaf + 0.045 * graze * (0.3 + leaf) * vec3(0.8, 0.95, 1.1));
  c += skin * (vec3(0.03, 0.046, 0.085) * (0.6 + 0.4 * n.y) + vec3(1.0, 0.56, 0.24) * uLamp * 0.05 * max(n.z, 0.0)) * (1.0 + 0.5 * vein);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }));
  branch.name = 'sleep-branch'; branch.frustumCulled = false; branch.raycast = () => {}; group.add(branch);

  // The same leaves as the moon sees them, laid on the plane of the glass.
  const cast = new THREE.Scene(), caster = new THREE.Mesh(leaves, new THREE.ShaderMaterial({
    side: THREE.DoubleSide, depthTest: false, uniforms: { uTime: shared.uTime },
    vertexShader: `${BRANCH_SWAY}
void main() { vec3 p = swayed(position); vec2 q = p.xy - vec2(${f(MOON_TRAVEL.x / MOON_TRAVEL.z)}, ${f(MOON_TRAVEL.y / MOON_TRAVEL.z)}) * (p.z - ${f(GLASS_Z)});
  gl_Position = vec4((q - vec2(${f(WIN.x0)}, ${f(WIN.y0)})) / vec2(${f(WIN.x1 - WIN.x0)}, ${f(WIN.y1 - WIN.y0)}) * 2.0 - 1.0, 0.0, 1.0); }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  })), eye = new THREE.OrthographicCamera();
  caster.frustumCulled = false; cast.add(caster);

  return {
    group, shadow: shadow.texture,
    /** Paint the land once the renderer exists. */
    prepare(renderer: THREE.WebGLRenderer) {
      if (supportsHdrTargets(renderer)) land.texture.type = THREE.HalfFloatType;
      drawLand(renderer, land);
      this.castShadow(renderer);
    },
    /** Redraws the branch's shadow; a few small triangles into a small picture. */
    castShadow(renderer: THREE.WebGLRenderer) {
      const before = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
      try { renderer.autoClear = true; renderer.setClearColor(0x000000, 0); renderer.setRenderTarget(shadow); renderer.render(cast, eye); }
      finally { renderer.autoClear = auto; renderer.setClearColor(clear, alpha); renderer.setRenderTarget(before); }
    },
    dispose() { land.dispose(); shadow.dispose(); caster.material.dispose(); },
  };
}
