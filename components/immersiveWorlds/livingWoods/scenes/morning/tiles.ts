import * as THREE from 'three';
import { drawInto, TILE_GLSL, tileTarget } from '../../../shared/render/tileBake';

/* Surfaces drawn once by the GPU when the morning opens; every one of them tiles. */

const tile = (size: number, anisotropy: number, shader: string) => {
  const target = tileTarget(size, anisotropy);
  return { texture: target.texture, draw(renderer: THREE.WebGLRenderer) { drawInto(renderer, target, shader); }, dispose() { target.dispose(); } };
};

/** Four unrelated fields of soft noise around one half: mist, gusts, glints and stains read from it. */
export const createNoiseTile = () => tile(512, 1, `${TILE_GLSL}
void main() { gl_FragColor = vec4(tileFbm(vUv, vec2(4.0), 5, 3.0), tileFbm(vUv, vec2(6.0), 5, 13.0), tileFbm(vUv, vec2(3.0), 4, 23.0), tileFbm(vUv, vec2(9.0), 4, 33.0)) * 0.75 + 0.5; }`);

/** Weathered granite: rg slope of its surface, b its speckle, a how deep a point lies in a pit or crack. */
export const createStoneTile = () => tile(1024, 4, `${TILE_GLSL}
float relief(vec2 uv) {
  float h = tileFbm(uv, vec2(5.0), 6, 2.0) * 0.9 + abs(tileFbm(uv, vec2(9.0), 4, 12.0)) * -0.55;
  Cell pit = tileCell(uv * 46.0, vec2(46.0), 5.0);
  h -= (1.0 - smoothstep(0.05, 0.34, pit.f1)) * step(0.55, pit.id.x) * 0.10;
  vec2 warp = vec2(tileFbm(uv, vec2(6.0), 3, 21.0), tileFbm(uv, vec2(6.0), 3, 27.0)) * 0.12;
  Cell crack = tileCell((uv + warp) * 4.0, vec2(4.0), 9.0);
  h -= (1.0 - smoothstep(0.0, 0.035, crack.f2 - crack.f1)) * step(0.45, crack.id.y) * 0.16;
  return h;
}
void main() {
  const float e = 1.0 / 1024.0;
  float h = relief(vUv);
  vec2 slope = vec2(relief(vUv + vec2(e, 0.0)) - relief(vUv - vec2(e, 0.0)), relief(vUv + vec2(0.0, e)) - relief(vUv - vec2(0.0, e))) / (2.0 * e);
  Cell grain = tileCell(vUv * 210.0, vec2(210.0), 41.0);
  gl_FragColor = vec4(clamp(slope * 0.045 + 0.5, 0.0, 1.0), clamp(grain.id.x * 0.75 + 0.125 + tileFbm(vUv, vec2(24.0), 3, 51.0) * 0.3, 0.0, 1.0), clamp(h * 0.8 + 0.6, 0.0, 1.0));
}`);

/**
 * Flat-sawn timber, three boards across the tile and the grain along x:
 * rg slope, b tone (0 pale early wood .. 1 dark late wood), a open pores.
 */
export const createWoodTile = () => tile(1024, 8, `${TILE_GLSL}
vec3 timber(vec2 uv) {
  float board = floor(uv.y * 3.0), y = (fract(uv.y * 3.0) - 0.5) * 0.2;
  vec3 h = cellHash(vec2(board, 0.0), vec2(3.0), 77.0);
  // Each board is cut at its own height above the heart, so its rings open into arches.
  float along = tileFbm(vec2(uv.x, board * 0.31 + 0.1), vec2(2.0, 3.0), 3, 5.0 + board);
  float above = 0.030 + 0.035 * h.x + 0.085 * along + 0.012 * tileFbm(uv, vec2(5.0, 9.0), 3, 15.0);
  float across = y + (h.y - 0.5) * 0.10 + 0.010 * tileFbm(uv, vec2(3.0, 6.0), 3, 25.0);
  float radius = sqrt(across * across + above * above);
  float phase = radius / (0.0056 + 0.0022 * h.z) + tileFbm(uv, vec2(3.0, 30.0), 3, 35.0) * 1.1;
  float ring = fract(phase), late = smoothstep(0.30, 0.94, ring) * (1.0 - smoothstep(0.94, 1.0, ring));
  late *= 0.62 + 0.55 * cellHash(vec2(floor(phase), board), vec2(512.0), 55.0).x;
  float fibre = tileFbm(uv, vec2(14.0, 330.0), 3, 45.0);
  Cell pore = tileCell(uv * vec2(70.0, 340.0), vec2(70.0, 340.0), 65.0);
  float open = (1.0 - smoothstep(0.10, 0.36, length(pore.offset * vec2(0.55, 1.5)))) * step(0.42, pore.id.x) * (1.0 - late * 0.7);
  float figure = tileFbm(uv, vec2(4.0, 12.0), 4, 85.0);
  float tone = clamp(0.24 + late * 0.52 + fibre * 0.30 + figure * 0.34 + (h.z - 0.5) * 0.26, 0.0, 1.0);
  return vec3(tone, open, late * 0.35 + fibre * 0.35 - open * 0.9);
}
void main() {
  const vec2 e = vec2(1.0 / 1024.0, 0.0);
  vec3 c = timber(vUv);
  vec2 slope = vec2(timber(vUv + e.xy).z - timber(vUv - e.xy).z, timber(vUv + e.yx).z - timber(vUv - e.yx).z);
  gl_FragColor = vec4(clamp(slope * 0.5 + 0.5, 0.0, 1.0), c.x, c.y);
}`);

/** Shade of a leafy bough as the eaves let it in: r and g are two layers of it, 1 where the sun comes through. */
export const createDappleTile = () => tile(512, 1, `${TILE_GLSL}
float boughs(vec2 uv, float seed) {
  // Overlapping leaf shapes, blurred as the width of the sun blurs them.
  float light = 1.0;
  vec2 warp = vec2(tileFbm(uv, vec2(4.0), 2, seed), tileFbm(uv, vec2(4.0), 2, seed + 7.0)) * 0.05;
  for (int layer = 0; layer < 3; layer++) {
    float n = 7.0 + 3.0 * float(layer);
    for (int k = 0; k < 2; k++) {
      Cell c = tileCell((uv + warp) * n + float(k) * 0.37, vec2(n), seed + float(layer) * 11.0 + float(k) * 3.0);
      float a = c.id.x * 6.283, s = sin(a), o = cos(a);
      vec2 q = vec2(o * c.offset.x + s * c.offset.y, -s * c.offset.x + o * c.offset.y);
      float leaf = length(q * vec2(1.0, 2.1 + abs(q.x) * 1.6));
      light *= mix(1.0, smoothstep(0.24, 0.52, leaf), step(0.24, c.id.y));
    }
  }
  float open = tileFbm(uv, vec2(3.0), 3, seed + 41.0);
  return mix(light, 1.0, smoothstep(-0.10, 0.16, open));
}
void main() { gl_FragColor = vec4(boughs(vUv, 3.0), boughs(vUv, 103.0), 0.0, 1.0); }`);

/** Plain-woven ramie: rg slope of the threads, b thread tone, a the gaps between them. */
export const createLinenTile = () => tile(512, 8, `${TILE_GLSL}
void main() {
  const float N = 48.0;
  vec2 wander = vec2(tileFbm(vUv, vec2(3.0, 24.0), 3, 5.0), tileFbm(vUv, vec2(24.0, 3.0), 3, 9.0)) * 0.012;
  vec2 p = (vUv + wander) * N, cell = floor(p), f = fract(p) - 0.5;
  float over = mod(cell.x + cell.y, 2.0);
  // Warp over weft and weft over warp in turn; each thread has its own thickness.
  float wx = 0.36 + 0.13 * cellHash(vec2(cell.x, 0.0), vec2(N), 3.0).x, wy = 0.36 + 0.13 * cellHash(vec2(0.0, cell.y), vec2(N), 4.0).y;
  float tx = 1.0 - smoothstep(wx - 0.08, wx + 0.06, abs(f.x)), ty = 1.0 - smoothstep(wy - 0.08, wy + 0.06, abs(f.y));
  float top = over > 0.5 ? tx : ty, below = over > 0.5 ? ty : tx;
  vec2 slope = over > 0.5 ? vec2(f.x * 2.0, f.y * 1.2) : vec2(f.x * 1.2, f.y * 2.0);
  float tone = over > 0.5 ? cellHash(vec2(cell.x, 1.0), vec2(N), 13.0).x : cellHash(vec2(1.0, cell.y), vec2(N), 14.0).x;
  gl_FragColor = vec4(clamp(slope * 0.45 * top + 0.5, 0.0, 1.0), clamp(0.35 + 0.5 * tone + tileFbm(vUv, vec2(90.0), 2, 23.0) * 0.3, 0.0, 1.0), max(top, below * 0.7));
}`);
