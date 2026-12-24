import * as THREE from 'three';
import { FrameBudget, renderPlan } from './frameBudget';
import { GLSL_COLOR, GLSL_DEPTH } from './glsl';
import { bloomChain, createTarget, disposeTarget, FullscreenPass, msaaSamples, passMaterial, renderScale } from './targets';
import { drawInParts } from './warmUp';

/*
 * Shared HDR image pipeline for the immersive worlds. Scenes render linear
 * radiance into a half-float, multisampled target with a depth texture; then:
 *   1. screen-space ambient occlusion (half resolution, depth-aware blur),
 *   2. an optional world-supplied participating-media pass (god rays, mist),
 *   3. energy-conserving bloom (Karis-weighted 13-tap downsample, tent upsample),
 *   4. filmic tone curve, split-tone grade, vignette, grain and dithering.
 * Original implementation; the protected rainy-window pipeline is untouched.
 */

export interface PostSettings {
  /** Scene exposure; 1.12 matches the previous renderer.toneMappingExposure. */
  exposure: number;
  /** Mix toward the averaged bloom pyramid; small values read as lens veil. */
  bloomStrength: number;
  /** 0 keeps bloom physically based; above 0 only bright radiance blooms. */
  bloomThreshold: number;
  /** Strength of screen-space ambient occlusion; 0 disables the pass. */
  aoStrength: number;
  /** Occlusion search radius in world units (metres). */
  aoRadius: number;
  saturation: number;
  contrast: number;
  /** Multiplicative tint for shadows and highlights after the tone curve. */
  shadowTint: [number, number, number];
  highlightTint: [number, number, number];
  vignette: number;
  grain: number;
  /** Colour of the air, first visible distance, half-distance and opacity.
   * This is the broad outdoor/room bounce, separate from local light shafts. */
  air?: [string, number, number, number];
  /** Extra smoothing of high-contrast edges (0..1). Multisampling resolves in linear
   * light, so a dark rim against a bright flame still steps; this follows such edges
   * in display-like tones. Off by default. */
  smoothEdges?: number;
  /** Glowing gas drawn over the scene lowers the target's alpha by what it covers; with this on,
   * the corners of the wall behind are not shaded through it. Off by default. */
  glowHidesAo?: boolean;
}

export const DEFAULT_POST: PostSettings = {
  exposure: 1.12,
  bloomStrength: 0.05,
  bloomThreshold: 0,
  aoStrength: 0.85,
  aoRadius: 0.6,
  saturation: 1,
  contrast: 1.04,
  shadowTint: [1, 1, 1],
  highlightTint: [1, 1, 1],
  vignette: 0.3,
  grain: 0.025,
};

/**
 * A world-owned participating medium rendered at half resolution. Its
 * fragment shader writes vec4(in-scattered radiance, transmittance). Include
 * VOLUME_PRELUDE for depth, camera and ray helpers. The pipeline disposes it.
 */
export interface VolumeEffect {
  material: THREE.ShaderMaterial;
  update?(time: number, camera: THREE.PerspectiveCamera): void;
  /** Soft sheets blended into the medium, behind what it already holds. The
   * target has no depth buffer; their material compares with `tDepth` itself. */
  veils?: { scene: THREE.Scene; material: THREE.ShaderMaterial };
}

export const VOLUME_PRELUDE = /* glsl */ `
${GLSL_COLOR}
${GLSL_DEPTH}
uniform mat4 uCameraWorld;
uniform vec2 uResolution;
uniform float uTime;
uniform float uFrame;
varying vec2 vUv;
/** World-space eye ray through this pixel and the distance to the first surface. */
void bwSceneRay(vec2 uv, out vec3 origin, out vec3 direction, out float surface) {
  vec3 view = bwViewPosition(uv);
  vec3 world = (uCameraWorld * vec4(view, 1.0)).xyz;
  origin = uCameraWorld[3].xyz;
  direction = normalize(world - origin);
  surface = bwRawDepth(uv) >= 0.99999 ? 1e4 : length(world - origin);
}
/** Henyey-Greenstein phase function. */
float bwPhase(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (12.5663706 * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4), 1.5));
}
`;

const AO = /* glsl */ `
${GLSL_COLOR}
${GLSL_DEPTH}
uniform vec2 uResolution;
uniform float uRadius;
uniform float uIntensity;
varying vec2 vUv;
const int SAMPLES = 14;
void main() {
  if (bwRawDepth(vUv) >= 0.99999) { gl_FragColor = vec4(1.0); return; }
  vec2 texel = 1.0 / uResolution;
  vec3 p = bwViewPosition(vUv);
  vec3 pr = bwViewPosition(vUv + vec2(texel.x, 0.0)), pl = bwViewPosition(vUv - vec2(texel.x, 0.0));
  vec3 pu = bwViewPosition(vUv + vec2(0.0, texel.y)), pd = bwViewPosition(vUv - vec2(0.0, texel.y));
  // Pick the smoother neighbour on each axis so silhouettes do not smear normals.
  vec3 dx = abs(pr.z - p.z) < abs(p.z - pl.z) ? pr - p : p - pl;
  vec3 dy = abs(pu.z - p.z) < abs(p.z - pd.z) ? pu - p : p - pd;
  vec3 nc = cross(dx, dy);
  // Parallel neighbour differences (a sliver seen edge-on) have no normal: face the viewer.
  vec3 n = dot(nc, nc) > 1e-30 ? normalize(nc) : vec3(0.0, 0.0, 1.0);
  float pixels = min(uRadius * uProjection[1][1] * 0.5 * uResolution.y / -p.z, 90.0);
  if (pixels < 1.0) { gl_FragColor = vec4(1.0); return; }
  // 4x4 ordered rotations: the 4x4 blur below sees each of the 16 exactly once,
  // so the sampling pattern cancels instead of leaving row or diagonal stripes.
  vec2 cell = mod(floor(gl_FragCoord.xy), 4.0);
  vec2 fine = mod(cell, 2.0), coarse = floor(cell * 0.5);
  float bayer = 4.0 * mod(fine.x * 2.0 + fine.y * 3.0, 4.0) + mod(coarse.x * 2.0 + coarse.y * 3.0, 4.0);
  float angle = (bayer + 0.5) * (6.2831853 / 16.0);
  float r2 = uRadius * uRadius;
  float sum = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    float t = (float(i) + 0.5) / float(SAMPLES);
    float a = angle + float(i) * 2.3999632;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * (t * pixels) * texel;
    vec3 v = bwViewPosition(uv) - p;
    float vv = dot(v, v);
    float f = max(r2 - vv, 0.0);
    sum += f * f * f * max((dot(v, n) + p.z * 0.002) / (vv + 0.01), 0.0);
  }
  float ao = max(0.0, 1.0 - sum * uIntensity * 5.0 / (float(SAMPLES) * r2 * r2 * r2));
  // A non-finite sum would store as black occlusion on some GPUs; leave such a pixel unoccluded.
  if (!(ao >= 0.0 && ao <= 1.0)) ao = 1.0;
  gl_FragColor = vec4(ao, ao, ao, 1.0);
}
`;

const AO_BLUR = /* glsl */ `
${GLSL_DEPTH}
uniform sampler2D tAo;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  float zc = bwViewPosition(vUv).z;
  // Compare neighbours with the centre plane, not the centre depth: surfaces seen
  // at a grazing angle change depth quickly between rows and would otherwise keep
  // only their horizontal neighbours, leaving horizontal stripes.
  float zr = bwViewPosition(vUv + vec2(uTexel.x, 0.0)).z, zl = bwViewPosition(vUv - vec2(uTexel.x, 0.0)).z;
  float zu = bwViewPosition(vUv + vec2(0.0, uTexel.y)).z, zd = bwViewPosition(vUv - vec2(0.0, uTexel.y)).z;
  float gx = abs(zr - zc) < abs(zc - zl) ? zr - zc : zc - zl;
  float gy = abs(zu - zc) < abs(zc - zd) ? zu - zc : zc - zd;
  float tolerance = 0.03 * abs(zc) + 1e-3;
  float sum = 0.0, weight = 0.0;
  for (int x = -2; x < 2; x++) for (int y = -2; y < 2; y++) {
    vec2 offset = vec2(float(x), float(y));
    vec2 uv = vUv + offset * uTexel;
    float expected = zc + gx * offset.x + gy * offset.y;
    float w = exp(-abs(bwViewPosition(uv).z - expected) / tolerance);
    sum += texture2D(tAo, uv).r * w; weight += w;
  }
  float ao = sum / max(weight, 1e-4);
  gl_FragColor = vec4(ao, ao, ao, 1.0);
}
`;

// Separable, depth-aware Gaussian for the half-resolution volume: removes the
// per-pixel ray jitter without bleeding light across silhouettes.
const VOLUME_BLUR = /* glsl */ `
${GLSL_DEPTH}
uniform sampler2D tSource;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  float zc = bwViewPosition(vUv).z;
  vec4 sum = vec4(0.0); float weight = 0.0;
  for (int i = -3; i <= 3; i++) {
    vec2 uv = vUv + uStep * float(i);
    float w = exp(-float(i * i) / 5.12) * exp(-abs(bwViewPosition(uv).z - zc) / (0.05 * abs(zc) + 1e-3));
    sum += texture2D(tSource, uv) * w; weight += w;
  }
  gl_FragColor = sum / max(weight, 1e-4);
}
`;

const COMBINE = /* glsl */ `
${GLSL_COLOR}
${GLSL_DEPTH}
uniform sampler2D tScene;
uniform sampler2D tAo;
uniform sampler2D tVolume;
uniform vec2 uVolumeSize;
uniform float uAoStrength;
uniform vec3 uAir;
uniform vec3 uFalloff;
uniform float uUseAo;
uniform float uGlowHidesAo;
uniform float uUseVolume;
varying vec2 vUv;
vec4 volumeTap(vec2 cell, vec2 f, vec2 o, float zc, inout float wsum) {
  vec2 uv = (cell + o + 0.5) / uVolumeSize;
  float bilinear = (o.x > 0.5 ? f.x : 1.0 - f.x) * (o.y > 0.5 ? f.y : 1.0 - f.y);
  float w = bilinear / (1e-3 + abs(bwViewPosition(uv).z - zc) / max(abs(zc), 1e-3));
  wsum += w;
  return texture2D(tVolume, uv) * w;
}
void main() {
  vec4 scene = texture2D(tScene, vUv); vec3 color = scene.rgb;
  // NaN/Inf from any material (or half-float overflow) would spread through bloom as black blocks.
  if (bwBad(color)) color = vec3(0.0);
  if (uUseAo > 0.5) {
    float ao = texture2D(tAo, vUv).r;
    // Keep direct highlights: occlusion belongs mostly to ambient light.
    float mask = 1.0 - smoothstep(1.2, 6.0, bwLuma(color));
    if (uGlowHidesAo > 0.5) mask *= clamp(scene.a, 0.0, 1.0);
    color *= mix(1.0, ao, uAoStrength * mask);
  }
  float zc = bwViewPosition(vUv).z;
  // Camera-space distance softens remote surfaces and the horizon.
  // Roll off around bright emissive sources to preserve their colour.
  float path = max(0.0, -zc - uFalloff.x);
  float air = (1.0 - exp2(-path * uFalloff.y)) * uFalloff.z;
  air *= 1.0 - smoothstep(0.35, 1.7, bwLuma(color));
  color = mix(color, uAir, air);
  if (uUseVolume > 0.5) {
    vec2 coord = vUv * uVolumeSize - 0.5;
    vec2 cell = floor(coord), f = coord - cell;
    float wsum = 0.0;
    vec4 v = volumeTap(cell, f, vec2(0, 0), zc, wsum) + volumeTap(cell, f, vec2(1, 0), zc, wsum)
           + volumeTap(cell, f, vec2(0, 1), zc, wsum) + volumeTap(cell, f, vec2(1, 1), zc, wsum);
    v /= max(wsum, 1e-5);
    if (bwBad(v.rgb) || bwBad(vec3(v.a))) v = vec4(0.0, 0.0, 0.0, 1.0);
    color = color * clamp(v.a, 0.0, 1.0) + v.rgb;
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

const DOWNSAMPLE = /* glsl */ `
${GLSL_COLOR}
uniform sampler2D tSource;
uniform vec2 uTexel;
uniform float uFirst;
uniform float uThreshold;
varying vec2 vUv;
vec3 tap(vec2 o) {
  vec3 c = texture2D(tSource, vUv + o * uTexel).rgb;
  // Only the first level reads the scene; one bad pixel must not darken a whole bloom tile.
  return uFirst > 0.5 && bwBad(c) ? vec3(0.0) : c;
}
float karis(vec3 c) { return 1.0 / (1.0 + bwLuma(c)); }
void main() {
  // After the Karis prefilter, four bilinear taps already integrate 16
  // source pixels. Avoid the 13-tap kernel for each smaller level.
  if (uFirst < 0.5) {
    vec3 sum = tap(vec2(-.8,-.8)) + tap(vec2(.8,-.8)) + tap(vec2(-.8,.8)) + tap(vec2(.8,.8));
    gl_FragColor = vec4(sum * .25, 1.0);
    return;
  }
  vec3 a = tap(vec2(-2, 2)), b = tap(vec2(0, 2)), c = tap(vec2(2, 2));
  vec3 d = tap(vec2(-2, 0)), e = tap(vec2(0, 0)), f = tap(vec2(2, 0));
  vec3 g = tap(vec2(-2, -2)), h = tap(vec2(0, -2)), i = tap(vec2(2, -2));
  vec3 j = tap(vec2(-1, 1)), k = tap(vec2(1, 1)), l = tap(vec2(-1, -1)), m = tap(vec2(1, -1));
  // Karis average on the first level removes fireflies from tiny highlights.
  vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
  float w0 = karis(g0) * 0.125, w1 = karis(g1) * 0.125, w2 = karis(g2) * 0.125, w3 = karis(g3) * 0.125, w4 = karis(g4) * 0.5;
  vec3 result = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
  if (uThreshold > 0.0) {
    float lum = bwLuma(result);
    float soft = clamp(lum - uThreshold * 0.5, 0.0, uThreshold);
    soft = soft * soft / (2.0 * uThreshold + 1e-4);
    result *= max(soft, lum - uThreshold) / max(lum, 1e-4);
  }
  gl_FragColor = vec4(max(result, 0.0), 1.0);
}
`;

const UPSAMPLE = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uTexel;
varying vec2 vUv;
vec3 tap(vec2 o) { return texture2D(tSource, vUv + o * uTexel).rgb; }
void main() {
  // At half a texel, bilinear weights reconstruct the [1,2,1] tent.
  vec3 sum = tap(vec2(-.5,-.5)) + tap(vec2(.5,-.5)) + tap(vec2(-.5,.5)) + tap(vec2(.5,.5));
  gl_FragColor = vec4(sum * .25, 1.0);
}
`;

const COMPOSITE = /* glsl */ `
${GLSL_COLOR}
uniform sampler2D tLit;
uniform float uDetail;
uniform sampler2D tBloom;
uniform float uBloomStrength;
uniform float uBloomLevels;
uniform float uExposure;
uniform float uSaturation;
uniform float uContrast;
uniform vec3 uShadowTint;
uniform vec3 uHighlightTint;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
uniform vec2 uResolution;
varying vec2 vUv;
vec3 filmic(vec3 c) {
  // Fitted ACES RRT+ODT (sRGB primaries), as used by three.js ACESFilmicToneMapping.
  const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = inM * c;
  vec3 a = c * (c + 0.0245786) - 0.000090537;
  vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
  return clamp(outM * (a / b), 0.0, 1.0);
}
uniform float uSmoothEdges;
uniform sampler2D tDepth;
/** Outlines and creases of solid bodies. On any plane stored depth runs evenly across the screen, so only a bend or a step leaves a rest. */
float outline(vec2 uv, vec2 texel) {
  float c = texture2D(tDepth, uv).r;
  vec2 rest = abs(vec2(texture2D(tDepth, uv + vec2(texel.x, 0.0)).r + texture2D(tDepth, uv - vec2(texel.x, 0.0)).r, texture2D(tDepth, uv + vec2(0.0, texel.y)).r + texture2D(tDepth, uv - vec2(0.0, texel.y)).r) - 2.0 * c);
  return smoothstep(0.0007, 0.0018, max(rest.x, rest.y) / max(1.0 - c, 1e-5));
}
// Radiance squeezed into 0..1, so an average is not decided by its brightest member.
vec3 squeezed(vec2 uv) { vec3 c = max(texture2D(tLit, uv).rgb, 0.0) * uExposure; return c / (1.0 + bwLuma(c)); }
/** Blends along an edge, where neighbours differ enough for its steps to show (after FXAA). */
vec4 smoothedEdge(vec2 uv, vec2 texel) {
  float nw = sqrt(bwLuma(squeezed(uv + vec2(-0.5, -0.5) * texel))), ne = sqrt(bwLuma(squeezed(uv + vec2(0.5, -0.5) * texel)));
  float sw = sqrt(bwLuma(squeezed(uv + vec2(-0.5, 0.5) * texel))), se = sqrt(bwLuma(squeezed(uv + vec2(0.5, 0.5) * texel)));
  vec3 centre = squeezed(uv);
  float m = sqrt(bwLuma(centre));
  float low = min(m, min(min(nw, ne), min(sw, se))), high = max(m, max(max(nw, ne), max(sw, se)));
  if (high - low < 0.018) return vec4(texture2D(tLit, uv).rgb, 0.0); // even tone: nothing steps here
  float edge = max(smoothstep(0.085, 0.190, high - low), smoothstep(0.018, 0.060, high - low) * outline(uv, texel)) * uSmoothEdges;
  if (edge < 0.004) return vec4(texture2D(tLit, uv).rgb, 0.0);
  vec2 along = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
  along /= min(abs(along.x), abs(along.y)) + max((nw + ne + sw + se) * 0.03, 0.008);
  along = clamp(along, -9.0, 9.0) * texel;
  vec3 near = 0.5 * (squeezed(uv - along / 7.5) + squeezed(uv + along / 7.5));
  vec3 far = 0.5 * near + 0.25 * (squeezed(uv - along * 0.5) + squeezed(uv + along * 0.5));
  float y = sqrt(bwLuma(far));
  vec3 c = mix(centre, y < low || y > high ? near : far, edge);
  return vec4(c / max(1.0 - bwLuma(c), 1e-4) / uExposure, edge);
}
void main() {
  vec3 hdr = texture2D(tLit, vUv).rgb;
  vec3 bloom = texture2D(tBloom, vUv).rgb / uBloomLevels;
  // Last line of defence: a non-finite pixel takes its blurred surroundings instead of turning black.
  if (bwBad(bloom)) bloom = vec3(0.0);
  if (bwBad(hdr)) hdr = bloom;
  // A contrast-limited reconstruction in linear light. Preserve leaf veins,
  // cloth and stone as resolution changes, with no halo around the sun.
  vec2 d = 1.0 / uResolution;
  vec3 nearColor = .25 * (texture2D(tLit, vUv + vec2(d.x, 0)).rgb
    + texture2D(tLit, vUv - vec2(d.x, 0)).rgb
    + texture2D(tLit, vUv + vec2(0, d.y)).rgb
    + texture2D(tLit, vUv - vec2(0, d.y)).rgb);
  float y = max(0., bwLuma(hdr));
  float detail = (y - bwLuma(nearColor)) / (.035 + y + bwLuma(nearColor));
  float sharpen = uDetail;
  if (uSmoothEdges > 0.0) { vec4 soft = smoothedEdge(vUv, d); hdr = soft.rgb; sharpen *= 1.0 - soft.a; }
  hdr *= 1.0 + sharpen * detail * (1.0 - smoothstep(.12, .55, abs(detail)));
  // Warm halation is restricted to sources well above the local exposure.
  vec3 veil = mix(bloom, bloom * vec3(1.07, .97, .91), smoothstep(.35, 2.0, bwLuma(bloom)));
  hdr = mix(hdr, veil, uBloomStrength);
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
  vec2 centred = (vUv - 0.5) * vec2(min(1.45, uResolution.x / uResolution.y), 1.0);
  float vignette = pow(clamp(1.0 - dot(centred, centred) * 0.55, 0.0, 1.0), 1.8);
  s *= mix(1.0, vignette, uVignette);
  // Grain weighted toward the shadows, then triangular dither against banding.
  vec2 pixel = gl_FragCoord.xy;
  float grain = bwIgn(pixel + floor(uTime * 6.0)) - 0.5;
  s += grain * uGrain * .38 * (1.0 - 0.6 * lum);
  s += (bwIgn(pixel + uTime * 61.0) + bwIgn(pixel.yx + 17.0) - 1.0) / 255.0;
  gl_FragColor = vec4(clamp(s, 0.0, 1.0), 1.0);
}
`;

export interface PipelineReport {
  type: 'half-float';
  msaa: number;
  ao: boolean;
  volume: boolean;
  bloomLevels: number;
  /** Internal resolution relative to the drawing buffer (1 = native). */
  scale?: number;
  tier?: number;
}

const setUniform = (material: THREE.ShaderMaterial, name: string, value: unknown) => {
  const existing = material.uniforms[name];
  if (existing) existing.value = value; else material.uniforms[name] = { value };
};

/** True when this context can render RGBA16F targets (blending included). */
export function supportsHdrTargets(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (typeof gl?.getExtension !== 'function' || typeof gl.checkFramebufferStatus !== 'function') return false;
  return !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
}

const SOFTWARE_RASTERISER = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/**
 * True for CPU rasterisers (SwiftShader, llvmpipe, Microsoft Basic Render).
 * They take seconds per frame through the multi-pass chain, which freezes the
 * page, so engines keep their direct path there. Unknown renderers count as GPUs.
 */
export function isSoftwareRenderer(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl?.getParameter !== 'function') return false;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const name = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    return SOFTWARE_RASTERISER.test(String(name ?? ''));
  } catch { return false; }
}

/** `?hdr=force` keeps the pipeline on software rasterisers, for visual QA captures. */
function softwareHdrForced(): boolean {
  try { return new URLSearchParams(globalThis.location?.search ?? '').get('hdr') === 'force'; }
  catch { return false; }
}

export class HdrPipeline {
  settings: PostSettings;
  report: PipelineReport;
  private readonly pass = new FullscreenPass();
  private sceneTarget: THREE.WebGLRenderTarget | null = null;
  private litTarget: THREE.WebGLRenderTarget | null = null;
  private aoTarget: THREE.WebGLRenderTarget | null = null;
  private aoBlurTarget: THREE.WebGLRenderTarget | null = null;
  private volumeTarget: THREE.WebGLRenderTarget | null = null;
  private mips: THREE.WebGLRenderTarget[] = [];
  private readonly budget = new FrameBudget();
  private viewport = { width: 0, height: 0, pixelRatio: 1 };
  private width = 1;
  private height = 1;
  private frame = 0;
  private disposed = false;
  private readonly volumeSize = new THREE.Vector2(1, 1);
  private readonly cameraUniforms = {
    tDepth: { value: null as THREE.Texture | null },
    uProjection: { value: new THREE.Matrix4() },
    uInverseProjection: { value: new THREE.Matrix4() },
  };
  private readonly ao = passMaterial(AO, { ...this.cameraUniforms, uResolution: { value: new THREE.Vector2() }, uRadius: { value: 0.6 }, uIntensity: { value: 1 } });
  private readonly aoBlur = passMaterial(AO_BLUR, { ...this.cameraUniforms, tAo: { value: null }, uTexel: { value: new THREE.Vector2() } });
  private volumeBlurTarget: THREE.WebGLRenderTarget | null = null;
  private readonly volumeBlur = passMaterial(VOLUME_BLUR, { ...this.cameraUniforms, tSource: { value: null }, uStep: { value: new THREE.Vector2() } });
  private readonly combine = passMaterial(COMBINE, {
    ...this.cameraUniforms, tScene: { value: null }, tAo: { value: null }, tVolume: { value: null },
    uAir: { value: new THREE.Color() }, uFalloff: { value: new THREE.Vector3() },
    uVolumeSize: { value: new THREE.Vector2(1, 1) }, uAoStrength: { value: 0 }, uUseAo: { value: 0 }, uGlowHidesAo: { value: 0 }, uUseVolume: { value: 0 },
  });
  private readonly downsample = passMaterial(DOWNSAMPLE, { tSource: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 }, uThreshold: { value: 0 } });
  private readonly upsample = passMaterial(UPSAMPLE, { tSource: { value: null }, uTexel: { value: new THREE.Vector2() } }, { blending: THREE.AdditiveBlending, transparent: true });
  private readonly composite = passMaterial(COMPOSITE, {
    uDetail: { value: .48 }, tLit: { value: null }, tBloom: { value: null }, uBloomStrength: { value: 0 }, uBloomLevels: { value: 1 },
    uExposure: { value: 1 }, uSaturation: { value: 1 }, uContrast: { value: 1 },
    uShadowTint: { value: new THREE.Vector3(1, 1, 1) }, uHighlightTint: { value: new THREE.Vector3(1, 1, 1) },
    uSmoothEdges: { value: 0 }, tDepth: this.cameraUniforms.tDepth, uVignette: { value: 0 }, uGrain: { value: 0 }, uTime: { value: 0 }, uResolution: { value: new THREE.Vector2(1, 1) },
  });

  /** Returns null when HDR targets are unavailable; callers keep direct rendering.
   * The volume factory runs only once the pipeline is known to work. */
  static create(renderer: THREE.WebGLRenderer, options: { settings?: Partial<PostSettings>; volume?: (() => VolumeEffect) | null } = {}): HdrPipeline | null {
    if (!supportsHdrTargets(renderer)) return null;
    if (isSoftwareRenderer(renderer) && !softwareHdrForced()) return null;
    const pipeline = new HdrPipeline(renderer, options.settings, null);
    if (!pipeline.probe()) { pipeline.dispose(); return null; }
    if (options.volume) { pipeline.volume = options.volume(); pipeline.report.volume = true; }
    return pipeline;
  }

  private constructor(private readonly renderer: THREE.WebGLRenderer, settings: Partial<PostSettings> | undefined, private volume: VolumeEffect | null) {
    this.settings = { ...DEFAULT_POST, ...settings };
    const [air, start, distance, amount] = this.settings.air ?? ['#000000', 0, 1, 0];
    this.combine.uniforms.uAir.value.set(air);
    this.combine.uniforms.uFalloff.value.set(start, 1 / Math.max(.1, distance), amount);
    const gl = renderer.getContext() as WebGL2RenderingContext;
    this.maxSamples = Number(gl.getParameter(gl.MAX_SAMPLES)) || 0;
    this.report = { type: 'half-float', msaa: 0, ao: this.settings.aoStrength > 0, volume: !!volume, bloomLevels: 0 };
  }

  private maxSamples: number;

  /** Allocates a tiny multisampled half-float target and checks completeness. */
  private probe(): boolean {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const previous = this.renderer.getRenderTarget();
    for (const samples of [msaaSamples(1, this.maxSamples), 0]) {
      const target = createTarget(4, 4, { samples, depthTexture: true });
      try {
        this.renderer.setRenderTarget(target);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
          if (!samples) this.maxSamples = 0;
          return true;
        }
      } finally {
        this.renderer.setRenderTarget(previous);
        disposeTarget(target);
      }
    }
    return false;
  }

  setSize(width: number, height: number, pixelRatio: number) {
    if (this.disposed) return;
    if (this.viewport.width !== width || this.viewport.height !== height || this.viewport.pixelRatio !== pixelRatio) {
      this.budget.resetTiming();
      this.viewport = { width, height, pixelRatio };
    }
    const nativeW = Math.max(1, Math.round(width * pixelRatio)), nativeH = Math.max(1, Math.round(height * pixelRatio));
    const nativeScale = renderScale(nativeW, nativeH);
    const tier = this.budget.tier;
    const plan = renderPlan(tier, nativeW * nativeH * nativeScale ** 2);
    const scale = nativeScale * plan.scale;
    const w = Math.max(1, Math.round(nativeW * scale)), h = Math.max(1, Math.round(nativeH * scale));
    const samples = Math.min(plan.maxSamples, msaaSamples(pixelRatio * scale, this.maxSamples));
    if (w === this.width && h === this.height && this.sceneTarget && this.report.tier === tier && this.report.msaa === samples) return;
    this.width = w; this.height = h;
    this.releaseTargets();
    this.composite.uniforms.uDetail.value = .52 + .55 * (1 - scale);
    this.sceneTarget = createTarget(w, h, { samples, depthTexture: true });
    const effects: [number, number] = [Math.max(1, Math.floor(w / plan.effectsDivisor)), Math.max(1, Math.floor(h / plan.effectsDivisor))];
    if (this.settings.aoStrength > 0) {
      this.aoTarget = createTarget(...effects, { type: THREE.UnsignedByteType, format: THREE.RedFormat });
      this.aoBlurTarget = createTarget(...effects, { type: THREE.UnsignedByteType, format: THREE.RedFormat });
    }
    if (this.volume) { this.volumeTarget = createTarget(...effects); this.volumeBlurTarget = createTarget(...effects); }
    if (this.aoTarget || this.volumeTarget) this.litTarget = createTarget(w, h);
    this.mips = bloomChain(w, h, plan.bloomLevels).map(([mw, mh]) => createTarget(mw, mh));
    this.report = { type: 'half-float', tier, msaa: samples, ao: !!this.aoTarget, volume: !!this.volumeTarget, bloomLevels: this.mips.length, scale: Math.round(scale * 1000) / 1000 };
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number) {
    if (this.disposed || !this.sceneTarget) { this.renderer.render(scene, camera); return; }
    if (this.budget.sample(performance.now(), time)) {
      const { width, height, pixelRatio } = this.viewport;
      this.setSize(width, height, pixelRatio);
      if (this.renderer.domElement?.dataset) this.renderer.domElement.dataset.post = JSON.stringify(this.report);
    }
    const passes = this.passes(scene, camera, time);
    while (!passes.next().done); // all in one go
  }

  /** A first frame, small and unseen, in parts: afterwards nothing is left that could hold up a real one. The caller sets the size again. */
  *warmUp(scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number): Generator<void, void> {
    const { width, height, pixelRatio } = this.viewport;
    this.setSize(96, Math.max(16, Math.round(96 * height / Math.max(1, width))), pixelRatio);
    if (this.sceneTarget) yield* drawInParts(this.renderer, scene, camera, this.sceneTarget);
    yield* this.passes(scene, camera, time);
  }

  /** One frame, pass by pass, for a caller that wants to pause between them. */
  *passes(scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number): Generator<void, void> {
    if (this.disposed || !this.sceneTarget) return;
    const renderer = this.renderer;
    const autoClear = renderer.autoClear;
    const autoReset = renderer.info.autoReset;
    renderer.info.reset();
    renderer.info.autoReset = false;
    try {
      renderer.autoClear = true;
      renderer.setRenderTarget(this.sceneTarget);
      renderer.render(scene, camera);
      yield;
      if (this.disposed || !this.sceneTarget) return;
      renderer.autoClear = false;
      this.frame++;
      const s = this.settings;
      const depth = this.sceneTarget.depthTexture;
      this.cameraUniforms.tDepth.value = depth;
      this.cameraUniforms.uProjection.value.copy(camera.projectionMatrix);
      this.cameraUniforms.uInverseProjection.value.copy(camera.projectionMatrixInverse);

      if (s.aoStrength > 0 && this.aoTarget && this.aoBlurTarget) {
        this.ao.uniforms.uResolution.value.set(this.aoTarget.width, this.aoTarget.height);
        this.ao.uniforms.uRadius.value = s.aoRadius;
        // Scale by the radius so the response is independent of world units.
        this.ao.uniforms.uIntensity.value = s.aoRadius;
        this.pass.render(renderer, this.ao, this.aoTarget);
        this.aoBlur.uniforms.tAo.value = this.aoTarget.texture;
        this.aoBlur.uniforms.uTexel.value.set(1 / this.aoTarget.width, 1 / this.aoTarget.height);
        this.pass.render(renderer, this.aoBlur, this.aoBlurTarget);
        yield;
      }
      if (this.volume && this.volumeTarget) {
        const material = this.volume.material;
        setUniform(material, 'tDepth', depth);
        setUniform(material, 'uProjection', this.cameraUniforms.uProjection.value);
        setUniform(material, 'uInverseProjection', this.cameraUniforms.uInverseProjection.value);
        setUniform(material, 'uCameraWorld', camera.matrixWorld);
        setUniform(material, 'uResolution', this.volumeSize.set(this.volumeTarget.width, this.volumeTarget.height));
        setUniform(material, 'uTime', time);
        setUniform(material, 'uFrame', this.frame);
        this.volume.update?.(time, camera);
        this.pass.render(renderer, material, this.volumeTarget);
        if (this.volume.veils) {
          setUniform(this.volume.veils.material, 'tDepth', depth);
          renderer.render(this.volume.veils.scene, camera);
        }
        if (this.volumeBlurTarget) {
          const blur = this.volumeBlur.uniforms;
          blur.tSource.value = this.volumeTarget.texture;
          blur.uStep.value.set(1 / this.volumeTarget.width, 0);
          this.pass.render(renderer, this.volumeBlur, this.volumeBlurTarget);
          blur.tSource.value = this.volumeBlurTarget.texture;
          blur.uStep.value.set(0, 1 / this.volumeTarget.height);
          this.pass.render(renderer, this.volumeBlur, this.volumeTarget);
        }
        yield;
      }
      let lit = this.sceneTarget.texture;
      if (this.litTarget) {
        const u = this.combine.uniforms;
        u.tScene.value = this.sceneTarget.texture;
        u.tAo.value = this.aoBlurTarget?.texture ?? null;
        u.uUseAo.value = this.aoBlurTarget && s.aoStrength > 0 ? 1 : 0;
        u.uAoStrength.value = s.aoStrength;
        u.uGlowHidesAo.value = s.glowHidesAo ? 1 : 0;
        u.tVolume.value = this.volumeTarget?.texture ?? null;
        u.uUseVolume.value = this.volumeTarget ? 1 : 0;
        if (this.volumeTarget) u.uVolumeSize.value.set(this.volumeTarget.width, this.volumeTarget.height);
        this.pass.render(renderer, this.combine, this.litTarget);
        lit = this.litTarget.texture;
        yield;
      }

      // Bloom pyramid.
      let source = lit, sw = this.width, sh = this.height;
      this.mips.forEach((mip, index) => {
        const u = this.downsample.uniforms;
        u.tSource.value = source; u.uTexel.value.set(1 / sw, 1 / sh);
        u.uFirst.value = index === 0 ? 1 : 0; u.uThreshold.value = s.bloomThreshold;
        this.pass.render(renderer, this.downsample, mip);
        source = mip.texture; sw = mip.width; sh = mip.height;
      });
      for (let index = this.mips.length - 2; index >= 0; index--) {
        const lower = this.mips[index + 1];
        this.upsample.uniforms.tSource.value = lower.texture;
        this.upsample.uniforms.uTexel.value.set(1 / lower.width, 1 / lower.height);
        this.pass.render(renderer, this.upsample, this.mips[index]);
      }
      yield;
      if (this.disposed || !this.sceneTarget) return;

      const u = this.composite.uniforms;
      u.tLit.value = lit;
      u.tBloom.value = this.mips[0].texture;
      u.uBloomLevels.value = this.mips.length;
      u.uBloomStrength.value = s.bloomStrength;
      u.uExposure.value = s.exposure;
      u.uSaturation.value = s.saturation;
      u.uContrast.value = s.contrast;
      u.uShadowTint.value.set(...s.shadowTint);
      u.uHighlightTint.value.set(...s.highlightTint);
      u.uVignette.value = s.vignette;
      u.uSmoothEdges.value = s.smoothEdges ?? 0;
      u.uGrain.value = s.grain;
      u.uTime.value = time;
      u.uResolution.value.set(this.width, this.height);
      this.pass.render(renderer, this.composite, null);
    } finally {
      renderer.autoClear = autoClear;
      renderer.info.autoReset = autoReset;
      renderer.setRenderTarget(null);
    }
  }

  private releaseTargets() {
    [this.sceneTarget, this.litTarget, this.aoTarget, this.aoBlurTarget, this.volumeTarget, this.volumeBlurTarget, ...this.mips].forEach(disposeTarget);
    this.sceneTarget = this.litTarget = this.aoTarget = this.aoBlurTarget = this.volumeTarget = this.volumeBlurTarget = null;
    this.mips = [];
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseTargets();
    [this.ao, this.aoBlur, this.volumeBlur, this.combine, this.downsample, this.upsample, this.composite].forEach(material => material.dispose());
    this.volume?.material.dispose();
    this.volume = null;
    this.pass.dispose();
  }
}
