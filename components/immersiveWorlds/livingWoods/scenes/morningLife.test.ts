import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { crownCanopy } from '../../shared/render/foliageShading';
import { createButterfly, createMotes, createSteam, createTea, porchCanopy } from './morningLife';

const time = { value: 0 };
const canopy = porchCanopy(crownCanopy({ key: 'test', toSun: new THREE.Vector3(-0.7, 0.3, -0.6), crowns: [{ centre: new THREE.Vector3(0, 5, -5), radius: new THREE.Vector3(2, 2, 2) }], density: 1, gaps: 0.1, time }), {
  centre: new THREE.Vector3(-3, 2, 0), radius: new THREE.Vector3(1, 1, 1), density: 1.6, time,
});

/** Runs a material's onBeforeCompile on the real three.js sources, as the renderer would. */
function compiled(material: THREE.MeshStandardMaterial) {
  const lib = material instanceof THREE.MeshPhysicalMaterial ? THREE.ShaderLib.physical : THREE.ShaderLib.standard;
  const shader = { uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return shader;
}

describe('morning porch living details', () => {
  it('builds the tea as a capped, guarded liquid surface that takes taps', () => {
    const tea = createTea({ radius: 0.18, time, canopy, toSun: new THREE.Vector3(-0.7, 0.3, -0.6), sun: new THREE.Color(6, 6, 5) });
    const shader = compiled(tea.material);
    expect(shader.fragmentShader).toContain('float teaHeight(vec2 p)');
    // A sun glint may bloom but never overflow the half-float scene target.
    expect(shader.fragmentShader).toContain('outgoingLight = min(outgoingLight, vec3(4000.0));');
    expect(shader.fragmentShader).toMatch(/normal = dot\(n, n\) > 1e-12 \? normalize\(n\)/);
    expect(shader.uniforms.uTeaTap.value.z).toBeGreaterThan(100);
    tea.tap(new THREE.Vector2(0.05, -0.02), 3);
    tea.update(4.5);
    expect(shader.uniforms.uTeaTap.value.toArray()).toEqual([0.05, -0.02, 1.5]);
  });

  it('keeps steam, motes and the butterfly cheap and bounded', () => {
    const steam = createSteam({ time, toSun: new THREE.Vector3(-0.7, 0.3, -0.6), sun: new THREE.Color(6, 6, 5), sky: new THREE.Color(0.3, 0.4, 0.5), columns: [{ position: new THREE.Vector3(), width: 0.5, height: 0.8, seed: 0.1, strength: 0.4 }] });
    expect(steam.meshes).toHaveLength(1);
    const steamMaterial = steam.meshes[0].material as THREE.ShaderMaterial;
    expect(steamMaterial.premultipliedAlpha).toBe(true);
    expect(steamMaterial.depthWrite).toBe(false);
    const motes = createMotes({ count: 50, min: new THREE.Vector3(-1, 0, -1), max: new THREE.Vector3(1, 2, 1), time, canopy, toSun: new THREE.Vector3(-0.7, 0.3, -0.6), sun: new THREE.Color(6, 6, 5), seed: 3 });
    expect(motes.geometry.attributes.position.count).toBe(50);
    expect((motes.material as THREE.ShaderMaterial).vertexShader).toContain('clamp(pixels, 1.5, 5.0)');
    const butterfly = createButterfly({ centre: new THREE.Vector3(3, 0, -6), reach: new THREE.Vector2(1.2, 0.8), height: 0.8, material: new THREE.MeshStandardMaterial() });
    for (let t = 0; t < 600; t += 0.7) {
      butterfly.update(t);
      // It wanders over its bed and never comes toward the porch.
      expect(Math.abs(butterfly.group.position.x - 3)).toBeLessThanOrEqual(1.2 + 1e-6);
      expect(butterfly.group.position.z).toBeLessThan(-5);
    }
    steam.dispose();
  });

  it('adds the porch shrub dapples on top of the base canopy', () => {
    expect(canopy.glsl).toContain('float bwCanopyBase(vec3 p)');
    expect(canopy.glsl.match(/float bwCanopy\(vec3 p\)/g)).toHaveLength(1);
    expect(canopy.uniforms.uBwPorchTime).toBe(time);
  });

  it('uses no pow() of a possibly negative base in the family shaders', () => {
    // pow(x, y) is undefined for x < 0; many phone GPUs return NaN, which the HDR bloom spreads as black blocks.
    const dir = path.dirname(new URL(import.meta.url).pathname);
    const risky = /exp\(\s*-\s*pow\(/;
    for (const file of readdirSync(dir).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
      expect(readFileSync(path.join(dir, file), 'utf8'), file).not.toMatch(risky);
    }
  });
});
