import * as THREE from 'three';
import { HdrPipeline } from '../../shared/render/hdrPipeline';
import { createHearthWorld } from '../hearth';
import { FLAMES, SEATS, type FlameLayer, type SeatName } from '../hearthSeats';

/*
 * The photographer of the hearth room, run by scripts/bake-hearth.mjs in a browser. It draws the
 * finished room far larger and more carefully than any device could while playing, and hands the
 * linear light over as floats. Nothing here is part of the app.
 */

interface Peek { litTarget: THREE.WebGLRenderTarget; mips: THREE.WebGLRenderTarget[]; maxSamples: number }

export function openStudio() {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  const world = createHearthWorld(), { scene, camera, studio } = world;
  world.resize(1.78); world.update(8, 0);
  const pipeline = HdrPipeline.create(renderer, { settings: { ...world.post, pixelBudget: 1e9 }, volume: () => world.createVolume() })!;
  const peek = pipeline as unknown as Peek; peek.maxSamples = 0;
  world.prepare(renderer);
  const { fire, lamp } = studio, key = fire.light, keyAt = key.position.clone();
  const part = (name: string) => scene.getObjectByName(name)!;
  const flames = part('cozy-fire-flames') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial[]>;
  const live = [flames, part('cozy-fire-sparks'), studio.steam, studio.dust, ...studio.candles];
  const pane = studio.pane as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  // Soft shadows come from many small lights rather than a wide blur, but near ones: a light spread wide would iron out the relief of the stone.
  key.shadow.radius = 5; lamp.shadow.radius = 4;

  /** Takes a seat with a frame wide enough for the view to turn in. */
  const sit = (name: SeatName, scale: number) => {
    const seat = SEATS[name];
    world.resize(seat.like);
    const width = Math.round(2 * seat.x * seat.density * scale), height = Math.round(2 * seat.y * seat.density * scale);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(seat.y)); camera.aspect = seat.x / seat.y; camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    return { width, height, lampAt: lamp.position.clone() };
  };
  const read = (target: THREE.WebGLRenderTarget) => {
    const pixels = new Float32Array(target.width * target.height * 4), gl = renderer.getContext() as WebGL2RenderingContext, held = renderer.getRenderTarget();
    renderer.setRenderTarget(target); gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.FLOAT, pixels); renderer.setRenderTarget(held);
    return pixels;
  };
  // Evenly spread offsets for any number of samples.
  const spread = (i: number, k: number) => (0.5 + i * [0.754877666, 0.569840291, 0.819172513, 0.671043607, 0.549700478][k]) % 1;
  const post = async (path: string, body: Float32Array | Uint8Array, info: Record<string, unknown>) => {
    await fetch(`${path}?${new URLSearchParams(Object.entries(info).map(([k, v]) => [k, String(v)]))}`, { method: 'POST', body: body.buffer as ArrayBuffer });
  };

  return {
    /** The room without anything that moves: many exposures, each with the lights and the frame a little off, laid over each other. */
    async still(to: string, name: SeatName, options: { scale?: number; samples?: number; flicker?: number; heat?: number; label: string }) {
      const { scale = 1, samples = 1, flicker = 1, heat = 0.97, label } = options;
      const { width, height, lampAt } = sit(name, scale);
      pipeline.setSize(width, height, 1);
      live.forEach(object => { object.visible = false; });
      pane.material.uniforms.uFlakes.value = 0;
      studio.setFire(flicker, heat);
      let sum: Float32Array | null = null, veil: Float32Array | null = null;
      for (let i = 0; i < samples; i++) {
        const at = (k: number) => 2 * spread(i, k) - 1;
        key.position.copy(keyAt).add(new THREE.Vector3(0.05 * at(0), 0.06 * at(1), 0.03 * at(2))); key.shadow.needsUpdate = true;
        lamp.position.copy(lampAt).add(new THREE.Vector3(0.03 * at(2), 0.03 * at(3), 0.03 * at(4))); lamp.shadow.needsUpdate = true;
        camera.setViewOffset(width, height, 0.5 * at(3), 0.5 * at(4), width, height);
        pipeline.render(scene, camera, 8);
        const one = read(peek.litTarget), haze = read(peek.mips[0]), levels = peek.mips.length;
        if (!sum || !veil) { sum = new Float32Array(one.length / 4 * 3); veil = new Float32Array(haze.length / 4 * 3); }
        for (let p = 0, q = 0; p < one.length; p += 4, q += 3) for (let c = 0; c < 3; c++) { const v = one[p + c]; if (v > 0) sum[q + c] += Math.min(v, 24) / samples; }
        for (let p = 0, q = 0; p < haze.length; p += 4, q += 3) for (let c = 0; c < 3; c++) { const v = haze[p + c]; if (v > 0) veil[q + c] += v / levels / samples; }
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      camera.clearViewOffset(); key.position.copy(keyAt); lamp.position.copy(lampAt);
      await post(to, sum!, { name, label, kind: 'lit', width, height, channels: 3 });
      await post(to, veil!, { name, label, kind: 'veil', width: peek.mips[0].width, height: peek.mips[0].height, channels: 3 });
      return { width, height };
    },

    /** Where the window's glass is seen. */
    async glass(to: string, name: SeatName, scale: number) {
      const { width, height } = sit(name, scale), black = new THREE.MeshBasicMaterial({ color: 0 }), white = new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
      const own = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>(), hidden: THREE.Object3D[] = [], environment = scene.background;
      scene.traverse(object => { const mesh = object as THREE.Mesh; if (!mesh.material) return; if (mesh !== pane && (!mesh.isMesh || [mesh.material].flat().some(m => m.transparent))) { if (mesh.visible) hidden.push(mesh); return; } own.set(mesh, mesh.material); mesh.material = mesh === pane ? white : black; });
      hidden.forEach(object => { object.visible = false; }); scene.background = new THREE.Color(0);
      const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: 4 });
      renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
      const pixels = new Uint16Array(width * height * 4); renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      own.forEach((material, mesh) => { mesh.material = material; }); hidden.forEach(object => { object.visible = true; }); scene.background = environment; target.dispose();
      await post(to, new Float32Array(pixels.length / 4).map((_, i) => THREE.DataUtils.fromHalfFloat(pixels[i * 4])), { name, label: 'glass', kind: 'lit', width, height, channels: 1 });
    },

    /** The flames alone, over black: their light, and how much of what is behind still shows. One closed loop. */
    async flames(to: string, name: SeatName, layer: FlameLayer, options: { from?: number; count?: number; step?: number; supersample?: number; start?: number; label?: string } = {}) {
      const loop = { ...FLAMES[layer], ...(options.start !== undefined && { start: options.start }) }, label = options.label ?? layer, rect = SEATS[name].fire[layer], { from = 0, count = loop.frames, step = 1, supersample = 2 } = options;
      sit(name, 1);
      const width = Math.round((rect.x1 - rect.x0) * loop.density) * supersample, height = Math.round((rect.y1 - rect.y0) * loop.density) * supersample;
      // Quick drifts are rounded to whole turns of the noise and slow ones swing there and back, so the last frame leads into the first.
      const period = loop.seconds * 0.67, looped = (c: number) => {
        const start = (loop.start * c).toFixed(6), turns = Math.round(c * period);
        return c * period > 0.7 ? `(${start} + t * ${(turns / period).toFixed(8)})` : `(${start} + ${(c * period / (2 * Math.PI)).toFixed(6)} * sin(t * ${(2 * Math.PI / period).toFixed(8)}))`;
      };
      flames.material.forEach(material => {
        const source: string = material.userData.source ??= material.fragmentShader;
        material.fragmentShader = source.replace('float t = uTime * 0.67 + 3.84;', 'float t = uTime;').replace(/\bt \* (0\.\d+)/g, (_, c: string) => looped(Number(c)));
        material.needsUpdate = true;
      });
      const all = flames.geometry.groups; flames.geometry.groups = layer === 'great' ? all.slice(0, 2) : all.slice(2);
      const dark = new THREE.MeshBasicMaterial({ color: 0 }), own = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>(), hidden: THREE.Object3D[] = [], back = scene.background;
      scene.traverse(object => { const mesh = object as THREE.Mesh; if (!mesh.material || mesh === flames) return; if (!mesh.isMesh || [mesh.material].flat().some(m => m.transparent)) { if (mesh.visible) hidden.push(mesh); return; } own.set(mesh, mesh.material); mesh.material = dark; });
      hidden.forEach(object => { object.visible = false; }); flames.visible = true; scene.background = new THREE.Color(0);
      studio.setFire(1, 0.97);
      const held = camera.projectionMatrix.clone(), n = camera.near, f = camera.far;
      camera.projectionMatrix.makePerspective(rect.x0 * n, rect.x1 * n, rect.y1 * n, rect.y0 * n, n, f); camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
      const [flame] = flames.material; flame.uniforms.uIntensity.value = 1; flame.uniforms.uResponse.value = 0;
      for (let i = 0; i < count; i++) {
        flame.uniforms.uTime.value = (from + i * step) / loop.frames * period;
        renderer.setRenderTarget(target); renderer.clear(); renderer.render(scene, camera); renderer.setRenderTarget(null);
        await post(to, read(target), { name, label: `${label}-${String((from + i * step) * 2).padStart(3, '0')}`, kind: 'flame', width, height, channels: 4 });
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      camera.projectionMatrix.copy(held); camera.projectionMatrixInverse.copy(held).invert(); target.dispose(); dark.dispose(); flames.geometry.groups = all;
      own.forEach((material, mesh) => { mesh.material = material; }); hidden.forEach(object => { object.visible = true; }); scene.background = back;
    },

    /** Where the small living things are, in the room's own metres. */
    async places(to: string, name: SeatName) {
      sit(name, 1); scene.updateMatrixWorld(true);
      const at = (object: THREE.Object3D) => object.getWorldPosition(new THREE.Vector3()).toArray(), bulbs = part('hearth-fairy-lights') as THREE.Points, points = bulbs.geometry.getAttribute('position');
      const info = { eye: camera.position.toArray(), turn: camera.quaternion.toArray(), steam: at(studio.steam), pane: at(pane),
        candles: studio.candles.map(mesh => [...at(mesh), ...mesh.getWorldScale(new THREE.Vector3()).toArray()]),
        bulbs: Array.from({ length: points.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(points, i).applyMatrix4(bulbs.matrixWorld).toArray()) };
      await post(to, new TextEncoder().encode(JSON.stringify(SEATS)), { name: 'seats', label: 'all', kind: 'json', width: 0, height: 0, channels: 0 });
      await post(to, new TextEncoder().encode(JSON.stringify(info)), { name, label: 'places', kind: 'json', width: 0, height: 0, channels: 0 });
    },
    world, renderer, camera,
  };
}
