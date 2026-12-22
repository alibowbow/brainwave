import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, SKY_GLSL } from './sky';
import { STYLE_GLSL } from './style';
import { LIGHT_GLSL } from './terrain';
import { fbm2, islandReach, ISLANDS } from './world';

const SPOKES = 120;
const RINGS = 44;

/** How high an island stands at a place, given from its middle in metres: cliffs at its foot, a rounded green top. */
export function islandHeight(index: number, dx: number, dz: number) {
  const { x, z, radius, height } = ISLANDS[index];
  const reach = islandReach(index, Math.atan2(dz, dx)) * radius;
  const u = Math.hypot(dx, dz) / reach;
  if (u >= 1) return -2;
  const scale = 4 / radius;
  const rough = fbm2((x + dx) * scale, (z + dz) * scale, 4) - 0.47;
  // The small ones are stacks, nearly all cliff; the big one climbs to a peak off its middle.
  const stack = radius < 60;
  const cliff = height * (stack ? 0.6 : 0.24) * Math.pow(Math.min(1, (1 - u) * (stack ? 2.6 : 7)), 0.7) * (1 + (stack ? 1.5 : 0.5) * rough);
  const lean = Math.hypot(dx - 0.18 * radius, dz) / reach;
  const crown = height * (stack ? 0.4 : 0.76) * Math.pow(Math.max(0, 1 - lean * lean), stack ? 1 : 1.7) * (1 + 0.9 * rough);
  return cliff + crown;
}

function islandGeometry(index: number) {
  const { x, z, radius } = ISLANDS[index];
  const positions = new Float32Array(SPOKES * (RINGS + 1) * 3);
  const indices: number[] = [];
  let i = 0;
  for (let r = 0; r <= RINGS; r++) {
    for (let s = 0; s < SPOKES; s++) {
      const a = (s / SPOKES) * Math.PI * 2;
      // Rings crowd towards the shore, where the cliffs are.
      const d = Math.pow(r / RINGS, 0.7) * islandReach(index, a) * radius;
      const dx = Math.cos(a) * d;
      const dz = Math.sin(a) * d;
      positions.set([x + dx, islandHeight(index, dx, dz), z + dz], i);
      i += 3;
      if (r < RINGS) {
        const t = (s + 1) % SPOKES;
        const [p, q, u, v] = [r * SPOKES + s, r * SPOKES + t, (r + 1) * SPOKES + s, (r + 1) * SPOKES + t];
        indices.push(p, q, u, q, v, u);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Green-topped islands and stacks of rock out at sea, giving the horizon something to rest on. */
export function createIslands(sunDirection: THREE.Vector3) {
  const geometry = mergeGeometries(ISLANDS.map((_, i) => islandGeometry(i)), false);
  const material = new THREE.ShaderMaterial({
    uniforms: { uSunDir: { value: sunDirection }, uGeo: { value: 0 }, uHaze: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      void main() {
        vWorld = position;
        vNormal = normal;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      ${NOISE_GLSL}
      ${SKY_GLSL}
      ${LIGHT_GLSL}
      ${STYLE_GLSL}
      void main() {
        if (vWorld.y < 0.0) discard;
        vec3 n = normalize(vNormal);
        vec2 p = vWorld.xz;
        float along = p.x + 0.6 * p.y;
        // Pale rock in tilted beds, streaked down the face, damp at the foot.
        float beds = vnoise(vec2(along * 0.012, vWorld.y * 0.11 + along * 0.02));
        float gully = vnoise(vec2(along * 0.09, vWorld.y * 0.02));
        vec3 rock = mix(vec3(0.82, 0.74, 0.66), vec3(1.06, 1.0, 0.86), smoothstep(0.25, 0.75, beds * 0.4 + gully * 0.6));
        rock *= mix(0.72, 1.0, smoothstep(1.0, 9.0, vWorld.y));
        // Turf and dark clumps of trees on everything that is not cliff.
        float woods = smoothstep(0.46, 0.56, fbm3(p * 0.022 + 5.0));
        vec3 turf = mix(vec3(0.42, 0.7, 0.26), vec3(0.62, 0.8, 0.34), fbm3(p * 0.012));
        turf = mix(turf, vec3(0.12, 0.4, 0.2) * (0.7 + 0.7 * vnoise(p * 0.09)), woods);
        vec3 col = mix(turf, rock, smoothstep(0.36, 0.52, 1.0 - n.y + 0.2 * (vnoise(p * 0.05) - 0.5)));
        col = lightGround(col, n, 1.0);
        gl_FragColor = still(addHaze(col, vWorld, cameraPosition), vWorld, 40.0);
      }
    `,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { mesh, material };
}
