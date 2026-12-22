/** Sin-free hashes and value noise, stable on mobile GPUs. */
export const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += amp * vnoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(17.3, -9.1);
    amp *= 0.5;
  }
  return sum;
}
float fbm3(vec2 p) {
  float sum = 0.5 * vnoise(p);
  p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(17.3, -9.1);
  sum += 0.25 * vnoise(p);
  p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(17.3, -9.1);
  return sum + 0.125 * vnoise(p);
}
`;

/*
 * The summer sky as a function of direction: deep cobalt overhead, through a
 * clear azure to a pale, luminous cyan along the horizon. The water mirrors
 * this (without the clouds) and distant land fades into it.
 */
export const SKY_GLSL = /* glsl */ `
uniform vec3 uSunDir;

// glow scales the sun's halo (the water mirrors less of it than the eye sees).
vec3 skyLight(vec3 dir, float glow) {
  float h = max(dir.y, 0.0);
  float toSun = max(dot(dir, uSunDir), 0.0);
  vec3 col = mix(vec3(0.27, 0.66, 0.98), vec3(0.07, 0.34, 0.87), smoothstep(0.03, 0.5, h));
  col = mix(col, vec3(0.74, 0.94, 1.0), exp(-h * 11.0));
  col += vec3(1.0, 0.97, 0.9) * pow(toSun, 6.0) * 0.14 * glow;
  return col;
}
`;
