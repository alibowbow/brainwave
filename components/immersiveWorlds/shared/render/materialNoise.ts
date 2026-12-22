import * as THREE from 'three';
import { createNoiseVolume } from './fireFlame';
import { GLSL_GRADIENT_NOISE, GLSL_NOISE } from './glsl';

// One tileable gradient field serves all octaves on a material. The field
// has eight lattice cells per axis, each sampled at six texels. Mips
// filter away unresolved fibres and pits instead of letting them shimmer.
const surfaceNoise = GLSL_NOISE.replace(GLSL_GRADIENT_NOISE, `
uniform highp sampler3D uSurfaceNoise;
float bwNoise(vec3 p) {
  return (texture(uSurfaceNoise, p * .125 + .5 / 48.).r - .5) * 2.56;
}`);

type Tile = { map: THREE.Data3DTexture; users: Set<THREE.Material> };
const tiles = new WeakMap<THREE.WebGLRenderer, Tile>();
let source: THREE.Data3DTexture | undefined;

/** One immutable CPU field, one texture per context. Register only on actual
 * shader compilation, including materials used exclusively in a probe. */
export function materialNoise(renderer: THREE.WebGLRenderer, material: THREE.Material,
  shader: THREE.WebGLProgramParametersWithUniforms) {
  let tile = tiles.get(renderer);
  if (!tile) {
    source ??= createNoiseVolume(48, 5163, 1);
    const map = source.clone();
    map.generateMipmaps = true;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.needsUpdate = true;
    tile = { map, users: new Set() };
    tiles.set(renderer, tile);
  }
  if (!tile.users.has(material)) {
    tile.users.add(material);
    const release = () => {
      material.removeEventListener('dispose', release);
      tile.users.delete(material);
      if (!tile.users.size) {
        tile.map.dispose();
        tiles.delete(renderer);
      }
    };
    material.addEventListener('dispose', release);
  }
  shader.uniforms.uSurfaceNoise = { value: tile.map };
  return surfaceNoise;
}
