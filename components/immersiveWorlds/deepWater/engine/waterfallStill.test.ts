import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mirrorView, topOfLevel, visible } from './waterfallStill';

const eye = (yaw = 0, pitch = 0) => {
  const camera = new THREE.PerspectiveCamera(56, 1.6, .06, 160);
  camera.position.set(.4, 2.1, 8.6); camera.rotation.set(.2 + pitch, .05 + yaw, 0, 'YXZ');
  camera.updateMatrixWorld(true);
  return camera;
};

describe('still pictures of the stone', () => {
  it('looks up at the mirror from the same place as three does', () => {
    const mirror = new Reflector(new THREE.PlaneGeometry(35, 43), { clipBias: .003 });
    mirror.rotation.x = -Math.PI / 2; mirror.position.set(.5, .02, -6.5); mirror.updateMatrixWorld(true);
    for (const [yaw, pitch] of [[0, 0], [.16, .08], [-.16, -.08]]) {
      const camera = eye(yaw, pitch);
      let drawn: THREE.PerspectiveCamera | null = null;
      const renderer = {
        outputColorSpace: THREE.SRGBColorSpace, toneMapping: THREE.NoToneMapping, xr: { enabled: false }, shadowMap: { autoUpdate: false }, autoClear: true,
        state: { buffers: { depth: { setMask() {} } }, viewport() {} }, getRenderTarget: () => null, setRenderTarget() {}, clear() {},
        render(_scene: THREE.Scene, from: THREE.PerspectiveCamera) { drawn = from.clone(); drawn.projectionMatrix.copy(from.projectionMatrix); drawn.matrixWorld.copy(from.matrixWorld); },
      } as unknown as THREE.WebGLRenderer;
      mirror.onBeforeRender(renderer, new THREE.Scene(), camera, mirror.geometry, mirror.material as THREE.Material, null as unknown as THREE.Group);
      expect(drawn).not.toBeNull();
      const ours = mirrorView(camera, .02);
      ours.world.elements.forEach((value, i) => expect(value).toBeCloseTo(drawn!.matrixWorld.elements[i], 5));
      ours.projection.elements.forEach((value, i) => expect(value).toBeCloseTo(drawn!.projectionMatrix.elements[i], 4));
    }
    mirror.dispose();
  });

  it('finds how high the water reaches in the view', () => {
    const camera = eye(), corners = [[-17, -28], [18, -28], [18, 15], [-17, 15]].map(([x, z]) => new THREE.Vector3(x, .02, z));
    const matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), top = topOfLevel(corners, matrix);
    let highest = -1;
    for (let i = 0; i <= 200; i++) for (let j = 0; j <= 200; j++) {
      const at = new THREE.Vector4(-17 + 35 * i / 200, .02, -28 + 43 * j / 200, 1).applyMatrix4(matrix);
      if (at.w > 0 && Math.abs(at.x) <= at.w) highest = Math.max(highest, Math.min(1, at.y / at.w));
    }
    expect(top).toBeGreaterThanOrEqual(highest - 1e-6); expect(top).toBeLessThan(highest + .01);
    // Looking well above it, no water is in view.
    expect(topOfLevel(corners, new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, eye(0, 1.2).matrixWorldInverse))).toBe(-1);
  });

  it('drops only triangles that cannot be seen', () => {
    const camera = eye(), matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const ahead = new THREE.Vector3(0, 0, -10).applyMatrix4(camera.matrixWorld), away = new THREE.Vector3(0, 0, 10).applyMatrix4(camera.matrixWorld);
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const points = [ahead, ahead.clone().add(right), ahead.clone().add(up), away, away.clone().add(right), away.clone().add(up), new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, -1, 0), new THREE.Vector3(0, -1, -1)];
    const positions = new Float32Array(points.flatMap(point => point.toArray()));
    const seen = visible(positions, new Uint32Array([0, 1, 2, 0, 2, 1, 3, 4, 5, 3, 5, 4, 6, 7, 8]), camera.position, matrix, .02);
    expect([...seen]).toEqual([0, 1, 2]);
  });
});
