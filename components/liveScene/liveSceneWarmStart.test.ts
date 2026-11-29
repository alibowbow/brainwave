import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveSceneHost, LIVE_SCENE_STATUS_EVENT, type LiveSceneEngine, type LiveSceneHolder } from './liveSceneHost';

/* In a browser the host lets the page paint before building a scene, and an
 * engine with prepare() is revealed only after warmed frames. */

class TestCanvas {
  className = '';
  dataset: Record<string, string> = {};
  style = { visibility: '' };
  /** A WebGL2 fence whose GPU work completes when `gpuDone` is set. */
  gpuDone = true;
  getContext() {
    const canvas = this;
    return {
      SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, ALREADY_SIGNALED: 3,
      fenceSync: () => ({}), flush() {}, deleteSync() {}, isContextLost: () => false,
      clientWaitSync() { return canvas.gpuDone ? 3 : 2; },
    };
  }
  parentElement: TestMount | null = null;
  setAttribute = vi.fn();
  remove() { this.parentElement = null; }
}

class TestMount {
  clientWidth = 640;
  clientHeight = 480;
  events: string[] = [];
  appendChild(canvas: TestCanvas) { canvas.parentElement = this; }
  dispatchEvent(event: CustomEvent<{ status: string; presented?: boolean }>) {
    this.events.push(`${event.detail.status}${event.detail.presented === undefined ? '' : `/${event.detail.presented ? 'presented' : 'drawn'}`}`);
    return event.type === LIVE_SCENE_STATUS_EVENT;
  }
}

class TestEngine implements LiveSceneEngine {
  order: string[] = [];
  resolvePrepare!: () => void;
  init = vi.fn(async () => { this.order.push('init'); });
  prepare?: () => Promise<void> = vi.fn(() => new Promise<void>((resolve) => { this.order.push('prepare'); this.resolvePrepare = resolve; }));
  setSize = vi.fn();
  renderFrame = vi.fn(() => { this.order.push('frame'); });
  start = vi.fn();
  stop = vi.fn();
  dispose = vi.fn();
}

const holder = (running = true) => {
  const mount = new TestMount();
  const value: LiveSceneHolder = { mount: mount as unknown as HTMLElement, running, onStatus: vi.fn() };
  return { mount, holder: value };
};

const setup = (configure?: (engine: TestEngine) => void) => {
  const engines: TestEngine[] = [];
  const create = vi.fn(() => {
    const engine = new TestEngine();
    configure?.(engine);
    engines.push(engine);
    return engine;
  });
  return { host: new LiveSceneHost({ canvasClass: 'scene-canvas', disposeDelayMs: 0, isSupported: () => true, create }), engines, create };
};

/** One browser frame: the animation callback, then the task queued after paint
 * (fake timers run a zero-delay timer added during a tick 1 ms later). */
const frame = () => vi.advanceTimersByTimeAsync(17);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16),
  });
  vi.stubGlobal('document', { createElement: () => new TestCanvas() });
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('warm start in a browser', () => {
  it('paints before creating and initializing, prepares, is ready once its first frame is finished and presented once that is on screen', async () => {
    const { host, engines, create } = setup();
    const view = holder();
    host.acquire(view.holder);
    expect(create).not.toHaveBeenCalled();
    expect(view.holder.onStatus).toHaveBeenLastCalledWith('loading');
    await frame();
    expect(create).toHaveBeenCalledOnce();
    expect(engines[0].init).not.toHaveBeenCalled();
    await frame();
    expect(engines[0].order).toEqual(['init', 'prepare']);
    engines[0].resolvePrepare();
    await vi.advanceTimersByTimeAsync(0);
    expect(engines[0].order).toEqual(['init', 'prepare', 'frame']);
    // Drawn, but held out of sight until the GPU has finished it.
    expect(view.holder.onStatus).toHaveBeenLastCalledWith('loading');
    await frame();
    expect(view.holder.onStatus).toHaveBeenLastCalledWith('ready');
    expect(view.mount.events).toEqual(['loading', 'loading', 'ready/drawn']);
    await frame();
    expect(engines[0].order).toEqual(['init', 'prepare', 'frame']);
    expect(view.mount.events).toEqual(['loading', 'loading', 'ready/drawn', 'ready/presented']);
    expect(view.holder.onStatus).toHaveBeenCalledTimes(3);
    // The first frame holds while a cover over it dissolves, then animates.
    expect(engines[0].start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(700);
    expect(engines[0].start).toHaveBeenCalledOnce();
  });

  it('never creates an engine for a view that closed before its first frame, and starts afresh later', async () => {
    const { host, create, engines } = setup();
    const release = host.acquire(holder().holder);
    release();
    await frame();
    await frame();
    expect(create).not.toHaveBeenCalled();
    host.acquire(holder().holder);
    await frame();
    expect(create).toHaveBeenCalledOnce();
    expect(engines[0].dispose).not.toHaveBeenCalled();
  });

  it('abandons a warm-up whose engine was released, without drawing or reporting ready', async () => {
    const { host, engines } = setup();
    const view = holder();
    const release = host.acquire(view.holder);
    await frame(); await frame();
    release();
    expect(engines[0].dispose).toHaveBeenCalledOnce();
    engines[0].resolvePrepare();
    await frame(); await frame(); await frame();
    expect(engines[0].renderFrame).not.toHaveBeenCalled();
    expect(view.holder.onStatus).not.toHaveBeenCalledWith('ready');
    expect(view.mount.events).not.toContain('ready/presented');
  });

  it('never starts an engine released while its first frame is held for the reveal', async () => {
    const { host, engines } = setup();
    const release = host.acquire(holder().holder);
    await frame(); await frame();
    engines[0].resolvePrepare();
    await frame(); await frame(); await frame();
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(engines[0].start).not.toHaveBeenCalled();
    expect(engines[0].dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the original single first frame for engines without prepare', async () => {
    const { host, engines } = setup(engine => { engine.prepare = undefined; });
    const view = holder();
    host.acquire(view.holder);
    await frame(); await frame();
    expect(engines[0].renderFrame).toHaveBeenCalledOnce();
    expect(view.holder.onStatus).toHaveBeenLastCalledWith('ready');
  });

  it('still reveals when prepare fails: the first frame compiles instead', async () => {
    const { host, engines } = setup(engine => { engine.prepare = vi.fn(async () => { throw new Error('no parallel compile'); }); });
    const view = holder();
    host.acquire(view.holder);
    await frame(); await frame(); await frame(); await frame();
    expect(engines[0].renderFrame).toHaveBeenCalledOnce();
    expect(view.holder.onStatus).toHaveBeenLastCalledWith('ready');
  });

  it('tells a view that joins while the first frame is held when it is presented', async () => {
    const { host, engines } = setup();
    host.acquire(holder().holder);
    await frame(); await frame();
    engines[0].resolvePrepare();
    await vi.advanceTimersByTimeAsync(0);
    await frame();
    const fullscreen = holder();
    host.acquire(fullscreen.holder);
    expect(fullscreen.mount.events).toEqual(['ready/drawn']);
    await frame();
    expect(fullscreen.mount.events).toEqual(['ready/drawn', 'ready/presented']);
  });

  it('keeps the canvas out of the paint until the GPU has finished its warmed frame', async () => {
    const { host, engines } = setup();
    const view = holder();
    host.acquire(view.holder);
    await frame(); await frame();
    const canvas = (host as unknown as { canvas: TestCanvas }).canvas;
    canvas.gpuDone = false;
    engines[0].resolvePrepare();
    await vi.advanceTimersByTimeAsync(0);
    expect(engines[0].order).toEqual(['init', 'prepare', 'frame']);
    expect(canvas.style.visibility).toBe('hidden');
    // A software GPU can take many seconds over a first frame: still hidden, not presented.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(canvas.style.visibility).toBe('hidden');
    expect(view.mount.events).not.toContain('ready/presented');
    canvas.gpuDone = true;
    await frame(); await frame(); await frame(); await frame();
    expect(canvas.style.visibility).toBe('');
    expect(view.mount.events).toContain('ready/presented');
    expect(engines[0].order).toEqual(['init', 'prepare', 'frame']);
  });

  it('tells a view joining a ready scene at once', async () => {
    const { host, engines } = setup(engine => { engine.prepare = undefined; });
    host.acquire(holder().holder);
    await frame(); await frame();
    const fullscreen = holder();
    host.acquire(fullscreen.holder);
    expect(fullscreen.mount.events).toEqual(['ready/presented']);
    expect(engines).toHaveLength(1);
  });
});
