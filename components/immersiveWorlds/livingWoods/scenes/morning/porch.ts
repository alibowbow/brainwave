import * as THREE from 'three';
import { noise3, seeded } from '../../../shared/render/noise';
import { edit, leafDepth, leafMaterial, softShadow } from './kit';
import { FLOOR_Y, smooth, TO_SUN } from './layout';
import { CardBatch, CELL } from './leaves';
import { SKY_GLSL } from './sky';

/*
 * The porch: worn boards, round posts and rafters, and the low table with the
 * morning tea. Everything here stands under one roof, so it shares one light:
 * sun through moving leaves, sky from the open side only, and reflections of
 * what is really around it (bright garden before, dark roof above).
 */

/** The tea things are a little larger than life, to be read on a small screen. */
const SERVED = 1.14;

export const TABLE_Y = 0.74;
export const TABLE = { near: 4.02, far: 2.56, half: 0.98 };

const V = (v: THREE.Vector3) => `vec3(${v.x.toFixed(5)}, ${v.y.toFixed(5)}, ${v.z.toFixed(5)})`;

/** Leaf shade that wanders over whatever stands on the porch. */
export const DAPPLE_GLSL = /* glsl */ `
uniform sampler2D tDapple; uniform float uDappleTime;
float dapple(vec3 p) {
  // Seen from the sun the whole porch is one screen; two boughs slide across each other on it.
  const vec3 sun = ${V(TO_SUN)};
  vec2 q = vec2(p.z - p.x * sun.z / sun.x, p.y - p.x * sun.y / sun.x);
  float t = uDappleTime;
  vec2 swing = vec2(sin(t * 0.61) * 0.022 + sin(t * 1.37 + 1.3) * 0.008, sin(t * 0.47 + 0.8) * 0.016);
  float a = texture2D(tDapple, q * 0.52 + swing + vec2(0.13, 0.33)).r;
  float b = texture2D(tDapple, q * 0.71 - swing.yx * 1.3 + vec2(0.57, 0.11 + sin(t * 0.83) * 0.007)).g;
  return mix(0.05, 1.0, a * (0.35 + 0.65 * b));
}
`;

export interface PorchLight {
  time: { value: number };
  dapple: THREE.Texture;
  /** Things standing on the table (world x, z, foot radius, body radius): they ground themselves on wood and cloth. */
  standing: { value: THREE.Vector4[] };
}

const CONTACT_GLSL = /* glsl */ `
uniform vec4 uStanding[3];
/** x: sky left beside the things on the table, y: sun left behind their feet, finer than the shadow map can tell. */
vec2 contact(vec3 p) {
  vec2 left = vec2(1.0);
  if (abs(p.y - ${TABLE_Y.toFixed(3)}) > 0.02) return left;
  vec2 away = normalize(vec2(${(-TO_SUN.x).toFixed(4)}, ${(-TO_SUN.z).toFixed(4)}));
  for (int i = 0; i < 3; i++) {
    vec4 s = uStanding[i]; vec2 q = p.xz - s.xy;
    float d = s.w / sqrt(dot(q, q) + s.w * s.w);
    left.x *= 1.0 - 0.80 * d * d * d;
    q -= away * clamp(dot(q, away), 0.0, s.w * 0.85);
    left.y *= smoothstep(s.z * 0.92, s.z * 1.22, length(q));
  }
  return left;
}
`;

/** Puts a material under the roof. Its reflections come from `envMap`, its ambient light from the open side. */
export function underRoof<T extends THREE.MeshStandardMaterial>(material: T, light: PorchLight, table = false, glazed = false): T {
  edit(material, `under-roof-${table}-${glazed}`, shader => {
    Object.assign(shader.uniforms, { tDapple: { value: light.dapple }, uDappleTime: light.time, uStanding: light.standing });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPorch;').replace('#include <project_vertex>', '#include <project_vertex>\nvPorch = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vPorch;\n${DAPPLE_GLSL}${table ? CONTACT_GLSL : ''}`)
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(/directLight\.color \*= \( directLight\.visible && receiveShadow \) \? (getShadow\( directionalShadowMap[^;]*) : 1\.0;/, `directLight.color *= $1 * dapple(vPorch)${table ? ' * contact(vPorch).y' : ''};`))
      .replace('#include <lights_fragment_maps>', THREE.ShaderChunk.lights_fragment_maps.replace(/iblIrradiance \+= getIBLIrradiance\( geometryNormal \);/, ''))
      .replace('#include <lights_fragment_end>', /* glsl */ `#include <lights_fragment_end>
{
  vec3 facing = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  float open = 0.52 + 0.72 * clamp(dot(facing, vec3(-0.40, 0.42, -0.81)), 0.0, 1.0) + 0.14 * clamp(facing.y, 0.0, 1.0);
  // Sunlit boards and grass throw a warm light back up under the roof.
  ${glazed ? '// The sunlit cloth and table light a pot from below and before; a thin glaze carries some of it round.\n  open += 0.42 + 0.50 * clamp(0.35 - facing.y, 0.0, 1.0);' : ''}
  ${table ? 'open *= contact(vPorch).x; reflectedLight.indirectSpecular *= contact(vPorch).x;' : ''}
  reflectedLight.indirectDiffuse *= open * mix(1.0, 0.86, smoothstep(0.6, 5.0, vPorch.z)) * mix(${glazed ? 'vec3(1.06, 1.0, 1.22)' : 'vec3(1.20, 1.0, 0.76)'}, vec3(1.04, 1.0, 0.95), clamp(facing.y * 0.5 + 0.5, 0.0, 1.0));
}`);
  });
  return softShadow(material);
}

/** What a glazed bowl on the table sees around it. */
const AROUND = /* glsl */ `
${SKY_GLSL}
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float side = smoothstep(0.35, 0.75, -d.x) * (1.0 - smoothstep(0.2, 0.75, d.z));
  float front = max((1.0 - smoothstep(-0.25, 0.20, d.z)), side);
  float up = d.y;
  vec3 sky = morningSky(normalize(vec3(d.x, max(up, 0.02), d.z))) * 1.15 + vec3(0.12);
  vec3 hills = mix(vec3(0.115, 0.195, 0.085), vec3(0.30, 0.44, 0.50), smoothstep(-0.02, 0.16, up));
  vec3 lawn = vec3(0.150, 0.235, 0.070);
  vec3 view = mix(lawn, hills, smoothstep(-0.20, -0.04, up));
  view = mix(view, sky, smoothstep(0.13, 0.20, up));
  vec3 roof = vec3(0.105, 0.070, 0.044), room = vec3(0.150, 0.118, 0.085), boards = vec3(0.115, 0.075, 0.045);
  vec3 inside = mix(boards, mix(room, roof, smoothstep(0.25, 0.7, up)), smoothstep(-0.35, 0.0, up));
  float eave = 1.0 - smoothstep(0.50, 0.60, up);
  gl_FragColor = vec4(mix(inside, view, front * eave), 1.0);
}`;

export function bakePorchProbe(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene(), pmrem = new THREE.PMREMGenerator(renderer);
  const material = new THREE.ShaderMaterial({ side: THREE.BackSide, toneMapped: false, depthWrite: false, fragmentShader: AROUND, vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }' });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(5, 48, 32), material); scene.add(dome);
  const shadows = renderer.shadowMap.needsUpdate;
  const target = pmrem.fromScene(scene, 0.01, 0.1, 20);
  renderer.shadowMap.needsUpdate = shadows;
  dome.geometry.dispose(); material.dispose(); pmrem.dispose();
  return target;
}

// ---- Timber ---------------------------------------------------------------------------------------------

/**
 * Wood by the metre: `aGrain` runs along the board (x), across it (y) and
 * numbers the piece (z). `worn` greys and dulls it, `boards` cuts gaps.
 */
function woodMaterial(wood: THREE.Texture, noise: THREE.Texture, light: PorchLight, o: { key: string; pale: THREE.Color; dark: THREE.Color; rough: number; worn: number; gaps: number; relief: number; shine: number }) {
  const material = new THREE.MeshStandardMaterial({ roughness: o.rough, metalness: 0, envMapIntensity: o.shine });
  edit(material, `wood-${o.key}`, shader => {
    Object.assign(shader.uniforms, { tWood: { value: wood }, tNoise: { value: noise }, uPale: { value: o.pale }, uDark: { value: o.dark }, uWorn: { value: new THREE.Vector3(o.worn, o.gaps, o.relief) } });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aGrain; attribute vec3 aAlong; varying vec3 vGrain, vAlong, vAcross;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvGrain = aGrain; vAlong = normalMatrix * aAlong; vAcross = normalMatrix * cross(normal, aAlong);');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', /* glsl */ `#include <common>
varying vec3 vGrain, vAlong, vAcross;
uniform sampler2D tWood, tNoise; uniform vec3 uPale, uDark, uWorn;
vec4 woodAt; float woodRough; float woodGap;`)
      .replace('#include <color_fragment>', /* glsl */ `
{
  // 2.4 m along the tile, three boards of 0.2 m across it; every piece starts somewhere else.
  float shift = vGrain.z * 0.381966;
  vec2 at = vec2(vGrain.x / 2.4 + shift * 1.7, vGrain.y / 0.6 + floor(shift * 3.0) / 3.0);
  woodAt = texture2D(tWood, at);
  vec4 stain = texture2D(tNoise, vec2(vGrain.x * 0.45 + shift, vGrain.y * 0.9)), rub = texture2D(tNoise, vec2(vGrain.x * 1.7, vGrain.y * 4.1) + shift);
  float tone = clamp(woodAt.b + (stain.r - 0.5) * 0.34, 0.0, 1.0);
  vec3 c = mix(uPale, uDark, tone * tone * (3.0 - 2.0 * tone));
  c *= 1.0 - woodAt.a * 0.42;
  c = mix(c, vec3(dot(c, vec3(0.35, 0.45, 0.2))) * vec3(1.10, 1.0, 0.88), uWorn.x * (0.45 + 0.55 * stain.g));
  c *= 1.0 - 0.30 * smoothstep(0.55, 0.80, stain.b * 0.6 + rub.b * 0.4) * uWorn.x;
  // The joints: a dark line with a rolled edge on either side.
  float board = abs(fract(vGrain.y / 0.2 + 0.5) - 0.5) * 0.2, w = fwidth(vGrain.y);
  woodGap = uWorn.y * (1.0 - smoothstep(0.0012, 0.0012 + max(w, 0.0014), board));
  float roll = uWorn.y * (1.0 - smoothstep(0.0, 0.007 + w, board));
  c *= (1.0 - 0.88 * woodGap) * (1.0 - 0.22 * roll);
  diffuseColor.rgb = c;
  woodRough = clamp(roughness + (stain.g - 0.5) * 0.26 + (rub.r - 0.5) * 0.14 + woodAt.a * 0.25 - tone * 0.06 + roll * 0.2, 0.08, 1.0);
}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = woodRough;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `
{
  vec2 bend = (woodAt.rg - 0.5) * uWorn.z;
  // Boards cup a little with the years.
  bend.y += (fract(vGrain.y / 0.2) - 0.5) * 0.055 * uWorn.y;
  normal = normalize(normal - normalize(vAlong) * bend.x - normalize(vAcross) * bend.y);
}`);
  });
  return underRoof(material, light, o.key === 'table');
}

interface Piece { geometry: THREE.BufferGeometry; along: THREE.Vector3 }
/** Merges timbers, giving each its grain coordinates from its own axis. */
function joinTimber(pieces: Piece[]) {
  const position: number[] = [], normal: number[] = [], grain: number[] = [], along: number[] = [], index: number[] = [];
  const p = new THREE.Vector3(), n = new THREE.Vector3(), across = new THREE.Vector3(), third = new THREE.Vector3();
  pieces.forEach(({ geometry, along: axis }, id) => {
    const base = position.length / 3, a = geometry.attributes.position, b = geometry.attributes.normal, own = geometry.index!;
    across.set(0, 1, 0); if (Math.abs(axis.y) > 0.8) across.set(0, 0, 1);
    third.crossVectors(axis, across).normalize(); across.crossVectors(third, axis).normalize();
    for (let i = 0; i < a.count; i++) {
      p.fromBufferAttribute(a, i); n.fromBufferAttribute(b, i);
      position.push(p.x, p.y, p.z); normal.push(n.x, n.y, n.z); along.push(axis.x, axis.y, axis.z);
      // The face decides which way the board is wide.
      const flat = Math.abs(n.dot(across)) > Math.abs(n.dot(third));
      grain.push(p.dot(axis), flat ? p.dot(third) : p.dot(across), id);
    }
    for (let i = 0; i < own.count; i++) index.push(base + own.getX(i));
    geometry.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  out.setAttribute('aGrain', new THREE.Float32BufferAttribute(grain, 3)); out.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 3)); out.setIndex(index);
  return out;
}

/** A box with softly rounded edges; the rounding is what catches the light. */
function plank(width: number, height: number, depth: number, round: number) {
  const n = 3, geometry = new THREE.BoxGeometry(1, 1, 1, 2 * n + 1, 2 * n + 1, 2 * n + 1), p = geometry.attributes.position as THREE.BufferAttribute, q = geometry.attributes.normal as THREE.BufferAttribute;
  const half = [width / 2, height / 2, depth / 2], v = new THREE.Vector3(), core = new THREE.Vector3();
  const spread = (t: number, h: number) => { const k = Math.round((t + 0.5) * (2 * n + 1)); return k <= n ? -h + round * (k / n) : h - round * ((2 * n + 1 - k) / n); };
  for (let i = 0; i < p.count; i++) {
    v.set(spread(p.getX(i), half[0]), spread(p.getY(i), half[1]), spread(p.getZ(i), half[2]));
    core.set(THREE.MathUtils.clamp(v.x, -half[0] + round, half[0] - round), THREE.MathUtils.clamp(v.y, -half[1] + round, half[1] - round), THREE.MathUtils.clamp(v.z, -half[2] + round, half[2] - round));
    v.sub(core); if (v.lengthSq() < 1e-12) v.fromBufferAttribute(q, i); v.normalize();
    q.setXYZ(i, v.x, v.y, v.z); p.setXYZ(i, core.x + v.x * round, core.y + v.y * round, core.z + v.z * round);
  }
  return geometry;
}
const moved = (geometry: THREE.BufferGeometry, x: number, y: number, z: number) => geometry.translate(x, y, z);

function structure() {
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), random = seeded(202);
  const floor: Piece[] = [], frame: Piece[] = [];
  floor.push({ geometry: moved(plank(12, 0.05, 5.6, 0.012), 0, FLOOR_Y - 0.025, 0.62 + 2.8), along: Z });
  frame.push({ geometry: moved(plank(12, 0.17, 0.10, 0.012), 0, FLOOR_Y - 0.14, 0.72), along: X });
  for (const x of [-2.15, 2.3]) {
    const post = new THREE.CylinderGeometry(0.098, 0.108, 3.2, 28, 8); frame.push({ geometry: moved(post, x, FLOOR_Y + 1.6, 0.92), along: Y });
  }
  const beam = new THREE.CylinderGeometry(0.115, 0.115, 13, 28, 1); beam.rotateZ(Math.PI / 2); frame.push({ geometry: moved(beam, 0, 3.42, 0.92), along: X });
  frame.push({ geometry: moved(plank(13, 0.16, 0.07, 0.012), 0, 3.23, 0.92), along: X });
  // Rafters run out over the garden, round and slightly unequal, under a board ceiling.
  const slope = -0.20, dir = new THREE.Vector3(0, Math.sin(slope), -Math.cos(slope));
  for (let i = -15; i <= 15; i++) {
    const r = 0.052 + random() * 0.008, rafter = new THREE.CylinderGeometry(r * 0.92, r, 3.6, 16, 1);
    rafter.rotateX(-Math.PI / 2 + slope); rafter.translate(i * 0.36 + (random() - 0.5) * 0.03, 3.42, 1.28);
    frame.push({ geometry: rafter, along: dir });
  }
  const roof = plank(13, 0.03, 3.75, 0.006); roof.rotateX(slope); roof.translate(0, 3.492, 1.28);
  // The batten that ties the rafter ends together.
  const batten = plank(13, 0.075, 0.05, 0.008); batten.rotateX(slope); batten.translate(0, 3.115, -0.49); frame.push({ geometry: batten, along: X });
  frame.push({ geometry: roof, along: X });
  return { floor: joinTimber(floor), frame: joinTimber(frame) };
}

function tableGeometry() {
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
  const { near, far, half } = TABLE, middle = (near + far) / 2, pieces: Piece[] = [];
  pieces.push({ geometry: moved(plank(half * 2, 0.044, near - far, 0.011), 0, TABLE_Y - 0.022, middle), along: X });
  for (const s of [-1, 1]) {
    pieces.push({ geometry: moved(plank(half * 2 - 0.22, 0.085, 0.026, 0.006), 0, TABLE_Y - 0.087, middle + s * ((near - far) / 2 - 0.10)), along: X });
    pieces.push({ geometry: moved(plank(0.026, 0.085, near - far - 0.24, 0.006), s * (half - 0.12), TABLE_Y - 0.087, middle), along: Z });
    for (const t of [-1, 1]) pieces.push({ geometry: moved(plank(0.062, TABLE_Y - FLOOR_Y - 0.05, 0.062, 0.012), s * (half - 0.12), (TABLE_Y + FLOOR_Y) / 2 - 0.025, middle + t * ((near - far) / 2 - 0.10)), along: Y });
  }
  return joinTimber(pieces);
}

// ---- Cloth ----------------------------------------------------------------------------------------------

/** A ramie tea cloth lying on the table: nearly flat, with the folds it was put away in. */
function clothGeometry(width: number, depth: number) {
  const nx = 64, nz = 40, geometry = new THREE.PlaneGeometry(width, depth, nx, nz); geometry.rotateX(-Math.PI / 2);
  const p = geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), u = x / width * 2, v = z / depth * 2;
    const fold = Math.exp(-Math.pow(x / 0.006, 2)) * 0.0026 + Math.exp(-Math.pow((x - width / 4) / 0.006, 2)) * 0.0018 + Math.exp(-Math.pow((x + width / 4) / 0.006, 2)) * 0.0018 + Math.exp(-Math.pow((z + 0.01) / 0.006, 2)) * 0.0018;
    const rest = 0.0022 + Math.max(0, noise3(x * 7, 1.3, z * 5)) * 0.0045 * smooth(0.25, 1, Math.max(Math.abs(u), Math.abs(v))) + fold;
    p.setXYZ(i, x + noise3(z * 6, 3.1, x > 0 ? 1 : 0) * 0.004 * Math.pow(Math.abs(u), 6), rest, z + noise3(x * 5, 6.1, z > 0 ? 1 : 0) * 0.004 * Math.pow(Math.abs(v), 6));
  }
  geometry.computeVertexNormals();
  return geometry;
}

function clothMaterial(linen: THREE.Texture, light: PorchLight) {
  const material = new THREE.MeshStandardMaterial({ color: '#e9e2d2', roughness: 0.92, metalness: 0, envMapIntensity: 0.25, side: THREE.DoubleSide });
  edit(material, 'ramie', shader => {
    shader.uniforms.tLinen = { value: linen };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vCloth; varying vec3 vWarp, vWeft;').replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvCloth = uv; vWarp = normalMatrix * vec3(1.0, 0.0, 0.0); vWeft = normalMatrix * vec3(0.0, 0.0, -1.0);');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vCloth; varying vec3 vWarp, vWeft; uniform sampler2D tLinen; vec4 thread;')
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
{
  vec2 size = vec2(0.70, 0.44);
  thread = texture2D(tLinen, vCloth * size / 0.062);
  diffuseColor.rgb *= (0.80 + 0.30 * thread.b) * (0.62 + 0.38 * thread.a);
  // A hem, and one line of indigo stitching inside it.
  vec2 rim = min(vCloth, 1.0 - vCloth) * size; float in_ = min(rim.x, rim.y), w = max(fwidth(in_), 1e-5);
  diffuseColor.rgb *= 1.0 - 0.16 * (1.0 - smoothstep(0.0008, 0.0008 + w, abs(in_ - 0.0105)));
  float run = rim.x < rim.y ? vCloth.y * size.y : vCloth.x * size.x;
  float stitch = (1.0 - smoothstep(0.0009, 0.0009 + w, abs(in_ - 0.0165))) * smoothstep(0.30, 0.42, abs(fract(run / 0.0085) - 0.5) + 0.18);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.085, 0.20), stitch * 0.85);
}`).replace('#include <normal_fragment_maps>', 'normal = normalize(normal + (vWarp * (thread.r - 0.5) + vWeft * (thread.g - 0.5)) * 0.75);');
  });
  return underRoof(material, light, true);
}

// ---- Tea things -----------------------------------------------------------------------------------------

const CURVE = (points: [number, number][], n: number) => new THREE.SplineCurve(points.map(([x, y]) => new THREE.Vector2(x, y))).getPoints(n).map(p => new THREE.Vector2(Math.max(p.x, 0), p.y));
/** Straight runs keep their corners; only what lies between them is curved. */
const PROFILE = (...parts: [number, number][][]) => parts.flatMap((part, i) => { const run = part.length > 2 ? CURVE(part, part.length * 5) : part.map(([x, y]) => new THREE.Vector2(x, y)); return i ? run.slice(1) : run; });

export const BOWL = { rim: 0.066, tea: 0.0585, teaY: 0.046 };

function bowlGeometry() {
  return new THREE.LatheGeometry(PROFILE(
    [[0.0, 0.006], [0.021, 0.006]], [[0.021, 0.006], [0.0225, 0.0]], [[0.0225, 0.0], [0.0265, 0.0]], [[0.0265, 0.0], [0.0275, 0.0085]],
    [[0.0275, 0.0085], [0.040, 0.0145], [0.0535, 0.028], [0.0622, 0.046], [0.0660, 0.0610]],
    [[0.0660, 0.0610], [0.0656, 0.0628], [0.0640, 0.0632], [0.0628, 0.0618]],
    [[0.0628, 0.0618], [0.0592, 0.046], [0.0505, 0.0295], [0.036, 0.0165], [0.018, 0.0118], [0, 0.0110]],
  ), 80);
}
function saucerGeometry() {
  return new THREE.LatheGeometry(PROFILE(
    [[0, 0.003], [0.036, 0.003]], [[0.036, 0.003], [0.037, 0]], [[0.037, 0], [0.042, 0]],
    [[0.042, 0], [0.062, 0.004], [0.083, 0.0105], [0.0945, 0.0165]], [[0.0945, 0.0165], [0.0955, 0.018], [0.0940, 0.0192]],
    [[0.0940, 0.0192], [0.080, 0.0145], [0.060, 0.0085], [0.040, 0.0070], [0, 0.0068]],
  ), 80);
}

/**
 * Celadon: a jade glaze that is thin and pale on every edge, pools deep in the
 * hollows, and carries a fine net of crackle.
 */
function celadon(noise: THREE.Texture, light: PorchLight, o: { key: string; color: THREE.Color; pool: string; uneven?: number }) {
  const material = new THREE.MeshStandardMaterial({ color: o.color, roughness: 0.16, metalness: 0, envMapIntensity: 1.0 });
  edit(material, `celadon-${o.key}`, shader => {
    shader.uniforms.tNoise = { value: noise };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPot; varying vec2 vTurn;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvPot = position; vTurn = uv;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vPot; varying vec2 vTurn; uniform sampler2D tNoise;')
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
{
  vec4 a = texture2D(tNoise, vec2(vTurn.x * 2.0, vPot.y * 5.0)), b = texture2D(tNoise, vPot.xz * 9.0 + vPot.y * 7.0);
  float pool = clamp(${o.pool} + (a.r - 0.5) * ${(o.uneven ?? 0.30).toFixed(2)}, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb * vec3(1.10, 1.05, 1.02), diffuseColor.rgb * vec3(0.58, 0.76, 0.68), pool);
  diffuseColor.rgb *= 0.94 + 0.12 * b.g;
  float edge = length(vPot.xz);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.55, 0.42), (1.0 - smoothstep(0.0, 0.0030, vPot.y)) * 0.7);
}`).replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness + (texture2D(tNoise, vPot.xz * 14.0 + vPot.y * 9.0).r - 0.5) * 0.10;');
  });
  return underRoof(material, light, false, true);
}

function potGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(new THREE.LatheGeometry(PROFILE([[0, 0.002], [0.036, 0.002]], [[0.036, 0.002], [0.040, 0]], [[0.040, 0], [0.043, 0.004], [0.058, 0.014], [0.0705, 0.034], [0.0725, 0.052], [0.066, 0.071], [0.050, 0.085], [0.036, 0.0895]], [[0.036, 0.0895], [0.034, 0.089], [0.032, 0.086]]), 80));
  const cover = new THREE.LatheGeometry(PROFILE([[0.0385, 0.0885], [0.0395, 0.0905], [0.037, 0.0935], [0.024, 0.0995], [0.0095, 0.1025], [0.0062, 0.1045]], [[0.0062, 0.1045], [0.0068, 0.1085], [0.0105, 0.1130], [0.0098, 0.1185], [0.0052, 0.1212], [0, 0.1216]]), 48);
  parts.push(cover);
  // Spout and side handle, as tubes of changing girth.
  const tube = (points: THREE.Vector3[], girth: (t: number) => [number, number], open: boolean) => {
    const curve = new THREE.CatmullRomCurve3(points), rings = 30, sides = 20, position: number[] = [], index: number[] = [], up = new THREE.Vector3(0, 1, 0);
    for (let r = 0; r <= rings; r++) {
      const t = r / rings, c = curve.getPoint(t), d = curve.getTangent(t), side = new THREE.Vector3().crossVectors(d, up).normalize(), top = new THREE.Vector3().crossVectors(side, d), [a, b] = girth(t);
      for (let s = 0; s < sides; s++) { const k = s / sides * Math.PI * 2, q = c.clone().addScaledVector(side, Math.cos(k) * a).addScaledVector(top, Math.sin(k) * b); position.push(q.x, q.y, q.z); }
    }
    for (let r = 0; r < rings; r++) for (let s = 0; s < sides; s++) { const a = r * sides + s, b = r * sides + (s + 1) % sides; index.push(a, b, a + sides, b, b + sides, a + sides); }
    if (!open) { const end = curve.getPoint(1), at = position.length / 3; position.push(end.x, end.y, end.z); for (let s = 0; s < sides; s++) index.push(rings * sides + s, rings * sides + (s + 1) % sides, at); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setIndex(index); g.computeVertexNormals();
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(position.length / 3 * 2), 2));
    return g;
  };
  parts.push(tube([new THREE.Vector3(0.050, 0.040, 0), new THREE.Vector3(0.078, 0.048, 0), new THREE.Vector3(0.094, 0.068, 0), new THREE.Vector3(0.110, 0.088, 0)], t => [0.0165 - t * 0.0095, 0.0185 - t * 0.0115], true));
  parts.push(tube([new THREE.Vector3(-0.012, 0.058, 0.060), new THREE.Vector3(-0.018, 0.062, 0.088), new THREE.Vector3(-0.024, 0.069, 0.118), new THREE.Vector3(-0.029, 0.074, 0.142)], t => [0.0105 + Math.sin(t * 2.6) * 0.003 - Math.pow(t, 8) * 0.006, 0.0105 + Math.sin(t * 2.6) * 0.003 - Math.pow(t, 8) * 0.006], false));
  return parts;
}

function vaseGeometry() {
  return new THREE.LatheGeometry(PROFILE([[0, 0.002], [0.020, 0.002]], [[0.020, 0.002], [0.0225, 0]], [[0.0225, 0], [0.030, 0.007], [0.0455, 0.030], [0.0475, 0.050], [0.038, 0.073], [0.0185, 0.090], [0.0140, 0.104], [0.0158, 0.119], [0.0190, 0.1255]], [[0.0190, 0.1255], [0.0183, 0.1268], [0.0165, 0.1258]], [[0.0165, 0.1258], [0.0118, 0.104], [0.0118, 0.094]]), 60);
}

export interface Porch {
  root: THREE.Group;
  /** The part that comes nearer or farther with the shape of the screen. */
  table: THREE.Group;
  cup: THREE.Group;
  /** Materials that mirror the porch probe. */
  mirrors: THREE.MeshStandardMaterial[];
  light: PorchLight;
  /** Sets the table `z` metres nearer (+) or farther (-). */
  ground(z: number): void;
}

export function createPorch(o: { wood: THREE.Texture; noise: THREE.Texture; linen: THREE.Texture; dapple: THREE.Texture; leaf: { map: THREE.Texture; normals: THREE.Texture }; time: { value: number } }): Porch {
  const root = new THREE.Group(), table = new THREE.Group(), cup = new THREE.Group(), light: PorchLight = { time: o.time, dapple: o.dapple, standing: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] } };
  const mirrors: THREE.MeshStandardMaterial[] = [];
  const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, cast = true) => {
    const mesh = new THREE.Mesh(geometry, material); mesh.castShadow = cast; mesh.receiveShadow = true; parent.add(mesh);
    if (!mirrors.includes(material)) mirrors.push(material);
    return mesh;
  };
  const rgb = (r: number, g: number, b: number) => new THREE.Color(r, g, b);
  const { floor, frame } = structure();
  add(root, floor, woodMaterial(o.wood, o.noise, light, { key: 'floor', pale: rgb(0.38, 0.255, 0.145), dark: rgb(0.165, 0.095, 0.048), rough: 0.46, worn: 0.45, gaps: 1, relief: 0.7, shine: 0.55 }));
  add(root, frame, woodMaterial(o.wood, o.noise, light, { key: 'frame', pale: rgb(0.31, 0.195, 0.115), dark: rgb(0.125, 0.070, 0.040), rough: 0.66, worn: 0.55, gaps: 0, relief: 0.9, shine: 0.5 }), false);
  add(table, tableGeometry(), woodMaterial(o.wood, o.noise, light, { key: 'table', pale: rgb(0.50, 0.305, 0.140), dark: rgb(0.200, 0.098, 0.036), rough: 0.36, worn: 0.06, gaps: 0.55, relief: 0.34, shine: 0.62 }));
  root.add(table);

  const cloth = add(table, clothGeometry(0.70, 0.44), clothMaterial(o.linen, light)); cloth.position.set(-0.02, TABLE_Y, 3.43); cloth.rotation.y = 0.055;
  const jade = rgb(0.55, 0.71, 0.56);
  const bowl = celadon(o.noise, light, { key: 'bowl', color: jade, pool: '(1.0 - smoothstep(0.020, 0.052, length(vPot.xz))) * (1.0 - smoothstep(0.014, 0.030, vPot.y)) + (1.0 - smoothstep(0.004, 0.012, vPot.y)) * 0.6 - smoothstep(0.0575, 0.0625, vPot.y) * 0.8' });
  const dish = celadon(o.noise, light, { key: 'dish', color: jade, pool: '(1.0 - smoothstep(0.046, 0.060, length(vPot.xz))) * 0.8 - smoothstep(0.088, 0.094, length(vPot.xz)) * 0.8', uneven: 0.06 });
  const pot = celadon(o.noise, light, { key: 'pot', color: jade, pool: '(1.0 - smoothstep(0.004, 0.022, vPot.y)) * 0.8 + (1.0 - smoothstep(0.0, 0.004, abs(vPot.y - 0.0895))) * 0.8 - (1.0 - smoothstep(0.0, 0.004, abs(vPot.y - 0.0925))) * 0.5' });
  for (const m of [bowl, dish]) m.side = THREE.DoubleSide;
  // The dish is too shallow for the shadow map to shade itself; its contact shade grounds it.
  add(cup, saucerGeometry(), dish, false);
  const bowlMesh = add(cup, bowlGeometry(), bowl); bowlMesh.position.y = 0.0066;
  cup.position.set(0.095, TABLE_Y + 0.0035, 3.53); cup.scale.setScalar(SERVED); table.add(cup);
  const teapot = new THREE.Group(); for (const part of potGeometry()) add(teapot, part, pot);
  teapot.position.set(-0.190, TABLE_Y + 0.0035, 3.33); teapot.scale.setScalar(SERVED); teapot.rotation.y = -0.42; table.add(teapot);

  // A small white vase with what was picked on the way in.
  const white = new THREE.MeshStandardMaterial({ color: '#e8e6df', roughness: 0.2, metalness: 0, envMapIntensity: 0.9, side: THREE.DoubleSide });
  const vase = new THREE.Group(); add(vase, vaseGeometry(), underRoof(white, light, false, true)); vase.position.set(0.385, TABLE_Y, 3.02); vase.scale.setScalar(1.08); table.add(vase);
  const cards = new CardBatch(), random = seeded(515), v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z), heart = v(0, 0.15, 0);
  const phase: [number, number] = [0.4, 1.1], bend = (h: number): [number, number, number] => [0, Math.pow(Math.max(0, h - 0.12) / 0.16, 1.5) * 0.16, 0.05];
  const tubes: THREE.BufferGeometry[] = [];
  const flower = (lx: number, h: number, lz: number, size: number, face: THREE.Vector3) => {
    const root = v(lx, h, lz), up = v(0, 1, 0).addScaledVector(face.normalize(), -face.y).normalize();
    cards.add({ root, up, face, size, cell: CELL.daisy, heart, round: 0.2, color: rgb(1.05, 1.05, 1.05), wind: bend(h), phase, rise: 0.5, droop: 0.05 });
    const neck = root.clone().addScaledVector(face, -0.004), curve = new THREE.QuadraticBezierCurve3(v(lx * 0.12, 0.085, lz * 0.12), v(lx * 0.45, h * 0.72, lz * 0.45), neck);
    const tube = new THREE.TubeGeometry(curve, 14, 0.00135, 6), at = tube.attributes.position, wind: number[] = [], ph: number[] = [], color: number[] = [];
    for (let i = 0; i < at.count; i++) { const [a, b] = bend(at.getY(i)); wind.push(a, b, 0); ph.push(...phase); color.push(0.13, 0.24, 0.06); }
    tube.setAttribute('aWind', new THREE.Float32BufferAttribute(wind, 3)); tube.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(ph, 2)); tube.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
    tubes.push(tube);
    // Two or three narrow sprays up each stem.
    for (let i = 0; i < 2; i++) {
      const t = 0.30 + i * 0.24 + random() * 0.1, p = curve.getPoint(t), a = random() * 6.283, out = v(Math.cos(a) * 0.8, 0.9, Math.sin(a) * 0.8).normalize(), look = v(Math.cos(a) * 0.3, 0.6, 0.9).addScaledVector(out, -0.5).normalize();
      cards.add({ root: p, up: out, face: look, size: 0.050 + random() * 0.022, width: 0.032, cell: CELL.small, heart, round: 0.3, color: rgb(1, 1.05, 0.95).multiplyScalar(0.8 + random() * 0.3), wind: bend(p.y), phase });
    }
  };
  flower(-0.050, 0.232, 0.030, 0.060, v(-0.45, 0.42, 0.9)); flower(0.036, 0.262, 0.012, 0.055, v(0.2, 0.6, 0.8)); flower(-0.010, 0.296, -0.022, 0.050, v(-0.15, 0.8, 0.6)); flower(0.072, 0.212, 0.022, 0.054, v(0.6, 0.3, 0.85)); flower(0.004, 0.204, 0.052, 0.052, v(0.05, 0.32, 1));
  const stemMaterial = leafMaterial({ key: 'stem', time: o.time, through: 0.3 });
  for (const tube of tubes) { const mesh = new THREE.Mesh(tube, stemMaterial); mesh.castShadow = mesh.receiveShadow = true; vase.add(mesh); }
  const leaves = new THREE.Mesh(cards.build(), leafMaterial({ key: 'vase', time: o.time, map: o.leaf.map, normals: o.leaf.normals, through: 0.7 }));
  leaves.castShadow = leaves.receiveShadow = true; leaves.customDepthMaterial = leafDepth(o.time, o.leaf.map); vase.add(leaves);
  const ground = (z: number) => {
    table.position.z = z;
    [[teapot, 0.052, 0.0725], [cup, 0.042, 0.058], [vase, 0.0225, 0.0475]].forEach(([thing, foot, body], i) => { const t = thing as THREE.Group; light.standing.value[i].set(t.position.x, t.position.z + z, (foot as number) * t.scale.x, (body as number) * t.scale.x); });
  };
  ground(0);
  return { root, table, cup, mirrors, light, ground };
}
