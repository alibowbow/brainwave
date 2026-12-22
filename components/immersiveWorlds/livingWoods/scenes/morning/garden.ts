import * as THREE from 'three';
import { noise3, seeded } from '../../../shared/render/noise';
import { buildTree } from '../../../shared/render/treeGeometry';
import { edit, leafDepth, leafMaterial, softShadow, WIND_GLSL } from './kit';
import { GAP, gardenHeight, mix, pathX, smooth, WALL_Z } from './layout';
import { CardBatch, CELL, cellRect, createLeafAtlas, type LeafAtlas } from './leaves';
import { boulder, layStones, slab, stoneMaterial, type Laid } from './stone';

/*
 * The garden between the porch and the wall: a lawn with a stepping-stone
 * path, a persimmon tree, hydrangeas and roses, soy-sauce jars on their stone
 * stand and a low dry-stone wall with a way out into the valley.
 */

const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// ---- Ground ---------------------------------------------------------------------------------------------

function groundGeometry() {
  const columns = 130, rows = 64, x0 = -23, x1 = 23, z0 = 1.2, z1 = -13.5;
  const position: number[] = [], index: number[] = [];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= columns; c++) {
    const x = mix(x0, x1, c / columns), z = mix(z0, z1, r / rows);
    position.push(x, gardenHeight(x, z), z);
    if (r < rows && c < columns) { const a = r * (columns + 1) + c, b = a + columns + 1; index.push(a, a + 1, b, a + 1, b + 1, b); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index); geometry.computeVertexNormals();
  return geometry;
}

function groundMaterial(noise: THREE.Texture) {
  const material = new THREE.MeshLambertMaterial();
  edit(material, 'garden-ground', shader => {
    shader.uniforms.tNoise = { value: noise };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvAt = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; uniform sampler2D tNoise;')
      .replace('#include <color_fragment>', /* glsl */ `
{
  vec4 a = texture2D(tNoise, vAt.xz * 0.11), b = texture2D(tNoise, vAt.xz * 0.53 + 0.4), c = texture2D(tNoise, vAt.xz * 2.7);
  vec3 turf = mix(vec3(0.050, 0.090, 0.020), vec3(0.105, 0.150, 0.034), a.r * 0.6 + b.g * 0.4);
  vec3 soil = mix(vec3(0.105, 0.075, 0.048), vec3(0.185, 0.140, 0.092), b.r) * (0.75 + 0.5 * c.g);
  // Bare earth along the path, under the shrubs and by the step.
  float s = clamp((-vAt.z - 0.2) / 9.2, 0.0, 1.0), path = 0.55 + sin(s * 3.6) * 0.95;
  float bare = 1.0 - smoothstep(0.30, 0.62, abs(vAt.x - path) + (b.b - 0.5) * 0.7);
  bare = max(bare, (1.0 - smoothstep(-9.1, -8.2, vAt.z + (b.a - 0.5) * 1.2)));
  bare = max(bare, smoothstep(-0.25, 0.25, vAt.z + (b.a - 0.5) * 0.6));
  diffuseColor.rgb = mix(turf * (0.7 + 0.6 * c.r), soil, bare * 0.9);
}`);
  });
  return softShadow(material);
}

// ---- Grass ----------------------------------------------------------------------------------------------

/** How well grass grows here: 0 on the path and under the stones, 1 on open lawn. */
function lawn(x: number, z: number) {
  const edge = noise3(x * 2.1, 5.5, z * 2.1) * 0.12;
  return smooth(0.34, 0.62, Math.abs(x - pathX(z)) + edge) * smooth(WALL_Z + 0.25, WALL_Z + 1.1, z + edge) * smooth(0.12, -0.25, z - edge);
}

/** One tuft: `blades` blades of `spans` bent spans and a tip. */
function tuft(seed: number, blades: number, spans: number, wide: number) {
  const random = seeded(seed);
  const position: number[] = [], normal: number[] = [], uv: number[] = [], index: number[] = [];
  for (let b = 0; b < blades; b++) {
    const a = b * 2.4 + random(), out = 0.012 + random() * 0.034, lean = 0.08 + random() * 0.42, tall = 0.6 + random() * 0.45, turn = random() * 6.283, half = 0.5;
    const cx = Math.cos(a), cz = Math.sin(a), wx = Math.cos(turn), wz = Math.sin(turn), base = position.length / 3;
    for (let i = 0; i <= spans; i++) {
      const t = i / spans, width = (i === spans ? 0 : 1 - t * 0.45) * half * wide, bend = lean * t * t * 0.55 * tall, h = tall * (t - 0.18 * lean * t * t);
      for (const s of i === spans ? [0] : [-1, 1]) {
        position.push(cx * out + cx * bend + wx * width * s, h, cz * out + cz * bend + wz * width * s);
        normal.push(cx * 0.35 - wz * s * 0.3, 1, cz * 0.35 + wx * s * 0.3); uv.push(s, t);
      }
      const k = base + i * 2;
      if (i < spans - 1) index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); else if (i < spans) index.push(k, k + 1, k + 2);
    }
  }
  return { position, normal, uv, index };
}

/** Where tufts stand for a view this wide (half-width per metre of distance): as many as the eye can count, and no farther out. */
function sow(wide: number) {
  const random = seeded(8181), at: number[] = [], look: number[] = [];
  const plant = (x: number, z: number, height: number, spread: number, hue: number) => { at.push(x, gardenHeight(x, z) - 0.006, z, height); look.push(random() * 6.283, spread, hue, random()); };
  const count = Math.round(4000 + 5500 * wide); let guard = 0;
  while (at.length < count * 4 && guard++ < 70000) {
    const z = 0.05 - Math.pow(random(), 1.25) * 9.1, x = (random() * 2 - 1) * ((5 - z) * wide + 0.3), grow = lawn(x, z);
    if (random() > grow * 1.15) continue;
    const patch = noise3(x * 0.55, 1.1, z * 0.55), distance = 5 - z;
    plant(x, z, (0.058 + random() * 0.036 + Math.max(0, patch) * 0.03) * (0.7 + 0.3 * grow) * (1 + distance * 0.012), 1 + distance * 0.085, 0.5 + patch * 0.8);
  }
  // Longer grass that the mower never reaches: along the wall, the porch step and the stones.
  for (let i = 0; i < 1500; i++) {
    const by = random(); let x: number, z: number;
    if (by < 0.55) { x = (random() * 2 - 1) * Math.max(6, 14.4 * wide); z = WALL_Z + 0.22 + random() * 0.55; if (Math.abs(x - GAP.x) < GAP.half) continue; }
    else if (by < 0.8) { z = -0.6 - random() * 8.2; x = pathX(z) + (random() < 0.5 ? -1 : 1) * (0.33 + random() * 0.14); }
    else { x = (random() * 2 - 1) * Math.max(2.6, 5 * wide); z = 0.12 - random() * 0.3; }
    plant(x, z, 0.13 + random() * (by < 0.55 ? 0.24 : 0.07), 1.3 + (5 - z) * 0.07, 0.35 + random() * 0.5);
  }
  return { at, look };
}

function grass(time: { value: number }) {
  const material = leafMaterial({
    key: 'grass', time, through: 0.55, vertex: /* glsl */ `
float ca = cos(aLook.x), sa = sin(aLook.x);
vec3 blade = vec3(position.x * aLook.y, position.y, position.z * aLook.y);
blade = vec3(ca * blade.x - sa * blade.z, blade.y, sa * blade.x + ca * blade.z);
// Width stays in metres while the tuft grows taller.
transformed = aTuft.xyz + vec3(blade.x * mix(1.0, aTuft.w * 7.5, uv.y), blade.y * aTuft.w, blade.z * mix(1.0, aTuft.w * 7.5, uv.y));
float gust = windGust(aTuft.xz);
float push = uv.y * uv.y * aTuft.w * (0.16 + 0.52 * gust + 0.12 * sin(uWindTime * 3.1 + aTuft.x * 5.0 + aTuft.z * 3.0));
transformed += vec3(push, -push * 0.35, push * 0.35);
vBlade = vec3(uv.y, aLook.z, aLook.w);`,
  });
  edit(material, 'grass-tone', shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aTuft, aLook; varying vec3 vBlade;')
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(vec3(cos(aLook.x) * normal.x - sin(aLook.x) * normal.z, normal.y * 1.4, sin(aLook.x) * normal.x + cos(aLook.x) * normal.z));');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBlade;')
      .replace('#include <color_fragment>', /* glsl */ `
{
  vec3 fresh = mix(vec3(0.058, 0.132, 0.030), vec3(0.128, 0.190, 0.044), clamp(vBlade.y, 0.0, 1.0));
  fresh = mix(fresh, vec3(0.265, 0.235, 0.095), step(0.94, vBlade.z) * 0.8);
  diffuseColor.rgb = fresh * mix(0.62, 1.06, vBlade.x) * (0.86 + 0.28 * fract(vBlade.z * 7.0));
}`).replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
  });
  // Close by every blade bends; past the first beds a blade is two triangles wide and its tuft fuller.
  const group = new THREE.Group(), NEAR = -1.9;
  const meshes = [tuft(8080, 7, 3, 0.0118), tuft(8082, 6, 2, 0.0135)].map(({ position, normal, uv, index }) => {
    const mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), material), { geometry } = mesh;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setAttribute('aWind', new THREE.Float32BufferAttribute(new Float32Array(position.length), 3));
    geometry.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(new Float32Array(position.length / 3 * 2), 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(position.length).fill(1), 3));
    geometry.setIndex(index);
    mesh.frustumCulled = false; mesh.receiveShadow = true; group.add(mesh);
    return mesh;
  });
  let sown = 0;
  return {
    group,
    /** Sows the lawn for a view of this half-width per metre; small changes keep what stands. */
    fit(wide: number) {
      if (Math.abs(wide - sown) < sown * 0.06) return;
      sown = wide;
      const { at, look } = sow(wide), all = Array.from({ length: at.length / 4 }, (_, i) => i);
      meshes.forEach((mesh, far) => {
        const own = all.filter(i => (at[i * 4 + 2] > NEAR) === !far);
        const pick = (from: number[]) => { const out = new Float32Array(own.length * 4); own.forEach((i, k) => { for (let c = 0; c < 4; c++) out[k * 4 + c] = from[i * 4 + c]; }); return new THREE.InstancedBufferAttribute(out, 4); };
        // A buffer cannot grow in place: let the old ones go with their geometry's vertex state.
        const next = new THREE.InstancedBufferGeometry().copy(mesh.geometry as THREE.InstancedBufferGeometry);
        next.setAttribute('aTuft', pick(at)); next.setAttribute('aLook', pick(look)); next.instanceCount = own.length;
        mesh.geometry.dispose(); mesh.geometry = next;
      });
    },
  };
}

// ---- Stone: path, wall, jar stand -----------------------------------------------------------------------

function masonry(noise: THREE.Texture, grain: THREE.Texture) {
  const random = seeded(1212), range = (a: number, b: number) => a + random() * (b - a);
  const kinds = [1, 2, 3, 4, 5].map(seed => boulder(seed, 2)), rubble = [9, 10].map(seed => boulder(seed, 1)), gate = [12, 15].map(seed => boulder(seed, 4, 0.3)), flat = [6, 7, 8].map(slab);
  const tone = (l: number) => new THREE.Color().setRGB(l * range(0.96, 1.08), l * range(0.94, 1.02), l * range(0.84, 0.98));
  const place = (x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, tilt = 0) => new THREE.Matrix4().compose(v3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt * range(-1, 1), yaw, tilt * range(-1, 1))), v3(sx, sy, sz));
  const wall: Laid[] = [], path: Laid[] = [];
  // Courses of field stones, each stone leaning on two below it.
  const HEIGHT = 0.66;
  for (let row = 0; row < 4; row++) {
    let x = -22 + random() * 0.3;
    while (x < 22) {
      const w = range(0.17, 0.30) * (row === 3 ? 1.15 : 1.12 - row * 0.05), h = HEIGHT / 4 * range(0.56, 0.70), cx = x + w;
      x += w * 1.9;
      if (Math.abs(cx - GAP.x) < GAP.half + w * 0.4) continue;
      const wander = noise3(cx * 0.4, 6.1, 0.3) * 0.1, ground = gardenHeight(cx, WALL_Z);
      // The top course is ragged: some stones have fallen, some stand proud.
      if (row === 3 && random() < 0.16) continue;
      wall.push({ geometry: kinds[Math.floor(random() * kinds.length)], color: tone(range(0.19, 0.36)), matrix: place(cx, ground - 0.02 + (row + 0.5) * HEIGHT / 4 + range(-0.015, 0.02), WALL_Z + wander + range(-0.03, 0.05) - row * 0.012, w * 1.2, h * 1.3, range(0.20, 0.26), range(-0.25, 0.25), 0.1) });
      // Smaller ones packed behind the joints.
      wall.push({ geometry: rubble[row % 2], color: tone(range(0.13, 0.20)), matrix: place(cx + w * 0.95, ground - 0.02 + (row + 0.35) * HEIGHT / 4, WALL_Z + wander - 0.13, w * 0.95, h * 1.25, 0.17, random() * 3, 0.2) });
    }
  }
  // Gate stones, and a few that rolled off.
  for (const side of [-1, 1]) wall.push({ geometry: gate[side < 0 ? 0 : 1], color: tone(0.29), matrix: place(GAP.x + side * (GAP.half + 0.1), gardenHeight(GAP.x, WALL_Z) + 0.3, WALL_Z + 0.02, 0.24, 0.36, 0.25, side * 0.4 + 0.6, 0.05) });
  for (const [x, z, s] of [[-1.55, -8.75, 0.13], [-3.3, -8.7, 0.1], [2.9, -8.8, 0.12], [1.95, -8.98, 0.08]] as const) wall.push({ geometry: kinds[2], color: tone(0.27), matrix: place(x, gardenHeight(x, z) + s * 0.4, z, s * 1.2, s * 0.8, s, random() * 3, 0.3) });
  // Stepping stones, worn flat, sunk almost to the turf.
  let z = -0.62;
  for (let i = 0; z > WALL_Z - 1.6; i++) {
    const r = range(0.23, 0.30), x = pathX(z) + range(-0.05, 0.05), slope = (pathX(z - 0.2) - pathX(z + 0.2)) / 0.4;
    path.push({ geometry: flat[i % 3], color: tone(range(0.21, 0.29)), matrix: place(x, gardenHeight(x, z) - 0.02, z, r * range(0.98, 1.2), 0.05, r * range(0.8, 0.95), Math.atan(slope) + range(-0.3, 0.3), 0.025) });
    z -= r * 1.7 + range(0.17, 0.25);
  }
  // The step down from the porch.
  path.push({ geometry: flat[1], color: tone(0.25), matrix: place(pathX(0) + 0.05, -0.10, 0.06, 0.62, 0.10, 0.27, 0.03) });
  // The jar stand.
  for (const [x, zz, sx, sz] of [[2.05, -5.55, 0.5, 0.40], [2.85, -5.72, 0.52, 0.44], [2.42, -6.22, 0.62, 0.4], [3.35, -6.25, 0.55, 0.42]] as const) path.push({ geometry: flat[2], color: tone(0.27), matrix: place(x, gardenHeight(x, zz) + 0.04, zz, sx, 0.085, sz, range(-0.2, 0.2), 0.02) });
  const group = new THREE.Group();
  // The wall in lengths, so a narrow view need not draw its ends.
  const wallMaterial = stoneMaterial(noise, grain, { key: 'wall', moss: 0.30, relief: 0.9 }), lengths = [-23, -8, 0, 8, 23];
  const wallMeshes = lengths.slice(1).map((end, i) => new THREE.Mesh(layStones(wall.filter(s => s.matrix.elements[12] >= lengths[i] && s.matrix.elements[12] < end)), wallMaterial));
  const pathMesh = new THREE.Mesh(layStones(path), stoneMaterial(noise, grain, { key: 'path', moss: 0.04, relief: 0.6 }));
  // Earth packed behind the stones, so no light leaks through the joints.
  const core: THREE.BufferGeometry[] = [];
  for (const [a, b] of [[-22.2, GAP.x - GAP.half - 0.34], [GAP.x + GAP.half + 0.34, 22.2]]) { const box = new THREE.BoxGeometry(b - a, HEIGHT * 0.60, 0.12); box.translate((a + b) / 2, gardenHeight(0, WALL_Z) + HEIGHT * 0.24, WALL_Z - 0.10); core.push(box); }
  const coreMaterial = softShadow(new THREE.MeshLambertMaterial({ color: '#4d4030' }));
  for (const box of core) { const mesh = new THREE.Mesh(box, coreMaterial); mesh.castShadow = mesh.receiveShadow = true; group.add(mesh); }
  for (const mesh of [...wallMeshes, pathMesh]) { mesh.castShadow = mesh.receiveShadow = true; group.add(mesh); }
  for (const g of [...kinds, ...rubble, ...gate, ...flat]) g.dispose();
  return group;
}

// ---- Soy-sauce jars -------------------------------------------------------------------------------------

function jars(noise: THREE.Texture) {
  const profile = (r: number, h: number) => {
    const points: [number, number][] = [[0, 0], [0.62, 0], [0.66, 0.02], [0.80, 0.18], [0.94, 0.40], [1.0, 0.58], [0.97, 0.74], [0.86, 0.86], [0.70, 0.93], [0.66, 0.95], [0.72, 0.965], [0.74, 0.985], [0.70, 1.0]];
    return new THREE.SplineCurve(points.map(([x, y]) => new THREE.Vector2(x * r, y * h))).getPoints(30).map(p => new THREE.Vector2(Math.max(p.x, 0), Math.max(p.y, 0)));
  };
  const lid = (r: number) => new THREE.SplineCurve(([[0.80, 0], [0.86, 0.02], [0.84, 0.06], [0.62, 0.115], [0.26, 0.15], [0.16, 0.165], [0.17, 0.20], [0.12, 0.225], [0, 0.23]] as [number, number][]).map(([x, y]) => new THREE.Vector2(x * r, y * r))).getPoints(20).map(p => new THREE.Vector2(Math.max(p.x, 0), Math.max(p.y, 0)));
  const onggi = (wiped: number) => {
    const material = new THREE.MeshStandardMaterial({ color: '#472c1c', roughness: 0.42, metalness: 0, envMapIntensity: 0.9 });
    edit(material, 'onggi', shader => {
      Object.assign(shader.uniforms, { tNoise: { value: noise }, uWiped: { value: wiped } });
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying vec2 vRound;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvAt = (modelMatrix * vec4(position, 1.0)).xyz; vRound = uv;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying vec2 vRound; uniform sampler2D tNoise; uniform float uWiped; float glazeRun;')
        .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
{
  // Ash glaze run thin and thick, throwing rings, dust on the shoulders.
  vec4 a = texture2D(tNoise, vec2(vRound.x * 2.0, vAt.y * 0.8)), b = texture2D(tNoise, vec2(vRound.x * 6.0, vAt.y * 3.1));
  glazeRun = a.r * 0.6 + b.g * 0.4;
  diffuseColor.rgb *= mix(vec3(0.50, 0.44, 0.40), vec3(1.65, 1.35, 1.05), glazeRun);
  // Where the potter's fingers wiped the wet glaze: a run of low arcs round the shoulder between two thrown lines.
  float turn = vRound.x * 11.0 + (a.b - 0.5) * 0.5, arc = fract(turn) * 2.0 - 1.0, height = vRound.y - 0.615 + (b.r - 0.5) * 0.008, soft = fwidth(vRound.y) + 0.0035;
  float wiped = 1.0 - smoothstep(0.004, 0.004 + soft, abs(height - 0.040 * (1.0 - arc * arc)));
  wiped = max(wiped, 0.8 * (1.0 - smoothstep(0.003, 0.003 + soft, abs(height + 0.022)))); wiped = max(wiped, 0.8 * (1.0 - smoothstep(0.003, 0.003 + soft, abs(height - 0.062))));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.185, 0.098, 0.050), wiped * uWiped * (0.35 + 0.5 * b.a));
  // Dust and splashed earth low down.
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.165, 0.125, 0.085), (1.0 - smoothstep(0.06, 0.30, vRound.y)) * (0.15 + 0.45 * a.g));
  diffuseColor.rgb *= 0.92 + 0.08 * sin(vAt.y * 170.0) * (1.0 - smoothstep(0.3, 1.0, fwidth(vAt.y * 170.0)));
}`).replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness + (glazeRun - 0.5) * 0.3;');
    });
    return softShadow(material);
  };
  const material = onggi(1), plain = onggi(0);
  const group = new THREE.Group();
  for (const [x, z, r, h] of [[2.06, -5.52, 0.235, 0.47], [2.80, -5.72, 0.29, 0.60], [2.42, -6.24, 0.33, 0.74], [2.42, -5.20, 0.15, 0.25], [3.36, -6.22, 0.29, 0.58]] as const) {
    const jar = new THREE.Group();
    const body = new THREE.Mesh(new THREE.LatheGeometry(profile(r, h), 40), material), cover = new THREE.Mesh(new THREE.LatheGeometry(lid(r), 36), plain);
    cover.position.y = h * 0.985; jar.add(body, cover);
    const low = r < 0.16;
    jar.position.set(x, gardenHeight(x, z) + (low ? 0 : 0.115), z); jar.rotation.set(0.01, x * 9, -0.012);
    jar.traverse(o => { o.castShadow = o.receiveShadow = true; });
    group.add(jar);
  }
  return { group, materials: [material, plain] };
}

// ---- Persimmon tree -------------------------------------------------------------------------------------

function barkMaterial(noise: THREE.Texture, time: { value: number }) {
  const material = new THREE.MeshLambertMaterial();
  edit(material, 'garden-bark', shader => {
    Object.assign(shader.uniforms, { tNoise: { value: noise }, uWindTime: time });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\nattribute vec3 aWind; attribute vec2 aWindPhase; varying vec2 vRound; varying vec3 vUpN;\n${WIND_GLSL}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRound = uv; vUpN = normal;\ntransformed += windSway(position, vec3(aWind.xy, 0.0), aWindPhase);');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vRound; varying vec3 vUpN; uniform sampler2D tNoise; float barkHeight;')
      .replace('#include <color_fragment>', /* glsl */ `
{
  // Small square plates, split by dark furrows; grey-green lichen on the weather side.
  vec4 w = texture2D(tNoise, vec2(vRound.x * 2.0, vRound.y * 0.7));
  vec2 at = vec2(vRound.x * 2.0 + (w.r - 0.5) * 0.20, vRound.y * 1.15 + (w.g - 0.5) * 0.20);
  float furrow = min(abs(texture2D(tNoise, vec2(at.x, at.y * 0.42)).b - 0.5), abs(texture2D(tNoise, vec2(at.x * 1.0 + 0.3, at.y * 1.7)).a - 0.5) * 1.3);
  float plate = smoothstep(0.0, 0.085, furrow);
  vec4 fine = texture2D(tNoise, vec2(vRound.x * 5.0, vRound.y * 3.0));
  barkHeight = plate * 0.012 + fine.g * 0.004;
  vec3 c = mix(vec3(0.105, 0.080, 0.060), mix(vec3(0.190, 0.155, 0.122), vec3(0.265, 0.228, 0.186), fine.r), plate);
  c = mix(c, vec3(0.175, 0.200, 0.120), smoothstep(0.54, 0.66, w.a * 0.6 + fine.b * 0.4) * 0.6 * plate);
  diffuseColor.rgb = c;
}`).replace('#include <normal_fragment_begin>', /* glsl */ `#include <normal_fragment_begin>
{
  vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition), r1 = cross(py, normal), r2 = cross(normal, px);
  float det = dot(px, r1);
  vec3 bent = abs(det) * normal - sign(det) * (dFdx(barkHeight) * r1 + dFdy(barkHeight) * r2);
  if (dot(bent, bent) > 1e-16) normal = normalize(bent);
}`);
  });
  return softShadow(material);
}

function persimmon() {
  const tree = buildTree({
    seed: 23, base: v3(0, -0.06, 0), height: 5.5, radius: 0.13, form: 'broadleaf', lean: [0.55, 0.1], gnarl: 0.62, flare: 0.5, crownStart: 0.40,
    limbs: 9, levels: 2, children: 4, spread: 0.42, radial: 14, ringsPerMetre: 5, curl: 0.45, flex: 1,
    leaves: { cardsPerTwig: 9, size: 0.44, reach: 0.95, atlasColumns: 2, crownNormals: 0.55, shade: [0.76, 1.18], skyward: 0.42, fill: 0.16 },
  });
  const leaves = tree.leaves!, uv = leaves.attributes.uv as THREE.BufferAttribute, color = leaves.attributes.color as THREE.BufferAttribute;
  const a = cellRect(CELL.broadA), b = cellRect(CELL.broadB);
  for (let i = 0; i < uv.count; i++) {
    const card = Math.floor(i / 9), column = uv.getX(card * 9) < 0.49 ? 0 : 1, r = column ? b : a;
    uv.setXY(i, r[0] + (uv.getX(i) * 2 - column) * r[2], r[1] + uv.getY(i) * r[3]);
    const warm = noise3(card * 0.37, 2.2, 8.1), ao = color.getX(i);
    color.setXYZ(i, ao * (1 + warm * 0.34), ao * (1 + warm * 0.10), ao * (1 - warm * 0.15));
  }
  return { bark: tree.bark, leaves };
}

// ---- Shrubs and flowers ---------------------------------------------------------------------------------

function planting() {
  const random = seeded(3131), range = (a: number, b: number) => a + random() * (b - a), beds = [new CardBatch(), new CardBatch(), new CardBatch()];
  /** The middle and either wing are drawn apart, so a narrow view leaves the wings out. */
  const bed = (x: number) => beds[x < -7 ? 0 : x > 7 ? 2 : 1];
  const out = new THREE.Vector3(), up = new THREE.Vector3(), face = new THREE.Vector3(), root = new THREE.Vector3(), tint = new THREE.Color();
  /** A rounded shrub dressed in sprays, with blooms standing on its skin. */
  const shrub = (x: number, z: number, rx: number, ry: number, rz: number, o: { cell: number; size: number; count: number; tone: [number, number, number]; bloom?: { cell: number; size: number; count: number; colors: THREE.Color[]; high?: number; reach?: number; dome?: number }; lift?: number }) => {
    const cards = bed(x), heart = v3(x, gardenHeight(x, z) + ry * (o.lift ?? 0.55), z), phase: [number, number] = [random() * 6.283, random() * 6.283];
    const skin = (reach: number, low: number) => {
      const y = mix(low, 1, Math.pow(random(), 0.85)), a = random() * 6.283, r = Math.sqrt(Math.max(0, 1 - y * y));
      out.set(Math.cos(a) * r, y, Math.sin(a) * r);
      const lump = 1 + noise3(out.x * 1.8 + x, out.y * 1.8, out.z * 1.8 + z) * 0.28;
      return root.copy(out).multiply(v3(rx, ry, rz)).multiplyScalar(lump * reach).add(heart);
    };
    for (let i = 0; i < o.count; i++) {
      const deep = i < o.count * 0.32, reach = deep ? range(0.35, 0.65) : range(0.66, 0.9);
      skin(reach, -0.45);
      up.copy(out).multiplyScalar(0.75).add(v3(range(-0.4, 0.4), range(0.25, 0.85), range(-0.4, 0.4))).normalize();
      face.copy(out).addScaledVector(v3(random() - 0.5, random() - 0.3, random() - 0.2), 1.0).addScaledVector(up, -face.dot(up));
      face.addScaledVector(up, -face.dot(up)).normalize();
      const depth = (deep ? 0.60 : 0.88 + 0.26 * out.y) * range(0.85, 1.12), warm = range(-0.12, 0.16);
      tint.setRGB(o.tone[0] * depth * (1 + warm), o.tone[1] * depth, o.tone[2] * depth * (1 - warm));
      cards.add({ root, up, face, size: o.size * range(0.8, 1.2), cell: o.cell, heart, round: 0.55, color: tint, wind: [0.25, 0.42 * (0.5 + out.y * 0.5), 0.8], phase: [phase[0], phase[1] + random()], flip: random() < 0.5, rise: 0.12 });
    }
    const b = o.bloom;
    if (b) for (let i = 0; i < b.count; i++) {
      const proud = b.reach ?? 1;
      do skin(proud * range(0.96, 1.08), b.high ?? -0.05); while (out.z < -0.1);
      face.copy(out).addScaledVector(v3(range(-0.25, 0.25), range(0, 0.35), 0.3 + random() * 0.3), 1).normalize();
      up.set(range(-0.2, 0.2), 1, 0).addScaledVector(face, -face.y).normalize();
      tint.copy(b.colors[Math.floor(random() * b.colors.length)]).lerp(b.colors[0], random() * 0.4).multiplyScalar(range(0.85, 1.08));
      const size = b.size * range(0.72, 1.15);
      cards.add({ root, up, face, size, cell: b.cell, heart, round: 0.35, color: tint, wind: [0.25, 0.42 * (0.5 + out.y * 0.5), 0.5], phase: [phase[0], phase[1] + random()], droop: -0.02, rise: 0.5, flip: random() < 0.5, dome: b.dome });
    }
  };
  const rgb = (r: number, g: number, b: number) => new THREE.Color(r, g, b);
  const blue = [rgb(0.42, 0.62, 1.28), rgb(0.62, 0.62, 1.32), rgb(0.85, 0.70, 1.25), rgb(0.55, 0.85, 1.25)], pink = [rgb(1.25, 0.58, 0.72), rgb(1.28, 0.78, 0.80), rgb(1.25, 0.95, 0.86)];
  const hydrangea = (x: number, z: number, r: number, colors: THREE.Color[], count = 16) => shrub(x, z, r, r * 0.86, r * 0.9, { cell: CELL.hydrangea, size: r * 0.62, count: Math.round(150 * r / 0.7), tone: [1, 1, 1], bloom: { cell: CELL.mophead, size: 0.25, count: Math.round(count * 1.5), colors, high: -0.05, reach: 1.24, dome: 0.17 } });
  // Left bed, under and beyond the tree.
  hydrangea(-1.55, -7.75, 0.62, blue, 17); hydrangea(-2.75, -8.0, 0.74, blue, 20); hydrangea(-4.1, -7.9, 0.78, [blue[2], blue[1], rgb(1.1, 0.95, 1.2)], 18);
  hydrangea(-5.7, -7.6, 0.85, blue, 18);
  hydrangea(-9.6, -7.9, 0.85, [blue[2], blue[1]], 16); hydrangea(-13.4, -7.8, 0.95, blue, 16);
  // Right bed, behind the jars.
  hydrangea(3.45, -7.7, 0.74, [rgb(1.12, 1.16, 1.08), blue[0]], 16); hydrangea(5.0, -7.3, 0.85, blue, 18); hydrangea(10.4, -7.8, 0.9, blue, 16);
  // Clipped shrubs give the garden its bones.
  const box: [number, number, number] = [0.86, 0.94, 0.9];
  shrub(-3.3, -5.9, 0.62, 0.5, 0.58, { cell: CELL.small, size: 0.30, count: 210, tone: box }); shrub(-5.0, -5.2, 0.8, 0.66, 0.7, { cell: CELL.small, size: 0.32, count: 250, tone: box });
  shrub(4.35, -5.6, 0.75, 0.6, 0.7, { cell: CELL.small, size: 0.32, count: 230, tone: [1.0, 1.0, 0.85] }); shrub(6.4, -5.0, 0.95, 0.75, 0.8, { cell: CELL.small, size: 0.34, count: 260, tone: box });
  shrub(-8.6, -4.6, 1.0, 0.8, 0.85, { cell: CELL.small, size: 0.35, count: 260, tone: box }); shrub(9.8, -4.7, 1.0, 0.8, 0.85, { cell: CELL.small, size: 0.35, count: 260, tone: box });
  shrub(1.72, -7.1, 0.36, 0.30, 0.34, { cell: CELL.small, size: 0.22, count: 110, tone: [1.05, 1.02, 0.85] });
  // Roses thrown over the wall on both sides of the way out.
  shrub(2.05, -9.25, 0.62, 0.62, 0.36, { cell: CELL.small, size: 0.30, count: 130, tone: [0.9, 1.0, 0.95], lift: 0.95, bloom: { cell: CELL.rose, size: 0.145, count: 40, colors: pink, high: -0.35 } });
  shrub(3.05, -9.3, 0.7, 0.46, 0.34, { cell: CELL.small, size: 0.30, count: 120, tone: [0.9, 1.0, 0.95], lift: 1.35, bloom: { cell: CELL.rose, size: 0.14, count: 34, colors: pink, high: -0.35 } });
  shrub(-0.95, -9.32, 0.46, 0.38, 0.30, { cell: CELL.small, size: 0.26, count: 80, tone: [0.9, 1.0, 0.95], lift: 1.5, bloom: { cell: CELL.rose, size: 0.13, count: 20, colors: [pink[2], pink[1]], high: -0.35 } });
  // Trees and scrub on the slope past the wall; only their heads show.
  for (const [x, z, r, y] of [[-3.6, -11.6, 1.2, 1.15], [-5.6, -11.2, 1.5, 1.7], [-7.6, -10.8, 1.6, 2.1], [3.9, -11.8, 1.0, 1.0], [5.4, -11.4, 1.35, 1.45], [7.5, -10.9, 1.6, 2.0], [-2.3, -12.3, 0.8, 1.1], [-11.6, -11.0, 1.7, 2.0], [-16.5, -11.2, 1.9, 2.3], [12.2, -11.0, 1.7, 1.9], [17.2, -11.2, 1.9, 2.2]] as const) shrub(x, z, r, y * 0.86, r * 0.8, { cell: random() < 0.5 ? CELL.broadA : CELL.broadB, size: 0.44, count: Math.round(260 * r), tone: [0.92, 1.0, 0.9], lift: 0.62 });
  // Ivy finds the joints of the wall.
  for (let i = 0; i < 70; i++) {
    const x = [-2.2, -3.9, 4.2, 5.8, -6.4][i % 5] + range(-0.7, 0.7), y = gardenHeight(x, WALL_Z) + range(0.02, 0.68);
    root.set(x, y, WALL_Z + 0.27 - Math.max(0, y + 0.35) * 0.3); up.set(range(-0.6, 0.6), 1, 0).normalize(); face.set(range(-0.3, 0.3), range(0, 0.6), 1).addScaledVector(up, -0.2).normalize();
    tint.setRGB(1, 1, 0.95).multiplyScalar(range(0.75, 1.1));
    bed(x).add({ root, up, face, size: range(0.24, 0.42), cell: CELL.ivy, heart: v3(x, y - 0.4, WALL_Z - 0.6), round: 0.4, color: tint, wind: [0, 0, 0.5], phase: [0, random() * 6], rise: 0.5 });
  }
  return beds;
}

/** Daisies on thin stems: a leafy foot, stems as ribbons, flowers as cards that look up and toward the light. */
function daisies() {
  const random = seeded(6464), range = (a: number, b: number) => a + random() * (b - a), cards = new CardBatch();
  const position: number[] = [], normal: number[] = [], uv: number[] = [], color: number[] = [], wind: number[] = [], phase: number[] = [], index: number[] = [];
  const up = new THREE.Vector3(), face = new THREE.Vector3(), root = new THREE.Vector3(), tint = new THREE.Color();
  const drift = (x: number, z: number, r: number, count: number, tall: number) => {
    const p: [number, number] = [random() * 6, random() * 6];
    for (let i = 0; i < count; i++) {
      const a = random() * 6.283, d = Math.sqrt(random()) * r, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d * 0.75;
      if (Math.abs(px - pathX(pz)) < 0.36) continue;
      const y = gardenHeight(px, pz), h = tall * range(0.62, 1.1), lx = range(-0.09, 0.12), lz = range(-0.05, 0.10), phi = p[1] + random() * 1.4;
      // The stem carries its flower: both bend by the same rule.
      const base = position.length / 3;
      for (let s = 0; s <= 4; s++) {
        const t = s / 4;
        for (const side of [-1, 1]) {
          position.push(px + lx * t * t + side * 0.0026, y + h * t, pz + lz * t * t); normal.push(side * 0.5, 0.5, 0.7); uv.push(0, 0);
          color.push(0.10, 0.20 + 0.05 * t, 0.045); wind.push(0.2 * t * t, 0.62 * t * t, 0); phase.push(p[0], phi);
        }
        if (s < 4) { const k = base + s * 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
      }
      root.set(px + lx, y + h, pz + lz); face.set(range(-0.75, 0.15), range(0.55, 1.1), range(0.35, 0.95)).normalize(); up.set(0, 1, 0).addScaledVector(face, -face.y).normalize();
      tint.setScalar(range(0.95, 1.12));
      cards.add({ root, up, face, size: range(0.050, 0.068), cell: CELL.daisy, heart: v3(px, y, pz), round: 0.2, color: tint, wind: [0.2, 0.62, 0], phase: [p[0], phi], droop: 0.06, rise: 0.5 });
    }
    for (let i = 0; i < count * 1.5; i++) {
      const a = random() * 6.283, d = Math.sqrt(random()) * r * 1.05, px = x + Math.cos(a) * d, pz = z + Math.sin(a) * d * 0.75;
      if (Math.abs(px - pathX(pz)) < 0.40) continue;
      root.set(px, gardenHeight(px, pz) - 0.02, pz); up.set(range(-0.4, 0.4), 1, range(-0.4, 0.4)).normalize(); face.set(range(-1, 1), 0.3, range(-0.2, 1)).addScaledVector(up, -0.3).normalize();
      tint.setRGB(1.0, 1.08, 1.0).multiplyScalar(range(0.65, 1.0));
      cards.add({ root, up, face, size: tall * range(0.35, 0.72), cell: CELL.small, heart: v3(x, root.y - 0.1, z), round: 0.5, color: tint, wind: [0.1, 0.22, 0.7], phase: [p[0], random() * 6] });
    }
  };
  drift(-0.95, -2.3, 0.46, 34, 0.34); drift(-1.75, -3.1, 0.5, 30, 0.38); drift(1.78, -2.35, 0.36, 26, 0.33); drift(2.6, -3.0, 0.5, 26, 0.36); drift(-3.3, -2.9, 0.6, 30, 0.36); drift(4.2, -3.2, 0.6, 30, 0.36); drift(-6.4, -3.4, 0.7, 30, 0.36); drift(7.3, -3.6, 0.7, 30, 0.36);
  const stems = new THREE.BufferGeometry();
  stems.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); stems.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3)); stems.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  stems.setAttribute('color', new THREE.Float32BufferAttribute(color, 3)); stems.setAttribute('aWind', new THREE.Float32BufferAttribute(wind, 3)); stems.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(phase, 2)); stems.setIndex(index);
  return { cards, stems };
}

export interface Garden {
  root: THREE.Group;
  /** Moves the tree so that it frames the view at this half-width per metre of distance. */
  frame(tanX: number): void;
  leaf: LeafAtlas;
  /** Glazed things that mirror the open sky. */
  glazed: THREE.MeshStandardMaterial[];
  draw(renderer: THREE.WebGLRenderer): void;
  dispose(): void;
}

export function createGarden(noise: THREE.Texture, grain: THREE.Texture, time: { value: number }): Garden {
  const root = new THREE.Group(), atlas = createLeafAtlas();
  const foliage = leafMaterial({ key: 'garden', time, map: atlas.map, normals: atlas.normals, through: 0.75 }), depth = leafDepth(time, atlas.map);
  const add = <T extends THREE.Mesh>(mesh: T, cast: boolean, parent: THREE.Object3D = root) => { mesh.castShadow = cast; mesh.receiveShadow = true; parent.add(mesh); return mesh; };
  const dressed = (geometry: THREE.BufferGeometry, parent: THREE.Object3D = root) => { const mesh = add(new THREE.Mesh(geometry, foliage), true, parent); mesh.customDepthMaterial = depth; return mesh; };
  add(new THREE.Mesh(groundGeometry(), groundMaterial(noise)), false);
  const turf = grass(time); root.add(turf.group, masonry(noise, grain));
  const pots = jars(noise); root.add(pots.group);
  const tree = new THREE.Group(), grown = persimmon();
  add(new THREE.Mesh(grown.bark, barkMaterial(noise, time)), true, tree); dressed(grown.leaves, tree); root.add(tree);
  for (const bed of planting()) { const mesh = dressed(bed.build()); mesh.frustumCulled = true; }
  const flowers = daisies(); dressed(flowers.cards.build());
  add(new THREE.Mesh(flowers.stems, leafMaterial({ key: 'stem', time, through: 0.3 })), false);
  return {
    root, leaf: atlas, glazed: pots.materials,
    frame(tanX) {
      // The head can turn a little: the lawn reaches as far as that glance.
      turf.fit(Math.tan(Math.atan(tanX) + 0.16));
      const z = -4.9, x = -Math.min(5.0, (5 - z) * tanX * 0.92 + 0.06);
      tree.position.set(x, gardenHeight(x, z), z);
    },
    draw(renderer) { atlas.draw(renderer); },
    dispose() { atlas.dispose(); depth.dispose(); },
  };
}
