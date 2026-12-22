import * as THREE from 'three';
import { boulderGeometry } from '../../shared/render/rockGeometry';
import { plant } from '../../shared/render/garden';
import { lights } from '../../shared/render/lanterns';
import { noise3, seeded } from '../../shared/render/noise';
import { createPool } from './environment';
import { createGorgeMaps } from './waterfallBake';
import { createBoil, createFalls, createMist, createSpray, type FallShape, type FlowUniforms } from './waterfallFlow';
import { linkPoolMaps, WATERFALL_POOL_FRAGMENT, waterfallPoolUniforms } from './waterfallPool';
import { createGorgeAir } from './waterfallMist';
import { createNearFerns, createPlantMaps, createPlants } from './waterfallPlants';
import { gorgeStone, type GorgeSurface } from './waterfallRock';
import { createGorgeSky } from './waterfallSky';
import { LAYERS, StillStone } from './waterfallStill';
import { buildGorgeWall, buildValleyFloor, groundHeight, LIP, POOL_Y } from './waterfallTerrain';
import { bakeWaterfallTextures } from './waterfallTextures';
import type { WorldContent } from './types';

// Loose things of their own near the viewer; the engine's rays for touch pass them by.
const NEAR_LAYER = LAYERS.near;
const SUN_TOWARD = new THREE.Vector3(-12, 30, 17).normalize();
// The valley breeze that carries spray and mist toward the outlet (m/s).
const WIND = new THREE.Vector3(.14, 0, .18);

/** Slow, aperiodic swell of the fall's flow; spray, mist and ripples follow it. */
export function fallSurge(time: number) {
  return THREE.MathUtils.clamp(.5 + .32 * Math.sin(time * .53 + .4) * Math.sin(time * .21 + 1.3) + .18 * Math.sin(time * 1.37), 0, 1);
}

/** Original geometry/materials. Metres, Y up; the observer rests above the pool's near lip. */
export function createWaterfall(renderer: THREE.WebGLRenderer): WorldContent {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#bcd6e6');
  const camera = new THREE.PerspectiveCamera(56, 1, .06, 160);
  camera.layers.enable(NEAR_LAYER); camera.layers.enable(LAYERS.view);
  const target = new THREE.Vector3(.7, 6.7, -21);
  const time = { value: 0 };
  const random = seeded(83111);
  const maps = createGorgeMaps(), textures = bakeWaterfallTextures(renderer);
  const occluders: THREE.Object3D[] = [], rock: THREE.Mesh[] = [];
  const sky = createGorgeSky(time, SUN_TOWARD, maps);
  scene.add(sky.still, sky.view, sky.mirror);

  const heaven = new THREE.HemisphereLight('#cfe6f7', '#7d8060', 2.0);
  scene.add(heaven);
  const sun = new THREE.DirectionalLight('#ffeccc', 6.4);
  sun.position.copy(SUN_TOWARD).multiplyScalar(45).add(new THREE.Vector3(0, 6, -12));
  sun.target.position.set(0, 6, -12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 32, bottom: -30, near: 1, far: 110 });
  sun.shadow.normalBias = .12; sun.shadow.bias = -.0004; sun.shadow.radius = 2.5;
  // Stone and forest hold still at this scale, so their shadow is drawn once.
  sun.shadow.autoUpdate = false; sun.shadow.needsUpdate = true;
  scene.add(sun, sun.target);

  // The sunlit right wall throws warm light back into the shade opposite.
  const bounce = new THREE.DirectionalLight('#e2cfa4', .85);
  bounce.position.set(16, 5, 4); bounce.target.position.set(0, 6, -14);
  scene.add(bounce, bounce.target);

  const wall = buildGorgeWall();
  const foot = new THREE.Vector3(LIP.x + .1, .3, -22);
  const flow: FlowUniforms = {
    time, surge: { value: fallSurge(0) }, toSun: { value: SUN_TOWARD.clone() },
    // Radiance of white water in the key light and under open sky.
    sunColor: { value: new THREE.Color(1.0, .95, .85).multiplyScalar(1.5) }, skyColor: { value: new THREE.Color(.27, .37, .48) },
    fogColor: { value: new THREE.Color('#a9c6d4') }, fogDensity: { value: .006 },
    foot: { value: foot }, sideFeet: { value: [new THREE.Vector3(), new THREE.Vector3()] }, wind: { value: WIND.clone() },
    viewport: { value: new THREE.Vector2(1280, 800) },
  };
  // Back to front. The second and fourth are the side falls that spray, the fifth is the main body.
  const MAIN = 4;
  const left = wall.arcNear(-6.4, -21.5), right = wall.arcNear(7.6, -20.5);
  const sheets: FallShape[] = [
    { arc: wall.centre, top: 'rim', base: .1, width: LIP.half * 2 - .3, spread: .3, throw: 1.35, clear: .06, seed: .37, density: 1, kind: 0 },
    { arc: left, top: 13.2, base: .5, width: 1.5, spread: .7, throw: .5, clear: .05, seed: 6.6, density: .9, kind: 3 },
    { arc: left - 2.3, top: 9.4, base: .7, width: .8, spread: .8, throw: .4, clear: .05, seed: 8.1, density: .8, kind: 3 },
    { arc: right, top: 10.6, base: .6, width: 1.3, spread: .6, throw: .5, clear: .05, seed: 7.9, density: .9, kind: 3 },
    { arc: wall.centre, top: 'rim', base: .1, width: LIP.half * 2 - .5, spread: .36, throw: 1.55, clear: .16, seed: 1.7, density: 1, kind: 1 },
    { arc: wall.centre - LIP.half + .1, top: 'rim', base: .1, width: .7, spread: .9, throw: 1.3, clear: .12, seed: 4.1, density: .9, kind: 3, drift: -.5 },
    { arc: wall.centre + LIP.half - .1, top: 'rim', base: .1, width: .7, spread: .9, throw: 1.3, clear: .12, seed: 5.3, density: .9, kind: 3, drift: .5 },
    { arc: wall.centre, top: 'rim', base: .1, width: LIP.half * 2 - .9, spread: .5, throw: 1.95, clear: .3, seed: 2.9, density: .9, kind: 2 },
  ];
  const falls = createFalls(sheets, wall, maps, flow);
  foot.copy(falls.landings[MAIN]).setY(.3);
  flow.sideFeet.value = [falls.landings[1].clone(), falls.landings[3].clone()];

  const surface: GorgeSurface = { maps, skyColor: { value: new THREE.Color(.62, .82, 1.0) }, fall: { value: new THREE.Vector3(foot.x, LIP.y, foot.z) }, detail: { value: 1 } };
  const cliff = new THREE.Mesh(wall.geometry, gorgeStone(surface, { key: 'wall', moss: .95 }));
  cliff.name = 'gorge-wall'; cliff.castShadow = cliff.receiveShadow = true;
  scene.add(cliff);
  const floor = buildValleyFloor(wall, SUN_TOWARD);
  const ground = new THREE.Mesh(floor.geometry, gorgeStone(surface, { key: 'floor', moss: 1.25, gravel: true }));
  ground.name = 'valley-floor'; ground.receiveShadow = true;
  scene.add(ground);
  occluders.push(cliff, ground); rock.push(ground, cliff);

  const poolUniforms = waterfallPoolUniforms(textures, floor, flow);
  const pool = createPool(renderer, scene, {
    width: 35, depth: 43, y: POOL_Y, color: '#2a8a7f', position: [.5, POOL_Y, -6.5], distortion: .88,
    clear: { deepColor: '#0b4a4c', glow: { x: foot.x, z: foot.z, radius: 4.2, color: new THREE.Color(.42, .78, .74) }, lightDirection: SUN_TOWARD, glint: 5 },
    surface: { fragmentShader: WATERFALL_POOL_FRAGMENT, uniforms: poolUniforms },
  });
  linkPoolMaps(poolUniforms, maps);

  scene.add(falls.mesh);
  scene.add(createBoil(textures, flow, new THREE.Vector2(5.2, 2.6), .04));
  const spray = createSpray({ plunge: 1700, edge: 420, side: 240, floating: 260 }, { x: foot.x, top: LIP.y, z: foot.z - 4, half: LIP.half, height: LIP.y, throw: 1.55 }, flow, random);
  spray.mesh.layers.set(NEAR_LAYER); scene.add(spray.mesh);
  const billows = createMist({ plunge: 60, side: 14 }, textures, flow, random, POOL_Y);
  billows.mesh.layers.set(NEAR_LAYER); scene.add(billows.mesh);

  addBoulders();
  const plantMaps = createPlantMaps(), plants = createPlants(wall, plantMaps, time, SUN_TOWARD);
  scene.add(plants.group);
  const ferns = createNearFerns([
    { at: [-2.35, .42, 3.5], size: 1.35, lean: [.35, -.2] }, { at: [-3.6, .5, 4.3], size: 1.5, lean: [.2, -.1] }, { at: [-4.9, .35, 1.2], size: 1.5, lean: [.3, 0] }, { at: [-2.05, .2, 1.95], size: .8, lean: [.2, .1] },
    { at: [2.75, .45, 4.0], size: 1.3, lean: [-.35, -.2] }, { at: [4.0, .5, 3.6], size: 1.6, lean: [-.25, -.1] }, { at: [5.5, .45, .4], size: 1.6, lean: [-.3, 0] },
  ], time);
  ferns.layers.set(NEAR_LAYER); scene.add(ferns);
  // A flowering branch leans in overhead; small blooms sit in the moss at the viewer's feet.
  plant(scene, time, 411, garden => {
    garden.branch([-8.4, 7.8, .24], [-1.35, 7.0, .47], .64, 1.24, 43, ['#292a1a', '#3a6a2c', '#fff3d8'], .17);
    garden.meadow([-3.5, .28, 4.6], [1.1, .7], .55, 46, ['#21421c', '#6f9a35', '#fff6e2'], .1);
    garden.meadow([3.9, .3, 4.9], [1.0, .7], .55, 46, ['#21421c', '#6f9a35', '#ffd9c2'], .1);
  })?.layers.set(NEAR_LAYER);

  function addBoulders() {
    const shapes = [[177, 15], [232, 15], [311, 10], [407, 10], [523, 10], [311, 4], [407, 4], [523, 4]].map(([seed, detail]) => {
      const geometry = boulderGeometry(seed, detail), position = geometry.attributes.position, normal = geometry.attributes.normal;
      const field = new Float32Array(position.count * 4);
      for (let i = 0; i < position.count; i++) {
        // Undersides and the foot of a stone see less sky.
        field[i * 4] = THREE.MathUtils.clamp(.42 + .34 * normal.getY(i) + .26 * position.getY(i), .1, 1);
        field[i * 4 + 1] = .05; field[i * 4 + 3] = 20;
      }
      geometry.setAttribute('aField', new THREE.BufferAttribute(field, 4));
      return geometry;
    });
    type Stone = { shape: number; at: [number, number, number]; size: [number, number, number]; turn: number };
    const stones: Stone[] = [
      // The shelf that seats the viewer, cropped by the frame.
      { shape: 0, at: [-3.0, -.32, 4.9], size: [3.0, 1.0, 2.3], turn: 2.1 }, { shape: 1, at: [3.35, -.28, 5.7], size: [2.8, 1.0, 2.2], turn: 1.0 },
      // One more at the water's edge, near enough to frame a tall phone screen.
      { shape: 0, at: [-1.7, -.3, 2.0], size: [1.05, .66, .85], turn: 4.4 }, { shape: 1, at: [2.75, -.34, 1.2], size: [.95, .62, .8], turn: 2.9 },
      // Large stones that break the pool into depth planes.
      { shape: 2, at: [-4.6, -.1, -3.4], size: [1.5, .85, 1.2], turn: .4 }, { shape: 3, at: [4.9, -.05, -5.6], size: [1.7, 1.0, 1.4], turn: 2.6 },
      { shape: 4, at: [3.3, -.18, -9.8], size: [1.0, .62, .8], turn: 1.3 }, { shape: 3, at: [-5.6, .1, -11.6], size: [2.0, 1.35, 1.6], turn: 4.1 },
      { shape: 2, at: [-3.5, -.12, -16.6], size: [1.3, .8, 1.0], turn: 5.2 }, { shape: 4, at: [6.6, .25, -14.6], size: [2.1, 1.6, 1.8], turn: .9 },
      { shape: 2, at: [5.1, .1, -20.6], size: [1.7, 1.2, 1.3], turn: 2.2 }, { shape: 3, at: [-4.4, .15, -21.4], size: [1.6, 1.3, 1.3], turn: 3.3 },
      { shape: 4, at: [6.9, .4, -20.8], size: [1.5, 1.5, 1.3], turn: 5.7 }, { shape: 4, at: [-6.6, .4, -19.2], size: [1.6, 1.3, 1.5], turn: 1.9 },
    ];
    // Scree and river stones: thickest along the waterline and under the walls.
    for (let i = 0; i < 1400 && stones.length < 190; i++) {
      const x = -13 + random() * 27, z = 7 - random() * 32, y = groundHeight(x, z);
      const shore = Math.exp(-Math.pow((y - .05) / .35, 2)), scree = THREE.MathUtils.smoothstep(y, 1.2, 3);
      if (random() > shore * .9 + scree * .35 || y < -.7 || (Math.hypot(x, z - 8.4) < 3.2)) continue;
      const size = .12 + Math.pow(random(), 2.4) * (.75 + scree * .7);
      stones.push({ shape: (size > .45 ? 2 : 5) + Math.floor(random() * 3), at: [x, y + size * .12, z], size: [size * (.9 + random() * .6), size * (.6 + random() * .35), size * (.8 + random() * .5)], turn: random() * 6.28 });
    }
    const material = gorgeStone(surface, { key: 'boulder', moss: 1.05, tile: 2.1, wet: .08 });
    const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), euler = new THREE.Euler();
    shapes.forEach((geometry, shape) => {
      const own = stones.filter(stone => stone.shape === shape);
      const mesh = new THREE.InstancedMesh(geometry, material, own.length);
      own.forEach((stone, i) => {
        euler.set(noise3(stone.turn * 9, 1, 2) * .3, stone.turn, noise3(3, stone.turn * 9, 1) * .3);
        mesh.setMatrixAt(i, matrix.compose(new THREE.Vector3(...stone.at), quaternion.setFromEuler(euler), new THREE.Vector3(...stone.size)));
      });
      mesh.castShadow = mesh.receiveShadow = true; mesh.name = 'river-stones';
      mesh.computeBoundingSphere();
      scene.add(mesh); rock.unshift(mesh);
      if (shape < 2) occluders.push(mesh);
    });
  }

  // Specks of pollen and fine spray turning slowly in the sun.
  lights(scene, time, 414, { center: [.8, 2.2, -9], spread: [5.5, 2.4, 9], count: 90, radius: .045, color: '#fff3d6', power: 1.1, drift: .7 }).layers.set(NEAR_LAYER);

  const [x0, z0, x1, z1] = [.5 - 17.5, -6.5 - 21.5, .5 + 17.5, -6.5 + 21.5];
  const still = new StillStone({
    scene, camera, target, meshes: [...rock, plants.trunks], lights: [heaven, sun, bounce], view: plants.view, mirror: plants.mirror, readers: { view: sky.view.material, mirror: sky.mirror.material },
    water: { y: POOL_Y, corners: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => new THREE.Vector3(x, POOL_Y, z)), mirror: pool.mesh.getRenderTarget() },
    onMirror(drawing) { surface.detail.value = drawing ? 0 : 1; },
    onShadow() { plants.dropShadow(); },
  });
  // The mirror is drawn ahead of the view, not in the middle of it: a phone's GPU
  // would otherwise have to put the half-finished view away and fetch it back.
  const reflect = pool.mesh.onBeforeRender;
  pool.mesh.onBeforeRender = () => {};
  scene.onBeforeRender = (live, _scene, eye, into) => {
    if (still.drawing) return;
    if (eye !== camera) { still.reflect(eye); return; }
    still.prepare(live, into as unknown as THREE.WebGLRenderTarget | null);
    still.frameMirror(camera);
    reflect.call(pool.mesh, live, scene, camera, pool.mesh.geometry, pool.mesh.material, null as unknown as THREE.Group);
  };

  // What hides most and costs least comes first, so little is shaded that is not seen; the sky fills what is left.
  const order: Record<string, number> = { 'still-plate': -9, 'near-ferns': -8, 'botanical-detail': -8, 'still-stone': -7, 'gorge-plants': -6, 'mirrored-plants': -6, 'deepwater-reflective-pool': -5, 'still-sky': 0, 'gorge-sky': 0, 'mirrored-sky': 0 };
  scene.traverse(object => { if (object.name in order) object.renderOrder = order[object.name]; });

  // Touch meets the full stone, which only the still pictures' eye sees.
  const touch = new THREE.Raycaster(); touch.layers.enableAll();
  let lastTap = -100;
  return {
    scene, camera, target,
    post: { air: ['#a9c6d4', 20, 60, .22], exposure: .92, bloomStrength: .07, aoStrength: 1, aoRadius: .9, saturation: 1.1, contrast: 1.16, shadowTint: [.96, 1.0, 1.04], highlightTint: [1.03, 1.01, .97], vignette: .34, grain: .02 },
    createVolume: () => createGorgeAir(renderer, maps, floor, flow, { top: LIP.y, half: LIP.half, lipZ: foot.z - 3.6 }, billows.veils),
    prepare(live) { maps.draw(live); plantMaps.draw(live); },
    // The marched air carries its own billows; without it, denser ones stand in the scene. The mirror always sees these.
    setPostActive(active) {
      billows.mesh.material.uniforms.uOpacity.value = active ? .05 : .13;
      billows.mesh.layers.set(LAYERS.mirror);
      if (!active) billows.mesh.layers.enable(LAYERS.view);
    },
    update(now) { time.value = now; flow.surge.value = fallSurge(now); pool.update(now); },
    interact(ray, now) {
      if (now - lastTap < .55) return null;
      const hit = ray.intersectObject(pool.mesh, false)[0];
      if (!hit || hit.distance > 23 || Math.abs(hit.point.x) > 5.7 || hit.point.z < -18 || hit.point.z > 7.5) return null;
      touch.set(ray.ray.origin, ray.ray.direction);
      const obstruction = touch.intersectObjects(occluders, false)[0];
      if (obstruction && obstruction.distance < hit.distance - .03) return null;
      lastTap = now;
      pool.ripple(hit.point.x, hit.point.z, now);
      return { world: 'waterfall', kind: 'pool-ripple', strength: .22, pan: THREE.MathUtils.clamp(hit.point.x / 8, -.55, .55) };
    },
    resize(aspect) {
      const portrait = aspect < .82;
      camera.position.set(portrait ? .40 : 0, portrait ? 2.05 : 2.15, portrait ? 8.8 : 8.4);
      camera.fov = portrait ? 62 : aspect > 2 ? 52 : 56;
      camera.aspect = aspect; camera.updateProjectionMatrix(); camera.lookAt(target);
      const canvas = renderer.domElement, height = canvas.height || 800;
      flow.viewport.value.set(canvas.width || Math.round(height * aspect), height);
      spray.setPixelScale(typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1);
    },
    dispose() {
      scene.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
      pool.dispose(); textures.dispose(); maps.dispose(); billows.veils.geometry.dispose(); plantMaps.dispose(); plants.dispose(); still.dispose();
    },
  };
}
