import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { releaseObject, runBuildNow, runBuildSteps, type BuildSteps } from './stagedBuild';
import { runBakeNow, runBakeSteps, type BakeSteps } from './prepare';
import { cachedGeometry, cachedTexture, cachedValue } from './cpuCache';

function* build(scene: THREE.Scene, made: THREE.BufferGeometry[]): BuildSteps<string> {
  for (let i = 0; i < 4; i++) {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    made.push(geometry);
    scene.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: new THREE.DataTexture(new Uint8Array(4), 1, 1) })));
    yield `part-${i}`;
  }
  return 'built';
}

describe('staged builds', () => {
  it('give the same world at once or a stage at a time', async () => {
    const now = new THREE.Scene(), staged = new THREE.Scene();
    expect(runBuildNow(build(now, []))).toBe('built');
    const pause = vi.fn(async () => {});
    const timings: Record<string, number> = {};
    expect(await runBuildSteps(build(staged, []), pause, () => false, { timings })).toBe('built');
    expect(pause).toHaveBeenCalledTimes(4);
    expect(Object.keys(timings)).toEqual(['part-0', 'part-1', 'part-2', 'part-3', 'finish']);
    expect(staged.children).toHaveLength(now.children.length);
  });

  it('release everything made so far when the world closes mid-build', async () => {
    const scene = new THREE.Scene();
    const made: THREE.BufferGeometry[] = [];
    const disposed = new Set<object>();
    const track = (object: THREE.EventDispatcher<{ dispose: object }>) => object.addEventListener('dispose', () => disposed.add(object));
    let stage = 0;
    let closed = false;
    function* watched(): BuildSteps<string> {
      try { return yield* build(scene, made); } finally { closed = true; }
    }
    const result = await runBuildSteps(watched(), async () => {
      stage++;
      scene.traverse(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        track(mesh.geometry);
        const material = mesh.material as THREE.MeshStandardMaterial;
        track(material); track(material.map!);
      });
    }, () => stage >= 2, { release: () => releaseObject(scene) });
    expect(result).toBeNull();
    expect(closed).toBe(true);
    expect(made).toHaveLength(2);
    for (const geometry of made) expect(disposed.has(geometry)).toBe(true);
    scene.traverse(object => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material as THREE.MeshStandardMaterial;
      expect(disposed.has(material)).toBe(true);
      expect(disposed.has(material.map!)).toBe(true);
    });
  });
});

describe('bake steps', () => {
  function* bake(log: string[]): BakeSteps<number> {
    const scene = new THREE.Scene();
    try {
      log.push('build');
      yield scene;
      log.push('capture');
      yield undefined;
      log.push('second');
      return 7;
    } finally { log.push('cleanup'); }
  }

  it('run at once with a renderer double, as before they were staged', async () => {
    const log: string[] = [];
    expect(runBakeNow(bake(log))).toBe(7);
    expect(await runBakeSteps({} as THREE.WebGLRenderer, new THREE.PerspectiveCamera(), bake([]))).toBe(7);
    expect(log).toEqual(['build', 'capture', 'second', 'cleanup']);
  });

  it('compile each yielded scene before the next step and close the steps when cancelled', async () => {
    const compiled: THREE.Object3D[] = [];
    const renderer = {
      compileAsync: vi.fn(async (scene: THREE.Object3D) => { compiled.push(scene); }),
      compile: vi.fn(),
      getContext: () => ({}),
      getRenderTarget: () => null, setRenderTarget: vi.fn(),
      shadowMap: { type: THREE.PCFShadowMap },
      info: { programs: [] },
    } as unknown as THREE.WebGLRenderer;
    const log: string[] = [];
    expect(await runBakeSteps(renderer, new THREE.PerspectiveCamera(), bake(log))).toBe(7);
    expect(compiled).toHaveLength(1);
    expect(log).toEqual(['build', 'capture', 'second', 'cleanup']);

    const stopped: string[] = [];
    let steps = 0;
    const cancelled = () => steps++ >= 2;
    expect(await runBakeSteps(renderer, new THREE.PerspectiveCamera(), bake(stopped), cancelled)).toBeUndefined();
    expect(stopped).toEqual(['build', 'cleanup']);
  });
});

describe('cpu cache', () => {
  it('builds once per key and hands each caller its own object', () => {
    const make = vi.fn(() => new THREE.BoxGeometry(1, 2, 3));
    const a = cachedGeometry('test:box', make), b = cachedGeometry('test:box', make);
    expect(make).toHaveBeenCalledTimes(1);
    expect(a).not.toBe(b);
    expect(Array.from(a.attributes.position.array)).toEqual(Array.from(b.attributes.position.array));
    a.translate(5, 0, 0);
    expect(b.attributes.position.getX(0)).not.toBe(a.attributes.position.getX(0));

    const draw = vi.fn(() => {
      const texture = new THREE.DataTexture(new Uint8Array([1, 2, 3, 4]), 1, 1);
      texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8;
      return texture;
    });
    const t1 = cachedTexture('test:pixel', draw), t2 = cachedTexture('test:pixel', draw);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(t1).not.toBe(t2);
    expect(t1.source).toBe(t2.source);
    expect(t2.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(t2.anisotropy).toBe(8);

    const value = cachedValue('test:value', () => ({ n: [1] }), v => ({ n: [...v.n] }));
    value.n.push(2);
    expect(cachedValue('test:value', () => ({ n: [9] }), v => ({ n: [...v.n] }))).toEqual({ n: [1] });
  });
});
