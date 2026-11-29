import * as THREE from 'three';

/*
 * Staged CPU builds. A world's geometry and canvas textures are written as a
 * generator that yields between stages; a loader runs it with a pause (the
 * next frame) in between, so building a world never holds the main thread for
 * the whole job. Running it at once gives exactly the same world. The pattern
 * is the cosmic garden's (createGardenAsync); these helpers let other
 * families share it.
 */

/** A build in stages: each yield (optionally a stage name) is a point where
 * the page may take a frame; the generator's value is the finished world. */
export type BuildSteps<T> = Generator<string | undefined, T, void>;

/** Run build steps at once (tests, hosts without animation frames). */
export function runBuildNow<T>(steps: BuildSteps<T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** The next animation frame, or 60 ms when frames are not delivered (a hidden page). */
export function nextFrame() {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame !== 'function') { setTimeout(resolve, 0); return; }
    const timer = setTimeout(resolve, 60);
    requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
  });
}

export interface StagedBuildOptions {
  /** Releases what the stages made so far when a build stops part-way. */
  release?: () => void;
  /** Receives the longest milliseconds a stage of each name took (unnamed: by index). */
  timings?: Record<string, number>;
}

/**
 * Run build steps, awaiting `pause()` between stages. Resolves with the built
 * world, or null once `cancelled()` turns true: the steps are then closed (so
 * their own `finally` blocks run) and `release()` frees what they had made.
 */
export async function runBuildSteps<T>(steps: BuildSteps<T>, pause: () => Promise<void>, cancelled: () => boolean, options: StagedBuildOptions = {}): Promise<T | null> {
  let finished = false;
  let index = 0;
  try {
    for (;;) {
      if (cancelled()) return null;
      const start = performance.now();
      const step = steps.next();
      if (options.timings) {
        const name = step.done ? 'finish' : (step.value as string | undefined) ?? String(index);
        options.timings[name] = Math.max(options.timings[name] ?? 0, performance.now() - start);
      }
      index++;
      if (step.done) {
        finished = true;
        return step.value;
      }
      await pause();
    }
  } finally {
    if (!finished) {
      steps.return(undefined as T);
      options.release?.();
    }
  }
}

/** Stage timings as compact evidence for a canvas data attribute (whole milliseconds). */
export function stageEvidence(timings: Record<string, number>) {
  return JSON.stringify(Object.fromEntries(Object.entries(timings).map(([name, ms]) => [name, Math.round(ms)])));
}

/** Dispose every geometry, material and texture under `root`: a world whose
 * build stopped part-way, before anything owned it. */
export function releaseObject(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const texture = (value: unknown) => { if ((value as THREE.Texture | null)?.isTexture) textures.add(value as THREE.Texture); };
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const material = mesh.material;
    if (material) for (const item of Array.isArray(material) ? material : [material]) materials.add(item);
    (object as THREE.DirectionalLight).shadow?.dispose?.();
  });
  for (const material of materials) {
    Object.values(material).forEach(texture);
    const uniforms = (material as THREE.ShaderMaterial).uniforms;
    if (uniforms) for (const uniform of Object.values(uniforms)) texture(uniform?.value);
  }
  const scene = root as THREE.Scene;
  if (scene.isScene) { texture(scene.background); texture(scene.environment); }
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  textures.forEach((item) => item.dispose());
}
