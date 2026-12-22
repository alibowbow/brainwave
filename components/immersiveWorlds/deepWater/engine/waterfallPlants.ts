import * as THREE from 'three';
import { noise3, seeded } from '../../shared/render/noise';
import { KEEP_DISTANCE } from './waterfallRock';
import { LAYERS, type Crowd } from './waterfallStill';
import { groundHeight, LIP, type GorgeWall } from './waterfallTerrain';

/*
 * Everything green in the gorge. Leaves, fronds, creepers and grass are first
 * modelled as real blades and rendered once into an atlas (colour with
 * coverage, then normals), and thousands of small cards carry them onto the
 * rim, the ledges and the banks in one draw call. Cards are lit with the
 * rounded normal of the plant they belong to, so a crown reads as a volume and
 * not as crossed boards. Ferns within arm's reach are modelled in full.
 */

const CELL = { shrub: 0, vine: 1, fern: 2, grass: 3 } as const;
const ATLAS = 1024;
/** Where the viewer sits; looking around turns the head but never moves the seat far. */
const SEAT = new THREE.Vector3(0, 2.1, 8.5);

/** Collects folded blades: two strips either side of a raised midrib. */
class Blades {
  position: number[] = []; normal: number[] = []; color: number[] = []; bend: number[] = []; index: number[] = [];
  private p = new THREE.Vector3(); private n = new THREE.Vector3(); private side = new THREE.Vector3(); private up = new THREE.Vector3();

  /** `droop` bends the blade down along its length; `shape` puts its widest point (0 base .. 1 tip). */
  blade(base: THREE.Vector3, direction: THREE.Vector3, facing: THREE.Vector3, length: number, width: number, droop: number, color: THREE.Color, steps = 4, bend = 0, shape = .8) {
    const d = direction.clone().normalize(), side = this.side.crossVectors(d, facing).normalize().clone(), up = this.up.crossVectors(side, d).normalize().clone();
    const start = this.position.length / 3;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, half = Math.max(.02, Math.sin(Math.PI * Math.pow(t, shape))) * width * .5;
      const fall = droop * length * t * t;
      for (let j = -1; j <= 1; j++) {
        this.p.copy(base).addScaledVector(d, length * t).addScaledVector(side, half * j).addScaledVector(up, (j ? -half * .3 : half * .12) + Math.sin(t * Math.PI) * length * .07);
        this.p.y -= fall;
        this.position.push(this.p.x, this.p.y, this.p.z);
        this.n.copy(up).addScaledVector(side, j * .45).addScaledVector(d, droop * t).normalize();
        this.normal.push(this.n.x, this.n.y, this.n.z);
        const gain = (j ? 1 : 1.22) * (.72 + .36 * t) * (bend ? .45 + .55 * Math.min(1, bend * 2.2) : 1);
        this.color.push(color.r * gain, color.g * gain, color.b * gain);
        this.bend.push(bend * (.6 + .4 * t));
      }
    }
    for (let i = 0; i < steps; i++) for (let j = 0; j < 2; j++) { const a = start + i * 3 + j; this.index.push(a, a + 1, a + 3, a + 1, a + 4, a + 3); }
  }

  /** A stem as a thin flat ribbon turned toward `facing`. */
  stem(points: THREE.Vector3[], radius: number, facing: THREE.Vector3, color: THREE.Color, bend = 0) {
    const start = this.position.length / 3;
    points.forEach((point, i) => {
      const next = points[Math.min(points.length - 1, i + 1)], previous = points[Math.max(0, i - 1)], t = i / (points.length - 1);
      this.side.subVectors(next, previous).cross(facing).normalize();
      for (const j of [-1, 1]) {
        this.p.copy(point).addScaledVector(this.side, j * radius * (1 - .7 * t));
        this.position.push(this.p.x, this.p.y, this.p.z); this.normal.push(facing.x, facing.y, facing.z); this.color.push(color.r, color.g, color.b); this.bend.push(bend * t);
      }
      if (i) { const a = start + i * 2; this.index.push(a - 2, a - 1, a, a - 1, a + 1, a); }
    });
  }

  geometry() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    geometry.setAttribute('aBend', new THREE.Float32BufferAttribute(this.bend, 1));
    geometry.setIndex(this.index);
    return geometry;
  }
}

const leafColor = (random: () => number, warm: number, light: number) => new THREE.Color().setHSL(.245 + random() * .06 - warm * .06, .44 + random() * .2, light * (.72 + random() * .6), THREE.SRGBColorSpace);

/** A frond with paired, tapering leaflets along an arching rib. */
function frond(blades: Blades, base: THREE.Vector3, heading: THREE.Vector3, facing: THREE.Vector3, length: number, lift: number, light: number, random: () => number, steps: number, detail: number) {
  const across = new THREE.Vector3().crossVectors(heading, new THREE.Vector3(0, 1, 0)).normalize(), points: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push(base.clone().addScaledVector(heading, length * (t - .12 * t * t)).add(new THREE.Vector3(0, length * (lift * t - (lift * .62 + .5) * t * t), 0)));
  }
  const tone = leafColor(random, .1, light);
  blades.stem(points, length * .011, facing, new THREE.Color(.10, .085, .03), .8);
  for (let i = 2; i <= steps; i++) {
    const t = i / steps, reach = length * (.30 * Math.pow(Math.sin(Math.PI * Math.pow(t, .72)), .8) + .015);
    const along = points[i].clone().sub(points[i - 1]).normalize();
    for (const sign of [-1, 1]) {
      const direction = across.clone().multiplyScalar(sign).addScaledVector(along, .42 + .5 * t);
      const color = tone.clone().multiplyScalar(.85 + random() * .35);
      blades.blade(points[i], direction, facing, reach * (.92 + random() * .16), Math.min(reach * .26, length / steps * 1.05), .16, color, detail, t, .62);
    }
  }
}

function atlasGeometry() {
  const random = seeded(7717), view = new THREE.Vector3(0, 0, 1), blades = new Blades();
  const cell = (index: number, x: number, y: number, z = 0) => new THREE.Vector3((index % 2) * 2 - 1 + x, (index >> 1) * 2 - 1 + y, z);
  // Broadleaf spray: twigs of uneven reach, so its outline is ragged with sky
  // between the tips instead of a disc; nearer leaves are brighter.
  const twigs = Array.from({ length: 11 }, (_, i) => ({ angle: (i + (random() - .5) * .8) / 11 * 6.283, reach: .46 + random() * .38 }));
  for (let i = 0; i < 460; i++) {
    const twig = twigs[i % twigs.length], along = Math.pow(random(), .7) * twig.reach, off = (random() - .5) * (.40 - .30 * along / twig.reach), z = -.5 + i / 460;
    const dx = Math.cos(twig.angle), dy = Math.sin(twig.angle);
    const at = cell(CELL.shrub, dx * along - dy * off, dy * along + dx * off, z);
    const direction = new THREE.Vector3(dx + (random() - .5) * 1.5, dy + (random() - .5) * 1.5 + .15, 0);
    const facing = new THREE.Vector3((random() - .5) * 1.3, .35 + random() * .5, 1);
    const size = .095 + random() * .075;
    blades.blade(at, direction, facing, size, size * .58, .12, leafColor(random, random() < .1 ? 1 : 0, 0.25 * (.42 + .75 * (z + .5))), 4, 0, .74);
  }
  // Creepers: strands of uneven length hanging from the top edge.
  for (let s = 0; s < 13; s++) {
    const x0 = -.78 + s / 12 * 1.56 + (random() - .5) * .08, length = 1.0 + random() * .85, points: THREE.Vector3[] = [], z = (random() - .5) * .6;
    for (let i = 0; i <= 20; i++) { const t = i / 20; points.push(cell(CELL.vine, x0 + Math.sin(t * 5 + s) * .05, .97 - t * length, z)); }
    blades.stem(points, .008, view, new THREE.Color(.07, .06, .025));
    const leaves = Math.round(length * 26);
    for (let i = 0; i < leaves; i++) {
      const t = (i + random() * .6) / leaves, at = points[Math.min(19, Math.floor(t * 20))].clone().lerp(points[Math.min(20, Math.floor(t * 20) + 1)], t * 20 % 1);
      const size = (.075 + random() * .06) * (1.1 - .55 * t);
      blades.blade(at, new THREE.Vector3((i % 2 ? 1 : -1) * (.6 + random() * .5), -.55 - random() * .5, .2), new THREE.Vector3((random() - .5) * .9, .5, 1), size, size * .82, .1, leafColor(random, 0, 0.24 * (.6 + .6 * (z + .5) + .2 * random())), 3, 0, .62);
    }
  }
  // Fern: fronds arch out of one crown.
  for (let i = 0; i < 15; i++) {
    const side = (i / 14 - .5) * 2, z = (random() - .5) * .5, heading = new THREE.Vector3(side * .95 + (random() - .5) * .16, .02, z * .5).normalize();
    frond(blades, cell(CELL.fern, side * .03, -.92, z), heading, new THREE.Vector3(0, .55, 1).normalize(), .82 + random() * .28, 1.95 - Math.abs(side) * .95 + random() * .2, 0.27 * (.62 + .5 * (z + .5)), random, 22, 2);
  }
  // Grass and sedge.
  for (let i = 0; i < 120; i++) {
    const side = (random() - .5) * 2, z = random() - .5, length = .9 + random() * .85;
    blades.blade(cell(CELL.grass, side * .28, -.98, z), new THREE.Vector3(side * .55 + (random() - .5) * .35, 1, 0), new THREE.Vector3((random() - .5) * .8, .2, 1), length, .035 + random() * .022, .28 * Math.abs(side) + random() * .2, leafColor(random, random() * .6, 0.25 * (.5 + .7 * (z + .5))), 6, 0, .5);
  }
  return blades.geometry();
}

export interface PlantMaps { color: THREE.Texture; normal: THREE.Texture; draw(renderer: THREE.WebGLRenderer): void; dispose(): void }

/** Renders the modelled plants into the card atlas; mipmaps keep distant crowns soft. */
export function createPlantMaps(): PlantMaps {
  const make = () => new THREE.WebGLRenderTarget(ATLAS, ATLAS, {
    samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.NoColorSpace,
  });
  const color = make(), normal = make();
  return {
    color: color.texture, normal: normal.texture,
    draw(renderer) {
      const geometry = atlasGeometry(), camera = new THREE.OrthographicCamera(-2, 2, 2, -2, -4, 4), scene = new THREE.Scene();
      const shader = (body: string) => new THREE.ShaderMaterial({
        side: THREE.DoubleSide, vertexColors: true, toneMapped: false,
        vertexShader: 'varying vec3 vN,vC;void main(){vN=normal;vC=color;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader: `varying vec3 vN,vC;void main(){vec3 n=normalize(vN);if(n.z<0.)n=-n;${body}}`,
      });
      const passes: [THREE.WebGLRenderTarget, THREE.ShaderMaterial, THREE.Color][] = [
        [color, shader('gl_FragColor=vec4(sqrt(max(vC*(.62+.5*n.z),0.)),1.);'), new THREE.Color(.27, .36, .13)],
        [normal, shader('gl_FragColor=vec4(n*.5+.5,1.);'), new THREE.Color(.5, .5, 1)],
      ];
      const mesh = new THREE.Mesh(geometry); mesh.frustumCulled = false; scene.add(mesh);
      const target = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), autoClear = renderer.autoClear;
      try {
        renderer.autoClear = true;
        for (const [into, material, background] of passes) {
          // The background keeps a leaf colour under zero coverage, so filtered edges never darken.
          renderer.setClearColor(background, 0); mesh.material = material;
          renderer.setRenderTarget(into); renderer.clear(); renderer.render(scene, camera);
          material.dispose();
        }
      } finally { renderer.setRenderTarget(target); renderer.setClearColor(clear, alpha); renderer.autoClear = autoClear; geometry.dispose(); }
    },
    dispose() { color.dispose(); normal.dispose(); },
  };
}

interface Card { at: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3; size: [number, number]; cell: number; outward: THREE.Vector3; shade: number; warm: number; sway: number }

const WIND_GLSL = /* glsl */ `
attribute vec4 aCard;    // atlas cell, wind response, shade, -
attribute vec3 aOutward;
uniform float uWindTime;
varying vec2 vCardUv;
vec3 plantWind(vec3 world, float reach) {
  float gust = 0.6 + 0.4 * sin(uWindTime * 0.23 + world.x * 0.09);
  float phase = dot(world, vec3(0.31, 0.17, 0.23));
  return vec3(sin(uWindTime * 0.62 + phase) + 0.35 * sin(uWindTime * 1.45 + phase * 2.7), 0.25 * cos(uWindTime * 0.8 + phase * 1.6), 0.7 * cos(uWindTime * 0.54 + phase * 1.3)) * gust * reach;
}
`;
const WIND_VERTEX = /* glsl */ `
vec2 cardCell = vec2(mod(aCard.x, 2.0), floor(aCard.x * 0.5));
vCardUv = (cardCell + uv) * 0.5;
`;

/** Plants for the whole gorge, one instanced draw for each eye that sees them. */
export function createPlants(wall: GorgeWall, maps: PlantMaps, time: { value: number }, toSun: THREE.Vector3) {
  const random = seeded(324912), cards: Card[] = [], up = new THREE.Vector3(0, 1, 0);
  const range = (a: number, b: number) => a + random() * (b - a);
  const face = (normal: THREE.Vector3, turn: number) => normal.clone().applyAxisAngle(up, turn);
  /** Two or three upright cards crossed about one stem. */
  function clump(at: THREE.Vector3, normal: THREE.Vector3, width: number, height: number, cell: number, shade: number, count = 2, sway = .02) {
    const start = random() * 3.1, level = normal.y > .5 ? new THREE.Vector3(0, 0, 1) : normal;
    for (let i = 0; i < count; i++) {
      const n = face(level, start + i * Math.PI / count);
      const right = new THREE.Vector3().crossVectors(up, n).normalize();
      cards.push({ at: at.clone().addScaledVector(up, height * .47), right, up: up.clone().addScaledVector(normal, .18).normalize(), size: [width, height], cell, outward: normal.clone().multiplyScalar(.7).add(up).normalize(), shade: shade * range(.82, 1.12), warm: random(), sway });
    }
  }
  /** A crown: cards over an uneven ellipsoid, darker beneath and within. */
  function crown(centre: THREE.Vector3, radius: THREE.Vector3, count: number, card: number, warm: number) {
    for (let i = 0; i < count; i++) {
      const y = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - y * y), a = i * 2.39996 + random() * .5;
      const outward = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
      const reach = (.62 + .38 * Math.sqrt(random())) * (1 + noise3(outward.x * 1.7 + centre.x, outward.y * 1.7, outward.z * 1.7 + centre.z) * .34);
      const at = centre.clone().add(outward.clone().multiply(radius).multiplyScalar(reach));
      // Sprays lean toward the seat: one seen edge-on at the skyline would read as a floating plate.
      const n = SEAT.clone().sub(at).normalize().addScaledVector(outward, .42).add(new THREE.Vector3(range(-.3, .3), range(-.3, .3), range(-.3, .3))).normalize();
      const right = new THREE.Vector3().crossVectors(up, n).normalize().applyAxisAngle(n, random() * 6.283), size = card * range(.75, 1.25);
      cards.push({ at, right, up: new THREE.Vector3().crossVectors(n, right), size: [size, size], cell: CELL.shrub, outward: outward.clone().addScaledVector(up, .25).normalize(), shade: (.5 + .5 * THREE.MathUtils.smoothstep(y + reach * .35, -.9, .95)) * range(.85, 1.12), warm: warm + random() * .25, sway: .05 });
    }
  }
  /** A low bush: a small dome of sprays resting on the ground. */
  const bush = (at: THREE.Vector3, width: number, height: number, count = 9) => crown(at.clone().addScaledVector(up, height * .40), new THREE.Vector3(width * .42, height * .42, width * .42), count, Math.min(width, height) * .74, random() * .4);

  const trunks: { base: THREE.Vector3; top: THREE.Vector3; radius: number }[] = [];
  let sinceTree = 0;
  wall.rim.forEach((edge, i) => {
    const near = edge.depth - LIP.half;
    if (near < .5) return;
    const back = (distance: number, lift: number) => edge.position.clone().addScaledVector(edge.normal, -distance).addScaledVector(up, lift);
    // Undergrowth spills over the edge; creepers hang from it.
    if (random() < .7) bush(back(.1, -.35), range(1.3, 2.2), range(1.0, 1.9));
    else clump(back(.1, -.25), edge.normal, range(1.3, 2.2), range(1.0, 1.9), CELL.fern, .95, 2, .03);
    if (i % 2) bush(back(1.1, .45), range(1.6, 2.6), range(1.5, 2.5), 11);
    if (random() < .42) {
      const width = range(1.1, 2.3), length = range(2.0, 4.9);
      cards.push({ at: back(-.32, .1 - length / 2), right: new THREE.Vector3().crossVectors(up, edge.normal).normalize(), up: up.clone(), size: [width, length], cell: CELL.vine, outward: edge.normal.clone().addScaledVector(up, .5).normalize(), shade: range(.75, 1.05), warm: random() * .5, sway: -.05 });
    }
    // The forest itself stands a step behind.
    if (--sinceTree > 0) return;
    sinceTree = 2 + Math.floor(random() * 3);
    const height = range(4.6, 8.6), base = back(range(1.2, 4.2), .4), lean = edge.normal.clone().multiplyScalar(range(.2, 1.1));
    const top = base.clone().addScaledVector(up, height).add(lean);
    trunks.push({ base, top, radius: height * .022 });
    const spread = height * range(.3, .42), warm = random() * .7;
    crown(top.clone().addScaledVector(up, -height * .16), new THREE.Vector3(spread, height * .3, spread), 120, 1.15, warm);
    crown(top.clone().add(new THREE.Vector3(range(-1, 1) * spread * .8, -height * .36, range(-.4, 1) * spread * .7)), new THREE.Vector3(spread * .66, height * .19, spread * .66), 52, 1.05, warm);
  });
  // A second, taller row closes the skyline.
  for (let i = 3; i < wall.rim.length; i += 5) {
    const edge = wall.rim[i];
    if (edge.depth < LIP.half + 2.5) continue;
    const height = range(7, 10.5), base = edge.position.clone().addScaledVector(edge.normal, -range(5, 8)).addScaledVector(up, 1.2);
    crown(base.clone().addScaledVector(up, height * .72), new THREE.Vector3(height * .34, height * .36, height * .34), 96, 1.6, random() * .5);
    trunks.push({ base, top: base.clone().addScaledVector(up, height * .8), radius: height * .022 });
  }
  // Ledges hold ferns, sedge and small shrubs where soil collects.
  for (const ledge of wall.ledges) {
    const away = ledge.position.distanceTo(new THREE.Vector3(LIP.x, ledge.position.y, -24.5));
    if (away < 3.7 || random() > .85) continue;
    const pick = random(), size = Math.min(1.7, .5 + ledge.depth * .85) * range(.75, 1.25);
    if (pick >= .4 && pick < .7) bush(ledge.position, size * 1.2, size, 7);
    else clump(ledge.position, ledge.normal, size * 1.35, size, pick < .4 ? CELL.fern : CELL.grass, range(.7, 1), 2);
    if (ledge.depth > .55 && random() < .3) { const length = range(1.0, 2.6); cards.push({ at: ledge.position.clone().addScaledVector(ledge.normal, .16).addScaledVector(up, -length / 2 + .1), right: new THREE.Vector3().crossVectors(up, ledge.normal).normalize(), up: up.clone(), size: [range(.7, 1.5), length], cell: CELL.vine, outward: ledge.normal.clone().addScaledVector(up, .4).normalize(), shade: range(.65, .95), warm: random() * .4, sway: -.03 }); }
  }
  // Banks: denser away from the wash, never across the viewer's seat.
  for (let i = 0; i < 2600; i++) {
    const x = range(-14.5, 15), z = range(-24, 8), y = groundHeight(x, z);
    if (y < .3 || Math.hypot(x, z - 8.4) < 4.4 || random() > THREE.MathUtils.smoothstep(y, .25, 1.2) * .62) continue;
    const pick = random(), size = pick < .45 ? range(.7, 1.45) : pick < .75 ? range(.5, 1.0) : range(.8, 1.7);
    const at = new THREE.Vector3(x, y - .06, z);
    if (pick >= .75) bush(at, size * 1.35, size, 10);
    else clump(at, up, size * 1.3, size, pick < .45 ? CELL.fern : CELL.grass, range(.72, 1.02), 3);
  }

  const material = new THREE.MeshStandardMaterial({ roughness: .72, metalness: 0, side: THREE.DoubleSide, alphaTest: .42 });
  material.alphaToCoverage = true;
  const matrix = new THREE.Matrix4(), tint = new THREE.Color(), z = new THREE.Vector3();
  /** Cards as one instanced mesh; `arrange` thins and orders them for an eye. */
  function crowd(name: string, layer: number) {
    const geometry = new THREE.PlaneGeometry(1, 1, 1, 2), data = new THREE.InstancedBufferAttribute(new Float32Array(cards.length * 4), 4), outward = new THREE.InstancedBufferAttribute(new Float32Array(cards.length * 3), 3);
    geometry.setAttribute('aCard', data); geometry.setAttribute('aOutward', outward);
    const mesh = new THREE.InstancedMesh(geometry, material, cards.length);
    mesh.name = name; mesh.layers.set(layer); mesh.frustumCulled = false; mesh.raycast = () => {};
    const fill = (order: Card[]) => {
      order.forEach((card, i) => {
        z.crossVectors(card.right, card.up);
        matrix.makeBasis(card.right.clone().multiplyScalar(card.size[0]), card.up.clone().multiplyScalar(card.size[1]), z).setPosition(card.at);
        mesh.setMatrixAt(i, matrix);
        tint.setRGB(1 + card.warm * .55, 1.04 + card.warm * .12, .86 - card.warm * .22).multiplyScalar(1.12);
        mesh.setColorAt(i, tint);
        data.setXYZW(i, card.cell, card.sway, card.shade, 0); outward.setXYZ(i, card.outward.x, card.outward.y, card.outward.z);
      });
      mesh.count = order.length;
      for (const attribute of [mesh.instanceMatrix, mesh.instanceColor!, data, outward]) attribute.needsUpdate = true;
    };
    fill(cards);
    const arrange: Crowd['arrange'] = (eye, sees) => {
      // Nearest first, so a leaf behind another is never shaded. The wind moves a card less than its margin.
      const near = new Map(cards.filter(card => sees(card.at, Math.hypot(card.size[0], card.size[1]) / 2 + .15)).map(card => [card, card.at.distanceToSquared(eye)]));
      fill([...near.keys()].sort((a, b) => near.get(a)! - near.get(b)!));
    };
    return { mesh, arrange };
  }
  const uniforms = { uWindTime: time, tPlant: { value: maps.color }, tPlantNormal: { value: maps.normal }, uPlantSun: { value: toSun.clone() } };
  const wind = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${WIND_GLSL}`);
  };
  // Coverage shrinks as alpha is averaged down the mip chain; restore it.
  const coverage = 'vec4 leaf = texture2D(tPlant, vCardUv); { vec2 texels = vCardUv * float(textureSize(tPlant, 0).x); float level = max(0.0, 0.5 * log2(max(dot(dFdx(texels), dFdx(texels)), dot(dFdy(texels), dFdy(texels))))); leaf.a *= 1.0 + level * 0.28; }';
  material.onBeforeCompile = shader => {
    wind(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOutward, vRight, vUp; varying float vShade;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
${WIND_VERTEX}
vOutward = aOutward; vRight = normalize(instanceMatrix[0].xyz); vUp = normalize(instanceMatrix[1].xyz); vShade = aCard.z;`)
      .replace('#include <project_vertex>', `
vec4 plantWorld = instanceMatrix * vec4(transformed, 1.0);
plantWorld.xyz += plantWind(plantWorld.xyz, abs(aCard.y) * (aCard.y > 0.0 ? uv.y : 1.0 - uv.y));
vec4 mvPosition = viewMatrix * modelMatrix * plantWorld;
gl_Position = projectionMatrix * mvPosition;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tPlant, tPlantNormal; uniform vec3 uPlantSun; varying vec2 vCardUv; varying vec3 vOutward, vRight, vUp; varying float vShade;')
      .replace('#include <map_fragment>', `${coverage}\ndiffuseColor = vec4(diffuseColor.rgb * leaf.rgb * leaf.rgb, leaf.a);`)
      .replace('#include <normal_fragment_maps>', `{
  vec3 leafN = texture2D(tPlantNormal, vCardUv).xyz * 2.0 - 1.0;
  vec3 plantN = normalize(vOutward * 1.15 + (vRight * leafN.x + vUp * leafN.y) * 0.75 + uPlantSun * 0.22);
  normal = normalize((viewMatrix * vec4(plantN, 0.0)).xyz);
}`)
      .replace('#include <aomap_fragment>', `reflectedLight.indirectDiffuse *= vShade * vShade;
reflectedLight.directDiffuse *= vShade;
// Thin leaves pass sunlight on: yellow-green, strongest looking toward the light.
reflectedLight.directDiffuse += reflectedLight.directDiffuse * vec3(0.55, 0.5, 0.1) * (1.0 - leaf.b);`);
  };
  material.customProgramCacheKey = () => 'gorge-plants-v2';
  const view = crowd('gorge-plants', LAYERS.view), mirror = crowd('mirrored-plants', LAYERS.mirror), shadow = crowd('plant-shadows', LAYERS.shadow);
  view.mesh.receiveShadow = mirror.mesh.receiveShadow = shadow.mesh.castShadow = true;
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide, alphaTest: .42 });
  depth.onBeforeCompile = shader => {
    wind(shader);
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${WIND_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tPlant; varying vec2 vCardUv;')
      .replace('#include <map_fragment>', 'diffuseColor.a = texture2D(tPlant, vCardUv).a;');
  };
  depth.customProgramCacheKey = () => 'gorge-plants-depth-v1';
  shadow.mesh.customDepthMaterial = depth;

  // Trunks: plain tapered posts, seen only between crowns.
  const bark = new THREE.MeshStandardMaterial({ color: '#332d24', roughness: .95 });
  bark.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBarkWorld;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvBarkWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBarkWorld;')
      .replace('#include <dithering_fragment>', KEEP_DISTANCE('vBarkWorld'));
  };
  bark.customProgramCacheKey = () => 'gorge-bark-v1';
  const wood = new THREE.InstancedMesh(new THREE.CylinderGeometry(.55, 1, 1, 7, 1), bark, trunks.length);
  trunks.forEach(({ base, top, radius }, i) => {
    const axis = top.clone().sub(base), length = axis.length();
    wood.setMatrixAt(i, matrix.compose(base.clone().lerp(top, .5), new THREE.Quaternion().setFromUnitVectors(up, axis.normalize()), new THREE.Vector3(radius, length, radius)));
  });
  wood.castShadow = true; wood.name = 'rim-trunks'; wood.frustumCulled = false; wood.raycast = () => {};
  const group = new THREE.Group(); group.add(view.mesh, mirror.mesh, shadow.mesh, wood);
  return {
    group, trunks: wood, view, mirror,
    /** The crowd that only casts the shadow is not needed once it is drawn. */
    dropShadow() { shadow.mesh.removeFromParent(); shadow.mesh.geometry.dispose(); shadow.mesh.dispose(); },
    dispose() { depth.dispose(); },
  };
}

/** Ferns modelled leaflet by leaflet, for the ones within a few steps of the viewer. */
export function createNearFerns(places: { at: [number, number, number]; size: number; lean?: [number, number] }[], time: { value: number }) {
  const random = seeded(40117), blades = new Blades();
  for (const { at, size, lean = [0, 0] } of places) {
    const base = new THREE.Vector3(...at), fronds = 9 + Math.floor(random() * 4), start = random() * 6.283;
    for (let i = 0; i < fronds; i++) {
      const a = start + i / fronds * 6.283 + (random() - .5) * .35;
      const heading = new THREE.Vector3(Math.cos(a) + lean[0], 0, Math.sin(a) + lean[1]).normalize();
      const facing = new THREE.Vector3(heading.x * -.35, 1, heading.z * -.35).normalize();
      frond(blades, base.clone().addScaledVector(heading, size * .03), heading, facing, size * (.78 + random() * .42), .72 + random() * .5, .205 * (.8 + random() * .45), random, 24, 3);
    }
  }
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: .68 });
  material.onBeforeCompile = shader => {
    shader.uniforms.uWindTime = time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aBend; uniform float uWindTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
float fernPhase = dot(position, vec3(1.3, 0.7, 1.1));
transformed += vec3(sin(uWindTime * 0.62 + fernPhase) + 0.3 * sin(uWindTime * 1.7 + fernPhase * 2.3), 0.4 * cos(uWindTime * 0.8 + fernPhase * 1.4), 0.7 * cos(uWindTime * 0.55 + fernPhase)) * 0.016 * aBend;`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `reflectedLight.indirectDiffuse *= 0.85;
// Light through the blade, seen from its shaded side.
reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.20, 0.22, 0.04);`);
  };
  material.customProgramCacheKey = () => 'gorge-near-ferns-v1';
  const mesh = new THREE.Mesh(blades.geometry(), material);
  mesh.name = 'near-ferns'; mesh.castShadow = mesh.receiveShadow = true; mesh.raycast = () => {};
  return mesh;
}
