import * as THREE from 'three';
import type { LiveSceneEngine } from '../../liveScene/liveSceneHost';
import type { LivingWorld, LivingWoodsInteraction, WorldContent } from './types';
import { worldMetadata } from './types';
import { configureReflectorTarget } from './reflectorCompatibility';
import type { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { SubmissionGate } from './submissionGate';
import { HdrPipeline } from '../shared/render/hdrPipeline';
import { prepareWorld, runBakeNow, runBakeSteps, scenePasses } from '../shared/render/prepare';
import { nextFrame, releaseObject, runBuildNow, runBuildSteps, stageEvidence, type BuildSteps } from '../shared/render/stagedBuild';

/** Builds a world at once, or in stages a loader runs a frame apart. */
type Builder = (scene: THREE.Scene, camera: THREE.PerspectiveCamera) => WorldContent | BuildSteps<WorldContent>;
const isBuildSteps = (value: WorldContent | BuildSteps<WorldContent>): value is BuildSteps<WorldContent> => typeof (value as BuildSteps<WorldContent>).next === 'function';
// Each world loads only its own scene code.
const builders: Record<LivingWorld, () => Promise<Builder>> = {
  morning: () => import('./scenes/morningPorch').then(module => module.createMorningPorch),
  rainy: () => import('./scenes/rainyForest').then(module => module.rainyForestSteps),
  ancient: () => import('./scenes/ancientForest').then(module => module.ancientForestSteps),
  bamboo: () => import('./scenes/bamboo').then(module => module.bambooSteps),
};
type QAWindow = Window & { __livingWoodsQAForceByte?: boolean; __livingWoodsQADirect?: boolean };
let engineSerial = 0;

export class WoodsEngine implements LiveSceneEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(52, 1, 0.08, 180);
  private content: WorldContent | null = null;
  /** HDR image pipeline; null keeps the direct renderer (no float targets, or QA comparison). */
  private post: HdrPipeline | null = null;
  private raycaster = new THREE.Raycaster();
  private baseRotation = new THREE.Quaternion();
  private look = new THREE.Vector2();
  private lookTarget = new THREE.Vector2();
  private lookRotation = new THREE.Quaternion();
  private time = 0;
  private previous = 0;
  private frame = 0;
  private raf = 0;
  private running = false;
  private disposed = false;
  private lastInteraction = -Infinity;
  private aspect = 1;
  private gate: SubmissionGate;
  private requestedSize: { width: number; height: number; dpr: number } | null = null;
  private appliedSize = '';
  private staticDirty = true;
  private contextLost = (event: Event) => { event.preventDefault(); this.onContextLost(); };

  constructor(private canvas: HTMLCanvasElement, private world: LivingWorld, private onContextLost: () => void) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.gate = new SubmissionGate(this.renderer.getContext() as WebGL2RenderingContext);
    canvas.dataset.engineId = String(++engineSerial);
    canvas.addEventListener('webglcontextlost', this.contextLost);
  }
  async init() {
    const build = await builders[this.world]();
    // The host may have released this engine while its scene code loaded.
    if (this.disposed) return;
    // A staged world builds a few stages a frame apart, so building never
    // holds the page; a build stopped part-way releases what it had added.
    const made = build(this.scene, this.camera);
    const timings: Record<string, number> = {};
    const content = !isBuildSteps(made) ? made : typeof requestAnimationFrame === 'function'
      ? await runBuildSteps(made, nextFrame, () => this.disposed, { release: () => releaseObject(this.scene), timings })
      : runBuildNow(made);
    this.canvas.dataset.buildStages = stageEvidence(timings);
    if (!content || this.disposed) return;
    this.content = content;
    // Reflector's constructor has not allocated its GPU target yet. Select and
    // validate its actual color-renderable format before the first scene draw.
    const qa = window as QAWindow;
    const forceByte = qa.__livingWoodsQAForceByte === true;
    this.scene.traverse(object => {
      if ((object as Reflector).isReflector) {
        this.canvas.dataset.reflectorCompatibility = JSON.stringify(configureReflectorTarget(object as Reflector, this.renderer, { forceByte }));
      }
    });
    // The radiance probe is captured a task at a time, its programs compiled
    // first; without animation frames (tests) it runs at once.
    const bake = this.content.prepare?.(this.renderer);
    if (bake) {
      if (typeof requestAnimationFrame === 'function') await runBakeSteps(this.renderer, this.camera, bake, () => this.disposed);
      else runBakeNow(bake);
      if (this.disposed) return;
    }
    // HDR is the quality path; without float targets the direct path remains.
    if (qa.__livingWoodsQADirect !== true) {
      const content = this.content;
      this.post = HdrPipeline.create(this.renderer, { settings: content.post, volume: content.createVolume ? () => content.createVolume!() : null });
    }
    this.content.setPostActive?.(!!this.post);
    this.canvas.dataset.post = this.post ? JSON.stringify(this.post.report) : 'direct';
    this.content.resize?.(this.aspect);
    this.baseRotation.copy(this.camera.quaternion);
    this.renderer.shadowMap.needsUpdate = true;
  }
  /** Compile and upload before the first visible frame, without blocking the page. */
  async prepare() {
    if (!this.content || this.disposed) return;
    await prepareWorld(this.renderer, { passes: scenePasses(this.scene, this.camera, !!this.post), pipeline: this.post, cancelled: () => this.disposed });
  }
  setSize(width: number, height: number, dpr: number) {
    if (this.disposed) return;
    const size = { width: Math.max(1, width), height: Math.max(1, height), dpr: Math.min(2, Math.max(1, dpr)) };
    const key = `${size.width}/${size.height}/${size.dpr}`;
    this.requestedSize = key === this.appliedSize ? null : size;
    if (this.requestedSize) this.staticDirty = true;
    // Do not clear/reallocate a paused canvas while both GPU slots are full.
    // The latest holder size replaces earlier requests and is drawn once free.
  }
  private applySize() {
    const size = this.requestedSize;
    if (!size) return;
    this.requestedSize = null;
    this.appliedSize = `${size.width}/${size.height}/${size.dpr}`;
    this.aspect = size.width / size.height;
    this.renderer.setPixelRatio(size.dpr);
    this.renderer.setSize(size.width, size.height, false);
    if (this.post) {
      this.post.setSize(size.width, size.height, size.dpr);
      this.canvas.dataset.post = JSON.stringify(this.post.report);
    }
    this.camera.aspect = this.aspect;
    if (this.content) {
      this.camera.quaternion.copy(this.baseRotation);
      this.content.resize?.(this.aspect);
      this.baseRotation.copy(this.camera.quaternion);
    }
    this.camera.updateProjectionMatrix();
    this.renderer.shadowMap.needsUpdate = true;
  }
  renderFrame(dt: number) {
    if (!this.content || this.disposed) return;
    if (dt === 0 && !this.staticDirty) return;
    try {
      this.gate.submit(() => this.draw(dt));
      this.updateSubmissionEvidence();
      this.schedule();
    } catch (error) { this.failSubmission(error); }
  }
  private draw(dt: number) {
    if (!this.content) return;
    this.applySize();
    this.staticDirty = false;
    // Scene time follows the clock even on a slow GPU: at 0.05 s per frame a phone drawing ten frames a
    // second ran every breeze, ripple and wisp at half speed, which reads as a frozen scene. A resume
    // restarts the clock (start()), so only a hitch can be this long.
    const step = Math.min(0.25, Math.max(0, dt));
    this.time += step;
    this.look.lerp(this.lookTarget, step ? 1 - Math.exp(-step * 5) : 1);
    this.content.update(this.time, step);
    this.lookRotation.setFromEuler(new THREE.Euler(this.look.y, this.look.x, 0, 'YXZ'));
    this.camera.quaternion.copy(this.baseRotation).multiply(this.lookRotation);
    // Static shadow map is sufficient for tiny foliage motion. Refresh during touch response.
    if (performance.now() - this.lastInteraction < 1000 && this.frame % 8 === 0) this.renderer.shadowMap.needsUpdate = true;
    if (this.post) this.post.render(this.scene, this.camera, this.time);
    else this.renderer.render(this.scene, this.camera);
    this.frame++;
    this.canvas.dataset.frames = String(this.frame);
    this.canvas.dataset.time = this.time.toFixed(4);
    this.canvas.dataset.drawCalls = String(this.renderer.info.render.calls);
    this.canvas.dataset.triangles = String(this.renderer.info.render.triangles);
    this.canvas.dataset.geometries = String(this.renderer.info.memory.geometries);
    this.canvas.dataset.textures = String(this.renderer.info.memory.textures);
    if (this.frame % 12 === 1 || step === 0) this.updateTargetEvidence();
  }
  /** QA supplemental readback only; native compositor PNGs remain primary. */
  captureFrame() {
    if (this.disposed || !this.content || this.gate.pending !== 0) throw new Error('Living Woods capture requires a drained, mounted renderer');
    this.staticDirty = true;
    this.renderFrame(0);
    if (this.disposed) throw new Error('Living Woods renderer failed during capture');
    return this.canvas.toDataURL('image/png');
  }
  private updateSubmissionEvidence() {
    this.canvas.dataset.pendingSubmissions = String(this.gate.pending);
    this.canvas.dataset.completedSubmissions = String(this.gate.completed);
    this.canvas.dataset.pendingStaticFrame = String(this.staticDirty);
  }
  private failSubmission(error: unknown) {
    this.canvas.dataset.renderFault = error instanceof Error ? error.message : String(error);
    this.stop();
    this.onContextLost();
  }
  private schedule() {
    if (!this.raf && this.content && !this.disposed && (this.running || this.staticDirty || this.gate.pending > 0)) this.raf = requestAnimationFrame(this.tick);
  }
  private tick = (now: number) => {
    this.raf = 0;
    if (this.disposed) return;
    try {
      // Only a later task may observe completion of a WebGL fence. A paused
      // engine retires work here without animation or repeated static draws.
      this.gate.poll();
      const dt = this.running ? (now - this.previous) / 1000 : 0;
      this.previous = now;
      if (this.running || this.staticDirty) this.gate.submit(() => this.draw(dt));
      this.updateSubmissionEvidence();
      this.schedule();
    } catch (error) { this.failSubmission(error); }
  };
  private updateTargetEvidence() {
    const targets = this.content?.interactionTargets.map(object => {
      const point = new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3()).project(this.camera);
      return { x: (point.x + 1) / 2, y: (1 - point.y) / 2, visible: point.z > -1 && point.z < 1 && Math.abs(point.x) < 1 && Math.abs(point.y) < 1 };
    });
    this.canvas.dataset.targets = JSON.stringify(targets ?? []);
  }
  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.previous = performance.now();
    this.schedule();
  }
  stop() {
    this.running = false; cancelAnimationFrame(this.raf); this.raf = 0;
    // Retire pending fences and finish only a requested resized/static frame.
    this.schedule();
  }
  drag(dx: number, dy: number) { this.lookTarget.set(THREE.MathUtils.clamp(-dx * 0.24, -0.14, 0.14), THREE.MathUtils.clamp(-dy * 0.16, -0.08, 0.08)); }
  releaseDrag() {
    const changed = this.look.lengthSq() > 0 || this.lookTarget.lengthSq() > 0;
    this.lookTarget.set(0, 0);
    if (changed) { this.staticDirty = true; this.schedule(); }
  }
  tap(x: number, y: number): LivingWoodsInteraction | null {
    if (!this.running || !this.content || performance.now() - this.lastInteraction < 650) return null;
    this.raycaster.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), this.camera);
    const hit = this.raycaster.intersectObjects(this.content.interactionTargets, true)[0];
    if (!hit) return null;
    this.lastInteraction = performance.now();
    this.content.interact?.(hit, this.time);
    return { world: this.world, sceneId: worldMetadata[this.world].sceneId, kind: worldMetadata[this.world].kind, strength: 0.24 };
  }
  dispose() {
    if (this.disposed) return;
    this.canvas.dataset.disposeStartMs = String(performance.now());
    this.disposed = true; this.canvas.dataset.disposed = 'true'; this.stop();
    this.staticDirty = false; this.requestedSize = null;
    this.gate.dispose();
    this.updateSubmissionEvidence();
    this.canvas.removeEventListener('webglcontextlost', this.contextLost);
    this.post?.dispose(); this.post = null;
    this.content?.dispose?.();
    const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
    this.scene.traverse(object => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) geometries.add(mesh.geometry);
      if (mesh.material) (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(m => materials.add(m));
      if ((object as THREE.Light).isLight) (object as THREE.DirectionalLight).shadow?.dispose();
    });
    for (const material of materials) {
      Object.values(material).forEach(value => { if (value instanceof THREE.Texture) textures.add(value); });
      if (material instanceof THREE.ShaderMaterial) Object.values(material.uniforms).forEach(u => { if (u.value instanceof THREE.Texture) textures.add(u.value); });
    }
    if (this.scene.background instanceof THREE.Texture) textures.add(this.scene.background);
    if (this.scene.environment) textures.add(this.scene.environment);
    geometries.forEach(g => g.dispose()); materials.forEach(m => m.dispose()); textures.forEach(t => t.dispose());
    this.scene.clear(); this.content = null;
    this.renderer.dispose(); this.renderer.forceContextLoss();
    this.canvas.dataset.disposeEndMs = String(performance.now());
  }
}
