import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createSleepRoomWorld } from '../sleepRoom';
import { makeBed } from './bedding';
import { hangCurtains } from './furnish';
import { BED, ROOM } from './plan';
import { planLights, trace, type Block } from './roomLights';
import { facing, reachOf } from './stillRoom';
import { lampShape } from './tabletop';

// What can be checked without a GPU: shapes, light bookkeeping and framing. Looks are judged with qa/sleep-review.mjs.

const block: Block = { min: new THREE.Vector3(-1, 0, 0), max: new THREE.Vector3(0, .6, 2), color: new THREE.Color('#888') };

describe('still pictures', () => {
  it('reach past every edge of the resting view, so a drag never shows an unlit rim', () => {
    const camera = new THREE.PerspectiveCamera(47, 1.6);
    const [x0, y0, x1, y1] = reachOf(camera.projectionMatrix, 1280, 800);
    expect(x0).toBeLessThan(0); expect(y0).toBeLessThan(0); expect(x1).toBeGreaterThan(1280); expect(y1).toBeGreaterThan(800);
    // The spare is a margin, not another screenful.
    expect((x1 - x0) * (y1 - y0)).toBeLessThan(1280 * 800 * 2.5);
  });

  it('keep triangles that face the eye and drop hidden or distant ones', () => {
    const camera = new THREE.PerspectiveCamera(50, 1, .1, 50); camera.position.set(0, 0, 5); camera.updateMatrixWorld();
    const view = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse.copy(camera.matrixWorld).invert());
    const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0, 90, 0, 0, 91, 0, 0, 90, 1, 0]);
    const front = [0, 1, 2], back = [0, 2, 1], beyond = [3, 4, 5];
    expect([...facing(positions, new Uint32Array([...front, ...back, ...beyond]), new Uint8Array(3), camera.position, view)]).toEqual(front);
    expect(facing(positions, new Uint32Array(back), new Uint8Array([1]), camera.position, view).length).toBe(3);
  });
});

describe('light paths', () => {
  it('land on furniture before the shell behind it', () => {
    const down = trace(new THREE.Vector3(-.5, 2, 1), new THREE.Vector3(0, -1, 0), [block]);
    expect(down.point.y).toBeCloseTo(.6); expect(down.normal.y).toBe(1);
    const side = trace(new THREE.Vector3(1, 1, 1), new THREE.Vector3(1, 0, 0), [block]);
    expect(side.point.x).toBeCloseTo(ROOM.x1); expect(side.normal.x).toBe(-1);
  });

  it('give a repeatable, finite plan that stays inside the room', () => {
    const plan = () => planLights(lampShape(new THREE.Vector3(1.3, 0, .16)), [block]), one = plan(), two = plan();
    const all = [...one.lamp, ...one.night, ...one.moon];
    expect(all.length).toBeGreaterThan(100); expect(all.length).toBeLessThan(280);
    expect([...two.lamp, ...two.night, ...two.moon].map(l => l.color.toArray())).toEqual(all.map(l => l.color.toArray()));
    for (const light of all) {
      for (const n of [...light.position.toArray(), ...light.direction.toArray(), ...light.color.toArray(), ...light.camera.matrixWorldInverse.elements]) expect(Number.isFinite(n)).toBe(true);
      expect(Math.min(...light.color.toArray())).toBeGreaterThanOrEqual(0);
      if (light.kind !== 'far') { expect(light.position.x).toBeGreaterThan(ROOM.x0 - .01); expect(light.position.x).toBeLessThan(ROOM.x1 + .01); expect(light.position.y).toBeGreaterThan(-.01); }
    }
  });
});

describe('the bed', () => {
  it('is made flat: the quilt rests on the mattress without humps and hangs over its edges', () => {
    const { quilt, throwOver } = makeBed((geometry, material) => new THREE.Mesh(geometry, material), { lit: true });
    for (const mesh of [quilt, throwOver]) {
      const at = mesh.geometry.attributes.position; let sunk = 0, over = 0;
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i);
        expect(Number.isFinite(x + y + z)).toBe(true);
        if (x > BED.x0 + .1 && x < BED.x1 - .1 && z > BED.z0 + .1 && z < BED.z1 - .4) { over++; if (y < BED.top) sunk++; }
      }
      expect(over).toBeGreaterThan(1000); expect(sunk).toBe(0);
    }
    quilt.geometry.computeBoundingBox(); const box = quilt.geometry.boundingBox!;
    expect(box.min.y).toBeLessThan(BED.top - .15); expect(box.min.y).toBeGreaterThan(-.03); expect(box.max.y).toBeLessThan(BED.top + .07);
  }, 30_000);
});

describe('the heavy curtains', () => {
  it('hang in folds that are seen whole from the seat, so no sliver thinner than a pixel breaks up along them', () => {
    const cloths: THREE.Mesh[] = [], eye = new THREE.Vector3(.17, 1.36, 3.05);
    hangCurtains((geometry, material) => { const mesh = new THREE.Mesh(geometry, material as THREE.Material); cloths.push(mesh); return mesh; }, { lit: true });
    const curtains = cloths.filter(mesh => mesh.name === 'sleep-curtain'); expect(curtains).toHaveLength(2);
    for (const { geometry } of curtains) {
      const at = geometry.attributes.position, uv = geometry.attributes.uv; let steps = 0, back = 0;
      const seen = (i: number) => (at.getX(i) - eye.x) / (eye.z - at.getZ(i));
      for (let i = 1; i < at.count; i++) if (uv.getY(i) === uv.getY(i - 1)) { steps++; if (seen(i) < seen(i - 1)) back++; }
      expect(steps).toBeGreaterThan(5000); expect(back / steps).toBeLessThan(.03);
    }
  });
});

describe('수면 준비', () => {
  it('keeps lamp and curtains within reach of a tap on every shape of screen', () => {
    const world = createSleepRoomWorld();
    for (const aspect of [390 / 844, .75, 1.1, 16 / 10, 21 / 9]) {
      world.resize(aspect); world.update(8, 0); world.scene.updateMatrixWorld(true); world.camera.updateMatrixWorld();
      const seen = new Map<string, THREE.Vector3>();
      world.scene.traverse(object => { if (object.userData.cozyAction) seen.set(object.userData.cozyAction, object.getWorldPosition(new THREE.Vector3()).project(world.camera)); });
      for (const action of ['lamp', 'curtain']) { const p = seen.get(action)!; expect(Math.abs(p.x), `${action} at ${aspect}`).toBeLessThan(.95); expect(Math.abs(p.y), `${action} at ${aspect}`).toBeLessThan(.95); }
    }
    world.dispose?.();
  }, 30_000);
});
