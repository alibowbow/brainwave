import { verge } from './valley/verge';
import * as THREE from 'three';
import type { SceneContent } from '../types';
import { bakeEarth } from '../../shared/countryside/ground';
import { drawMoonShade, nightLight, type Caster } from '../../shared/countryside/light';
import { bank, eye, farm, fieldTexture, gate, handLight, lamp, lane, shoulder, type Valley } from './valley/land';
import { landscape } from './valley/landscape';
import { riceFields } from './valley/rice';
import { homestead } from './valley/homestead';
import { summerAir } from './valley/air';

/** Shallow rice paddies on a quiet mountain pass. Everything below the
 * distant ridgeline sits in the same metre-scale space, including the
 * lights, water, rice, and the raised walk that winds between plots. */
export function createRuralScene(renderer?: THREE.WebGLRenderer): SceneContent {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.075, 215);
  scene.userData.exposure = 1.08;
  const pending: Promise<void>[] = [];
  function image(file: string) {
    const loader = new THREE.TextureLoader();
    let texture!: THREE.Texture;
    pending.push(
      new Promise<void>((resolve, reject) => {
        texture = loader.load(
          import.meta.env.BASE_URL + 'immersive-worlds/valley/' + file,
          () => resolve(),
          undefined,
          () => reject(new Error('Missing valley material ' + file))
        );
      })
    );
    return texture;
  }
  // Without a renderer (tests) there is nothing to paint or to cast shadows with.
  const gpu = renderer?.capabilities ? renderer : null;
  const soil = gpu && bakeEarth(gpu);
  const flame = [0.86, 0.36, 0.1] as const;
  const uniforms: Valley['uniforms'] = {
    uSeconds: { value: 0 },
    uTouch: { value: new THREE.Vector3(0, 0, -100) },
    uAir: { value: image('ridges-1.webp') },
    uSoil: { value: soil?.texture ?? null },
    uField: { value: fieldTexture() },
    uMoon: { value: new THREE.Vector3() },
    uProjection: { value: new THREE.Vector2() },
    uCloudWind: { value: new THREE.Vector3() },
    uStarPixel: { value: 2 / 640 },
    ...nightLight({
      way: new THREE.Vector3(-0.17, 0.56, -1),
      moon: new THREE.Vector3(0.58, 0.8, 1.08),
      sky: new THREE.Vector3(0.05, 0.092, 0.145),
      ground: new THREE.Vector3(0.012, 0.02, 0.022),
      mistTint: new THREE.Vector3(0.026, 0.066, 0.108),
      mist: new THREE.Vector3(0.0125, 0.12, 5),
      // The lamp on the pole, the paper windows, the lantern at the gate, the one in reach.
      lamps: [
        { at: [lamp.x, 3.95, -lamp.depth], radius: -1.7, tint: [21, 9.6, 3.1] },
        { at: [farm.x + 3.1 * Math.sin(farm.yaw), 1.7, -farm.depth + 3.1 * Math.cos(farm.yaw)], radius: 1.5, tint: [7.5, 2.9, 0.72] },
        { at: [gate.x, 1.66, -gate.depth - 1.01], radius: 0.34, tint: [1.1, 0.4, 0.09] },
        { at: [handLight.x, 0.963, -handLight.depth], radius: 0.24, tint: [...flame] },
      ],
    }),
  };
  const casters: Caster[] = [];
  const valley = { scene, uniforms, casters };
  landscape(valley);
  homestead(valley);
  riceFields(valley);
  verge(valley);
  summerAir(valley);
  // The moon stands still, so its shadows are drawn once.
  const shade = gpu && drawMoonShade(gpu, uniforms, casters, new THREE.Box3(new THREE.Vector3(-19, -0.1, -42), new THREE.Vector3(23, 1.2, 1)));
  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.45);
  const hit = new THREE.Vector3();
  const viewport = new THREE.Vector2();
  let eyeHeight = eye;
  return {
    scene,
    camera,
    ready: Promise.all(pending).then(() => undefined),
    post: {
      exposure: 1.08,
      aoStrength: 0,
      bloomThreshold: 0.06,
      bloomStrength: 0.125,
      contrast: 1.015,
      saturation: 1.025,
      grain: 0.009,
      vignette: 0.24,
    },
    resize(aspect) {
      camera.aspect = aspect;
      const tall = 1 - THREE.MathUtils.smoothstep(aspect, 0.48, 1.63);
      const wide = THREE.MathUtils.smoothstep(aspect, 1.89, 3.5);
      const narrow = 1 - THREE.MathUtils.smoothstep(aspect, 0.38, 0.62);
      // Leave room for the moon and both eaves even on a narrow cover display.
      const horizontalFit = THREE.MathUtils.radToDeg(2 * Math.atan(0.472 / aspect));
      camera.fov = Math.max(55 + 21 * tall - 13 * wide + 4 * narrow, Math.min(106, horizontalFit));
      eyeHeight = eye + 0.66 * (1 - THREE.MathUtils.smoothstep(aspect, 0.52, 0.94));
      camera.position.set(0, eyeHeight, 0);
      camera.rotation.set(-0.062 - 0.028 * tall, -0.003 - 0.153 * tall - 0.020 * narrow, 0, 'YXZ');
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      // Calibrate the angular radius against the 76px moon in the 1859×846 dome.
      const sy = 1.76 - 0.53 * tall + 0.46 * wide;
      const sx = sy * (0.46 + wide * 0.016 - tall * 0.035);
      uniforms.uProjection.value.set(sx, sy);
      // Size the star halos in CSS pixels, independent of render resolution.
      uniforms.uStarPixel.value = 2 / Math.max(350, renderer?.getSize(viewport).y ?? 640);
      const az = -0.0673 / (sx - 0.0673 * 0.25),
        el = 0.533 / sy;
      uniforms.uMoon.value.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    },
    lean(yaw, pitch) {
      camera.position.set(-yaw * 1.18, eyeHeight + pitch * 0.72, 0);
    },
    update(time) {
      uniforms.uSeconds.value = time;
      const flicker = 0.97 + 0.031 * Math.sin(time * 3.3) + 0.021 * Math.cos(time * 7.03);
      uniforms.uLampTint.value[3].set(...flame).multiplyScalar(flicker);
      // Bound the excursion of the non-tiling banks. Only the seamless
      // vapour layer wraps. All three stop with the scene clock.
      uniforms.uCloudWind.value.set(
        .046 * Math.sin(.021 * time) + .009 * Math.sin(.043 * time),
        .033 * Math.sin(.026 * time),
        (time * .0042) % 1
      );
    },
    dispose() { soil?.dispose(); shade?.dispose(); },
    interact(ndc) {
      ray.setFromCamera(ndc, camera);
      if (!ray.ray.intersectPlane(plane, hit)) return null;
      const d = -hit.z;
      if (d < 0.5 || d > 21 || Math.abs(hit.x - lane(d)) < shoulder(d) * 0.86) return null;
      uniforms.uTouch.value.set(hit.x, hit.z, uniforms.uSeconds.value);
      return {
        scene: 'nature:rural_summer_night',
        type: 'grass',
        strength: 0.28,
        position: [hit.x, bank(d, 1) + 0.33, hit.z],
      };
    },
  };
}
