import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createGarden } from '../garden';
import { createCosmicSky } from '../sky';
import { createPlant } from '../botany';

/**
 * A zero-length vertex normal becomes NaN when the GPU normalises it, and a
 * NaN pixel blooms into a stray glowing blob through the HDR pipeline (the
 * portrait-edge glow traced to collapsed pollen-sphere poles). Every mesh
 * must carry finite, unit-length normals.
 */
function badNormals(root: THREE.Object3D) {
  const bad: string[] = [];
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const normal = object.geometry.getAttribute('normal');
    if (!normal) return;
    for (let i = 0; i < normal.count; i++) {
      const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
      if (!(length > .5 && length < 1.5)) { bad.push(object.name); return; }
    }
  });
  return bad;
}

describe('cosmic geometry normals', () => {
  it('gives every plant finite unit normals, pollen poles included', () => {
    for (const kind of ['fern', 'broadleaf', 'grass', 'blossom'] as const) {
      for (const seed of [120, 121, 196]) {
        const plant = createPlant(kind, seed);
        try { expect(badNormals(plant.group)).toEqual([]); } finally { plant.dispose(); }
      }
    }
  });

  it('gives every mesh of the garden and sky finite unit normals', () => {
    const sky = createCosmicSky();
    const garden = createGarden({ noise: sky.noise });
    try {
      expect(badNormals(garden.group)).toEqual([]);
      expect(badNormals(sky.group)).toEqual([]);
    } finally { garden.dispose(); sky.dispose(); }
  }, 60_000);
});
