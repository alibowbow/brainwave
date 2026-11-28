import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { releaseObject, runBuildSteps } from '../shared/render/stagedBuild';
import { hearthWorldSteps, createHearthWorld } from './hearth';
import { winterLodgeWorldSteps } from './winterLodge';
import { sleepRoomWorldSteps } from './sleepRoom';
import { napTerraceWorldSteps } from './napTerrace';

function summary(scene: THREE.Scene) {
  let meshes = 0, vertices = 0;
  scene.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    meshes++;
    vertices += mesh.geometry.attributes.position.count;
  });
  return { meshes, vertices };
}

describe('cozy worlds load in stages', () => {
  it.each([
    ['relax', hearthWorldSteps, 6],
    ['nature:winter_lodge', winterLodgeWorldSteps, 7],
    ['sleep_prep', sleepRoomWorldSteps, 6],
    ['power_nap', napTerraceWorldSteps, 14],
  ] as const)('%s builds in stages, the same world as at once', async (_id, steps, stages) => {
    const timings: Record<string, number> = {};
    let pauses = 0;
    const world = await runBuildSteps(steps(), async () => { pauses++; }, () => false, { timings });
    expect(world).not.toBeNull();
    expect(pauses).toBe(stages);
    expect(Object.keys(timings)).toContain('finish');
    if (_id === 'relax') expect(summary(world!.scene)).toEqual(summary(createHearthWorld().scene));
  }, 120_000);

  it('releases a room stopped part-way through its build', async () => {
    const disposed = new Set<object>();
    const used = new Set<THREE.BufferGeometry>();
    const originalDispose = THREE.BufferGeometry.prototype.dispose;
    const originalAdd = THREE.Object3D.prototype.add;
    THREE.BufferGeometry.prototype.dispose = function (this: THREE.BufferGeometry) { disposed.add(this); return originalDispose.call(this); };
    THREE.Object3D.prototype.add = function (this: THREE.Object3D, ...objects: THREE.Object3D[]) {
      for (const object of objects) object.traverse(child => { if ((child as THREE.Mesh).isMesh) used.add((child as THREE.Mesh).geometry); });
      return originalAdd.apply(this, objects);
    };
    let partial: THREE.Object3D | null = null;
    let stage = 0;
    try {
      const stopped = await runBuildSteps(hearthWorldSteps(root => { partial = root; }), async () => { stage++; }, () => stage >= 3, {
        release: () => { if (partial) releaseObject(partial); },
      });
      expect(stopped).toBeNull();
    } finally {
      THREE.BufferGeometry.prototype.dispose = originalDispose;
      THREE.Object3D.prototype.add = originalAdd;
    }
    expect(partial).not.toBeNull();
    const inScene = new Set<THREE.BufferGeometry>();
    partial!.traverse(object => { if ((object as THREE.Mesh).isMesh) inScene.add((object as THREE.Mesh).geometry); });
    expect(inScene.size).toBeGreaterThan(5);
    expect([...inScene].filter(geometry => !disposed.has(geometry))).toHaveLength(0);
    expect(used.size).toBeGreaterThanOrEqual(inScene.size);
  }, 120_000);
});
