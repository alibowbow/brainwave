import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LiveSceneHost, type LiveSceneEngine, type LiveSceneHolder } from '../../liveScene/liveSceneHost';
import { plant } from '../shared/render/garden';
import { lights } from '../shared/render/lanterns';
import { fittedFov, frames, selectFrame } from './framing';
const ROOT = `${import.meta.env.BASE_URL}immersive-worlds/mosi/`;

/** Actual Blender geometry, with view-dependent Cycles color projection.
 * Lighting is baked, not a runtime path tracer; keep navigation within the authored view. */
export class MosiEngine implements LiveSceneEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera();
  private projector = new THREE.PerspectiveCamera();
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private textures = new Map<string, THREE.Texture>();
  private pending = new Map<string, Promise<void>>();
  private clock = { value: 0 };
  private vase?: ReturnType<typeof plant>;
  private dust?: ReturnType<typeof lights>;
  private disposed = false;
  private aspect = 1;
  private frameName = '';
  private raf = 0;
  private previous = 0;
  private elapsed = 0;
  private look = new THREE.Vector2();
  private targetLook = new THREE.Vector2();
  private tilt = new THREE.Euler(0, 0, 0, 'YXZ');
  private rotation = new THREE.Quaternion();
  private baseQuaternion = new THREE.Quaternion();
  private lost: (event: Event) => void;
  constructor(private canvas: HTMLCanvasElement, onLost: () => void) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.lost = event => { event.preventDefault(); onLost(); };
    canvas.addEventListener('webglcontextlost', this.lost);
  }
  private loadFrame(name: string) {
    if (this.textures.has(name)) return Promise.resolve();
    const active = this.pending.get(name);
    if (active) return active;
    const task = new THREE.TextureLoader().loadAsync(ROOT + name + '.webp').then(texture => {
      if (this.disposed) { texture.dispose(); return; }
      texture.colorSpace = THREE.SRGBColorSpace;
      this.textures.set(name, texture);
    }).finally(() => this.pending.delete(name));
    this.pending.set(name, task);
    return task;
  }
  async init() {
    // The host measures the actual canvas before init. Only fetch that framing.
    const results = await Promise.allSettled([
      new GLTFLoader().loadAsync(ROOT + 'mosi-room.glb'),
      this.loadFrame(selectFrame(this.aspect).name),
    ]);
    const loaded = results[0];
    if (loaded.status === 'fulfilled' && loaded.value && 'scene' in loaded.value) {
      const model = loaded.value.scene;
      model.updateMatrixWorld(true);
      const parts: THREE.BufferGeometry[] = [];
      model.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        if (!this.disposed) {
          const geometry = object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone();
          geometry.applyMatrix4(object.matrixWorld);
          for (const key of Object.keys(geometry.attributes)) if (key !== 'position') geometry.deleteAttribute(key);
          parts.push(geometry);
        }
        object.geometry.dispose();
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.dispose();
      });
      if (!this.disposed && parts.length) {
        const geometry = mergeGeometries(parts)!;
        parts.forEach(part => part.dispose());
        const material = new THREE.ShaderMaterial({ side: THREE.DoubleSide, toneMapped: false,
          uniforms: { colorMap: { value: null }, projection: { value: new THREE.Matrix4() }, vaseX: { value: -.81 } },
          vertexShader: `uniform mat4 projection; varying vec4 projected; varying vec3 room;
            void main() { vec4 world = modelMatrix * vec4(position, 1.0); projected = projection * world; room = world.xyz;
              gl_Position = projectionMatrix * viewMatrix * world; }`,
          fragmentShader: `uniform float vaseX; uniform sampler2D colorMap; varying vec4 projected; varying vec3 room;
            void main() { vec2 uv = projected.xy / projected.w * .5 + .5;
              gl_FragColor = texture2D(colorMap, clamp(uv, vec2(0.0), vec2(1.0)));
              // Apricot light through ramie. A low contact shadow anchors the jar on the floor.
              vec2 delta = (room.xz - vec2(vaseX,-1.13)) * vec2(3.9, 4.7);
              float floorMask = 1. - smoothstep(.04,.16,room.y);
              float shade = exp(-dot(delta,delta)) * floorMask;
              float sun = exp(-.47 * dot(room.xy-vec2(.79,.84), room.xy-vec2(.79,.84)));
              gl_FragColor.rgb *= mix(vec3(1.02,.98,.95),vec3(1.45,1.22,1.03),sun) * (1.-.89*shade);
              gl_FragColor.rgb += vec3(.014,.007,.002) * sun;
              #include <colorspace_fragment>
            }`,
        });
        this.mesh = new THREE.Mesh(geometry, material);
        this.scene.add(this.mesh);
      }
    }
    if (this.disposed) return;
    if (results.some(result => result.status === 'rejected') || !this.mesh) throw new Error('Mosi assets unavailable');
    this.vase = plant(this.scene, this.clock, 944, g => {
      const plum: [string, string, string] = ['#372421', '#485026', '#e58379'];
      g.vase([-.81, .014, -1.13], .44, '#749087', plum);
      g.branch([-.81, .437, -1.13], [-.14, 1.24, -1.17], .16, .157, 15, plum, .52);
      g.branch([-.81, .437, -1.14], [-1.33, .89, -1.23], .12, .13, 9, plum, .36);
    });
    this.dust = lights(this.scene, this.clock, 945, { center: [.48, .93, -.6], spread: [1.2, .92, 1.25], count: 85, radius: .013, color: '#ffcb90', power: .57, drift: .092 });
    this.configure();
  }
  setSize(width: number, height: number, dpr: number) {
    this.aspect = Math.max(1, width) / Math.max(1, height);
    this.renderer.setPixelRatio(Math.min(2, Math.max(1, dpr)));
    this.renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    this.configure();
  }
  private configure() {
    if (this.disposed || !this.mesh) return;
    const desired = selectFrame(this.aspect);
    if (!this.textures.has(desired.name)) {
      // Retain the previous projection through rotations, offline transitions
      // and out-of-order completions. Never apply a stale view.
      this.loadFrame(desired.name).then(() => {
        if (this.disposed || selectFrame(this.aspect) !== desired || this.frameName === desired.name) return;
        this.configure();
        this.renderFrame(0);
      }).catch(() => { /* The available projection still covers the canvas. */ });
    }
    const frame = this.textures.has(desired.name) ? desired
      : frames.find(row => row.name === this.frameName) ?? frames.find(row => this.textures.has(row.name))!;
    const inset = THREE.MathUtils.clamp((.75 - this.aspect) * 1.28, 0, .46);
    if (this.vase) this.vase.position.x = inset;
    this.mesh.material.uniforms.vaseX.value = -.81 + inset;
    this.projector.position.set(.85, .85, 1.5);
    this.projector.lookAt(0, frame.targetHeight, -2.1);
    this.projector.fov = 2 * Math.atan(18 / frame.lens) * 180 / Math.PI;
    this.projector.aspect = frame.aspect;
    this.projector.near = .01; this.projector.far = 100;
    this.projector.updateProjectionMatrix(); this.projector.updateMatrixWorld(true);
    this.camera.copy(this.projector);
    this.camera.aspect = this.aspect;
    this.camera.fov = fittedFov(frame.lens, frame.aspect, this.aspect);
    this.camera.updateProjectionMatrix();
    this.baseQuaternion.copy(this.camera.quaternion);
    if (this.frameName !== frame.name) {
      this.mesh.material.uniforms.projection.value.multiplyMatrices(this.projector.projectionMatrix, this.projector.matrixWorldInverse);
      this.mesh.material.uniforms.colorMap.value = this.textures.get(frame.name)!;
      this.frameName = frame.name;
      this.canvas.dataset.preset = frame.name;
    }
  }
  renderFrame(dt: number) {
    if (this.disposed || !this.mesh) return;
    const step = Math.max(0, Math.min(dt, .05)); this.elapsed += step; this.clock.value = this.elapsed;
    this.look.lerp(this.targetLook, step ? 1 - Math.exp(-step * 7) : 1);
    this.camera.quaternion.copy(this.baseQuaternion).multiply(this.rotation.setFromEuler(this.tilt.set(this.look.y, this.look.x, 0)));
    this.renderer.render(this.scene, this.camera);
    this.canvas.dataset.frame = String(Number(this.canvas.dataset.frame || 0) + 1);
    this.canvas.dataset.elapsed = this.elapsed.toFixed(3);
    this.canvas.dataset.triangles = String(this.renderer.info.render.triangles);
    this.canvas.dataset.drawCalls = String(this.renderer.info.render.calls);
  }
  start() { if (this.raf || this.disposed) return; this.previous = performance.now(); this.raf = requestAnimationFrame(this.tick); }
  private tick = (now: number) => { this.raf = 0; this.renderFrame((now - this.previous) / 1000); this.previous = now; if (!this.disposed) this.raf = requestAnimationFrame(this.tick); };
  stop() {
    cancelAnimationFrame(this.raf); this.raf = 0;
    this.targetLook.set(0, 0);
    if (this.look.lengthSq()) { this.look.set(0, 0); this.renderFrame(0); }
  }
  drag(dx: number, dy: number) { this.targetLook.set(THREE.MathUtils.clamp(-dx * .012, -.006, .006), THREE.MathUtils.clamp(-dy * .008, -.004, .004)); }
  releaseDrag() { this.targetLook.set(0, 0); }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.stop();
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.vase?.geometry.dispose(); this.vase?.material.dispose();
    this.dust?.geometry.dispose(); this.dust?.material.dispose();
    this.mesh?.geometry.dispose(); this.mesh?.material.dispose();
    this.textures.forEach(texture => texture.dispose()); this.textures.clear();
    this.scene.clear(); this.renderer.dispose(); this.renderer.forceContextLoss();
  }
}
export class MosiHost extends LiveSceneHost<MosiEngine> {
  readonly kind = 'meditation' as const;
  constructor() { super({ canvasClass: 'sanctuary-canvas', disposeDelayMs: 0, isSupported: () => typeof window !== 'undefined', create: (canvas, onLost) => new MosiEngine(canvas, onLost) }); }
  interact(_holder: LiveSceneHolder, _x: number, _y: number) { return undefined; }
}
