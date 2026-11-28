import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { applyWoodSurface } from '../../shared/render/woodSurface';
import { patchSurface } from '../../shared/render/interiorSurface';
import { seeded } from '../../shared/render/noise';
import { KP_NOISE } from './kit';
import { SUN } from './templeParts';

/*
 * Close detail for the dawn temple, all procedural: the pavilion's well-frame
 * floor (우물마루) in oiled, worn pine; cast relief, inscription and verdigris
 * on the bronze bell; steam from the tea; and layered valley mist between the
 * mountain ridges. Original code; nothing is loaded.
 */

/* ------------------------------------------------------------------ floor */

/**
 * 우물마루: long beams run front to back, short cross beams split each bay into
 * wells, and each well is floored with short boards laid across. Boards are
 * shader-drawn on one slab per well, each slab in its own frame (so the board
 * joints of neighbouring wells never line up); beams are real geometry.
 */
export function maruFloor(bounds: { x0: number; x1: number; z0: number; z1: number; top: number }) {
  const group = new THREE.Group(); group.name = 'Well-frame pine floor';
  const random = seeded(2207);
  const bays = 8, crossRows = [bounds.z0 + (bounds.z1 - bounds.z0) * 0.36, bounds.z0 + (bounds.z1 - bounds.z0) * 0.7];
  const beamW = 0.24, crossW = 0.2, board = 0.27;
  const pitch = (bounds.x1 - bounds.x0) / bays;
  // Wear: matte, paler pine where people walk (the bell, the front sill, the tea mat) and darker oil-grime at the edges.
  const wearGlsl = `
float maruWalk(vec3 p) {
  float bell = exp(-pow(length((p.xz - vec2(-2.2, -0.6)) / vec2(2.2, 1.6)), 2.0));
  float aisle = exp(-pow((p.x - 0.4) / 1.6, 2.0)) * smoothstep(5.2, 1.0, p.z);
  float tea = exp(-pow(length((p.xz - vec2(2.3, 1.7)) / vec2(1.3, 1.0)), 2.0));
  return clamp(bell + aisle * 0.7 + tea * 0.6, 0.0, 1.0);
}`;
  const wear = (material: THREE.MeshStandardMaterial, key: string) => {
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${wearGlsl}`)
        // Runs before the wood code (which multiplies the base colour), so it tints every board.
        .replace('#include <color_fragment>', `#include <color_fragment>
{
  float walk = maruWalk(vSurfaceWorld) * (0.6 + 0.4 * bwNoise(vSurfaceWorld * 1.7));
  float grime = smoothstep(0.5, 0.0, min(min(vSurfaceWorld.x - ${bounds.x0.toFixed(3)}, ${bounds.x1.toFixed(3)} - vSurfaceWorld.x), min(vSurfaceWorld.z - ${bounds.z0.toFixed(3)}, ${bounds.z1.toFixed(3)} - vSurfaceWorld.z)));
  diffuseColor.rgb *= mix(1.0, 1.22, walk) * mix(1.0, 0.72, grime);
}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.78, maruWalk(vSurfaceWorld) * 0.7);`);
    };
    const base = material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey = () => `${base()}|kp-maru-wear|${key}`;
    return material;
  };
  // Oiled pine: satin, not varnished; the woodSurface patch runs first so `vSurfaceWorld` exists.
  const boardMaterial = wear(applyWoodSurface(new THREE.MeshStandardMaterial({ color: '#7d5d41', roughness: 0.5, metalness: 0 }), {
    key: 'temple-maru-board', axis: 'x', localFrame: true, rings: 24, figure: 0.75, pores: 0.3, wear: 0.45, bump: 1.6,
    planks: { width: board, length: 50, bevel: 0.005, tone: 1.0 },
  }), 'board');
  const beamMaterial = wear(applyWoodSurface(new THREE.MeshStandardMaterial({ color: '#5c412d', roughness: 0.55, metalness: 0 }), {
    key: 'temple-maru-beam', axis: 'z', rings: 9, figure: 0.4, pores: 0.35, wear: 0.4, bump: 1.4, seed: 3,
  }), 'beam');
  const crossMaterial = wear(applyWoodSurface(new THREE.MeshStandardMaterial({ color: '#5c412d', roughness: 0.55, metalness: 0 }), {
    key: 'temple-maru-cross', axis: 'x', rings: 9, figure: 0.4, pores: 0.35, wear: 0.4, bump: 1.4, seed: 5,
  }), 'cross');

  // Boards: one slab per well, raised a hair below the beams, each in its own local frame.
  const slabs: THREE.BufferGeometry[] = [];
  const zEdges = [bounds.z0, ...crossRows, bounds.z1];
  for (let b = 0; b < bays; b++) {
    const xa = bounds.x0 + b * pitch + beamW / 2 + 0.004, xb = bounds.x0 + (b + 1) * pitch - beamW / 2 - 0.004;
    for (let w = 0; w < zEdges.length - 1; w++) {
      const za = zEdges[w] + (w ? crossW / 2 : 0) + 0.004, zb = zEdges[w + 1] - (w < zEdges.length - 2 ? crossW / 2 : 0) - 0.004;
      const depth = zb - za;
      const g = new THREE.BoxGeometry(xb - xa, 0.1, depth, 1, 1, 1);
      // Local frame: boards start at a well edge, with a random shift along the grain.
      const shift = new THREE.Vector3(random() * 7, 0, depth / 2 + Math.floor(random() * 40) * board);
      const local = (g.attributes.position.array as Float32Array).slice();
      for (let i = 0; i < local.length; i += 3) { local[i] += shift.x; local[i + 2] += shift.z; }
      g.setAttribute('surfaceLocal', new THREE.Float32BufferAttribute(local, 3));
      g.setAttribute('surfaceLocalNormal', new THREE.Float32BufferAttribute((g.attributes.normal.array as Float32Array).slice(), 3));
      // Old boards settle unevenly: a few millimetres of height and a slight cup.
      g.translate((xa + xb) / 2, bounds.top - 0.05 - 0.004 * random(), (za + zb) / 2);
      slabs.push(g);
    }
  }
  const boards = new THREE.Mesh(mergeGeometries(slabs)!, boardMaterial);
  slabs.forEach(g => g.dispose());
  boards.receiveShadow = true; boards.castShadow = false; boards.userData.keep = true; boards.name = 'Short pine floor boards';
  group.add(boards);
  // Long beams (장귀틀) front to back, short beams (동귀틀) across; slightly proud of the boards, edges eased.
  const beam = (w: number, d: number, x: number, z: number, material: THREE.Material) => {
    const geometry = new THREE.BoxGeometry(w, 0.13, d, 1, 1, 1);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, bounds.top - 0.055 + 0.006, z); mesh.receiveShadow = true; mesh.castShadow = false;
    group.add(mesh);
  };
  for (let b = 0; b <= bays; b++) beam(beamW, bounds.z1 - bounds.z0, bounds.x0 + b * pitch, (bounds.z0 + bounds.z1) / 2, beamMaterial);
  for (const z of crossRows) for (let b = 0; b < bays; b++) beam(pitch - beamW, crossW, bounds.x0 + (b + 0.5) * pitch, z, crossMaterial);
  return group;
}

/* ------------------------------------------------------------------- bell */

/**
 * Cast relief on the bell, in its own frame (angle around the axis, height):
 * bead-framed vine bands at the shoulder and lip, raised frames around the
 * four boss panels, and two inscription tablets in columns of cast glyphs.
 * Verdigris gathers in every recess and runs down below the bands; raised
 * relief is rubbed back to warm bronze.
 */
export function applyBellRelief<T extends THREE.MeshStandardMaterial>(material: T): T {
  patchSurface(material, {
    key: 'temple-bell-relief',
    objectSpace: true,
    fragmentHeader: `
float bellBeads(float a, float y, float y0, float count) {
  vec2 c = vec2((fract(a * count / 6.28318) - 0.5) * 6.28318 / count * 0.75, y - y0);
  return 1.0 - smoothstep(0.004, 0.0075, length(c));
}
float bellVine(float a, float y, float y0, float y1, float count) {
  float v = (y - (y0 + y1) * 0.5) / ((y1 - y0) * 0.5);
  float s = a * count;
  float stem = exp(-pow(v - 0.55 * sin(s), 2.0) * 90.0);
  float curl = fract(s / 6.28318 + 0.25);
  vec2 leafC = vec2((curl - 0.5) * 2.6, (v + 0.45 * cos(s)) * 1.4);
  float leaf = 1.0 - smoothstep(0.32, 0.4, length(leafC * vec2(1.0, 1.6)));
  return clamp(stem + leaf * 0.85, 0.0, 1.0);
}
float bellBand(float y, float y0, float y1) { return smoothstep(y0, y0 + 0.004, y) * (1.0 - smoothstep(y1 - 0.004, y1, y)); }
/** Cast glyphs: each cell holds a few strokes chosen by hash. */
float bellGlyphs(vec2 q) {
  vec2 cell = floor(q), f = fract(q) - 0.5;
  vec3 h = bwHash3(vec3(cell, 19.0));
  vec3 k = bwHash3(vec3(cell, 23.0));
  float s = 0.0;
  // Bold strokes: a frame-like radical, crossing bars, a sweeping diagonal and a dot.
  s = max(s, step(0.3, h.x) * (1.0 - smoothstep(0.1, 0.14, abs(f.y - (h.y - 0.5) * 0.45))) * step(abs(f.x), 0.36));
  s = max(s, step(0.25, h.z) * (1.0 - smoothstep(0.09, 0.13, abs(f.x - (k.x - 0.5) * 0.4))) * step(abs(f.y), 0.38));
  s = max(s, step(0.5, k.y) * (1.0 - smoothstep(0.08, 0.12, abs(f.y + f.x * (k.z > 0.5 ? 1.0 : -1.0)))) * step(length(f), 0.38));
  s = max(s, step(0.7, h.y) * (1.0 - smoothstep(0.08, 0.12, abs(max(abs(f.x), abs(f.y + 0.1)) - 0.26))) * step(f.y, 0.2));
  s = max(s, step(0.6, k.z) * (1.0 - smoothstep(0.08, 0.12, length(f - vec2(0.2, -0.22)))));
  return s * step(abs(f.x), 0.42) * step(abs(f.y), 0.42);
}
float bellRelief(vec3 p, out float frame) {
  float a = atan(p.x, p.z), y = p.y;
  float h = 0.0;
  frame = 0.0;
  // Shoulder and lip bands: bead rows framing a scrolling vine.
  float shoulder = bellBand(y, -0.975, -0.79);
  h = max(h, shoulder * bellVine(a, y, -0.955, -0.81, 18.0) * 0.8);
  h = max(h, bellBeads(a, y, -0.965, 120.0) + bellBeads(a, y, -0.8, 120.0));
  float lip = bellBand(y, -2.3, -2.12);
  h = max(h, lip * bellVine(a + 0.1, y, -2.28, -2.14, 24.0) * 0.8);
  h = max(h, bellBeads(a, y, -2.29, 150.0) + bellBeads(a, y, -2.13, 150.0));
  // Raised frames around the four boss panels.
  for (int i = 0; i < 4; i++) {
    float c = 0.785398 + float(i) * 1.570796;
    float da = abs(atan(sin(a - c), cos(a - c)));
    float inside = step(da, 0.29) * step(-1.32, y) * step(y, -0.92);
    float edge = inside * (1.0 - step(da, 0.265) * step(-1.3, y) * step(y, -0.94));
    frame = max(frame, edge);
    h = max(h, edge);
  }
  // Inscription tablets between the panels, facing the seat and the far side.
  for (int i = 0; i < 2; i++) {
    float c = -0.22 + float(i) * 3.14159;
    float da = atan(sin(a - c), cos(a - c));
    vec2 t = vec2(da / 0.2, (y + 1.5) / 0.38);
    if (abs(t.x) < 1.0 && abs(t.y) < 1.0) {
      float border = 1.0 - step(abs(t.x), 0.9) * step(abs(t.y), 0.93);
      float tablet = 0.35;
      vec2 g = vec2((t.x * 0.9 + 0.9) * 2.4, (1.0 - t.y) * 5.0);
      float glyph = step(abs(t.x), 0.84) * step(abs(t.y), 0.88) * bellGlyphs(g);
      h = max(h, max(border, max(tablet, glyph)));
      frame = max(frame, border);
    }
  }
  return h;
}`,
    color: `
vec3 blP = vSurface;
float blFrame;
float blH = bellRelief(blP, blFrame);
// Recesses beside the relief hold verdigris; runs streak down from the bands.
float blNear = bellRelief(blP + vec3(0.0, 0.01, 0.0), blFrame) + bellRelief(blP - vec3(0.0, 0.01, 0.0), blFrame);
float blRecess = clamp(blNear * 0.5 - blH, 0.0, 1.0);
float blRuns = smoothstep(0.35, 0.85, bwNoise(vec3(atan(blP.x, blP.z) * 26.0, blP.y * 1.6, 3.0))) * (smoothstep(-2.1, -1.4, blP.y) * (1.0 - smoothstep(-0.95, -0.8, blP.y)));
float blPatina = clamp(blRecess * 1.4 + blRuns * 0.5 + smoothstep(0.3, 0.8, bwNoise(blP * 7.0)) * 0.25, 0.0, 1.0);
float blRub = blH * (0.6 + 0.4 * bwNoise(blP * 30.0));
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.36, 0.3) * (0.8 + 0.4 * bwNoise(blP * 45.0)), blPatina * 0.75);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.38, 0.2), blRub * 0.45 * (1.0 - blPatina));`,
    height: 'blH * 0.005',
    roughness: 'roughnessFactor = clamp(mix(roughnessFactor, 0.95, blPatina * 0.7) - blRub * 0.18, 0.15, 1.0);',
    lights: `
material.specularColor = mix(material.specularColor, vec3(0.04), blPatina * 0.8);
material.diffuseColor = mix(material.diffuseColor, vec3(0.16, 0.3, 0.25) * (0.8 + 0.4 * bwNoise(blP * 45.0)), blPatina * 0.7);`,
  });
  return material;
}

/* ------------------------------------------------------------------ steam */

/** Wisps of steam over the tea cup: a camera-facing card of advected noise, backlit by the low sun. */
export function teaSteam(time: { value: number }) {
  const geometry = new THREE.PlaneGeometry(0.22, 0.5, 1, 1);
  geometry.translate(0, 0.25, 0);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    uniforms: { uTime: time, uSun: { value: SUN.clone() } },
    vertexShader: /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  // Billboard about the vertical axis so the steam always faces the seat.
  vec3 centre = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 toEye = cameraPosition - centre; toEye.y = 0.0; toEye = normalize(toEye);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toEye));
  vec3 world = centre + right * position.x + vec3(0.0, position.y, 0.0);
  vWorld = world;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`,
    fragmentShader: /* glsl */ `
${KP_NOISE}
uniform float uTime;
uniform vec3 uSun;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  float t = uTime;
  vec2 p = vec2((vUv.x - 0.5) * 0.22, vUv.y * 0.5);
  // Rising, widening, slowly curling filaments.
  float rise = p.y - t * 0.045;
  float sway = sin(p.y * 9.0 - t * 0.7) * 0.012 * p.y * 4.0 + bwNoise(vec3(p.y * 3.0, t * 0.11, 1.0)) * 0.025 * p.y * 4.0;
  float x = (p.x - sway) / (0.012 + p.y * 0.11);
  float warp = bwNoise(vec3(x * 0.8, rise * 9.0, t * 0.08)) * 0.9;
  float filaments = smoothstep(0.15, 0.75, bwNoise(vec3(x * 1.3 + warp, rise * 7.0, t * 0.05 + 3.0)) * 0.5 + 0.5);
  float column = exp(-x * x * 0.9);
  float fade = smoothstep(0.0, 0.05, p.y) * (1.0 - smoothstep(0.18, 0.48, p.y));
  float a = column * filaments * fade * 0.32;
  vec3 view = normalize(vWorld - cameraPosition);
  float forward = pow(max(dot(view, uSun), 0.0), 3.0);
  vec3 c = vec3(0.95, 0.88, 0.8) * (0.55 + 2.2 * forward);
  gl_FragColor = vec4(c * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor;
  const steam = new THREE.Mesh(geometry, material);
  steam.name = 'Tea steam'; steam.renderOrder = 5; steam.frustumCulled = false;
  return steam;
}

/* ------------------------------------------------------------------- mist */

/**
 * Valley mist lying between the ridges: tall sheets standing just in front of
 * each ridge's foot, densest low down, torn into slow drifting banks and lit
 * warm on the sun's side. Each sheet hides the foot of the ridge behind it, so
 * the ranges stack in receding, paler layers.
 */
export function valleyMist(time: { value: number }) {
  const group = new THREE.Group(); group.name = 'Layered valley mist';
  const layers = [
    // Bases sit on the valley floor (it rises to about 10 m behind the hall).
    { z: -62, base: 5.5, height: 13, density: 0.62 },
    { z: -94, base: 8.5, height: 18, density: 0.75 },
    { z: -134, base: 13, height: 23, density: 0.8 },
    { z: -184, base: 19, height: 28, density: 0.85 },
  ];
  layers.forEach((layer, i) => {
    const geometry = new THREE.PlaneGeometry(720, layer.height, 1, 1);
    geometry.translate(0, layer.height / 2, 0);
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false,
      uniforms: { uTime: time, uSun: { value: SUN.clone() }, uSeed: { value: i * 7.3 }, uDensity: { value: layer.density }, uHeight: { value: layer.height } },
      vertexShader: 'varying vec3 vWorld; varying vec2 vUv; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */ `
${KP_NOISE}
uniform float uTime, uSeed, uDensity, uHeight;
uniform vec3 uSun;
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  float h = vUv.y;
  vec2 q = vec2(vWorld.x * 0.018 + uTime * 0.0025 + uSeed, h * 2.2);
  float banks = bwNoise(vec3(q * vec2(1.0, 1.0), uSeed)) * 0.6 + bwNoise(vec3(q * vec2(3.1, 2.4), uSeed + 4.0)) * 0.3 + bwNoise(vec3(q * 8.0, uSeed + 9.0)) * 0.1;
  float profile = exp(-h * 3.2) * smoothstep(0.0, 0.08, h);
  float top = smoothstep(0.35 + 0.3 * banks, 0.0, h);
  float a = clamp(profile * 1.6 * (0.55 + 0.6 * banks) * top, 0.0, 1.0) * uDensity * smoothstep(0.0, 0.25, 1.0 - abs(vUv.x - 0.5) * 2.0);
  vec3 view = normalize(vWorld - cameraPosition);
  float toSun = max(dot(view, uSun), 0.0);
  vec3 lit = mix(vec3(0.62, 0.62, 0.7), vec3(1.25, 0.98, 0.72), smoothstep(0.4, 0.95, toSun)) * (0.85 + 1.4 * pow(toSun, 12.0));
  gl_FragColor = vec4(lit * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    material.blending = THREE.CustomBlending;
    material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor;
    const sheet = new THREE.Mesh(geometry, material);
    sheet.position.set(0, layer.base, layer.z);
    sheet.renderOrder = -2 - i; sheet.frustumCulled = false;
    sheet.userData.keep = true;
    group.add(sheet);
  });
  return group;
}

/* ----------------------------------------------------------- ridge ornament */

/** 치미: the tall, curving tail ornament at each end of a main ridge (unit height, facing +x outward). */
export function chimiGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0); shape.lineTo(0.34, 0);
  shape.bezierCurveTo(0.42, 0.25, 0.3, 0.55, 0.12, 0.82);
  shape.bezierCurveTo(0.05, 0.92, -0.06, 1.0, -0.14, 0.96);
  shape.bezierCurveTo(-0.08, 0.9, -0.04, 0.82, -0.08, 0.74);
  // Feather notches down the inner edge.
  for (let k = 0; k < 4; k++) {
    const y = 0.66 - k * 0.15;
    shape.lineTo(-0.02 + k * 0.01, y + 0.04); shape.lineTo(-0.1 + k * 0.012, y - 0.03);
  }
  shape.lineTo(-0.06, 0.05); shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.02, bevelSegments: 2, curveSegments: 10 });
  geometry.translate(0, 0, -0.08);
  geometry.computeVertexNormals();
  return geometry;
}
