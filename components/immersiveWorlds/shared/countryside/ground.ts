import * as THREE from 'three';
import { GLSL_NOISE } from '../render/glsl';
import { FullscreenPass, passMaterial } from '../render/targets';

/*
 * Trodden earth, painted once into a repeating picture: fine soil, grit and
 * half-buried stones, kept as a relief so that moon and lamps can rake over
 * it. Red and green hold the slope, blue the height, alpha how stony it is.
 */

const EARTH = /* glsl */ `
${GLSL_NOISE}
varying vec2 vUv;
/** Gradient noise that comes round again after n cells. */
float turn(vec2 p, float n, float seed) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f), j = mod(i + 1.0, n); i = mod(i, n);
  float a = dot(bwGrad(vec3(i, seed)).xy, f), b = dot(bwGrad(vec3(j.x, i.y, seed)).xy, f - vec2(1, 0));
  float c = dot(bwGrad(vec3(i.x, j.y, seed)).xy, f - vec2(0, 1)), d = dot(bwGrad(vec3(j, seed)).xy, f - vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.5;
}
/** Stones lying in cells: height of the one overhead, and how sure we are of being on it. */
vec2 stones(vec2 uv, float n, float share, float seed) {
  vec2 p = uv * n + 0.35 * vec2(turn(uv * 24.0, 24.0, seed), turn(uv * 24.0, 24.0, seed + 1.0)), i = floor(p), best = vec2(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 c = i + vec2(x, y); vec3 h = bwHash3(vec3(mod(c, n), seed)), k = bwHash3(vec3(mod(c, n), seed + 40.0));
    if (h.z > share) continue;
    vec2 d = p - c - 0.2 - 0.6 * h.xy; float a = k.x * 3.1416; d = mat2(cos(a), -sin(a), sin(a), cos(a)) * d;
    float r = 0.16 + 0.34 * k.y * k.y, q = length(d / vec2(r, r * (0.55 + 0.4 * k.z)));
    // Angular rather than round: a few flat faces cut the dome.
    q = max(q, 0.94 * abs(dot(d / r, vec2(0.78, 0.62))) + 0.32); float dome = 1.0 - q * q;
    if (dome > 0.0 && dome * r > best.x) best = vec2(dome * r, smoothstep(0.0, 0.25, dome));
  }
  return vec2(best.x / n * 26.0, best.y);
}
vec2 height(vec2 uv) {
  float soil = 0.5 * turn(uv * 5.0, 5.0, 1.0) + 0.3 * turn(uv * 13.0, 13.0, 2.0) + 0.2 * turn(uv * 37.0, 37.0, 3.0) + 0.16 * turn(uv * 90.0, 90.0, 4.0) + 0.13 * turn(uv * 210.0, 210.0, 5.0) + 0.09 * turn(uv * 430.0, 430.0, 6.0);
  vec2 big = stones(uv, 17.0, 0.3, 10.0), mid = stones(uv, 46.0, 0.42, 20.0), small = stones(uv, 130.0, 0.5, 30.0);
  float h = 0.42 * soil, on = 0.0;
  h = max(h, big.x * 0.8 + 0.1 * soil + (big.y - 1.0) * 0.4); on = max(on, big.y);
  h += mid.x * 1.1 + small.x * 0.9; on = max(on, max(mid.y, small.y * 0.7));
  return vec2(h, on);
}
void main() {
  vec2 c = height(vUv); float h = clamp(0.5 + 0.5 * c.x, 0.0, 1.0) * 255.0;
  gl_FragColor = vec4(floor(h) / 255.0, fract(h), c.y, 1.0);
}
`;
const SLOPES = /* glsl */ `
uniform sampler2D tRelief;
varying vec2 vUv;
vec2 at(ivec2 q) { vec4 c = texelFetch(tRelief, q & 1023, 0); return vec2(c.r + c.g / 255.0, c.b); }
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy); vec2 c = at(q);
  vec2 rise = 2.0 * vec2(at(q + ivec2(1, 0)).x - at(q - ivec2(1, 0)).x, at(q + ivec2(0, 1)).x - at(q - ivec2(0, 1)).x);
  gl_FragColor = vec4(clamp(0.5 - rise * 2.2, 0.0, 1.0), c);
}
`;

export function bakeEarth(renderer: THREE.WebGLRenderer) {
  const target = new THREE.WebGLRenderTarget(1024, 1024, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
  const before = renderer.getRenderTarget(), pass = new FullscreenPass(), relief = new THREE.WebGLRenderTarget(1024, 1024, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), paint = passMaterial(EARTH, {}), slopes = passMaterial(SLOPES, { tRelief: { value: relief.texture } });
  try { pass.render(renderer, paint, relief); pass.render(renderer, slopes, target); } finally { renderer.setRenderTarget(before); relief.dispose(); paint.dispose(); slopes.dispose(); pass.dispose(); }
  return target;
}

/** The same earth in the world, trodden into a lane: `at.x` runs from edge to edge as -1..1, `at.y` along it in metres. */
export const TRODDEN = /* glsl */ `
  uniform sampler2D uSoil;
  struct Earth { vec3 n, albedo; float wet, pool, open; };
  Earth trodden(vec3 p, vec2 at, vec3 up, float rain) {
    vec4 broad = texture2D(uField, p.xz*.029), patches = texture2D(uField, p.xz*.113+.31);
    const mat2 aside = mat2(.8,.6,-.6,.8);
    vec4 near = texture2D(uSoil, p.xz*.57+.06*(patches.rg-.5)), far = texture2D(uSoil, aside*p.xz*.21+.37);
    float track = exp(-sq((abs(at.x)-.49+.033*sin(at.y*2.1)+.07*(patches.g-.5))/.19));
    float verge = smoothstep(.70,1.06,abs(at.x)+.34*(patches.b-.5)+.18*(patches.r-.5));
    float middle = (1.-smoothstep(.05,.24,abs(at.x+.13*(patches.r-.5))))*smoothstep(.44,.66,patches.g*.6+broad.r*.4);
    float loose = 1.-.62*track;
    vec2 slope = (near.rg-.5)*1.9*loose + (far.rg-.5)*aside*1.5;
    // Relief finer than a pixel would only sparkle.
    slope *= 1./(1.+sq(fwidth(p.z)*22.));
    float hollow = near.b*.65+far.b*.35, damp = rain*track*smoothstep(.54,.68,broad.g*.55+broad.b*.45+.30*(.5-hollow));
    // Rain still stands in the lowest hollows of the ruts, with a clean shoreline.
    float pool = damp*smoothstep(.035,.075,.565-hollow-.30*(1.-damp));
    slope *= 1.-.35*damp;
    vec2 ripple = (texture2D(uField,p.xz*.9+vec2(.021,-.013)*uSeconds).rg-.5)*.007;
    vec3 n = unit(mix(unit(up)*sign(up.y) + vec3(slope.x,0.,slope.y), vec3(ripple.x,1.,ripple.y), pool));
    float high = hollow, stone = near.a*.75*loose+far.a*.35*loose;
    vec3 soil = mix(vec3(.052,.041,.031),vec3(.155,.126,.094),smoothstep(.30,.72,high+.18*(patches.g-.5)));
    soil = mix(soil,vec3(.19,.162,.126),track*(.42+.4*patches.b));
    vec3 albedo = mix(soil,vec3(.215,.205,.19)*(.55+.9*patches.a),stone);
    albedo = mix(albedo,vec3(.034,.047,.02)*(.6+1.1*high+.5*patches.a),max(verge,.75*middle));
    float wet = damp;
    albedo *= (1.-.38*wet)*(1.-.62*pool);
    float open = mix(1.,.42,verge)*mix(.72,1.,high);
    return Earth(n,albedo,wet,pool,open);
  }
`;
