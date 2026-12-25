/**
 * From linear light to the picture on the screen: exposure, filmic curve, colour grade, vignette
 * and dither. Needs GLSL_COLOR. The HDR pipeline ends with it; scripts/bake-hearth.py holds a copy for
 * the pictures of the hearth room.
 */
export const GLSL_GRADE = /* glsl */ `
uniform float uExposure;
uniform float uSaturation;
uniform float uContrast;
uniform vec3 uShadowTint;
uniform vec3 uHighlightTint;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
uniform vec2 uResolution;
vec3 filmic(vec3 c) {
  // Fitted ACES RRT+ODT (sRGB primaries), as used by three.js ACESFilmicToneMapping.
  const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = inM * c;
  vec3 a = c * (c + 0.0245786) - 0.000090537;
  vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
  return clamp(outM * (a / b), 0.0, 1.0);
}
vec3 graded(vec3 hdr, vec2 uv) {
  vec3 c = filmic(hdr * uExposure / 0.6);
  // Keep saturated emerald, cyan and flame colours near the ACES shoulder.
  vec3 hue = hdr * (bwLuma(c) / max(.001, bwLuma(hdr)));
  c = mix(c, clamp(hue, 0., 1.), .2 * smoothstep(.18, .88, bwLuma(c)));
  vec3 s = bwLinearToSrgb(c);
  float lum = bwLuma(s);
  s = mix(vec3(lum), s, uSaturation);
  // Taper contrast near black to retain colour in moonlit shadows.
  s += (s - .46) * (uContrast - 1.) * smoothstep(.0, .3, lum);
  s += vec3(.008, .012, .02) * (1. - smoothstep(.02, .32, lum));
  s *= mix(uShadowTint, uHighlightTint, smoothstep(0.05, 0.75, lum));
  vec2 centred = (uv - 0.5) * vec2(min(1.45, uResolution.x / uResolution.y), 1.0);
  float vignette = pow(clamp(1.0 - dot(centred, centred) * 0.55, 0.0, 1.0), 1.8);
  s *= mix(1.0, vignette, uVignette);
  // Grain weighted toward the shadows, then triangular dither against banding.
  vec2 pixel = gl_FragCoord.xy;
  float grain = bwIgn(pixel + floor(uTime * 6.0)) - 0.5;
  s += grain * uGrain * .38 * (1.0 - 0.6 * lum);
  s += (bwIgn(pixel + uTime * 61.0) + bwIgn(pixel.yx + 17.0) - 1.0) / 255.0;
  return clamp(s, 0.0, 1.0);
}
`;
