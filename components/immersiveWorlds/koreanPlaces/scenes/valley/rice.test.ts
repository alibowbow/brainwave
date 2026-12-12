import { InstancedMesh, Matrix4, Scene, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { bank, gate, lane, paddyLevel, shoulder, yard, type Valley } from './land';
import { riceFields } from './rice';
import { inPlot, onFieldBank, skew } from './plots';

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

it('keeps both road edges to the left of the courtyard and continues beyond the house', () => {
  for (let d = yard.near; d <= yard.far; d += 0.25) {
    expect(lane(d) + shoulder(d)).toBeLessThan(yard.left);
  }
  expect(lane(yard.far + 5)).toBeLessThan(lane(yard.near) - 2 * shoulder(yard.near));
  const rightEdge = lane(gate.depth) + shoulder(gate.depth);
  expect(inPlot((rightEdge + gate.x) / 2, gate.depth)).toBe(false);
});

it('keeps narrow planting rows clear of the cross banks, side crossing and courtyard', () => {
  const scene = new Scene();
  riceFields({ scene, uniforms: {} as Valley['uniforms'] });
  const matrix = new Matrix4();
  const root = new Vector3();
  let aligned = 0;
  for (const mesh of scene.children) {
    if (!(mesh instanceof InstancedMesh) || !mesh.name.startsWith('Paddy ')) continue;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      root.setFromMatrixPosition(matrix);
      const depth = -root.z;
      const u = root.x + skew * depth;
      const v = depth - skew * root.x;
      expect(onFieldBank(u, v)).toBe(false);
      expect(inPlot(root.x, depth)).toBe(true);
      if (v >= 8.9) continue;
      // The nearest clumps deviate by at most 3 cm from a planted row.
      expect(Math.abs(u - 0.415 * Math.round(u / 0.415))).toBeLessThan(0.03);
      aligned++;
    }
  }
  expect(aligned).toBeGreaterThan(100);
});
