import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { compileInParts, drawInParts } from './warmUp';

function room() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const box = new THREE.BoxGeometry(), wood = new THREE.MeshStandardMaterial(), stone = new THREE.MeshStandardMaterial();
  const bodies = [new THREE.Mesh(box, wood), new THREE.Mesh(box, wood), new THREE.Mesh(box, stone), new THREE.InstancedMesh(box, wood, 2)];
  bodies[1].layers.set(3); bodies[2].frustumCulled = false;
  scene.add(...bodies);
  const shown: number[][] = [], shadowMap = { autoUpdate: true };
  const renderer = {
    shadowMap, info: { programs: [] as unknown[] }, extensions: { has: () => false },
    getRenderTarget: () => null, setRenderTarget: vi.fn(), compile: vi.fn(),
    render: vi.fn(() => { expect(shadowMap.autoUpdate).toBe(false); shown.push(bodies.flatMap((body, index) => body.layers.mask ? [index] : [])); }),
  };
  const untouched = () => {
    expect(bodies.map(body => body.layers.mask)).toEqual([1, 8, 1, 1]);
    expect(bodies.map(body => body.frustumCulled)).toEqual([true, true, false, true]);
    expect(shadowMap.autoUpdate).toBe(true);
  };
  return { scene, camera, renderer: renderer as unknown as THREE.WebGLRenderer, double: renderer, shown, untouched };
}

describe('making a room ready in parts', () => {
  it('draws every kind of body once, alone, and leaves the room as it was', () => {
    const { scene, camera, renderer, shown, untouched } = room();
    const work = drawInParts(renderer, scene, camera, null);
    while (!work.next().done);
    expect(shown).toEqual([[0], [2], [3]]); // the second is the first's twin; instances make another program
    untouched();
  });
  it('puts everything back when it is given up half-way', () => {
    const { scene, camera, renderer, shown, untouched } = room();
    const work = drawInParts(renderer, scene, camera, null);
    work.next(); work.return();
    expect(shown).toEqual([[0]]);
    untouched();
  });
  it('pauses after every program where they cannot be compiled side by side', () => {
    const { scene, camera, renderer, double } = room();
    const programs = Array.from({ length: 3 }, () => ({ isReady: () => true, getUniforms: vi.fn(), getAttributes: vi.fn() }));
    double.compile.mockImplementation(() => { const next = programs[double.info.programs.length]; if (next) double.info.programs.push(next); });
    const work = compileInParts(renderer, scene, camera, null);
    let pauses = 0; while (!work.next().done) pauses++;
    expect(pauses).toBe(3);
    for (const program of programs) expect(program.getUniforms).toHaveBeenCalledTimes(1);
  });
  it('waits for programs compiled side by side before it asks for them', () => {
    const { scene, camera, renderer, double } = room();
    let ready = false; const program = { isReady: () => ready, getUniforms: vi.fn(), getAttributes: vi.fn() };
    double.extensions.has = () => true; double.info.programs.push(program);
    const work = compileInParts(renderer, scene, camera, null);
    expect(work.next().done).toBe(false); expect(work.next().done).toBe(false);
    expect(program.getUniforms).not.toHaveBeenCalled();
    ready = true;
    expect(work.next().done).toBe(true); expect(program.getUniforms).toHaveBeenCalledTimes(1);
  });
});
