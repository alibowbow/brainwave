import * as THREE from 'three';
import type { FarLand } from './farLand';
import { AIR_GLSL, CLOUD_GLSL, SKY_GLSL } from './sky';

/*
 * The far view as one kept picture. The seat never moves and a drag only turns
 * the head, so everything past the garden wall is drawn once, several times
 * over at offsets within a pixel, into a picture a little wider than the
 * widest glance. Each frame a single full-screen triangle turns it with the
 * head, and lays the living sky, the valley mist and the glitter of the stream
 * over it, using the distance kept beside every pixel.
 */

/** How far a drag can turn the head (radians), with a little to spare. */
const YAW = 0.15, PITCH = 0.09;
/** Longest side and pixel count of the kept picture. */
const LIMIT = 4096, PIXELS = 3_600_000;

/** Half extents of the kept picture on the plane one unit in front of the eye. */
export function glanceExtent(tanX: number, tanY: number, yaw = YAW, pitch = PITCH) {
  let x = tanX, y = tanY;
  const euler = new THREE.Euler(0, 0, 0, 'YXZ'), v = new THREE.Vector3();
  for (const a of [-yaw, 0, yaw]) for (const b of [-pitch, 0, pitch]) for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) {
    v.set(i * tanX, j * tanY, -1).applyEuler(euler.set(b, a, 0));
    x = Math.max(x, Math.abs(v.x / v.z)); y = Math.max(y, Math.abs(v.y / v.z));
  }
  return { x, y };
}

function halton(index: number, base: number) {
  let part = 1, sum = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) { part /= base; sum += part * (i % base); }
  return sum;
}

const VERTEX = /* glsl */ `
uniform vec2 uTan;
uniform mat3 uRest;
varying vec3 vRay;
varying vec3 vRestRay;
void main() {
  vRay = mat3(cameraMatrixWorld) * vec3(position.xy * uTan, -1.0);
  vRestRay = vRay * uRest;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`.replace('uniform vec2 uTan;', 'uniform vec2 uTan;\nuniform mat4 cameraMatrixWorld;');

const FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tLand, tGeo, tMist;
uniform vec2 uExtent;
uniform float uMistTime;
varying vec3 vRay;
varying vec3 vRestRay;
uniform mat3 uRest;
uniform float uFine;
${SKY_GLSL}
${AIR_GLSL}
${CLOUD_GLSL}
/** Metres to the land in a texel of the kept distances: plain in half floats, on a log scale in eight bits. */
float landAt(vec4 geo) { float d = geo.r / max(geo.a, 0.01); return uFine > 0.5 ? d : exp2(d * 16.0); }
/** Where a far point stands in the kept picture. */
vec2 seenAt(vec3 fromEye) { vec3 r = fromEye * uRest; return r.xy / max(-r.z, 1e-3) / uExtent * 0.5 + 0.5; }
/** What still water at at mirrors of the land beyond it: rgb, and how surely it does. */
vec4 mirrored(vec3 at, vec3 ray, float ruffle) {
  // Neither kept texture has smaller levels, so reading them inside a branch needs no derivatives.
  vec3 up = normalize(vec3(ray.x + ruffle * 0.035, -ray.y * (1.0 + ruffle * 1.6) + 0.004, ray.z)), start = at - cameraPosition;
  float reach = 3.0, before = 0.0;
  for (int i = 0; i < 12; i++) {
    vec3 p = start + up * reach; vec2 uv = seenAt(p);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y > 1.0) break;
    vec4 geo = texture2D(tGeo, uv);
    float gap = length(p) - landAt(geo);
    // Water does not mirror water: such a hit is only the rounding of the kept distance.
    if (geo.a > 0.5 && geo.g < 0.35 && gap > 0.0) {
      // Halve the last stride until the bank is found.
      float a = before, b = reach;
      for (int k = 0; k < 4; k++) {
        float m = (a + b) * 0.5; vec3 q = start + up * m; vec4 g = texture2D(tGeo, seenAt(q));
        if (g.a > 0.5 && g.g < 0.35 && length(q) > landAt(g)) b = m; else a = m;
      }
      vec4 land = texture2D(tLand, seenAt(start + up * b));
      return vec4(land.rgb / max(land.a, 0.05), 1.0 - smoothstep(0.7, 1.0, abs(uv.x * 2.0 - 1.0)));
    }
    before = reach; reach *= 1.55;
  }
  return vec4(0.0);
}
void main() {
  vec3 ray = normalize(vRay);
  vec2 uv = vRestRay.xy / -vRestRay.z / uExtent * 0.5 + 0.5;
  vec4 land = texture2D(tLand, uv);
  vec3 color = vec3(0.0);
  if (land.a < 0.999) {
    color = morningSky(ray);
    vec4 cloud = morningClouds(ray);
    color = mix(color, cloud.rgb, cloud.a);
  }
  if (land.a > 0.001) {
    vec3 ground = land.rgb / land.a;
    vec4 geo = texture2D(tGeo, uv);
    float dist = landAt(geo);
    vec3 at = cameraPosition + ray * dist;
    float wet = smoothstep(0.55, 1.0, geo.g);
    vec2 lane = vec2(ray.x / -ray.z * 2.3, log2(dist) * 1.15);
    float ruffle = texture2D(tMist, lane * vec2(0.8, 1.1) + vec2(uMistTime * 0.004, -uMistTime * 0.007)).g + texture2D(tMist, lane * vec2(1.5, 2.3) - vec2(uMistTime * 0.005, uMistTime * 0.006)).r - 1.0;
    if (uFine > 0.5 && wet > 0.0 && dist < 1800.0) {
      vec4 mirror = mirrored(at, ray, ruffle);
      ground = mix(ground, mirror.rgb * 0.82 + ground * 0.10, wet * mirror.a * 0.74 * (1.0 - smoothstep(900.0, 1800.0, dist)));
    }
    // Light lies on the stream in thin level streaks that slide and part; they keep their size on screen at any distance.
    float glint = texture2D(tMist, lane + vec2(uMistTime * 0.0035, -uMistTime * 0.0050)).a * 0.55 + texture2D(tMist, lane * vec2(1.9, 1.6) + vec2(-uMistTime * 0.0050, uMistTime * 0.0040)).b * 0.45;
    ground += vec3(1.0, 0.95, 0.84) * smoothstep(0.72, 1.0, geo.g) * (smoothstep(0.52, 0.72, glint) * 0.30 - 0.05);
    // Shadows of the passing clouds.
    float passing = texture2D(tMist, at.xz * 0.00042 + vec2(uMistTime * 0.0011, 0.0)).b;
    ground *= 1.0 - 0.20 * smoothstep(0.42, 0.72, passing) * smoothstep(300.0, 900.0, dist);
    // What is left of the night's mist lies in the folds of the valley and drifts.
    float low = exp(-max(at.y + 27.0 - dist * 0.014, 0.0) / 15.0);
    float drift = texture2D(tMist, vec2(at.x * 0.0019 + uMistTime * 0.0016, at.y * 0.013 + at.z * 0.0006)).r * 0.65 + texture2D(tMist, vec2(at.x * 0.0052 - uMistTime * 0.0021, at.y * 0.03 + 0.4)).g * 0.35;
    float mist = low * smoothstep(420.0, 1500.0, dist) * smoothstep(0.30, 0.70, drift) * 0.74;
    ground = mix(ground, morningAir(ray) * vec3(1.16, 1.12, 1.06) + 0.10, mist);
    color = mix(color, ground, land.a);
  }
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Backdrop {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private picture: THREE.WebGLRenderTarget | null = null;
  private geo: THREE.WebGLRenderTarget | null = null;
  private sample: THREE.WebGLRenderTarget | null = null;
  private eye: THREE.PerspectiveCamera | null = null;
  private readonly size = new THREE.Vector2();
  private taken = 0;
  private shaded = false;
  private key = '';
  private readonly flat = new THREE.Camera();
  private readonly copy: THREE.ShaderMaterial;
  private readonly copyScene = new THREE.Scene();

  constructor(private readonly far: FarLand, clouds: Record<string, THREE.IUniform>, noise: THREE.Texture, time: { value: number }, private readonly samples = 8) {
    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.mesh = new THREE.Mesh(triangle, new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, depthWrite: false, fog: false,
      uniforms: {
        tLand: { value: null }, tGeo: { value: null }, tMist: { value: noise }, ...clouds,
        uExtent: { value: new THREE.Vector2(1, 1) }, uTan: { value: new THREE.Vector2(1, 1) }, uRest: { value: new THREE.Matrix3() }, uFine: { value: 1 },
        uMistTime: time, uSkyTime: time, cameraMatrixWorld: { value: new THREE.Matrix4() },
      },
    }));
    this.mesh.name = 'far-view'; this.mesh.frustumCulled = false; this.mesh.renderOrder = 10; this.mesh.raycast = () => {};
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      const u = this.mesh.material.uniforms, p = camera.projectionMatrix.elements;
      u.uTan.value.set(1 / p[0], 1 / p[5]);
      u.cameraMatrixWorld.value.copy(camera.matrixWorld);
    };
    this.copy = new THREE.ShaderMaterial({
      uniforms: { tSample: { value: null } }, depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'varying vec2 vUv; uniform sampler2D tSample; void main() { gl_FragColor = texture2D(tSample, vUv); }',
      blending: THREE.CustomBlending, blendSrc: THREE.ConstantAlphaFactor, blendDst: THREE.OneMinusConstantAlphaFactor,
    });
    const quad = new THREE.Mesh(triangle, this.copy); quad.frustumCulled = false; this.copyScene.add(quad);
  }

  /**
   * Keeps the picture true to the view; `camera` must stand at rest. A new view
   * is drawn at once and then sharpened by one more sample a frame, so no
   * single frame carries the whole cost. `still` finishes it on the spot.
   */
  refresh(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, type: THREE.TextureDataType, still: boolean) {
    const size = renderer.getDrawingBufferSize(this.size);
    const key = `${size.x}/${size.y}/${camera.fov}/${camera.quaternion.toArray().map(v => v.toFixed(5))}/${camera.position.toArray()}`;
    if (key !== this.key) { this.key = key; this.frameView(camera, size.x, size.y, type); this.taken = 0; }
    if (this.taken >= this.samples) return;
    const { eye, sample, picture, geo } = this, u = this.mesh.material.uniforms;
    if (!eye || !sample || !picture || !geo) return;
    const target = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), autoClear = renderer.autoClear;
    const shadows = renderer.shadowMap.needsUpdate;
    try {
      renderer.setClearColor(0x000000, 0); renderer.autoClear = true;
      // The far sun never moves; its shadow is drawn with the first picture only.
      renderer.shadowMap.needsUpdate = !this.shaded; this.shaded = true;
      const view = eye.view!, x = view.offsetX, y = view.offsetY;
      if (!this.taken) {
        this.far.geo.value = u.uFine.value ? 2 : 1;
        renderer.setRenderTarget(geo); renderer.render(this.far.scene, eye);
        this.far.geo.value = 0;
      }
      const until = still ? this.samples : Math.min(this.samples, this.taken + (this.taken ? 1 : 2));
      while (this.taken < until) {
        const i = ++this.taken;
        eye.setViewOffset(view.fullWidth, view.fullHeight, x + halton(i, 2) - 0.5, y + halton(i, 3) - 0.5, view.width, view.height);
        renderer.setRenderTarget(sample); renderer.render(this.far.scene, eye);
        this.copy.uniforms.tSample.value = sample.texture; this.copy.blendAlpha = 1 / i;
        renderer.autoClear = false;
        renderer.setRenderTarget(picture); renderer.render(this.copyScene, this.flat);
        renderer.autoClear = true;
      }
      eye.setViewOffset(view.fullWidth, view.fullHeight, x, y, view.width, view.height);
    } finally {
      this.far.geo.value = 0;
      renderer.setRenderTarget(target); renderer.setClearColor(clear, alpha); renderer.autoClear = autoClear;
      renderer.shadowMap.needsUpdate = shadows;
      if (this.taken >= this.samples) { sample.dispose(); this.sample = null; }
    }
  }

  private frameView(camera: THREE.PerspectiveCamera, width: number, height: number, type: THREE.TextureDataType) {
    const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2), tanX = tanY * camera.aspect, extent = glanceExtent(tanX, tanY);
    // At rest one texel of the picture is exactly one pixel of the screen, unless that would be too large to keep.
    let marginX = Math.ceil((extent.x / tanX - 1) * width / 2) + 1, marginY = Math.ceil((extent.y / tanY - 1) * height / 2) + 1;
    const shrink = Math.min(1, LIMIT / Math.max(width + marginX * 2, height + marginY * 2), Math.sqrt(PIXELS / ((width + marginX * 2) * (height + marginY * 2))));
    const fullW = Math.round(width * shrink), fullH = Math.round(height * shrink);
    marginX = Math.ceil(marginX * shrink); marginY = Math.ceil(marginY * shrink);
    const w = fullW + marginX * 2, h = fullH + marginY * 2;
    this.release();
    const linear = { type, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter } as const;
    // Eight bits hold a dark hillside only on a gamma curve.
    const colorSpace = type === THREE.UnsignedByteType ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    this.picture = new THREE.WebGLRenderTarget(w, h, { ...linear, colorSpace, depthBuffer: false });
    this.geo = new THREE.WebGLRenderTarget(w, h, linear);
    this.sample = new THREE.WebGLRenderTarget(w, h, { ...linear, colorSpace });
    const u = this.mesh.material.uniforms;
    u.uFine.value = type === THREE.UnsignedByteType ? 0 : 1;
    u.tLand.value = this.picture.texture; u.tGeo.value = this.geo.texture;
    u.uExtent.value.set(tanX * w / fullW, tanY * h / fullH);
    camera.updateMatrixWorld();
    u.uRest.value.setFromMatrix4(camera.matrixWorld);
    this.eye = camera.clone(); this.eye.near = 8; this.eye.far = 9000;
    this.eye.setViewOffset(fullW, fullH, -marginX, -marginY, w, h);
  }

  private release() { this.picture?.dispose(); this.geo?.dispose(); this.sample?.dispose(); this.picture = this.geo = this.sample = null; }

  dispose() {
    this.release(); this.copy.dispose();
    this.mesh.geometry.dispose(); this.mesh.material.dispose();
  }
}
