import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { boulderGeometry } from '../shared/render/rockGeometry';
import { applyRockSurface } from '../shared/render/rockSurface';
import { noise3, ridged3 } from '../shared/render/noise';
import { patchSurface } from '../shared/render/interiorSurface';
import { applyForestSurface, WATER_LEVEL, type ForestLightUniforms } from './forestLight';
import { groundHeight, streamDistance, streamMask, streamX } from './forestMath';
import { brookStones } from './forestWater';

const TAU = Math.PI * 2;

/**
 * A moss mantle over the upward faces of one boulder: the same triangles
 * pushed out along the normals by a lumpy thickness that falls below the rock
 * surface at the mantle's edge, so it emerges from the stone instead of
 * floating on it.
 */
function mossShell(rock: THREE.BufferGeometry, seed: number) {
  const p = rock.attributes.position as THREE.BufferAttribute, n = rock.attributes.normal as THREE.BufferAttribute;
  const index = rock.index!;
  const o = (seed % 811) * 0.13;
  const thickness = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // Patches, not a blanket: moss holds the flatter crown and the cracks, in irregular islands.
    const cover = n.getY(i) * 0.75 + 0.75 * noise3(x * 2.2 + o, y * 2.2, z * 2.2) + 0.3 * noise3(x * 6, y * 6 + o, z * 6) - 0.55;
    const lump = 0.006 + 0.012 * Math.max(0, noise3(x * 11 + o, y * 11, z * 11)) + 0.004 * noise3(x * 27, y * 27, z * 27 + o);
    const wet = THREE.MathUtils.smoothstep(y, WATER_LEVEL + 0.08, WATER_LEVEL + 0.25);
    thickness[i] = THREE.MathUtils.smoothstep(cover, 0.0, 0.3) * wet * lump * 1.3 - 0.005;
  }
  const positions: number[] = [], depth: number[] = [];
  const add = (i: number) => {
    const t = thickness[i];
    positions.push(p.getX(i) + n.getX(i) * t, p.getY(i) + n.getY(i) * t, p.getZ(i) + n.getZ(i) * t);
    depth.push(t);
  };
  for (let f = 0; f < index.count; f += 3) {
    const a = index.getX(f), b = index.getX(f + 1), c = index.getX(f + 2);
    if (Math.max(thickness[a], thickness[b], thickness[c]) <= 0) continue;
    add(a); add(b); add(c);
  }
  const shell = new THREE.BufferGeometry();
  shell.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  shell.setAttribute('aMossDepth', new THREE.Float32BufferAttribute(depth, 1));
  const merged = mergeVertices(shell); shell.dispose();
  merged.computeVertexNormals();
  return merged;
}

function createStoneMossMaterial(uniforms: ForestLightUniforms) {
  const material = new THREE.MeshStandardMaterial({ name: 'forest-stone-moss', color: '#ffffff', roughness: 1, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aMossDepth;\nvarying float vMossDepth;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMossDepth = aMossDepth;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vMossDepth;');
  };
  patchSurface(material, {
    key: 'forest-stone-moss',
    color: `
vec3 smP = vSurfaceWorld;
// A ragged, organic margin instead of the shell's triangle edges: thin moss frays into the stone.
if (vMossDepth + (bwNoise(smP * 45.0) * 0.5 + bwNoise(smP * 140.0) * 0.25) * 0.006 < 0.0025) discard;
float smPix = length(fwidth(smP));
float smTuft = bwNoise(smP * 70.0) * bwResolve(smPix * 70.0);
float smClump = bwNoise(smP * 11.0);
float smPatch = bwNoise(smP * 2.2 + 4.0);
vec3 smColor = mix(vec3(0.02, 0.035, 0.008), vec3(0.1, 0.15, 0.025), clamp(0.45 + 0.4 * smClump + 0.35 * smTuft, 0.0, 1.0));
// Some cushions are a paler, yellower species; a few have browned in last summer's drought.
smColor = mix(smColor, vec3(0.13, 0.14, 0.04) * (0.8 + 0.4 * smTuft), smoothstep(0.25, 0.6, smPatch) * 0.6);
smColor = mix(smColor, vec3(0.13, 0.1, 0.045), smoothstep(0.55, 0.8, bwNoise(smP * 4.0 + 9.0)) * 0.4);
diffuseColor.rgb = smColor;`,
    height: 'smTuft * 0.003 + smClump * 0.004',
  });
  return applyForestSurface(material, uniforms, { key: 'forest-stone-moss', translucency: 0.22 });
}

/**
 * Eroded, wet, mossy stones around and inside the pool. Fracture-faceted
 * boulder geometry, world-space rock shading with moss on the dry tops, a wet
 * algae band at the waterline, caustics underwater and light reflected off
 * the pool dancing on the nearby faces. All stones are one mesh, which is also
 * the touch occluder. Moss lives in the shader: separate tuft geometry read as
 * dark specks at the seat's viewing distance and was removed.
 */
export function createForestStones(uniforms: ForestLightUniforms, random: () => number, time: { value: number }): THREE.Group {
  const group = new THREE.Group(); group.name = 'forest-stones';
  const parts: THREE.BufferGeometry[] = [];
  const mossParts: THREE.BufferGeometry[] = [];

  const add = (x: number, z: number, size: number, detail: number, flatten: number, sink: number) => {
    const seed = Math.floor(random() * 1e6);
    const geometry = boulderGeometry(seed, detail);
    if (detail >= 3) {
      // Weathering on top of the fracture facets: solution pits, runnels and a
      // rough skin, strongest on large stones that sit within arm's reach.
      const p = geometry.attributes.position as THREE.BufferAttribute, n = geometry.attributes.normal as THREE.BufferAttribute;
      const o = (seed % 997) * 0.37;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const d = (ridged3(x * 2.4 + o, y * 2.4, z * 2.4, 3) - 0.42) * 0.06 + noise3(x * 7 + o, y * 7, z * 7) * 0.018 - Math.max(0, noise3(x * 3.3, y * 3.3 + o, z * 3.3)) * 0.035;
        p.setXYZ(i, x + n.getX(i) * d, y + n.getY(i) * d, z + n.getZ(i) * d);
      }
      geometry.computeVertexNormals();
    }
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler((random() - 0.5) * 0.25, random() * TAU, (random() - 0.5) * 0.2));
    const scale = new THREE.Vector3(size * (0.95 + random() * 0.3), size * flatten * (0.85 + random() * 0.3), size * (0.85 + random() * 0.3));
    const centre = new THREE.Vector3(x, groundHeight(x, z) + scale.y * (1 - sink), z);
    geometry.applyMatrix4(new THREE.Matrix4().compose(centre, rotation, scale));
    geometry.computeVertexNormals();
    parts.push(geometry);
    if (detail >= 6) mossParts.push(mossShell(geometry, seed));
  };

  // Large stones framing the seat and the pool (unchanged layout).
  ([
    [-2.45, 1.8, 0.78], [2.6, 1.0, 0.8], [-2.25, -2.1, 0.6], [1.8, -3.45, 0.72],
    [-0.72, 2.91, 0.36], [0.58, 3.07, 0.4], [-3.1, -4.9, 0.82], [3.4, -6.1, 1.1],
  ] as const).forEach(([x, z, size]) => add(x, z, size, 9, 0.62, 0.42));
  // Rim stones along the waterline.
  for (let i = 0; i < 64; i++) {
    const angle = random() * TAU, radius = 0.92 + random() * 0.3;
    const rx = Math.cos(angle) * 2.55 * radius - 0.18, rz = Math.sin(angle) * 3.45 * radius - 0.55;
    // Keep the brook's lip open, so its riffle shows between the lip stones.
    if (streamMask(rz) > 0 && streamDistance(rx, rz) < 0.75) continue;
    add(Math.cos(angle) * 2.55 * radius - 0.18, Math.sin(angle) * 3.45 * radius - 0.55, 0.1 + random() * 0.22, 3, 0.55, 0.45);
  }
  // The brook: a stone lip it pours over, riffle stones that break its surface,
  // cobbles and gravel on its bed and stones along its banks.
  for (const [x, z, radius] of brookStones()) add(x, z, radius * 1.15, 4, 0.7, 0.32);
  for (let i = 0; i < 50; i++) {
    const z = -4.2 - random() * 12.5;
    add(streamX(z) + (random() - 0.5) * 0.7, z, 0.035 + random() * 0.07, 1, 0.5, 0.4);
  }
  for (let i = 0; i < 24; i++) {
    const z = -4.3 - random() * 12, side = random() > 0.5 ? 1 : -1;
    add(streamX(z) + side * (0.5 + random() * 0.35), z, 0.1 + random() * 0.2, 2, 0.6, 0.45);
  }
  // Cobbles on the bed, seen through the water.
  for (let i = 0; i < 80; i++) {
    const angle = random() * TAU, radius = Math.sqrt(random()) * 0.85;
    add(Math.cos(angle) * 2.55 * radius - 0.18, Math.sin(angle) * 3.45 * radius - 0.55, 0.05 + random() * 0.11, 1, 0.5, 0.35);
  }

  const material = new THREE.MeshStandardMaterial({ name: 'forest-wet-stone', color: '#958f80', roughness: 0.82, metalness: 0 });
  applyForestSurface(material, uniforms, {
    key: 'forest-stone', underwater: true,
    // Crustose lichen rosettes on dry, high faces; a dark wet line where the brook touches.
    fragmentColor: `
{
  vec3 lcP = vForestWorld;
  float lcA = bwNoise(lcP * 11.0 + 17.0), lcB = bwNoise(lcP * 31.0 + 3.0);
  float lcDry = smoothstep(0.18, 0.4, lcP.y - forestWaterSurface(lcP.xz));
  // Small crustose rosettes, a few centimetres across, scattered over dry stone.
  float lichen = smoothstep(0.5, 0.58, lcA + 0.15 * lcB) * lcDry * smoothstep(-0.2, 0.3, bwNoise(lcP * 1.7 + 5.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.4, 0.42, 0.34) * (0.85 + 0.3 * lcB), lichen * 0.45);
  float splash = 1.0 - smoothstep(0.0, 0.07, lcP.y - forestWaterSurface(lcP.xz));
  diffuseColor.rgb *= mix(1.0, 0.55, splash * step(0.08, forestWaterSurface(lcP.xz)));
}`,
  });
  applyRockSurface(material, {
    key: 'forest-stone', scale: 1.25, bump: 1.25, stain: '#6f5c40', stainAmount: 0.3, cavity: 0.8, strata: 0.16,
    dryRoughness: 0.8, wetRoughness: 0.12, wetness: 0.04, drips: 0.1, waterY: WATER_LEVEL, wetBand: 0.24,
    algae: '#3b4826', algaeAmount: 0.55, moss: { color: '#4a6420', amount: 0.62 },
    caustics: { centre: new THREE.Vector3(-0.18, WATER_LEVEL, -0.55), radius: 3.4, color: new THREE.Color(1.0, 0.92, 0.7).multiplyScalar(0.35), time },
  });
  const stoneGeometry = mergeGeometries(parts)!;
  parts.forEach(part => part.dispose());
  const stones = new THREE.Mesh(stoneGeometry, material); stones.name = 'forest-stone-surfaces';
  stones.castShadow = true; stones.receiveShadow = true; group.add(stones);

  // Cushion moss draped over the big stones' crowns: real thickness, soft lumpy
  // edges that tuck back into the rock, bright tips where the sun lands.
  const moss = new THREE.Mesh(mergeGeometries(mossParts)!, createStoneMossMaterial(uniforms));
  mossParts.forEach(part => part.dispose());
  moss.name = 'forest-stone-moss'; moss.castShadow = true; moss.receiveShadow = true;
  group.add(moss);

  return group;
}
