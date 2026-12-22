import * as THREE from 'three';
import { GLSL_NOISE } from '../../../shared/render/glsl';
import { noise3, seeded } from '../../../shared/render/noise';
import { drawSheets } from './kit';
import { mix, SEAT_Z, smooth, streamX, STREAM_HALF, TO_SUN, valley, type Land } from './layout';
import { AIR_GLSL, SKY_GLSL, SUN_COLOR } from './sky';

/*
 * The land beyond the garden wall: terraced paddies, a stream, a hamlet and
 * the wooded hills. It is a scene of its own, drawn only into the kept
 * picture (backdrop.ts), so it can afford tens of thousands of trees, its own
 * sun shadow and long sight lines without costing a single frame.
 */

const EYE = new THREE.Vector3(0, 1.66, SEAT_Z);
const f = (n: number) => n.toFixed(5);

/** Shared by every far material: haze by distance, or (uGeo) what the live pass needs to know. */
const FAR_PARS = /* glsl */ `
varying vec3 vFar;
uniform float uGeo;
${SKY_GLSL}
${AIR_GLSL}
`;
const farFinish = (water: string) => /* glsl */ `
{
  vec3 farRay = vFar - cameraPosition;
  float farDist = length(farRay);
  if (uGeo > 0.5) gl_FragColor = vec4(uGeo > 1.5 ? farDist : log2(max(farDist, 1.0)) / 16.0, ${water}, clamp((vFar.y + 60.0) / 300.0, 0.0, 1.0), 1.0);
  else {
    vec3 clear = morningClear(farDist);
    gl_FragColor = vec4(gl_FragColor.rgb * clear + morningAir(farRay / max(farDist, 1e-3)) * (1.0 - clear), 1.0);
  }
}
`;

const COLUMNS = 360, ROWS = 260, NEAREST = 13.8, FARTHEST = 7200;
/** Column position -1..1 to its bearing: two thirds of the columns fall within the upright picture. */
const bearing = (u: number) => { const a = Math.abs(u); return Math.sign(u) * (a < 0.66 ? a / 0.66 * 0.46 : 0.46 + (a - 0.66) / 0.34 * 0.74); };
const column = (angle: number) => { const a = Math.abs(angle); return Math.sign(angle) * (a < 0.46 ? a / 0.46 * 0.66 : 0.66 + (a - 0.46) / 0.74 * 0.34); };

/** The land on rays around the seat: vertices are spread evenly over the picture, not over the map. */
function surveyLand() {
  const stride = COLUMNS + 1, count = (ROWS + 1) * stride;
  const position = new Float32Array(count * 3), kind = new Float32Array(count * 3);
  const land: Land = { y: 0, forest: 0, base: 0 };
  let k = 0;
  for (let r = 0; r <= ROWS; r++) {
    const reach = NEAREST * Math.pow(FARTHEST / NEAREST, r / ROWS);
    for (let c = 0; c <= COLUMNS; c++, k++) {
      const angle = bearing(c / COLUMNS * 2 - 1), x = Math.sin(angle) * reach, d = Math.cos(angle) * reach;
      valley(x, d, land);
      position[k * 3] = x; position[k * 3 + 1] = land.y; position[k * 3 + 2] = SEAT_Z - d;
      kind[k * 3] = land.forest; kind[k * 3 + 1] = land.base; kind[k * 3 + 2] = x - streamX(d);
    }
  }
  const index = new Uint32Array(ROWS * COLUMNS * 6);
  let i = 0;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLUMNS; c++) {
    const a = r * stride + c, b = a + stride;
    index[i++] = a; index[i++] = a + 1; index[i++] = b; index[i++] = a + 1; index[i++] = b + 1; index[i++] = b;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('aLand', new THREE.BufferAttribute(kind, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeVertexNormals();
  /** Reads the drawn surface back, so what stands on it touches it; far cheaper than asking the valley again. */
  const read = (angle: number, reach: number, out: Land) => {
    const r = THREE.MathUtils.clamp(Math.log(reach / NEAREST) / Math.log(FARTHEST / NEAREST), 0, 0.9999) * ROWS;
    const c = (THREE.MathUtils.clamp(column(angle), -0.9999, 0.9999) + 1) / 2 * COLUMNS;
    const r0 = Math.floor(r), c0 = Math.floor(c), fr = r - r0, fc = c - c0, k0 = r0 * stride + c0;
    const at = (data: Float32Array, o: number) => mix(mix(data[k0 * 3 + o], data[(k0 + 1) * 3 + o], fc), mix(data[(k0 + stride) * 3 + o], data[(k0 + stride + 1) * 3 + o], fc), fr);
    out.y = at(position, 1); out.forest = at(kind, 0); out.base = at(kind, 1);
    return out;
  };
  return { geometry, read };
}
type Survey = ReturnType<typeof surveyLand>;

const LAND_COLOR = /* glsl */ `
float landForest = clamp(vLand.x, 0.0, 1.0), landBase = vLand.y, landAcross = vLand.z;
float landDist = distance(vFar, cameraPosition);
vec3 landP = vFar;
float landWater = 0.0;
vec3 landColor;
{
  // Terraces follow the contours; each step is cut into fields of its own crop.
  float bend = bwNoise(vec3(landP.x * 0.012, 0.0, landP.z * 0.012)) * 1.4 + bwNoise(vec3(landP.x * 0.045, 3.0, landP.z * 0.045)) * 0.34;
  float level = (landBase + bend) / 1.5;
  float step_ = floor(level), rise = fract(level);
  float along = landP.x * 0.6 - landP.z * 0.8 + bwNoise(vec3(landP.x * 0.01, 9.0, landP.z * 0.01)) * 26.0;
  float width = 22.0 + 34.0 * bwHash1(vec3(step_, 3.0, 1.0));
  float slot = along / width + bwHash1(vec3(step_, 7.0, 2.0)) * 5.0;
  float plot = floor(slot), side = fract(slot);
  vec3 pick = bwHash3(vec3(plot, step_, 5.0));
  float aa = max(fwidth(level), 1e-4), ab = max(fwidth(slot), 1e-4);
  float bankWidth = 0.10;
  float bank = 1.0 - smoothstep(bankWidth - aa * 0.5, bankWidth + aa, min(rise, 1.0 - rise));
  bank = max(bank, 1.0 - smoothstep(0.018 - ab * 0.5, 0.018 + ab, min(side, 1.0 - side)));
  // Banks dissolve into the average once they are finer than a pixel.
  bank *= 1.0 - smoothstep(0.35, 1.1, aa);
  vec3 rice = mix(vec3(0.115, 0.235, 0.035), vec3(0.205, 0.330, 0.050), pick.y);
  vec3 barley = mix(vec3(0.300, 0.300, 0.080), vec3(0.420, 0.350, 0.120), pick.y);
  vec3 greens = mix(vec3(0.055, 0.145, 0.040), vec3(0.100, 0.200, 0.045), pick.y);
  vec3 crop = pick.x < 0.50 ? rice : pick.x < 0.66 ? greens : rice * 1.08;
  crop = pick.x > 0.90 ? barley : crop;
  float rows = sin((pick.z > 0.5 ? along : level * 14.0 + along * 0.2) * 3.4);
  float rowsFade = 1.0 - smoothstep(0.4, 1.4, fwidth(along * 3.4));
  crop *= 1.0 + rows * 0.16 * rowsFade * step(0.3, pick.z);
  // Plants of uneven growth, worked in along the rows; nothing here is one flat green.
  float grain = bwNoise(vec3(landP.x * 0.9, 0.0, landP.z * 0.9)) * 0.5 + bwNoise(vec3(landP.x * 2.3, 1.0, landP.z * 2.3)) * 0.5;
  float patchy = bwNoise(vec3(landP.x * 0.13, 2.0, landP.z * 0.13)) * 0.6 + bwNoise(vec3(landP.x * 0.37, 5.0, landP.z * 0.37)) * 0.4;
  crop *= 1.0 + grain * 0.34 * (1.0 - smoothstep(0.8, 3.0, fwidth(landP.x) + fwidth(landP.z) * 0.3)) + patchy * 0.36;
  crop = mix(crop, crop * vec3(1.35, 1.10, 0.75), smoothstep(0.05, 0.6, patchy) * 0.5);
  // Flooded paddies mirror the sky between the young rice.
  float flooded = step(0.66, pick.x) * (1.0 - step(0.90, pick.x)) * (1.0 - bank);
  landWater = flooded * (0.66 - 0.36 * pick.y) * (0.82 + 0.35 * patchy - 0.25 * grain);
  vec3 bankColor = mix(vec3(0.080, 0.150, 0.030), vec3(0.185, 0.225, 0.065), bwNoise(landP * 0.35) * 0.5 + 0.5) * (1.0 + grain * 0.4);
  landColor = mix(crop, bankColor, bank * 0.85);
  // Rough meadow and scrub between the fields and the woods.
  float scrub = smoothstep(0.02, 0.35, landForest + bwNoise(vec3(landP.x * 0.03, 1.0, landP.z * 0.03)) * 0.12);
  vec3 meadow = mix(vec3(0.110, 0.185, 0.040), vec3(0.180, 0.240, 0.060), bwNoise(landP * 0.11) * 0.5 + 0.5) * (0.85 + 0.3 * bwNoise(landP * 0.6));
  landColor = mix(landColor, meadow, scrub);
  landWater *= 1.0 - scrub;
  // The forest floor and, far off, the canopy itself.
  float crowns = bwNoise(landP * 0.085) * 0.55 + bwNoise(landP * 0.21) * 0.45;
  vec3 wood = mix(vec3(0.026, 0.066, 0.017), vec3(0.082, 0.148, 0.030), clamp(crowns * 0.75 + 0.5, 0.0, 1.0));
  wood = mix(wood, vec3(0.115, 0.170, 0.040), smoothstep(0.2, 0.7, bwNoise(landP * 0.017 + 4.0)) * 0.5);
  landColor = mix(landColor, wood, smoothstep(0.35, 0.8, landForest));
  // The stream runs between pale gravel bars.
  float a = abs(landAcross + bwNoise(vec3(landP.x * 0.05, 2.0, landP.z * 0.05)) * 2.6);
  float gravel = 1.0 - smoothstep(${f(STREAM_HALF * 1.35)}, ${f(STREAM_HALF * 2.0)}, a + bwNoise(landP * 0.16) * 3.2);
  float valleyFloor = 1.0 - smoothstep(1500.0, 2100.0, landDist);
  gravel *= valleyFloor;
  float stream = (1.0 - smoothstep(${f(STREAM_HALF * 0.8)}, ${f(STREAM_HALF)}, a)) * valleyFloor;
  landColor = mix(landColor, vec3(0.40, 0.375, 0.32) * (0.86 + 0.28 * bwNoise(landP * 0.9)), gravel * (1.0 - landForest));
  landWater = max(landWater * (1.0 - gravel), stream);
  landColor = mix(landColor, vec3(0.050, 0.095, 0.075), stream);
  // A farm track winds along the foot of the fields.
  float track = abs(landAcross + 30.0 + 9.0 * sin(landP.z * 0.021) + 4.0 * sin(landP.z * 0.05));
  float ta = max(fwidth(landAcross), 1e-3);
  float lane = (1.0 - smoothstep(1.6 - ta * 0.5, 1.6 + ta, track)) * (1.0 - landForest) * valleyFloor;
  landColor = mix(landColor, vec3(0.42, 0.37, 0.28), lane * 0.8); landWater *= 1.0 - lane;
  diffuseColor.rgb = landColor;
}
`;

function landMaterial(geo: { value: number }) {
  const material = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  material.onBeforeCompile = shader => {
    shader.uniforms.uGeo = geo;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aLand; varying vec3 vLand; varying vec3 vFar;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLand = aLand; vFar = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLSL_NOISE}\n${FAR_PARS}\nvarying vec3 vLand;`)
      .replace('#include <color_fragment>', LAND_COLOR)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
{
  // Crowns too far away to stand as trees still catch the sun as humps.
  float hump = smoothstep(0.3, 0.8, landForest) * (1.0 - smoothstep(2600.0, 4800.0, landDist) * 0.8);
  float size = mix(0.085, 0.020, smoothstep(500.0, 3200.0, landDist));
  vec3 e = vec3(0.35 / size * 0.2, 0.0, 0.0);
  vec3 q = landP * size; float s = 0.2;
  float h0 = bwNoise(q) + 0.5 * bwNoise(q * 2.3);
  vec3 g = vec3(bwNoise(q + vec3(s, 0, 0)) + 0.5 * bwNoise((q + vec3(s, 0, 0)) * 2.3), bwNoise(q + vec3(0, s, 0)) + 0.5 * bwNoise((q + vec3(0, s, 0)) * 2.3), bwNoise(q + vec3(0, 0, s)) + 0.5 * bwNoise((q + vec3(0, 0, s)) * 2.3)) - h0;
  normal = normalize(normal - (viewMatrix * vec4(g / s, 0.0)).xyz * 0.55 * hump);
  float field = (1.0 - smoothstep(0.02, 0.35, landForest));
  // Fields lie flat however the land beneath them slopes.
  normal = normalize(mix(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, field * 0.8));
}`)
      .replace('#include <opaque_fragment>', `
if (landWater > 0.0) {
  vec3 ray = normalize(vFar - cameraPosition);
  // Barely ruffled water: it mirrors the bright low sky, broken into streaks.
  float ripple = bwNoise(vec3(landP.x * 0.22, 0.0, landP.z * 0.9)) * 0.045 + bwNoise(vec3(landP.x * 0.8, 1.0, landP.z * 2.6)) * 0.02;
  vec3 mirrored = normalize(vec3(ray.x, abs(ray.y) + 0.035 + abs(ripple), ray.z));
  float fresnel = 0.45 + 0.55 * exp(-abs(ray.y) * 7.0);
  outgoingLight = mix(outgoingLight, morningSky(mirrored) * vec3(0.90, 0.88, 0.80), landWater * fresnel);
}
#include <opaque_fragment>`)
      .replace('#include <dithering_fragment>', farFinish('landWater'));
  };
  material.customProgramCacheKey = () => 'morning-land-v1';
  return material;
}

// ---- Trees ---------------------------------------------------------------------------------------------

const TREE_CELLS = 8;
type Habit = 'round' | 'broken' | 'pine' | 'tall' | 'bush';
const HABITS: Habit[] = ['round', 'broken', 'round', 'broken', 'pine', 'pine', 'tall', 'bush'];
const cellsOf = (habit: Habit) => HABITS.flatMap((h, i) => h === habit ? [i] : []);

/** Trees modelled as sprays of leaves on boughs, seen from the side; rendered once into an atlas. */
function treeSprites() {
  const random = seeded(90210), position: number[] = [], normal: number[] = [], color: number[] = [], index: number[] = [];
  const quad = (x: number, y: number, z: number, n: THREE.Vector3, size: number, c: THREE.Color, stretch = 1) => {
    const base = position.length / 3, spin = random() * 6.283, cs = Math.cos(spin) * size, sn = Math.sin(spin) * size;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      position.push(x + (a * cs - b * sn) * stretch, y + a * sn + b * cs, z);
      normal.push(n.x, n.y, n.z); color.push(c.r, c.g, c.b);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const n = new THREE.Vector3(), c = new THREE.Color(), leafTone = new THREE.Color();
  HABITS.forEach((habit, cell) => {
    const ox = cell * 2 - (TREE_CELLS - 1), pine = habit === 'pine';
    const lean = (random() - 0.5) * 0.24, top = habit === 'bush' ? -0.5 : pine ? 0.55 : 0.2;
    for (let i = 0; i < 40; i++) {
      const t = i / 40;
      n.set(random() * 1.5 - 0.75, 0.1, 0.7).normalize();
      quad(ox + lean * t + Math.sin(t * 7 + cell) * 0.03, -0.99 + (top + 0.99) * t, -0.15, n, 0.038 * (1 - t * 0.6), c.setRGB(pine ? 0.26 : 0.13, pine ? 0.125 : 0.10, 0.07));
    }
    // Boughs first, then the sprays that clothe each of them.
    const boughs: { x: number; y: number; z: number; r: number; flat: number }[] = [];
    const bough = (x: number, y: number, r: number, flat: number) => boughs.push({ x: x + lean * (y + 1) * 0.5, y, z: (random() - 0.4) * 0.34, r, flat });
    if (habit === 'round') for (let i = 0; i < 15; i++) { const a = i * 2.4 + cell, r = Math.sqrt((i + 0.4) / 15) * 0.6; bough(Math.cos(a) * r * 1.05, 0.2 + Math.sin(a) * r * 0.92, 0.2 + random() * 0.13, 0.85); }
    if (habit === 'broken') for (let i = 0; i < 15; i++) { const y = -0.42 + i * 0.088, w = 0.62 * Math.sqrt(Math.max(0.04, 1 - Math.pow((y - 0.05) / 0.86, 2))); bough((random() * 2 - 1) * w, y, 0.15 + random() * 0.15, 0.72); }
    if (pine) for (let i = 0; i < 10; i++) { const t = i / 9; bough((i % 2 ? 1 : -1) * (0.14 + random() * 0.5) * (1 - t * 0.75), -0.12 + t * 0.92, 0.3 - t * 0.1, 0.34); }
    if (habit === 'tall') for (let i = 0; i < 15; i++) { const t = i / 14; bough((random() - 0.5) * 0.3, -0.72 + t * 1.55, 0.25 * Math.sqrt(1 - Math.pow(t * 1.3 - 0.42, 2) * 0.9), 1.1); }
    if (habit === 'bush') for (let i = 0; i < 12; i++) { const a = random() * 3.14, r = Math.sqrt(random()) * 0.68; bough(Math.cos(a) * r, -0.72 + Math.sin(a) * r * 1.9, 0.2 + random() * 0.12, 1.1); }
    if (pine) leafTone.setRGB(0.050, 0.094, 0.040); else if (habit === 'tall') leafTone.setRGB(0.098, 0.165, 0.045);
    else leafTone.setRGB([0.094, 0.066, 0.078, 0.110][cell % 4], [0.150, 0.124, 0.138, 0.158][cell % 4], 0.036);
    for (const b of boughs) for (let s = 0; s < 15; s++) {
      const sy = 1 - 2 * random(), sa = random() * 6.283, sr = Math.sqrt(1 - sy * sy);
      const sx = b.x + Math.cos(sa) * sr * b.r * 0.86, syy = b.y + sy * b.r * 0.86 * b.flat, sz = b.z + Math.abs(Math.sin(sa) * sr) * b.r * 0.8, size = b.r * (0.26 + random() * 0.24);
      const tone = 0.76 + random() * 0.48;
      for (let i = 0; i < 26; i++) {
        const y = 1 - 2 * random(), a = random() * 6.283, r = Math.sqrt(1 - y * y), rx = Math.cos(a) * r, rz = Math.abs(Math.sin(a) * r), out = size * (0.5 + 0.62 * random());
        const x = sx + rx * out, yy = syy + y * out * (pine ? 0.55 : 0.9), z = sz + rz * out;
        // Lit by where the leaf lies on its spray, its bough and the crown; between the boughs it is dark.
        n.set(rx * 0.7 + (x - b.x) / b.r * 0.6 + x * 0.5 + (random() - 0.5) * 0.6, y * 0.7 + (yy - b.y) / b.r * 0.6 + (yy - 0.1) * 0.35 + 0.15, 0.35 + rz * 0.5).normalize();
        const depth = THREE.MathUtils.clamp(0.52 + (z - 0.1) * 1.1 + (yy - b.y) / b.r * 0.24 + y * 0.12, 0.16, 1.15);
        c.copy(leafTone).multiplyScalar(depth * tone * (0.82 + random() * 0.36));
        if (random() < 0.12) c.r *= 1.35;
        quad(ox + THREE.MathUtils.clamp(x, -0.96, 0.96), THREE.MathUtils.clamp(yy, -0.98, 0.97), z, n, (pine ? 0.015 : 0.0185) * (0.7 + random() * 0.6), c, pine ? 1.7 : 1.15);
      }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  return geometry;
}

function spriteTarget() {
  return new THREE.WebGLRenderTarget(256 * TREE_CELLS, 256, { samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.NoColorSpace });
}

function drawSprites(renderer: THREE.WebGLRenderer, color: THREE.WebGLRenderTarget, normal: THREE.WebGLRenderTarget) {
  const geometry = treeSprites();
  const program = (body: string) => new THREE.ShaderMaterial({
    vertexColors: true, side: THREE.DoubleSide, toneMapped: false,
    vertexShader: 'varying vec3 vN, vC; void main() { vN = normal; vC = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vN, vC; void main() { ${body} }`,
  });
  drawSheets(renderer, geometry, TREE_CELLS, 1, [
    { into: color, material: program('gl_FragColor = vec4(sqrt(max(vC, 0.0)), 1.0);'), background: new THREE.Color(0.25, 0.33, 0.17) },
    { into: normal, material: program('gl_FragColor = vec4(normalize(vN) * 0.5 + 0.5, 1.0);'), background: new THREE.Color(0.5, 0.6, 0.95) },
  ]);
  geometry.dispose();
}

/** Plants the woods, the trees among the fields, the thickets by the stream and the hamlet's shade trees. */
function plantTrees(survey: Survey, houses: House[]) {
  const random = seeded(5150), land: Land = { y: 0, forest: 0, base: 0 };
  const at: number[] = [], kind: number[] = [], cells = { round: cellsOf('round'), broken: cellsOf('broken'), pine: cellsOf('pine'), tall: cellsOf('tall'), bush: cellsOf('bush') };
  const pick = (list: number[]) => list[Math.floor(random() * list.length)];
  const add = (x: number, d: number, height: number, habit: Habit) => {
    survey.read(Math.atan2(x, d), Math.hypot(x, d), land);
    at.push(x, land.y - height * 0.05, SEAT_Z - d, height);
    kind.push(pick(cells[habit]), height * (habit === 'tall' ? 0.8 : habit === 'bush' ? 1.9 : 0.95) * (0.8 + random() * 0.4), random(), random());
  };
  const clear = (x: number, d: number) => houses.some(h => Math.hypot(x - h.x, d - h.d) < 9.5);
  // The woods. Even over the picture, not over the map: far crowns stand for a few trees each.
  let guard = 0, woods = 0;
  while (woods < 46000 && guard++ < 240000) {
    const angle = (random() + random() - 1) * 1.02, reach = 230 * Math.pow(3600 / 230, Math.pow(random(), 0.9));
    const x = Math.sin(angle) * reach, d = Math.cos(angle) * reach;
    survey.read(angle, reach, land);
    if (land.forest < 0.32 + random() * 0.4 || clear(x, d)) continue;
    const clump = 1 + smooth(700, 3200, reach) * 2.6, stand = noise3(x * 0.011, 4.4, d * 0.011);
    const dice = random(), habit: Habit = dice < 0.24 + stand * 0.5 ? 'pine' : dice > 0.95 ? 'tall' : dice > 0.6 ? 'round' : 'broken';
    const young = random(), edge = 1 - smooth(0.4, 0.9, land.forest);
    add(x, d, (4.6 + young * young * 7.5) * (1 - edge * 0.35) * clump, habit); woods++;
  }
  // Field trees keep company: small groups on the banks, a few of them grown tall.
  for (let g = 0; g < 210; g++) {
    const angle = (random() * 2 - 1) * 0.95, reach = 240 * Math.pow(6, random()), gx = Math.sin(angle) * reach, gd = Math.cos(angle) * reach;
    const along = random() * 3.14, members = 1 + Math.floor(random() * random() * 9), poplars = random() < 0.12;
    for (let i = 0; i < members; i++) {
      const s = (i - members / 2) * (3.5 + random() * 2), x = gx + Math.cos(along) * s + random() * 2, d = gd + Math.sin(along) * s + random() * 2;
      survey.read(Math.atan2(x, d), Math.hypot(x, d), land);
      if (land.forest > 0.4 || Math.abs(x - streamX(d)) < STREAM_HALF * 2.1 || clear(x, d)) continue;
      const dice = random();
      add(x, d, poplars ? 7 + random() * 4 : dice < 0.5 ? 1.6 + random() * 1.4 : 3 + random() * 4.5, poplars ? 'tall' : dice < 0.5 ? 'bush' : dice < 0.62 ? 'pine' : dice < 0.8 ? 'round' : 'broken');
    }
  }
  // Willows and reeds crowd the stream.
  for (let i = 0; i < 620; i++) {
    const d = 240 + 1300 * Math.pow(random(), 1.5), side = random() < 0.5 ? -1 : 1, x = streamX(d) + side * (STREAM_HALF * 1.9 + Math.pow(random(), 2.4) * 16);
    if (noise3(d * 0.013, side * 3.3, 1.2) < -0.12 || clear(x, d)) continue;
    add(x, d, random() < 0.7 ? 1.2 + random() * 1.8 : 3.5 + random() * 4, random() < 0.7 ? 'bush' : 'round');
  }
  for (const h of houses) for (let i = 0; i < 9; i++) {
    const a = 1.3 + i * 0.42 + random() * 0.4, r = 10 + random() * 9;
    add(h.x + Math.sin(a) * r, h.d - Math.cos(a) * r * 0.9, i % 3 ? 2 + random() * 3 : 6 + random() * 4, i % 3 ? 'broken' : 'round');
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute('aTree', new THREE.InstancedBufferAttribute(new Float32Array(at), 4));
  geometry.setAttribute('aKind', new THREE.InstancedBufferAttribute(new Float32Array(kind), 4));
  geometry.instanceCount = at.length / 4;
  return geometry;
}

const TREE_VERTEX = /* glsl */ `
attribute vec4 aTree;  // foot, height
attribute vec4 aKind;  // atlas cell, width, tone, flip
uniform vec3 uFace;    // zero: turn to the eye; else the direction the light comes from
varying vec2 vTreeUv; varying vec3 vFar; varying vec3 vRight; varying vec3 vToward; varying float vTone; varying float vUpward;
`;
const TREE_PLACE = /* glsl */ `
vec3 treeTo = dot(uFace, uFace) > 0.5 ? vec3(uFace.x, 0.0, uFace.z) : vec3(cameraPosition.x - aTree.x, 0.0, cameraPosition.z - aTree.z);
vToward = normalize(treeTo + vec3(1e-5, 0.0, 0.0));
vRight = vec3(vToward.z, 0.0, -vToward.x);
float flip = aKind.w > 0.5 ? 1.0 : -1.0;
transformed = aTree.xyz + vRight * position.x * aKind.y + vec3(0.0, position.y * aTree.w, 0.0);
vTreeUv = vec2((aKind.x + (position.x * flip + 0.5) * 0.98 + 0.01) / ${TREE_CELLS}.0, uv.y);
vRight *= flip; vTone = aKind.z; vUpward = uv.y; vFar = transformed;
`;

function treeMaterials(color: THREE.Texture, normal: THREE.Texture, geo: { value: number }) {
  const material = new THREE.MeshLambertMaterial({ color: '#ffffff', side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uGeo: geo, tTree: { value: color }, tTreeNormal: { value: normal }, uFace: { value: new THREE.Vector3() } });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${TREE_VERTEX}`)
      .replace('#include <begin_vertex>', `vec3 transformed;\n${TREE_PLACE}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FAR_PARS}\nuniform sampler2D tTree, tTreeNormal; varying vec2 vTreeUv; varying vec3 vRight; varying vec3 vToward; varying float vTone; varying float vUpward;`)
      .replace('#include <color_fragment>', `
vec4 leaf = texture2D(tTree, vTreeUv);
if (leaf.a < 0.45) discard;
diffuseColor.rgb = leaf.rgb * leaf.rgb * mix(vec3(0.98, 1.12, 0.96), vec3(1.90, 1.56, 1.02), vTone);`)
      .replace('#include <normal_fragment_begin>', `
float faceDirection = 1.0;
vec3 treeN = texture2D(tTreeNormal, vTreeUv).xyz * 2.0 - 1.0;
vec3 normal = normalize((viewMatrix * vec4(vRight * treeN.x + vec3(0.0, treeN.y + 0.12, 0.0) + vToward * treeN.z, 0.0)).xyz);
vec3 nonPerturbedNormal = normal;`)
      .replace('#include <opaque_fragment>', `
// A little of the low sun passes through the crown; the foot of the tree stands in its own shade.
outgoingLight += diffuseColor.rgb * vec3(1.10, 0.90, 0.22) * 0.75 * smoothstep(0.35, 0.95, vUpward);
outgoingLight *= mix(0.55, 1.0, smoothstep(0.05, 0.45, vUpward));
#include <opaque_fragment>`)
      .replace('#include <dithering_fragment>', farFinish('0.0'));
  };
  material.customProgramCacheKey = () => 'morning-far-tree-v1';
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  depth.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { tTree: { value: color }, uFace: { value: TO_SUN.clone() } });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${TREE_VERTEX}`)
      .replace('#include <begin_vertex>', `vec3 transformed;\n${TREE_PLACE}`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D tTree; varying vec2 vTreeUv;')
      .replace('#include <map_fragment>', 'if (texture2D(tTree, vTreeUv).a < 0.45) discard;');
  };
  depth.customProgramCacheKey = () => 'morning-far-tree-depth-v1';
  return { material, depth };
}

// ---- The hamlet ----------------------------------------------------------------------------------------

export interface House { x: number; d: number; turn: number; width: number; depth: number; roof: string; chimney?: boolean }
export const HOUSES: House[] = [
  { x: 38, d: 432, turn: -0.42, width: 12, depth: 6.4, roof: '#7b8088', chimney: true },
  { x: 55, d: 448, turn: -0.30, width: 9.5, depth: 5.6, roof: '#83868b' },
  { x: 70, d: 436, turn: -0.62, width: 10, depth: 5.8, roof: '#6d8ca6' },
  { x: 47, d: 470, turn: -0.50, width: 10.5, depth: 6, roof: '#777a80', chimney: true },
  { x: 80, d: 462, turn: -0.35, width: 9, depth: 5.6, roof: '#b9704f' },
  { x: 66, d: 486, turn: -0.60, width: 10, depth: 5.8, roof: '#7b8088' },
  { x: -92, d: 452, turn: -0.4, width: 11, depth: 6.2, roof: '#7b8088', chimney: true },
  { x: -108, d: 470, turn: -0.55, width: 9, depth: 5.6, roof: '#b56a4a' },
];

/** Tiled roofs with a sagging slope and lifted corners over plaster walls. */
function hamletGeometry(houses: House[]) {
  const position: number[] = [], color: number[] = [], part: number[] = [], index: number[] = [], land: Land = { y: 0, forest: 0, base: 0 };
  const matrix = new THREE.Matrix4(), v = new THREE.Vector3(), tint = new THREE.Color();
  for (const h of houses) {
    valley(h.x, h.d, land);
    matrix.compose(new THREE.Vector3(h.x, land.y + 0.35, SEAT_Z - h.d), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), h.turn), new THREE.Vector3(1, 1, 1));
    const put = (x: number, y: number, z: number, c: THREE.Color, kind: number, u: number) => { v.set(x, y, z).applyMatrix4(matrix); position.push(v.x, v.y, v.z); color.push(c.r, c.g, c.b); part.push(kind, u); return position.length / 3 - 1; };
    const W = h.width / 2, D = h.depth / 2, wall = 2.7;
    tint.set('#e6dfcf');
    const corners: [number, number][] = [[-W, -D], [W, -D], [W, D], [-W, D]];
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % 4], length = Math.hypot(bx - ax, bz - az);
      const a = put(ax, -1.2, az, tint, 1, 0), b = put(bx, -1.2, bz, tint, 1, length), c = put(bx, wall, bz, tint, 1, length), d = put(ax, wall, az, tint, 1, 0);
      index.push(a, c, b, a, d, c);
    }
    tint.set(h.roof);
    const over = 1.15, high = h.depth * 0.40, columns = 12, rows = 5, ridge = W * 0.72;
    for (const side of [-1, 1]) {
      const start = position.length / 3;
      for (let r = 0; r <= rows; r++) for (let c = 0; c <= columns; c++) {
        const t = r / rows, u = (c / columns) * 2 - 1;
        const x = u * mix(ridge, W + over, Math.pow(t, 0.8)), lift = Math.pow(Math.abs(u), 5) * 0.55 * t;
        put(x, wall + 0.1 + high * Math.pow(1 - t, 1.35) + lift, side * t * (D + over), tint, 0, x);
      }
      for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
        const a = start + r * (columns + 1) + c, b = a + columns + 1;
        if (side > 0) index.push(a, b, a + 1, a + 1, b, b + 1); else index.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    // Hipped ends close the roof.
    for (const end of [-1, 1]) {
      const apex = put(end * ridge, wall + 0.1 + high, 0, tint, 0, 0), a = put(end * (W + over), wall + 0.65, D + over, tint, 0, D), b = put(end * (W + over), wall + 0.65, -D - over, tint, 0, -D);
      if (end > 0) index.push(apex, a, b); else index.push(apex, b, a);
    }
    if (h.chimney) {
      tint.set('#8d7f70');
      const cx = W * 0.7, cz = -D - 0.5;
      const base = [[-0.45, -0.45], [0.45, -0.45], [0.45, 0.45], [-0.45, 0.45]] as const;
      for (let i = 0; i < 4; i++) { const p = base[i], q = base[(i + 1) % 4]; const a = put(cx + p[0], 0, cz + p[1], tint, 2, 0), b = put(cx + q[0], 0, cz + q[1], tint, 2, 0), c = put(cx + q[0], wall + high + 0.7, cz + q[1], tint, 2, 0), d = put(cx + p[0], wall + high + 0.7, cz + p[1], tint, 2, 0); index.push(a, c, b, a, d, c); }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 2));
  geometry.setIndex(index);
  const flat = geometry.toNonIndexed(); geometry.dispose(); flat.computeVertexNormals();
  return flat;
}

function hamletMaterial(geo: { value: number }) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.uGeo = geo;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aPart; varying vec2 vPart; varying vec3 vFar;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPart = aPart; vFar = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\n${FAR_PARS}\nvarying vec2 vPart;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float across = fwidth(vPart.y);
  if (vPart.x < 0.5) diffuseColor.rgb *= 1.0 + sin(vPart.y * 15.0) * 0.28 * (1.0 - smoothstep(0.08, 0.30, across));
  else if (vPart.x < 1.5) {
    // Papered doors under the eaves, a dado of dark timber at the foot.
    float bay = abs(fract(vPart.y / 2.6) - 0.5) * 2.6, door = step(0.45, fract(floor(vPart.y / 2.6) * 0.381 + 0.3));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.24, 0.15), door * (1.0 - smoothstep(0.78, 0.98, bay)) * 0.55);
  }
}`)
      .replace('#include <dithering_fragment>', farFinish('0.0'));
  };
  material.customProgramCacheKey = () => 'morning-hamlet-v1';
  return material;
}

/** Chimney tops, for the live smoke. */
export function chimneys() {
  const land: Land = { y: 0, forest: 0, base: 0 };
  return HOUSES.filter(h => h.chimney).map(h => {
    valley(h.x, h.d, land);
    const local = new THREE.Vector3(h.width * 0.35, 2.7 + h.depth * 0.4 + 0.9, -h.depth / 2 - 0.5).applyAxisAngle(new THREE.Vector3(0, 1, 0), h.turn);
    return local.add(new THREE.Vector3(h.x, land.y + 0.35, SEAT_Z - h.d));
  });
}

export interface FarLand {
  scene: THREE.Scene;
  /** 1 while the picture's distances are drawn instead of its colours. */
  geo: { value: number };
  /** Draws the tree atlas; needs a live renderer. */
  draw(renderer: THREE.WebGLRenderer): void;
  dispose(): void;
}

export function createFarLand(): FarLand {
  const scene = new THREE.Scene(), geo = { value: 0 };
  const color = spriteTarget(), normal = spriteTarget();
  const sun = new THREE.DirectionalLight(SUN_COLOR, 5.6);
  const middle = new THREE.Vector3(0, -20, SEAT_Z - 760);
  sun.position.copy(middle).addScaledVector(TO_SUN, 1500); sun.target.position.copy(middle);
  sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 1.2; sun.shadow.radius = 1.5;
  Object.assign(sun.shadow.camera, { left: -640, right: 640, top: 420, bottom: -420, near: 200, far: 3000 });
  scene.add(sun, sun.target, new THREE.HemisphereLight(new THREE.Color(0.56, 0.70, 0.94), new THREE.Color(0.24, 0.25, 0.12), 1.35));
  const survey = surveyLand(), land = new THREE.Mesh(survey.geometry, landMaterial(geo));
  land.receiveShadow = land.castShadow = true; land.frustumCulled = false;
  const { material, depth } = treeMaterials(color.texture, normal.texture, geo);
  const trees = new THREE.Mesh(plantTrees(survey, HOUSES), material);
  trees.customDepthMaterial = depth; trees.castShadow = trees.receiveShadow = true; trees.frustumCulled = false;
  const hamlet = new THREE.Mesh(hamletGeometry(HOUSES), hamletMaterial(geo));
  hamlet.castShadow = hamlet.receiveShadow = true; hamlet.frustumCulled = false;
  scene.add(land, trees, hamlet);
  scene.traverse(object => { object.updateMatrixWorld(); });
  return {
    scene, geo,
    draw(renderer) { drawSprites(renderer, color, normal); },
    dispose() {
      for (const mesh of [land, trees, hamlet]) { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }
      depth.dispose(); sun.shadow.dispose(); color.dispose(); normal.dispose();
    },
  };
}
export { EYE };
