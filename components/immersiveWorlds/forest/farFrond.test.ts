import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { farFrondGeometry, frondGeometry } from './forestFoliage';

describe('far fern frond', () => {
  it('keeps the frond outline with fewer triangles', () => {
    const full = frondGeometry(11), far = farFrondGeometry(11);
    const tris = (g: THREE.BufferGeometry) => g.index!.count / 3;
    expect(tris(full)).toBe(11 * 2 + 11 * 2 * 4);
    expect(tris(far)).toBe(4 * 2 + 11 * 2 * 2);
    full.computeBoundingBox(); far.computeBoundingBox();
    expect(far.boundingBox!.min.distanceTo(full.boundingBox!.min)).toBeLessThan(1e-3);
    expect(far.boundingBox!.max.distanceTo(full.boundingBox!.max)).toBeLessThan(0.01);
  });

  it('reuses the full frond pinna corners and colours', () => {
    const full = frondGeometry(11), far = farFrondGeometry(11);
    const fp = full.attributes.position, np = far.attributes.position;
    const fc = full.attributes.color, nc = far.attributes.color;
    // First pinna of the far frond: corners 0..3 of the full frond's first pinna (after 12 rachis sections).
    for (let k = 0; k < 4; k++) {
      expect(np.getX(10 + k)).toBeCloseTo(fp.getX(24 + k), 6);
      expect(np.getY(10 + k)).toBeCloseTo(fp.getY(24 + k), 6);
      expect(nc.getX(10 + k)).toBeCloseTo(fc.getX(24 + k), 6);
    }
    // Normals still lean up, like the full frond's.
    const n = far.attributes.normal;
    for (let i = 0; i < n.count; i++) expect(n.getY(i)).toBeGreaterThan(0.4);
  });
});
