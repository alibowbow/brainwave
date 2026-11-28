import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { crownMassGeometry, instanceCrowns } from './nightCanopy';
import { roadProfile, RUT } from './ruralParts';

describe('moonlit crown masses', () => {
  it('builds a lobed, deterministic mass inside the unit sphere with baked occlusion', () => {
    const a = crownMassGeometry(7, { detail: 2 }), b = crownMassGeometry(7, { detail: 2 });
    const position = a.attributes.position as THREE.BufferAttribute;
    expect(Array.from(position.array)).toEqual(Array.from((b.attributes.position as THREE.BufferAttribute).array));
    let max = 0, min = Infinity;
    const p = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) { p.fromBufferAttribute(position, i); max = Math.max(max, p.length()); min = Math.min(min, p.length()); }
    expect(max).toBeCloseTo(1, 5);
    // Lobes make the radius vary: a ball would have min close to max.
    expect(min).toBeLessThan(.8);
    const colors = Array.from((a.attributes.color as THREE.BufferAttribute).array);
    expect(Math.min(...colors)).toBeGreaterThan(0);
    expect(Math.max(...colors)).toBeLessThanOrEqual(1);
    // Detail 2 icosphere: 20 x 3 x 3 = 180 triangles.
    expect(a.index!.count / 3).toBe(180);
  });

  it('splits crowns by archetype kind and keeps every instance', () => {
    const shapes = [crownMassGeometry(1, { detail: 1 }), crownMassGeometry(2, { detail: 1 })];
    const crowns = Array.from({ length: 5 }, (_, i) => ({ matrix: new THREE.Matrix4().makeTranslation(i, 0, 0), color: new THREE.Color(1, 1, 1), kind: i < 2 ? 0 : 1 }));
    const meshes = instanceCrowns(shapes, new THREE.MeshStandardMaterial(), crowns, 'test');
    expect(meshes.map(m => m.count)).toEqual([2, 3]);
  });
});

describe('dirt farm road', () => {
  it('sinks the tyre ruts below the grassy hump and the crown', () => {
    for (const z of [-10, 0, 7]) {
      expect(roadProfile(RUT, z)).toBeLessThan(roadProfile(0, z) - .03);
      expect(roadProfile(-RUT, z)).toBeLessThan(roadProfile(-.2, z));
    }
  });
});
