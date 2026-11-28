import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createNoiseVolume } from '../../shared/render/fireFlame';
import { noiseVolumeData } from '../fastNoise';
import { createGardenAsync } from '../garden';

describe('cosmic start-up cost', () => {
  it('computes exactly the shared noise volume, only faster', () => {
    for (const [size, seed] of [[16, 23], [24, 5]] as const) {
      const shared = createNoiseVolume(size, seed);
      try {
        expect(Array.from(noiseVolumeData(size, seed))).toEqual(Array.from(shared.image.data as Uint8Array));
      } finally { shared.dispose(); }
    }
  });

  it('builds the garden in stages and releases a build stopped part-way', async () => {
    const noise = createNoiseVolume(8, 3);
    try {
      const timings: Record<string, number> = {};
      let pauses = 0;
      const garden = await createGardenAsync({ noise }, async () => { pauses++; }, () => false, timings);
      expect(garden).not.toBeNull();
      // Several stages, so a loader can give the browser frames in between.
      expect(pauses).toBeGreaterThanOrEqual(8);
      expect(Object.keys(timings)).toEqual(expect.arrayContaining(['boulders', 'plants', 'grass', 'flora', 'island-1', 'finish']));
      garden!.dispose();

      // Cancel after a few stages: every mesh geometry made so far is disposed.
      const disposed = new Set<object>();
      const used = new Set<THREE.BufferGeometry>();
      const originalDispose = THREE.BufferGeometry.prototype.dispose;
      const originalAdd = THREE.Object3D.prototype.add;
      let stage = 0;
      THREE.BufferGeometry.prototype.dispose = function (this: THREE.BufferGeometry) { disposed.add(this); return originalDispose.call(this); };
      THREE.Object3D.prototype.add = function (this: THREE.Object3D, ...objects: THREE.Object3D[]) {
        for (const o of objects) o.traverse(child => { if (child instanceof THREE.Mesh || child instanceof THREE.Points) used.add(child.geometry); });
        return originalAdd.apply(this, objects);
      };
      try {
        const stopped = await createGardenAsync({ noise }, async () => { stage++; }, () => stage >= 6);
        expect(stopped).toBeNull();
      } finally {
        THREE.BufferGeometry.prototype.dispose = originalDispose;
        THREE.Object3D.prototype.add = originalAdd;
      }
      expect(used.size).toBeGreaterThan(10);
      expect([...used].filter(g => !disposed.has(g))).toHaveLength(0);
    } finally { noise.dispose(); }
  }, 60_000);
});
