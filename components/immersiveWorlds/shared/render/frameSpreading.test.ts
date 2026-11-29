import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { dealSlices, RollingMirror } from './rollingMirror';
import { MirrorCulling } from './viewCulling';
import { ShadowRegions } from './shadowRegions';
import { showForShadows, splitBySeatFacing } from './seatFacing';

const box = (material: THREE.Material = new THREE.MeshBasicMaterial()) => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 4, 4, 4), material);

describe('dealSlices', () => {
  it('balances triangles and keeps single-pass order for unordered, first and last objects', () => {
    const heavy = [box(), box(), box(), box(), box(), box()];
    const sky = box(); sky.renderOrder = -1;
    const overlay = box(new THREE.MeshBasicMaterial({ depthTest: false }));
    const glass = box(new THREE.MeshBasicMaterial({ transparent: true }));
    const points = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)));
    const slices = new Map<THREE.Object3D, number>();
    const load = dealSlices([...heavy, sky, overlay, glass, points], 3, slices);
    expect(slices.get(sky)).toBe(0);
    expect(slices.get(overlay)).toBe(0);
    expect(slices.get(glass)).toBe(2);
    expect(slices.get(points)).toBe(2);
    // Two boxes must go first and one last; the six free ones even the slices out (3 each).
    expect(Math.max(...load) - Math.min(...load)).toBeLessThanOrEqual(192);
    expect(load.reduce((a, b) => a + b, 0)).toBe(9 * 192);
  });

  it('counts instances', () => {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 50);
    const slices = new Map<THREE.Object3D, number>();
    expect(dealSlices([mesh], 2, slices)).toEqual([600, 0]);
  });
});

describe('ShadowRegions', () => {
  /**
   * A renderer double that runs three's shadow pass shape: bind the light's
   * map (allocated on first use), clear it, draw every caster with
   * castShadow set. It records each pass's drawn casters and scissor, every
   * clear of the map, and depth blits.
   */
  function setup(moving = [1]) {
    const scene = new THREE.Scene();
    const light = new THREE.DirectionalLight();
    // Looking along -z: map x and y follow world x and y, 50 texels a metre.
    light.position.set(0, 0, 20); light.target.position.set(0, 0, 0);
    Object.assign(light.shadow.camera, { left: -10, right: 10, top: 10, bottom: -10, near: 1, far: 40 });
    light.shadow.mapSize.set(1000, 1000);
    light.castShadow = true;
    scene.add(light, light.target);
    const still = box(); still.position.set(-6, 6, 0); still.castShadow = true;
    const near = box(); near.position.set(1.5, 0, 0); near.castShadow = true;
    const swinging = box(); swinging.castShadow = true;
    scene.add(still, near, swinging);
    scene.updateMatrixWorld(true);
    const names = new Map<THREE.Object3D, string>([[still, 'still'], [near, 'near'], [swinging, 'swinging']]);
    const passes: Array<{ cast: string[]; scissor: number[] | null; cleared: boolean }> = [];
    const blits: Array<{ from: string; to: string; rect: number[]; at: number[] }> = [];
    let target: THREE.RenderTarget | null = null;
    const framebuffers = new Map<object, { __webglFramebuffer: object }>();
    let read: object | null = null, drawTarget: object | null = null;
    const gl = {
      READ_FRAMEBUFFER: 1, DRAW_FRAMEBUFFER: 2, DEPTH_BUFFER_BIT: 256, NEAREST: 9728,
      blitFramebuffer: (sx0: number, sy0: number, sx1: number, sy1: number, dx0: number, dy0: number) => {
        const label = (fb: object | null) => fb === framebuffers.get(light.shadow.map!)?.__webglFramebuffer ? 'map' : 'cache';
        blits.push({ from: label(read), to: label(drawTarget), rect: [sx0, sy0, sx1, sy1], at: [dx0, dy0] });
      },
    };
    const renderer = {
      getContext: () => gl,
      getRenderTarget: () => target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      setRenderTarget: (next: THREE.RenderTarget | null) => { target = next; if (next && !framebuffers.has(next)) framebuffers.set(next, { __webglFramebuffer: {} }); },
      clear: () => { passes[passes.length - 1].cleared = true; },
      properties: { get: (t: object) => framebuffers.get(t) ?? {} },
      state: {
        bindFramebuffer: (kind: number, fb: object | null) => { if (kind === 1) read = fb; else drawTarget = fb; },
        setScissorTest: () => {},
      },
      shadowMap: {
        enabled: true, autoUpdate: true, needsUpdate: false,
        render(lights: THREE.Light[], ..._rest: unknown[]) {
          expect(lights).toContain(light);
          if (!light.shadow.needsUpdate) return;
          const previous = target;
          if (!light.shadow.map) light.shadow.map = new THREE.WebGLRenderTarget(1000, 1000, { depthTexture: new THREE.DepthTexture(1000, 1000, THREE.UnsignedIntType) });
          const map = light.shadow.map;
          passes.push({ cast: [], scissor: map.scissorTest ? map.scissor.toArray() : null, cleared: false });
          renderer.setRenderTarget(map); renderer.clear();
          passes[passes.length - 1].cast = [...names].filter(([m]) => m.castShadow).map(([, n]) => n);
          light.shadow.needsUpdate = false;
          renderer.setRenderTarget(previous);
        },
      },
    };
    const regions = new ShadowRegions(renderer as unknown as THREE.WebGLRenderer, scene, light, moving.map((i) => [still, swinging][i]), 2, 40);
    return { light, still, near, swinging, regions, passes, blits, render: () => renderer.shadowMap.render([light], scene, new THREE.PerspectiveCamera()) };
  }

  it('draws still casters, caches their depth round the moving ones, then draws the moving ones on top', () => {
    const { light, regions, render, passes, blits, still } = setup();
    expect(light.shadow.autoUpdate).toBe(false);
    render();
    expect(passes).toEqual([
      { cast: ['still', 'near'], scissor: null, cleared: true },
      { cast: ['swinging'], scissor: null, cleared: false },
    ]);
    // The swinging unit box (radius 0.87 m: 43.3 texels, +2 margin) grown by 40 texels.
    const [x, y, w, h] = regions.report.envelope!;
    expect([x, y, x + w, y + h]).toEqual([456 - 2 - 40, 456 - 2 - 40, 544 + 2 + 40, 544 + 2 + 40]);
    expect(blits).toEqual([{ from: 'map', to: 'cache', rect: [x, y, x + w, y + h], at: [0, 0] }]);
    expect(still.castShadow).toBe(true);
  });

  it('refreshes only the moving casters, over the cached still depth', () => {
    const { light, regions, render, passes, blits, swinging } = setup();
    render();
    swinging.position.x = 0.4; swinging.updateMatrixWorld();
    regions.refresh();
    render();
    // No clear: the still casters' depth comes back from the cache under the swept rectangle.
    const pass = passes[2];
    expect(pass.cast).toEqual(['swinging']);
    expect(pass.cleared).toBe(false);
    const [x, y, w, h] = pass.scissor!;
    expect([x, y, x + w, y + h]).toEqual([454, 454, 566, 546]);
    const [ex, ey] = regions.report.envelope!;
    expect(blits[1]).toEqual({ from: 'cache', to: 'map', rect: [454 - ex, 454 - ey, 566 - ex, 546 - ey], at: [454, 454] });
    expect(light.shadow.map!.scissorTest).toBe(false);
  });

  it('refreshes one moving root at a time, covering where it was', () => {
    const { light, regions, render, passes, still, swinging } = setup([0, 1]);
    render();
    swinging.position.x = 0.4; swinging.updateMatrixWorld();
    still.position.x = -6.4; still.updateMatrixWorld();
    regions.refresh([swinging]);
    render();
    expect(passes[2].cast).toEqual(['swinging']);
    regions.refresh([still]);
    render();
    expect(passes[3].cast).toEqual(['still']);
    const [x, , w] = passes[3].scissor!;
    expect(x).toBe(Math.floor(200 - 20 - 43.3) - 2);
    expect(x + w).toBe(Math.ceil(200 + 43.3) + 2);
    expect(light.shadow.needsUpdate).toBe(false);
  });

  it('redraws the whole map when a moving caster leaves the cached envelope', () => {
    const { regions, render, passes, swinging } = setup();
    render();
    swinging.position.x = 3; swinging.updateMatrixWorld();
    regions.refresh();
    render();
    expect(passes.slice(2)).toEqual([
      { cast: ['still', 'near'], scissor: null, cleared: true },
      { cast: ['swinging'], scissor: null, cleared: false },
    ]);
  });

  it('turns a refresh into a whole redraw when one is pending', () => {
    const { light, regions, render, passes } = setup();
    render();
    light.shadow.needsUpdate = true; // e.g. a resize moved the light
    regions.refresh();
    render();
    expect(passes[2]).toEqual({ cast: ['still', 'near'], scissor: null, cleared: true });
  });

  it('leaves passes that do not redraw the light alone', () => {
    const { regions, render, passes, light } = setup();
    render();
    regions.refresh();
    light.shadow.needsUpdate = false;
    render();
    expect(passes.length).toBe(2);
  });
});

describe('seat facing', () => {
  it('splits off the triangles that face away from every eye', () => {
    const box = new THREE.BoxGeometry(1, 1, 1);
    const [facing, away] = splitBySeatFacing(box, [new THREE.Vector3(0, 0, 10)]);
    // The back face (-z) only; the four sides are near edge-on and stay.
    expect(away!.index!.count / 3).toBe(2);
    expect(facing!.index!.count / 3).toBe(10);
    // A second eye that sees the back keeps it.
    const [all, none] = splitBySeatFacing(box, [new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, -10)]);
    expect(all!.index!.count / 3).toBe(12);
    expect(none).toBeNull();
  });

  it('shows shadow-only objects during shadow passes alone', () => {
    const seen: boolean[] = [];
    const object = new THREE.Object3D();
    const renderer = { shadowMap: { render: () => { seen.push(object.visible); } } } as unknown as THREE.WebGLRenderer;
    showForShadows(renderer, [object]);
    expect(object.visible).toBe(false);
    renderer.shadowMap.render([], new THREE.Scene(), new THREE.PerspectiveCamera());
    expect(seen).toEqual([true]);
    expect(object.visible).toBe(false);
  });
});

describe('RollingMirror', () => {
  /** A pool at y = 0 seen from a seat, six boxes above it, and a renderer double that records mirror passes. */
  function setup(options: { parts?: number; turnParts?: number } = {}) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0, 0, 0);
    const camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 100);
    camera.position.set(0, 1.5, 6); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const water = new Reflector(new THREE.PlaneGeometry(8, 8), { textureWidth: 64, textureHeight: 64, clipBias: 0.003, multisample: 0 });
    water.rotation.x = -Math.PI / 2; scene.add(water);
    const boxes = Array.from({ length: 6 }, (_, i) => { const b = box(); b.position.set(i - 2.5, 1, -2); scene.add(b); return b; });
    scene.updateMatrixWorld(true);
    const footprint = [[-4, -4], [4, -4], [-4, 4], [4, 4]].map(([x, z]) => new THREE.Vector3(x, 0, z));
    const passes: Array<{ target: THREE.WebGLRenderTarget | null; drawn: number[]; clears: boolean[] }> = [];
    let target: THREE.WebGLRenderTarget | null = null;
    const renderer = {
      autoClear: true, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
      xr: { enabled: false }, shadowMap: { autoUpdate: true },
      state: { buffers: { depth: { setMask: () => {} } } },
      getRenderTarget: () => target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { target = next; },
      clear: () => {},
      render(rendered: THREE.Scene) {
        const drawn: number[] = [];
        rendered.traverseVisible((o) => { const i = (boxes as THREE.Object3D[]).indexOf(o); if (i >= 0) drawn.push(i); });
        passes.push({ target, drawn, clears: [renderer.autoClear, renderer.autoClearColor, renderer.autoClearDepth] });
      },
    };
    const back = new THREE.WebGLRenderTarget(64, 64);
    let time = 0;
    const mirror = new RollingMirror(water, { back, parts: options.parts ?? 3, turnParts: options.turnParts, clipBias: 0.003, time: () => time, culling: new MirrorCulling({ level: 0, footprint }) });
    const frame = (dt = 1 / 60) => { time += dt; water.onBeforeRender(renderer as unknown as THREE.WebGLRenderer, scene, camera, water.geometry, water.material as THREE.Material, null as unknown as THREE.Group); };
    const material = water.material as THREE.ShaderMaterial;
    return { water, back, mirror, frame, passes, camera, material, setTime: (t: number) => { time = t; } };
  }

  it('draws a whole image first, then one slice a frame, and swaps when the last slice is in', () => {
    const { mirror, frame, passes, back, material, water } = setup();
    const own = water.getRenderTarget();
    frame(0);
    expect(passes).toHaveLength(1);
    expect(passes[0].drawn).toEqual([0, 1, 2, 3, 4, 5]);
    expect(material.uniforms.tDiffuse.value).toBe(back.texture);
    frame(); frame();
    expect(material.uniforms.tDiffuse.value).toBe(back.texture);
    frame();
    expect(material.uniforms.tDiffuse.value).toBe(own.texture);
    expect(mirror.report).toMatchObject({ whole: 1, refreshes: 2, slices: 4 });
    // Every box drawn exactly once across the three slices, all into the hidden target.
    const slices = passes.slice(1);
    expect(slices.every((p) => p.target === own)).toBe(true);
    expect(slices.flatMap((p) => p.drawn).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    // The first slice clears; later ones draw over its colour and depth.
    expect(slices.map((p) => p.clears)).toEqual([[true, true, true], [false, false, false], [false, false, false]]);
  });

  it('keeps the shown image on frames whose clock did not advance, and redraws whole for a new projection', () => {
    const { frame, passes, camera } = setup();
    frame(0); frame(0); frame(0);
    expect(passes).toHaveLength(1);
    camera.fov = 60; camera.updateProjectionMatrix();
    frame(0);
    expect(passes).toHaveLength(2);
    expect(passes[1].drawn).toHaveLength(6);
  });

  it('takes refreshes started while the view turns in fewer slices, with a wider frustum', () => {
    const { mirror, frame, camera } = setup({ parts: 4, turnParts: 2 });
    frame(0);
    camera.rotateY(0.02); camera.updateMatrixWorld();
    frame();
    expect(mirror.report.wide).toBe(true);
    frame();
    expect(mirror.report.refreshes).toBe(2);
  });
});
