import { InstancedMesh, Matrix4, Scene, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { bank, gate, lane, paddyLevel, shoulder, yard, type Valley } from './land';
import { riceFields } from './rice';
import { inPlot, skew } from './plots';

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

it('bends right once, then sweeps left past the house without a spur to the gate', () => {
  for (let d = 3; d <= 9; d++) expect(lane(d)).toBeGreaterThan(lane(d - 1));
  for (let d = 11; d <= yard.far; d++) expect(lane(d)).toBeLessThan(lane(d - 1));
  for (let d = yard.near; d <= yard.far; d += 0.25) {
    expect(lane(d) + shoulder(d)).toBeLessThan(yard.left);
  }
  expect(lane(yard.far + 5)).toBeLessThan(lane(yard.near) - 2 * shoulder(yard.near));
  const rightEdge = lane(gate.depth) + shoulder(gate.depth);
  for (let x = rightEdge + 0.25; x < gate.x; x += 0.25) expect(inPlot(x, gate.depth)).toBe(true);
});

it('plants dense continuous rows across the foreground and keeps the courtyard clear', () => {
  const scene = new Scene();
  riceFields({ scene, uniforms: {} as Valley['uniforms'] });
  const matrix = new Matrix4();
  const root = new Vector3();
  const foreground: Vector3[] = [];
  for (const mesh of scene.children) {
    if (!(mesh instanceof InstancedMesh) || !mesh.name.startsWith('Paddy ')) continue;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      root.setFromMatrixPosition(matrix);
      const depth = -root.z;
      const u = root.x + skew * depth;
      const v = depth - skew * root.x;
      expect(inPlot(root.x, depth)).toBe(true);
      if (depth <= 10) foreground.push(root.clone());
      if (v >= 8.9) continue;
      // The nearest clumps deviate by at most 3 cm from a planted row.
      expect(Math.abs(u - 0.285 * Math.round(u / 0.285))).toBeLessThan(0.03);
    }
  }
  expect(foreground.length).toBeGreaterThan(2000);
  // A dense total alone can hide a cleared strip through the field.
  for (const x of [-4.5, -3, -1.5]) {
    for (let d = 4; d <= 9; d += 0.2) {
      expect(foreground.some(p => Math.hypot(p.x - x, p.z + d) < 0.25)).toBe(true);
    }
  }
});
