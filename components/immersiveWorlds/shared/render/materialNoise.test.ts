import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createNoiseVolume } from './fireFlame';
import { materialNoise } from './materialNoise';

it('reuses one volume per renderer and frees it after the last material', () => {
  const renderer = {} as THREE.WebGLRenderer;
  const bind = (material: THREE.Material, context = renderer) => {
    const shader = { uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
    const source = materialNoise(context, material, shader);
    expect(source).toContain('uniform highp sampler3D uSurfaceNoise');
    expect(source.match(/float bwNoise\(/g)).toHaveLength(1);
    return shader.uniforms.uSurfaceNoise.value as THREE.Data3DTexture;
  };
  const a = new THREE.MeshStandardMaterial();
  const b = new THREE.MeshStandardMaterial();
  const first = bind(a);
  const disposed = vi.fn();
  first.addEventListener('dispose', disposed);
  expect(bind(a)).toBe(first);
  expect(bind(b)).toBe(first);
  expect(bind(b, {} as THREE.WebGLRenderer)).not.toBe(first);
  a.dispose();
  expect(disposed).not.toHaveBeenCalled();
  b.dispose();
  expect(disposed).toHaveBeenCalledTimes(1);
  expect(bind(a)).not.toBe(first);
  a.dispose();
});

it('packs only the required octave with identical samples', () => {
  const rgba = createNoiseVolume(16, 17);
  const red = createNoiseVolume(16, 17, 1);
  expect(red.format).toBe(THREE.RedFormat);
  expect(red.image.data).toEqual(rgba.image.data.filter((_, index) => index % 4 === 1));
  rgba.dispose();
  red.dispose();
});
