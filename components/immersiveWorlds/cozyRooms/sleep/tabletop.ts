import * as THREE from 'three';
import { createGlazeMaterial, patchSurface } from '../../shared/render/interiorSurface';
import { GLSL_NOISE } from '../../shared/render/glsl';
import { taperedTube } from '../geometry';
import { board, lathe, metal, place, type Mode } from './furnish';
import { linen } from './cloth';
import { stillSurface } from './stillRoom';
import type { LampShape } from './roomLights';

/*
 * What stands on the bedside table: a celadon lamp with a linen shade, a cup
 * of tea still steaming, and the book that was being read. The shade and the
 * steam are drawn live; everything else is part of the still room.
 */

const TOP = .59;
/** The lamp relative to the table's foot. */
export const LAMP = { x: .02, z: -.08, bulb: TOP + .405, bottom: TOP + .3, top: TOP + .525, radiusBottom: .19, radiusTop: .128 };
export const lampShape = (table: THREE.Vector3): LampShape => ({ ...LAMP, at: new THREE.Vector3(table.x + LAMP.x, 0, table.z + LAMP.z) });

type Put = (geometry: THREE.BufferGeometry, material: THREE.Material, shadow?: boolean) => THREE.Mesh;

export function setTable(put: Put, mode: Mode) {
  const glaze = stillSurface(createGlazeMaterial('#86a092', { key: 'sleep-celadon', pool: '#4f6d62', speckle: .1, scale: 3 }), {}, mode);
  const brass = metal('#b98f52', .28, mode);
  // A fluted gourd, turned as one profile and pressed with sixteen shallow ribs.
  const base = lathe([[0, 0], [.052, 0], [.056, .008], [.05, .016], [.062, .04], [.086, .085], [.09, .125], [.072, .17], [.044, .205], [.03, .228], [.026, .246], [.03, .252], [0, .254]], 96, 90);
  const bp = base.attributes.position;
  for (let i = 0; i < bp.count; i++) {
    const x = bp.getX(i), z = bp.getZ(i), y = bp.getY(i), r = Math.hypot(x, z), rib = THREE.MathUtils.smoothstep(y, .02, .06) * (1 - THREE.MathUtils.smoothstep(y, .17, .215)), k = 1 + (Math.abs(Math.cos(Math.atan2(z, x) * 8)) - .6) * .055 * rib;
    if (r > 1e-5) { bp.setX(i, x * k); bp.setZ(i, z * k); }
  }
  base.computeVertexNormals();
  put(place(base, LAMP.x, TOP, LAMP.z), glaze);
  put(place(lathe([[0, 0], [.018, 0], [.018, .012], [.009, .018], [.009, .06], [.015, .064], [.015, .1], [0, .101]], 32), LAMP.x, TOP + .252, LAMP.z), brass);

  // Tea: a thick-walled cup, its saucer, and the liquor inside it.
  const stoneware = stillSurface(createGlazeMaterial('#cbbfa9', { key: 'sleep-cup', pool: '#8d7a5f', speckle: .55, scale: 5 }), {}, mode), cx = CUP.x, cz = CUP.z;
  put(place(lathe([[0, .003], [.03, .003], [.034, 0], [.038, .003], [.066, .012], [.074, .018], [.075, .021], [.07, .02], [.04, .009], [0, .008]], 64, 60), cx, TOP, cz), stoneware);
  put(place(lathe([[0, .004], [.024, .003], [.027, 0], [.03, .006], [.041, .03], [.0435, .058], [.0425, .074], [.041, .0755], [.0392, .074], [.0398, .056], [.037, .03], [.026, .011], [0, .01]], 64, 90), cx, TOP + .009, cz), stoneware);
  put(place(taperedTube([[.041, .06], [.058, .063], [.066, .046], [.058, .027], [.0385, .022]].map(([x, y]) => new THREE.Vector3(x, y, 0)), t => .0052 + .0014 * Math.abs(t * 2 - 1), 30, 12), cx, TOP + .009, cz, 0, -.7), stoneware);
  put(place(new THREE.CircleGeometry(.0392, 48), cx, TOP + .009 + .062, cz, -Math.PI / 2), stillSurface(new THREE.MeshPhysicalMaterial({ color: '#6b3513', roughness: .08, clearcoat: 1, clearcoatRoughness: .05 }), {}, mode), false);

  // The book, its ribbon, and a pair of reading glasses left on the cover.
  const cover = linen('#4b5d63', { key: 'book', crumple: .0002, creases: 12, threads: 2400, slub: .7, sheen: .15 }, mode), rust = linen('#8a4a36', { key: 'book-2', crumple: .0002, creases: 12, threads: 2400, slub: .7, sheen: .15 }, mode);
  const pages = stillSurface(patchSurface(new THREE.MeshStandardMaterial({ color: '#d5cbb6', roughness: .95 }), {
    key: 'sleep-pages', color: `float pgLeaf = bwNoise(vec3(vSurface.x * 3.0, vSurface.y * 900.0, vSurface.z * 3.0)); float pgSeen = bwResolve(fwidth(vSurface.y) * 900.0); diffuseColor.rgb *= 0.93 + 0.12 * pgLeaf * pgSeen;`,
  }), {}, mode);
  const book = (w: number, d: number, h: number, y: number, ry: number, cloth: THREE.Material) => {
    const at = (g: THREE.BufferGeometry, x: number, up: number) => put(place(place(g, x, up, 0), BOOK.x, TOP + y, BOOK.z, 0, ry), cloth);
    for (const s of [0, 1]) at(board(w, .003, d, .0012), 0, .0015 + s * (h - .003));
    at(place(new THREE.CylinderGeometry(h / 2, h / 2, d, 20, 1, false, Math.PI, Math.PI), 0, 0, 0, Math.PI / 2, 0, 0, 1, .55, 1), -w / 2 + .001, h / 2);
    put(place(place(board(w - .008, h - .006, d - .01, .001), .002, h / 2, 0), BOOK.x, TOP + y, BOOK.z, 0, ry), pages);
  };
  book(.155, .215, .026, 0, .32, rust); book(.135, .195, .019, .026, .12, cover);
  const wire = metal('#7c6a4c', .3, mode), gy = TOP + .045 + .0165, rim = (dx: number) => put(place(place(new THREE.TorusGeometry(.0195, .0011, 8, 40), dx, 0, 0), BOOK.x + .01, gy + .004, BOOK.z + .035, -.35, .5), wire);
  rim(-.026); rim(.026);
  const local = (points: Array<[number, number, number]>, r: number) => put(place(taperedTube(points.map(p => new THREE.Vector3(...p)), () => r, 20, 8), BOOK.x + .01, gy + .004, BOOK.z + .035, -.35, .5), wire);
  local([[-.0075, .004, 0], [0, .0085, .002], [.0075, .004, 0]], .001);
  for (const s of [-1, 1]) local([[s * .0455, .004, 0], [s * .047, -.003, -.02], [s * .044, -.018, -.075], [s * .037, -.03, -.098]], .001);
}
export const CUP = { x: .185, z: .1 };
const BOOK = { x: -.15, z: .075 };

const SHADE_FRAGMENT = /* glsl */ `
${GLSL_NOISE}
uniform float uLevel;
uniform vec3 uBulb;
varying vec3 vAt;
varying vec3 vOut;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vec3 to = uBulb - vAt; float d2 = max(dot(to, to), 1e-4), d = sqrt(d2);
  vec3 n = normalize(vOut);
  float lit = max(dot(-n, to) / d, 0.0) / d2 * 0.022;      // the bulb on the inner face
  float round_ = 0.4 + 0.25 * sin(vUv.y * 3.14159);         // and what the shade keeps passing round
  vec2 yarn = vec2(vUv.x * 620.0, vUv.y * 130.0);
  float seen = 1.0 - smoothstep(0.25, 0.7, max(length(fwidth(yarn)), 1e-5));
  float weave = mix(0.5, 0.5 + 0.5 * sin(yarn.x * 6.2832) * sin(yarn.y * 6.2832), seen);
  float slub = bwNoise(vec3(vUv.x * 9.0, vUv.y * 60.0, 3.0)) * 0.6 + bwNoise(vec3(vUv.x * 210.0, vUv.y * 3.0, 5.0)) * 0.8;
  float cloud = bwFbm3(vec3(vUv.x * 14.0, vUv.y * 4.0, 1.0));
  float hem = smoothstep(0.045, 0.035, min(vUv.y, 1.0 - vUv.y));
  float seam = smoothstep(0.0016, 0.0008, abs(vUv.x - 0.31));
  vec3 cloth = vec3(1.0, 0.6, 0.27);
  vec3 colour, v = normalize(cameraPosition - vWorld);
  if (gl_FrontFacing) {
    float glow = (lit * 0.9 + round_ * 0.42) * (1.0 + 0.13 * slub + 0.12 * cloud) * (0.9 + 0.2 * weave);
    // Thick places pass less light and redden what they pass.
    colour = pow(cloth, vec3(1.0 + 0.55 * hem + 0.5 * seam)) * glow * (1.0 - 0.62 * hem) * (1.0 - 0.35 * seam);
    float edge = 1.0 - clamp(dot(n, v), 0.0, 1.0);
    colour *= 1.0 - 0.5 * edge * edge;
  } else colour = vec3(1.0, 0.72, 0.42) * (lit * 2.6 + round_ * 1.3) * (0.92 + 0.12 * weave)
    // The bright inside must not peep past the outline as a row of dots.
    * mix(0.3, 1.0, smoothstep(0.04, 0.3, abs(dot(n, v))));
  // Dimmed filaments burn redder.
  colour *= mix(vec3(1.0, 0.72, 0.5), vec3(1.0), uLevel) * uLevel * 0.56;
  colour += vec3(0.012, 0.016, 0.026);
  gl_FragColor = vec4(colour, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** The shade, its frame and the bulb: the only part of the lamp that changes. */
export function lampShade(level: THREE.IUniform<number>) {
  const group = new THREE.Group(), height = LAMP.top - LAMP.bottom, bulb = new THREE.Vector3(0, LAMP.bulb - LAMP.bottom, 0);
  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, uniforms: { uLevel: level, uBulb: { value: bulb } }, fragmentShader: SHADE_FRAGMENT,
    vertexShader: `varying vec3 vAt; varying vec3 vOut; varying vec2 vUv; varying vec3 vWorld;
void main() { vAt = position; vOut = normal; vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  });
  const cone = new THREE.CylinderGeometry(LAMP.radiusTop, LAMP.radiusBottom, height, 128, 12, true); cone.translate(0, height / 2, 0);
  const shade = new THREE.Mesh(cone, material); shade.name = 'sleep-shade'; group.add(shade);
  const hot = new THREE.ShaderMaterial({
    uniforms: { uLevel: level }, vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uLevel; void main() { gl_FragColor = vec4(mix(vec3(1.0, 0.45, 0.16), vec3(1.0, 0.78, 0.5), uLevel) * uLevel * 3.6, 1.0);
#include <tonemapping_fragment>
#include <colorspace_fragment>
}`,
  });
  const globe = new THREE.Mesh(new THREE.SphereGeometry(.028, 24, 16), hot); globe.position.copy(bulb); group.add(globe);
  const wire = new THREE.MeshBasicMaterial({ color: '#241a10' });
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI * 2 / 3 + .4, spoke = new THREE.Mesh(new THREE.CylinderGeometry(.0016, .0016, LAMP.radiusTop, 6), wire);
    spoke.rotation.set(0, -a, Math.PI / 2); spoke.position.set(Math.cos(a) * LAMP.radiusTop / 2, height - .012, Math.sin(a) * LAMP.radiusTop / 2); group.add(spoke);
  }
  return { group, shade };
}

const STEAM_FRAGMENT = /* glsl */ `
${GLSL_NOISE}
uniform float uTime;
uniform float uLevel;
varying vec2 vUv;
void main() {
  float y = vUv.y, t = uTime;
  // A few thin ribbons lift off the tea, lean on the draught and curl apart.
  float lean = 0.10 * sin(t * 0.37) * y + 0.05 * sin(t * 0.83 + 1.7) * y * y;
  float body = 0.0;
  for (int i = 0; i < 3; i++) {
    float k = float(i), rise = y * (2.2 + k * 0.35) - t * (0.36 + 0.05 * k);
    float curl = (bwNoise(vec3(rise, k * 7.0, t * 0.11)) * 0.32 + bwNoise(vec3(rise * 2.3, k * 3.0 + 9.0, t * 0.19)) * 0.12) * smoothstep(0.02, 0.6, y);
    float x = (vUv.x - 0.5) * 2.0 - lean * 2.0 - curl * 1.35 - (k - 1.0) * 0.12;
    float wide = 0.035 + 0.2 * y;
    float ribbon = exp(-x * x / (wide * wide));
    float torn = smoothstep(-0.25, 0.55, bwNoise(vec3(x * 2.2, rise * 1.5 + k, t * 0.16 + k * 5.0)) + 0.18);
    body += ribbon * torn * (0.55 - 0.1 * k);
  }
  body *= smoothstep(0.0, 0.07, y) * (1.0 - smoothstep(0.35, 0.98, y)) * smoothstep(0.5, 0.34, abs(vUv.x - 0.5));
  vec3 light = mix(vec3(0.12, 0.16, 0.25), vec3(1.0, 0.62, 0.32) * 1.05, clamp(uLevel, 0.0, 1.0));
  gl_FragColor = vec4(light * 2.07, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor *= clamp(body * 0.3, 0.0, 1.0);
}
`;

/** Steam over the cup, facing the seat. */
export function steam(time: THREE.IUniform<number>, level: THREE.IUniform<number>) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(.2, .34), new THREE.ShaderMaterial({
    uniforms: { uTime: time, uLevel: level }, transparent: true, depthWrite: false, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', fragmentShader: STEAM_FRAGMENT,
  }));
  mesh.name = 'sleep-steam'; mesh.renderOrder = 12; mesh.raycast = () => {};
  mesh.position.set(CUP.x, TOP + .07 + .17, CUP.z);
  return mesh;
}
