import * as THREE from 'three';
import type { LiveSceneEngine } from '../../liveScene/liveSceneHost';
import { LookSpring } from '../../liveScene/look';
import { detectTier, DynamicResolution, isMobileDevice, isSoftwareRenderer } from '../../rainyWindow/engine/quality';
import { createBoats } from './boats';
import { createBuildings } from './buildings';
import { createClouds } from './clouds';
import { createGrass, createShrubs, drawTufts } from './grass';
import { createGulls } from './gulls';
import { createSeaBase, createSeaField, createSeaside } from './ocean';
import { createRocks } from './rocks';
import { StillPicture } from './still';
import { bakeNoise } from './style';
import { createIslands } from './islands';
import { createGround, createTerrain } from './terrain';
import { createTrees } from './trees';
import { createWindmillSails } from './windmills';
import { CAMERA, LOOK, SUN } from './world';

export type SeasideQuality = 'high' | 'medium' | 'low' | 'software';

export interface SeasideOptions {
  canvas: HTMLCanvasElement;
  onContextLost?: () => void;
  /** Overrides the quality picked from the device (for development). */
  quality?: SeasideQuality;
}

interface Profile {
  /** Most pixels a frame is made with; the canvas is scaled up to fill the view. */
  maxPixels: number;
  maxPixelRatio: number;
  /** Smooth the edges of what moves with the screen's own multisampling. */
  smooth: boolean;
  /** Drawings averaged into the kept picture of what stands still. */
  samples: number;
  terrainDetail: number;
  /** Cards of grass drawn once into the kept picture, and drawn every frame near the viewer. */
  grass: number;
  liveGrass: number;
  shrubs: number;
  rocks: number;
  trees: number;
  gulls: number;
  /** Pixels along a side of the picture the clouds are kept in. */
  cloudPicture: number;
}

const PROFILES: Record<SeasideQuality, Profile> = {
  high: { maxPixels: 3_200_000, maxPixelRatio: 2, smooth: true, samples: 12, terrainDetail: 1, grass: 52000, liveGrass: 2400, shrubs: 1500, rocks: 160, trees: 11000, gulls: 4, cloudPicture: 2048 },
  medium: { maxPixels: 1_900_000, maxPixelRatio: 2, smooth: true, samples: 8, terrainDetail: 0.8, grass: 38000, liveGrass: 1800, shrubs: 1100, rocks: 130, trees: 8000, gulls: 4, cloudPicture: 1536 },
  low: { maxPixels: 1_100_000, maxPixelRatio: 1.5, smooth: true, samples: 6, terrainDetail: 0.6, grass: 24000, liveGrass: 1200, shrubs: 700, rocks: 90, trees: 5000, gulls: 4, cloudPicture: 1024 },
  software: { maxPixels: 280_000, maxPixelRatio: 1, smooth: false, samples: 4, terrainDetail: 0.5, grass: 16000, liveGrass: 420, shrubs: 500, rocks: 80, trees: 3200, gulls: 4, cloudPicture: 768 },
};

/*
 * A headland above a bay on a bright summer day, as an animated film would
 * paint it. The viewer stands in one place, so the land, the sky and the
 * water's own colour are drawn once and kept (StillPicture); each frame draws
 * the grass near by, then lays the kept picture behind them with
 * the waves, the wind and the clouds' shadows moving over it, all in a single
 * pass straight to the screen. A drag moves the view across a little.
 */
export class SeasideEngine implements LiveSceneEngine {
  readonly renderer: THREE.WebGLRenderer;
  private readonly quality: SeasideQuality;
  private readonly profile: Profile;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 16 / 9, 1, 80000);
  private readonly sunDirection = new THREE.Vector3(SUN.x, SUN.y, SUN.z).normalize();
  private readonly pacer: DynamicResolution;
  private readonly timed: THREE.ShaderMaterial[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly stillScene = new THREE.Scene();
  private readonly fieldScene = new THREE.Scene();
  private readonly targets: THREE.WebGLRenderTarget[] = [];
  private still: StillPicture | null = null;
  private seaside: THREE.ShaderMaterial | null = null;
  private clouds: THREE.ShaderMaterial | null = null;
  /** A drag moves the view slowly and glides it home when let go. */
  private readonly look = new LookSpring(LOOK, { follow: 0.22, settle: 0.8 });
  private cssWidth = 1;
  private cssHeight = 1;
  /** The painting reaches this far past each side of the view (CSS pixels), for the view to slide over. */
  private margin = 0;
  /** Focal length of the view, in CSS pixels. */
  private focal = 1;
  /** How far the painting is slid under the view now (CSS pixels, to the right). */
  private slid = 0;
  private lastSlide = 0;
  private devicePixelRatio = 1;
  private time = 0;
  private energy = 1;
  private raf = 0;
  private lastFrame = 0;
  private running = false;
  private ready = false;
  private disposed = false;

  private static softwareKnown: boolean | null = null;

  /** Whether WebGL is worked out on the CPU here (asked once; it cannot be changed after the canvas is made). */
  private static software() {
    if (SeasideEngine.softwareKnown === null) {
      const gl = document.createElement('canvas').getContext('webgl2');
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      SeasideEngine.softwareKnown = isSoftwareRenderer(gl ? String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : '');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    }
    return SeasideEngine.softwareKnown;
  }

  static isSupported() {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return !!gl;
    } catch {
      return false;
    }
  }

  constructor(private readonly options: SeasideOptions) {
    this.renderer = new THREE.WebGLRenderer({
      canvas: options.canvas,
      // The browser gives this up by itself where it is not to be had; the
      // software renderer is found out only below, and draws small enough.
      antialias: options.quality ? options.quality !== 'software' : !SeasideEngine.software(),
      alpha: false,
      depth: true,
      stencil: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = true;
    const gl = this.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const name = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { mobile?: boolean } };
    this.quality = options.quality ?? (isSoftwareRenderer(name) ? 'software' : detectTier({
      renderer: name,
      cores: nav.hardwareConcurrency,
      memory: nav.deviceMemory,
      mobile: isMobileDevice(nav.userAgent, nav.maxTouchPoints, nav.userAgentData?.mobile),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    }));
    this.profile = PROFILES[this.quality];
    this.pacer = new DynamicResolution(0.6, 1, 1, 0.75);
    options.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);

    this.camera.position.set(CAMERA.x, CAMERA.y, CAMERA.z);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(CAMERA.pitch, -CAMERA.yaw, 0);
  }

  private get onCpu() {
    return this.quality === 'software';
  }

  private handleContextLost = (event: Event) => {
    event.preventDefault();
    this.stop();
    this.options.onContextLost?.();
  };

  async init() {
    const { profile, renderer, sunDirection, stillScene, scene } = this;
    const noiseTarget = bakeNoise(renderer);
    const noise = noiseTarget.texture;
    const tufts = drawTufts(512);

    // What stands still.
    const seaBase = createSeaBase(sunDirection);
    const terrain = createTerrain(sunDirection, profile.terrainDetail);
    const grass = createGrass(sunDirection, noise, tufts, { count: profile.grass });
    const shrubs = createShrubs(sunDirection, profile.shrubs);
    const rocks = createRocks(sunDirection, profile.rocks);
    const trees = createTrees(sunDirection, profile.trees);
    const buildings = createBuildings(sunDirection);
    const islands = createIslands(sunDirection);
    stillScene.add(seaBase.mesh, terrain.mesh, grass.mesh, shrubs.mesh, rocks.mesh, trees.mesh, buildings.mesh, islands.mesh);
    this.fieldScene.add(createSeaField(rocks.waterline).mesh);
    this.still = new StillPicture(renderer, stillScene, this.fieldScene,
      [seaBase, terrain, grass, shrubs, rocks, trees, buildings, islands].map((part) => part.material), profile.samples);

    // What moves: near things first, so that nothing they hide is ever shaded.
    const blades = createGrass(sunDirection, noise, tufts, { count: profile.liveGrass, live: true, smooth: profile.smooth });
    const seaside = createSeaside(noise);
    const boats = createBoats(sunDirection);
    const mills = createWindmillSails(sunDirection);
    const clouds = createClouds(renderer, sunDirection, profile.cloudPicture);
    const gulls = createGulls(sunDirection, profile.gulls);
    scene.add(createGround(terrain.mesh.geometry), blades.mesh, seaside.mesh, boats.mesh, mills.mesh, clouds.mesh, gulls.mesh);
    this.seaside = seaside.material;
    this.clouds = clouds.material;
    this.timed.push(blades.material, seaside.material, boats.material, mills.material, clouds.material, gulls.material);
    this.textures.push(tufts, shrubs.texture, trees.texture);
    this.targets.push(noiseTarget, clouds.atlas);
    await Promise.all([renderer.compileAsync(stillScene, this.camera), renderer.compileAsync(this.fieldScene, this.camera), renderer.compileAsync(scene, this.camera)]);
    if (this.disposed) return;
    this.resize();
    this.ready = true;
  }

  setSize(width: number, height: number, devicePixelRatio: number) {
    this.cssWidth = Math.max(1, width);
    this.cssHeight = Math.max(1, height);
    this.devicePixelRatio = devicePixelRatio || 1;
    if (this.ready) this.resize();
  }

  setWaveEnergy(level: number) {
    this.energy = Math.max(0, Math.min(1.5, level));
  }

  private resize() {
    const { profile } = this;
    const ratio = Math.min(this.devicePixelRatio, profile.maxPixelRatio);
    let viewWidth = Math.round(this.cssWidth * ratio);
    let viewHeight = Math.round(this.cssHeight * ratio);
    const budget = profile.maxPixels;
    if (viewWidth * viewHeight > budget) {
      const scale = Math.sqrt(budget / (viewWidth * viewHeight));
      viewWidth = Math.round(viewWidth * scale);
      viewHeight = Math.round(viewHeight * scale);
    }
    // Keep the bay, the sun and the headland in view on narrow screens.
    const aspect = this.cssWidth / this.cssHeight;
    const fov = aspect >= 16 / 9 ? 40 : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(20)) * Math.min(1.6, (16 / 9) / aspect)));
    // A drag slides the painting under the view, so it is painted wider than
    // the view by as far as it can slide. The margins come out of the same
    // pixels (the picture is made a little coarser), so it costs no more.
    this.focal = this.cssHeight / 2 / Math.tan(THREE.MathUtils.degToRad(fov / 2));
    this.margin = Math.ceil(this.focal * Math.tan(LOOK.yaw));
    const painted = this.cssWidth + 2 * this.margin;
    const fit = Math.sqrt(this.cssWidth / painted);
    const width = Math.max(1, Math.round(viewWidth * fit * (painted / this.cssWidth)));
    const height = Math.max(1, Math.round(viewHeight * fit));
    const canvas = this.options.canvas;
    canvas.style.width = `${painted}px`;
    canvas.style.left = `${-this.margin}px`;
    this.camera.aspect = width / height;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    // The kept picture is made for the full size only, so that a change of
    // pace (fewer pixels for what moves) never has to draw it again.
    const { still, seaside, clouds } = this;
    if (still && seaside && clouds && still.setSize(width, height)) {
      seaside.uniforms.tBase.value = still.base?.texture;
      seaside.uniforms.tGround.value = still.ground?.texture;
      seaside.uniforms.tField.value = still.field?.texture;
      clouds.uniforms.tBase.value = still.base?.texture;
    }
    const { scale } = this.pacer;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), false);
    // Angle one pixel covers, for fading waves finer than a pixel.
    if (seaside) seaside.uniforms.uDetail.value = (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2))) / (height * scale);
    this.slid = Number.NaN;
    this.slide(0);
  }

  /** Slide the view across a little for a drag of `dx`, `dy` shorter sides of the view (only across counts). */
  drag(dx: number, dy: number) {
    this.look.drag(dx, dy);
  }

  releaseDrag() {
    this.look.release();
  }

  /**
   * Slide the painting under the view as the drag has it, so the scene
   * follows the pointer. This is done on the page (a transform of the
   * canvas), at the screen's own rate: however slowly the painting itself is
   * made, the view moves smoothly, and nothing is painted again for it. The
   * camera never turns, which would swing the whole sea like a tilted board.
   */
  private slide(dt: number) {
    if (!this.look.moving && this.slid === 0) return;
    this.look.update(dt);
    const ratio = this.devicePixelRatio;
    const slid = Math.round(Math.max(-this.margin, Math.min(this.margin, Math.tan(this.look.yaw) * this.focal)) * ratio) / ratio;
    if (slid === this.slid) return;
    this.slid = slid;
    this.options.canvas.style.transform = slid ? `translate3d(${slid}px, 0, 0)` : '';
  }

  start() {
    if (this.running || this.disposed) return;
    cancelAnimationFrame(this.raf);
    this.running = true;
    this.lastFrame = 0;
    this.lastSlide = 0;
    this.pacer.reset();
    this.raf = requestAnimationFrame(this.loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private get frameInterval() {
    // Twelve a second: every fifth frame of a 60 Hz screen, with room for its timing to waver.
    if (this.onCpu) return 1000 / 13;
    return this.pacer.rate === 60 ? 1000 / 75 : 1000 / 35;
  }

  private loop = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);
    if (!this.ready) return;
    this.slide(this.lastSlide ? Math.min(0.1, (now - this.lastSlide) / 1000) : 0);
    this.lastSlide = now;
    if (this.lastFrame && now - this.lastFrame < this.frameInterval) return;
    const elapsed = this.lastFrame ? now - this.lastFrame : 1000 / 60;
    this.lastFrame = now;
    if (!this.onCpu && this.pacer.update(elapsed)) this.resize();
    this.renderFrame(Math.min(0.1, elapsed / 1000));
  };

  /** Advance by `dt` seconds and draw one frame (dt 0 redraws as is). */
  renderFrame(dt: number) {
    const { still, seaside } = this;
    if (!this.ready || !still || !seaside) return;
    this.time += dt;
    for (const material of this.timed) material.uniforms.uTime.value = this.time;
    seaside.uniforms.uEnergy.value = this.energy;
    // The kept picture shows at once and grows smoother over the frames that follow.
    if (!still.finished) still.refine(this.camera, dt === 0 ? 2 : 1);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.camera);
    if (!this.running && !still.finished) this.settle();
  }

  /** Paused before the kept picture was finished: go on refining it, then rest. */
  private settle() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => {
      if (!this.running && !this.disposed) this.renderFrame(0);
    });
  }

  get isReady() { return this.ready; }

  dispose() {
    this.disposed = true;
    this.stop();
    this.options.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
    for (const scene of [this.stillScene, this.fieldScene, this.scene]) scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      }
    });
    this.still?.dispose();
    for (const target of this.targets) target.dispose();
    for (const texture of this.textures) texture.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
