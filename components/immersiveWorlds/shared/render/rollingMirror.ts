import * as THREE from 'three';
import type { Reflector } from 'three/addons/objects/Reflector.js';
import type { EyeCulling, MirrorCulling } from './viewCulling';

/*
 * A planar water mirror (three's Reflector) whose refresh is spread over
 * several frames. Each refresh draws the mirrored scene into a back buffer in
 * `parts` slices, one slice per animated frame: the objects the mirror can see
 * are dealt into slices of about equal triangle count, the first slice clears
 * the buffer and every later one draws on top of the depth it left, so the
 * finished image is the one a single pass would draw (opaque depth-tested
 * surfaces resolve the same in any order; objects drawn without depth test or
 * with a negative render order go in the first slice, blended ones in the
 * last, as in one pass). When the last slice is in, the buffers swap and the
 * water's texture matrix moves to the one the new image was drawn with. The
 * water therefore always samples a complete image, never a half-drawn one,
 * and each frame pays for about 1/parts of the mirror instead of all of it on
 * every few frames.
 *
 * Every slice of one refresh uses the same mirror camera. For a seat that only
 * turns this stays exact while the view turns: the mirror camera sits at the
 * eye's mirror image whatever the view direction, so an image drawn for an
 * earlier direction, looked up through its own texture matrix, shows each
 * water point the same reflected scene. Only coverage changes; refreshes
 * started while the view turns draw a slightly wider frustum (`turnMargin`)
 * so the water's edges stay covered until the next swap. A still view draws
 * exactly the frustum and pixels of the single-pass mirror.
 *
 * A complete refresh in one frame happens for the first image, a new target
 * size, a new projection or eye position (resize, aspect), and a scene clock
 * running backwards. Frames whose clock did not advance (paused redraws) keep
 * the current image. Scenes with a textured background (drawn by three as an
 * extra mesh on every pass) always draw whole images.
 */

export interface RollingMirrorOptions {
  /** Second colour target, configured like the reflector's own (type, filters); it follows that target's size. */
  back: THREE.WebGLRenderTarget;
  /** Animated frames one refresh is spread over. */
  parts: number;
  /** The reflector's clipBias. */
  clipBias: number;
  /** Scene clock (seconds). */
  time: () => number;
  /** Scissors the mirror to the water's mirrored rectangle and hides what cannot reach it. */
  culling: MirrorCulling;
  /** Direction culling of split meshes, tested against the mirrored frustum. */
  cones?: EyeCulling;
  /** Objects the culling must never hide. */
  keep?: (object: THREE.Object3D) => boolean;
  /** Wraps every mirror render (e.g. swapping in coarser stand-ins). */
  around?: (render: () => void) => void;
  /** Called with a target before every draw into it (e.g. a framebuffer completeness check). */
  check?: (renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) => void;
  /** Frustum growth, as a fraction of its half-extents, for refreshes taken while the view turns (default 0.08). */
  turnMargin?: number;
  /** Slices per refresh taken while the view turns (default `parts`): fewer keep up with a fast look. */
  turnParts?: number;
}

export interface RollingMirrorReport {
  /** Complete images shown (swaps). */
  refreshes: number;
  /** Of those, drawn whole in one frame. */
  whole: number;
  /** Slices drawn. */
  slices: number;
  /** Next slice of the refresh in progress (-1: none). */
  part: number;
  /** Whether the refresh in progress uses the wider turning frustum. */
  wide: boolean;
  /** Triangles dealt to each slice of the refresh in progress. */
  load: number[];
}

const reflectorPosition = new THREE.Vector3();
const eyePosition = new THREE.Vector3();
const rotation = new THREE.Matrix4();
const normal = new THREE.Vector3();
const view = new THREE.Vector3();
const target = new THREE.Vector3();
const lookAt = new THREE.Vector3();
const plane = new THREE.Plane();
const clip = new THREE.Vector4();
const q = new THREE.Vector4();

const isRenderable = (object: THREE.Object3D) => !!((object as THREE.Mesh).isMesh || (object as THREE.Points).isPoints || (object as THREE.Line).isLine);

/** Triangles (or points and segments) an object submits. */
function weightOf(object: THREE.Object3D) {
  const geometry = (object as THREE.Mesh).geometry as THREE.BufferGeometry;
  if (!geometry?.attributes?.position) return 0;
  const count = Math.min(geometry.index ? geometry.index.count : geometry.attributes.position.count, geometry.drawRange.count);
  const instances = (object as THREE.InstancedMesh).isInstancedMesh ? (object as THREE.InstancedMesh).count
    : (geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry ? (geometry as THREE.InstancedBufferGeometry).instanceCount : 1;
  return (count / 3) * (Number.isFinite(instances) ? instances : 1);
}

/**
 * Slice an object must be drawn in to keep single-pass order: -1 first, 1 last, 0 any.
 * Three draws blended (and transmissive) objects after every opaque one,
 * whatever their render order; among opaque ones, those that do not test
 * depth or come before the rest by render order can only go first (or last,
 * for an undepth-tested overlay ordered after the rest).
 */
function orderOf(object: THREE.Object3D) {
  const materials = ([] as THREE.Material[]).concat((object as THREE.Mesh).material ?? []);
  if (!(object as THREE.Mesh).isMesh || materials.some((m) => m.transparent || (m as THREE.MeshPhysicalMaterial).transmission > 0)) return 1;
  if (materials.some((m) => !m.depthTest)) return object.renderOrder > 0 ? 1 : -1;
  return object.renderOrder < 0 ? -1 : 0;
}

/**
 * Deals objects into `parts` slices of about equal triangle count (heaviest
 * first onto the lightest slice). Objects drawn without depth test or with a
 * negative render order go into the first slice, blended ones (and points or
 * lines) into the last, so slices drawn in order composite like one pass.
 * Writes each object's slice into `into`; returns the triangles per slice.
 */
export function dealSlices(objects: THREE.Object3D[], parts: number, into: Map<THREE.Object3D, number>) {
  const load = new Array(parts).fill(0);
  const entries = objects.map((object) => ({ object, weight: weightOf(object), order: orderOf(object) }));
  // Ordered objects take their slices first; the rest, heaviest first, even the load out.
  entries.sort((a, b) => Math.abs(b.order) - Math.abs(a.order) || b.weight - a.weight);
  for (const { object, weight, order } of entries) {
    let slice = order < 0 ? 0 : order > 0 ? parts - 1 : 0;
    if (order === 0) for (let k = 1; k < parts; k++) if (load[k] < load[slice]) slice = k;
    load[slice] += weight; into.set(object, slice);
  }
  return load.map(Math.round);
}

export class RollingMirror {
  readonly report: RollingMirrorReport = { refreshes: 0, whole: 0, slices: 0, part: -1, wide: false, load: [] };
  private readonly own: THREE.WebGLRenderTarget;
  private front: THREE.WebGLRenderTarget;
  private back: THREE.WebGLRenderTarget;
  /** The water's texture matrix (uniform value) and the one the back image is drawn with. */
  private readonly frontMatrix = new THREE.Matrix4();
  private readonly backMatrix = new THREE.Matrix4();
  private readonly reflectionCamera = new THREE.PerspectiveCamera();
  /** The view a refresh is drawn for (a wider copy of the camera while turning). */
  private readonly proxy = new THREE.PerspectiveCamera();
  private readonly frontView = new THREE.Matrix4();
  private shownKey: number[] = [];
  private lastTime = -Infinity;
  private part = -1;
  /** Slices of the refresh in progress. */
  private parts = 1;
  /** Slice of every object the refresh in progress has dealt. */
  private readonly slices = new Map<THREE.Object3D, number>();
  private readonly material: THREE.ShaderMaterial;

  constructor(private readonly reflector: Reflector, private readonly options: RollingMirrorOptions) {
    this.own = reflector.getRenderTarget();
    this.front = this.own;
    this.back = options.back;
    this.material = reflector.material as THREE.ShaderMaterial;
    this.material.uniforms.textureMatrix.value = this.frontMatrix;
    this.material.uniforms.tDiffuse.value = this.front.texture;
    // The proxy carries copied matrices only; nothing may recompute them.
    this.proxy.matrixAutoUpdate = false; this.proxy.matrixWorldAutoUpdate = false;
    reflector.onBeforeRender = (renderer, scene, camera) => this.update(renderer, scene, camera);
  }

  /** Forces the next frame to draw a whole new image (e.g. after the scene changed at once). */
  invalidate() { this.shownKey = []; }

  private update(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
    const own = this.own, other = this.options.back;
    // The family resizes the reflector's own target; the second one follows.
    if (other.width !== own.width || other.height !== own.height) { other.setSize(own.width, own.height); this.shownKey = []; }
    const time = this.options.time();
    eyePosition.setFromMatrixPosition(camera.matrixWorld);
    const key = [...camera.projectionMatrix.elements, eyePosition.x, eyePosition.y, eyePosition.z, own.width, own.height];
    const changed = key.length !== this.shownKey.length || key.some((v, i) => Math.abs(v - this.shownKey[i]) > 1e-6);
    const background = (scene as THREE.Scene).background;
    const sliced = this.options.parts > 1 && (!background || (background as THREE.Color).isColor);
    if (changed || time < this.lastTime || !sliced) {
      // A whole image now, drawn for exactly this view.
      if (!changed && !(time !== this.lastTime)) return;
      this.lastTime = time; this.part = -1;
      this.setProxy(camera, false);
      if (!this.prepare(this.proxy)) return;
      this.draw(renderer, scene, -1, 1);
      this.swap(camera);
      this.shownKey = key; this.report.whole++;
      return;
    }
    if (!(time > this.lastTime)) return;
    this.lastTime = time;
    if (this.part < 0) {
      // A new refresh: the view as it is now, wider if it has turned since the shown image.
      const a = camera.matrixWorld.elements, b = this.frontView.elements;
      let turning = false;
      for (let i = 0; i < 16 && !turning; i++) turning = Math.abs(a[i] - b[i]) > 1e-5;
      this.setProxy(camera, turning);
      this.report.wide = turning;
      if (!this.prepare(this.proxy)) return;
      this.part = 0;
      this.parts = Math.max(1, Math.round(turning ? this.options.turnParts ?? this.options.parts : this.options.parts));
      this.slices.clear();
    }
    this.draw(renderer, scene, this.part, this.parts);
    this.part++;
    if (this.part >= this.parts) { this.part = -1; this.swap(this.proxy); }
    this.report.part = this.part;
  }

  private setProxy(camera: THREE.Camera, wide: boolean) {
    const proxy = this.proxy;
    proxy.matrixWorld.copy(camera.matrixWorld); proxy.matrixWorldInverse.copy(camera.matrixWorldInverse);
    proxy.projectionMatrix.copy(camera.projectionMatrix); proxy.far = (camera as THREE.PerspectiveCamera).far ?? 2000;
    if (wide) {
      // Scale x and y of clip space: a wider frustum about the same axis.
      const grow = 1 / (1 + (this.options.turnMargin ?? 0.08)), e = proxy.projectionMatrix.elements;
      e[0] *= grow; e[4] *= grow; e[8] *= grow; e[12] *= grow;
      e[1] *= grow; e[5] *= grow; e[9] *= grow; e[13] *= grow;
    }
  }

  /** Mirror camera and texture matrix for `camera` (three's Reflector math, oblique near plane on the water). */
  private prepare(camera: THREE.PerspectiveCamera) {
    const reflector = this.reflector, mirror = this.reflectionCamera;
    reflectorPosition.setFromMatrixPosition(reflector.matrixWorld);
    eyePosition.setFromMatrixPosition(camera.matrixWorld);
    rotation.extractRotation(reflector.matrixWorld);
    normal.set(0, 0, 1).applyMatrix4(rotation);
    view.subVectors(reflectorPosition, eyePosition);
    if (view.dot(normal) > 0) return false;
    view.reflect(normal).negate().add(reflectorPosition);
    rotation.extractRotation(camera.matrixWorld);
    lookAt.set(0, 0, -1).applyMatrix4(rotation).add(eyePosition);
    target.subVectors(reflectorPosition, lookAt).reflect(normal).negate().add(reflectorPosition);
    mirror.position.copy(view);
    mirror.up.set(0, 1, 0).applyMatrix4(rotation).reflect(normal);
    mirror.lookAt(target);
    mirror.far = camera.far;
    mirror.updateMatrixWorld();
    mirror.projectionMatrix.copy(camera.projectionMatrix);
    this.backMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse).multiply(reflector.matrixWorld);
    plane.setFromNormalAndCoplanarPoint(normal, reflectorPosition).applyMatrix4(mirror.matrixWorldInverse);
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const p = mirror.projectionMatrix.elements;
    q.set((Math.sign(clip.x) + p[8]) / p[0], (Math.sign(clip.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    p[2] = clip.x; p[6] = clip.y; p[10] = clip.z + 1 - this.options.clipBias; p[14] = clip.w;
    return true;
  }

  /**
   * Deals the objects the mirror can see into slices of about equal triangle
   * count (once per refresh; later arrivals go to the current slice) and hides
   * those of other slices. Returns the hidden objects.
   */
  private sliceOut(scene: THREE.Object3D, part: number, parts: number) {
    const visible: THREE.Object3D[] = [];
    scene.traverseVisible((object) => { if (isRenderable(object)) visible.push(object); });
    if (part === 0) this.report.load = dealSlices(visible, parts, this.slices);
    const hidden: THREE.Object3D[] = [];
    for (const object of visible) {
      let slice = this.slices.get(object);
      if (slice === undefined) { slice = orderOf(object) > 0 ? parts - 1 : part; this.slices.set(object, slice); }
      if (slice !== part) { object.visible = false; hidden.push(object); }
    }
    return hidden;
  }

  /** Draws the whole mirror (`part` -1) or one slice of it into the back target. */
  private draw(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, part: number, parts: number) {
    const { culling, cones, keep, around, check } = this.options;
    const reflector = this.reflector, back = this.back;
    const render = () => {
      culling.begin(scene, this.proxy, back, keep, cones);
      const current = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
      const xr = renderer.xr.enabled, shadows = renderer.shadowMap.autoUpdate;
      const clears = [renderer.autoClear, renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil] as const;
      reflector.visible = false;
      let hidden: THREE.Object3D[] = [];
      try {
        if (part >= 0) hidden = this.sliceOut(scene, part, parts);
        check?.(renderer, back);
        renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false;
        renderer.setRenderTarget(back);
        renderer.state.buffers.depth.setMask(true);
        // Later slices draw on the first one's colour and depth. A colour
        // background clears on every pass, whatever autoClear says: no buffer
        // may be cleared at all.
        if (part > 0) { renderer.autoClear = false; renderer.autoClearColor = false; renderer.autoClearDepth = false; renderer.autoClearStencil = false; }
        else if (renderer.autoClear === false) renderer.clear();
        renderer.render(scene, this.reflectionCamera);
      } finally {
        renderer.xr.enabled = xr; renderer.shadowMap.autoUpdate = shadows;
        [renderer.autoClear, renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil] = clears;
        renderer.setRenderTarget(current, face, mip);
        for (const object of hidden) object.visible = true;
        reflector.visible = true;
        culling.end(cones);
      }
      this.report.slices++;
    };
    if (around) around(render); else render();
  }

  private swap(view: THREE.Camera) {
    const shown = this.back;
    this.back = this.front; this.front = shown;
    this.frontMatrix.copy(this.backMatrix);
    this.frontView.copy(view.matrixWorld);
    this.material.uniforms.tDiffuse.value = shown.texture;
    this.report.refreshes++;
  }

  /** Releases the second target (the reflector owns its own). */
  dispose() { this.options.back.dispose(); }
}
