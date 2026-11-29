import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import type { WorldContent } from '../types';
import { applyFoliageShading, beforeMain, layerCanopy, withNoise } from '../../shared/render/foliageShading';
import { bambooSprayTexture, litterTexture, singleLeafTexture, cachedBoulder } from '../../shared/render/cachedProcedural';
import { applyRockSurface } from '../../shared/render/rockSurface';
import { concatGeometries } from '../../shared/render/treeGeometry';
import { seeded } from '../../shared/render/noise';
import { GLSL_NOISE } from '../../shared/render/glsl';
import {
  applyForestFloor, environmentSteps, bladeGeometry, createSky, createSun, createWoodsVolume, grassMaterial,
  instanced, litterGeometry, scatter, terrainGeometry, type Placement, type SkyOptions,
} from './woodsKit';
import { runBuildNow, type BuildSteps } from '../../shared/render/stagedBuild';

/** Sun high behind-left: light falls through the leaf sprays toward the viewer and glints on the stream. */
const TO_SUN = new THREE.Vector3(-0.45, 0.78, -0.45).normalize();
const srgb = (h: number, s: number, l: number) => new THREE.Color().setHSL(h, s, l, THREE.SRGBColorSpace);

const forestFloor = (x: number, z: number) => -0.035 + 0.10 * Math.sin(x * 0.27 + z * 0.12) + 0.03 * Math.sin(x * 3.7 + z);
const streamCenter = (z: number) => 0.14 + Math.sin(z * 0.103 + 0.6) * 1.26 + Math.sin(z * 0.25) * 0.23;
const streamWidth = (z: number) => 1.18 + Math.sin(z * 0.15) * 0.2;
const bankRockPatch = (z: number, side: number) => Math.sin(z * 0.72 + side * 1.7) + Math.sin(z * 1.63 - side * 0.8) * 0.46;

/** The bank's inner line wanders at every scale: bays, spurs and small bites of mud between roots. */
const bankEdge = (z: number, offset: number) => Math.sin(z * 0.73 + offset * 4.1) * 0.105 + Math.sin(z * 1.91 - offset) * 0.045
  + Math.sin(z * 4.3 + offset * 2.3) * 0.045 + Math.sin(z * 8.7 - offset * 5.1) * 0.022 + Math.sin(z * 15.1 + offset) * 0.01;

function ribbonGeometry(left: number, right: number, y: number, water = false, bank = false) {
  const vertices: number[] = [], indices: number[] = [], uvs: number[] = [];
  const slices = 520;
  for (let i = 0; i <= slices; i++) {
    const z = 10 - i / slices * 73;
    const center = streamCenter(z), width = streamWidth(z);
    for (let side = 0; side < 2; side++) {
      const offset = side === 0 ? left : right;
      const edge = bank ? bankEdge(z, offset) : 0;
      const x = center + width * offset + edge;
      // Banks slope from just above the waterline down to the floor, so the
      // water's edge is wherever the bank dips under it, never a straight seam.
      const inner = Math.abs(offset) < 1.2;
      const h = bank
        ? (inner ? 0.128 + Math.sin(z * 0.64 + offset) * 0.03 + Math.sin(z * 2.3 + offset * 3) * 0.014 : forestFloor(x, z) + 0.012)
        : y + (water ? 0 : Math.sin(z * 0.64 + offset) * 0.03);
      if (water) vertices.push(x, -z, 0); else vertices.push(x, h, z);
      uvs.push(side, i / slices * 20);
    }
    if (i < slices) {
      const k = i * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

/** A muddy, pebbly slope from the stream bed up to the bank's wavy inner edge. */
function bankLipGeometry(side: number) {
  const vertices: number[] = [], indices: number[] = [];
  const slices = 520, inner = 0.9;
  for (let i = 0; i <= slices; i++) {
    const z = 10 - i / slices * 73;
    const center = streamCenter(z), width = streamWidth(z);
    const offset = side * inner;
    const edge = bankEdge(z, offset);
    const top = 0.128 + Math.sin(z * 0.64 + offset) * 0.03 + Math.sin(z * 2.3 + offset * 3) * 0.014;
    const reach = 0.16 + 0.08 * Math.sin(z * 1.37 + side);
    vertices.push(center + width * offset + edge - side * reach, 0.01, z, center + width * offset + edge + side * 0.005, top - 0.004, z);
    if (i < slices) { const k = i * 2; if (side < 0) indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); else indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

/** Accumulates vertices for culms, branches and leaf cards with wind attributes. */
class Writer {
  positions: number[] = []; normals: number[] = []; uvs: number[] = []; colors: number[] = [];
  wind: number[] = []; phase: number[] = []; node: number[] = []; age: number[] = []; indices: number[] = [];
  /** Age of the culm being written: 0 new shoot .. 0.95 old .. 1 dead. */
  culmAge = 0.5;
  get count() { return this.positions.length / 3; }
  vertex(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, c: THREE.Color, w: [number, number, number], ph: [number, number], node: [number, number] = [0, 0]) {
    this.positions.push(p.x, p.y, p.z); this.normals.push(n.x, n.y, n.z); this.uvs.push(u, v);
    this.colors.push(c.r, c.g, c.b); this.wind.push(...w); this.phase.push(...ph); this.node.push(...node); this.age.push(this.culmAge);
  }
  geometry(withNode: boolean) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.wind, 3));
    g.setAttribute('aWindPhase', new THREE.Float32BufferAttribute(this.phase, 2));
    if (withNode) { g.setAttribute('aNode', new THREE.Float32BufferAttribute(this.node, 2)); g.setAttribute('aAge', new THREE.Float32BufferAttribute(this.age, 1)); }
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.indices, 1) : new THREE.Uint16BufferAttribute(this.indices, 1));
    return g;
  }
}

/**
 * Culm skin by age. New shoots are vivid green under a white waxy bloom; mature
 * culms are deeper green and glossy; old ones yellow toward olive-grey with
 * crustose lichen and sooty mottling; dead culms are grey, matte and split.
 * Every node carries a dark node line, the pale supra-nodal ridge and the brown
 * scar where the culm sheath fell away; fine vertical fibres break the sheen.
 */
function applyCulmSurface<T extends THREE.MeshStandardMaterial>(material: T): T {
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.vertexShader = beforeMain(shader.vertexShader, 'attribute vec2 aNode;\nattribute float aAge;\nvarying vec2 vNode;\nvarying float vAge;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNode = aNode;\nvAge = aAge;');
    shader.fragmentShader = beforeMain(shader.fragmentShader, `${withNoise(shader.fragmentShader)}\nvarying vec2 vNode;\nvarying float vAge;\nfloat culmBloom = 0.0;\nfloat culmSpot = 0.0;\nfloat culmRough = 0.3;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float f = vNode.x;
  float age = vAge;
  float young = 1.0 - smoothstep(0.18, 0.34, age);
  float old = smoothstep(0.62, 0.82, age);
  float dead = smoothstep(0.93, 0.97, age);
  float w = max(fwidth(f) * 1.5, 0.006);
  float line = 1.0 - smoothstep(0.0, w * 1.5, min(f, 1.0 - f));
  float ridge = smoothstep(0.0, w, f) * (1.0 - smoothstep(0.03, 0.06, f));
  // Squared by multiplication: pow() of a negative base is NaN on many phone GPUs.
  float scarOffset = (f - 0.045) / max(w * 0.8, 0.006);
  float scar = exp(-scarOffset * scarOffset);
  vec3 q = vBwWorld;
  float fibre = bwNoise(vec3(q.x * 95.0, q.y * 1.4, q.z * 95.0));
  float streak = bwNoise(vec3(q.x * 31.0, q.y * 0.45, q.z * 31.0));
  culmBloom = smoothstep(0.55, 0.88, f) * (1.0 - smoothstep(0.95, 0.99, f)) * (0.55 + 0.45 * bwNoise(q * vec3(9.0, 2.0, 9.0))) * mix(0.3, 1.0, young) * (1.0 - old);
  culmSpot = smoothstep(0.5, 0.75, bwNoise(q * vec3(13.0, 2.6, 13.0) + 4.0)) * (1.0 - smoothstep(1.0, 7.0, q.y)) * (0.4 + 0.6 * old);
  vec3 c = diffuseColor.rgb * (0.9 + 0.09 * fibre + 0.08 * streak);
  c = mix(c, c * vec3(1.16, 1.12, 0.86) + vec3(0.025, 0.025, 0.0), ridge * 0.7);
  c = mix(c, vec3(0.3, 0.22, 0.12) * (0.8 + 0.4 * fibre), scar * (0.55 + 0.3 * old));
  c = mix(c, mix(c, vec3(0.6, 0.64, 0.58), 0.6), culmBloom * 0.8);
  // Old culms: pale lichen crusts and dark sooty mould, most on the lower culm.
  float lichen = smoothstep(0.42, 0.6, bwNoise(q * vec3(7.0, 1.7, 7.0) + 11.0) + 0.15 * bwNoise(q * 40.0)) * old * (1.0 - 0.5 * smoothstep(3.0, 8.0, q.y));
  float soot = smoothstep(0.3, 0.7, bwNoise(q * vec3(15.0, 2.8, 15.0) + 2.0)) * (old * 0.8 + 0.2 * (1.0 - young));
  c = mix(c, c * 0.45, soot * 0.45);
  c = mix(c, vec3(0.24, 0.24, 0.2), culmSpot * 0.55);
  c = mix(c, vec3(0.56, 0.58, 0.5) * (0.85 + 0.3 * fibre), lichen * 0.75);
  // Dead culms: weathered grey with long splits.
  float splitNoise = bwNoise(vec3(q.x * 22.0, q.y * 0.22, q.z * 22.0));
  float split = exp(-splitNoise * splitNoise * 260.0) * dead;
  c = mix(c, vec3(0.34, 0.32, 0.26) * (0.8 + 0.3 * streak), dead * 0.85);
  c *= 1.0 - split * 0.75;
  c *= 1.0 - line * 0.65;
  diffuseColor.rgb = c;
  culmRough = mix(mix(0.22, 0.3, smoothstep(0.2, 0.5, age)), 0.58, old);
  culmRough = mix(culmRough, 0.86, dead) * (0.88 + 0.24 * streak);
  culmRough = mix(culmRough, 0.72, culmBloom * 0.9);
  culmRough = mix(culmRough, 0.92, max(lichen, culmSpot * 0.8));
}`).replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = culmRough;`);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|lw-culm-v2`;
  return material;
}

/** Papery culm sheaths: straw-brown with fine dark veins, darker and torn where old. */
function applySheathSurface<T extends THREE.MeshStandardMaterial>(material: T): T {
  // The vein pattern runs in the sheath's own uv (no map, so ask for the varying).
  material.defines = { ...(material.defines ?? {}), USE_UV: '' };
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.fragmentShader = beforeMain(shader.fragmentShader, withNoise(shader.fragmentShader))
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec2 su = vUv;
  float veins = 0.5 + 0.5 * sin(su.x * 260.0 + bwNoise(vec3(su * vec2(30.0, 4.0), 1.0)) * 3.0);
  float blotch = bwNoise(vec3(su * vec2(6.0, 3.0), 5.0));
  vec3 c = diffuseColor.rgb * (0.82 + 0.18 * veins) * (0.85 + 0.25 * blotch);
  c = mix(c, c * 0.55, smoothstep(0.2, 0.7, bwNoise(vec3(su * vec2(14.0, 5.0), 9.0))) * 0.5);
  diffuseColor.rgb = c;
}`);
  };
  const base = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${base()}|lw-sheath-v1`;
  return material;
}

/** A sheath shell: an open, slightly flared cone wrapped around a culm (unit height, unit radius). */
function sheathGeometry(seed: number) {
  const random = seeded(seed);
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  const around = 12, rows = 5, open = 0.9 + random() * 1.1;
  const tear = Array.from({ length: around + 1 }, () => 0.6 + random() * 0.4);
  for (let r = 0; r <= rows; r++) for (let a = 0; a <= around; a++) {
    const u = a / around, v = r / rows;
    const angle = open / 2 + u * (Math.PI * 2 - open);
    const height = v * tear[a];
    // Tight at the node, peeling away toward the torn top.
    const radius = 1.06 + v * v * 0.55 + Math.pow(Math.abs(u - 0.5) * 2, 4) * v * 1.1;
    positions.push(Math.cos(angle) * radius, height, Math.sin(angle) * radius);
    uvs.push(u, v);
  }
  for (let r = 0; r < rows; r++) for (let a = 0; a < around; a++) {
    const i = r * (around + 1) + a, j = i + around + 1;
    indices.push(i, j, i + 1, i + 1, j, j + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

/** A fallen bamboo leaf: lanceolate, folded along the midrib, curled and twisted (unit length along z). */
function fallenLeafGeometry(seed: number) {
  const random = seeded(seed);
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  const twist = (random() - 0.5) * 1.2, curl = 0.05 + random() * 0.12, fold = 0.25 + random() * 0.35;
  const rows = 3;
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    const half = Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.08)), 0.7) * 0.085 + 0.003;
    const angle = twist * t;
    for (const side of [-1, 0, 1]) {
      const x0 = side * half, y0 = (side === 0 ? fold * half : 0) + curl * Math.sin(Math.PI * t) * 0.4 + (side !== 0 ? curl * 0.12 : 0);
      positions.push(x0 * Math.cos(angle) - y0 * Math.sin(angle), x0 * Math.sin(angle) + y0 * Math.cos(angle) + 0.006, t - 0.5);
      uvs.push(side * 0.5 + 0.5, t);
    }
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < 2; c++) {
    const i = r * 3 + c, j = i + 3;
    indices.push(i, j, i + 1, i + 1, j, j + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

/** Builds the bamboo grove at once. */
export function createBamboo(scene: THREE.Scene, camera: THREE.PerspectiveCamera): WorldContent {
  return runBuildNow(bambooSteps(scene, camera));
}

/** Builds the bamboo grove in stages (see stagedBuild). */
export function* bambooSteps(scene: THREE.Scene, camera: THREE.PerspectiveCamera): BuildSteps<WorldContent> {
  const rng = seeded(241016), range = (a: number, b: number) => a + rng() * (b - a);
  const root = new THREE.Group(); root.name = 'Bamboo grove beside a clear stream'; scene.add(root);
  const time = { value: 0 };
  let environment: THREE.WebGLRenderTarget | null = null;

  const sky: SkyOptions = {
    zenith: new THREE.Color(0.55, 0.75, 1.0).multiplyScalar(1.3), horizon: new THREE.Color(0.85, 0.95, 0.85).multiplyScalar(1.05),
    ground: new THREE.Color(0.05, 0.07, 0.04), toSun: TO_SUN, sun: new THREE.Color(1, 0.95, 0.82).multiplyScalar(60),
    glow: new THREE.Color(1, 0.9, 0.7).multiplyScalar(1.4), wall: { color: new THREE.Color(0.1, 0.14, 0.09), height: 0.3 }, time,
  };
  root.add(createSky(sky, 150));
  scene.background = new THREE.Color(0.3, 0.38, 0.3);
  const fog = new THREE.FogExp2(0xffffff, 0.013);
  fog.color.setRGB(0.12, 0.16, 0.11);
  scene.fog = fog;
  const sun = createSun(scene, { toSun: TO_SUN, color: '#fff1cc', intensity: 6.5, target: new THREE.Vector3(0, 0, -4), box: [-16, 16, -14, 18], distance: 46, radius: 2.5, normalBias: 0.04 });
  // Objects kept out of the stream reflection (layer 1) still cast shadows.
  sun.shadow.camera.layers.enable(1);
  const canopy = layerCanopy({
    key: 'bamboo', toSun: TO_SUN, height: 11, scale: 0.11, cover: 0.2, softness: 0.1, floor: 0.06, time,
    // Small leaves break the light into many soft, drifting dapples.
    flicker: { amount: 0.3, scale: 2.2, speed: 0.6 },
    clearings: [
      { target: new THREE.Vector3(0.7, 0.1, -7.5), radius: 2.4 }, { target: new THREE.Vector3(-2.4, 3.2, 2.2), radius: 1.3 },
      { target: new THREE.Vector3(2.8, 0, -15), radius: 2.2 }, { target: new THREE.Vector3(1.1, 1.3, 2.0), radius: 1.5 },
    ],
  });
  const wind = { time, mode: 'attribute' as const, sway: 0.32, flutter: 0.03, direction: [1, 0.25] as [number, number], speed: 0.8 };

  yield 'ground';
  // ---- Ground, stream bed, banks and water -------------------------------------------------------
  const floorMaterial = applyFoliageShading(applyForestFloor(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }), {
    key: 'bamboo-floor', soil: '#2e2418', litter: '#9a8050', litterDark: '#43351f', moss: '#4a6026', mossAmount: 0.3, bump: 0.6, carpet: { cells: 7, aspect: 7, cover: 0.95 },
  }), { key: 'bamboo-floor', canopy });
  const ground = new THREE.Mesh(terrainGeometry({ width: 100, zNear: 8, zFar: -75, columns: 170, rows: 160, height: forestFloor }), floorMaterial);
  ground.receiveShadow = true; ground.layers.set(1); root.add(ground);
  const bedMaterial = applyFoliageShading(applyRockSurface(new THREE.MeshStandardMaterial({ color: '#6b6c58', roughness: 0.6 }), {
    key: 'bamboo-bed', scale: 5, bump: 0.8, wetness: 1, drips: 0, stainAmount: 0.3, strata: 0, algae: '#4a5a2c', algaeAmount: 0.4, waterY: 0.12, wetBand: 0.2,
  }), { key: 'bamboo-bed', canopy });
  const bed = new THREE.Mesh(ribbonGeometry(-1.12, 1.12, 0.007), bedMaterial);
  bed.receiveShadow = true; root.add(bed);
  for (const side of [-1, 1]) {
    // The bank's lip dips under the water, so the waterline is where they cross, not a hanging edge.
    const lip = new THREE.Mesh(bankLipGeometry(side), bedMaterial);
    lip.receiveShadow = true; root.add(lip);
    const bank = new THREE.Mesh(ribbonGeometry(side < 0 ? -1.7 : 0.9, side < 0 ? -0.9 : 1.7, 0.082, false, true), floorMaterial);
    bank.receiveShadow = true; root.add(bank);
  }

  const water = new Reflector(ribbonGeometry(-1.1, 1.1, 0, true), {
    textureWidth: 512, textureHeight: 512, multisample: 0, clipBias: 0.003, color: 0x2e4a40,
    shader: {
      uniforms: {
        tDiffuse: { value: null }, textureMatrix: { value: new THREE.Matrix4() }, color: { value: new THREE.Color('#2e4a40') }, uTime: { value: 0 },
        uSunDir: { value: TO_SUN.clone() }, uSunColor: { value: new THREE.Vector3(1, 0.93, 0.78).multiplyScalar(30) }, ...canopy.uniforms,
      },
      vertexShader: `uniform mat4 textureMatrix; varying vec4 vReflection; varying vec3 vWorld;
      void main(){vec4 world=modelMatrix*vec4(position,1.);vWorld=world.xyz;vReflection=textureMatrix*vec4(position,1.);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `${GLSL_NOISE}
      ${canopy.glsl}
      uniform sampler2D tDiffuse;uniform vec3 color;uniform float uTime;uniform vec3 uSunDir;uniform vec3 uSunColor;varying vec4 vReflection;varying vec3 vWorld;
      float flowH(vec2 p){
        // Ripples carried downstream (toward +z) with slow cross eddies.
        vec2 q=vec2(p.x,p.y-uTime*.45);
        return bwNoise(vec3(q*vec2(3.2,1.6),uTime*.12))*.6+bwNoise(vec3(q*vec2(7.5,4.0)+3.,uTime*.2))*.3+bwNoise(vec3(q*16.+7.,uTime*.35))*.1;
      }
      void main(){
        vec2 p=vWorld.xz;const float e=.02;float h=flowH(p);
        vec3 n=normalize(vec3((h-flowH(p+vec2(e,0.)))/e*.05,1.,(h-flowH(p+vec2(0.,e)))/e*.05));
        vec3 viewDirection=normalize(cameraPosition-vWorld);float fresnel=.02+.98*pow(1.-max(dot(n,viewDirection),0.),5.);
        vec2 uv=vReflection.xy/vReflection.w+n.xz*.03;
        vec3 reflected=texture2D(tDiffuse,uv).rgb;
        float sun=bwCanopy(vWorld);
        vec3 body=color*(.25+.75*sun)*(.5+.5*max(dot(n,uSunDir),0.));
        vec3 surface=mix(body,reflected,clamp(.15+fresnel,0.,1.));
        vec3 halfway=normalize(uSunDir+viewDirection);
        surface+=uSunColor*pow(max(dot(n,halfway),0.),900.)*sun;
        gl_FragColor=vec4(surface,.72+.25*fresnel);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    },
  });
  water.name = 'Clear moving stream with real bamboo reflections';
  water.rotation.x = -Math.PI / 2; water.position.y = 0.115;
  const waterMaterial = water.material as THREE.ShaderMaterial;
  waterMaterial.transparent = true; waterMaterial.depthWrite = false;
  water.renderOrder = 2; root.add(water);

  yield 'pebbles';
  // Pebbles under the water and mossy rocks gathered along both banks.
  const pebbleRecords: Placement[] = [];
  for (let i = 0; i < 520; i++) {
    const z = range(-42, 8), x = streamCenter(z) + range(-0.95, 0.95) * streamWidth(z), size = range(0.03, 0.12);
    pebbleRecords.push({ x, y: 0.035, z, yaw: range(0, 6.28), scale: new THREE.Vector3(size * 1.6, size * 0.5, size), color: srgb(range(0.08, 0.2), range(0.06, 0.2), range(0.25, 0.48)) });
  }
  // Pebbles, litter and fine twigs stay out of the reflection pass (camera layer 1 only).
  camera.layers.enable(1);
  water.getReflectionCamera(camera).layers.set(0);
  const pebbleMaterial = new THREE.MeshStandardMaterial({ roughness: 0.3 });
  const pebbles = instanced(new THREE.IcosahedronGeometry(1, 1), pebbleMaterial, pebbleRecords.filter(p => p.z > -14), { cast: false, receive: true });
  pebbles.layers.set(1); root.add(pebbles);
  const pebblesFar = instanced(new THREE.IcosahedronGeometry(1, 0), pebbleMaterial, pebbleRecords.filter(p => p.z <= -14), { cast: false, receive: true });
  pebblesFar.layers.set(1); root.add(pebblesFar);
  const bankRandom = seeded(90419), bankRange = (a: number, b: number) => a + bankRandom() * (b - a);
  const rockParts: THREE.BufferGeometry[] = [];
  const rockVariants = [0, 1, 2, 3].map(i => cachedBoulder(71 + i, 2));
  for (let i = 0; i < 200; i++) {
    const z = range(-48, 8), side = rng() > 0.5 ? 1 : -1;
    const x = streamCenter(z) + side * (streamWidth(z) + range(-0.07, 0.63));
    if (bankRockPatch(z, side) < -0.16 || bankRandom() < 0.12) continue;
    const size = range(0.14, 0.45) * bankRange(0.6, 1.3), flatten = bankRange(0.36, 0.7);
    const g = rockVariants[i % 4].clone();
    g.applyMatrix4(new THREE.Matrix4().compose(
      new THREE.Vector3(x + side * bankRange(-0.25, 0.27), size * flatten * 0.55 + bankRange(-0.06, 0.03), z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(bankRange(-0.2, 0.2), range(0, 6.28), bankRange(-0.15, 0.15))),
      new THREE.Vector3(size * bankRange(1.0, 1.5), size * flatten, size * bankRange(0.75, 1.15))));
    const tint = srgb(range(0.1, 0.18), range(0.05, 0.12), range(0.42, 0.6));
    const colors = new Float32Array(g.attributes.position.count * 3);
    for (let k = 0; k < colors.length; k += 3) colors.set([tint.r, tint.g, tint.b], k);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    rockParts.push(g);
  }
  const rockMaterial = applyFoliageShading(applyRockSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.85 }), {
    key: 'bamboo-rocks', scale: 2.4, bump: 1, stainAmount: 0.2, drips: 0.2, waterY: 0.12, wetBand: 0.25, algaeAmount: 0.5, moss: { color: '#486a22', amount: 0.75 },
  }), { key: 'bamboo-rocks', canopy });
  const rocks = new THREE.Mesh(concatGeometries(rockParts), rockMaterial);
  rocks.castShadow = true; rocks.receiveShadow = true; root.add(rocks);
  rockParts.forEach(g => g.dispose()); rockVariants.forEach(g => g.dispose());

  yield 'culms';
  // ---- Culms, branches and leaf sprays ------------------------------------------------------------
  const culmWriter = new Writer(), branchWriter = new Writer(), leafWriter = new Writer(), sheathWriter = new Writer();
  const culmWriterFar = new Writer(), leafWriterFar = new Writer();
  type Culm = { x: number; z: number; height: number; radius: number; near: boolean; reflect?: boolean };
  const culms: Culm[] = [];
  for (const side of [-1, 1]) {
    for (let clump = 0; clump < 30; clump++) {
      const z = clump < 8 ? range(-14, 6) : range(-57, -11);
      const x = streamCenter(z) + side * (streamWidth(z) + range(1.0, clump < 8 ? 8 : 15));
      const count = 2 + Math.floor(rng() * 4);
      for (let j = 0; j < count; j++) culms.push({ x: x + range(-0.7, 0.7), z: z + range(-0.8, 0.8), height: range(11, 18), radius: range(0.045, 0.09), near: false });
    }
  }
  culms.push({ x: -2.65, z: 3.25, height: 15.2, radius: 0.11, near: true }, { x: 2.88, z: 1.25, height: 16.4, radius: 0.12, near: true }, { x: -2.15, z: -2.8, height: 14, radius: 0.09, near: true });
  for (const c of culms) {
    c.near = c.near || (Math.hypot(c.x, c.z - 2) < 9);
    c.reflect = Math.abs(c.x - streamCenter(c.z)) < streamWidth(c.z) + 3.2;
  }
  const up = new THREE.Vector3(0, 1, 0);
  const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3(), n = new THREE.Vector3();
  for (let ci = 0; ci < culms.length; ci++) {
    const culm = culms[ci];
    // Culms near the water are mirrored by the stream; the rest skip the reflection pass (layer 1).
    const cw = culm.reflect ? culmWriter : culmWriterFar, lw = culm.reflect ? leafWriter : leafWriterFar;
    const lean: [number, number] = [range(-0.7, 0.7), range(-0.6, 0.6)];
    const phase = rng() * Math.PI * 2;
    const base = new THREE.Vector3(culm.x, forestFloor(culm.x, culm.z) - 0.08, culm.z);
    // A grove of mixed ages: new shoots, mature culms, yellowing old ones and a few dead.
    const roll = rng();
    const age = ci >= culms.length - 3 ? [0.4, 0.75, 0.2][culms.length - 1 - ci] : roll < 0.2 ? range(0, 0.25) : roll < 0.68 ? range(0.3, 0.6) : roll < 0.93 ? range(0.66, 0.9) : range(0.95, 1);
    cw.culmAge = age;
    const color = age < 0.3 ? srgb(range(0.24, 0.28), range(0.5, 0.62), range(0.3, 0.37))
      : age < 0.62 ? srgb(range(0.2, 0.25), range(0.38, 0.5), range(0.27, 0.34))
      : age < 0.94 ? srgb(range(0.13, 0.18), range(0.3, 0.42), range(0.36, 0.46))
      : srgb(range(0.08, 0.11), range(0.12, 0.2), range(0.4, 0.5));
    const dead = age >= 0.94;
    const H = culm.height, R = culm.radius;
    const centre = (y: number) => tmp.set(base.x + lean[0] * (y / H) ** 1.6, base.y + y, base.z + lean[1] * (y / H) ** 1.6);
    const flex = 0.85;
    const trunkW = (y: number) => flex * (y / H) ** 2;
    const nodes = Math.max(18, Math.min(40, Math.round(H / 0.42)));
    const weights = Array.from({ length: nodes }, (_, i) => 0.45 + 0.8 * Math.sin(Math.PI * Math.min(1, ((i + 0.5) / nodes) * 1.2)));
    const total = weights.reduce((a, b) => a + b, 0);
    const fractions = culm.near ? [0, 0.03, 0.12, 0.88, 1] : [0, 1];
    const radial = culm.near ? 12 : 6;
    let y0 = 0;
    for (let i = 0; i < nodes; i++) {
      const y1 = y0 + (weights[i] / total) * H;
      for (const f of fractions) {
        const y = y0 + (y1 - y0) * f;
        const taper = R * (1 - 0.42 * y / H);
        const ridge = culm.near ? 1 + 0.06 * Math.exp(-(((f - 0.012) / 0.02) ** 2)) - 0.012 * Math.exp(-(((f - 1) / 0.08) ** 2)) : 1;
        const c = centre(y).clone();
        const rowStart = cw.count;
        for (let j = 0; j <= radial; j++) {
          const a = (j / radial) * Math.PI * 2;
          n.set(Math.cos(a), 0, Math.sin(a));
          cw.vertex(c.clone().addScaledVector(n, taper * ridge), n, j / radial, y, color, [trunkW(y), 0, 0], [phase, phase], [f, i / nodes]);
        }
        if (f > 0 || i > 0) {
          const prev = rowStart - (radial + 1);
          for (let j = 0; j < radial; j++) cw.indices.push(prev + j, rowStart + j, prev + j + 1, prev + j + 1, rowStart + j, rowStart + j + 1);
        }
      }
      // New shoots still wear their papery sheaths on the lowest nodes; old culms keep a torn one at the foot.
      if (culm.near && i < (age < 0.3 ? 4 : age < 0.62 ? 1 : 0)) {
        const sheath = sheathGeometry(ci * 31 + i);
        const sp = sheath.attributes.position as THREE.BufferAttribute;
        const height = (y1 - y0) * (0.55 + rng() * 0.3), yaw = rng() * Math.PI * 2;
        const shade = age < 0.3 ? srgb(range(0.09, 0.12), range(0.4, 0.55), range(0.46, 0.58)) : srgb(range(0.08, 0.1), range(0.22, 0.32), range(0.36, 0.46));
        const s0 = sheathWriter.count;
        for (let k = 0; k < sp.count; k++) {
          const lx = sp.getX(k), ly = sp.getY(k), lz = sp.getZ(k);
          const y = y0 + 0.01 + ly * height, rr = R * (1 - 0.42 * y / H);
          const ca = Math.cos(yaw), sa = Math.sin(yaw);
          const c = centre(y);
          tmp2.set(c.x + (lx * ca - lz * sa) * rr, c.y, c.z + (lx * sa + lz * ca) * rr);
          n.set(lx * ca - lz * sa, 0, lx * sa + lz * ca).normalize();
          sheathWriter.vertex(tmp2, n, (sheath.attributes.uv as THREE.BufferAttribute).getX(k), (sheath.attributes.uv as THREE.BufferAttribute).getY(k), shade, [trunkW(y), 0, 0], [phase, phase], [0, 0]);
        }
        const si = sheath.index!;
        for (let k = 0; k < si.count; k++) sheathWriter.indices.push(s0 + si.getX(k));
        sheath.dispose();
      }
      // Branches leave the upper nodes, alternating sides; leaf sprays hang from their twigs.
      const nodeY = y1;
      if (!dead && nodeY > H * 0.42 && nodeY < H * 0.97 && (culm.near || nodeY > H * 0.5 || i % 2 === ci % 2)) {
        const branchCount = rng() < (nodeY > H * 0.6 ? 0.6 : 0.35) ? 2 : 1;
        for (let b = 0; b < branchCount; b++) {
          const azimuth = i * 2.4 + b * 2.6 + phase + range(-0.4, 0.4);
          const elevation = range(0.45, 0.85);
          const dir = new THREE.Vector3(Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.sin(azimuth) * Math.cos(elevation));
          const crown = Math.sin(Math.PI * (nodeY / H - 0.4) / 0.6);
          const length = (0.45 + 0.9 * crown) * range(0.8, 1.2);
          const start = centre(nodeY).clone();
          const w0 = trunkW(nodeY);
          const twigEnds: Array<{ p: THREE.Vector3; d: THREE.Vector3; w: number }> = [];
          const addTwig = (from: THREE.Vector3, d: THREE.Vector3, len: number, r: number, wBase: number) => {
            const end = from.clone().addScaledVector(d, len).add(new THREE.Vector3(0, -len * 0.12, 0));
            const side = new THREE.Vector3().crossVectors(d, up).normalize();
            const other = new THREE.Vector3().crossVectors(side, d).normalize();
            const s = branchWriter.count;
            // Distant twigs are a single, three-sided segment: they are only a few pixels wide.
            const segments = culm.near ? 2 : 1, sides = culm.near ? 4 : 3;
            for (let k = 0; k <= segments; k++) {
              const t = k / segments, p = from.clone().lerp(end, t), rr = r * (1 - t * 0.6);
              for (let j = 0; j <= sides; j++) {
                const a = (j / sides) * Math.PI * 2;
                const nn = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(other, Math.sin(a));
                branchWriter.vertex(p.clone().addScaledVector(nn, rr), nn, j / sides, t, new THREE.Color(1, 1, 1), [w0, wBase + t * len * 0.35, 0], [phase, phase + b], [0, 0]);
              }
              if (k > 0) for (let j = 0; j < sides; j++) { const a0 = s + (k - 1) * (sides + 1) + j, a1 = s + k * (sides + 1) + j; branchWriter.indices.push(a0, a1, a0 + 1, a0 + 1, a1, a1 + 1); }
            }
            twigEnds.push({ p: end, d, w: wBase + len * 0.35 });
            return end;
          };
          addTwig(start, dir, length, 0.008 + R * 0.08, 0);
          for (const t of [0.45, 0.8]) {
            const from = start.clone().addScaledVector(dir, length * t);
            const d = dir.clone().applyAxisAngle(up, (t > 0.6 ? 1 : -1) * range(0.5, 0.9)).add(new THREE.Vector3(0, range(-0.15, 0.2), 0)).normalize();
            addTwig(from, d, length * range(0.35, 0.55), 0.005, length * t * 0.35);
          }
          for (const end of twigEnds) {
            const sprays = culm.near ? 2 : 1;
            for (let k = 0; k < sprays; k++) {
              const size = (culm.near ? 0.62 : 1.3) * range(0.85, 1.2) * (age > 0.66 ? 0.8 : 1);
              const hang = end.d.clone().multiplyScalar(0.55).add(new THREE.Vector3(range(-0.3, 0.3), -range(0.3, 0.75), range(-0.3, 0.3))).normalize();
              let face = new THREE.Vector3().crossVectors(hang, up);
              if (face.lengthSq() < 1e-4) face.set(1, 0, 0);
              face.normalize().applyAxisAngle(hang, range(-0.9, 0.9));
              const right = new THREE.Vector3().crossVectors(hang, face).normalize();
              const column = Math.floor(rng() * 2);
              const origin = end.p.clone().addScaledVector(hang, -size * 0.06);
              const shade = range(0.75, 1.05) * (0.6 + 0.4 * Math.min(1, nodeY / H + 0.2)) * (age > 0.66 ? 0.85 : 1);
              const s = lw.count;
              for (let row = 0; row <= 2; row++) for (let col = 0; col <= 2; col++) {
                const u = col / 2, v = row / 2;
                const p = origin.clone().addScaledVector(right, (u - 0.5) * size).addScaledVector(hang, v * size)
                  .addScaledVector(face, (((u - 0.5) * 2) ** 2) * size * 0.08 - v * v * size * 0.1);
                const nn = face.clone().lerp(new THREE.Vector3(0, 1, 0), 0.45).normalize();
                lw.vertex(p, nn, (column + u) / 2, v, new THREE.Color(shade, shade, shade), [w0, end.w, 0.3 + 0.7 * v], [phase, phase + b], [0, 0]);
              }
              for (let row = 0; row < 2; row++) for (let col = 0; col < 2; col++) {
                const a = s + row * 3 + col;
                lw.indices.push(a, a + 1, a + 3, a + 1, a + 4, a + 3);
              }
            }
          }
        }
      }
      y0 = y1;
    }
    // A few dozen culms per stage keep each step of the build short.
    if (ci % 48 === 47) yield 'culms';
  }
  const culmMaterial = applyFoliageShading(applyCulmSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.34, metalness: 0 })), { key: 'bamboo-culms', canopy, wind });
  const culmMesh = new THREE.Mesh(culmWriter.geometry(true), culmMaterial);
  culmMesh.castShadow = true; culmMesh.receiveShadow = true; root.add(culmMesh);
  const culmMeshFar = new THREE.Mesh(culmWriterFar.geometry(true), culmMaterial);
  culmMeshFar.castShadow = true; culmMeshFar.receiveShadow = true; culmMeshFar.layers.set(1); root.add(culmMeshFar);
  const sheathMaterial = applyFoliageShading(applySheathSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.82, side: THREE.DoubleSide })), {
    key: 'bamboo-sheaths', canopy, wind, translucency: { tint: '#ffd890', back: 0.5, forward: 0.8 },
  });
  const sheathMaterialStatic = applyFoliageShading(applySheathSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, side: THREE.DoubleSide })), {
    key: 'bamboo-husks', canopy, translucency: { tint: '#ffd890', back: 0.4, forward: 0.6 },
  });
  const sheathMesh = new THREE.Mesh(sheathWriter.geometry(false), sheathMaterial);
  sheathMesh.castShadow = false; sheathMesh.receiveShadow = true; root.add(sheathMesh);
  const twigMaterial = applyFoliageShading(new THREE.MeshStandardMaterial({ color: '#6d7a3c', roughness: 0.55 }), { key: 'bamboo-twigs', canopy, wind });
  const twigMesh = new THREE.Mesh(branchWriter.geometry(false), twigMaterial);
  // Thin twigs neither reflect nor cast (as before): their shadows are sub-pixel.
  twigMesh.castShadow = false; twigMesh.receiveShadow = true; twigMesh.layers.set(1); root.add(twigMesh);
  const sprayAtlas = bambooSprayTexture({ seed: 12, palette: { base: '#5c7f2c', light: '#9bbb4a', dark: '#36531c', stem: '#6d7438' } });
  const leafMaterial = applyFoliageShading(new THREE.MeshStandardMaterial({ map: sprayAtlas, vertexColors: true, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true, roughness: 0.45 }), {
    key: 'bamboo-leaves', canopy, wind, sharedNormals: true, coverage: true, translucency: { tint: '#f2ff8a', back: 0.85, forward: 2.0 },
  });
  const leafMesh = new THREE.Mesh(leafWriter.geometry(false), leafMaterial);
  leafMesh.castShadow = true; leafMesh.receiveShadow = true; root.add(leafMesh);
  const leafMeshFar = new THREE.Mesh(leafWriterFar.geometry(false), leafMaterial);
  leafMeshFar.castShadow = true; leafMeshFar.receiveShadow = true; leafMeshFar.layers.set(1); root.add(leafMeshFar);

  yield 'sedges';
  // ---- Streamside sedges and fallen bamboo leaves ---------------------------------------------------
  const sedgeWind = { time, mode: 'height' as const, height: 1, sway: 0.07, flutter: 0.015, direction: [1, 0.25] as [number, number], speed: 1 };
  const sedges = grassMaterial({ key: 'bamboo-sedge', canopy, wind: sedgeWind, roughness: 0.5, translucency: 0.6 });
  // Sedge tussocks hug the banks; the floor between culms is leaf litter.
  const tussocks = scatter(230, 34, r => {
    const z = 7 - r() * 40, side = r() > 0.5 ? 1 : -1;
    const x = streamCenter(z) + side * (streamWidth(z) + 0.05 + Math.pow(r(), 2.5) * 1.6);
    if (bankRockPatch(z, side) > 0.6 && r() < 0.5) return null;
    return { x, y: 0, z, yaw: 0, scale: new THREE.Vector3(), color: new THREE.Color() };
  });
  const sedgeRecords = scatter(4400, 33, r => {
    const t = tussocks[Math.floor(r() * tussocks.length)];
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.3;
    const x = t.x + Math.cos(a) * d, z = t.z + Math.sin(a) * d;
    const h = 0.25 + r() * 0.5;
    return { x, y: Math.max(0.06, forestFloor(x, z)) - 0.01, z, yaw: a + (r() - 0.5) * 0.8, tilt: 0.2 + r() * 0.5, scale: new THREE.Vector3(0.012 + r() * 0.008, h, h), color: srgb(0.19 + r() * 0.07, 0.42 + r() * 0.2, 0.24 + r() * 0.14) };
  });
  root.add(instanced(bladeGeometry(2, 0.55), sedges, sedgeRecords, { cast: false, receive: true }));
  const litterAtlas = litterTexture({ seed: 19, colors: ['#a48a54', '#7d6a40', '#c0a464', '#8e7a4e'], narrow: true });
  const litterMaterial = applyFoliageShading(new THREE.MeshStandardMaterial({ map: litterAtlas, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.8 }), { key: 'bamboo-litter', canopy, coverage: true });
  for (let cell = 0; cell < 1; cell++) {
    const records = scatter(1600, 700 + cell, r => {
      const z = 8 - Math.pow(r(), 1.3) * 26, side = r() > 0.5 ? 1 : -1;
      const x = streamCenter(z) + side * (streamWidth(z) + 0.25 + r() * 7);
      const s = 0.18 + r() * 0.12;
      return { x, y: forestFloor(x, z) + 0.012, z, yaw: r() * Math.PI * 2, tilt: (r() - 0.5) * 0.2, scale: new THREE.Vector3(s, s, s), color: srgb(0.1, 0.25, 0.5 + r() * 0.35) };
    });
    const litter = instanced(litterGeometry(cell), litterMaterial, records, { cast: false, receive: true });
    litter.layers.set(1); root.add(litter);
  }
  // A carpet of single fallen leaves on top: curled, twisted, from fresh green
  // through straw to grey-brown, thickest under the culms and in hollows.
  const fallenMaterial = applyFoliageShading(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.78, side: THREE.DoubleSide }), {
    key: 'bamboo-fallen-leaf', canopy, translucency: { tint: '#ffe08a', back: 0.35, forward: 0.7 },
  });
  // Straw and tan dominate; a few grey, dark-wet and still-green leaves.
  const fallenPalette = [[0.12, 0.48, 0.6], [0.11, 0.42, 0.52], [0.1, 0.35, 0.44], [0.13, 0.55, 0.66], [0.09, 0.2, 0.46], [0.1, 0.3, 0.3], [0.2, 0.38, 0.4], [0.11, 0.45, 0.56]];
  for (let variant = 0; variant < 4; variant++) {
    const records = scatter(1700, 811 + variant, r => {
      // The fourth layer thickens the carpet in front of the seat.
      const z = variant === 3 ? 7.5 - r() * 6.5 : 7.5 - Math.pow(r(), 1.5) * 22, side = r() > 0.5 ? 1 : -1;
      const x = streamCenter(z) + side * (streamWidth(z) + 0.2 + Math.pow(r(), 0.8) * 6.5);
      const clump = Math.sin(x * 1.3 + z * 0.7) * Math.sin(z * 1.1 - x * 0.4);
      if (r() > 0.55 + 0.45 * clump * clump) return null;
      const length = 0.12 + r() * 0.1;
      const tone = fallenPalette[Math.floor(r() * fallenPalette.length)];
      return { x, y: forestFloor(x, z) + 0.01, z, yaw: r() * Math.PI * 2, tilt: (r() - 0.5) * 0.25, scale: new THREE.Vector3(length, length, length), color: srgb(tone[0] + (r() - 0.5) * 0.02, tone[1], tone[2] * (0.85 + r() * 0.3)) };
    });
    const leaves = instanced(fallenLeafGeometry(51 + variant), fallenMaterial, records, { cast: false, receive: true });
    leaves.layers.set(1); root.add(leaves);
  }
  // Fallen culm sheaths: big papery husks around the culm feet.
  const huskRecords: Placement[] = [];
  culms.filter(c => c.near).forEach((c) => {
    const count = 1 + Math.floor(rng() * 2.5);
    for (let k = 0; k < count; k++) {
      const a = rng() * Math.PI * 2, d = 0.2 + rng() * 0.6, x = c.x + Math.cos(a) * d, z = c.z + Math.sin(a) * d;
      if (Math.abs(x - streamCenter(z)) < streamWidth(z) + 0.15) continue;
      const size = range(0.035, 0.055);
      huskRecords.push({ x, y: forestFloor(x, z) + size * 0.35, z, yaw: rng() * Math.PI * 2, tilt: Math.PI / 2 + range(-0.15, 0.15), scale: new THREE.Vector3(size, range(0.2, 0.36), size * 0.45), color: srgb(range(0.09, 0.11), range(0.38, 0.52), range(0.45, 0.6)) });
    }
  });
  const husks = instanced(sheathGeometry(77), sheathMaterialStatic, huskRecords, { cast: true, receive: true });
  husks.layers.set(1); root.add(husks);

  yield 'reach';
  // ---- The reachable culm: a young culm leaning in from the right bank, its leaf sprays within reach ----
  // The group pivots at the culm's foot; `lean` cancels the update's base roll so the spring sways it from the ground.
  const touchBranch = new THREE.Group(); touchBranch.name = 'Leaning bamboo culm — gentle spring touch';
  const leanBase = new THREE.Vector3(3.35, forestFloor(3.35, -0.6) - 0.05, -0.6);
  touchBranch.position.copy(leanBase); touchBranch.rotation.z = -0.3;
  const lean = new THREE.Group(); lean.rotation.z = 0.3; touchBranch.add(lean);
  const touchTargets: THREE.Object3D[] = [];
  const nearLeafTexture = singleLeafTexture({ seed: 5, palette: { base: '#58802a', light: '#a2c450', dark: '#34521a', stem: '#6a7436' }, width: 96, height: 640, round: -0.25, fill: 0.44 });
  const nearLeafMaterial = applyFoliageShading(new THREE.MeshStandardMaterial({ map: nearLeafTexture, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true, roughness: 0.42 }), {
    key: 'bamboo-near-leaf', canopy, coverage: true, translucency: { tint: '#f4ff90', back: 0.9, forward: 2.0 },
  });
  const nearLeafGeometry = new THREE.PlaneGeometry(0.12, 0.52, 2, 8);
  nearLeafGeometry.translate(0, 0.26, 0);
  {
    const p = nearLeafGeometry.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i) / 0.06, y = p.getY(i) / 0.52; p.setZ(i, x * x * 0.014 - Math.sin(y * Math.PI * 0.72) * 0.06); }
    nearLeafGeometry.computeVertexNormals();
  }
  // Spine in world space (the group is placed at its foot): up and over toward the seat, drooping at the tip.
  const spineWorld = [leanBase.clone(), new THREE.Vector3(2.95, 1.15, 0.35), new THREE.Vector3(2.4, 1.95, 1.3), new THREE.Vector3(1.8, 2.35, 2.15), new THREE.Vector3(1.2, 2.38, 2.75), new THREE.Vector3(0.7, 2.18, 3.1)];
  const leanCurve = new THREE.CatmullRomCurve3(spineWorld.map(v => v.clone().sub(leanBase)));
  const leanWriter = new Writer();
  leanWriter.culmAge = 0.18;
  {
    const nodes = 15, radial = 14, rLean = 0.05;
    const color = srgb(0.255, 0.55, 0.34);
    const frame = leanCurve.computeFrenetFrames(nodes * 5, false);
    let row = 0;
    for (let i = 0; i < nodes; i++) {
      for (const f of [0, 0.03, 0.12, 0.88, 1]) {
        const t = (i + f) / nodes, k = Math.min(nodes * 5, Math.round(t * nodes * 5));
        const c = leanCurve.getPointAt(t), N = frame.normals[k], B = frame.binormals[k];
        const radius = rLean * (1 - 0.55 * t) * (1 + 0.06 * Math.exp(-(((f - 0.012) / 0.02) ** 2)));
        const start = leanWriter.count;
        for (let j = 0; j <= radial; j++) {
          const a = j / radial * Math.PI * 2;
          const nn = N.clone().multiplyScalar(Math.cos(a)).addScaledVector(B, Math.sin(a));
          leanWriter.vertex(c.clone().addScaledVector(nn, radius), nn, j / radial, t, color, [0, 0, 0], [0, 0], [f, i / nodes]);
        }
        if (row > 0) for (let j = 0; j < radial; j++) { const a0 = start - radial - 1 + j, a1 = start + j; leanWriter.indices.push(a0, a1, a0 + 1, a0 + 1, a1, a1 + 1); }
        row++;
      }
    }
  }
  const leanCulm = new THREE.Mesh(leanWriter.geometry(true), applyFoliageShading(applyCulmSurface(new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.3 })), { key: 'bamboo-lean-culm', canopy }));
  leanCulm.name = 'Reachable leaning bamboo culm';
  leanCulm.castShadow = true; leanCulm.receiveShadow = true; lean.add(leanCulm);
  // Branches from the upper nodes, each splitting into twigs that end in drooping, palmate leaf sprays.
  const nearLeaves: Array<{ p: THREE.Vector3; q: THREE.Quaternion; s: number; color: THREE.Color }> = [], nearTwigs: Array<{ a: THREE.Vector3; b: THREE.Vector3; r: number }> = [];
  const upAxis = new THREE.Vector3(0, 1, 0);
  for (let i = 6; i < 15; i++) {
    const t = (i + 1) / 15;
    const from = leanCurve.getPointAt(Math.min(0.995, t));
    const tangent = leanCurve.getTangentAt(Math.min(0.995, t));
    const side = new THREE.Vector3().crossVectors(tangent, upAxis).normalize().multiplyScalar(i % 2 ? 1 : -1);
    const out = side.clone().multiplyScalar(0.8).addScaledVector(tangent, 0.45).add(new THREE.Vector3(0, range(-0.05, 0.25), 0)).normalize();
    const length = range(0.35, 0.6) * (1 - (i - 7) * 0.04);
    const mid = from.clone().addScaledVector(out, length);
    nearTwigs.push({ a: from, b: mid, r: 0.007 });
    for (let k = 0; k < 2 + (i % 3 === 0 ? 1 : 0); k++) {
      const d = out.clone().applyAxisAngle(tangent, range(-0.9, 0.9)).add(new THREE.Vector3(0, -0.25, 0)).normalize();
      const end = mid.clone().addScaledVector(d, range(0.18, 0.32));
      nearTwigs.push({ a: mid, b: end, r: 0.004 });
      // 5-8 leaves fan from each twig end, hanging under their own weight.
      const leaves = 7 + Math.floor(rng() * 5);
      for (let j = 0; j < leaves; j++) {
        const spread = (j / (leaves - 1) - 0.5) * 2.2;
        const dir = d.clone().applyAxisAngle(upAxis, spread).add(new THREE.Vector3(0, -range(0.55, 1.15), 0)).normalize();
        const q = new THREE.Quaternion().setFromUnitVectors(upAxis, dir);
        q.multiply(new THREE.Quaternion().setFromAxisAngle(upAxis, range(-0.6, 0.6)));
        nearLeaves.push({ p: end.clone().addScaledVector(dir, -0.01), q, s: range(0.5, 0.78), color: srgb(0.225 + rng() * 0.04, range(0.36, 0.5), range(0.42, 0.62)) });
      }
    }
  }
  const nearLeafMesh = new THREE.InstancedMesh(nearLeafGeometry, nearLeafMaterial, nearLeaves.length);
  nearLeaves.forEach((leaf, i) => {
    nearLeafMesh.setMatrixAt(i, new THREE.Matrix4().compose(leaf.p, leaf.q, new THREE.Vector3(leaf.s, leaf.s, leaf.s)));
    nearLeafMesh.setColorAt(i, leaf.color);
  });
  nearLeafMesh.castShadow = true; nearLeafMesh.receiveShadow = true; nearLeafMesh.computeBoundingSphere();
  nearLeafMesh.name = 'Touch bamboo leaves';
  const nearTwigMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.9, 1, 1, 6, 1), twigMaterial, nearTwigs.length);
  nearTwigs.forEach(({ a, b, r }, i) => {
    const d = b.clone().sub(a);
    nearTwigMesh.setMatrixAt(i, new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()), new THREE.Vector3(r, d.length(), r)));
  });
  nearTwigMesh.castShadow = true;
  // One leaf hangs a little apart, close enough to touch.
  const heroLeaf = new THREE.Mesh(nearLeafGeometry, nearLeafMaterial);
  heroLeaf.name = 'Reachable individual bamboo leaf';
  const heroAt = leanCurve.getPointAt(0.93);
  heroLeaf.position.copy(heroAt).add(new THREE.Vector3(-0.05, -0.04, 0.05));
  heroLeaf.quaternion.setFromUnitVectors(upAxis, new THREE.Vector3(-0.35, -0.9, 0.3).normalize());
  heroLeaf.scale.setScalar(0.95);
  heroLeaf.castShadow = true; heroLeaf.receiveShadow = true;
  lean.add(nearTwigMesh, nearLeafMesh, heroLeaf);
  root.add(touchBranch); touchTargets.push(heroLeaf, nearLeafMesh);

  let springPosition = 0, springVelocity = 0;
  const resize = (aspect: number) => {
    touchBranch.position.x = leanBase.x + (aspect < 0.8 ? -0.85 : 0);
    touchBranch.rotation.y = aspect < 0.8 ? 0.12 : 0;
    camera.position.set(aspect < 0.8 ? -0.12 : -0.25, aspect < 0.8 ? 1.30 : 1.35, 5.6);
    camera.fov = aspect < 0.8 ? 62 : 58;
    camera.lookAt(aspect < 0.8 ? 0.30 : 0.48, aspect < 0.8 ? 2.70 : 2.80, -10.5);
    camera.updateProjectionMatrix();
  };
  resize(camera.aspect);
  return {
    interactionTargets: touchTargets,
    interact: () => { springVelocity = Math.max(-0.9, springVelocity - 0.7); },
    resize,
    post: {
      exposure: 1.2, bloomStrength: 0.08, bloomThreshold: 0, aoStrength: 0.9, aoRadius: 0.6,
      saturation: 1.06, contrast: 1.1, shadowTint: [0.88, 1.0, 1.02], highlightTint: [1.05, 1.03, 0.92], vignette: 0.38, grain: 0.022,
    },
    *prepare(renderer) { environment = yield* environmentSteps(renderer, scene, sky, { intensity: 0.8, canopy: { color: new THREE.Color(0.07, 0.11, 0.05), cover: 0.7 } }); },
    createVolume: () => createWoodsVolume({
      canopy, toSun: TO_SUN, sun: new THREE.Color(1, 0.94, 0.78).multiplyScalar(2.4), ambient: new THREE.Color(0.1, 0.14, 0.1).multiplyScalar(0.6),
      haze: [0.0042, 0.025, -0.2, 75], mist: [0.02, 0.5, 0.12, 0.06], anisotropy: 0.68, steps: 30,
    }),
    update: (now, dt) => {
      time.value = now;
      waterMaterial.uniforms.uTime.value = now;
      waterMaterial.uniforms.uBwCanopyTime.value = now;
      const step = Math.min(dt, 0.04);
      springVelocity += (-springPosition * 16 - springVelocity * 4.7) * step;
      springPosition += springVelocity * step;
      // Pivoting at its foot, a slow sway of a degree or so moves the sprays a hand's width.
      touchBranch.rotation.z = -0.30 + Math.sin(now * 0.49) * 0.012 + Math.sin(now * 0.23 + 1.3) * 0.006 + springPosition * 0.28;
      touchBranch.rotation.x = Math.sin(now * 0.36) * 0.008 + springPosition * 0.05;
    },
    dispose: () => { water.dispose(); environment?.dispose(); environment = null; },
  };
}
