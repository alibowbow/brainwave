import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { roofGeometry } from './buildings';
import { StillPicture } from './still';

function fixture(samples: number) {
  let target: THREE.WebGLRenderTarget | null = null;
  const scene = new THREE.Scene();
  const field = new THREE.Scene();
  const drawn = { scene: 0, field: 0, blends: [] as number[], geo: [] as number[] };
  const material = new THREE.ShaderMaterial({ uniforms: { uGeo: { value: 0 } } });
  const renderer = {
    autoClear: true,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 1,
    setClearColor: vi.fn(),
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t; },
    render: (what: THREE.Scene) => {
      if (what === scene) { drawn.scene++; drawn.geo.push(material.uniforms.uGeo.value); }
      else if (what === field) drawn.field++;
      else drawn.blends.push(((what.children[0] as THREE.Mesh).material as THREE.ShaderMaterial).blendAlpha);
    },
  };
  const still = new StillPicture(renderer as unknown as THREE.WebGLRenderer, scene, field, [material], samples);
  return { still, drawn, target: () => target, camera: new THREE.PerspectiveCamera() };
}

describe('the kept picture', () => {
  it('averages its samples evenly, then never draws the land again until the size changes', () => {
    const { still, drawn, target, camera } = fixture(4);
    expect(still.setSize(320, 200)).toBe(true);
    still.refine(camera, 2);
    expect(still.finished).toBe(false);
    still.refine(camera, 10);
    expect(still.finished).toBe(true);
    // One drawing of where things stand, then the samples, each weighted into the running average.
    expect(drawn.geo).toEqual([1, 0, 0, 0, 0]);
    expect(drawn.field).toBe(1);
    expect(drawn.blends).toEqual([1, 1 / 2, 1 / 3, 1 / 4]);
    still.refine(camera, 10);
    expect(still.setSize(320, 200)).toBe(false);
    still.refine(camera, 10);
    expect(drawn.scene).toBe(5);
    expect(target()).toBeNull();
    expect(camera.view?.enabled ?? false).toBe(false);
    const old = vi.fn();
    still.base!.addEventListener('dispose', old);
    expect(still.setSize(200, 320)).toBe(true);
    expect(old).toHaveBeenCalledOnce();
    expect(still.finished).toBe(false);
    still.dispose();
  });
});

describe('roofs', () => {
  it('face outwards, so the sun lights them', () => {
    const roof = roofGeometry();
    const position = roof.getAttribute('position');
    const normal = roof.getAttribute('normal');
    const inside = new THREE.Vector3(0, 0.3, 0);
    for (let i = 0; i < position.count; i += 3) {
      const centre = new THREE.Vector3();
      for (let k = 0; k < 3; k++) centre.add(new THREE.Vector3().fromBufferAttribute(position, i + k));
      centre.divideScalar(3).sub(inside);
      expect(centre.dot(new THREE.Vector3().fromBufferAttribute(normal, i))).toBeGreaterThan(0);
    }
  });
});
