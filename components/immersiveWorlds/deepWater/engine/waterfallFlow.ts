import * as THREE from 'three';
import type { GorgeMaps } from './waterfallBake';
import type { GorgeWall } from './waterfallTerrain';
import type { WaterfallTextures } from './waterfallTextures';

/*
 * The moving water of the waterfall valley, animated entirely on the GPU from
 * one shared clock (no per-frame CPU work beyond uniforms):
 *  - fall curtains in several depths. Each column of water is flown once on the
 *    CPU: it leaves the lip, accelerates, strikes any stone in its way, loses
 *    speed there and is thrown outward again. The shader then carries packets
 *    of water along those flight times, so they stretch and speed up as real
 *    water does and break white where the stone breaks them;
 *  - motion-blurred spray thrown up at the plunge, shed from the curtain edges
 *    and splashing below the side falls;
 *  - billowing, sunlit mist that rises and drifts with the valley breeze;
 *  - a churning white boil where the curtain meets the pool.
 */

export interface FallShape {
  /** Arc length along the gorge wall and the height the water leaves from. */
  arc: number; top: number | 'rim';
  /** Water or ground height it lands on. */
  base: number;
  /** Width at the lip; it spreads by `spread` (fraction) at the foot. */
  width: number; spread: number;
  /** Speed (m/s) away from the wall at the lip, and extra clearance (m). */
  throw: number; clear: number;
  seed: number; density: number;
  /** 0 deep veil, 1 main body, 2 loose front water, 3 thin side fall. */
  kind: number;
  /** Sideways travel (m) of the whole sheet by the time it lands. */
  drift?: number;
}

/** Shared animation state: one object, referenced by every water material. */
export interface FlowUniforms {
  time: { value: number };
  surge: { value: number };
  toSun: { value: THREE.Vector3 };
  /** Radiance of white water in full sun and in open shade. */
  sunColor: { value: THREE.Color };
  skyColor: { value: THREE.Color };
  fogColor: { value: THREE.Color };
  fogDensity: { value: number };
  foot: { value: THREE.Vector3 };
  /** Landings of the left and right side falls. */
  sideFeet: { value: THREE.Vector3[] };
  wind: { value: THREE.Vector3 };
  viewport: { value: THREE.Vector2 };
}

// A gentler gravity than 9.8 keeps the motion readable, and calm, at this distance.
export const FALL_GRAVITY = 7.5;
export const FALL_LIP_SPEED = 1.5;

const GLSL_FOG = /* glsl */ `
uniform vec3 uFogColor;
uniform float uFogDensity;
vec3 applyHaze(vec3 color, vec3 world) {
  float d = length(cameraPosition - world) * uFogDensity;
  return mix(color, uFogColor, 1.0 - exp(-d * d));
}
`;

const FALL_VERTEX = /* glsl */ `
attribute vec4 aSheet;
attribute vec4 aEdge;
attribute vec2 aFlight;
attribute vec3 aOut;
uniform float uTime;
varying vec4 vSheet;
varying vec4 vEdge;
varying vec2 vFlight;
varying vec3 vWorld;
varying vec3 vOut;
void main() {
  vSheet = aSheet; vEdge = aEdge; vFlight = aFlight; vOut = aOut;
  vec3 p = position;
  // The lower curtain sways a little in the draught of its own fall.
  float sway = clamp(aEdge.z / 14.0, 0.0, 1.0); sway *= sway;
  p.x += (sin(uTime * 0.83 + p.y * 0.31 + aSheet.x) * 0.07 + sin(uTime * 1.7 + p.y * 0.9 + aSheet.x * 2.0) * 0.02) * sway;
  p.z += sin(uTime * 1.21 + p.y * 0.47 + aEdge.x * 2.1 + aSheet.x) * 0.08 * sway;
  vec4 world = modelMatrix * vec4(p, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FALL_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uSurge;
uniform sampler2D tFall;
uniform vec3 uToSun;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
${GLSL_FOG}
varying vec4 vSheet;    // seed, density, kind, -
varying vec4 vEdge;     // across (m), half width (m), drop below the lip (m), column height (m)
varying vec2 vFlight;   // seconds in the air, break-up on stone 0..1
varying vec3 vWorld;
varying vec3 vOut;
void main() {
  float seed = vSheet.x, kind = vSheet.z;
  float s = vEdge.z, H = vEdge.w, across = vEdge.x, broken = vFlight.y;
  float fallen = clamp(s / H, 0.0, 1.0), front = step(1.5, kind) * step(kind, 2.5), thin = step(2.5, kind), veil = step(kind, 0.5);
  // Texture time follows each parcel of water, so packets accelerate and
  // stretch exactly as the flight does and never pump or slide.
  float flow = vFlight.x - uTime * (0.94 + fract(seed * 7.31) * 0.12);
  vec4 swell = texture2D(tFall, vec2(across * 0.07 + seed * 0.13, flow * 0.16 + seed));
  float bend = (swell.a - 0.5) * 1.1 * fallen;
  // Loose water in front travels as larger, slower-turning packets.
  float coarse = mix(1.0, 0.62, front);
  vec2 uvA = vec2((across + bend) * 0.20 * coarse + seed * 0.31, flow * 0.50 * coarse + seed * 0.7);
  vec2 uvB = vec2((across - bend * 0.6) * 0.46 * coarse + seed * 0.71, flow * 0.92 * coarse + seed * 0.37);
  vec4 a = texture2D(tFall, uvA), b = texture2D(tFall, uvB);
  // The same water a hand's breadth nearer the sun, for shading.
  float towardSun = texture2D(tFall, uvA - vec2(0.022, 0.03)).r;

  // Glassy at the lip, white once it has fallen a metre or two or struck stone.
  float white = clamp(smoothstep(0.0, 1.5, s - 0.35 - (a.r - 0.5) * 2.2 - (b.g - 0.4) * 1.1) + broken, 0.0, 1.0);
  float packets = max(a.g, b.g * 0.85);
  float body = a.r * 0.62 + b.r * 0.38;
  float thick = body * 0.66 + packets * 0.80 + (b.b - 0.5) * 0.34 + (swell.a - 0.5) * 0.42 + broken * 0.22;
  // Falling water keeps thinning: gaps open between cords, then between packets.
  float open = mix(0.06, 0.27, smoothstep(0.05, 0.9, fallen)) - 0.05 * uSurge;
  open += front * 0.26 + thin * 0.10 - veil * 0.10;
  float cover = smoothstep(open, open + mix(0.34, 0.5, fallen), thick);

  // Edges meander, fray into threads and dissolve lower down.
  float halfW = vEdge.y * (1.0 + (swell.a - 0.5) * 0.3 * fallen);
  float ragged = (0.12 + 0.95 * smoothstep(0.0, 0.8, fallen)) * clamp(vEdge.y * 0.75, 0.10, 1.35);
  float inside = halfW - abs(across) - (1.0 - packets) * ragged * 0.42 - (1.0 - body) * ragged * 0.42;
  cover *= smoothstep(0.0, ragged * 0.8, inside + ragged * 0.30);

  // Volume: dense cords shade what lies behind them, seen from the sun's side.
  float relief = clamp((body - towardSun) * 2.6, -0.5, 0.5);
  float curve = clamp(across / max(halfW, 0.05), -1.0, 1.0);
  vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), vOut));
  vec3 n = normalize(vOut + side * (curve * 0.55 + relief * 0.7) + vec3(0.0, 0.35 * exp(-s * 1.1) + 0.12, 0.0));
  float sun = clamp((dot(n, uToSun) + 0.35) / 1.35, 0.0, 1.0);
  float depthShade = mix(0.16, 1.0, smoothstep(0.22, 0.95, thick + relief * 0.35)) * (0.66 + 0.62 * packets);
  vec3 lit = uSunColor * sun * depthShade + uSkyColor * (0.45 + 0.5 * depthShade);
  // The deep veil sits in the shade of the water in front of it.
  lit *= mix(1.0, 0.5, veil) * (0.93 + 0.12 * uSurge);

  // The smooth tongue: dark clear water over stone, the sky bent in its curve.
  vec3 V = normalize(cameraPosition - vWorld);
  float fres = 0.03 + 0.97 * pow(1.0 - abs(dot(n, V)), 5.0);
  vec3 glass = vec3(0.045, 0.075, 0.062) * (0.6 + a.r) + uSkyColor * (0.34 * smoothstep(0.42, 0.9, a.r + b.b * 0.25) + fres * 0.9 + 0.55 * exp(-s * 5.0));
  glass += uSunColor * 0.8 * pow(max(dot(reflect(-V, n), uToSun), 0.0), 26.0) * a.r;
  float glassAlpha = (1.0 - front) * (1.0 - veil) * (0.62 + 0.3 * a.r) * smoothstep(0.0, 0.25, halfW - abs(across));

  vec3 color = mix(glass, lit, white);
  float alpha = mix(glassAlpha, cover, white) * vSheet.y;
  alpha *= smoothstep(-0.02, 0.10, s) * (1.0 - smoothstep(H - mix(0.9, 0.35, thin), H, s));
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(applyHaze(color, vWorld), clamp(alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** One merged mesh for every curtain, ordered back to front, and where each sheet lands. */
export function createFalls(sheets: FallShape[], wall: GorgeWall, maps: GorgeMaps, uniforms: FlowUniforms) {
  const positions: number[] = [], sheetData: number[] = [], edges: number[] = [], flight: number[] = [], outs: number[] = [], indices: number[] = [];
  const landings: THREE.Vector3[] = [];
  const point = new THREE.Vector3(), normal = new THREE.Vector3();
  for (const sheet of sheets) {
    const nominal = (sheet.top === 'rim' ? wall.rimAt(sheet.arc) : sheet.top) - sheet.base;
    const rows = Math.max(28, Math.min(150, Math.round(nominal * 7))), columns = Math.max(6, Math.min(34, Math.round(sheet.width * 6)));
    const start = positions.length / 3, landing = new THREE.Vector3();
    // Fly every column first; then smooth across so the sheet never creases on a single stone.
    const out: Float32Array[] = [], air: Float32Array[] = [], hit: Float32Array[] = [], tops: number[] = [];
    for (let c = 0; c <= columns; c++) {
      const u = c / columns - .5, lipArc = sheet.arc + u * sheet.width;
      const top = sheet.top === 'rim' ? wall.rimAt(lipArc) + .05 : sheet.top, height = top - sheet.base, step = height / rows;
      const o = new Float32Array(rows + 1), t = new Float32Array(rows + 1), h = new Float32Array(rows + 1);
      let distance = wall.faceAt(lipArc, top - .05) + sheet.clear, away = sheet.throw, down = FALL_LIP_SPEED, clock = 0, broken = 0;
      for (let r = 0; r <= rows; r++) {
        const s = r * step, spread = 1 + sheet.spread * (r / rows);
        o[r] = distance; t[r] = clock; h[r] = broken;
        const dt = step / Math.max(.8, down);
        clock += dt; down += FALL_GRAVITY * dt; distance += away * dt; away *= Math.exp(-dt * .35); broken *= Math.exp(-step * .55);
        const rock = wall.faceAt(sheet.arc + u * sheet.width * spread + (sheet.drift ?? 0) * Math.pow(r / rows, 1.5), top - s - step) + sheet.clear;
        if (rock > distance && s > .4) {
          // Stone in the way: ride over it, lose speed, leave it thrown outward.
          broken = Math.min(1, broken + (rock - distance) * 2.2 + .12); distance = rock;
          away = Math.max(away, .55 + .25 * Math.min(4, down * .2)); down *= .9;
        }
      }
      out.push(o); air.push(t); hit.push(h); tops.push(top);
    }
    const blur = (set: Float32Array[], c: number, r: number) => {
      let sum = 0, weight = 0;
      for (let i = -2; i <= 2; i++) { const k = c + i; if (k < 0 || k > columns) continue; const w = 3 - Math.abs(i); sum += set[k][r] * w; weight += w; }
      return sum / weight;
    };
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      for (let c = 0; c <= columns; c++) {
        const u = c / columns - .5, height = tops[c] - sheet.base, s = v * height;
        const width = sheet.width * (1 + sheet.spread * v), across = u * width;
        const arc = sheet.arc + across + (sheet.drift ?? 0) * Math.pow(v, 1.5) + Math.sin(v * 3.1 + sheet.seed) * .14 * v;
        // Smoothing never pulls the water back into the stone.
        const distance = Math.max(blur(out, c, r), s > .4 ? wall.faceAt(arc, tops[c] - s) + .05 : -9);
        wall.pointAt(arc, tops[c] - s, distance + Math.cos(Math.PI * u) * (.05 + .3 * v) * Math.min(1, sheet.width / 3), point);
        wall.normalAt(arc, normal);
        positions.push(point.x, point.y, point.z);
        outs.push(normal.x, normal.y, normal.z);
        sheetData.push(sheet.seed, sheet.density, sheet.kind, nominal);
        edges.push(across, width / 2, s, height);
        flight.push(blur(air, c, r), blur(hit, c, r));
        if (r === rows) landing.add(point);
        if (r < rows && c < columns) { const a = start + r * (columns + 1) + c, b = a + columns + 1; indices.push(a, a + 1, b, a + 1, b + 1, b); }
      }
    }
    landings.push(landing.multiplyScalar(1 / (columns + 1)));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aOut', new THREE.Float32BufferAttribute(outs, 3));
  geometry.setAttribute('aSheet', new THREE.Float32BufferAttribute(sheetData, 4));
  geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute(edges, 4));
  geometry.setAttribute('aFlight', new THREE.Float32BufferAttribute(flight, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  const material = new THREE.ShaderMaterial({
    name: 'WaterfallCurtain',
    uniforms: {
      uTime: uniforms.time, uSurge: uniforms.surge, tFall: { value: maps.fall },
      uToSun: uniforms.toSun, uSunColor: uniforms.sunColor, uSkyColor: uniforms.skyColor,
      uFogColor: uniforms.fogColor, uFogDensity: uniforms.fogDensity,
    },
    vertexShader: FALL_VERTEX, fragmentShader: FALL_FRAGMENT,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'waterfall-curtains';
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  // Screen-space occlusion and mist read depth. Without this the ledges behind
  // the main body would print their shade across the water in front of them.
  const core = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    name: 'WaterfallCore', colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8,
    vertexShader: 'attribute vec4 aSheet, aEdge; varying vec4 vS, vE; void main(){vS=aSheet;vE=aEdge;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: 'varying vec4 vS, vE; void main(){if(vS.z>.5||abs(vE.x)>vE.y*.86||vE.z<.4||vE.w-vE.z<.3)discard;gl_FragColor=vec4(0.);}',
  }));
  core.name = 'waterfall-core'; core.renderOrder = 1; core.frustumCulled = false; core.raycast = () => {};
  mesh.add(core);
  return { mesh, landings };
}

const SPRAY_VERTEX = /* glsl */ `
attribute vec2 corner;
attribute vec4 aSeed;
attribute float aKind;
uniform float uTime;
uniform float uSurge;
uniform vec2 uViewport;
uniform float uPixelScale;
uniform vec3 uFoot;
uniform vec3 uSideFeet[2];
uniform vec3 uWind;
uniform vec4 uFall;      // centre x, lip y, half width at the lip, drop height
uniform vec2 uFallZ;     // z at the lip, horizontal speed off the lip
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
varying float vAcross;
varying float vAlpha;
varying vec3 vColor;
float rnd(float n) { return fract(sin(n) * 43758.5453123); }
vec3 ballistic(vec3 p0, vec3 v0, float drag, float g, float t) {
  float e = exp(-drag * t);
  float k = (1.0 - e) / drag;
  vec3 p = p0 + v0 * k;
  p.y -= g / drag * (t - k);
  return p;
}
void main() {
  float life, size, bright, drag, g;
  float blur = 0.035;
  vec3 p0, v0;
  float cyc, k, a;
  if (aKind < 0.5) {
    // Plunge spray: thrown up and out where the curtain hits the pool.
    life = 0.85 + aSeed.x * 0.95;
    cyc = uTime / life + aSeed.y; k = floor(cyc); a = fract(cyc);
    float r1 = rnd(aSeed.z * 91.7 + k * 1.37), r2 = rnd(aSeed.w * 47.3 + k * 2.11);
    float r3 = rnd(aSeed.z * 13.1 + aSeed.w * 71.9 + k * 0.73), r4 = rnd(aSeed.x * 29.3 + k * 3.07), r5 = rnd(r1 * 7.7 + k * 0.31);
    p0 = uFoot + vec3((r1 - 0.5) * uFall.z * 2.9, -0.2, (r2 - 0.5) * 1.1 + 0.25);
    float az = (r3 - 0.5) * 3.4;
    float speed = (1.0 + r4 * r4 * 5.0) * (0.8 + 0.35 * uSurge);
    float up = (2.5 + r5 * 7.0) * (0.78 + 0.4 * uSurge);
    v0 = vec3(sin(az) * speed, up, cos(az) * speed * 0.7 + 0.3);
    drag = 1.1; g = 9.8; size = 1.5 + aSeed.w * 2.2; bright = 1.5;
  } else if (aKind < 1.5) {
    // Drops shed along the curtain edges, falling just outside and ahead of it.
    life = 0.55 + aSeed.x * 0.7;
    cyc = uTime / life + aSeed.y; k = floor(cyc); a = fract(cyc);
    float r1 = rnd(aSeed.z * 61.3 + k * 1.91), r2 = rnd(aSeed.w * 37.9 + k * 0.57), r3 = rnd(aSeed.x * 83.1 + k * 2.71), r4 = rnd(r1 * 19.3 + k * 1.13);
    float s0 = 1.2 + r1 * (uFall.w - 5.0);
    float frac = s0 / uFall.w;
    float side = r2 < 0.5 ? -1.0 : 1.0;
    float halfW = uFall.z * (1.0 + 0.3 * frac) + 0.05 + r3 * 0.35;
    float tof0 = (sqrt(${(FALL_LIP_SPEED * FALL_LIP_SPEED).toFixed(3)} + ${(2 * FALL_GRAVITY).toFixed(2)} * s0) - ${FALL_LIP_SPEED.toFixed(2)}) / ${FALL_GRAVITY.toFixed(2)};
    p0 = vec3(uFall.x + side * halfW, uFall.y - s0, uFallZ.x + uFallZ.y * tof0 + 0.15 + r4 * 0.4);
    v0 = vec3(side * (0.1 + rnd(r3 + k) * 0.5), -sqrt(${(FALL_LIP_SPEED * FALL_LIP_SPEED).toFixed(3)} + ${(2 * FALL_GRAVITY).toFixed(2)} * s0), 0.15 + rnd(r4 + k * 0.3) * 0.45);
    drag = 0.25; g = ${FALL_GRAVITY.toFixed(2)}; size = 0.8 + aSeed.w * 0.9; bright = 0.45; blur = 0.06;
  } else if (aKind < 2.5) {
    // The side seep splashing on its ledge.
    life = 0.5 + aSeed.x * 0.5;
    cyc = uTime / life + aSeed.y; k = floor(cyc); a = fract(cyc);
    float r1 = rnd(aSeed.z * 17.9 + k * 1.3), r2 = rnd(aSeed.w * 23.3 + k * 0.9), r3 = rnd(aSeed.x * 11.1 + k * 2.2);
    p0 = (aSeed.y < 0.5 ? uSideFeet[0] : uSideFeet[1]) + vec3((r1 - 0.5) * 1.1, 0.05, (r2 - 0.5) * 0.5);
    float az = (r3 - 0.5) * 3.6;
    float speed = 0.4 + r2 * 1.3;
    v0 = vec3(sin(az) * speed, 1.0 + r1 * 1.8, cos(az) * speed * 0.6 + 0.2);
    drag = 1.6; g = 9.8; size = 0.9 + aSeed.w * 0.9; bright = 0.7;
  } else {
    // Fine droplets floating in the rising mist, catching the sun.
    life = 4.5 + aSeed.x * 3.5;
    cyc = uTime / life + aSeed.y; k = floor(cyc); a = fract(cyc);
    float r1 = rnd(aSeed.z * 41.7 + k * 1.7), r2 = rnd(aSeed.w * 29.1 + k * 0.41), r3 = rnd(aSeed.x * 7.3 + k * 1.9);
    p0 = uFoot + vec3((r1 - 0.5) * 8.0, 0.3 + r2 * 2.2, (r3 - 0.5) * 3.4 + 1.2);
    v0 = vec3(uWind.x + (r2 - 0.5) * 0.5, 0.55 + r1 * 0.6, uWind.z + 0.2);
    drag = 0.35; g = -0.15; size = 0.9 + aSeed.w * 0.7; bright = 0.55;
  }
  float t = a * life;
  vec3 head = ballistic(p0, v0, drag, g, t);
  vec3 tail = ballistic(p0, v0, drag, g, max(t - blur, 0.0));
  if (aKind > 2.5) {
    // Lazy wobble instead of a ballistic arc.
    vec3 w = vec3(sin(t * 1.3 + aSeed.z * 6.3), 0.0, cos(t * 1.1 + aSeed.w * 6.3)) * 0.25;
    head += w; tail = head - vec3(0.0, 0.02, 0.0);
  }
  vAlpha = smoothstep(0.0, 0.08, a) * (1.0 - smoothstep(0.7, 1.0, a));
  // Drops vanish once they fall back into the pool.
  vAlpha *= smoothstep(0.0, 0.1, head.y - 0.04);
  vec4 ch = projectionMatrix * modelViewMatrix * vec4(head, 1.0);
  vec4 ct = projectionMatrix * modelViewMatrix * vec4(tail, 1.0);
  if (ch.w < 0.05 || ct.w < 0.05 || vAlpha <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; vAcross = 0.0; vColor = vec3(0.0); return; }
  vec2 halfView = uViewport * 0.5;
  vec2 sh = ch.xy / ch.w * halfView, st = ct.xy / ct.w * halfView;
  vec2 d = sh - st;
  float len = length(d);
  vec2 dir = len > 1e-3 ? d / len : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);
  float width = size * uPixelScale;
  // Motion blur spreads a drop's light along its streak.
  vAlpha *= clamp((width * 2.0) / (len + width * 2.0), 0.35, 1.0);
  vec4 c = corner.y > 0.5 ? ch : ct;
  vec2 pixel = c.xy / c.w * halfView + perp * corner.x * width * 0.5 + dir * (corner.y * 2.0 - 1.0) * width * 0.5;
  gl_Position = vec4(pixel / halfView * c.w, c.z, c.w);
  vAcross = corner.x;
  vColor = (uSunColor * 0.9 + uSkyColor * 0.8) * bright * (0.85 + 0.25 * uSurge);
}
`;

const SPRAY_FRAGMENT = /* glsl */ `
varying float vAcross;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float a = (1.0 - vAcross * vAcross) * vAlpha;
  if (a <= 0.002) discard;
  gl_FragColor = vec4(vColor * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** The main fall as the droplets see it: lip centre, half width, drop and outward speed. */
export interface SprayFall { x: number; top: number; z: number; half: number; height: number; throw: number }
export interface SprayCounts { plunge: number; edge: number; side: number; floating: number }

/** Instanced, velocity-aligned droplet streaks; every position comes from the clock. */
export function createSpray(counts: SprayCounts, fall: SprayFall, uniforms: FlowUniforms, random: () => number) {
  const total = counts.plunge + counts.edge + counts.side + counts.floating;
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
  geometry.setAttribute('corner', new THREE.Float32BufferAttribute([-1, 0, 1, 0, -1, 1, 1, 1], 2));
  geometry.setIndex([0, 1, 2, 1, 3, 2]);
  const seeds = new Float32Array(total * 4), kinds = new Float32Array(total);
  let index = 0;
  ([['plunge', 0], ['edge', 1], ['side', 2], ['floating', 3]] as const).forEach(([name, kind]) => {
    for (let i = 0; i < counts[name]; i++, index++) {
      for (let j = 0; j < 4; j++) seeds[index * 4 + j] = random();
      kinds[index] = kind;
    }
  });
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.setAttribute('aKind', new THREE.InstancedBufferAttribute(kinds, 1));
  geometry.instanceCount = total;
  const material = new THREE.ShaderMaterial({
    name: 'WaterfallSpray',
    uniforms: {
      uTime: uniforms.time, uSurge: uniforms.surge, uViewport: uniforms.viewport, uPixelScale: { value: 1 },
      uFoot: uniforms.foot, uSideFeet: uniforms.sideFeet, uWind: uniforms.wind,
      uFall: { value: new THREE.Vector4(fall.x, fall.top, fall.half, fall.height) },
      uFallZ: { value: new THREE.Vector2(fall.z, fall.throw) },
      uSunColor: uniforms.sunColor, uSkyColor: uniforms.skyColor,
    },
    vertexShader: SPRAY_VERTEX, fragmentShader: SPRAY_FRAGMENT,
    transparent: true, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'waterfall-spray';
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return { mesh, setPixelScale(scale: number) { material.uniforms.uPixelScale.value = scale; } };
}

const MIST_VERTEX = /* glsl */ `
attribute vec2 corner;
attribute vec4 aSeed;
attribute float aKind;
uniform float uTime;
uniform float uSurge;
uniform vec3 uFoot;
uniform vec3 uSideFeet[2];
uniform vec3 uWind;
varying vec2 vQuad;
varying vec2 vRot;
varying float vAlpha;
varying float vAge;
varying vec3 vWorld;
#ifdef IN_AIR
varying vec4 vScreen;
#endif
float rnd(float n) { return fract(sin(n) * 43758.5453123); }
void main() {
  float side = step(0.5, aKind);
  float scale = mix(1.0, 0.32, side);
  float life = mix(5.0 + aSeed.x * 4.0, 3.5 + aSeed.x * 2.0, side);
  float cyc = uTime / life + aSeed.y;
  float k = floor(cyc), a = fract(cyc);
  float r1 = rnd(aSeed.z * 31.1 + k * 1.9), r2 = rnd(aSeed.w * 17.3 + k * 0.7), r3 = rnd(aSeed.x * 53.7 + k * 2.3);
  float t = a * life;
  vec3 foot = mix(uFoot, aSeed.y < 0.5 ? uSideFeet[0] : uSideFeet[1], side);
  vec3 c = foot + vec3((r1 - 0.5) * 8.0, 0.1 + r2 * 0.5, r3 * 2.2 + 0.2) * vec3(scale, 1.0, scale);
  // Buoyant billows: a quick rise that slows, spreading and leaning downwind.
  c.y += (0.55 + r3 * 0.85) * (1.0 - exp(-t * 0.45)) / 0.45 * mix(1.0, 0.5, side);
  c += uWind * t * mix(1.0, 0.6, side);
  c.x += ((r1 - 0.5) * 0.45 * t + sin(t * 0.9 + r2 * 6.28) * 0.3) * scale;
  c.z += 0.22 * t * scale;
  float radius = mix(1.0, 2.6 + r2 * 1.6, sqrt(a)) * scale;
  vAlpha = smoothstep(0.0, 0.14, a) * (1.0 - smoothstep(0.38, 1.0, a)) * (0.7 + 0.45 * uSurge) * mix(1.0, 0.5, side);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float angle = r1 * 6.2831853 + t * (r3 - 0.5) * 0.35;
  vRot = vec2(cos(angle), sin(angle));
  vec3 world = c + (right * corner.x + up * corner.y) * radius;
  vQuad = corner; vAge = a; vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  #ifdef IN_AIR
  vScreen = vec4(gl_Position.xy * 0.5 + 0.5 * gl_Position.w, 0.0, gl_Position.w);
  #endif
}
`;

const MIST_FRAGMENT = /* glsl */ `
uniform sampler2D tPuff;
uniform vec3 uToSun;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform float uWaterY;
uniform float uOpacity;
#ifdef IN_AIR
uniform sampler2D tDepth;
varying vec4 vScreen;
#endif
${GLSL_FOG}
varying vec2 vQuad;
varying vec2 vRot;
varying float vAlpha;
varying float vAge;
varying vec3 vWorld;
void main() {
  vec2 q = vQuad;
  if (dot(q, q) > 1.0) discard;
  #ifdef IN_AIR
  ivec2 seen = textureSize(tDepth, 0);
  if (gl_FragCoord.z > texelFetch(tDepth, ivec2(vScreen.xy / vScreen.w * vec2(seen)), 0).x) discard;
  #endif
  vec2 r = vec2(q.x * vRot.x - q.y * vRot.y, q.x * vRot.y + q.y * vRot.x);
  // Two puff shapes cross-fade as the billow ages, so its outline evolves.
  float a = texture2D(tPuff, r * 0.5 + 0.5).r;
  float b = texture2D(tPuff, vec2(-r.y, r.x) * 0.5 + 0.5).g;
  vec4 shape = texture2D(tPuff, q * 0.5 + 0.5);
  float density = mix(a, b, smoothstep(0.15, 0.85, vAge)) * 0.7 + shape.b * shape.b * 0.3;
  // A rounded body for lighting: sunward flanks bright, the rest lit by the sky.
  vec3 nView = normalize(vec3(q, sqrt(max(1.0 - dot(q, q), 0.0)) + 0.35));
  vec3 sunView = normalize((viewMatrix * vec4(uToSun, 0.0)).xyz);
  float lit = clamp(0.5 + 0.5 * dot(nView, sunView), 0.0, 1.0);
  vec3 color = uSunColor * (0.15 + 0.85 * lit) * 0.75 + uSkyColor * 0.7;
  // Analytic soft contact with the pool: no hard line where the card meets water.
  float contact = smoothstep(0.0, 0.9, vWorld.y - uWaterY);
  float alpha = density * vAlpha * contact * uOpacity;
  if (alpha <= 0.002) discard;
  #ifdef IN_AIR
  gl_FragColor = vec4(applyHaze(color, vWorld) * alpha, alpha);
  #else
  gl_FragColor = vec4(applyHaze(color, vWorld), alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #endif
}
`;

/** Camera-facing billows rising from the plunge (and a few from the side falls).
 * `mesh` stands in the scene; `veils` are the same billows drawn into the marched air. */
export function createMist(counts: { plunge: number; side: number }, textures: WaterfallTextures, uniforms: FlowUniforms, random: () => number, waterY: number) {
  const total = counts.plunge + counts.side;
  const geometry = new THREE.InstancedBufferGeometry();
  // Eight-sided cards hug the round puffs, so less empty air is drawn than with squares.
  const corners = Array.from({ length: 8 }, (_, i) => [Math.cos((i + .5) * Math.PI / 4), Math.sin((i + .5) * Math.PI / 4)].map(value => value / Math.cos(Math.PI / 8))).flat();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(24), 3));
  geometry.setAttribute('corner', new THREE.Float32BufferAttribute(corners, 2));
  geometry.setIndex([1, 2, 3, 4, 5, 6].flatMap(i => [0, i, i + 1]));
  const seeds = new Float32Array(total * 4), kinds = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    for (let j = 0; j < 4; j++) seeds[i * 4 + j] = random();
    kinds[i] = i < counts.plunge ? 0 : 1;
  }
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.setAttribute('aKind', new THREE.InstancedBufferAttribute(kinds, 1));
  geometry.instanceCount = total;
  const billows = (name: string, opacity: number, extra: THREE.ShaderMaterialParameters) => {
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name,
      uniforms: {
        uTime: uniforms.time, uSurge: uniforms.surge, uFoot: uniforms.foot, uSideFeet: uniforms.sideFeet, uWind: uniforms.wind,
        tPuff: { value: textures.puff }, uToSun: uniforms.toSun, uSunColor: uniforms.sunColor, uSkyColor: uniforms.skyColor,
        uWaterY: { value: waterY }, uOpacity: { value: opacity }, uFogColor: uniforms.fogColor, uFogDensity: uniforms.fogDensity,
      },
      vertexShader: MIST_VERTEX, fragmentShader: MIST_FRAGMENT,
      transparent: true, depthWrite: false, ...extra,
    }));
    mesh.name = name; mesh.frustumCulled = false; mesh.renderOrder = 4;
    return mesh;
  };
  return {
    // Without the marched air, denser billows stand in for it.
    mesh: billows('waterfall-mist', .13, {}),
    // Behind the air in front of them: light added through what that air lets pass, then dimming what lies beyond.
    veils: billows('waterfall-veils', .05, {
      defines: { IN_AIR: '' }, depthTest: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    }),
  };
}

const BOIL_VERTEX = /* glsl */ `
uniform sampler2D tRipple;
uniform float uTime;
uniform float uSurge;
uniform vec3 uFoot;
uniform vec2 uRadius;
varying vec3 vWorld;
varying float vRim;
varying vec2 vFlowUv;
varying vec2 vFlow;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec2 rel = (world.xz - uFoot.xz) / uRadius;
  float r = length(rel);
  vRim = 1.0 - smoothstep(0.35, 1.0, r);
  vec2 dir = (world.xz - uFoot.xz) / max(length(world.xz - uFoot.xz), 0.05);
  vec2 flow = dir * 0.55;
  float ph0 = fract(uTime * 0.5), ph1 = fract(uTime * 0.5 + 0.5);
  float h0 = textureLod(tRipple, world.xz * 0.42 - flow * ph0, 0.0).a;
  float h1 = textureLod(tRipple, world.xz * 0.42 - flow * ph1 + vec2(0.37, 0.61), 0.0).a;
  float h = mix(h0, h1, abs(1.0 - 2.0 * ph0));
  // The water heaves highest where the curtain lands and settles toward the rim.
  world.y += (0.06 + 0.42 * h * h) * vRim * (1.15 - 0.5 * r) * (0.8 + 0.35 * uSurge);
  vWorld = world.xyz;
  vFlowUv = world.xz;
  vFlow = flow;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const BOIL_FRAGMENT = /* glsl */ `
uniform sampler2D tWater;
uniform float uTime;
uniform vec3 uToSun;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
${GLSL_FOG}
varying vec3 vWorld;
varying float vRim;
varying vec2 vFlowUv;
varying vec2 vFlow;
void main() {
  vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  if (n.y < 0.0) n = -n;
  float ph0 = fract(uTime * 0.5), ph1 = fract(uTime * 0.5 + 0.5);
  float l0 = texture2D(tWater, vFlowUv * 0.55 - vFlow * ph0 * 1.3).r;
  float l1 = texture2D(tWater, vFlowUv * 0.55 - vFlow * ph1 * 1.3 + vec2(0.29, 0.53)).r;
  float w = abs(1.0 - 2.0 * ph0);
  float lace = 0.5 + (mix(l0, l1, w) - 0.5) / max(sqrt(w * w + (1.0 - w) * (1.0 - w)), 0.5);
  float wrap = clamp((dot(n, uToSun) + 0.4) / 1.4, 0.0, 1.0);
  vec3 color = (uSunColor * wrap * 0.85 + uSkyColor * 0.9) * (0.72 + 0.3 * lace);
  float alpha = vRim * (0.6 + 0.4 * smoothstep(0.25, 0.7, lace));
  gl_FragColor = vec4(applyHaze(color, vWorld), clamp(alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Churning white water heaped up where the curtain lands. */
export function createBoil(textures: WaterfallTextures, uniforms: FlowUniforms, radius: THREE.Vector2, y: number) {
  const geometry = new THREE.PlaneGeometry(radius.x * 2, radius.y * 2, 56, 28);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.ShaderMaterial({
    name: 'WaterfallBoil',
    uniforms: {
      tRipple: { value: textures.ripple }, tWater: { value: textures.water }, uTime: uniforms.time, uSurge: uniforms.surge,
      uFoot: uniforms.foot, uRadius: { value: radius.clone() }, uToSun: uniforms.toSun, uSunColor: uniforms.sunColor, uSkyColor: uniforms.skyColor,
      uFogColor: uniforms.fogColor, uFogDensity: uniforms.fogDensity,
    },
    vertexShader: BOIL_VERTEX, fragmentShader: BOIL_FRAGMENT,
    transparent: true, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'waterfall-boil';
  mesh.position.set(uniforms.foot.value.x, y, uniforms.foot.value.z + .25);
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  return mesh;
}
