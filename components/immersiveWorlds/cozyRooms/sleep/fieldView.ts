import * as THREE from 'three';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { supportsHdrTargets } from '../../shared/render/hdrPipeline';
import { seeded } from '../../shared/render/noise';
import { FullscreenPass, passMaterial } from '../../shared/render/targets';
import { taperedTube } from '../geometry';
import { GLASS_Z, MOON_TRAVEL, WIN } from './plan';

/*
 * The night outside: rice fields under the moon, a farm road, an old zelkova
 * and a village at the foot of the hills. All of it is so far away that only
 * the direction of view matters, so the land is painted once into a wide
 * picture; sky, clouds, wind over the rice, smoke and fireflies are drawn
 * live. A leafy branch hangs just outside the glass, close enough to be real
 * geometry and to throw its shadow inside.
 */

/** Part of the view the painted land covers, as slopes to the right and up. */
const LAND = { x0: -.27, x1: .27, y0: -.17, y1: .23 };
const LAND_SIZE = [1400, 1037] as const;
/** The window looks out from this many metres above the plain, whose far end lies this far below eye level. */
const EYE = 6, FAR = -.0145;
const f = (n: number) => n.toFixed(5);

const LAND_FRAGMENT = /* glsl */ `
${GLSL_NOISE}
uniform vec2 uShift;
varying vec2 vUv;
float pow2(float x) { return x * x; }
bool onPlain;
const float FAR = ${f(FAR)}, EYE = ${f(EYE)}, PX = ${f((LAND.x1 - LAND.x0) / LAND_SIZE[0])};
/** Paint over what is there. Above the plain alpha is cover; on it, freedom to move, which nothing solid has. */
vec4 over(vec4 back, vec3 paint, float cover) { return vec4(mix(back.rgb, paint, cover), onPlain ? back.a * (1.0 - cover) : max(back.a, cover)); }
/** How much of a pattern survives once a pixel spans this many of its repeats. */
float kept(float cycles) { return 1.0 - smoothstep(0.3, 0.85, cycles); }

float ridge(float x, float seed, float rough) {
  float h = bwNoise(vec3(x * 6.0, seed, 0.5)) * 0.6, a = 0.32, k = 14.0;
  for (int i = 0; i < 5; i++) { h += a * (0.5 - abs(bwNoise(vec3(x * k, seed + float(i) * 3.7, 1.5)))) * rough; a *= 0.5; k *= 2.1; }
  return h;
}
/** Skyline of a wood above its ground: rounded crowns of many sizes standing close. Positive inside. */
float crowns(float x, float every, float tall, float seed, float y) {
  float best = -1.0;
  for (int k = -2; k <= 2; k++) {
    float cell = floor(x / every) + float(k); vec3 h = bwHash3(vec3(cell, seed, 3.0));
    float at = (cell + 0.5 + (h.x - 0.5) * 0.8) * every, r = every * (0.5 + 0.45 * h.y), top = tall * (0.5 + 0.65 * h.z);
    best = max(best, r - length(vec2(x - at, (y - top + r) * 0.85)));
    best = max(best, min(top - r - y, r - abs(x - at)));
  }
  return best;
}

/** Middle of the farm road at a distance, metres to the right. */
float roadAt(float z) { float s = clamp((EYE / z + FAR) / 0.16, 0.0, 1.0); return z * (mix(-0.012, 0.07, s * sqrt(s)) + 0.03 * sin(s * 6.5 + 0.5) * (1.0 - s)); }

const mat2 LIE = mat2(0.927, -0.375, 0.375, 0.927);
struct Plot { vec3 h; vec2 a; float rim; };
/** The field under a point of the plain: its own dice, place along its rows, distance to the bank round it. */
Plot plotAt(vec2 g) {
  g += 3.0 * vec2(bwNoise(vec3(g * 0.016, 1.0)), bwNoise(vec3(g * 0.016, 2.0)));
  vec2 a = LIE * g; float col = floor(a.x / 24.0), shift = bwHash1(vec3(col, 5.0, 5.0)) * 60.0, row = floor((a.y + shift) / 52.0);
  vec2 inside = vec2(a.x - col * 24.0, a.y + shift - row * 52.0), away = min(inside, vec2(24.0, 52.0) - inside);
  return Plot(bwHash3(vec3(col, row, 9.0)), a, min(away.x, away.y));
}
bool rice(Plot plot) { return plot.h.x < 0.7; }

/** The plain at night: rice standing in its fields, stubble, rows of greens, banks and the road. Alpha is how freely the wind moves it. */
vec4 plain(vec2 p) {
  // The top of the standing rice is met first; where a bank or the road parts it, the eye goes on to the ground.
  const float TALL = 0.85;
  float zTop = (EYE - TALL) / -p.y, z = EYE / -p.y;
  vec2 top = vec2(p.x * zTop, zTop), low = vec2(p.x * z, z);
  float fx = z * PX, fz = z * z / EYE * PX;
  Plot upper = plotAt(top), lower = upper;
  float verge = abs(top.x - roadAt(top.y)) - 2.9, road = abs(low.x - roadAt(low.y));
  float tuft = bwNoise(vec3(p.x * z * 5.5, log(z) * 34.0, 3.0)) * 0.7 + bwNoise(vec3(p.x * z * 1.3, log(z) * 12.0, 7.0)) * 0.5;
  bool standing = rice(upper) && upper.rim > 0.6 + 0.3 * tuft && verge > 0.5 * tuft;
  vec3 c; float moves = 0.0;
  // Ears and leaves: about as wide as tall to the eye at every distance.
  float down = PX / -p.y;
  vec2 q = vec2(p.x * z, log(z));
  float ears = 0.45 * bwNoise(vec3(q * vec2(4.2, 26.0), 1.0)) * kept(max(fx * 4.2, 26.0 * down)) + 0.9 * bwNoise(vec3(q * vec2(11.0, 48.0), 2.0)) * kept(max(fx * 11.0, 48.0 * down)) + 0.7 * bwNoise(vec3(q * vec2(24.0, 95.0), 4.0)) * kept(max(fx * 24.0, 95.0 * down));
  float broad = bwFbm3(vec3(low * vec2(0.09, 0.05), 6.0));
  if (!standing) lower = plotAt(low);
  if (standing) {
    vec2 n = upper.h.y < 0.6 ? vec2(LIE[0].x, LIE[1].x) : vec2(LIE[0].y, LIE[1].y);
    float place = upper.h.y < 0.6 ? upper.a.x : upper.a.y, cross_ = abs(n.x) * fx + abs(n.y) * fz;
    float rows = cos(place * 6.2831853 / 0.62) * kept(cross_ / 0.62) * 0.5 + cos(place * 6.2831853 / 2.48) * kept(cross_ / 2.48) * 0.22;
    vec3 ripe = vec3(0.043, 0.036, 0.023), green = vec3(0.015, 0.025, 0.021);
    c = mix(green, ripe, smoothstep(0.12, 0.42, upper.h.x + 0.12 * broad)) * (0.86 + 0.28 * upper.h.z);
    c *= max(0.12, 1.0 + 0.45 * rows + 0.6 * ears + 0.5 * broad);
    // The edge of the stand catches light along its brow.
    c *= 1.0 + 0.55 * smoothstep(1.7, 0.7, upper.rim) * kept(fx * 1.5);
    moves = 1.0;
  } else if (rice(lower) && lower.rim > 0.7 && road > 3.0) {
    c = vec3(0.0085, 0.012, 0.0125) * (1.0 + 0.7 * ears);
  } else {
    vec3 bank = vec3(0.019, 0.029, 0.023) * max(0.15, 1.0 + 1.1 * ears + 0.3 * broad);
    c = bank; moves = 0.35;
    if (lower.rim > 0.6 && !rice(lower)) {
      vec2 n = vec2(LIE[0].x, LIE[1].x); float cross_ = abs(n.x) * fx + abs(n.y) * fz;
      if (lower.h.x < 0.86) {
        // Cut stubble in pale lines over bare earth.
        float line_ = cos(lower.a.x * 6.2831853 / 0.9) * kept(cross_ / 0.9);
        c = mix(vec3(0.02, 0.019, 0.021), vec3(0.046, 0.042, 0.036), 0.5 + 0.5 * line_) * max(0.2, 1.0 + 0.6 * ears + 0.4 * broad); moves = 0.0;
      } else {
        float line_ = cos(lower.a.x * 6.2831853 / 1.5) * kept(cross_ / 1.5);
        c = mix(vec3(0.012, 0.012, 0.015), vec3(0.026, 0.041, 0.033), smoothstep(-0.3, 0.5, line_ + 0.5 * ears)) * (1.0 + 0.3 * broad); moves = 0.3;
      }
    }
    // A dirt road: two pale tracks, grass between them and a ragged verge.
    if (road < 2.4) {
    float edge = 1.55 + 0.3 * tuft, soft = max(fx, 0.09), lane = smoothstep(edge + soft, edge - soft, road);
    float grit = bwFbm3(vec3(q * vec2(2.2, 16.0), 8.0)) + 0.5 * bwNoise(vec3(q * vec2(14.0, 60.0), 3.0)) * kept(max(fx * 14.0, 60.0 * down));
    vec3 earth = vec3(0.066, 0.064, 0.066) * max(0.3, 1.0 + 0.5 * grit) * (1.0 - 0.3 * smoothstep(0.45, 0.0, abs(road - 0.95)));
    float middle = smoothstep(0.42 + soft, 0.42 - soft, road - 0.16 * tuft) * (0.55 + 0.45 * smoothstep(-0.4, 0.3, bwNoise(vec3(low * 0.13, 5.0))));
    c = mix(c, mix(earth, bank * 1.15, middle), lane); moves *= 1.0 - lane * (1.0 - middle);
    }
  }
  return vec4(c, moves);
}

float leafy(vec2 p, vec2 at, vec2 r) {
  vec2 d = p - at;
  return 1.0 - length(d / r) + 0.34 * bwNoise(vec3(d * 38.0, 3.0)) + 0.26 * bwNoise(vec3(d * 95.0, 2.0)) + 0.2 * bwNoise(vec3(d * 230.0, 5.0)) + 0.13 * bwNoise(vec3(d * 560.0, 4.0));
}
float stroke(vec2 p, vec2 a, vec2 b, float ra, float rb) {
  vec2 d = b - a; float t = clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0);
  return mix(ra, rb, t) - length(p - a - d * t);
}
float drawn(float inside) { return smoothstep(-0.6 * PX, 0.6 * PX, inside); }

void main() {
  vec2 p = mix(vec2(${f(LAND.x0)}, ${f(LAND.y0)}), vec2(${f(LAND.x1)}, ${f(LAND.y1)}), vUv) + PX * uShift;
  if (p.y > 0.105) { gl_FragColor = vec4(0.0); return; }
  onPlain = p.y <= FAR;
  const vec3 AIR = vec3(0.046, 0.07, 0.122);
  vec4 c = vec4(AIR, 0.0);
  if (p.y > FAR) {
    float veil = bwFbm3(vec3(p.x * 8.0, p.y * 40.0, 4.0));
    // Three ranges of hills, each darker and nearer than the last; the nearest is a wooded slope behind the village.
    for (int i = 0; i < 3; i++) {
      float k = float(i);
      float top = mix(0.05, 0.004, k * 0.5) + ridge(p.x + k * 0.31, 11.0 + k * 9.0, 1.0 - 0.3 * k) * (0.044 - 0.013 * k) + (k == 0.0 ? 0.026 * exp(-pow2(p.x * 7.0 - 0.35)) : 0.0) + (k == 2.0 ? 0.03 * smoothstep(0.0, -0.2, p.x) + 0.014 * smoothstep(0.06, 0.2, p.x) : 0.0);
      float inside = top - p.y;
      if (inside < -0.012) continue;
      if (k > 0.5) inside = max(inside, crowns(p.x, 0.0022 + 0.0022 * k, 0.0022 + 0.0024 * k, 5.0 + k, p.y - top + 0.002) + 0.0006 * bwNoise(vec3(p * 700.0, k)));
      vec3 rock = mix(vec3(0.026, 0.042, 0.079), vec3(0.0075, 0.0125, 0.018), k * 0.5);
      // Spurs and hollows in the far hills; the crowns of trees, one behind another, in the near one.
      float spur = bwFbm3(vec3(p.x * 52.0 + p.y * 44.0, p.y * 46.0 - p.x * 14.0, 7.0 + k));
      float wood = bwNoise(vec3(p.x * 150.0, p.y * 260.0, 2.0 + k)) * 0.75 + bwNoise(vec3(p * 430.0, 5.0 + k)) * 0.3;
      rock *= 1.0 + 0.42 * spur * (1.0 - 0.3 * k) + 0.75 * wood * step(0.5, k);
      rock += vec3(0.02, 0.031, 0.05) * exp(-max(top - p.y, 0.0) * 260.0) * (1.0 - k * 0.3) * (0.8 + 0.6 * spur);
      float pool = smoothstep(mix(FAR, top, 0.55 - 0.12 * k), FAR, p.y) * (0.6 - 0.2 * k) * clamp(0.75 + veil, 0.0, 1.0);
      c = over(c, mix(rock, AIR * 0.95, pool), drawn(inside));
    }
    c.a = max(c.a, smoothstep(FAR + 0.004, FAR + 0.002, p.y));
  } else c = plain(p);
  c.rgb = mix(c.rgb, AIR * 1.05, exp(-abs(p.y - FAR - 0.002) * 170.0) * clamp(0.22 + 0.4 * bwNoise(vec3(p.x * 14.0, p.y * 60.0, 1.0)), 0.0, 0.4));

  // The village at the foot of the hill: gardens and trees, tiled roofs, a few windows still awake.
  float ground = FAR + 0.0006 * bwNoise(vec3(p.x * 60.0, 1.0, 1.0));
  if (p.y > ground - 0.004 && p.y < 0.03) {
    float hedge = crowns(p.x, 0.0068, 0.0125 * (0.35 + 0.65 * smoothstep(-0.3, 0.3, bwNoise(vec3(p.x * 20.0, 8.0, 3.0)))), 21.0, p.y - ground) + 0.0007 * bwNoise(vec3(p * 900.0, 1.0));
    vec3 leaf = vec3(0.0085, 0.0135, 0.0165) * (1.0 + 0.9 * bwNoise(vec3(p * vec2(420.0, 520.0), 6.0)));
    c = over(c, leaf, drawn(max(hedge, ground - p.y) * step(ground - 0.001, p.y)));
    for (int i = 0; i < 11; i++) {
      vec3 h = bwHash3(vec3(float(i), 31.0, 5.0));
      float at = (i < 8 ? -0.05 + float(i) * 0.0245 : -0.225 + float(i - 8) * 0.034) + 0.008 * (h.x - 0.5), wide = 0.0078 + 0.0042 * h.y, deep = i < 8 && h.z > 0.55 ? 0.0042 : 0.0;
      vec2 q = p - vec2(at, ground + deep); float side = q.x / wide;
      float eaves = 0.0052 + 0.0009 * side * side * side * side, high = 0.0052, up = (q.y - eaves + 0.0004) / high;
      float wall = min(wide * 0.9 - abs(q.x), min(q.y + 0.001, eaves - q.y));
      // Tiled roofs: a long ridge, sides that sweep down and lift at the corners.
      float roof = min(min(q.y - eaves + 0.0006, (1.0 - up) * high), (wide * (1.16 - 0.42 * clamp(up, 0.0, 1.0) * (1.35 - 0.35 * up)) - abs(q.x)) * 0.8);
      c = over(c, vec3(0.019, 0.022, 0.029) * (0.8 + 0.4 * h.x), drawn(wall));
      float awake = step(0.34, h.x);
      for (int j = -1; j <= 1; j++) {
        float x = (q.x - float(j) * wide * 0.52) , pane = min(0.00125 + 0.0004 * h.z - abs(x), 0.0011 - abs(q.y - 0.0027));
        float on = awake * step(0.42, bwHash1(vec3(float(i), float(j), 7.0)));
        float frame = 0.75 + 0.25 * smoothstep(0.0001, 0.00035, abs(x));
        c.rgb = mix(c.rgb, vec3(1.45, 0.78, 0.29) * (0.7 + 0.5 * h.y) * frame, drawn(pane) * on);
        c.rgb += vec3(0.9, 0.42, 0.13) * on * 0.07 * exp(-length(vec2(x, q.y - 0.0024)) * 430.0);
      }
      float tiles = 0.85 + 0.15 * cos(q.x * 6283.0 / 0.9) * kept(PX / 0.0009);
      c = over(c, mix(vec3(0.011, 0.015, 0.024), vec3(0.04, 0.056, 0.086), smoothstep(0.1, 1.0, up)) * tiles, drawn(roof));
    }
  }

  // An old zelkova alone in the fields, with its shade drawn toward us, and a raised hut beside it.
  vec2 foot = vec2(-0.071, -0.0462); float far = EYE / -foot.y;
  if (p.y < FAR) {
    vec2 g = vec2(p.x, 1.0) * EYE / -p.y, s = vec2(g.x - foot.x * far + 0.1 * (far - g.y), g.y - far + 23.0) / vec2(9.5, 20.0);
    float shade = smoothstep(0.35, -0.25, length(s) - 0.8 + 0.35 * bwFbm3(vec3(g * 0.3, 4.0)));
    c.rgb *= 1.0 - 0.72 * shade;
  }
  {
    vec2 crown = foot + vec2(0.002, 0.063), size = vec2(0.056, 0.039);
    float bark = max(stroke(p, foot - vec2(0.0, 0.002), foot + vec2(0.0012, 0.03), 0.0036, 0.0026), max(stroke(p, foot + vec2(0.0008, 0.022), foot + vec2(-0.019, 0.055), 0.0022, 0.0008), stroke(p, foot + vec2(0.001, 0.024), foot + vec2(0.022, 0.058), 0.0022, 0.0008)));
    bark = max(bark, min(min(foot.y + 0.026 - p.y, p.y - foot.y + 0.0022 + 0.0006 * bwNoise(vec3(p.x * 700.0, 1.0, 1.0))), 0.0036 + 0.0045 * exp(-(p.y - foot.y + 0.002) * 420.0) - abs(p.x - foot.x)));
    c = over(c, vec3(0.0075, 0.0085, 0.011) + vec3(0.011, 0.015, 0.021) * smoothstep(0.0, 0.0022, p.x - foot.x) * (0.7 + 0.5 * bwNoise(vec3(p.x * 1500.0, p.y * 160.0, 1.0))), drawn(bark));
    if (all(lessThan(abs(p - crown), size * 1.6))) {
      float d = leafy(p, crown, size), lit = clamp((d - leafy(p + vec2(-0.0012, 0.0034), crown, size)) * 2.4 + 0.1 + 0.5 * bwNoise(vec3(p * 420.0, 9.0)), 0.0, 1.0) * smoothstep(-0.03, 0.03, p.y - crown.y + 0.012);
      float cover = smoothstep(0.0, 0.05, d);
      c = over(c, vec3(0.0065, 0.0105, 0.0115) + vec3(0.036, 0.052, 0.062) * lit * lit, cover);
    }
  }
  {
    vec2 q = p - vec2(-0.0215, -0.0475); float w = 0.0118;
    c.rgb = mix(c.rgb, c.rgb * 0.35, smoothstep(1.0, 0.4, length((q + vec2(0.0, 0.004)) / vec2(w * 1.3, 0.0045))) * step(p.y, FAR));
    c.rgb += vec3(0.5, 0.24, 0.075) * 0.35 * exp(-length((q - vec2(0.0, 0.0125)) * vec2(1.0, 1.15)) * 95.0);
    float posts = -1.0; for (int i = -1; i <= 1; i += 2) posts = max(posts, min(0.0007 - abs(q.x - float(i) * w * 0.78), min(q.y + 0.001, 0.0205 - q.y)));
    // Lamplight under the thatch: the back rail and the floor glow, the posts stand dark against it.
    float room = min(w * 0.78 - abs(q.x), min(q.y - 0.0085, 0.0185 - q.y));
    c = over(c, vec3(0.5, 0.25, 0.085) * (0.28 + 0.9 * exp(-length((q - vec2(0.001, 0.0155)) * vec2(0.9, 1.3)) * 210.0)), drawn(room));
    c = over(c, vec3(1.7, 1.05, 0.45), drawn(0.0011 - length((q - vec2(0.001, 0.0152)) * vec2(1.0, 0.8))));
    c = over(c, vec3(0.03, 0.02, 0.014), drawn(min(w * 0.8 - abs(q.x), 0.00035 - abs(q.y - 0.0118))));
    c = over(c, vec3(0.017, 0.015, 0.016), drawn(max(posts, min(w - abs(q.x), 0.0009 - abs(q.y - 0.008)))));
    float up = (q.y - 0.0178) / 0.0125, thatch = min(min(q.y - 0.0178 + 0.0004 * bwNoise(vec3(p.x * 1500.0, 1.0, 1.0)), (1.0 - up) * 0.0125), (w * 1.42 * sqrt(max(1.0 - up * up, 0.0)) * (1.0 - 0.3 * up) - abs(q.x)) * 0.7);
    float straw = 0.75 + 0.5 * bwNoise(vec3(q.x * 1100.0, q.y * 160.0, 2.0));
    c = over(c, mix(vec3(0.02, 0.019, 0.021), vec3(0.075, 0.08, 0.09), smoothstep(0.2, 1.0, up)) * straw, drawn(thatch));
  }

  // Poles along the road, carrying one line to the village.
  float zs[6] = float[6](46.0, 74.0, 112.0, 165.0, 240.0, 345.0);
  vec3 dark = vec3(0.012, 0.0155, 0.022);
  if (p.x > 0.0 && p.y > -0.14 && p.y < 0.07) for (int i = 5; i >= 0; i--) {
    float z = zs[i], x = roadAt(z) + 4.2, thick = max(0.13 / z, 0.55 * PX);
    vec2 b = vec2(x, -EYE) / z, t = vec2(x, 8.8 - EYE) / z;
    float pole = max(stroke(p, b, t, thick * 1.15, thick * 0.8), stroke(p, t + vec2(-0.85, -0.6) / z, t + vec2(0.85, -0.6) / z, max(0.06 / z, 0.4 * PX), max(0.06 / z, 0.4 * PX)));
    c = over(c, dark + vec3(0.02, 0.03, 0.045) * smoothstep(0.0, -thick, p.x - b.x), drawn(pole) * min(1.0, 0.13 / z / (0.4 * PX)));
    if (i == 5) continue;
    float z2 = zs[i + 1], x2 = roadAt(z2) + 4.2, wire = 1.0;
    float left = min(x / z, x2 / z2) - 0.02, right = max(x / z, x2 / z2) + 0.02;
    if (p.y > 0.0 && p.x > left && p.x < right) for (int s = -1; s <= 1; s += 2) {
      vec2 last = (vec2(x + 0.7 * float(s), 8.2 - EYE)) / z;
      for (int j = 1; j <= 9; j++) {
        float u = float(j) / 9.0, zj = mix(z, z2, u); vec2 next = vec2(mix(x, x2, u) + 0.7 * float(s), 8.2 - EYE - 1.1 * 4.0 * u * (1.0 - u)) / zj;
        wire = min(wire, -stroke(p, last, next, 0.0, 0.0)); last = next;
      }
    }
    c = over(c, dark, smoothstep(1.4 * PX, 0.2 * PX, wire) * 0.8);
  }
  gl_FragColor = vec4(sqrt(max(c.rgb, 0.0) * 0.5), c.a) * 0.25;
}
`;

const VIEW_FRAGMENT = /* glsl */ `
${GLSL_NOISE}
uniform sampler2D tLand;
uniform float uTime;
uniform vec2 uMoonAt;
varying vec3 vWorld;
const float FAR = ${f(FAR)}, EYE = ${f(EYE)};
/** The painted land, kept as square roots so that eight bits are enough where floats are missing. */
vec4 landAt(vec2 p) { vec4 c = texture2D(tLand, (p - vec2(${f(LAND.x0)}, ${f(LAND.y0)})) / vec2(${f(LAND.x1 - LAND.x0)}, ${f(LAND.y1 - LAND.y0)}), -0.4); return vec4(c.rgb * c.rgb * 2.0, clamp(c.a, 0.0, 1.0)); }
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
  vec2 cell = floor(p * 74.0); vec3 h = bwHash3(vec3(cell, 9.0)); vec2 d = (fract(p * 74.0) - 0.2 - 0.6 * h.xy) / 74.0;
  float size = 0.00075, twinkle = 0.75 + 0.25 * sin(uTime * (0.7 + h.x * 1.6) + h.y * 40.0);
  return c + vec3(0.75, 0.86, 1.0) * step(0.74, h.z) * (h.z - 0.7) * 2.2 * exp(-dot(d, d) / (size * size)) * twinkle * (1.0 - cloud) * smoothstep(0.02, 0.09, away);
}
vec4 moon(vec2 p, float cloud) {
  const float R = 0.0142; vec2 d = (p - uMoonAt) / R; float r = length(d), w = max(fwidth(r), 1e-4);
  if (r > 1.0 + w) return vec4(0.0);
  vec3 n = vec3(d, sqrt(max(0.0, 1.0 - r * r)));
  float seas = smoothstep(-0.12, 0.3, bwFbm3(n * vec3(1.35, 1.6, 1.3) + vec3(4.3, 1.2, 0.4))) * smoothstep(1.0, 0.55, length(d - vec2(-0.2, 0.12)));
  float pits = bwNoise(n * 7.0 + 3.0) * 0.07 + smoothstep(0.16, 0.0, length(d - vec2(0.12, -0.62))) * 0.16;
  float day = smoothstep(-0.1, 0.35, dot(n, normalize(vec3(0.42, 0.2, 0.9))));
  vec3 c = vec3(1.0, 0.965, 0.89) * (1.0 - 0.52 * seas + pits) * (0.1 + 0.9 * day) * 0.92;
  return vec4(c, smoothstep(1.0 + w, 1.0 - w, r) * (1.0 - 0.72 * cloud));
}
void main() {
  vec3 way = vWorld - cameraPosition; vec2 p = way.xy / max(-way.z, 1e-3); float t = uTime;
  vec3 c; vec4 land = landAt(p);
  float under = p.x - uMoonAt.x, moonward = exp(-under * under * 60.0);
  if (p.y > FAR) {
    float cloud; c = sky(p, cloud); vec4 m = moon(p, cloud); c = mix(c, m.rgb, m.a);
    c = mix(c, land.rgb, max(land.a, step(p.y, FAR + 0.002)));
    // Smoke from one chimney, leaning with the wind.
    vec2 d = p - vec2(0.0205, FAR + 0.0125); float h = d.y / 0.05;
    if (h > 0.0 && h < 1.0) {
      float curl = bwNoise(vec3(d.x * 60.0, d.y * 75.0 - t * 0.28, t * 0.1)), off = d.x - 0.024 * h * h - 0.006 * h * curl - 0.003 * h * sin(t * 0.4 - h * 5.0), wide = 0.0009 + 0.0075 * h;
      c = mix(c, vec3(0.085, 0.112, 0.165), exp(-off * off / (wide * wide)) * (0.55 + 0.45 * curl) * 0.5 * (1.0 - h) * smoothstep(0.0, 0.06, h));
    }
  } else {
    c = land.rgb * mix(1.0, 0.9 + 0.7 * moonward, smoothstep(FAR, FAR - 0.014, p.y));
    // Wind runs over the standing rice in long waves that catch the moon.
    float z = EYE / -p.y, x = p.x * z, deep = log(z);
    float px = max(fwidth(p.x), 1e-5), cycles = max(z * px * 0.3, px / -p.y * 14.0), seen = 1.0 - smoothstep(0.3, 0.85, cycles);
    float gust = bwNoise(vec3(x * 0.042 - t * 0.3, deep * 4.2 + t * 0.2, t * 0.05)), wave = bwNoise(vec3(x * 0.16 - t * 0.85, deep * 13.0 + t * 0.55, t * 0.16)) * seen;
    float bend = smoothstep(-0.32, 0.55, gust + 0.6 * wave);
    c *= 1.0 + land.a * (0.95 * bend - 0.42);
    c += vec3(0.013, 0.018, 0.024) * land.a * bend * bend * (0.25 + 1.1 * moonward);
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
    const face = new THREE.Vector3(random() - .5, .75 + random() * .5, .5 + random() * .7).normalize(), side = new THREE.Vector3().crossVectors(way, face).normalize(), up = new THREE.Vector3().crossVectors(side, way).normalize(), base = position.length / 3, rows = 6, phase = random() * 6.28;
    for (let i = 0; i <= rows; i++) for (let j = -1; j <= 1; j++) {
      const t = i / rows, half = size * .3 * Math.sin(Math.PI * Math.min(1, t * 1.02) ** .7) * (1 - .25 * t), p = at.clone().addScaledVector(way, size * t).addScaledVector(side, half * j).addScaledVector(up, half * Math.abs(j) * .35 - size * .22 * t * t);
      position.push(p.x, p.y, p.z); const n = up.clone().addScaledVector(side, -j * .35).normalize(); normal.push(n.x, n.y, n.z); sway.push(loose(at) + t * .22, phase); kind.push(1, j);
      if (i < rows && j < 1) { const k = base + i * 3 + j + 1; index.push(k, k + 3, k + 1, k + 1, k + 3, k + 4); }
    }
  };
  const twig = (from: THREE.Vector3, way: THREE.Vector3, length: number, radius: number, depth: number) => {
    const points: THREE.Vector3[] = [], step = way.clone(), p = from.clone();
    for (let i = 0; i <= 5; i++) { points.push(p.clone()); step.add(new THREE.Vector3((random() - .5) * .35, (random() - .56) * .32, (random() - .5) * .3)).normalize(); p.addScaledVector(step, length / 5); }
    // Never thinner than a phone's pixel at this distance, or the tips would break into dashes as they sway.
    take(taperedTube(points, t => Math.max(.0034, radius * (1 - .88 * t)), 14, 6), loose, 0);
    const curve = new THREE.CatmullRomCurve3(points);
    if (depth > 0) for (let i = 0; i < 9; i++) {
      const t = i === 8 ? .985 : .2 + i / 8 * .78, side = i % 2 ? 1 : -1, d = curve.getTangent(t), out = new THREE.Vector3(-d.y * side, d.x * side, (random() - .5) * .8).normalize();
      twig(curve.getPoint(t), d.multiplyScalar(.75).add(out.multiplyScalar(.75)).normalize(), length * (.3 + random() * .2) * (1 - .45 * t), radius * .42 * (1 - .4 * t), depth - 1);
    }
    else for (let i = 0; i < 11; i++) {
      const t = i === 10 ? 1 : .1 + i / 10 * .88, side = i % 2 ? 1 : -1, d = curve.getTangent(t), out = new THREE.Vector3(-d.y * side, d.x * side - .25, (random() - .5) * .9).normalize();
      leaf(curve.getPoint(t), d.multiplyScalar(.55).add(out).normalize(), (i === 10 ? .07 : .052) + random() * .032);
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
attribute vec2 aKind; varying vec3 vN; varying vec3 vWorld; varying vec2 vKind;
void main() { vec3 p = swayed(position); vN = normal; vKind = aKind; vWorld = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform vec3 uMoon; uniform float uLamp; varying vec3 vN; varying vec3 vWorld; varying vec2 vKind;
void main() {
  vec3 n = vN / max(length(vN), 1e-4), v = normalize(cameraPosition - vWorld), l = -vec3(${f(MOON_TRAVEL.x)}, ${f(MOON_TRAVEL.y)}, ${f(MOON_TRAVEL.z)});
  if (dot(n, v) < 0.0) n = -n;
  float nl = dot(n, l), rib = smoothstep(0.12, 0.0, abs(vKind.y)) * vKind.x;
  vec3 green = mix(vec3(0.05, 0.04, 0.03), vec3(0.036, 0.05, 0.038), vKind.x);
  vec3 h = normalize(l + v); float shine = max(dot(n, h), 0.0); shine *= shine; shine *= shine; shine *= shine; shine *= shine;
  vec3 c = green * uMoon * (max(nl, 0.0) * 0.32 + vKind.x * max(-nl, 0.0) * 0.5 * vec3(0.9, 1.15, 0.6)) + uMoon * shine * 0.05 * vKind.x;
  c += green * (vec3(0.02, 0.032, 0.06) + vec3(1.0, 0.56, 0.24) * uLamp * 0.035 * max(n.z, 0.0)) * (1.0 - 0.3 * rib);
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
      const shift = { value: new THREE.Vector2() }, before = renderer.getRenderTarget(), auto = renderer.autoClear, clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
      const pass = new FullscreenPass(), paint = passMaterial(LAND_FRAGMENT, { uShift: shift }, { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor });
      try {
        renderer.setClearColor(0x000000, 0); renderer.setRenderTarget(land); renderer.clear(); renderer.autoClear = false;
        // Four coats, each a fraction of a pixel aside, leave smooth edges.
        for (const [x, y] of [[.125, .375], [-.375, .125], [.375, -.125], [-.125, -.375]]) { shift.value.set(x, y); pass.render(renderer, paint, land); }
      } finally { renderer.autoClear = auto; renderer.setClearColor(clear, alpha); renderer.setRenderTarget(before); paint.dispose(); pass.dispose(); }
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
