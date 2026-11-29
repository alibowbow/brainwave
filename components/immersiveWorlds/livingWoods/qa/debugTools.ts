/*
 * QA-only render diagnostics for the isolated Living Woods harness. Nothing here
 * is imported by production code.
 *
 *  - `strict=1`: before any program compiles, every shader gets strict versions
 *    of pow/log/log2/atan that return NaN where GLSL leaves the result undefined
 *    (negative or zero bases, log of zero, atan(0, 0)). Software rasterisers and
 *    many desktop drivers quietly return a sensible value there; several phone
 *    GPUs evaluate pow(x, y) as exp2(y * log2(x)) and return NaN, which the HDR
 *    bloom then spreads into black squares. With this flag the harness behaves
 *    like those GPUs, so `nan=1` can find the hazards.
 *  - `mediump=1`: fragment shaders declare `precision mediump float` (only
 *    meaningful on hardware that honours it; SwiftShader computes in fp32).
 *  - `nan=1`: the HDR composite replaces its output, before tone mapping, with
 *    flat codes: magenta where the resolved scene target holds NaN/Inf, cyan for
 *    the volume target, yellow for the AO/volume combine, orange for bloom, and
 *    blue where scene radiance exceeds `nanThreshold` (default 30000, close to
 *    the 65504 half-float ceiling).
 */
import type * as THREE from 'three';

type Gl = WebGL2RenderingContext;

const STRICT_PRELUDE = /* glsl */ `
#define BWS_NAN intBitsToFloat(0x7fc00000)
highp float bwsPow(highp float x, highp float y) { return (x < 0.0 || (x == 0.0 && y <= 0.0)) ? BWS_NAN : pow(x, y); }
highp vec2 bwsPow(highp vec2 x, highp vec2 y) { return vec2(bwsPow(x.x, y.x), bwsPow(x.y, y.y)); }
highp vec3 bwsPow(highp vec3 x, highp vec3 y) { return vec3(bwsPow(x.x, y.x), bwsPow(x.y, y.y), bwsPow(x.z, y.z)); }
highp vec4 bwsPow(highp vec4 x, highp vec4 y) { return vec4(bwsPow(x.x, y.x), bwsPow(x.y, y.y), bwsPow(x.z, y.z), bwsPow(x.w, y.w)); }
highp float bwsLog2(highp float x) { return x <= 0.0 ? BWS_NAN : log2(x); }
highp vec2 bwsLog2(highp vec2 x) { return vec2(bwsLog2(x.x), bwsLog2(x.y)); }
highp vec3 bwsLog2(highp vec3 x) { return vec3(bwsLog2(x.x), bwsLog2(x.y), bwsLog2(x.z)); }
highp vec4 bwsLog2(highp vec4 x) { return vec4(bwsLog2(x.x), bwsLog2(x.y), bwsLog2(x.z), bwsLog2(x.w)); }
highp float bwsLog(highp float x) { return x <= 0.0 ? BWS_NAN : log(x); }
highp vec2 bwsLog(highp vec2 x) { return vec2(bwsLog(x.x), bwsLog(x.y)); }
highp vec3 bwsLog(highp vec3 x) { return vec3(bwsLog(x.x), bwsLog(x.y), bwsLog(x.z)); }
highp vec4 bwsLog(highp vec4 x) { return vec4(bwsLog(x.x), bwsLog(x.y), bwsLog(x.z), bwsLog(x.w)); }
highp float bwsAtan(highp float v) { return atan(v); }
highp vec2 bwsAtan(highp vec2 v) { return atan(v); }
highp vec3 bwsAtan(highp vec3 v) { return atan(v); }
highp float bwsAtan(highp float y, highp float x) { return (x == 0.0 && y == 0.0) ? BWS_NAN : atan(y, x); }
highp vec2 bwsAtan(highp vec2 y, highp vec2 x) { return vec2(bwsAtan(y.x, x.x), bwsAtan(y.y, x.y)); }
highp float bwsNormalize(highp float v) { return v == 0.0 ? BWS_NAN : sign(v); }
highp vec3 bwsNormalize(highp vec3 v) { return dot(v, v) == 0.0 ? vec3(BWS_NAN) : normalize(v); }
highp vec2 bwsNormalize(highp vec2 v) { return dot(v, v) == 0.0 ? vec2(BWS_NAN) : normalize(v); }
highp vec4 bwsNormalize(highp vec4 v) { return dot(v, v) == 0.0 ? vec4(BWS_NAN) : normalize(v); }
#define pow bwsPow
#define log2 bwsLog2
#define log bwsLog
#define atan bwsAtan
#define normalize bwsNormalize
`;

export function installShaderDebug(options: { strict: boolean; mediump: boolean }) {
  if (!options.strict && !options.mediump) return;
  const proto = WebGL2RenderingContext.prototype;
  const original = proto.shaderSource;
  proto.shaderSource = function (this: Gl, shader: WebGLShader, source: string) {
    let text = source;
    if (options.strict && text.startsWith('#version 300 es')) {
      const end = text.indexOf('\n');
      text = `${text.slice(0, end + 1)}${STRICT_PRELUDE}${text.slice(end + 1)}`;
    }
    if (options.mediump && this.getShaderParameter(shader, this.SHADER_TYPE) === this.FRAGMENT_SHADER) {
      text = text.replace(/precision\s+highp\s+float\s*;/g, 'precision mediump float;');
    }
    return original.call(this, shader, text);
  };
}

const DETECT_HEADER = /* glsl */ `
uniform sampler2D tDbgScene;
uniform sampler2D tDbgVolume;
uniform float uDbgHasVolume;
uniform float uDbgThreshold;
bool dbgBad(float x) { return isnan(x) || isinf(x) || !(abs(x) < 1e30); }
bool dbgBad3(vec3 c) { return dbgBad(c.r) || dbgBad(c.g) || dbgBad(c.b); }
`;

const DETECT_BODY = /* glsl */ `
  {
    vec3 dbgScene = texture2D(tDbgScene, vUv).rgb;
    vec4 dbgVolume = texture2D(tDbgVolume, vUv);
    if (dbgBad3(dbgScene)) { gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0); return; }
    if (uDbgHasVolume > 0.5 && (dbgBad3(dbgVolume.rgb) || dbgBad(dbgVolume.a))) { gl_FragColor = vec4(0.0, 1.0, 1.0, 1.0); return; }
    if (dbgBad3(hdr)) { gl_FragColor = vec4(1.0, 1.0, 0.0, 1.0); return; }
    if (dbgBad3(bloom)) { gl_FragColor = vec4(1.0, 0.5, 0.0, 1.0); return; }
    if (max(dbgScene.r, max(dbgScene.g, dbgScene.b)) > uDbgThreshold) { gl_FragColor = vec4(0.0, 0.0, 1.0, 1.0); return; }
  }
`;

type PipelineInternals = {
  composite: THREE.ShaderMaterial;
  sceneTarget: THREE.WebGLRenderTarget | null;
  volumeTarget: THREE.WebGLRenderTarget | null;
  render: (scene: THREE.Scene, camera: THREE.PerspectiveCamera, time: number) => void;
  __dbgInstalled?: boolean;
};

/** Patches the engine's HDR composite with the NaN/Inf detector. Returns false without a pipeline. */
export function installNanDetector(engine: unknown, threshold = 30000): boolean {
  const post = (engine as { post?: PipelineInternals | null }).post;
  if (!post || post.__dbgInstalled) return !!post;
  post.__dbgInstalled = true;
  const material = post.composite;
  const anchor = 'vec3 bloom = texture2D(tBloom, vUv).rgb / uBloomLevels;';
  if (!material.fragmentShader.includes(anchor)) throw new Error('composite shader changed; update the detector anchor');
  material.fragmentShader = material.fragmentShader
    .replace('varying vec2 vUv;', `varying vec2 vUv;\n${DETECT_HEADER}`)
    .replace(anchor, `${anchor}\n${DETECT_BODY}`);
  material.uniforms.tDbgScene = { value: null };
  material.uniforms.tDbgVolume = { value: null };
  material.uniforms.uDbgHasVolume = { value: 0 };
  material.uniforms.uDbgThreshold = { value: threshold };
  material.needsUpdate = true;
  const render = post.render.bind(post);
  post.render = (scene, camera, time) => {
    material.uniforms.tDbgScene.value = post.sceneTarget?.texture ?? null;
    material.uniforms.tDbgVolume.value = post.volumeTarget?.texture ?? post.sceneTarget?.texture ?? null;
    material.uniforms.uDbgHasVolume.value = post.volumeTarget ? 1 : 0;
    render(scene, camera, time);
  };
  return true;
}

/** Geometry audit: NaN/Inf positions or normals and zero-length normals, per mesh. */
export function auditGeometry(scene: THREE.Object3D) {
  const rows: Array<{ name: string; vertices: number; badPosition: number; badNormal: number; zeroNormal: number }> = [];
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
    if (!geometry?.attributes?.position) return;
    const position = geometry.attributes.position.array as ArrayLike<number>;
    const normal = geometry.attributes.normal?.array as ArrayLike<number> | undefined;
    let badPosition = 0, badNormal = 0, zeroNormal = 0;
    for (let i = 0; i < position.length; i++) if (!Number.isFinite(position[i])) badPosition++;
    if (normal) {
      for (let i = 0; i < normal.length; i += 3) {
        const x = normal[i], y = normal[i + 1], z = normal[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) badNormal++;
        else if (x * x + y * y + z * z < 1e-12) zeroNormal++;
      }
    }
    if (badPosition || badNormal || zeroNormal) rows.push({ name: mesh.name || `${mesh.type}:${(mesh.material as THREE.Material)?.type ?? ''}`, vertices: position.length / 3, badPosition, badNormal, zeroNormal });
  });
  return rows;
}

/** Triangles each mesh submits (instances included), largest first, plus the shadow-casting share. */
export function triangleBudget(scene: THREE.Object3D) {
  const rows: Array<{ name: string; triangles: number; castShadow: boolean }> = [];
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh & { count?: number; isInstancedMesh?: boolean };
    const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
    if (!geometry?.attributes?.position || !(mesh as THREE.Mesh).isMesh) return;
    const perInstance = (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3;
    const instances = mesh.isInstancedMesh ? (mesh.count ?? 1) : 1;
    rows.push({ name: mesh.name || `${(mesh.material as THREE.Material)?.type ?? ''}#${mesh.id}`, triangles: Math.round(perInstance * instances), castShadow: mesh.castShadow });
  });
  rows.sort((a, b) => b.triangles - a.triangles);
  const total = rows.reduce((sum, row) => sum + row.triangles, 0);
  const shadow = rows.filter(row => row.castShadow).reduce((sum, row) => sum + row.triangles, 0);
  return { total, shadow, top: rows.slice(0, 14) };
}
