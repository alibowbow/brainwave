import * as THREE from 'three';
import type { WorldContent } from '../types';
import { supportsHdrTargets } from '../../shared/render/hdrPipeline';
import { Backdrop } from './morning/backdrop';
import { chimneys, createFarLand } from './morning/farLand';
import { createGarden } from './morning/garden';
import { createSunlight } from './morning/kit';
import { SEAT_Z } from './morning/layout';
import { createButterflies, createMotes, createSmoke, createSteam, createSwallows, createTea } from './morning/life';
import { bakePorchProbe, createPorch } from './morning/porch';
import { createCloudTiles, SUN_COLOR } from './morning/sky';
import { createDappleTile, createLinenTile, createNoiseTile, createStoneTile, createWoodTile } from './morning/tiles';

export function createMorningPorch(scene: THREE.Scene, camera: THREE.PerspectiveCamera): WorldContent {
  const time = { value: 0 };
  const far = createFarLand(), clouds = createCloudTiles(), noise = createNoiseTile(), stone = createStoneTile(), wood = createWoodTile(), dapple = createDappleTile(), linen = createLinenTile();
  const tiles = [clouds, noise, stone, wood, dapple, linen];
  const backdrop = new Backdrop(far, clouds.uniforms, noise.texture, time);
  const garden = createGarden(noise.texture, stone.texture, time);
  const porch = createPorch({ wood: wood.texture, noise: noise.texture, linen: linen.texture, dapple: dapple.texture, leaf: garden.leaf, time }), sun = createSunlight(SUN_COLOR, 5.6);
  scene.add(garden.root, porch.root, sun, sun.target, new THREE.HemisphereLight(new THREE.Color(0.62, 0.76, 1.0), new THREE.Color(0.32, 0.34, 0.16), 2.0), backdrop.mesh);
  const warm = SUN_COLOR.clone();
  const tea = createTea(noise.texture, porch.light, warm.clone().multiplyScalar(5.6)), steam = createSteam(noise.texture, porch.light, warm.clone().multiplyScalar(0.85), new THREE.Color(0.42, 0.46, 0.50));
  // The bowl with a finger's breadth around it, so a tap need not be exact.
  const reach = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.10, 20), new THREE.MeshBasicMaterial({ visible: false })); reach.position.y = 0.05;
  porch.cup.add(tea.mesh, steam.group, reach);
  const butterflies = createButterflies();
  scene.add(butterflies.group, createSwallows(time), createSmoke(noise.texture, time, chimneys()), createMotes(porch.light, warm.clone().multiplyScalar(0.9)));
  const mirrors = [...porch.mirrors, ...garden.glazed, tea.material];
  let touchedAt = -1e3;
  let probe: THREE.WebGLRenderTarget | null = null;
  let type: THREE.TextureDataType = THREE.HalfFloatType;
  return {
    interactionTargets: [reach],
    interact(hit, now) {
      touchedAt = now;
      const at = tea.mesh.worldToLocal(hit.point.clone()); tea.touch(at.x, at.y, now);
    },
    post: { exposure: 1.05, bloomStrength: 0.05, aoStrength: 0.7, aoRadius: 0.5, saturation: 1.04, contrast: 1.03, vignette: 0.14, grain: 0 },
    prepare(renderer) {
      if (!supportsHdrTargets(renderer)) type = THREE.UnsignedByteType;
      for (const tile of tiles) tile.draw(renderer);
      far.draw(renderer); garden.draw(renderer);
      probe = bakePorchProbe(renderer);
      for (const material of mirrors) { material.envMap = probe.texture; material.needsUpdate = true; }
    },
    resize(aspect) {
      const tall = aspect < 0.8;
      camera.position.set(0, 1.66, SEAT_Z);
      camera.fov = tall ? 58 : 50; camera.far = 900;
      camera.rotation.set(THREE.MathUtils.degToRad(tall ? -12 : -9), 0, 0, 'YXZ');
      camera.updateProjectionMatrix();
      // A low, wide window sees less of the table's near edge: set it back a little.
      porch.ground(tall ? 0 : -0.2);
      garden.frame(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * aspect);
    },
    beforeFrame(renderer, view, still) { backdrop.refresh(renderer, view, type, still); },
    update(now) {
      time.value = now; tea.update(now); butterflies.update(now);
      // A touch stirs the tea and lets out a breath of steam.
      const since = now - touchedAt;
      steam.strength.value = 1 + (since >= 0 && since < 6 ? 0.55 * Math.exp(-since * 0.7) * Math.min(1, since * 3) : 0);
    },
    dispose() { garden.dispose(); backdrop.dispose(); far.dispose(); probe?.dispose(); for (const tile of tiles) tile.dispose(); },
  };
}
