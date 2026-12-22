import * as THREE from 'three';

/** Offsets within a pixel that cover it evenly, however many of them are taken. */
function halton(index: number, base: number) {
  let f = 1;
  let r = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base;
    r += f * (i % base);
  }
  return r;
}

/**
 * The part of the view that never moves, drawn once and kept: the sky, the
 * land with everything that stands on it, and the water's own colour. The
 * viewer's place is fixed, so this only has to be drawn again when the size
 * of the view changes. It is drawn several times over, each a fraction of a
 * pixel aside, and averaged, so its edges are smoother than any drawing made
 * anew each frame could afford.
 */
export class StillPicture {
  /** The picture; its alpha is how much of a pixel is land. */
  base: THREE.WebGLRenderTarget | null = null;
  /** For the land: where it stands (x, z), its kind, and how strongly clouds shade it. */
  ground: THREE.WebGLRenderTarget | null = null;
  /** For the sea: see createSeaField. */
  field: THREE.WebGLRenderTarget | null = null;
  private sample: THREE.WebGLRenderTarget | null = null;
  private taken = 0;
  private width = 0;
  private height = 0;
  private readonly flat = new THREE.Camera();
  private readonly quad = new THREE.PlaneGeometry(2, 2);
  private readonly blend = new THREE.ShaderMaterial({
    uniforms: { tSample: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'varying vec2 vUv; uniform sampler2D tSample; void main() { gl_FragColor = texture2D(tSample, vUv); }',
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.ConstantAlphaFactor,
    blendDst: THREE.OneMinusConstantAlphaFactor,
  });
  private readonly blendScene = new THREE.Scene();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly fieldScene: THREE.Scene,
    private readonly materials: THREE.ShaderMaterial[],
    /** How many drawings are averaged into the finished picture. */
    readonly samples: number,
  ) {
    const mesh = new THREE.Mesh(this.quad, this.blend);
    mesh.frustumCulled = false;
    this.blendScene.add(mesh);
  }

  get finished() { return this.taken >= this.samples; }

  /** Returns whether the picture has to be drawn again. */
  setSize(width: number, height: number) {
    if (width === this.width && height === this.height) return false;
    this.width = width;
    this.height = height;
    this.release();
    const smooth = { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.HalfFloatType };
    this.base = new THREE.WebGLRenderTarget(width, height, smooth);
    this.field = new THREE.WebGLRenderTarget(width, height, smooth);
    this.ground = new THREE.WebGLRenderTarget(width, height, { ...smooth, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.taken = 0;
    return true;
  }

  /** Draw up to `count` more of the picture's samples. */
  refine(camera: THREE.PerspectiveCamera, count: number) {
    if (!this.base || !this.ground || !this.field || this.finished) return;
    const { renderer } = this;
    const clear = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    if (this.taken === 0) {
      this.geo(1);
      renderer.setRenderTarget(this.ground);
      renderer.render(this.scene, camera);
      this.geo(0);
      renderer.setRenderTarget(this.field);
      renderer.render(this.fieldScene, camera);
    }
    this.sample ??= new THREE.WebGLRenderTarget(this.width, this.height, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    for (let i = 0; i < count && !this.finished; i++) {
      this.taken++;
      camera.setViewOffset(this.width, this.height, halton(this.taken, 2) - 0.5, halton(this.taken, 3) - 0.5, this.width, this.height);
      renderer.setRenderTarget(this.sample);
      renderer.render(this.scene, camera);
      this.blend.uniforms.tSample.value = this.sample.texture;
      this.blend.blendAlpha = 1 / this.taken;
      renderer.setRenderTarget(this.base);
      renderer.autoClear = false;
      renderer.render(this.blendScene, this.flat);
      renderer.autoClear = true;
    }
    camera.clearViewOffset();
    renderer.setRenderTarget(null);
    renderer.setClearColor(clear, alpha);
    // The working copy is not needed again until the size changes.
    if (this.finished) {
      this.sample.dispose();
      this.sample = null;
    }
  }

  private geo(on: number) {
    for (const material of this.materials) material.uniforms.uGeo.value = on;
  }

  private release() {
    for (const target of [this.base, this.ground, this.field, this.sample]) target?.dispose();
    this.base = this.ground = this.field = this.sample = null;
  }

  dispose() {
    this.release();
    this.quad.dispose();
    this.blend.dispose();
  }
}
