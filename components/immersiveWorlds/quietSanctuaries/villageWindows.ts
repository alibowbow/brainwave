import * as THREE from 'three';
import { GLSL_NOISE } from '../shared/render/glsl';

/*
 * Village windows with a room behind the glass (original, code-only). Each pane traces the view
 * ray into a box room (interior mapping, after van Dongen 2008), so the room shifts with true
 * parallax as the view moves: papered walls with a wainscot and a picture, a plank floor with a
 * rug, a beamed ceiling, lit by a table lamp whose glowing shade, stand and table stand out as
 * silhouettes, with an armchair's back in front of them. Curtains hang just inside the glass,
 * glowing where the room lights them from behind (drapes, tied-back drapes or a half-height
 * cafe curtain), and frost feathers in from every pane edge, scattering the room's warm light.
 * The glass reflects the night sky at grazing angles. Dark rooms keep only frost and reflection.
 *
 * Geometry: one plane per window (`windowRoomGeometry`) carrying a `room` attribute
 * (width, height, seed, light level), so every window in the village batches into one draw.
 * The plane is a cheap shader on a few thousand pixels; no extra pass, no textures.
 */

/** A window-sized plane (local xy, facing +z) with its room description. */
export function windowRoomGeometry(width: number, height: number, seed: number, level: number) {
  const geometry = new THREE.PlaneGeometry(width, height);
  const room = new Float32Array(geometry.getAttribute('position').count * 4);
  for (let i = 0; i < room.length; i += 4) room.set([width, height, seed, level], i);
  geometry.setAttribute('room', new THREE.BufferAttribute(room, 4));
  return geometry;
}

const VERTEX = /* glsl */ `
attribute vec4 room;
varying vec2 vUv; varying vec4 vRoom; varying vec3 vWorld; varying vec3 vNormalW;
void main() {
  vUv = uv; vRoom = room;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
${GLSL_NOISE}
uniform vec3 uSkyTop;
uniform vec3 uSkyLow;
uniform float uTime;
varying vec2 vUv; varying vec4 vRoom; varying vec3 vWorld; varying vec3 vNormalW;

/** A periodic pattern's detail weight: 1 while a period spans a few pixels, 0 once it would alias. */
float aaFade(float x) { return clamp(1.0 - fwidth(x) * 1.8, 0.0, 1.0); }
float rectMask(vec2 p, vec2 centre, vec2 halfSize, float soft) {
  vec2 d = abs(p - centre) - halfSize;
  return 1.0 - smoothstep(-soft, soft, max(d.x, d.y));
}
// Point on the plane z = depth along the ray, and whether it lies in front of the room surface.
vec2 cardHit(vec3 ro, vec3 rd, float depth, float tRoom, out float inFront) {
  float t = (depth - ro.z) / rd.z;
  inFront = step(t, tRoom);
  return (ro + rd * t).xy;
}

void main() {
  // The seed is an integer; round it, so interpolation never flips the hash between pixels.
  float w = vRoom.x, h = vRoom.y, seed = floor(vRoom.z + .5), level = vRoom.w;
  vec3 h1 = bwHash3(vec3(seed, 3.0, 7.0)), h2 = bwHash3(vec3(seed, 11.0, 5.0)), h3 = bwHash3(vec3(seed, 19.0, 2.0));
  vec3 N = normalize(vNormalW);
  vec3 R = normalize(cross(vec3(0.0, 1.0, 0.0), N));
  vec3 V = normalize(vWorld - cameraPosition);
  // Room space: x along the wall, y up, z into the room.
  vec3 rd = vec3(dot(V, R), V.y, max(-dot(V, N), 1e-3));
  vec2 pane = (vUv - .5) * vec2(w, h);
  vec3 ro = vec3(pane, 0.0);

  // The room: wider than the window, floor below the sill, ceiling above the head.
  float roomW = max(2.6, w * 3.4), depth = 2.6 + h1.x * 1.4, ox = (h1.y - .5) * .9;
  vec3 bmin = vec3(-roomW * .5 + ox, -1.05, 0.0), bmax = vec3(roomW * .5 + ox, 1.15, depth);
  vec3 tFar = max((bmin - ro) / rd, (bmax - ro) / rd);
  float t = min(min(tFar.x, tFar.y), tFar.z);
  vec3 p = ro + rd * t;

  // Palette: papered walls, painted wainscot, planks, a rug.
  vec3 paper = h2.x < .25 ? vec3(.62, .5, .34) : h2.x < .5 ? vec3(.46, .5, .36) : h2.x < .75 ? vec3(.64, .42, .36) : vec3(.6, .55, .44);
  vec3 lampPos = vec3(ox + (h1.z - .5) * roomW * .45, -.2, depth * (.5 + .2 * h2.y));
  vec3 n; vec3 albedo;
  if (t == tFar.z) {
    n = vec3(0.0, 0.0, -1.0);
    float stripes = .95 + .07 * (smoothstep(.3, .7, abs(fract(p.x * 7.0) - .5) * 2.0) - .5) * aaFade(p.x * 7.0);
    albedo = paper * stripes;
    albedo = mix(albedo, paper * .55 + vec3(.05, .03, .0), step(p.y, -.42));
    albedo *= 1.0 - .5 * step(abs(p.y + .42), .025);
    // A framed picture and a little shelf.
    vec2 frame = vec2(ox + (h3.x - .5) * roomW * .5, .38);
    float outer = rectMask(p.xy, frame, vec2(.27, .2), .006), inner = rectMask(p.xy, frame, vec2(.22, .15), .006);
    albedo = mix(albedo, vec3(.16, .1, .06), outer - inner);
    albedo = mix(albedo, mix(vec3(.3, .36, .3), vec3(.55, .45, .3), smoothstep(-.1, .1, p.y - frame.y)), inner);
  } else if (t == tFar.y) {
    if (rd.y < 0.0) {
      n = vec3(0.0, 1.0, 0.0);
      float plank = bwHash1(vec3(floor(p.x * 6.0), seed, 1.0));
      albedo = vec3(.32, .19, .1) * (.78 + .3 * plank) * (1.0 - .35 * step(.94, fract(p.x * 6.0)));
      vec2 rug = (p.xz - vec2(ox, depth * .5)) / vec2(roomW * .3, depth * .28);
      float onRug = 1.0 - smoothstep(.9, 1.0, length(rug));
      vec3 rugColor = mix(vec3(.42, .1, .07), vec3(.5, .34, .14), step(.6, length(rug)) * step(length(rug), .75));
      albedo = mix(albedo, rugColor, onRug);
    } else {
      n = vec3(0.0, -1.0, 0.0);
      float beam = step(.82, fract(p.z * 1.4 + h3.y));
      albedo = mix(vec3(.55, .48, .38), vec3(.2, .12, .07), beam);
    }
  } else {
    n = vec3(-sign(rd.x), 0.0, 0.0);
    albedo = paper * .9;
    albedo = mix(albedo, paper * .55 + vec3(.05, .03, .0), step(p.y, -.42));
    // A tall dresser against one side wall.
    float dresser = rectMask(vec2(p.z, p.y), vec2(depth * (.35 + .3 * h3.z), -.45), vec2(.35, .6), .01) * step(0.0, rd.x * (h3.z - .5));
    albedo = mix(albedo, vec3(.2, .12, .07), dresser);
  }

  // A warm table lamp lights the room; a little bounce fills the shadows.
  vec3 toLamp = lampPos + vec3(0.0, .1, 0.0) - p;
  float d2 = dot(toLamp, toLamp);
  float lambert = max(dot(n, toLamp * inversesqrt(d2)), 0.0);
  vec3 lampLight = vec3(1.0, .6, .3);
  vec3 light = lampLight * (2.6 * lambert / (d2 + .25) + .09);
  // The lamp's shade throws a brighter ring on the wall right behind it, darker below the shade.
  float shadeCone = smoothstep(-.4, .2, p.y - lampPos.y - abs(p.x - lampPos.x) * .4);
  light *= mix(.6, 1.15, shadeCone);
  vec3 c = albedo * light;

  // Silhouettes in the room: the lamp (glowing shade on a stand on a small table), and an armchair.
  float front;
  vec2 q = cardHit(ro, rd, lampPos.z - .05, t, front);
  float shadeY = q.y - lampPos.y;
  float shadeHalf = .15 - .05 * (shadeY + .1) / .22;
  float shade = step(abs(q.x - lampPos.x), shadeHalf) * step(-.1, shadeY) * step(shadeY, .12) * front;
  float stand = rectMask(q, vec2(lampPos.x, -.3), vec2(.018, .12), .004) * front;
  float table = (rectMask(q, vec2(lampPos.x, -.47), vec2(.38, .025), .004) + rectMask(q, vec2(lampPos.x - .3, -.76), vec2(.025, .29), .004) + rectMask(q, vec2(lampPos.x + .3, -.76), vec2(.025, .29), .004)) * front;
  c = mix(c, vec3(.03, .018, .01) + lampLight * .03, clamp(table + stand, 0.0, 1.0));
  vec3 shadeGlow = lampLight * mix(4.5, 2.4, smoothstep(-.1, .12, shadeY)) * (.9 + .1 * sin(q.x * 60.0));
  c = mix(c, shadeGlow, shade);
  float chairFront;
  float chairX = lampPos.x + (h2.z < .5 ? -.75 : .75);
  vec2 qc = cardHit(ro, rd, .9 + .4 * h3.x, t, chairFront);
  vec2 cd = (qc - vec2(chairX, -.56)) / vec2(.42, .56);
  float chair = (1.0 - smoothstep(.92, 1.0, length(vec2(cd.x, max(cd.y, 0.0) * 1.3)))) * step(cd.y, .8) * step(-1.0, cd.y);
  float arms = rectMask(qc, vec2(chairX - .42, -.72), vec2(.08, .2), .02) + rectMask(qc, vec2(chairX + .42, -.72), vec2(.08, .2), .02);
  chair = clamp(chair + arms, 0.0, 1.0) * chairFront;
  vec3 chairColor = vec3(.07, .025, .015) + lampLight * .1 * smoothstep(.3, .95, cd.y);
  c = mix(c, chairColor, chair);
  c *= level;

  // Curtains just inside the glass, lit through from the room behind them.
  float roomGlow = (.55 + .45 * smoothstep(.0, .5, level)) * level;
  vec3 cloth = h3.y < .33 ? vec3(.75, .2, .12) : h3.y < .66 ? vec3(.92, .8, .62) : vec3(.4, .5, .3);
  float kind = h3.z;
  float folds = .5 + .5 * sin(pane.x * 40.0 + sin(pane.y * 3.0 + seed) * 1.4) * aaFade(pane.x * 40.0 / 6.2832);
  if (kind < .7) {
    // Side drapes, sometimes caught back at sill height.
    float tie = kind < .35 ? 0.0 : .5 * exp(-pow((pane.y + h * .08) / (h * .22), 2.0));
    float reach = w * (.22 + .08 * h1.x) * (1.0 - tie);
    float drape = smoothstep(-.01, .01, reach - (pane.x + w * .5)) + smoothstep(-.01, .01, reach - (w * .5 - pane.x));
    vec3 lit = cloth * (.25 + .75 * folds) * 1.6 * roomGlow;
    c = mix(c, lit, clamp(drape, 0.0, 1.0));
  } else {
    // A sheer cafe curtain over the lower half, with a scalloped lace hem along its top.
    float top = -h * .05 + .015 * sin(pane.x * 40.0) * aaFade(pane.x * 40.0 / 6.2832);
    float sheer = step(pane.y, top);
    float lace = .5 + .5 * sin(pane.x * 70.0) * sin(pane.y * 70.0) * aaFade(pane.x * 70.0 / 6.2832);
    c = mix(c, c * .45 + vec3(1.0, .82, .62) * (.55 + .25 * lace) * roomGlow, sheer * .85);
  }

  // Frost: a narrow, feathered fringe along the frame, deepest in the lower corners where the
  // cold pools, and a faint rime along the mullions. It softens the room behind it rather than
  // hiding it: a paler, lit veil, never a white overlay.
  float fx = w * .5 - .06 - abs(pane.x);
  float fyBottom = pane.y + h * .5 - .056, fyTop = h * .5 - .056 - pane.y;
  float outer = min(min(fx, fyTop), fyBottom);
  float lowCorner = (1.0 - smoothstep(0.0, .15, fx)) * (1.0 - smoothstep(0.0, .15, fyBottom));
  float growth = bwFbm3(vec3(pane * 9.0, seed * 3.1));
  float reach = .012 + .01 * h2.y + .07 * lowCorner + .02 * (1.0 - smoothstep(0.0, .1, fyBottom));
  float frost = (1.0 - smoothstep(reach * .3, reach, outer + growth * .014)) * .8;
  float mullion = min(abs(pane.x) - .018, abs(pane.y - h * .03) - .014);
  frost = max(frost, (1.0 - smoothstep(0.0, .012, mullion + growth * .006)) * .35);
  vec3 frostLight = mix(c, vec3(1.0, .86, .7) * (.35 + .8 * level) * level, .5) + vec3(.04, .055, .08);
  c = mix(c, frostLight, frost);

  // The glass reflects the night sky, strongly only at grazing angles.
  float cosV = max(dot(-V, N), 0.0);
  float fresnel = .04 + .9 * pow(1.0 - cosV, 5.0);
  vec3 r = reflect(V, N);
  c += mix(uSkyLow, uSkyTop, smoothstep(-.1, .6, r.y)) * fresnel * (1.0 - frost * .6);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createWindowRoomMaterial(sky: { top: THREE.ColorRepresentation; low: THREE.ColorRepresentation }) {
  const top = new THREE.Color(sky.top), low = new THREE.Color(sky.low);
  return new THREE.ShaderMaterial({
    name: 'Village window rooms',
    uniforms: { uSkyTop: { value: new THREE.Vector3(top.r, top.g, top.b) }, uSkyLow: { value: new THREE.Vector3(low.r, low.g, low.b) }, uTime: { value: 0 } },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
  });
}
