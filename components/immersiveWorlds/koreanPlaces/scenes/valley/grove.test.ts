import type { BufferGeometry } from 'three';
import { expect, it } from 'vitest';
import { groveGeometry } from './grove';
import { fieldTrees, lane, shoulder } from './land';

const { wood, leaves } = groveGeometry();

it('pins the trunks off the lane and leaves the outer twigs flexible', () => {
  const joints = wood.getAttribute('joint');
  let roots = 0;
  let mostFlexible = 0;
  for (let i = 0; i < joints.count; i++) {
    if (joints.getY(i) < -0.1) {
      expect(joints.getW(i)).toBe(0);
      roots++;
    }
    mostFlexible = Math.max(mostFlexible, joints.getW(i));
  }
  expect(roots).toBeGreaterThan(0);
  expect(mostFlexible).toBeGreaterThan(0.8);
  for (const { x, z } of fieldTrees) {
    expect(Math.abs(x - lane(-z))).toBeGreaterThan(shoulder(-z) + 0.5);
  }
});

it('attaches each moving spray to a branch with the same position and wind response', () => {
  function anchors(mesh: BufferGeometry) {
    const joints = mesh.getAttribute('joint');
    const result = new Set<string>();
    for (let i = 0; i < joints.count; i++) {
      result.add([joints.getX(i), joints.getY(i), joints.getZ(i), joints.getW(i)].join(','));
    }
    return result;
  }
  const branches = anchors(wood);
  const buds = anchors(leaves);
  expect(buds.size).toBeGreaterThan(0);
  expect([...buds].filter(key => !branches.has(key))).toEqual([]);
  const flutter = leaves.getAttribute('flutter');
  expect(flutter.count).toBe(leaves.getAttribute('position').count);
  expect(new Set(Array.from({ length: flutter.count }, (_, i) => flutter.getY(i))).size).toBeGreaterThan(1);
});

it('keeps the grove in two finite indexed batches with 16-bit indices', () => {
  for (const geometry of [wood, leaves]) {
    const size = geometry.getAttribute('position').count;
    expect(geometry.index?.array).toBeInstanceOf(Uint16Array);
    expect(geometry.index?.array.every(i => i < size)).toBe(true);
    for (const attribute of Object.values(geometry.attributes)) {
      expect(attribute.count).toBe(size);
      expect(attribute.array.every(Number.isFinite)).toBe(true);
    }
  }
});
