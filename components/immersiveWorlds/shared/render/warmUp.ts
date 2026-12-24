import * as THREE from 'three';

/*
 * A room with many materials takes long to make ready, most of all where a processor
 * has to stand in for the graphics card. Done in one go it freezes the whole page.
 * These hand the same work over in parts: the caller waits for the GPU at every yield.
 */

type Program = { isReady(): boolean; getUniforms(): unknown; getAttributes(): unknown };

const drawn = (scene: THREE.Object3D) => {
  const things: THREE.Mesh[] = [];
  scene.traverse(object => { if ((object as THREE.Mesh).material) things.push(object as THREE.Mesh); });
  return things;
};

type Target = THREE.WebGLRenderTarget | null;

/** Compiles every program a scene is drawn with into `target` (null: the canvas): side by side where the driver can, one after the other elsewhere. */
export function* compileInParts(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: Target): Generator<void, void> {
  const parallel = renderer.extensions.has('KHR_parallel_shader_compile'), linked = new Set<Program>();
  const programs = () => (renderer.info.programs ?? []) as unknown as Program[];
  const link = function* () {
    for (const program of [...programs()]) if (!linked.has(program)) { linked.add(program); program.getUniforms(); program.getAttributes(); if (!parallel) yield; }
  };
  let since = performance.now();
  for (const thing of drawn(scene)) {
    const known = programs().length, held = renderer.getRenderTarget();
    renderer.setRenderTarget(target); renderer.compile(thing, camera, scene); renderer.setRenderTarget(held);
    if (!parallel) { if (programs().length > known) yield* link(); }
    else if (performance.now() - since > 12) { yield; since = performance.now(); } // handing over is quick, a pause after each would only delay
  }
  while (parallel && programs().some(program => !program.isReady())) yield;
  yield* link();
}

/**
 * Draws one body of every material on its own into `target`. Drivers finish a program only
 * when it is first drawn with, for that kind of target; shadows are left for the real picture.
 * A quick GPU is handed more at a time, a slow one less.
 */
export function* drawInParts(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, target: Target): Generator<void, void> {
  const things = drawn(scene), masks = things.map(thing => thing.layers.mask), seen = new Set<string>();
  let batch = 1, handed = 0;
  try {
    things.forEach(thing => { thing.layers.mask = 0; });
    for (const [index, thing] of things.entries()) {
      // The same material makes for another program on another kind of body.
      const kind = [[thing.material].flat()[0].uuid, (thing as { isInstancedMesh?: boolean }).isInstancedMesh, thing.matrixWorld.determinant() < 0, ...Object.keys(thing.geometry.attributes).sort()].join();
      if (seen.has(kind)) continue;
      seen.add(kind);
      const held = renderer.getRenderTarget(), shadows = renderer.shadowMap.autoUpdate, culled = thing.frustumCulled;
      thing.layers.mask = masks[index]; thing.frustumCulled = false; renderer.shadowMap.autoUpdate = false;
      try { renderer.setRenderTarget(target); renderer.render(scene, camera); }
      finally { renderer.setRenderTarget(held); renderer.shadowMap.autoUpdate = shadows; thing.frustumCulled = culled; thing.layers.mask = 0; }
      if (++handed < batch) continue;
      const since = performance.now();
      yield;
      const took = performance.now() - since;
      batch = took < 150 ? batch * 2 : took > 500 ? Math.max(1, batch >> 1) : batch; handed = 0;
    }
  } finally { things.forEach((thing, index) => { thing.layers.mask = masks[index]; }); }
}
