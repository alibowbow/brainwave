import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { fernClumpGeometry, mossCushionGeometry, pruneStrayCards } from './wetFoliage';
import { puddleBlobs, rutPuddles } from './puddles';

const finite = (geometry: THREE.BufferGeometry) => Array.from(geometry.attributes.position.array).every(Number.isFinite);

describe('rain shelter ground cover', () => {
  it('builds fern clumps of arching frond cards with the tree leaf attributes', () => {
    const centre = new THREE.Vector3(1, -0.2, -3);
    const clump = fernClumpGeometry(4, centre, 0.8, 10);
    expect(finite(clump)).toBe(true);
    for (const name of ['normal', 'uv', 'color', 'aWind', 'aWindPhase']) expect(clump.getAttribute(name).count).toBe(clump.attributes.position.count);
    // Seven rows of two vertices per frond, six quads per frond.
    expect(clump.attributes.position.count).toBe(10 * 14);
    expect(clump.index!.count).toBe(10 * 6 * 6);
    clump.computeBoundingBox();
    const box = clump.boundingBox!;
    // Fronds rise above the crown and arch outward, but stay about their length away.
    expect(box.max.y).toBeGreaterThan(centre.y + 0.25);
    expect(box.min.y).toBeGreaterThan(centre.y - 0.15);
    expect(box.max.x - box.min.x).toBeLessThan(2.4);
    clump.dispose();
  });

  it('builds a deterministic moss cushion whose rim sinks into the ground', () => {
    const a = mossCushionGeometry(3), b = mossCushionGeometry(3);
    expect(Array.from(a.attributes.position.array)).toEqual(Array.from(b.attributes.position.array));
    expect(finite(a)).toBe(true);
    a.computeBoundingBox();
    expect(a.boundingBox!.min.y).toBeLessThan(0);
    expect(a.boundingBox!.max.y).toBeGreaterThan(0.3);
    // Upward faces: the dome's normals point up on average.
    const n = a.attributes.normal as THREE.BufferAttribute;
    let up = 0;
    for (let i = 0; i < n.count; i++) up += n.getY(i);
    expect(up / n.count).toBeGreaterThan(0.5);
    a.dispose(); b.dispose();
  });

  it('prunes leaf cards that stand alone away from the crown', () => {
    // Twenty overlapping 4-vertex cards in a crown and one stray card far off.
    const positions: number[] = [], indices: number[] = [];
    const card = (x: number, y: number, z: number) => {
      const base = positions.length / 3;
      positions.push(x, y, z, x + 0.3, y, z, x, y + 0.3, z, x + 0.3, y + 0.3, z);
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    };
    for (let i = 0; i < 20; i++) card(Math.cos(i) * 0.5, 3 + Math.sin(i * 1.7) * 0.4, Math.sin(i) * 0.5);
    card(4, 3, 0);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    expect(pruneStrayCards(geometry, 4, 0.9, 3)).toBe(2);
    expect(geometry.index!.count).toBe(20 * 6);
    geometry.dispose();
  });

  it('lays puddles level with feathered shores', () => {
    const blobs = puddleBlobs([[0, -2, 1, 0.5], [3, -4, 0.6, 0.6]], () => -0.2, 24);
    expect(blobs.attributes.position.count).toBe(2 * 25);
    const y = blobs.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < y.count; i++) expect(y.getY(i)).toBeCloseTo(-0.2);
    const edge = blobs.getAttribute('aEdge') as THREE.BufferAttribute;
    expect(edge.getX(0)).toBe(0); expect(edge.getX(1)).toBe(1);
    // Pools only where `pool` is positive: two separate stretches here.
    const ruts = rutPuddles(t => new THREE.Vector2(0, -t * 10), () => 0, () => 0.2, t => (t < 0.3 || t > 0.6 ? 1 : -1), 20);
    expect(finite(ruts)).toBe(true);
    expect(ruts.index!.count).toBeGreaterThan(0);
    blobs.dispose(); ruts.dispose();
  });
});
