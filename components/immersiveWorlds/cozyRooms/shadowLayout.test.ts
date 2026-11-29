import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createHearthWorld } from './hearth';
import { createSleepRoomWorld } from './sleepRoom';
import { createNapTerraceWorld } from './napTerrace';
import { createWinterLodgeWorld } from './winterLodge';
import type { WorldBuild } from './contracts';

/** Shadow-casting lights whose maps redraw only on request. */
function staticShadows(world: WorldBuild) {
  const lights: THREE.LightShadow[] = [];
  world.scene.traverse((object) => {
    const light = object as THREE.DirectionalLight;
    if (light.isLight && light.castShadow && light.shadow && !light.shadow.autoUpdate) lights.push(light.shadow);
  });
  return lights;
}

// [world, whether the portrait layout moves shadow casters]
const worlds: Array<[string, () => WorldBuild, boolean]> = [
  ['relax', createHearthWorld, true],
  ['sleep_prep', createSleepRoomWorld, false],
  ['power_nap', createNapTerraceWorld, true],
  ['nature:winter_lodge', createWinterLodgeWorld, true],
];

describe('cozy rooms redraw shadow maps only when a resize moves casters', () => {
  it.each(worlds)('%s', (_id, factory, portraitMoves) => {
    const world = factory();
    const shadows = staticShadows(world);
    expect(shadows.length).toBeGreaterThan(0);
    // Laid out landscape (as init does): maps are requested once.
    world.resize(16 / 10);
    expect(shadows.some((shadow) => shadow.needsUpdate)).toBe(true);
    shadows.forEach((shadow) => { shadow.needsUpdate = false; });
    // Same layout, other size: nothing moved, nothing to redraw.
    world.resize(16 / 10);
    world.resize(21 / 9);
    expect(shadows.some((shadow) => shadow.needsUpdate)).toBe(false);
    // The portrait switch moves props where the layout does.
    world.resize(390 / 844);
    expect(shadows.some((shadow) => shadow.needsUpdate)).toBe(portraitMoves);
    world.dispose?.();
  }, 60_000);
});
