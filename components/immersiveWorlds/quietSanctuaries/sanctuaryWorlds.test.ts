import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildWarmHeart, heartBeat, warmBreath } from './warmHeart';
import { createVesselAtlas } from './warmVessels';
import { windowRoomGeometry } from './villageWindows';
import { buildSnowVillage, groundHeight, laneCenter } from './snowVillage';
import type { SanctuaryWorld } from './worldTypes';

// Builders are pure scene construction; the renderer is only used by prepare().
// Building and raycasting ~0.4M triangles on the CPU is slow on a loaded machine.
const BUILD_TIMEOUT = 60_000;
const renderer = {} as THREE.WebGLRenderer;
const ndcOf = (world: SanctuaryWorld, point: THREE.Vector3) => {
  world.camera.updateMatrixWorld(true);
  const p = point.clone().project(world.camera);
  return new THREE.Vector2(p.x, p.y);
};
const dispose = (world: SanctuaryWorld) => {
  world.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose();
  });
  world.dispose?.();
};

describe('warm heart (HDR upgrade)', () => {
  it('opts in to the HDR pipeline with a volume and keeps the warmth touch contract', () => {
    const world = buildWarmHeart(renderer);
    try {
      expect(world.post?.bloomStrength).toBeGreaterThan(0);
      expect(typeof world.createVolume).toBe('function');
      world.resize(1280 / 800);
      world.update(0, 0);
      // Straight ahead lands on living tissue deep in the chamber.
      const event = world.interact(new THREE.Vector2(0, -.25));
      expect(event).toEqual({ kind: 'warmth', strength: .27, x: 0 });
      world.update(.5, .05);
    } finally { dispose(world); }
  }, BUILD_TIMEOUT);

  it('blends its see-through petals far to near, and they still write depth for the haze', () => {
    const world = buildWarmHeart(renderer);
    try {
      world.resize(1280 / 800);
      const eye = world.camera.position;
      const sheets: Array<{ order: number; distance: number }> = [];
      world.scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry.getAttribute('shape')) return;
        const material = mesh.material as THREE.Material;
        expect(material.transparent).toBe(true);
        expect(material.depthWrite).toBe(true);
        mesh.geometry.computeBoundingSphere();
        sheets.push({ order: mesh.renderOrder, distance: mesh.geometry.boundingSphere!.center.distanceTo(eye) });
      });
      // The bud and four folds.
      expect(sheets.length).toBe(5);
      sheets.sort((a, b) => a.order - b.order);
      for (let i = 1; i < sheets.length; i++) expect(sheets[i].distance).toBeLessThan(sheets[i - 1].distance);
    } finally { dispose(world); }
  }, BUILD_TIMEOUT);

  it('breathes slowly and smoothly, never in sharp beats', () => {
    let maxStep = 0;
    for (let t = 0; t < 60; t += 1 / 60) {
      const value = warmBreath(t);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      maxStep = Math.max(maxStep, Math.abs(warmBreath(t + 1 / 60) - value));
    }
    // At 60 fps the light changes by well under 1 % per frame.
    expect(maxStep).toBeLessThan(.006);
  });

  it('keeps the heartbeat faint and soft', () => {
    let maxStep = 0;
    for (let t = 0; t < 10; t += 1 / 60) {
      const value = heartBeat(t);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1.1);
      maxStep = Math.max(maxStep, Math.abs(heartBeat(t + 1 / 60) - value));
    }
    // The heart's light follows .28 of this: a few percent per frame at most, never a flash.
    expect(maxStep * .28 * .26).toBeLessThan(.012);
  });

  it('grows sparse, branching vessels that reach toward the rim', () => {
    const atlas = createVesselAtlas(256, 29);
    const data = atlas.image.data as Uint8Array;
    const size = 256;
    let tree = 0, net = 0, upper = 0;
    for (let i = 0; i < size * size; i++) {
      if (data[i * 4] > 128) { tree++; if (Math.floor(i / size) > size * .6) upper++; }
      if (data[i * 4 + 2] > 128) net++;
    }
    // Vessels, not a pattern: a small fraction of the surface, with branches in the rim third.
    expect(tree / (size * size)).toBeGreaterThan(.01);
    expect(tree / (size * size)).toBeLessThan(.2);
    expect(net / (size * size)).toBeLessThan(.2);
    expect(upper).toBeGreaterThan(0);
    atlas.dispose();
  });
});

describe('snow village (HDR upgrade)', () => {
  it('opts in to the HDR pipeline and keeps the rail sweep contract', () => {
    const world = buildSnowVillage(renderer);
    try {
      expect(world.post?.exposure).toBeGreaterThan(0);
      expect(typeof world.createVolume).toBe('function');
      world.resize(1280 / 800);
      world.update(0, 0);
      const railTop = new THREE.Vector3(1.6, .95, .96);
      const event = world.interact(ndcOf(world, railTop));
      expect(event?.kind).toBe('snow');
      expect(event?.strength).toBe(.28);
      expect(event!.x).toBeCloseTo(1.6 / 4.35, 1);
      // Taps on the lantern are not sweeps.
      expect(world.interact(ndcOf(world, new THREE.Vector3(-.45, .95, .96)))).toBeUndefined();
      world.update(1, .05);
    } finally { dispose(world); }
  }, BUILD_TIMEOUT);

  it('describes every window room in one batched attribute', () => {
    const geometry = windowRoomGeometry(.8, .9, 12.5, .95);
    const room = geometry.getAttribute('room');
    expect(room.itemSize).toBe(4);
    expect(room.count).toBe(geometry.getAttribute('position').count);
    expect(Array.from(room.array.slice(0, 4))).toEqual([.8, .9, 12.5, .95].map(Math.fround));
    geometry.dispose();
  });

  it('keeps the lane trodden in the middle and banked at the sides', () => {
    for (const z of [-4, -12, -26]) {
      expect(groundHeight(laneCenter(z), z)).toBeLessThan(groundHeight(laneCenter(z) + 5, z));
    }
  });
});
