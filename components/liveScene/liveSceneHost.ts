export type LiveSceneStatus = 'loading' | 'ready' | 'failed';

export interface LiveSceneHolder {
  /** Element the shared canvas is placed into while this holder is on top. */
  mount: HTMLElement;
  running: boolean;
  onStatus: (status: LiveSceneStatus) => void;
}

/** What a real-time scene engine offers its host. */
export interface LiveSceneEngine {
  init(): Promise<void>;
  setSize(width: number, height: number, devicePixelRatio: number): void;
  renderFrame(dt: number): void;
  start(): void;
  stop(): void;
  dispose(): void;
  /** Optional read-only evidence, sampled only after dispose() returns. */
  diagnostics?(): unknown;
  /** Turn the view slightly for a drag of `dx`, `dy` shorter sides of the view (scenes that can look around). */
  drag?(dx: number, dy: number): void;
  /** Ease the view back once the drag ends. */
  releaseDrag?(): void;
  /**
   * Optional warm-up between init() and the first visible frame: compile every
   * program the scene draws (KHR_parallel_shader_compile where available) and
   * upload its textures, yielding to the page instead of freezing it. Engines
   * that offer it are revealed only after warmed frames have been presented.
   */
  prepare?(): Promise<void>;
}

export interface LiveSceneHostOptions<E extends LiveSceneEngine> {
  /** Class given to the shared canvas (styles fade it in once ready). */
  canvasClass: string;
  /** Idle retention after the last view closes. New worlds can use 0 to release GPU resources immediately. */
  disposeDelayMs?: number;
  isSupported(): boolean;
  create(canvas: HTMLCanvasElement, onContextLost: () => void): E;
}

/** User-timing marks for load measurement (scripts/measure-world-load.mjs). */
const mark = (name: string) => { try { performance.mark(`live-scene:${name}`); } catch { /* timing is optional */ } };

/**
 * Run `task` once the browser has had a frame to paint (a poster over the
 * view, a status change). Without animation frames (tests, non-browser
 * hosts) it runs at once, which keeps the original synchronous lifecycle.
 */
const afterPaint = (task: () => void) => {
  const frame = typeof window !== 'undefined' ? window.requestAnimationFrame : undefined;
  if (typeof frame !== 'function') { task(); return; }
  frame.call(window, () => window.setTimeout(task, 0));
};
const painted = () => new Promise<void>((resolve) => afterPaint(resolve));

/**
 * Resolve once the GPU has finished what the scene has drawn so far: a WebGL2
 * fence on the engine's own context, polled between tasks. A first frame can
 * take the GPU a long time; drawing the next one on top of it only makes the
 * page wait for the command queue. No context (tests, other kinds): at once.
 */
async function gpuIdle(canvas: HTMLCanvasElement | null, alive: () => boolean, limitMs = 20_000) {
  let gl: WebGL2RenderingContext | null = null;
  try { gl = canvas?.getContext('webgl2') as WebGL2RenderingContext | null; } catch { return; }
  if (!gl || typeof gl.fenceSync !== 'function' || gl.isContextLost()) return;
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) return;
  gl.flush();
  const started = performance.now();
  try {
    while (alive() && !gl.isContextLost() && performance.now() - started < limitMs) {
      if (gl.clientWaitSync(sync, 0, 0) !== gl.TIMEOUT_EXPIRED) return;
      await new Promise((resolve) => window.setTimeout(resolve, 16));
    }
  } finally {
    if (!gl.isContextLost()) gl.deleteSync(sync);
  }
}

/**
 * Keep a canvas out of the page's paint until `restore` is called. A software
 * compositor (no GPU compositing: SwiftShader, blocklisted drivers) reads a
 * WebGL canvas back at the first paint after a draw, and that readback waits
 * for the GPU to finish the frame: a first frame that takes the GPU seconds
 * would freeze the page for as long. A hidden canvas is not painted, so the
 * page stays free while a fence is polled; shown afterwards, the finished
 * frame is read back at once. Layout and the drawing buffer are untouched.
 */
function concealed(canvas: HTMLCanvasElement | null) {
  const style = canvas?.style;
  if (!style) return () => {};
  const previous = style.visibility;
  style.visibility = 'hidden';
  return () => { style.visibility = previous; };
}

/** Bubbling event each view's mount receives with every status change, so a
 * surrounding slot can reveal or replace the scene without knowing its views.
 * detail: { status, presented }. A warmed world is ready (usable, its canvas
 * shown under any cover) as soon as its first frame is drawn, and is sent
 * ready again with presented: true once the GPU has finished that frame and
 * it has reached the screen: the moment to reveal it. */
export const LIVE_SCENE_STATUS_EVENT = 'livescene:status';

/** How long a concealed first frame may keep the GPU busy before it is shown
 * regardless. A software GPU can take minutes over a first frame at a large
 * size (it compiles every pipeline on first use); a real one, milliseconds. */
const CONCEALED_LIMIT_MS = 300_000;

/** A warmed world holds its first frame this long after it is presented, so
 * a cover over it dissolves into a still picture on an otherwise idle GPU. */
const REVEAL_HOLD_MS = 700;

interface HostDisposalEvidence {
  attempts: number;
  returned: number;
  phase: 'attempting' | 'returned' | 'threw';
  attemptedAtMs: number;
  returnedAtMs?: number;
  threwAtMs?: number;
  diagnosticsStatus: 'absent' | 'captured' | 'failed';
  diagnostics?: unknown;
  error?: true;
  diagnosticsError?: true;
}

/*
 * One WebGL engine for every view of a scene. The session player and the
 * fullscreen view both show it; the canvas simply moves to whichever view is
 * on top, so entering fullscreen never compiles shaders or holds two GPU
 * contexts. The engine is kept briefly after the last view closes so a quick
 * return is instant.
 */
export class LiveSceneHost<E extends LiveSceneEngine> {
  private holders: LiveSceneHolder[] = [];
  protected engine: E | null = null;
  private canvas: HTMLCanvasElement | null = null;
  protected status: LiveSceneStatus = 'loading';
  private unsupported = false;
  private disposeTimer = 0;
  private holdTimer = 0;
  /** Drawing nothing new: a warmed first frame waiting to be presented and revealed. */
  private holding = false;
  private presented = false;
  private observer: ResizeObserver | null = null;
  private observed: HTMLElement | null = null;
  private disposalEvidence = new WeakMap<E, HostDisposalEvidence>();

  constructor(private readonly options: LiveSceneHostOptions<E>) {}

  acquire(holder: LiveSceneHolder) {
    window.clearTimeout(this.disposeTimer);
    this.holders.push(holder);
    this.ensureEngine();
    this.attachTop();
    this.notify(holder, this.status);
    return () => this.release(holder);
  }

  setRunning(holder: LiveSceneHolder, running: boolean) {
    holder.running = running;
    if (this.top === holder) this.applyRunning();
  }

  protected get top(): LiveSceneHolder | undefined {
    return this.holders[this.holders.length - 1];
  }

  /** Called with each new engine before it initialises, to apply stored settings. */
  protected configure(_engine: E) {}

  /** Turn the view a little while the view on top is dragged. */
  drag(holder: LiveSceneHolder, dx: number, dy: number) {
    if (this.top === holder) this.engine?.drag?.(dx, dy);
  }

  releaseDrag(holder: LiveSceneHolder) {
    if (this.top === holder) this.engine?.releaseDrag?.();
  }

  private release(holder: LiveSceneHolder) {
    this.holders = this.holders.filter((item) => item !== holder);
    if (this.holders.length) {
      this.attachTop();
      return;
    }
    this.engine?.stop();
    this.observe(null);
    this.canvas?.remove();
    const delay = this.options.disposeDelayMs ?? 5000;
    if (delay <= 0) this.teardown();
    else this.disposeTimer = window.setTimeout(() => this.teardown(), delay);
  }

  private setStatus(status: LiveSceneStatus) {
    this.status = status;
    for (const holder of this.holders) this.notify(holder, status);
  }

  private notify(holder: LiveSceneHolder, status: LiveSceneStatus) {
    holder.onStatus(status);
    this.announce(holder, status);
  }

  private announce(holder: LiveSceneHolder, status: LiveSceneStatus) {
    try {
      const detail = { status, presented: status === 'ready' ? this.presented : undefined };
      holder.mount.dispatchEvent?.(new CustomEvent(LIVE_SCENE_STATUS_EVENT, { bubbles: true, detail }));
    } catch { /* observation cannot alter the lifecycle */ }
  }

  private ensureEngine() {
    // A canvas exists from the moment an engine is being started until teardown.
    if (this.engine || this.canvas || this.unsupported) return;
    if (!this.options.isSupported()) {
      this.unsupported = true;
      this.setStatus('failed');
      return;
    }
    mark('acquire');
    const canvas = document.createElement('canvas');
    canvas.className = this.options.canvasClass;
    canvas.setAttribute('aria-hidden', 'true');
    this.canvas = canvas;
    // Let the view (and any poster over it) paint before the context and the
    // scene are built: creation and init() can hold the main thread.
    afterPaint(() => {
      if (this.canvas !== canvas || this.engine) return;
      // Every view closed while waiting: start again on the next acquire.
      if (!this.holders.length) { this.canvas = null; return; }
      this.createEngine(canvas);
    });
  }

  private createEngine(canvas: HTMLCanvasElement) {
    let engine: E;
    try {
      engine = this.options.create(canvas, () => {
        // A disposed engine can report context loss after its replacement
        // has mounted. Only the canvas from this creation owns the failure.
        if (this.canvas === canvas) this.fail();
      });
    } catch {
      if (this.canvas === canvas) this.fail();
      return;
    }
    // Context loss may be reported synchronously inside create(), before
    // the host can store the new engine. Do not revive that failed instance.
    if (this.canvas !== canvas) {
      this.disposeEngine(engine, canvas);
      return;
    }
    this.engine = engine;
    mark('created');
    try {
      this.setStatus('loading');
      this.configure(engine);
      this.resize();
    } catch {
      if (this.engine === engine) this.fail();
      return;
    }
    afterPaint(() => { if (this.engine === engine) this.initEngine(engine); });
  }

  private initEngine(engine: E) {
    try {
      engine.init().then(() => {
        if (this.engine !== engine) return;
        mark('init');
        if (typeof engine.prepare === 'function' && typeof window.requestAnimationFrame === 'function') return this.warm(engine);
        engine.renderFrame(0);
        // A first draw/fence failure may synchronously tear down this engine.
        if (this.engine !== engine) return;
        mark('first-frame');
        this.becomeReady();
      }).catch(() => {
        if (this.engine === engine) this.fail();
      });
    } catch {
      if (this.engine === engine) this.fail();
    }
  }

  /** Compile without blocking and draw the first frame while still covered;
   * announce it presented once the GPU has finished it and it reached the screen. */
  private async warm(engine: E) {
    try { await engine.prepare!(); }
    catch { /* not fatal: the first frame compiles whatever is missing */ }
    if (this.engine !== engine) return;
    mark('prepared');
    // One warmed frame, held until it is presented and revealed. The canvas,
    // under the view's cover meanwhile, stays out of the paint until the GPU
    // has finished that frame (and anything an engine draws on its own next
    // animation frame): a software compositor would otherwise read it back at
    // the next paint and freeze the page for as long as the GPU takes. The
    // world is ready (usable, its frame on the canvas) once it is shown, and
    // presented after the compositor has had a frame to take it. A second
    // draw would only queue more GPU work behind the first: measured on a
    // software GPU it doubled the time to the reveal and blocked the page.
    const alive = () => this.engine === engine;
    const canvas = this.canvas;
    const restore = concealed(canvas);
    try {
      this.holding = true;
      engine.renderFrame(0);
      if (!alive()) return;
      mark('first-frame');
      await gpuIdle(canvas, alive, CONCEALED_LIMIT_MS);
      if (!alive()) return;
      await painted();
      if (!alive()) return;
      await gpuIdle(canvas, alive, CONCEALED_LIMIT_MS);
      if (!alive()) return;
    } finally { restore(); }
    this.becomeReady();
    await painted();
    if (!alive()) return;
    await gpuIdle(canvas, alive);
    if (!alive()) return;
    this.presented = true;
    mark('presented');
    for (const holder of this.holders) this.announce(holder, 'ready');
    this.holdTimer = window.setTimeout(() => {
      this.holdTimer = 0;
      this.holding = false;
      this.applyRunning();
    }, REVEAL_HOLD_MS);
  }

  private becomeReady() {
    if (!this.holding) this.presented = true;
    this.setStatus('ready');
    mark('ready');
    this.applyRunning();
  }

  private attachTop() {
    const top = this.top;
    if (!top || !this.canvas) return;
    // A drag belongs to the view it started in.
    this.engine?.releaseDrag?.();
    if (this.canvas.parentElement !== top.mount) top.mount.appendChild(this.canvas);
    this.observe(top.mount);
    this.resize();
    this.applyRunning();
  }

  private observe(element: HTMLElement | null) {
    if (this.observed === element) return;
    this.observer?.disconnect();
    this.observed = element;
    if (!element) return;
    this.observer ??= new ResizeObserver(() => this.resize());
    this.observer.observe(element);
  }

  private resize() {
    const mount = this.top?.mount;
    if (!mount || !this.engine) return;
    const width = mount.clientWidth || window.innerWidth;
    const height = mount.clientHeight || window.innerHeight;
    this.engine.setSize(width, height, window.devicePixelRatio || 1);
    // A resized canvas is cleared; show the current frame even while paused
    // (or while a warmed first frame is held, ready or not yet).
    if (this.holding || (this.status === 'ready' && !this.top?.running)) this.engine.renderFrame(0);
  }

  private applyRunning() {
    if (!this.engine || this.status !== 'ready') return;
    if (this.top?.running && !this.holding) this.engine.start();
    else this.engine.stop();
  }

  private fail() {
    this.teardown();
    this.setStatus('failed');
  }

  private disposeEngine(engine: E, canvas: HTMLCanvasElement | null) {
    const evidence: HostDisposalEvidence = this.disposalEvidence.get(engine) ?? {
      attempts: 0, returned: 0, phase: 'attempting',
      attemptedAtMs: 0, diagnosticsStatus: 'absent',
    };
    this.disposalEvidence.set(engine, evidence);
    const publish = () => {
      try {
        // A string snapshot stays valid on a retained, detached canvas. Never
        // expose a live diagnostics object or let observation block disposal.
        if (canvas) canvas.dataset.liveSceneDisposal = JSON.stringify(evidence);
      } catch { /* observation cannot alter the lifecycle */ }
    };
    evidence.attempts++;
    evidence.attemptedAtMs = performance.now();
    evidence.phase = 'attempting';
    evidence.diagnosticsStatus = 'absent';
    delete evidence.diagnostics;
    delete evidence.error;
    delete evidence.diagnosticsError;
    publish();
    try { engine.dispose(); }
    catch (error) {
      evidence.phase = 'threw';
      evidence.error = true;
      evidence.threwAtMs = performance.now();
      publish();
      throw error;
    }
    evidence.returned++;
    evidence.returnedAtMs = performance.now();
    evidence.phase = 'returned';
    publish();
    try {
      const diagnostics = engine.diagnostics;
      if (typeof diagnostics === 'function') {
        const serialized = JSON.stringify(diagnostics.call(engine));
        if (typeof serialized !== 'string') throw new Error('Diagnostics are not JSON data');
        evidence.diagnostics = JSON.parse(serialized);
        evidence.diagnosticsStatus = 'captured';
      }
    } catch { evidence.diagnosticsStatus = 'failed'; evidence.diagnosticsError = true; }
    publish();
  }

  private teardown() {
    window.clearTimeout(this.disposeTimer);
    if (this.holdTimer) window.clearTimeout(this.holdTimer);
    this.holdTimer = 0;
    this.holding = false;
    this.presented = false;
    this.observe(null);
    const engine = this.engine;
    const canvas = this.canvas;
    this.engine = null;
    this.canvas = null;
    canvas?.remove();
    // Clear ownership first: dispose() can itself report context loss.
    if (engine) this.disposeEngine(engine, canvas);
    if (this.status !== 'failed') this.status = 'loading';
  }
}
