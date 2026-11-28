import * as THREE from 'three';

/*
 * Warm-up for a world's first visible frame, shared by every engine's
 * prepare(). A first frame otherwise compiles and links dozens of programs,
 * waits on each of them and uploads every texture inside one task, which
 * freezes the page. Here the same work is issued up front and awaited without
 * blocking: programs compile in parallel where KHR_parallel_shader_compile is
 * offered; elsewhere a fence tells when the GPU process has finished linking.
 * Nothing about what is drawn changes; only when the work happens.
 */

/** Where a pass draws. Programs differ only by this: the canvas gets the
 * renderer's tone mapping and output colour space, every render target the
 * linear working space. */
export type PassOutput = 'screen' | 'offscreen';

export interface ScenePass {
  scene: THREE.Object3D;
  camera: THREE.Camera;
  output: PassOutput;
}

export interface PrepareWorldOptions {
  /** Each scene and camera the world draws, once per output it draws to. */
  passes: ScenePass[];
  /** The shared HDR pipeline (or anything else that compiles its own passes). */
  pipeline?: { compileAsync(): Promise<void> } | null;
  /** Further work of the engine's own (image passes, probes) to run alongside. */
  extra?: Array<Promise<unknown>>;
  /** True once the engine is disposed: stop at the next step. */
  cancelled?: () => boolean;
}

const nextTask = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Planar reflections and refractions draw the scene again into a render target. */
function drawsOffscreen(scene: THREE.Object3D) {
  let found = false;
  scene.traverse((object) => {
    const flags = object as THREE.Object3D & { isReflector?: boolean; isRefractor?: boolean; isWater?: boolean };
    found ||= !!(flags.isReflector || flags.isRefractor || flags.isWater);
  });
  return found;
}

/** The passes of a scene drawn by one camera: through the HDR pipeline every
 * draw is offscreen; drawn directly, the canvas variant plus, when the scene
 * holds a reflection or refraction, its offscreen variant too. */
export function scenePasses(scene: THREE.Object3D, camera: THREE.Camera, hdr: boolean, offscreenToo = false): ScenePass[] {
  const passes: ScenePass[] = [{ scene, camera, output: hdr ? 'offscreen' : 'screen' }];
  if (!hdr && (offscreenToo || drawsOffscreen(scene))) passes.push({ scene, camera, output: 'offscreen' });
  return passes;
}

/** Bind a 1x1 render target (any target selects the offscreen variants) while `run` executes. */
export function withOutput<T>(renderer: THREE.WebGLRenderer, output: PassOutput, run: () => T): T {
  const previous = renderer.getRenderTarget();
  const scratch = output === 'offscreen' ? new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false }) : null;
  try {
    renderer.setRenderTarget(scratch);
    return run();
  } finally {
    renderer.setRenderTarget(previous);
    scratch?.dispose();
  }
}

/** Compile `scene` as it is drawn to `output`, resolving once its programs can be used without a stall. */
export function compileFor(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera, output: PassOutput): Promise<unknown> {
  if (typeof renderer.compileAsync !== 'function') return Promise.resolve();
  // compile() reads the bound target synchronously; the promise only waits.
  return withOutput(renderer, output, () => renderer.compileAsync(scene, camera));
}

/** Resolve once the GPU has executed everything issued so far, polling between tasks. */
export async function gpuSettled(renderer: THREE.WebGLRenderer, cancelled: () => boolean = () => false, limitMs = 60_000) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (typeof gl?.fenceSync !== 'function' || gl.isContextLost?.()) return;
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) return;
  gl.flush();
  const started = performance.now();
  try {
    while (!cancelled() && !gl.isContextLost() && performance.now() - started < limitMs) {
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status !== gl.TIMEOUT_EXPIRED) return;
      await nextTask(16);
    }
  } finally {
    if (!gl.isContextLost()) gl.deleteSync(sync);
  }
}

/** Finish each program's first-use queries (link status, attribute and uniform
 * tables) now, rather than between the first draws. Without parallel compile a
 * query waits for that program's link, so each wait gets a task of its own and
 * the page keeps responding in between. */
export async function touchPrograms(renderer: THREE.WebGLRenderer, cancelled: () => boolean = () => false) {
  let slice = performance.now();
  for (const program of [...(renderer.info.programs ?? [])]) {
    if (cancelled()) return;
    program.getUniforms();
    program.getAttributes();
    if (performance.now() - slice > 8) { await nextTask(); slice = performance.now(); }
  }
}

function collectTextures(root: THREE.Object3D, into: Set<THREE.Texture>) {
  const add = (value: unknown) => {
    if (Array.isArray(value)) { value.forEach(add); return; }
    const texture = value as THREE.Texture | null;
    if (!texture?.isTexture || (texture as THREE.DepthTexture).isDepthTexture || texture.isRenderTargetTexture) return;
    into.add(texture);
  };
  const scene = root as THREE.Scene;
  if (scene.isScene) { add(scene.background); add(scene.environment); }
  root.traverse((object) => {
    const materials = (object as THREE.Mesh).material;
    if (!materials) return;
    for (const material of Array.isArray(materials) ? materials : [materials]) {
      for (const value of Object.values(material)) add(value);
      const uniforms = (material as THREE.ShaderMaterial).uniforms;
      if (uniforms) for (const uniform of Object.values(uniforms)) add(uniform?.value);
    }
  });
}

/** Upload every texture the scenes sample, a few milliseconds at a time. */
export async function uploadTextures(renderer: THREE.WebGLRenderer, roots: THREE.Object3D[], cancelled: () => boolean = () => false) {
  if (typeof renderer.initTexture !== 'function') return;
  const textures = new Set<THREE.Texture>();
  for (const root of roots) collectTextures(root, textures);
  let slice = performance.now();
  for (const texture of textures) {
    if (cancelled()) return;
    renderer.initTexture(texture);
    if (performance.now() - slice > 8) { await nextTask(); slice = performance.now(); }
  }
}

/** The whole warm-up: compile every pass, let the GPU work issued so far
 * finish, settle first-use queries a program at a time, then upload textures. */
export async function prepareWorld(renderer: THREE.WebGLRenderer, options: PrepareWorldOptions) {
  const cancelled = options.cancelled ?? (() => false);
  // A renderer double (unit tests) has nothing to compile or wait for.
  if (cancelled() || typeof renderer.compileAsync !== 'function') return;
  // three r186 swaps a requested PCFSoftShadowMap for PCFShadowMap at the first
  // shadow pass. Make that same swap now, or every program compiled here would
  // carry the old shadow type and be compiled again by the first frame.
  if (renderer.shadowMap?.type === THREE.PCFSoftShadowMap) renderer.shadowMap.type = THREE.PCFShadowMap;
  const waits: Array<Promise<unknown>> = [...(options.extra ?? [])];
  const seen = new Set<string>();
  for (const pass of options.passes) {
    // One compile per scene and output; the second camera of a pass shares programs.
    const key = `${pass.scene.uuid}:${pass.output}`;
    if (seen.has(key)) continue;
    seen.add(key);
    waits.push(compileFor(renderer, pass.scene, pass.camera, pass.output));
    await nextTask();
    if (cancelled()) return;
  }
  if (options.pipeline) waits.push(options.pipeline.compileAsync());
  await Promise.all(waits);
  if (cancelled()) return;
  await gpuSettled(renderer, cancelled);
  if (cancelled()) return;
  await touchPrograms(renderer, cancelled);
  if (cancelled()) return;
  await uploadTextures(renderer, [...new Set(options.passes.map((pass) => pass.scene))], cancelled);
  if (cancelled()) return;
  await gpuSettled(renderer, cancelled);
}
