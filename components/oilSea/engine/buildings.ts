import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, SKY_GLSL } from './sky';
import { STYLE_GLSL } from './style';
import { LIGHT_GLSL } from './terrain';
import { islandHeight } from './islands';
import { HUB, millFacing } from './windmills';
import { CAMERA, CASTLE, cleared, coastDistance, farmland, fieldAt, HAMLETS, headlandFall, ISLANDS, shoreX, terrainHeight, WINDMILLS } from './world';

type Colour = [number, number, number];

const WALLS: Colour[] = [
  [0.98, 0.96, 0.9],
  [1.0, 0.92, 0.76],
  [0.86, 0.94, 0.98],
  [1.0, 0.99, 0.96],
];
const ROOFS: Colour[] = [
  [0.88, 0.42, 0.28],
  [0.8, 0.34, 0.24],
  [0.42, 0.5, 0.58],
  [0.92, 0.55, 0.34],
];

/** The lighthouse on the bay's northern headland, above the cliff where it shows from the viewer's hill. */
export const LIGHTHOUSE = { x: 22, z: -3795 };

/** A gable roof: a prism one unit wide and deep, its ridge along z, one unit high. */
export function roofGeometry() {
  const p = [
    // Two slopes.
    -0.5, 0, -0.5, 0, 1, 0.5, 0, 1, -0.5,
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0, 1, 0.5,
    0.5, 0, -0.5, 0, 1, 0.5, 0.5, 0, 0.5,
    0.5, 0, -0.5, 0, 1, -0.5, 0, 1, 0.5,
    // Gable ends.
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5,
    0.5, 0, -0.5, -0.5, 0, -0.5, 0, 1, -0.5,
  ];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * The buildings of the coast, far and small: a harbour village on the slope
 * above the far end of the beach with its church, a castle on its own hill,
 * windmills and hamlets, farmhouses and barns among the fields, a village
 * out on the island, parasols on the beach, and a lighthouse on the bay's
 * northern headland. One mesh, coloured per vertex, lit like the land.
 */
export function createBuildings(sunDirection: THREE.Vector3) {
  let s = 4711;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  box.deleteAttribute('uv');
  const roof = roofGeometry();
  const cylinder = new THREE.CylinderGeometry(0.78, 1, 1, 14, 1).translate(0, 0.5, 0);
  cylinder.deleteAttribute('uv');
  const cone = new THREE.ConeGeometry(1, 1, 14).translate(0, 0.5, 0);
  cone.deleteAttribute('uv');
  const pyramid = new THREE.ConeGeometry(0.72, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0);
  pyramid.deleteAttribute('uv');
  const parts: THREE.BufferGeometry[] = [];
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const add = (base: THREE.BufferGeometry, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, colour: Colour, sunk = 0) => {
    const part = base.clone();
    // What the shader needs to paint windows and tiles: metres along the face, metres up from the ground, and its kind.
    const face = new Float32Array(part.attributes.position.count * 3);
    if (base === box || base === roof) for (let i = 0; i < part.attributes.position.count; i++) {
      const across = Math.abs(part.attributes.normal.getX(i)) > 0.5;
      face.set([across ? part.attributes.position.getZ(i) * sz : part.attributes.position.getX(i) * sx, part.attributes.position.getY(i) * sy - sunk, base === roof ? 2 : sunk > 0 ? 1 : 0], i * 3);
    }
    part.setAttribute('aFace', new THREE.BufferAttribute(face, 3));
    quaternion.setFromAxisAngle(up, yaw);
    matrix.compose(new THREE.Vector3(x, y, z), quaternion, new THREE.Vector3(sx, sy, sz));
    part.applyMatrix4(matrix);
    const colours = new Float32Array(part.attributes.position.count * 3);
    for (let i = 0; i < colours.length; i += 3) colours.set(colour, i);
    part.setAttribute('color', new THREE.BufferAttribute(colours, 3));
    parts.push(part.index ? part.toNonIndexed() : part);
  };
  const slopeAt = (x: number, z: number) => {
    const h = terrainHeight(x, z);
    return { h, slope: Math.hypot(terrainHeight(x + 5, z) - h, terrainHeight(x, z + 5) - h) / 5, gx: terrainHeight(x + 5, z) - h, gz: terrainHeight(x, z + 5) - h };
  };
  /** A house set into the slope, turned along it; its walls reach down to the lower ground. */
  const house = (x: number, z: number, width: number, depth: number, height: number, wall: Colour, roofColour: Colour, pitch = 0.45) => {
    const ground = slopeAt(x, z);
    const yaw = Math.atan2(ground.gx, ground.gz) + (rand() < 0.5 ? 0 : Math.PI / 2) + (rand() - 0.5) * 0.3;
    const drop = ground.slope * Math.max(width, depth) * 0.6;
    add(box, x, ground.h - drop, z, yaw, width, height + drop, depth, wall, Math.max(0.01, drop));
    add(roof, x, ground.h + height, z, yaw, width * 1.12, width * pitch, depth * 1.08, roofColour);
  };

  // The village on the slope above the far end of the beach.
  const village = { x: 250, z: -2720 };
  let houses = 0;
  for (let tries = 0; houses < 58 && tries < 900; tries++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 230;
    const x = village.x + Math.cos(a) * r * 0.8;
    const z = village.z + Math.sin(a) * r * 1.3;
    if (-coastDistance(x, z) < 55) continue;
    if (slopeAt(x, z).slope > 0.5) continue;
    const width = 7 + rand() * 6;
    house(x, z, width, width * (1.2 + 0.5 * rand()), 5 + rand() * 4, WALLS[Math.floor(rand() * WALLS.length)], ROOFS[Math.floor(rand() * ROOFS.length)]);
    houses++;
  }
  /** A church: a nave, and a tower with a spire. */
  const church = (x: number, z: number) => {
    const ground = slopeAt(x, z);
    const yaw = Math.atan2(ground.gx, ground.gz);
    house(x, z, 11, 24, 10, [0.95, 0.93, 0.88], [0.5, 0.46, 0.44], 0.55);
    const tx = x + Math.sin(yaw) * 13;
    const tz = z + Math.cos(yaw) * 13;
    const th = terrainHeight(tx, tz);
    add(box, tx, th - 3, tz, yaw, 6, 27, 6, [0.94, 0.92, 0.87]);
    add(pyramid, tx, th + 24, tz, yaw, 6.2, 13, 6.2, [0.44, 0.42, 0.42]);
  };
  church(village.x + 30, village.z - 20);

  // Its harbour: a stone mole reaching out from the beach with a beacon at its end, and boats moored in its lee.
  {
    const z = village.z + 130;
    const shore = shoreX(z);
    add(box, shore - 55, -2, z + 14, -0.24, 150, 6.5, 9, [0.86, 0.82, 0.74]);
    add(box, shore - 55, 4, z + 18, -0.24, 150, 2, 2.5, [0.95, 0.92, 0.85]);
    const end = { x: shore - 126, z: z - 3 };
    add(cylinder, end.x, 3, end.z, 0, 3, 13, 3, [0.97, 0.97, 0.95]);
    add(cylinder, end.x, 9, end.z, 0, 2.9, 3, 2.9, [0.86, 0.22, 0.16]);
    add(cone, end.x, 16, end.z, 0, 3, 3.5, 3, [0.86, 0.22, 0.16]);
    const HULLS: Colour[] = [[0.97, 0.97, 0.95], [0.2, 0.5, 0.78], [0.95, 0.4, 0.3], [1, 0.82, 0.4]];
    for (let i = 0; i < 14; i++) {
      const bx = shore - 14 - rand() * 95;
      const bz = z - 28 - rand() * 95;
      if (coastDistance(bx, bz) < 5) continue;
      const yaw = rand() * 0.8 - 0.4;
      add(box, bx, -0.2, bz, yaw, 9, 2, 3.2, HULLS[i % HULLS.length]);
      add(box, bx, 1.5, bz, yaw, 3.4, 1.9, 2.3, [0.97, 0.96, 0.92]);
      add(box, bx + 1.4, 1.5, bz, yaw, 0.35, 11, 0.35, [0.5, 0.4, 0.32]);
    }
  }

  // The castle on its hill: a ring of walls with round towers, and inside it the keep, its turrets and a chapel.
  {
    const stone: Colour = [1.0, 0.96, 0.87];
    const slate: Colour = [0.24, 0.42, 0.66];
    const ground = terrainHeight(CASTLE.x, CASTLE.z);
    const tower = (dx: number, dz: number, radius: number, height: number, point: number, colour = slate) => {
      const x = CASTLE.x + dx;
      const z = CASTLE.z + dz;
      const base = Math.min(ground, terrainHeight(x, z)) - 4;
      const top = ground + height;
      add(cylinder, x, base, z, 0, radius * 1.12, top - base, radius * 1.12, stone);
      // A wider gallery under the roof, and a dark band of openings below it.
      add(cylinder, x, top - radius * 1.5, z, 0, radius * 1.02, radius * 0.5, radius * 1.02, [0.5, 0.48, 0.5]);
      add(cylinder, x, top - radius, z, 0, radius * 1.42, radius, radius * 1.42, [0.98, 0.93, 0.83]);
      add(cone, x, top, z, 0, radius * 1.3, point, radius * 1.3, colour);
    };
    const CORNERS = 7;
    const ring = Array.from({ length: CORNERS }, (_, i) => {
      const a = (i / CORNERS) * Math.PI * 2 + 0.3;
      return { x: Math.cos(a) * 52, z: Math.sin(a) * 40 };
    });
    ring.forEach((from, i) => {
      const to = ring[(i + 1) % CORNERS];
      const length = Math.hypot(to.x - from.x, to.z - from.z);
      const x = CASTLE.x + (from.x + to.x) / 2;
      const z = CASTLE.z + (from.z + to.z) / 2;
      const base = Math.min(ground, terrainHeight(CASTLE.x + from.x, CASTLE.z + from.z), terrainHeight(CASTLE.x + to.x, CASTLE.z + to.z)) - 6;
      const yaw = -Math.atan2(to.z - from.z, to.x - from.x);
      add(box, x, base, z, yaw, length, ground + 9 - base, 4, stone);
      // Battlements.
      for (let k = 0.5; k < length / 5; k++) {
        const t = (k * 5) / length;
        add(box, CASTLE.x + from.x + (to.x - from.x) * t, ground + 9, CASTLE.z + from.z + (to.z - from.z) * t, yaw, 2.6, 2.4, 4, stone);
      }
      tower(from.x, from.z, 6, 17 + 4 * (i % 2), 12);
    });
    const block = (dx: number, dz: number, w: number, h: number, d: number, pitch: number) => {
      add(box, CASTLE.x + dx, ground - 4, CASTLE.z + dz, 0.2, w, h + 4, d, stone, 4);
      add(roof, CASTLE.x + dx, ground + h, CASTLE.z + dz, 0.2, w * 1.08, pitch, d * 1.06, slate);
    };
    block(0, -4, 27, 38, 24, 18);
    block(-24, 6, 18, 22, 26, 12);
    block(25, 8, 17, 18, 24, 11);
    tower(-15, 9, 5.4, 58, 22);
    tower(14, 7, 4.6, 48, 18);
    tower(3, -17, 6.6, 72, 27);
    tower(-31, -8, 4.2, 36, 15);
    tower(33, -4, 4.4, 33, 15);
    for (const [dx, dz, top] of [[3, -17, 99], [-15, 9, 80]]) {
      add(box, CASTLE.x + dx, ground + top - 1, CASTLE.z + dz, 0, 0.6, 9, 0.6, [0.4, 0.36, 0.34]);
      add(box, CASTLE.x + dx + 4, ground + top + 4, CASTLE.z + dz, 0, 8, 3.6, 0.4, [0.98, 0.36, 0.3]);
    }
  }

  // The windmills' towers (the sails turn in every frame), and hamlets each round a church.
  WINDMILLS.forEach((mill, i) => {
    const h = terrainHeight(mill.x, mill.z);
    const s = mill.size;
    add(cylinder, mill.x, h - 3, mill.z, 0, 6 * s, 3 + 19 * s, 6 * s, [1.0, 0.98, 0.93]);
    add(cylinder, mill.x, h + 5 * s, mill.z, 0, 6.3 * s, 0.9 * s, 6.3 * s, [0.6, 0.46, 0.36]);
    add(cone, mill.x, h + 19 * s, mill.z, 0, 5.6 * s, 7 * s, 5.6 * s, [0.86, 0.4, 0.28]);
    const facing = millFacing(i);
    add(box, mill.x + Math.sin(facing) * 3 * s, h + (HUB.up - 0.7) * s, mill.z + Math.cos(facing) * 3 * s, facing, 1.4 * s, 1.4 * s, HUB.out * 1.1 * s, [0.5, 0.36, 0.26]);
  });
  for (const hamlet of HAMLETS) {
    church(hamlet.x, hamlet.z);
    for (let n = 0, tries = 0; n < hamlet.houses && tries < 200; tries++) {
      const a = rand() * Math.PI * 2;
      const r = (0.2 + 0.8 * Math.sqrt(rand())) * hamlet.radius;
      const x = hamlet.x + Math.cos(a) * r;
      const z = hamlet.z + Math.sin(a) * r;
      if (cleared(x, z) || slopeAt(x, z).slope > 0.45) continue;
      const width = 8 + rand() * 5;
      house(x, z, width, width * (1.2 + 0.5 * rand()), 5.5 + rand() * 4, WALLS[Math.floor(rand() * WALLS.length)], ROOFS[Math.floor(rand() * ROOFS.length)]);
      n++;
    }
  }

  // White houses climbing the island, towards a watchtower on its top.
  {
    const island = ISLANDS[0];
    for (let n = 0, tries = 0; n < 34 && tries < 400; tries++) {
      const a = 0.35 + rand() * 1.9;
      const r = island.radius * (0.42 + 0.42 * rand());
      const dx = Math.cos(a) * r;
      const dz = Math.sin(a) * r;
      const h = islandHeight(0, dx, dz);
      if (h < 30) continue;
      const width = 16 + rand() * 9;
      add(box, island.x + dx, h - 12, island.z + dz, rand(), width, 26, width, WALLS[n % 2 ? 0 : 3]);
      add(roof, island.x + dx, h + 14, island.z + dz, rand(), width * 1.1, 8, width * 1.1, ROOFS[n % 2]);
      n++;
    }
    const top = islandHeight(0, 0.18 * island.radius, 0);
    add(cylinder, island.x + 0.18 * island.radius, top - 10, island.z, 0, 13, 66, 13, [1.0, 0.97, 0.9]);
    add(cone, island.x + 0.18 * island.radius, top + 56, island.z, 0, 15, 26, 15, [0.24, 0.42, 0.66]);
  }

  // Farmhouses and barns among the fields on the hills.
  let farms = 0;
  for (let tries = 0; farms < 12 && tries < 4000; tries++) {
    const bearing = CAMERA.yaw + 0.1 + rand() * 0.6;
    const distance = 350 + rand() * 1800;
    const x = CAMERA.x + Math.sin(bearing) * distance;
    const z = CAMERA.z - Math.cos(bearing) * distance;
    if (-coastDistance(x, z) < 150 || headlandFall(x, z) < 1.2) continue;
    const ground = slopeAt(x, z);
    if (ground.slope > 0.25 || farmland(x, z, ground.slope) < 0.5) continue;
    // By a hedge, as farms are.
    const border = fieldAt(x, z).border;
    if (border < 8 || border > 30) continue;
    house(x, z, 9 + rand() * 4, 15 + rand() * 6, 6 + rand() * 2, WALLS[Math.floor(rand() * WALLS.length)], ROOFS[Math.floor(rand() * 2)]);
    // A barn beside it.
    const bx = x + (rand() - 0.5) * 50;
    const bz = z + (rand() - 0.5) * 50;
    house(bx, bz, 12 + rand() * 4, 22 + rand() * 8, 7, [0.74, 0.58, 0.42], [0.55, 0.42, 0.36], 0.42);
    farms++;
  }

  // The lighthouse, and its keeper's cottage.
  {
    const { x, z } = LIGHTHOUSE;
    const h = terrainHeight(x, z);
    add(cylinder, x, h - 2, z, 0, 6.5, 42, 6.5, [0.97, 0.97, 0.95]);
    add(cylinder, x, h + 20, z, 0, 5.8, 8, 5.8, [0.8, 0.16, 0.12]);
    add(cylinder, x, h + 38, z, 0, 5.6, 1.5, 5.6, [0.22, 0.24, 0.26]);
    add(cylinder, x, h + 39.5, z, 0, 3.8, 6, 3.8, [0.24, 0.3, 0.34]);
    add(cone, x, h + 45.5, z, 0, 4.6, 6, 4.6, [0.8, 0.16, 0.12]);
    house(x + 22, z + 16, 10, 16, 6, [0.97, 0.97, 0.95], [0.8, 0.16, 0.12]);
  }

  // Parasols and towels on the sand, in bright colours, thickest at this end of the beach.
  const canopy = new THREE.ConeGeometry(1, 1, 8).translate(0, 0.5, 0);
  canopy.deleteAttribute('uv');
  const BRIGHT: Colour[] = [[1, 0.36, 0.34], [1, 0.82, 0.26], [0.3, 0.74, 1], [1, 1, 1], [1, 0.56, 0.72], [0.36, 0.86, 0.66]];
  for (let i = 0; i < 90; i++) {
    const z = -170 - Math.pow(rand(), 1.4) * 1700;
    const x = shoreX(z) + 13 + rand() * 20;
    const h = terrainHeight(x, z);
    const inland = -coastDistance(x, z);
    if (inland < 11 || inland > 34 || headlandFall(x, z) < 1.05) continue;
    const pick = Math.floor(rand() * BRIGHT.length);
    const yaw = rand() * Math.PI;
    add(cylinder, x, h - 0.5, z, 0, 0.09, 3.2, 0.09, [0.98, 0.96, 0.9]);
    add(canopy, x, h + 2.1, z, yaw, 2.3, 1.1, 2.3, BRIGHT[pick]);
    add(box, x + 1.6, h - 0.1, z + 0.6, yaw, 1.4, 0.3, 2.6, BRIGHT[(pick + 2) % BRIGHT.length]);
  }

  const geometry = mergeGeometries(parts, false);
  geometry.computeBoundingSphere();
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDirection },
      uGeo: { value: 0 },
      uHaze: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec3 aFace;
      varying vec3 vFace;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vColour;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        vNormal = normal;
        vColour = color;
        vFace = aFace;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vColour;
      varying vec3 vFace;
      ${NOISE_GLSL}
      ${SKY_GLSL}
      ${LIGHT_GLSL}
      ${STYLE_GLSL}
      void main() {
        vec3 paint = vColour;
        // Finer than a pixel, these are averaged away by the kept picture's many samples.
        if (vFace.z > 1.5) {
          // Rows of tiles, weathered unevenly.
          paint *= 0.9 + 0.14 * step(0.35, fract(vFace.y * 1.6)) - 0.1 * vnoise(vFace.xy * 0.8 + vWorld.x);
        } else if (vFace.z > 0.5) {
          // Shuttered windows in a row on each floor, a stone footing, and shade under the eaves.
          vec2 cell = vec2(fract(vFace.x / 3.4 + 0.5) - 0.5, fract(vFace.y / 3.3) - 0.52) * vec2(3.4, 3.3);
          float pane = step(abs(cell.x), 0.5) * step(abs(cell.y), 0.75);
          float shutter = step(abs(cell.x), 1.0) * step(abs(cell.y), 0.8) - pane;
          float walls = step(0.3, vFace.y);
          paint = mix(paint, vec3(0.24, 0.36, 0.48), pane * walls);
          paint = mix(paint, vec3(0.34, 0.56, 0.52), max(0.0, shutter) * walls);
          paint = mix(paint, vec3(0.62, 0.6, 0.56), step(vFace.y, 0.6));
          paint *= 0.93 + 0.1 * vnoise(vFace.xy * 0.9 + vWorld.z);
        }
        vec3 col = lightGround(paint, normalize(vNormal), 1.0);
        gl_FragColor = still(addHaze(col, vWorld, cameraPosition), vWorld, 40.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  for (const base of [box, roof, cylinder, cone, pyramid, canopy]) base.dispose();
  return { mesh, material };
}
