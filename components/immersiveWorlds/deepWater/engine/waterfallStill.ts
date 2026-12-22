import * as THREE from 'three';
import { FULLSCREEN_VERTEX } from '../../shared/render/targets';

/*
 * Stone that is shaded once and seen many times.
 *
 * Nothing about the rock ever moves: not the sun, not the stone, not the seat
 * of the viewer. A drag only turns the head. So the light that reaches the eye
 * from a point of rock depends on direction alone, and every direction a drag
 * can reach is shaded once, at full quality, into a wide picture around the
 * resting view, texel on pixel. Each frame then
 *  - draws the visible stone as bare triangles that look their colour up, so
 *    edges keep their multisampling and water and leaves meet real depth;
 *  - lays the mirrored stone into the pool's reflection as one flat plate with
 *    its depth, without drawing any of its triangles.
 * The pictures are made again only when the view changes size.
 */

/** Who sees what. Layer 0 is common; the view and the pool's mirror each add their own. */
export const LAYERS = { near: 1, still: 2, view: 3, mirror: 4, shadow: 5 } as const;

/** Largest turn of the head, a little past what a drag can reach (radians). */
const TURN = { yaw: .165, pitch: .09 };

const GAP = /* glsl */ `
/** Shaded stone keeps its distance from the eye in alpha, so a silhouette can tell its two sides apart. */
#define STILL_GAP 0.03
`;

const VIEW_VERTEX = /* glsl */ `
uniform mat4 uStill;
varying vec4 vStill;
varying vec3 vRay;
void main() {
  vStill = uStill * vec4(position, 1.0);
  vRay = position - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const VIEW_FRAGMENT = /* glsl */ `
${GAP}
const float KEEN = -1.0;
uniform sampler2D tStill;
uniform bool uTurned;
varying vec4 vStill;
varying vec3 vRay;
/** A keen cubic through five bilinear reads: between texels, stone stays as crisp as on them. */
vec3 crisp(vec2 uv) {
  vec2 size = vec2(textureSize(tStill, 0)), at = uv * size, centre = floor(at - 0.5) + 0.5, f = at - centre;
  vec2 g = 1.0 - f, w0 = KEEN * f * g * g, w1 = 1.0 + f * f * ((KEEN + 2.0) * f - KEEN - 3.0), w2 = 1.0 + g * g * ((KEEN + 2.0) * g - KEEN - 3.0), w3 = KEEN * g * f * f;
  vec2 w12 = w1 + w2, t0 = (centre - 1.0) / size, t12 = (centre + w2 / w12) / size, t3 = (centre + 2.0) / size;
  vec4 sum = vec4(textureLod(tStill, vec2(t12.x, t0.y), 0.0).rgb, 1.0) * w12.x * w0.y
    + vec4(textureLod(tStill, vec2(t0.x, t12.y), 0.0).rgb, 1.0) * w0.x * w12.y
    + vec4(textureLod(tStill, t12, 0.0).rgb, 1.0) * w12.x * w12.y
    + vec4(textureLod(tStill, vec2(t3.x, t12.y), 0.0).rgb, 1.0) * w3.x * w12.y
    + vec4(textureLod(tStill, vec2(t12.x, t3.y), 0.0).rgb, 1.0) * w12.x * w3.y;
  return max(sum.rgb / sum.a, 0.0);
}
void main() {
  vec2 uv = vStill.xy / vStill.w * 0.5 + 0.5;
  float reach = length(vRay);
  vec4 stone = textureLod(tStill, uv, 0.0);
  float miss = abs(stone.a - reach);
  if (miss > STILL_GAP * reach) {
    // A multisampled edge: this pixel's own texel shows the other surface, a neighbour shows this one.
    ivec2 size = textureSize(tStill, 0), cell = ivec2(uv * vec2(size));
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 other = texelFetch(tStill, clamp(cell + ivec2(x, y), ivec2(0), size - 1), 0);
      float gap = abs(other.a - reach) + 0.0005 * reach * float(x * x + y * y);
      if (gap < miss) { miss = gap; stone = other; }
    }
  } else if (uTurned) stone.rgb = crisp(uv);
  gl_FragColor = vec4(stone.rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const PLATE_FRAGMENT = /* glsl */ `
uniform sampler2D tStill;
uniform sampler2D tStillDepth;
uniform mat4 uToStill;    // clip space of this mirror view to that of the picture
uniform mat4 uFromStill;  // and back
varying vec2 vUv;
void main() {
  vec4 at = uToStill * vec4(vUv * 2.0 - 1.0, 0.0, 1.0);
  vec2 ndc = at.xy / at.w, uv = ndc * 0.5 + 0.5;
  float depth = textureLod(tStillDepth, uv, 0.0).r;
  if (depth >= 1.0) discard;
  vec4 back = uFromStill * vec4(ndc, depth * 2.0 - 1.0, 1.0);
  gl_FragDepth = clamp(back.z / back.w * 0.5 + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(textureLod(tStill, uv, 0.0).rgb, 1.0);
}
`;

const turned = (yaw: number, pitch: number) => new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
const TURNS = [-1, 0, 1].flatMap(y => [-1, 0, 1].map(p => turned(y * TURN.yaw, p * TURN.pitch)));

/** Pixels (x0, y0, x1, y1) of a w by h view, reaching past its frame on every side a turn uncovers. */
type Reach = [number, number, number, number];

/** What part of the resting view's plane the turned views together cover. `part` is the used part of a view, in clip units. */
function reachOf(projection: THREE.Matrix4, w: number, h: number, part: (turn: THREE.Matrix4) => [number, number], mirrored: boolean): Reach {
  const sx = projection.elements[0], sy = projection.elements[5], p = new THREE.Vector3(), side = mirrored ? -1 : 1;
  const low = new THREE.Vector2(Infinity, Infinity), high = new THREE.Vector2(-Infinity, -Infinity);
  for (const turn of TURNS) {
    const [bottom, top] = part(turn);
    for (const x of [-1, 0, 1]) for (const y of [bottom, (bottom + top) / 2, top]) {
      p.set(side * x / sx, y / sy, -1).applyMatrix4(turn);
      const at = new THREE.Vector2(side * p.x / -p.z * sx, p.y / -p.z * sy);
      low.min(at); high.max(at);
    }
  }
  const pixel = (value: number, size: number) => (value * .5 + .5) * size;
  // Even borders keep the GPU's two by two blocks, and so every mip level, where the view has them.
  const down = (value: number) => Math.floor(value / 2) * 2 - 2, up = (value: number) => Math.ceil(value / 2) * 2 + 2;
  return [down(pixel(low.x, w)), down(pixel(low.y, h)), up(pixel(high.x, w)), up(pixel(high.y, h))];
}

/** Clip-space change that shows exactly `reach` of a w by h view, texel on pixel. */
const cropTo = ([x0, y0, x1, y1]: Reach, w: number, h: number) => {
  const crop = new THREE.Matrix4();
  crop.elements[0] = w / (x1 - x0); crop.elements[5] = h / (y1 - y0);
  crop.elements[12] = (w - x0 - x1) / (x1 - x0); crop.elements[13] = (h - y0 - y1) / (y1 - y0);
  return crop;
};

/** Pose and projection of the eye behind a level mirror at height `y`, as three's Reflector builds them, for the cropped part of its view. */
export function mirrorView(camera: THREE.PerspectiveCamera, y: number, crop = new THREE.Matrix4(), clipBias = .003) {
  const e = camera.matrixWorld.elements, world = new THREE.Matrix4();
  world.set(-e[0], e[4], e[8], e[12], e[1], -e[5], -e[9], 2 * y - e[13], -e[2], e[6], e[10], e[14], 0, 0, 0, 1);
  const view = world.clone().invert(), projection = crop.clone().multiply(camera.projectionMatrix), m = projection.elements;
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -y).applyMatrix4(view);
  const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
  const q = new THREE.Vector4((Math.sign(clip.x) + m[8]) / m[0], (Math.sign(clip.y) + m[9]) / m[5], -1, (1 + m[10]) / m[14]);
  clip.multiplyScalar(2 / clip.dot(q));
  m[2] = clip.x; m[6] = clip.y; m[10] = clip.z + 1 - clipBias; m[14] = clip.w;
  return { world, view, projection };
}

/** Highest point of a level rectangle inside a view, in clip units (-1..1). */
export function topOfLevel(corners: THREE.Vector3[], viewProjection: THREE.Matrix4) {
  let shape = corners.map(corner => new THREE.Vector4(corner.x, corner.y, corner.z, 1).applyMatrix4(viewProjection));
  const cut = (inside: (v: THREE.Vector4) => number) => {
    shape = shape.flatMap((a, i) => {
      const b = shape[(i + 1) % shape.length], da = inside(a), db = inside(b), kept = da >= 0 ? [a] : [];
      if (da >= 0 !== db >= 0) kept.push(a.clone().lerp(b, da / (da - db)));
      return kept;
    });
  };
  cut(v => v.w - 1e-3); cut(v => v.w - v.x); cut(v => v.w + v.x);
  return shape.length ? THREE.MathUtils.clamp(Math.max(...shape.map(v => v.y / v.w)), -1, 1) : -1;
}

/** A crowd that can be thinned to what one eye may see and set in order, nearest first. */
export interface Crowd { arrange(eye: THREE.Vector3, sees: (centre: THREE.Vector3, radius: number) => boolean): void }

export interface StillOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Where the resting view looks. */
  target: THREE.Vector3;
  /** Meshes that never move; their materials write distance from the eye in alpha. */
  meshes: THREE.Mesh[];
  lights: THREE.Light[];
  water: { y: number; corners: THREE.Vector3[]; mirror: THREE.WebGLRenderTarget };
  view: Crowd;
  mirror: Crowd;
  /** Materials that also read a still picture: `tStill`, and `uStill` from the world to its clip space. */
  readers: { view: THREE.ShaderMaterial; mirror: THREE.ShaderMaterial };
  /** Called around the mirror's own picture. */
  onMirror?(drawing: boolean): void;
  /** Called once, after the unmoving shadow is drawn. */
  onShadow(): void;
}

/** How far past the water's own edge ripples can pull a reflection (share of the view's height). */
const STIR = .05;

export class StillStone {
  /** The stone as the view draws it. */
  readonly stone: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  /** The stone as the mirror draws it. */
  readonly plate: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly eye = new THREE.PerspectiveCamera();
  private readonly positions: Float32Array;
  private readonly triangles: Uint32Array;
  private viewPicture: THREE.WebGLRenderTarget | null = null;
  private mirrorPicture: THREE.WebGLRenderTarget | null = null;
  private readonly mirrorStill = new THREE.Matrix4();
  private readonly rest = new THREE.Quaternion();
  private key = '';
  private lit = false;
  private busy = false;

  constructor(private readonly options: StillOptions) {
    const { scene, meshes, lights } = options;
    [...meshes, ...lights].forEach(object => object.layers.enable(LAYERS.still));
    meshes.forEach(mesh => mesh.layers.set(LAYERS.still));
    [this.positions, this.triangles] = gather(meshes);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.stone = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'StillStone', vertexShader: VIEW_VERTEX, fragmentShader: VIEW_FRAGMENT, uniforms: { tStill: { value: null }, uStill: { value: new THREE.Matrix4() }, uTurned: { value: false } },
    }));
    this.stone.name = 'still-stone'; this.stone.layers.set(LAYERS.view);
    const screen = new THREE.BufferGeometry();
    screen.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.plate = new THREE.Mesh(screen, new THREE.ShaderMaterial({
      name: 'StillPlate', vertexShader: FULLSCREEN_VERTEX, fragmentShader: PLATE_FRAGMENT, depthFunc: THREE.AlwaysDepth, toneMapped: false,
      uniforms: { tStill: { value: null }, tStillDepth: { value: null }, uToStill: { value: new THREE.Matrix4() }, uFromStill: { value: new THREE.Matrix4() } },
    }));
    this.plate.name = 'still-plate'; this.plate.layers.set(LAYERS.mirror);
    for (const mesh of [this.stone, this.plate]) { mesh.frustumCulled = false; mesh.raycast = () => {}; scene.add(mesh); }
    this.eye.matrixAutoUpdate = false; this.eye.matrixWorldAutoUpdate = false; this.eye.layers.set(LAYERS.still);
  }

  /** True while this object draws its own pictures. */
  get drawing() { return this.busy; }

  /** Brings the pictures up to date with the size of the view about to be drawn. */
  prepare(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null) {
    const { camera } = this.options, size = target ? new THREE.Vector2(target.width, target.height) : renderer.getDrawingBufferSize(new THREE.Vector2());
    const p = camera.projectionMatrix.elements, key = [size.x, size.y, p[0], p[5], ...camera.position.toArray()].join();
    if (key !== this.key) { this.key = key; this.renew(renderer, size); }
    // At rest every pixel meets its own texel; only a turned view has to read between them.
    this.stone.material.uniforms.uTurned.value = this.rest.angleTo(camera.quaternion) > 2e-5;
  }

  private renew(renderer: THREE.WebGLRenderer, size: THREE.Vector2) {
    const { camera, water } = this.options, rest = camera.clone();
    rest.lookAt(this.options.target); rest.updateMatrixWorld(true);
    this.rest.copy(rest.quaternion);

    const viewReach = reachOf(rest.projectionMatrix, size.x, size.y, () => [-1, 1], false);
    const viewCrop = cropTo(viewReach, size.x, size.y).multiply(rest.projectionMatrix), viewStill = viewCrop.clone().multiply(rest.matrixWorldInverse);
    const turnedView = new THREE.Matrix4();
    const mirrorReach = reachOf(rest.projectionMatrix, water.mirror.width, water.mirror.height, turn => {
      turnedView.copy(rest.matrixWorld).multiply(turn).invert().premultiply(rest.projectionMatrix);
      return [-1, Math.min(1, topOfLevel(water.corners, turnedView) + STIR * 2)];
    }, true);
    // Nothing behind the mirror may show; the near plane lies in the water, tilted for the cropped view.
    const flat = mirrorView(rest, water.y, cropTo(mirrorReach, water.mirror.width, water.mirror.height));
    this.mirrorStill.copy(flat.projection).multiply(flat.view);

    // Only what one of the two eyes can meet is drawn at all.
    const sides = new THREE.Frustum();
    const sees = (first: number) => (centre: THREE.Vector3, radius: number) => sides.planes.slice(0, 4).every(plane => plane.distanceToPoint(centre) > -radius) && centre.y + radius > first;
    sides.setFromProjectionMatrix(viewStill);
    this.options.view.arrange(rest.position, sees(-Infinity));
    this.stone.geometry.setIndex(new THREE.BufferAttribute(visible(this.positions, this.triangles, rest.position, viewStill, water.y), 1));
    sides.setFromProjectionMatrix(this.mirrorStill);
    this.options.mirror.arrange(new THREE.Vector3().setFromMatrixPosition(flat.world), sees(water.y));

    const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel(), autoClear = renderer.autoClear;
    this.busy = true;
    try {
      renderer.autoClear = true;
      if (!this.lit) this.drawShadow(renderer);
      this.viewPicture = this.draw(renderer, this.viewPicture, viewReach, rest.matrixWorld, viewCrop, false);
      this.options.onMirror?.(true);
      this.mirrorPicture = this.draw(renderer, this.mirrorPicture, mirrorReach, flat.world, flat.projection, true);
    } finally {
      this.options.onMirror?.(false);
      this.busy = false;
      renderer.autoClear = autoClear; renderer.setRenderTarget(previous, face, mip);
    }
    for (const { uniforms } of [this.stone.material, this.options.readers.view]) { uniforms.tStill.value = this.viewPicture.texture; uniforms.uStill.value.copy(viewStill); }
    for (const { uniforms } of [this.plate.material, this.options.readers.mirror]) { uniforms.tStill.value = this.mirrorPicture.texture; uniforms.uStill?.value.copy(this.mirrorStill); }
    this.plate.material.uniforms.tStillDepth.value = this.mirrorPicture.depthTexture;
  }

  /** Lines the plate up with the mirror's eye, and keeps the mirror to the part the water can show. */
  reflect(eye: THREE.Camera) {
    eye.layers.mask = 1 | 1 << LAYERS.near | 1 << LAYERS.mirror;
    const now = new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse), { uToStill, uFromStill } = this.plate.material.uniforms;
    uToStill.value.copy(now).invert().premultiply(this.mirrorStill);
    uFromStill.value.copy(this.mirrorStill).invert().premultiply(now);
  }

  /** Call before the mirror is drawn for `camera`. */
  frameMirror(camera: THREE.PerspectiveCamera) {
    const { corners, mirror } = this.options.water;
    const top = topOfLevel(corners, new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    mirror.scissorTest = true;
    mirror.scissor.set(0, 0, mirror.width, Math.min(mirror.height, Math.ceil((top * .5 + .5 + STIR) * mirror.height)));
  }

  private draw(renderer: THREE.WebGLRenderer, old: THREE.WebGLRenderTarget | null, [x0, y0, x1, y1]: Reach, world: THREE.Matrix4, projection: THREE.Matrix4, depth: boolean) {
    const w = x1 - x0, h = y1 - y0;
    let target = old;
    if (!target || target.width !== w || target.height !== h) {
      old?.depthTexture?.dispose(); old?.dispose();
      target = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.NoColorSpace, depthTexture: depth ? new THREE.DepthTexture(w, h, THREE.UnsignedIntType) : null });
    }
    this.eye.matrixWorld.copy(world); this.eye.matrixWorldInverse.copy(world).invert();
    this.eye.projectionMatrix.copy(projection); this.eye.projectionMatrixInverse.copy(projection).invert();
    renderer.setRenderTarget(target);
    renderer.render(this.options.scene, this.eye);
    return target;
  }

  /** The sun's shadow holds still too. It needs every caster, whichever eye sees it, and nothing else. */
  private drawShadow(renderer: THREE.WebGLRenderer) {
    const { scene } = this.options, target = new THREE.WebGLRenderTarget(1, 1), blank = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), override = scene.overrideMaterial;
    const mask = this.eye.layers.mask;
    try {
      this.eye.layers.enable(LAYERS.near); this.eye.layers.enable(LAYERS.shadow);
      this.eye.matrixWorld.identity(); this.eye.matrixWorldInverse.identity(); this.eye.updateProjectionMatrix();
      scene.overrideMaterial = blank;
      renderer.setRenderTarget(target);
      renderer.render(scene, this.eye);
      this.lit = true;
    } finally { this.eye.layers.mask = mask; scene.overrideMaterial = override; blank.dispose(); target.dispose(); }
    this.options.onShadow();
  }

  dispose() {
    for (const picture of [this.viewPicture, this.mirrorPicture]) { picture?.depthTexture?.dispose(); picture?.dispose(); }
    this.viewPicture = this.mirrorPicture = null;
  }
}

/** World positions and triangles of every mesh, instances written out. */
function gather(meshes: THREE.Mesh[]): [Float32Array, Uint32Array] {
  const parts = meshes.map(mesh => {
    mesh.updateWorldMatrix(true, false);
    const count = mesh instanceof THREE.InstancedMesh ? mesh.count : 1, position = mesh.geometry.attributes.position, index = mesh.geometry.index;
    return { mesh, count, position, corners: index ? index.count : position.count };
  });
  const positions = new Float32Array(parts.reduce((sum, { count, position }) => sum + count * position.count, 0) * 3);
  const triangles = new Uint32Array(parts.reduce((sum, { count, corners }) => sum + count * corners, 0));
  const matrix = new THREE.Matrix4(), point = new THREE.Vector3();
  let vertex = 0, corner = 0;
  for (const { mesh, count, position, corners } of parts) for (let i = 0; i < count; i++) {
    if (mesh instanceof THREE.InstancedMesh) { mesh.getMatrixAt(i, matrix); matrix.premultiply(mesh.matrixWorld); } else matrix.copy(mesh.matrixWorld);
    const index = mesh.geometry.index;
    for (let k = 0; k < corners; k++) triangles[corner++] = vertex + (index ? index.getX(k) : k);
    for (let k = 0; k < position.count; k++) point.fromBufferAttribute(position, k).applyMatrix4(matrix).toArray(positions, vertex++ * 3);
  }
  return [positions, triangles];
}

/** Triangles that face the eye, touch the wide view and are not wholly under the water, whose surface paints its own bed. */
export function visible(positions: Float32Array, triangles: Uint32Array, eye: THREE.Vector3, viewProjection: THREE.Matrix4, water: number) {
  const m = viewProjection.elements, count = positions.length / 3, outside = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13], cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    outside[i] = (cx < -cw ? 1 : 0) | (cx > cw ? 2 : 0) | (cy < -cw ? 4 : 0) | (cy > cw ? 8 : 0) | (cw < 0 ? 16 : 0) | (y < water ? 32 : 0);
  }
  const kept = new Uint32Array(triangles.length);
  let write = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t], b = triangles[t + 1], c = triangles[t + 2];
    if (outside[a] & outside[b] & outside[c]) continue;
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az;
    const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az;
    if ((uy * vz - uz * vy) * (eye.x - ax) + (uz * vx - ux * vz) * (eye.y - ay) + (ux * vy - uy * vx) * (eye.z - az) <= 0) continue;
    kept[write++] = a; kept[write++] = b; kept[write++] = c;
  }
  return kept.slice(0, write);
}
