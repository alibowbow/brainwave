import * as THREE from 'three';
import { FullscreenPass, passMaterial } from '../../shared/render/targets';
import type { LightPlan, LightSample } from './roomLights';

/*
 * The room holds still and so does the viewer's seat; a drag only turns the
 * head. So the light in the room is worked out once, the way an offline
 * renderer would, and kept in wide pictures around the resting view:
 *
 *  1. every surface is drawn into a picture of its own colour, normal and
 *     finish, four times over at slightly different points in the pixel;
 *  2. some two hundred small lights (points on the lamp and its shade, on
 *     the window, and on the walls and bedding they in turn light) are added
 *     up one after another, each with its own shadow. Their sum is a soft
 *     shadow and a real bounce, with nothing left to flicker or crawl;
 *  3. every frame draws the room as bare triangles that look their light up.
 *
 * Lamp, night and moonbeam are kept apart, so the lamp can be dimmed, the
 * curtain drawn and a cloud can cross the moon without working anything out
 * again. Slices of the work are handed out a few at a time.
 */

/** Largest turn of the head a drag can reach (radians), with a little to spare. */
const TURN = { yaw: .182, pitch: .112 };
/** Lights added in one pass, one tile of the shadow picture each. */
const BATCH = 4;
const TILE = 1024;
/** Most pixels one picture may hold. A large, dense screen keeps slightly coarser light under edges that are still drawn at full size. */
const PICTURE_LIMIT = 3_400_000;
/** Offsets within a pixel the room is drawn at in turn, so its own fine edges come out smooth. The first is the centre: distances are kept from it. */
const JITTER = [[0, 0], [.3, .34], [-.37, .11], [.07, -.38]] as const;

/** Silhouettes: a step in distance larger than this share of it parts two surfaces. */
const GAP = '0.03';

export interface StillFinish {
  /** Soft glow of loose fibres seen at a glancing angle (0..1). */
  sheen?: number;
  /** Light that comes through from behind (0..1): leaves, paper, thin cloth. */
  through?: number;
  /** The colour is already light; no lamp or moon is added. */
  unlit?: boolean;
}

/** Lets a lit material also write what the still pictures need. `lit` keeps ordinary lighting for devices without them. */
export function stillSurface<T extends THREE.Material>(material: T, finish: StillFinish = {}, mode?: { lit: boolean }): T {
  const previous = material.onBeforeCompile, key = material.customProgramCacheKey.bind(material);
  const { sheen = 0, through = 0, unlit = false } = finish;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    if (mode?.lit) return;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', 'layout(location = 1) out highp vec4 stillNormal;\nlayout(location = 2) out highp vec4 stillFinish;\n#include <common>')
      .replace('#include <dithering_fragment>', `
  vec3 stillN = inverseTransformDirection(normal, viewMatrix);
  float stillCoat = 0.0;
  #ifdef USE_CLEARCOAT
  stillCoat = material.clearcoat;
  #endif
  // Square roots spend the eight bits where the eye sees steps; the last fraction is dithered away.
  float stillGrain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  gl_FragColor = vec4(sqrt(clamp(diffuseColor.rgb, 0.0, 1.0)) + stillGrain / 255.0, metalnessFactor);
  stillNormal = vec4(stillN, clamp(roughnessFactor, 0.05, 1.0));
  stillFinish = vec4(${sheen.toFixed(3)}, stillCoat, ${through.toFixed(3)}, ${unlit ? '1.0' : '0.0'});`);
  };
  material.customProgramCacheKey = () => `${key()}|still:${mode?.lit ? 'lit' : `${sheen},${through},${unlit}`}`;
  return material;
}

const ADD_LIGHT = /* glsl */ `
precision highp sampler2DShadow;
uniform sampler2D tColour;
uniform sampler2D tNormal;
uniform sampler2D tFinish;
uniform sampler2D tDepth;
uniform sampler2DShadow tShadow;
uniform sampler2D tReach;
uniform mat4 uUnproject;
uniform vec3 uEye;
uniform float uWithDistance;
uniform bool uAside;            // the surface now lies a fraction of a pixel aside
uniform vec4 uAt[${BATCH}];     // xyz place, w kind: 0 far away, 1 patch, 2 bulb inside its shade
uniform vec4 uToward[${BATCH}]; // xyz direction it faces or travels, w strength of its highlight
uniform vec3 uColour[${BATCH}];
uniform vec4 uShape[${BATCH}];  // x nearest distance that still brightens, y spread of the shadow, z tangent of half the shadow's angle
uniform mat4 uShadow[${BATCH}];
uniform vec4 uShadeCone;        // lamp shade: y bottom, y top, radius bottom, radius top
uniform vec2 uShadeAt;
varying vec2 vUv;

/** World place of a texel of the surface, and its depth. */
vec3 placeAt(ivec2 at, out float depth) {
  depth = texelFetch(tDepth, at, 0).r;
  vec4 h = uUnproject * vec4((vec2(at) + 0.5) / vec2(textureSize(tDepth, 0)) * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return h.xyz / h.w;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

/** Light leaves the shade only through its open rims. */
float throughRims(vec3 bulb, vec3 p, bool up) {
  vec3 d = p - bulb;
  if ((d.y > 0.0) != up) return 0.0;
  float t = ((up ? uShadeCone.y : uShadeCone.x) - bulb.y) / (abs(d.y) < 1e-4 ? 1e-4 : d.y);
  if (t < 0.0 || t > 1.0) return 0.0;
  float reach = length(bulb.xz + d.xz * t - uShadeAt), rim = up ? uShadeCone.w : uShadeCone.z;
  return 1.0 - smoothstep(rim - 0.022, rim + 0.006, reach);
}

float lobe(float nh, float rough) {
  float a = rough * rough, a2 = a * a, d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * max(d * d, 1e-6));
}

void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  float depth; vec3 p = placeAt(cell, depth);
  if (uAside) {
    // A texel keeps to the surface at its centre: half of one thing and half of another would tint every edge.
    float want = texelFetch(tReach, cell, 0).r, miss = depth < 1.0 ? abs(length(p - uEye) - want) : 1e3;
    if (want <= 0.0) discard;
    if (miss > ${GAP} * want) {
      ivec2 found = cell, last = textureSize(tDepth, 0) - 1;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        ivec2 to = clamp(cell + ivec2(x, y), ivec2(0), last); float d; vec3 q = placeAt(to, d);
        float gap = d < 1.0 ? abs(length(q - uEye) - want) : 1e3;
        if (gap < miss) { miss = gap; found = to; p = q; depth = d; }
      }
      cell = found;
    }
  }
  if (depth >= 1.0) discard;
  vec4 paint = texelFetch(tColour, cell, 0), relief = texelFetch(tNormal, cell, 0), finish = texelFetch(tFinish, cell, 0);
  vec3 colour = paint.rgb * paint.rgb;
  float reach = length(p - uEye);
  if (finish.a > 0.5) { gl_FragColor = vec4(colour * uWithDistance, reach * uWithDistance); return; }
  vec3 n = relief.xyz / max(length(relief.xyz), 1e-4), v = (uEye - p) / max(reach, 1e-4);
  float rough = relief.w, metal = paint.a, nv = clamp(dot(n, v), 0.05, 1.0);
  // Metal keeps a little body colour in place of the dim room it would mirror.
  vec3 body = colour * (1.0 - 0.7 * metal), shine = mix(vec3(0.04), colour, metal);
  float spin = 6.2831853 * ign(gl_FragCoord.xy);
  vec2 turn = vec2(cos(spin), sin(spin));
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${BATCH}; i++) {
    if (uColour[i].g <= 0.0) continue;
    vec3 l; float fall = 1.0, gap = 4.0;
    if (uAt[i].w < 0.5) l = -uToward[i].xyz;
    else {
      l = uAt[i].xyz - p;
      float d2 = dot(l, l); gap = sqrt(max(d2, 1e-6)); l /= gap;
      fall = 1.0 / max(d2, uShape[i].x);
      fall *= uAt[i].w < 1.5 ? max(dot(-l, uToward[i].xyz), 0.0) : throughRims(uAt[i].xyz, p, uToward[i].y > 0.0);
    }
    float nl = dot(n, l), lit = max(nl, 0.0) + finish.b * max(-nl, 0.0);
    if (fall * lit <= 0.0) continue;
    // Step off the surface toward the light, further where a shadow texel is larger.
    vec3 off = (nl >= 0.0 ? n : -n) * (0.004 + gap * uShape[i].z * 0.0042) + l * 0.004;
    vec4 s = uShadow[i] * vec4(p + off, 1.0);
    vec3 at = s.xyz / max(s.w, 1e-4);
    vec2 tile = vec2(mod(float(i), 2.0), floor(float(i) * 0.5)) * 0.5;
    vec2 inside = at.xy - tile;
    float seen = 1.0;
    if (s.w > 0.0 && inside.x > 0.002 && inside.x < 0.498 && inside.y > 0.002 && inside.y < 0.498) {
      vec2 r = turn * uShape[i].y / ${(TILE * 2).toFixed(1)}, q = vec2(-r.y, r.x);
      vec4 edge = vec4(tile + 0.001, tile + 0.499);
      seen = 0.25 * (texture(tShadow, vec3(clamp(at.xy + r, edge.xy, edge.zw), at.z)) + texture(tShadow, vec3(clamp(at.xy - r, edge.xy, edge.zw), at.z))
        + texture(tShadow, vec3(clamp(at.xy + q * 0.5, edge.xy, edge.zw), at.z)) + texture(tShadow, vec3(clamp(at.xy - q * 0.5, edge.xy, edge.zw), at.z)));
    }
    if (seen <= 0.0) continue;
    vec3 half_ = l + v; half_ /= max(length(half_), 1e-4);
    float nh = clamp(dot(n, half_), 0.0, 1.0), vh = clamp(dot(v, half_), 0.0, 1.0), front = max(nl, 0.0);
    float grazing = 1.0 - vh, grazing5 = grazing * grazing * grazing * grazing * grazing;
    float soft = max(rough, 0.16 + 0.3 * step(uToward[i].w, 0.5));
    // Kulla-Conty style visibility, folded into one term: 1 / (4 l.h^2 (r + 0.5)).
    vec3 gloss = (shine + (1.0 - shine) * grazing5 * (1.0 - rough)) * lobe(nh, soft) / max(4.0 * vh * vh * (soft + 0.5), 0.1);
    gloss += finish.g * (0.04 + 0.96 * grazing5) * lobe(nh, 0.24) / max(4.0 * vh * vh * 0.74, 0.1);
    float fibre = finish.r * (0.35 + 0.65 * (1.0 - nv) * (1.0 - nv)) * (1.0 - nh * nh) * 0.55;
    vec3 back = body * lit / 3.14159265;
    sum += uColour[i] * fall * seen * (back + (min(gloss, vec3(6.0)) * uToward[i].w + fibre * mix(vec3(1.0), sqrt(max(colour, 0.0)), 0.6) / 3.14159265) * front);
  }
  gl_FragColor = vec4(sum, reach * uWithDistance);
}
`;

const REACH = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uUnproject;
uniform vec3 uEye;
varying vec2 vUv;
void main() {
  float depth = textureLod(tDepth, vUv, 0.0).r;
  vec4 h = uUnproject * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  gl_FragColor = vec4(depth < 1.0 ? length(h.xyz / h.w - uEye) : 0.0);
}
`;

const LOOK_VERTEX = /* glsl */ `
uniform mat4 uStill;
varying vec4 vStill;
varying vec3 vWorld;
void main() {
  vStill = uStill * vec4(position, 1.0);
  vWorld = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const LOOK_FRAGMENT = (gate: string) => /* glsl */ `
#define STILL_GAP ${GAP}
const float KEEN = -0.8;
uniform sampler2D tLamp;
uniform sampler2D tNight;
uniform sampler2D tMoon;
uniform vec3 uLamp;
uniform vec3 uNight;
uniform vec3 uMoon;
uniform bool uTurned;
varying vec4 vStill;
varying vec3 vWorld;
${gate}
/** A keen cubic through five bilinear reads, so a turned view stays as crisp as a resting one. */
vec3 crisp(sampler2D map, vec2 uv) {
  vec2 size = vec2(textureSize(map, 0)), at = uv * size, centre = floor(at - 0.5) + 0.5, f = at - centre, g = 1.0 - f;
  vec2 w0 = KEEN * f * g * g, w1 = 1.0 + f * f * ((KEEN + 2.0) * f - KEEN - 3.0), w2 = 1.0 + g * g * ((KEEN + 2.0) * g - KEEN - 3.0), w3 = KEEN * g * f * f;
  vec2 w12 = w1 + w2, t0 = (centre - 1.0) / size, t12 = (centre + w2 / w12) / size, t3 = (centre + 2.0) / size;
  vec4 sum = vec4(textureLod(map, vec2(t12.x, t0.y), 0.0).rgb, 1.0) * w12.x * w0.y + vec4(textureLod(map, vec2(t0.x, t12.y), 0.0).rgb, 1.0) * w0.x * w12.y
    + vec4(textureLod(map, t12, 0.0).rgb, 1.0) * w12.x * w12.y + vec4(textureLod(map, vec2(t3.x, t12.y), 0.0).rgb, 1.0) * w3.x * w12.y
    + vec4(textureLod(map, vec2(t12.x, t3.y), 0.0).rgb, 1.0) * w12.x * w3.y;
  return max(sum.rgb / sum.a, 0.0);
}
ivec2 cells[4];
vec4 weight;
vec3 look(sampler2D map, vec2 uv, bool edge) {
  if (edge) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 4; i++) if (weight[i] > 0.0) sum += texelFetch(map, cells[i], 0).rgb * weight[i];
    return sum;
  }
  return uTurned ? crisp(map, uv) : textureLod(map, uv, 0.0).rgb;
}
void main() {
  vec2 uv = vStill.xy / vStill.w * 0.5 + 0.5;
  float reach = length(vWorld - cameraPosition);
  vec4 lamp = textureLod(tLamp, uv, 0.0);
  float miss = abs(lamp.a - reach);
  bool edge = miss > STILL_GAP * reach;
  if (edge) {
    // Of the texels around it, only those that show this same surface count.
    ivec2 last = textureSize(tLamp, 0) - 1; vec2 at = uv * vec2(last + 1) - 0.5, f = fract(at); ivec2 base = ivec2(floor(at));
    weight = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
    for (int i = 0; i < 4; i++) {
      cells[i] = clamp(base + ivec2(i & 1, i >> 1), ivec2(0), last);
      if (abs(texelFetch(tLamp, cells[i], 0).a - reach) > STILL_GAP * reach) weight[i] = 0.0;
    }
    float sum = dot(weight, vec4(1.0));
    if (sum > 0.01) weight /= sum;
    else {
      ivec2 cell = ivec2(uv * vec2(last + 1)); weight = vec4(1.0, 0.0, 0.0, 0.0); cells[0] = clamp(cell, ivec2(0), last);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        ivec2 to = clamp(cell + ivec2(x, y), ivec2(0), last);
        float gap = abs(texelFetch(tLamp, to, 0).a - reach) + 0.0005 * reach * float(x * x + y * y);
        if (gap < miss) { miss = gap; cells[0] = to; }
      }
    }
  }
  vec3 colour = look(tLamp, uv, edge) * uLamp + look(tNight, uv, edge) * uNight, beam = look(tMoon, uv, edge);
  if (beam.g > 1e-5) colour += beam * uMoon * moonGate(vWorld);
  gl_FragColor = vec4(colour, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

type Reach = [number, number, number, number];

/** Pixels of the resting view's plane that turned views reach, as x0, y0, x1, y1 around a w by h frame. */
export function reachOf(projection: THREE.Matrix4, w: number, h: number): Reach {
  const sx = projection.elements[0], sy = projection.elements[5], p = new THREE.Vector3();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const yaw of [-1, 0, 1]) for (const pitch of [-1, 0, 1]) {
    const turn = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch * TURN.pitch, yaw * TURN.yaw, 0, 'YXZ'));
    for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) {
      p.set(x / sx, y / sy, -1).applyMatrix4(turn);
      const px = p.x / -p.z * sx, py = p.y / -p.z * sy;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
  }
  return [Math.floor((x0 * .5 + .5) * w) - 2, Math.floor((y0 * .5 + .5) * h) - 2, Math.ceil((x1 * .5 + .5) * w) + 2, Math.ceil((y1 * .5 + .5) * h) + 2];
}

/** Triangles the wide view can meet: facing the eye (unless seen from both sides) and not wholly beyond one edge. */
export function facing(positions: Float32Array, triangles: Uint32Array, bothSides: Uint8Array, eye: THREE.Vector3, viewProjection: THREE.Matrix4) {
  const m = viewProjection.elements, count = positions.length / 3, outside = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13], cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    outside[i] = (cx < -cw ? 1 : 0) | (cx > cw ? 2 : 0) | (cy < -cw ? 4 : 0) | (cy > cw ? 8 : 0) | (cw < 0 ? 16 : 0);
  }
  const kept = new Uint32Array(triangles.length);
  let write = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t], b = triangles[t + 1], c = triangles[t + 2];
    if (outside[a] & outside[b] & outside[c]) continue;
    if (!bothSides[t / 3]) {
      const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
      const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az;
      const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az;
      if ((uy * vz - uz * vy) * (eye.x - ax) + (uz * vx - ux * vz) * (eye.y - ay) + (ux * vy - uy * vx) * (eye.z - az) <= 0) continue;
    }
    kept[write++] = a; kept[write++] = b; kept[write++] = c;
  }
  return kept.slice(0, write);
}

/** World positions and triangles of a set of meshes, instances written out. */
function gather(meshes: THREE.Mesh[], casting = false) {
  const parts = meshes.map(mesh => {
    mesh.updateWorldMatrix(true, false);
    // Fine cloth may bring a coarser copy of itself to cast its shadow.
    const geometry = (casting && mesh.userData.caster as THREE.BufferGeometry | undefined) || mesh.geometry;
    const position = geometry.attributes.position, index = geometry.index;
    return { mesh, count: mesh instanceof THREE.InstancedMesh ? mesh.count : 1, position, index, corners: index ? index.count : position.count };
  });
  const positions = new Float32Array(parts.reduce((sum, { count, position }) => sum + count * position.count, 0) * 3);
  const triangles = new Uint32Array(parts.reduce((sum, { count, corners }) => sum + count * corners, 0));
  const bothSides = new Uint8Array(triangles.length / 3);
  const matrix = new THREE.Matrix4(), point = new THREE.Vector3();
  let vertex = 0, corner = 0;
  for (const { mesh, count, position, index, corners } of parts) for (let i = 0; i < count; i++) {
    if (mesh instanceof THREE.InstancedMesh) { mesh.getMatrixAt(i, matrix); matrix.premultiply(mesh.matrixWorld); } else matrix.copy(mesh.matrixWorld);
    if ((mesh.material as THREE.Material).side === THREE.DoubleSide) bothSides.fill(1, corner / 3, (corner + corners) / 3);
    for (let k = 0; k < corners; k++) triangles[corner++] = vertex + (index ? index.getX(k) : k);
    for (let k = 0; k < position.count; k++) point.fromBufferAttribute(position, k).applyMatrix4(matrix).toArray(positions, vertex++ * 3);
  }
  return { positions, triangles, bothSides };
}

const meshesOf = (root: THREE.Object3D, keep: (mesh: THREE.Mesh) => boolean = () => true) => {
  const list: THREE.Mesh[] = [];
  root.traverse(object => { if ((object as THREE.Mesh).isMesh && keep(object as THREE.Mesh)) list.push(object as THREE.Mesh); });
  return list;
};

const GROUPS = ['lamp', 'night', 'moon'] as const;
type Group = typeof GROUPS[number];

export interface StillRoomOptions {
  /** Everything that never moves. Kept out of the drawn scene; meshes with `castShadow` cast. */
  room: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Lights for the current arrangement of the room, most useful first within each group. */
  lights(): LightPlan;
  /** GLSL that defines `float moonGate(vec3 world)`, and its uniforms. */
  gate: { glsl: string; uniforms: Record<string, THREE.IUniform> };
  shade(): { at: THREE.Vector3; bottom: number; top: number; radiusBottom: number; radiusTop: number };
}

export class StillRoom {
  /** The room as each frame draws it. */
  readonly view: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  /** Milliseconds and slices the last picture took to work out; for the QA harness. */
  readonly report = { slices: 0, lights: 0, width: 0, height: 0, startedAt: 0, ms: 0 };
  private readonly strength = { lamp: new THREE.Color(1, 1, 1), night: new THREE.Color(1, 1, 1), moon: new THREE.Color(1, 1, 1) };
  private pictures: Record<Group, THREE.WebGLRenderTarget> | null = null;
  private surface: THREE.WebGLRenderTarget | null = null;
  private shadow: THREE.WebGLRenderTarget | null = null;
  /** Distance to the surface at each texel's centre. */
  private reach: THREE.WebGLRenderTarget | null = null;
  private casters: THREE.Mesh | null = null;
  private readonly casterScene = new THREE.Scene();
  private readonly eye = new THREE.PerspectiveCamera();
  private readonly rest = new THREE.Quaternion();
  private readonly pass = new FullscreenPass();
  private readonly add: THREE.ShaderMaterial;
  private readonly measure: THREE.ShaderMaterial;
  private readonly centred = new THREE.Matrix4();
  private queue: Array<{ group: Group; lights: LightSample[]; turn: number }> = [];
  private turn = 0;
  private total: Record<Group, number> = { lamp: 1, night: 1, moon: 1 };
  private taken: Record<Group, number> = { lamp: 0, night: 0, moon: 0 };
  private key = '';
  private dirty = true;
  private stage: 'surface' | 'light' | 'done' = 'surface';

  constructor(private readonly options: StillRoomOptions) {
    const { positions, triangles } = gather(meshesOf(options.room));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(triangles, 1));
    this.view = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'StillRoom', vertexShader: LOOK_VERTEX, fragmentShader: LOOK_FRAGMENT(options.gate.glsl), side: THREE.DoubleSide,
      uniforms: {
        ...options.gate.uniforms, tLamp: { value: null }, tNight: { value: null }, tMoon: { value: null }, uStill: { value: new THREE.Matrix4() }, uTurned: { value: false },
        uLamp: { value: new THREE.Color() }, uNight: { value: new THREE.Color() }, uMoon: { value: new THREE.Color() },
      },
    }));
    this.view.name = 'still-room'; this.view.frustumCulled = false; this.view.raycast = () => {};
    const list = <T>(make: () => T) => ({ value: Array.from({ length: BATCH }, make) });
    this.add = passMaterial(ADD_LIGHT, {
      tColour: { value: null }, tNormal: { value: null }, tFinish: { value: null }, tDepth: { value: null }, tShadow: { value: null }, tReach: { value: null }, uAside: { value: false },
      uUnproject: { value: new THREE.Matrix4() }, uEye: { value: new THREE.Vector3() }, uWithDistance: { value: 0 },
      uAt: list(() => new THREE.Vector4()), uToward: list(() => new THREE.Vector4()), uColour: list(() => new THREE.Color()), uShape: list(() => new THREE.Vector4()), uShadow: list(() => new THREE.Matrix4()),
      uShadeCone: { value: new THREE.Vector4() }, uShadeAt: { value: new THREE.Vector2() },
    }, { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor });
    this.measure = passMaterial(REACH, { tDepth: { value: null }, uUnproject: { value: new THREE.Matrix4() }, uEye: { value: new THREE.Vector3() } });
    this.eye.matrixAutoUpdate = false; this.eye.matrixWorldAutoUpdate = false;
  }

  /** The room was rearranged; its pictures no longer hold. */
  rearranged() { this.dirty = true; }

  get finished() { return this.stage === 'done' && !this.dirty; }

  /** How brightly each kind of light shines now. */
  shine(lamp: THREE.Color, night: THREE.Color, moon: THREE.Color) {
    this.strength.lamp.copy(lamp); this.strength.night.copy(night); this.strength.moon.copy(moon);
    this.applyStrength();
  }

  private applyStrength() {
    const { uLamp, uNight, uMoon } = this.view.material.uniforms;
    // An unfinished picture holds fewer lights; the ones it has stand in for the rest.
    const share = (group: Group) => this.total[group] / Math.max(1, this.taken[group]);
    uLamp.value.copy(this.strength.lamp).multiplyScalar(share('lamp'));
    uNight.value.copy(this.strength.night).multiplyScalar(share('night'));
    uMoon.value.copy(this.strength.moon).multiplyScalar(share('moon'));
  }

  /**
   * Works out up to `slices` more passes for a view of `width` by `height`
   * pixels. `rest` is the way the resting view faces. Returns true once done.
   */
  settle(renderer: THREE.WebGLRenderer, width: number, height: number, rest: THREE.Quaternion, slices: number, thin = 1): boolean {
    const p = this.options.camera.projectionMatrix.elements;
    const key = [width, height, p[0], p[5], ...this.options.camera.position.toArray(), ...rest.toArray()].map(n => n.toFixed(5)).join();
    if (key !== this.key || this.dirty) { this.begin(width, height, rest, thin); this.key = key; this.dirty = false; }
    if (this.stage === 'done') return true;
    const target = renderer.getRenderTarget(), autoClear = renderer.autoClear, clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    try {
      renderer.setClearColor(0x000000, 0); renderer.autoClear = false;
      if (this.stage === 'surface') { this.drawSurface(renderer, 0); this.stage = 'light'; return false; }
      for (let i = 0; i < slices && this.queue.length; i++) {
        if (this.queue[0].turn !== this.turn) { this.drawSurface(renderer, this.queue[0].turn); break; }
        this.addLights(renderer, this.queue.shift()!);
      }
      this.report.slices++;
      if (!this.queue.length) this.finish();
    } finally { renderer.setRenderTarget(target); renderer.autoClear = autoClear; renderer.setClearColor(clear, alpha); }
    this.applyStrength();
    return this.finished;
  }

  /** Call once per frame: a resting view reads its own texels, any other reads between them. */
  face(camera: THREE.Camera, width: number, height: number) {
    const { width: w, height: h } = this.report;
    this.view.material.uniforms.uTurned.value = w !== width || h !== height || this.rest.angleTo(camera.quaternion) > 2e-5;
  }

  private begin(width: number, height: number, rest: THREE.Quaternion, thin: number) {
    const { room, camera } = this.options, area = ([x0, y0, x1, y1]: Reach) => (x1 - x0) * (y1 - y0), scale = Math.min(1, Math.sqrt(PICTURE_LIMIT / area(reachOf(camera.projectionMatrix, width, height))));
    if (scale < 1) { width *= scale; height *= scale; }
    const [x0, y0, x1, y1] = reachOf(camera.projectionMatrix, width, height), w = x1 - x0, h = y1 - y0;
    Object.assign(this.report, { slices: 0, width, height, startedAt: performance.now(), ms: 0 });
    this.rest.copy(rest);
    const crop = new THREE.Matrix4();
    crop.elements[0] = width / w; crop.elements[5] = height / h;
    crop.elements[12] = (width - x0 - x1) / w; crop.elements[13] = (height - y0 - y1) / h;
    this.eye.matrixWorld.compose(camera.position, rest, new THREE.Vector3(1, 1, 1));
    this.eye.matrixWorldInverse.copy(this.eye.matrixWorld).invert();
    this.centred.copy(crop).multiply(camera.projectionMatrix);
    const still = this.centred.clone().multiply(this.eye.matrixWorldInverse);

    const all = gather(meshesOf(room));
    const geometry = this.view.geometry;
    (geometry.attributes.position as THREE.BufferAttribute).copyArray(all.positions).needsUpdate = true;
    geometry.setIndex(new THREE.BufferAttribute(facing(all.positions, all.triangles, all.bothSides, camera.position, still), 1));

    const cast = gather(meshesOf(room, mesh => mesh.castShadow), true), casting = new THREE.BufferGeometry();
    casting.setAttribute('position', new THREE.BufferAttribute(cast.positions, 3)); casting.setIndex(new THREE.BufferAttribute(cast.triangles, 1));
    this.casters?.geometry.dispose();
    this.casters ??= new THREE.Mesh(casting, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
    this.casters.geometry = casting; this.casters.frustumCulled = false; this.casterScene.add(this.casters);

    this.release(true);
    const smooth = { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    if (!this.pictures || this.pictures.lamp.width !== w || this.pictures.lamp.height !== h) {
      GROUPS.forEach(group => this.pictures?.[group].dispose());
      this.pictures = { lamp: new THREE.WebGLRenderTarget(w, h, smooth), night: new THREE.WebGLRenderTarget(w, h, smooth), moon: new THREE.WebGLRenderTarget(w, h, smooth) };
    }
    const exact = { generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    this.surface = new THREE.WebGLRenderTarget(w, h, { ...exact, count: 3, depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType) });
    this.surface.textures[1].type = THREE.HalfFloatType;
    this.reach = new THREE.WebGLRenderTarget(w, h, { ...exact, depthBuffer: false, type: THREE.HalfFloatType, format: THREE.RedFormat });
    const depth = new THREE.DepthTexture(TILE * 2, TILE * 2, THREE.UnsignedIntType);
    depth.compareFunction = THREE.LessEqualCompare; depth.minFilter = depth.magFilter = THREE.LinearFilter;
    this.shadow = new THREE.WebGLRenderTarget(TILE * 2, TILE * 2, { ...exact, format: THREE.RedFormat, depthTexture: depth });
    this.shadow.scissorTest = true;

    const { uniforms } = this.view.material;
    uniforms.uStill.value.copy(still);
    uniforms.tLamp.value = this.pictures.lamp.texture; uniforms.tNight.value = this.pictures.night.texture; uniforms.tMoon.value = this.pictures.moon.texture;

    // Take the groups in turns, so a picture still under way is already balanced.
    const plan = this.options.lights(), batches: Array<{ order: number; group: Group; lights: LightSample[] }> = [];
    this.report.lights = 0;
    for (const group of GROUPS) {
      const lights = plan[group].filter((_, i) => i % thin === 0), parts = Math.ceil(lights.length / BATCH);
      this.total[group] = plan[group].length; this.taken[group] = 0; this.report.lights += lights.length;
      for (let i = 0; i < parts; i++) batches.push({ order: (i + .5) / parts, group, lights: lights.slice(i * BATCH, i * BATCH + BATCH) });
    }
    const each = Math.ceil(batches.length / JITTER.length);
    this.queue = batches.sort((a, b) => a.order - b.order).map(({ group, lights }, i) => ({ group, lights, turn: Math.floor(i / each) }));
    this.stage = 'surface';
  }

  private drawSurface(renderer: THREE.WebGLRenderer, turn: number) {
    const surface = this.surface!, [x, y] = JITTER[turn];
    this.turn = turn;
    this.eye.projectionMatrix.makeTranslation(x * 2 / surface.width, y * 2 / surface.height, 0).multiply(this.centred);
    this.eye.projectionMatrixInverse.copy(this.eye.projectionMatrix).invert();
    renderer.setRenderTarget(surface); renderer.clear();
    renderer.render(this.options.room, this.eye);
    if (turn) return;
    const u = this.measure.uniforms;
    u.tDepth.value = surface.depthTexture; u.uUnproject.value.copy(this.eye.matrixWorld).multiply(this.eye.projectionMatrixInverse); u.uEye.value.setFromMatrixPosition(this.eye.matrixWorld);
    this.pass.render(renderer, this.measure, this.reach);
    for (const group of GROUPS) { renderer.setRenderTarget(this.pictures![group]); renderer.clear(); }
  }

  private addLights(renderer: THREE.WebGLRenderer, { group, lights }: { group: Group; lights: LightSample[] }) {
    const u = this.add.uniforms, shade = this.options.shade(), shadow = this.shadow!, bias = new THREE.Matrix4();
    renderer.setRenderTarget(null);
    for (let i = 0; i < BATCH; i++) {
      const light = lights[i];
      u.uColour.value[i].setRGB(0, 0, 0);
      if (!light) continue;
      u.uColour.value[i].copy(light.color);
      u.uAt.value[i].set(light.position.x, light.position.y, light.position.z, light.kind === 'far' ? 0 : light.kind === 'patch' ? 1 : 2);
      u.uToward.value[i].set(light.direction.x, light.direction.y, light.direction.z, light.gloss);
      u.uShape.value[i].set(light.nearest ?? .04, light.spread ?? 2, light.kind === 'far' ? .55 : Math.tan(light.camera.fov * Math.PI / 360), 0);
      const x = i % 2, y = Math.floor(i / 2);
      shadow.viewport.set(x * TILE, y * TILE, TILE, TILE); shadow.scissor.set(x * TILE, y * TILE, TILE, TILE);
      renderer.setRenderTarget(shadow); renderer.clear();
      renderer.render(this.casterScene, light.camera);
      bias.set(.25, 0, 0, .25 + x * .5, 0, .25, 0, .25 + y * .5, 0, 0, .5, .5, 0, 0, 0, 1);
      u.uShadow.value[i].multiplyMatrices(light.camera.projectionMatrix, light.camera.matrixWorldInverse).premultiply(bias);
    }
    const surface = this.surface!;
    u.tColour.value = surface.textures[0]; u.tNormal.value = surface.textures[1]; u.tFinish.value = surface.textures[2]; u.tDepth.value = surface.depthTexture; u.tShadow.value = shadow.depthTexture; u.tReach.value = this.reach!.texture; u.uAside.value = this.turn > 0;
    u.uUnproject.value.copy(this.eye.matrixWorld).multiply(this.eye.projectionMatrixInverse);
    u.uEye.value.setFromMatrixPosition(this.eye.matrixWorld);
    u.uShadeCone.value.set(shade.bottom, shade.top, shade.radiusBottom, shade.radiusTop); u.uShadeAt.value.set(shade.at.x, shade.at.z);
    // Distance is written once, beside the first of the lamp's light.
    u.uWithDistance.value = group === 'lamp' && this.taken.lamp === 0 ? 1 : 0;
    this.pass.render(renderer, this.add, this.pictures![group]);
    this.taken[group] += lights.length;
  }

  /** Working copies are not needed again until the view changes size. */
  private finish() {
    this.stage = 'done';
    this.report.ms = performance.now() - this.report.startedAt;
    this.release(false);
  }

  private release(keepCasters: boolean) {
    for (const target of [this.surface, this.shadow, this.reach]) { target?.depthTexture?.dispose(); target?.dispose(); }
    this.surface = this.shadow = this.reach = null;
    if (!keepCasters) { this.casters?.geometry.dispose(); meshesOf(this.options.room).forEach(mesh => mesh.geometry.dispose()); }
  }

  dispose() {
    this.release(false);
    GROUPS.forEach(group => this.pictures?.[group].dispose()); this.pictures = null;
    (this.casters?.material as THREE.Material | undefined)?.dispose();
    this.add.dispose(); this.measure.dispose(); this.pass.dispose();
  }
}
