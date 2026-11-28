import * as THREE from 'three';

/*
 * View-rectangle culling for the two cases where a pass can only ever show a
 * known screen rectangle: a planar mirror (MirrorCulling) and a view through
 * an opening such as a window (PortalCulling).
 *
 * Planar-mirror economy for a horizontal mirror (still water) at height
 * `level`. A planar reflection renders the whole mirrored view, yet the water
 * samples it only where the water shows on screen. Each frame, given the world
 * footprint of every surface that samples the mirror texture, this:
 *   - finds that footprint's screen rectangle, grown by `margin` (UV units) for
 *     ripple distortion, and scissors the reflection target to the matching
 *     rectangle of the mirrored image (pixels outside are never sampled);
 *   - hides, for the reflection render only, every object whose mirror image
 *     cannot reach that rectangle and every object wholly under the water.
 * Everything the water does sample is rendered exactly as before.
 *
 * The mirrored camera sees point Q where the main camera sees Q's mirror
 * image, flipped left-right (proper rotations aside, a reflection reverses
 * handedness). So the visibility test runs in the main camera's frame on
 * mirrored bounding spheres, and the scissor is the screen rectangle flipped in x.
 */

export interface MirrorCullingOptions {
  /** Height of the mirror plane (world y). */
  level: number;
  /** World points on the mirror plane that bound where it samples its texture. */
  footprint: THREE.Vector3[];
  /** World points above the plane whose own mirror images are sampled (e.g. a brook reusing the pool's texture). */
  above?: THREE.Vector3[];
  /** Extra screen margin in UV units (0..1) for distorted lookups; default 0.08. */
  margin?: number;
}

export interface MirrorCullingReport {
  hidden: number;
  tested: number;
  /** Scissor in target pixels: x, y, width, height (null: full target). */
  scissor: [number, number, number, number] | null;
}

const sphere = new THREE.Sphere();
const clip = new THREE.Vector4();
const viewProjection = new THREE.Matrix4();
const crop = new THREE.Matrix4();
const frustum = new THREE.Frustum();

const clipB = new THREE.Vector4();
const clipped: THREE.Vector4[] = [];

/**
 * NDC rectangle [x0, x1, y0, y1] bounding the convex hull of `points` for
 * `camera`, grown by `margin` (UV units) and clamped. The hull is clipped at
 * the near plane first, so a surface reaching behind the eye still bounds its
 * visible part. Null when nothing of it is in front of the eye.
 */
function screenRect(points: THREE.Vector3[], camera: THREE.Camera, margin: number): [number, number, number, number] | null {
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  // Clip-space z + w >= 0 is in front of the near plane (WebGL convention).
  const front = (v: THREE.Vector4) => v.z + v.w;
  clipped.length = 0;
  for (let i = 0; i < points.length; i++) {
    clip.set(points[i].x, points[i].y, points[i].z, 1).applyMatrix4(viewProjection);
    if (front(clip) >= 0) clipped.push(clip.clone());
    // Every edge of the point set crossing the near plane adds its crossing.
    for (let j = i + 1; j < points.length; j++) {
      clipB.set(points[j].x, points[j].y, points[j].z, 1).applyMatrix4(viewProjection);
      const a = front(clip), b = front(clipB);
      if ((a >= 0) !== (b >= 0)) clipped.push(clip.clone().lerp(clipB, a / (a - b)));
    }
  }
  if (!clipped.length) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const c of clipped) {
    const w = Math.max(c.w, 1e-6), x = c.x / w, y = c.y / w;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const m = margin * 2;
  x0 = Math.max(-1, x0 - m); x1 = Math.min(1, x1 + m); y0 = Math.max(-1, y0 - m); y1 = Math.min(1, y1 + m);
  return x1 > x0 && y1 > y0 ? [x0, x1, y0, y1] : null;
}

/** Sets `frustum` to the camera's frustum cropped to an NDC rectangle (viewProjection must be current). */
function cropFrustum([x0, x1, y0, y1]: [number, number, number, number]) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, kx = 2 / (x1 - x0), ky = 2 / (y1 - y0);
  crop.set(kx, 0, 0, -cx * kx, 0, ky, 0, -cy * ky, 0, 0, 1, 0, 0, 0, 0, 1);
  frustum.setFromProjectionMatrix(crop.multiply(viewProjection));
}

/** World bounding sphere of a renderable into `sphere`; false if it has none. */
function worldSphere(object: THREE.Object3D) {
  const instanced = object as THREE.InstancedMesh;
  if (instanced.isInstancedMesh) {
    if (!instanced.boundingSphere) instanced.computeBoundingSphere();
    sphere.copy(instanced.boundingSphere!);
  } else {
    const geometry = (object as THREE.Mesh).geometry;
    if (!geometry) return false;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    sphere.copy(geometry.boundingSphere!);
  }
  sphere.applyMatrix4(object.matrixWorld);
  return true;
}

const isRenderable = (object: THREE.Object3D) => !!((object as THREE.Mesh).isMesh || (object as THREE.Points).isPoints || (object as THREE.Line).isLine);

export class MirrorCulling {
  readonly report: MirrorCullingReport = { hidden: 0, tested: 0, scissor: null };
  private readonly points: THREE.Vector3[];
  private readonly margin: number;
  private readonly hidden: THREE.Object3D[] = [];
  private target: THREE.WebGLRenderTarget | null = null;

  constructor(private readonly options: MirrorCullingOptions) {
    const level = options.level;
    this.points = [...options.footprint, ...(options.above ?? []).map((p) => new THREE.Vector3(p.x, 2 * level - p.y, p.z))];
    this.margin = options.margin ?? 0.08;
  }

  /**
   * Hides nothing and keeps the full target when the footprint is wholly behind the eye.
   * Call right before the reflection renders (from the reflector's
   * onBeforeRender, which runs inside the main render with current camera
   * matrices). `keep` objects are never hidden. Always pair with end().
   */
  begin(scene: THREE.Object3D, camera: THREE.Camera, target: THREE.WebGLRenderTarget, keep?: (object: THREE.Object3D) => boolean, cones?: EyeCulling) {
    this.end();
    this.report.hidden = 0; this.report.tested = 0; this.report.scissor = null;
    const rect = screenRect(this.points, camera, this.margin);
    // Pieces a main-view cone test hid may still show in the mirror.
    if (!rect) { cones?.end(); return; }
    const [x0, x1, y0, y1] = rect;
    // Scissor the mirrored rectangle (x flipped) in target pixels.
    const width = target.width, height = target.height;
    const sx = Math.floor((1 - (x1 + 1) / 2) * width), ex = Math.ceil((1 - (x0 + 1) / 2) * width);
    const sy = Math.floor((y0 + 1) / 2 * height), ey = Math.ceil((y1 + 1) / 2 * height);
    target.scissor.set(sx, sy, ex - sx, ey - sy);
    target.scissorTest = true;
    this.target = target;
    this.report.scissor = [sx, sy, ex - sx, ey - sy];
    // The main camera's frustum cropped to the rectangle; mirrored spheres are tested against it.
    cropFrustum(rect);
    const level = this.options.level;
    cones?.cull(frustum, camera, true);
    scene.traverseVisible((object) => {
      if (!isRenderable(object) || object.frustumCulled === false || keep?.(object) || !worldSphere(object)) return;
      this.report.tested++;
      const under = sphere.center.y + sphere.radius < level - 0.01;
      sphere.center.y = 2 * level - sphere.center.y;
      if (under || !frustum.intersectsSphere(sphere)) { object.visible = false; this.hidden.push(object); }
    });
    this.report.hidden = this.hidden.length;
  }

  /** Restores hidden objects and the target's scissor (and the cones' pieces, when given). */
  end(cones?: EyeCulling) {
    for (const object of this.hidden) object.visible = true;
    this.hidden.length = 0;
    if (this.target) { this.target.scissorTest = false; this.target = null; }
    cones?.end();
  }
}

/** Directions from the eye a piece can occupy: an azimuth/elevation box (radians). */
interface AngleBox { a0: number; a1: number; e0: number; e1: number; all: boolean }
interface Piece { object: THREE.Object3D; view: AngleBox; mirror: AngleBox | null; under: boolean }

// Direction for azimuth a (0 looks down -z, positive toward +x) and elevation e.
const dirX = (a: number, e: number) => Math.cos(e) * Math.sin(a);
const dirZ = (a: number, e: number) => -Math.cos(e) * Math.cos(a);

/**
 * Largest dot(direction, n) over an azimuth/elevation box: the function is
 * A cos(a - phi) cos(e) + ny sin(e), so its maximum lies on a corner, on the
 * azimuth phi, or where the elevation derivative vanishes.
 */
function maxDot(n: THREE.Vector3, box: AngleBox) {
  const phi = Math.atan2(n.x, -n.z), A = Math.hypot(n.x, n.z);
  const azimuths = [box.a0, box.a1];
  for (const k of [-1, 0, 1]) { const a = phi + k * 2 * Math.PI; if (a > box.a0 && a < box.a1) azimuths.push(a); }
  let best = -Infinity;
  for (const a of azimuths) {
    const h = A * Math.cos(a - phi);
    const elevations = [box.e0, box.e1];
    const e = Math.atan2(n.y, h);
    if (e > box.e0 && e < box.e1) elevations.push(e);
    for (const el of elevations) best = Math.max(best, dirX(a, el) * n.x + Math.sin(el) * n.y + dirZ(a, el) * n.z);
  }
  return best;
}

/**
 * Direction culling for a camera that turns but never moves (a seated view).
 * Each piece's directions from the eye (vertices or instance spheres, grown
 * by angular radius) are bounded once by an azimuth/elevation box; a piece is
 * hidden exactly when the box lies wholly outside one of the pass frustum's
 * side planes (all of which pass through the eye). Pieces split by angle
 * around the eye (see chunks' `eye` option) give tight boxes where bounding
 * spheres of long, radial pieces would not cull. With `mirrorLevel`, a second
 * box bounds the pieces' mirror images below that water plane (MirrorCulling).
 *
 * Shadow maps are drawn from the same visibility flags inside render():
 * attach() gives the pieces back before the renderer draws shadows.
 */
export class EyeCulling {
  readonly report = { hidden: 0, tested: 0 };
  private pieces: Piece[] = [];
  private readonly hidden: THREE.Object3D[] = [];
  private readonly eye = new THREE.Vector3();
  private readonly roots: Array<{ root: THREE.Object3D; margin: number }> = [];

  constructor(eye: THREE.Vector3, private readonly mirrorLevel: number | null = null) { this.eye.copy(eye); }

  /** Registers every renderable under `root`; `margin` (metres) covers vertex-shader motion. */
  add(root: THREE.Object3D, margin = 0) {
    this.roots.push({ root, margin });
    this.measure(root, margin);
    return this;
  }

  /** Re-bounds every piece from a new eye (e.g. after a resize moved the seat). */
  setEye(eye: THREE.Vector3) {
    if (this.eye.distanceToSquared(eye) < 1e-6) return;
    this.end();
    this.eye.copy(eye);
    this.pieces = [];
    for (const { root, margin } of this.roots) this.measure(root, margin);
  }

  private measure(root: THREE.Object3D, margin: number) {
    root.updateMatrixWorld(true);
    root.traverse((object) => { if (isRenderable(object)) this.pieces.push(this.pieceOf(object, margin)); });
  }

  private pieceOf(object: THREE.Object3D, margin: number): Piece {
    const points: THREE.Vector3[] = [], radii: number[] = [];
    const matrix = new THREE.Matrix4(), scale = new THREE.Vector3();
    const geometry = (object as THREE.Mesh).geometry as THREE.BufferGeometry;
    const instanced = object as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) {
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const local = geometry.boundingSphere!;
      for (let i = 0; i < instanced.count; i++) {
        instanced.getMatrixAt(i, matrix);
        matrix.premultiply(object.matrixWorld);
        scale.setFromMatrixScale(matrix);
        points.push(local.center.clone().applyMatrix4(matrix));
        radii.push(local.radius * Math.max(scale.x, scale.y, scale.z) + margin);
      }
    } else {
      const position = geometry.attributes.position, index = geometry.index;
      const count = index ? index.count : position.count;
      const seen = new Uint8Array(position.count);
      for (let k = 0; k < count; k++) {
        const v = index ? index.getX(k) : k;
        if (seen[v]) continue;
        seen[v] = 1;
        points.push(new THREE.Vector3().fromBufferAttribute(position, v).applyMatrix4(object.matrixWorld));
        radii.push(margin);
      }
    }
    const level = this.mirrorLevel;
    const box = (mirror: boolean): AngleBox => {
      const d = new THREE.Vector3();
      // Azimuths are unwrapped around the first point so a piece behind the eye stays one interval.
      let reference: number | null = null;
      const out: AngleBox = { a0: Infinity, a1: -Infinity, e0: Infinity, e1: -Infinity, all: false };
      for (let i = 0; i < points.length; i++) {
        d.copy(points[i]); if (mirror) d.y = 2 * level! - d.y;
        d.sub(this.eye);
        const flat = Math.hypot(d.x, d.z), distance = Math.hypot(flat, d.y);
        if (distance <= radii[i] * 1.0001 || flat < 1e-6) { out.all = true; return out; }
        const spread = Math.asin(Math.min(1, radii[i] / distance));
        let a = Math.atan2(d.x, -d.z);
        if (reference === null) reference = a;
        a += Math.round((reference - a) / (2 * Math.PI)) * 2 * Math.PI;
        const e = Math.atan2(d.y, flat);
        // Near the poles a small sphere spans every azimuth.
        const azSpread = Math.cos(Math.abs(e) + spread) <= 1e-3 ? Math.PI : Math.asin(Math.min(1, Math.sin(spread) / Math.cos(Math.abs(e) + spread)));
        out.a0 = Math.min(out.a0, a - azSpread); out.a1 = Math.max(out.a1, a + azSpread);
        out.e0 = Math.min(out.e0, e - spread); out.e1 = Math.max(out.e1, e + spread);
      }
      if (out.a1 - out.a0 >= 2 * Math.PI) out.all = true;
      out.e0 = Math.max(out.e0, -Math.PI / 2); out.e1 = Math.min(out.e1, Math.PI / 2);
      return out;
    };
    const under = level !== null && points.every((p, i) => p.y + radii[i] < level - 0.01);
    return { object, view: box(false), mirror: level !== null ? box(true) : null, under };
  }

  /**
   * Hides registered pieces outside `view`'s side planes (planes through the
   * eye). `mirrored` tests the mirror-image boxes (and hides pieces under the
   * water). Nothing is hidden when `camera` is not at the eye.
   */
  cull(view: THREE.Frustum, camera: THREE.Camera, mirrored = false) {
    this.end();
    this.report.tested = 0;
    if (eyeOf(camera).distanceToSquared(this.eye) > 1e-6) return;
    for (const piece of this.pieces) {
      if (!piece.object.visible) continue;
      this.report.tested++;
      const box = mirrored ? piece.mirror : piece.view;
      let outside = mirrored && piece.under;
      if (!outside && box && !box.all) {
        for (let i = 0; i < 4; i++) if (maxDot(view.planes[i].normal, box) < -1e-4) { outside = true; break; }
      }
      if (outside) { piece.object.visible = false; this.hidden.push(piece.object); }
    }
    this.report.hidden = this.hidden.length;
  }

  /** Culls for the camera's own view (call where its matrices are current, e.g. scene.onBeforeRender). */
  cullView(camera: THREE.Camera) {
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewProjection);
    this.cull(frustum, camera, false);
  }

  end() {
    for (const object of this.hidden) object.visible = true;
    this.hidden.length = 0;
  }

  /**
   * Culls `scene`'s view each time it renders through `camera` (other cameras,
   * such as a mirror's, are left alone), and gives the pieces back before the
   * renderer draws shadow maps, so every caster still casts. Existing
   * scene callbacks are kept.
   */
  attach(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const before = scene.onBeforeRender, after = scene.onAfterRender;
    scene.onBeforeRender = (r, s, c, t) => { before.call(scene, r, s, c, t); if (c === camera) this.cullView(c); };
    scene.onAfterRender = (r, s, c, t) => { if (c === camera) this.end(); after.call(scene, r, s, c, t); };
    const shadowMap = renderer.shadowMap;
    if (typeof shadowMap?.render !== 'function') return this;
    let cullers = shadowCullers.get(shadowMap);
    if (!cullers) {
      shadowCullers.set(renderer.shadowMap, cullers = new Set());
      const set = cullers, draw = renderer.shadowMap.render.bind(renderer.shadowMap);
      // The view's render list is built before shadows draw, so this only affects the shadow map.
      renderer.shadowMap.render = (...args: Parameters<THREE.WebGLShadowMap['render']>) => { set.forEach((culler) => culler.end()); draw(...args); };
    }
    cullers.add(this);
    return this;
  }
}

const shadowCullers = new WeakMap<THREE.WebGLShadowMap, Set<EyeCulling>>();
const eyePoint = new THREE.Vector3();
const eyeOf = (camera: THREE.Camera) => eyePoint.setFromMatrixPosition(camera.matrixWorld);

/**
 * Culling through an opening (a window in an opaque room): everything under
 * `outside` is visible only through the opening's screen rectangle, so pieces
 * whose bounds miss that rectangle are hidden for the pass. Call begin() with
 * the pass camera (e.g. from scene.onBeforeRender, where camera matrices are
 * current) and end() after it. A camera that cannot see the whole opening in
 * front of it (e.g. a probe face looking past it) culls nothing.
 */
export class PortalCulling {
  readonly report = { hidden: 0, tested: 0 };
  private readonly hidden: THREE.Object3D[] = [];

  constructor(private readonly opening: THREE.Vector3[], private readonly outside: THREE.Object3D[], private readonly margin = 0.01) {}

  begin(camera: THREE.Camera) {
    this.end();
    this.report.hidden = 0; this.report.tested = 0;
    const rect = screenRect(this.opening, camera, this.margin);
    if (!rect) return;
    cropFrustum(rect);
    for (const root of this.outside) root.traverseVisible((object) => {
      if (!isRenderable(object) || !worldSphere(object)) return;
      this.report.tested++;
      if (!frustum.intersectsSphere(sphere)) { object.visible = false; this.hidden.push(object); }
    });
    this.report.hidden = this.hidden.length;
  }

  end() {
    for (const object of this.hidden) object.visible = true;
    this.hidden.length = 0;
  }
}
