import * as THREE from 'three';

/*
 * Partial refreshes of a directional light's shadow map, for scenes where a
 * few small casters move and everything else stands still (a bell, a chime,
 * an owl's head).
 *
 * A whole redraw draws the still casters first, keeps a copy of their depth
 * around the moving casters (the envelope: where they are, grown by a margin)
 * in a small depth-only cache, then draws the moving casters on top. A
 * partial refresh then touches only the map texels under the moving casters,
 * where they are now and wherever they were drawn since: it restores the
 * still casters' depth there from the cache (a framebuffer blit) and draws
 * just the moving casters that reach it, scissored to that rectangle. Depth
 * testing keeps the nearer of the two, so the map equals a whole redraw at the
 * same moment, at the cost of the moving casters alone.
 *
 * Each root in `moving` is tracked on its own, so a refresh can cover just
 * some of them (refresh([bell])). full() redraws the whole map (first frame,
 * a moved light, a layout change); so does a refresh whose rectangle leaves
 * the envelope. Casters that move but are left out of `moving` keep the
 * shadow of their pose at the last whole redraw.
 */

export interface ShadowRegionsReport {
  full: number;
  partial: number;
  /** Texel rectangle of the last partial redraw: x, y, width, height. */
  rect: [number, number, number, number] | null;
  /** Texel rectangle kept in the cache: x, y, width, height. */
  envelope: [number, number, number, number] | null;
  /** Casters drawn and left out by the last redraw pass. */
  drawn: number;
  skipped: number;
}

/** Texels: x0, y0, x1, y1. */
type Rect = [number, number, number, number];

const sphere = new THREE.Sphere();
const centre = new THREE.Vector3();
const isRenderable = (object: THREE.Object3D) => !!((object as THREE.Mesh).isMesh || (object as THREE.Points).isPoints || (object as THREE.Line).isLine);
const union = (a: Rect | null, b: Rect | null): Rect | null => a && b ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : a ?? b;
const overlaps = (a: Rect, b: Rect) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const inside = (a: Rect, b: Rect) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];

type ShadowRender = THREE.WebGLShadowMap['render'];

export class ShadowRegions {
  readonly report: ShadowRegionsReport = { full: 0, partial: 0, rect: null, envelope: null, drawn: 0, skipped: 0 };
  private mode: 'full' | 'partial' | null = 'full';
  /** Roots the pending partial refresh covers. */
  private pending = new Set<THREE.Object3D>();
  /** Per root: every place its casters were drawn since its own last refresh. */
  private readonly dirty = new Map<THREE.Object3D, Rect | null>();
  /** Still casters' depth inside `envelope`, at cache texel (0, 0). */
  private cache: THREE.WebGLRenderTarget | null = null;
  private envelope: Rect | null = null;
  private readonly off: THREE.Object3D[] = [];

  /**
   * Takes over `light`'s shadow updates (shadow.autoUpdate becomes false).
   * `moving` are the roots of every caster that may move; `margin` (texels)
   * pads each rectangle and `reach` (texels) grows the cached envelope.
   */
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Object3D, private readonly light: THREE.DirectionalLight, private readonly moving: THREE.Object3D[], private readonly margin = 2, private readonly reach = 48) {
    light.shadow.autoUpdate = false;
    light.shadow.needsUpdate = true;
    const shadowMap = renderer.shadowMap;
    if (typeof shadowMap?.render !== 'function') return;
    const draw: ShadowRender = shadowMap.render.bind(shadowMap);
    shadowMap.render = (lights, scene, camera) => {
      // Mirror passes turn shadow updates off; only a pass that redraws this light counts.
      const redraws = shadowMap.enabled && (shadowMap.autoUpdate || shadowMap.needsUpdate) && light.shadow.needsUpdate && lights.includes(light);
      if (!redraws) return draw(lights, scene, camera);
      this.redraw(() => draw(lights, scene, camera));
    };
  }

  /** The next shadow pass redraws the whole map. */
  full() { this.mode = 'full'; this.light.shadow.needsUpdate = true; }

  /**
   * The next shadow pass redraws the map under `roots` (default: every moving
   * root), unless a whole redraw is pending (full(), or shadow.needsUpdate set
   * directly). Calls before that pass add up.
   */
  refresh(roots: THREE.Object3D[] = this.moving) {
    if (this.mode === null && this.light.shadow.needsUpdate) this.mode = 'full';
    if (this.mode !== 'full') { this.mode = 'partial'; for (const root of roots) this.pending.add(root); }
    this.light.shadow.needsUpdate = true;
  }

  dispose() { this.cache?.dispose(); this.cache = null; }

  /** Texel rectangle of `object`'s world bounds in the map, or null without bounds. */
  private rectOf(object: THREE.Object3D, width: number, height: number): Rect | null {
    const instanced = object as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) {
      if (!instanced.boundingSphere) instanced.computeBoundingSphere();
      sphere.copy(instanced.boundingSphere!);
    } else {
      const geometry = (object as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (!geometry?.attributes?.position) return null;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      sphere.copy(geometry.boundingSphere!);
    }
    sphere.applyMatrix4(object.matrixWorld);
    const camera = this.light.shadow.camera;
    centre.copy(sphere.center).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
    const p = camera.projectionMatrix.elements;
    const rx = sphere.radius * Math.abs(p[0]), ry = sphere.radius * Math.abs(p[5]);
    return [
      Math.floor((centre.x - rx + 1) / 2 * width) - this.margin, Math.floor((centre.y - ry + 1) / 2 * height) - this.margin,
      Math.ceil((centre.x + rx + 1) / 2 * width) + this.margin, Math.ceil((centre.y + ry + 1) / 2 * height) + this.margin,
    ];
  }

  /** Casters under each moving root, and their union rectangle per root now. */
  private movingNow(width: number, height: number) {
    const casters = new Set<THREE.Object3D>();
    const rects = new Map<THREE.Object3D, Rect | null>();
    for (const root of this.moving) {
      let rect: Rect | null = null;
      root.traverse((object) => {
        if (!isRenderable(object) || !object.castShadow) return;
        casters.add(object);
        rect = union(rect, this.rectOf(object, width, height));
      });
      rects.set(root, rect);
    }
    return { casters, rects };
  }

  /** Every caster of the scene for which `draw` is false sits the next pass out. */
  private only(draw: (object: THREE.Object3D) => boolean) {
    let drawn = 0;
    this.scene.traverse((object) => {
      if (!object.castShadow || !isRenderable(object)) return;
      if (draw(object)) { drawn++; return; }
      object.castShadow = false; this.off.push(object);
    });
    this.report.drawn = drawn; this.report.skipped = this.off.length;
  }

  private restore() {
    for (const object of this.off) object.castShadow = true;
    this.off.length = 0;
  }

  /** Depth blit between two render targets' framebuffers (same depth format), no scaling. */
  private blit(from: THREE.WebGLRenderTarget, rect: Rect, to: THREE.WebGLRenderTarget, x: number, y: number) {
    const renderer = this.renderer, gl = renderer.getContext() as WebGL2RenderingContext, state = renderer.state;
    const framebuffer = (target: THREE.WebGLRenderTarget) => (renderer.properties.get(target) as { __webglFramebuffer?: WebGLFramebuffer }).__webglFramebuffer ?? null;
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer(from));
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer(to));
    gl.blitFramebuffer(rect[0], rect[1], rect[2], rect[3], x, y, x + rect[2] - rect[0], y + rect[3] - rect[1], gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }

  /** Makes sure three has allocated `target`'s framebuffer, keeping the current target. */
  private allocate(target: THREE.WebGLRenderTarget) {
    const renderer = this.renderer;
    if ((renderer.properties.get(target) as { __webglFramebuffer?: WebGLFramebuffer }).__webglFramebuffer) return;
    const current = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    renderer.setRenderTarget(target);
    renderer.setRenderTarget(current, face, mip);
  }

  /** Runs `draw` (three's shadow pass) with three's clear of `map` replaced by `instead`. */
  private withClear(map: THREE.RenderTarget, instead: () => void, draw: () => void) {
    const renderer = this.renderer, clear = renderer.clear;
    renderer.clear = function (this: THREE.WebGLRenderer, ...args: Parameters<THREE.WebGLRenderer['clear']>) {
      if (renderer.getRenderTarget() === map) instead(); else clear.apply(renderer, args);
    };
    try { draw(); } finally { renderer.clear = clear; }
  }

  private redraw(draw: () => void) {
    const shadow = this.light.shadow, renderer = this.renderer;
    shadow.camera.updateProjectionMatrix();
    shadow.updateMatrices(this.light);
    const width = shadow.mapSize.x, height = shadow.mapSize.y;
    const { casters, rects } = this.movingNow(width, height);
    const roots = this.pending;
    let partial = this.mode === 'partial' && !!shadow.map && !!this.cache && !!this.envelope;
    this.mode = null; this.pending = new Set();
    let rect: Rect | null = null;
    if (partial) {
      for (const root of roots) rect = union(rect, union(rects.get(root) ?? null, this.dirty.get(root) ?? null));
      // A moving caster that left the cached envelope needs a whole redraw.
      partial = !rect || inside(rect, this.envelope!);
    }
    try {
      if (!partial) this.wholePass(draw, casters, rects, width, height);
      else this.partialPass(draw, casters, rects, roots, rect, width, height);
    } finally {
      this.restore();
      // Leave three's binding where its own pass left it.
      renderer.setRenderTarget(renderer.getRenderTarget(), renderer.getActiveCubeFace(), renderer.getActiveMipmapLevel());
    }
  }

  private wholePass(draw: () => void, casters: Set<THREE.Object3D>, rects: Map<THREE.Object3D, Rect | null>, width: number, height: number) {
    const shadow = this.light.shadow, renderer = this.renderer;
    // 1. The still casters alone (three allocates the map on its first pass).
    this.only((object) => !casters.has(object));
    draw();
    this.restore();
    const map = shadow.map as THREE.WebGLRenderTarget;
    // 2. Their depth around the moving casters, into the cache.
    let envelope: Rect | null = null;
    for (const rect of rects.values()) envelope = union(envelope, rect);
    this.envelope = envelope && [Math.max(0, envelope[0] - this.reach), Math.max(0, envelope[1] - this.reach), Math.min(width, envelope[2] + this.reach), Math.min(height, envelope[3] + this.reach)];
    const e = this.envelope;
    if (e && e[2] > e[0] && e[3] > e[1] && map?.depthTexture) {
      const w = e[2] - e[0], h = e[3] - e[1];
      if (!this.cache || this.cache.depthTexture?.type !== map.depthTexture.type) {
        this.cache?.dispose();
        const depth = new THREE.DepthTexture(w, h, map.depthTexture.type);
        depth.format = THREE.DepthFormat;
        this.cache = new THREE.WebGLRenderTarget(w, h, { depthTexture: depth });
      } else if (this.cache.width !== w || this.cache.height !== h) this.cache.setSize(w, h);
      this.allocate(this.cache); this.allocate(map);
      renderer.state.setScissorTest(false);
      this.blit(map, e, this.cache, 0, 0);
      this.report.envelope = [e[0], e[1], w, h];
    } else { this.envelope = null; this.report.envelope = null; }
    // 3. The moving casters on top of the still ones' depth.
    if (casters.size) {
      this.only((object) => casters.has(object));
      shadow.needsUpdate = true;
      // Three's first pass cleared the renderer-wide request a non-automatic shadow map needs.
      if (!renderer.shadowMap.autoUpdate) renderer.shadowMap.needsUpdate = true;
      this.withClear(map, () => {}, draw);
      shadow.needsUpdate = false;
    }
    for (const root of this.moving) this.dirty.set(root, rects.get(root) ?? null);
    this.report.full++;
  }

  private partialPass(draw: () => void, casters: Set<THREE.Object3D>, rects: Map<THREE.Object3D, Rect | null>, roots: Set<THREE.Object3D>, rect: Rect | null, width: number, height: number) {
    const map = this.light.shadow.map as THREE.WebGLRenderTarget, e = this.envelope!, cache = this.cache!;
    const x0 = Math.max(0, rect ? rect[0] : 0), y0 = Math.max(0, rect ? rect[1] : 0);
    const x1 = Math.min(width, rect ? rect[2] : 0), y1 = Math.min(height, rect ? rect[3] : 0);
    const scissor: Rect = [x0, y0, Math.max(x0, x1), Math.max(y0, y1)];
    const empty = scissor[2] <= x0 || scissor[3] <= y0;
    this.report.partial++; this.report.rect = [x0, y0, scissor[2] - x0, scissor[3] - y0];
    if (empty) { this.light.shadow.needsUpdate = false; return; }
    // Moving casters that reach the rectangle, at their pose now.
    this.only((object) => {
      if (!casters.has(object)) return false;
      const r = this.rectOf(object, width, height);
      return !r || overlaps(r, scissor);
    });
    map.scissor.set(x0, y0, scissor[2] - x0, scissor[3] - y0);
    map.scissorTest = true;
    try {
      // Instead of clearing: the still casters' depth back from the cache (leaves the map bound).
      this.withClear(map, () => this.blit(cache, [x0 - e[0], y0 - e[1], scissor[2] - e[0], scissor[3] - e[1]], map, x0, y0), draw);
    } finally { map.scissorTest = false; }
    // Refreshed roots now sit where they are; others drawn inside the rectangle left their current pose there too.
    for (const root of this.moving) {
      const current = rects.get(root) ?? null;
      if (roots.has(root)) this.dirty.set(root, current);
      else if (current && overlaps(current, scissor)) this.dirty.set(root, union(this.dirty.get(root) ?? null, current));
    }
  }
}
