import { InstancedMesh, Matrix4, Scene, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { bank, lane, paddyLevel, shoulder, type Valley } from './land';
import { riceFields } from './rice';

it('keeps the near path wide and the edges above the paddy', () => {
  for (let depth = 2; depth <= 12; depth += 0.25) {
    expect(2 * shoulder(depth)).toBeGreaterThan(2);
    for (const side of [-1, 1]) {
      expect(bank(depth, side) - paddyLevel).toBeGreaterThan(0.09);
    }
  }
});

it('plants rice up to both sides of the path without a continuous water channel', () => {
  const scene = new Scene();
  // Inspect instance positions without compiling the shader or loading textures.
  riceFields({ scene, uniforms: {} as Valley['uniforms'] });
  const matrix = new Matrix4();
  const root = new Vector3();
  const planted = new Set<number>();
  for (const mesh of scene.children) {
    if (!(mesh instanceof InstancedMesh) || !mesh.name.startsWith('Paddy ')) continue;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      root.setFromMatrixPosition(matrix);
      const depth = -root.z;
      if (depth < 2 || depth >= 12) continue;
      const offset = root.x - lane(depth);
      const gap = Math.abs(offset) - shoulder(depth);
      expect(gap).toBeGreaterThan(0);
      if (gap < 0.65) {
        expect(root.y).toBeCloseTo(paddyLevel);
        planted.add(Math.sign(offset) * Math.floor(depth));
      }
    }
  }
  // Each metre of the bend should have rice on both banks.
  for (let metre = 2; metre < 12; metre++) {
    expect(planted.has(-metre)).toBe(true);
    expect(planted.has(metre)).toBe(true);
  }
});
