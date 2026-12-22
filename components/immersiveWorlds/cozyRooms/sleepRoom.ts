import * as THREE from 'three';
import { isSoftwareRenderer, supportsHdrTargets } from '../shared/render/hdrPipeline';
import type { WorldBuild } from './contracts';
import { moonBeam, motes } from './sleep/air';
import { makeBed } from './sleep/bedding';
import { buildBedFrame, buildChair, buildRoom, buildTable, growPlant, hangCurtains, hangPicture, layRug, type Add } from './sleep/furnish';
import { createFieldView } from './sleep/fieldView';
import { BED, MOON_GATE, MOON_SEEN, MOON_TRAVEL, ROOM, SHEER_Z, type GateUniforms } from './sleep/plan';
import { LAMP_COLOUR, MOON_COLOUR, planLights, type Block } from './sleep/roomLights';
import { GAP, hangSheers } from './sleep/sheers';
import { StillRoom } from './sleep/stillRoom';
import { lampShade, lampShape, LAMP, setTable, steam } from './sleep/tabletop';

/*
 * 수면 준비: the last quiet minutes before sleep. Seen from the pillow: a
 * quilt someone has just climbed under, a lamp and a cup of tea at the
 * bedside, moonlight through sheer curtains, and rice fields beyond the window.
 *
 * The room's light is worked out once on the way in (sleep/stillRoom.ts); the
 * curtains, moonbeam, steam, clouds, wind, fireflies and branch move every frame.
 * Tap the lamp to dim it, the curtains to part them.
 */

/** Seat, view and bedside table for a wide, a squarish and a tall screen. */
const SEATS = [
  { below: .82, fov: 58, eye: [.17, 1.36, 3.05], look: [.04, 1.13, -.2], table: [.62, 0, -.5], moon: [-.098, .116] },
  { below: 1.3, fov: 52, eye: [-.02, 1.35, 3.05], look: [.04, 1.0, -.2], table: [1.16, 0, .05], moon: [-.063, .12] },
  { below: Infinity, fov: 47, eye: [-.14, 1.34, 2.98], look: [.03, .97, -.2], table: [1.32, 0, .16], moon: [-.044, .122] },
] as const;

export function createSleepRoomWorld(): WorldBuild {
  const scene = new THREE.Scene(), room = new THREE.Scene(), mode = { lit: false };
  scene.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(47, 16 / 9, .1, 40), rest = new THREE.Quaternion();
  const into = (parent: THREE.Object3D): Add => (geometry, material, shadow = true) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = shadow; mesh.receiveShadow = true; parent.add(mesh);
    return mesh;
  };
  const add = into(room), table = new THREE.Group(), put = into(table);
  room.add(table);

  buildRoom(add, mode); hangCurtains(add, mode); buildBedFrame(add, mode); layRug(add, mode);
  makeBed(add, mode);
  const chairAt = new THREE.Vector3(-2.06, 0, -1.72);
  buildChair(add, mode, chairAt, .82);
  growPlant(add, mode, new THREE.Vector3(-2.46, 0, -2.5));
  hangPicture(add, mode, 1.765, 1.66, .3, .42);
  buildTable(add, mode, put); setTable(put, mode);

  // --- What moves ------------------------------------------------------------
  const time = { value: 8 }, level = { value: 1 }, moonLevel = { value: 1 };
  const gate: GateUniforms = { uGap: { value: GAP.rest.clone() }, tBranch: { value: null }, uSway: { value: new THREE.Vector2() } };
  const moonLight = { value: new THREE.Color() }, nightLight = { value: new THREE.Color() }, lampLight = { value: new THREE.Color() }, lampAt = { value: new THREE.Vector3() };
  const moonAt = { value: new THREE.Vector2(MOON_SEEN.x, MOON_SEEN.y) }, pixel = { value: 900 };
  const fields = createFieldView({ uTime: time, uMoon: moonLight, uMoonAt: moonAt, uLamp: level, uPixel: pixel });
  gate.tBranch.value = fields.shadow;
  scene.add(fields.group);
  scene.add(hangSheers({ ...gate, uTime: time, uBreeze: { value: 1 }, uMoon: moonLight, uNight: nightLight, uLamp: lampLight, uLampAt: lampAt }));
  const bedside = new THREE.Group(), lamp = lampShade(level);
  lamp.group.position.set(LAMP.x, LAMP.bottom, LAMP.z);
  bedside.add(lamp.group, steam(time, level)); scene.add(bedside);
  const beamUniforms = { ...gate, uMoonLevel: moonLevel };
  scene.add(motes({ ...beamUniforms, uTime: time, uPixel: pixel }));

  // Unseen shapes a tap can find.
  const unseen = new THREE.MeshBasicMaterial({ visible: false });
  const lampTarget = new THREE.Mesh(new THREE.CylinderGeometry(.17, .22, .62, 12), unseen);
  lampTarget.position.set(LAMP.x, .88, LAMP.z); lampTarget.userData.cozyAction = 'lamp'; bedside.add(lampTarget);
  const curtainTarget = new THREE.Mesh(new THREE.PlaneGeometry(3.5, 2.8), unseen);
  curtainTarget.position.set(-.17, 1.42, SHEER_Z + .06); curtainTarget.userData.cozyAction = 'curtain'; scene.add(curtainTarget);

  // --- Light worked out once ---------------------------------------------------
  const box = (min: [number, number, number], max: [number, number, number], color: string): Block => ({ min: new THREE.Vector3(...min), max: new THREE.Vector3(...max), color: new THREE.Color(color) });
  const blocks = (): Block[] => [
    box([BED.x0 - .2, 0, BED.z0 - .06], [BED.x1 + .14, BED.top + .1, BED.z1], '#b9ae9f'),
    box([chairAt.x - .4, 0, chairAt.z - .4], [chairAt.x + .4, .66, chairAt.z + .4], '#9a8d7c'),
    box([table.position.x - .28, .25, table.position.z - .23], [table.position.x + .28, .59, table.position.z + .23], '#6d472d'),
  ];
  const still = new StillRoom({
    room, camera, gate: { glsl: MOON_GATE, uniforms: { ...gate } },
    lights: () => planLights(lampShape(table.position), blocks()), shade: () => lampShape(table.position),
  });
  scene.add(still.view);
  scene.onBeforeRender = (renderer, _scene, eye, into) => {
    const target = into as unknown as THREE.WebGLRenderTarget | null;
    const canvas = renderer.getDrawingBufferSize(new THREE.Vector2()), width = target?.width ?? canvas.x, height = target?.height ?? canvas.y;
    still.face(eye, width, height);
    pixel.value = height * camera.projectionMatrix.elements[5] * .5;
    fields.castShadow(renderer);
  };

  // Without float pictures the room keeps ordinary lights.
  const plain = new THREE.Group();
  const lightPlainly = () => {
    mode.lit = true; still.view.visible = false; scene.add(room);
    const moon = new THREE.DirectionalLight(MOON_COLOUR, 1.4); moon.position.copy(MOON_TRAVEL).multiplyScalar(-6); moon.castShadow = true; moon.shadow.mapSize.set(1024, 1024);
    Object.assign(moon.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, far: 14 }); moon.shadow.normalBias = .02;
    const warm = new THREE.PointLight(LAMP_COLOUR, 2.4, 0, 2); warm.name = 'warm'; warm.position.set(LAMP.x, LAMP.top + .1, LAMP.z); bedside.add(warm);
    plain.add(moon, new THREE.HemisphereLight('#6f83b5', '#6a4a30', .35)); scene.add(plain);
  };

  let bright = true, open = false, parted = 0, thinner = false, moving = false;
  const shine = () => {
    // A dimmed filament is redder, and the eye opens a little to the moon.
    const lit = level.value, warm = new THREE.Color(1, .74 + .26 * lit, .56 + .44 * lit).multiplyScalar(lit);
    const night = new THREE.Color(1, 1, 1).multiplyScalar(.85 + .3 * parted), moon = new THREE.Color(1, 1, 1).multiplyScalar(2.3 * moonLevel.value);
    still.shine(warm, night, moon);
    moonLight.value.copy(MOON_COLOUR).multiplyScalar(1.5 * moonLevel.value);
    nightLight.value.setRGB(.012, .019, .038); lampLight.value.copy(LAMP_COLOUR).multiply(warm).multiplyScalar(.62);
    const plainWarm = bedside.getObjectByName('warm') as THREE.PointLight | undefined; if (plainWarm) plainWarm.intensity = 2.4 * lit;
  };
  const resize = (aspect: number) => {
    const seat = SEATS.find(option => aspect < option.below)!, before = table.position.clone();
    camera.aspect = aspect; camera.fov = seat.fov; camera.position.set(...seat.eye as [number, number, number]); camera.lookAt(...seat.look as [number, number, number]);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld(); rest.copy(camera.quaternion);
    table.position.set(...seat.table as [number, number, number]); bedside.position.copy(table.position); moonAt.value.set(...seat.moon as [number, number]);
    lampAt.value.copy(table.position).add(new THREE.Vector3(LAMP.x, LAMP.bulb, LAMP.z));
    if (!before.equals(table.position)) still.rearranged();
  };
  resize(16 / 9); shine();

  return {
    scene, camera, resize,
    post: {
      exposure: 1.62, bloomStrength: .05, bloomThreshold: 0, aoStrength: 0, saturation: 1, contrast: 1.04,
      shadowTint: [.95, .985, 1.05], highlightTint: [1.02, 1, .97], vignette: .28, grain: .008,
    },
    createVolume: () => moonBeam(beamUniforms),
    prepare(renderer) {
      if (!supportsHdrTargets(renderer)) lightPlainly();
      fields.prepare(renderer);
    },
    setPostActive(active) { thinner = !active; },
    settle(renderer, width, height) {
      if (mode.lit) return true;
      // Software renderers take a second per pass; a quarter of the lights already reads the same at a glance.
      return still.settle(renderer, width, height, rest, 2, thinner && isSoftwareRenderer(renderer) ? 4 : 1);
    },
    update(now, dt) {
      time.value = now;
      // A tap redraws at once with no time passed: in motion that must not skip the fade, at rest it must finish it.
      const ease = dt > 0 ? 1 - Math.exp(-dt * 2.6) : moving ? 0 : 1;
      moving = dt > 0;
      level.value += ((bright ? 1 : .26) - level.value) * ease; parted += ((open ? 1 : 0) - parted) * ease;
      // Thin cloud drifts across the moon every minute or so.
      moonLevel.value = .86 + .14 * Math.sin(now * .083 + 1.2) * Math.sin(now * .031 + .4);
      const breath = .5 + .5 * Math.sin(now * .52), stir = 1 - .6 * parted;
      gate.uGap.value.lerpVectors(GAP.rest, GAP.open, parted);
      gate.uGap.value.x += .055 * breath * stir; gate.uGap.value.y -= .05 * (.5 + .5 * Math.sin(now * .52 + 1.8)) * stir;
      shine();
    },
    interact(action) {
      if (action === 'lamp') { bright = !bright; return { type: 'lamp', intensity: .16 }; }
      if (action === 'curtain') { open = !open; return { type: 'curtain', intensity: .2 }; }
      return null;
    },
    dispose() {
      still.dispose(); fields.dispose(); unseen.dispose();
      const materials = new Set<THREE.Material>();
      room.traverse(object => { const mesh = object as THREE.Mesh; if (mesh.isMesh) { mesh.geometry.dispose(); materials.add(mesh.material as THREE.Material); } });
      materials.forEach(material => {
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
        material.dispose();
      });
    },
  };
}
