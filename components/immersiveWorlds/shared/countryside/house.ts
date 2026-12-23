import * as THREE from 'three';
import { buildRoof } from './koreanRoof';

/*
 * Korean farmhouses out of boxes, bars and one real hip-and-gable roof, all
 * gathered into a single batch. Vertex colours carry the material: negative
 * red marks tiles (green and blue then hold the place on the slope), red
 * above one the paper of a lit window, anything else timber, plaster, stone.
 */

export const BUILT = /* glsl */ `
  vec3 tiled(vec2 slope, vec3 p, vec3 n, vec3 v, vec4 grain, float moon, vec3 lamps) {
    // Rounded cover tiles over sunken pans, each course lapped on the next.
    vec2 at = slope/vec2(.275,.315);
    float seen = 1.-smoothstep(.34,.9,max(fwidth(at.x),fwidth(at.y))), across = fract(at.x)-.5;
    float row = floor(at.x), course = at.y+.4*fract(sin(row*12.9898)*43.758), lap = fract(course);
    float cover = 1.-smoothstep(.22,.30,abs(across)), bend = across/.27*cover - sin(across*6.2831853)*(1.-cover)*.6;
    // Which way the rows run: along the eave of the slope this tile lies on.
    vec3 along = unit(cross(vec3(0.,1.,0.),n)+vec3(1e-4));
    n = unit(n + along*bend*.95*seen + vec3(0.,.35,0.)*smoothstep(.86,1.,lap)*seen);
    float own = fract(sin(dot(vec2(row,floor(course)),vec2(12.9898,78.233)))*43758.5453);
    vec3 clay = vec3(.066,.076,.086)*mix(1.,mix(.5,1.15,cover)*(1.-.5*smoothstep(.0,.13,.13-lap)),seen)*(.72+.55*own*seen);
    clay = mix(clay,vec3(.078,.083,.058),.6*smoothstep(.56,.74,grain.g*.6+grain.r*.4));
    vec3 shown = clay*(uMoonLight*moon*max(dot(n,uMoonWay),0.) + skyOn(n)*1.25 + lamps);
    float glance = max(dot(n,unit(uMoonWay+v)),0.); glance *= glance; glance *= glance; glance *= glance; glance *= glance;
    shown += uMoonLight*moon*glance*.34*mix(.6,1.,cover);
    return shown;
  }
  vec3 roughened(vec3 n, vec4 fine) { return unit(n + vec3(fine.r-.5,(fine.b-.5)*.6,0.)*.34); }
  vec3 built(vec3 c, vec3 p, vec3 n, vec3 v, vec4 grain, vec4 fine, float moon, float roofed, vec3 lamps) {
    // Timber, plaster and stone; the grain runs with the longer side.
    float rough = .62+.5*grain.r+.42*fine.g-.12;
    vec3 stuff = c*rough;
    // Under the eaves only a little of the sky is left.
    vec3 shown = stuff*(uMoonLight*moon*max(dot(n,uMoonWay),0.) + skyOn(n)*mix(1.1,.55,roofed) + lamps);
    shown += stuff*vec3(1.2,.46,.11)*.30*roofed*sat(.7-n.y*.5);
    float edge = 1.-max(dot(n,v),0.); edge *= edge;
    shown += uMoonLight*moon*edge*edge*.05*max(dot(n,uMoonWay)+.3,0.);
    return shown;
  }
  vec3 papered(vec3 c, vec2 place, vec4 grain, vec4 fine) {
    // Mulberry paper lit from a lamp somewhere low inside the room.
    float room = exp(-1.6*sq(place.x)-1.1*sq(place.y+.35));
    float fibre = .86+.17*fine.r+.12*grain.g;
    vec3 shown = c*(.30+.86*room)*fibre;
    shown *= mix(vec3(1.),vec3(1.,.86,.66),smoothstep(.2,-.9,place.y)*.5);
    return shown;
  }
`;
export const BUILT_VERTEX = /* glsl */ `
  attribute vec2 place;
  varying vec2 vPlace;
  varying vec3 vNormal;
  varying vec3 vAlbedo;
  varying vec3 vWorld;
  void main() {
    vAlbedo = color;
    vNormal = normal;
    vPlace = place;
    vWorld = position;
    gl_Position = projectionMatrix * viewMatrix * vec4(position,1.);
  }
`;

export type Point = [number, number, number];
export type RGB = [number, number, number];
export const beam: RGB = [0.185, 0.119, 0.092],
  pine: RGB = [0.39, 0.255, 0.16],
  plaster: RGB = [0.81, 0.72, 0.56];
export const tile: RGB = [0.24, 0.31, 0.34],
  coal: RGB = [0.04, 0.044, 0.05],
  stone: RGB = [0.28, 0.27, 0.255];

// Bake repeated building components into a single vertex-coloured batch.
// The ridge ornaments and the power lines both use tapered, faceted sweeps.
export class Joinery {
  points: number[] = [];
  colors: number[] = [];
  normals: number[] = [];
  /** Where on the face of its own box a point lies, for light through paper. */
  places: number[] = [];
  private boxMesh = new THREE.BoxGeometry();
  private round = new THREE.CylinderGeometry(1, 1, 1, 7);
  private matrix = new THREE.Matrix4();
  private rotation = new THREE.Quaternion();
  private unit = new THREE.Vector3(0, 1, 0);
  private v = new THREE.Vector3();
  private scale = new THREE.Vector3();
  private midpoint = new THREE.Vector3();
  private add(geo: THREE.BufferGeometry, c: RGB, tiled = false) {
    this.matrix.compose(this.midpoint, this.rotation, this.scale);
    const index = geo.index!;
    for (let k = 0; k < index.count; k++) {
      const j = index.getX(k);
      const v = this.v.fromBufferAttribute(geo.attributes.position, j).applyMatrix4(this.matrix);
      this.points.push(v.x, v.y, v.z);
      v.fromBufferAttribute(geo.attributes.normal, j).applyQuaternion(this.rotation);
      this.normals.push(v.x, v.y, v.z);
      const at = geo.attributes.uv;
      this.places.push(at ? at.getX(j) * 2 - 1 : 0, at ? at.getY(j) * 2 - 1 : 0);
      // Tile UVs replace the flat albedo in this part of the static batch.
      if (tiled) this.colors.push(-1, geo.attributes.uv.getX(j), geo.attributes.uv.getY(j));
      else this.colors.push(...c);
    }
  }
  box(x: number, y: number, z: number, w: number, h: number, d: number, c: RGB) {
    this.midpoint.set(x, y, z);
    this.scale.set(w, h, d);
    this.rotation.identity();
    this.add(this.boxMesh, c);
  }
  bar(a: Point, b: Point, r: number, c: RGB) {
    const v = this.v.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    this.scale.set(r, v.length(), r);
    this.rotation.setFromUnitVectors(this.unit, v.normalize());
    this.midpoint.set((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5);
    this.add(this.round, c);
  }
  quad(a: Point, b: Point, c: Point, d: Point, color: RGB) {
    const v = this.v.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    v.cross(this.scale.set(c[0] - a[0], c[1] - a[1], c[2] - a[2])).normalize();
    for (const p of [a, b, c, a, c, d]) {
      this.points.push(...p);
      this.colors.push(...color);
      this.normals.push(v.x, v.y, v.z);
      this.places.push(0, 0);
    }
  }
  roof(x: number, z: number, width: number, eaveY: number) {
    const clay = (rgb: RGB) => new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb) });
    const palette = {
      tile: clay(tile), ridge: clay([0.16, 0.22, 0.28]), gable: clay(plaster), soffit: clay(beam),
      rafter: clay(pine), rafterEnd: clay([0.68, 0.54, 0.35]), endTile: clay(coal),
    };
    // Use one continuous hip-and-gable frame. Bake the geometry into the village
    // so rafters, ridge caps and end tiles do not add separate draw calls.
    const { group } = buildRoof({
      halfWidth: width / 2 + 1.06, halfDepth: 3.21, hipDepth: 1.94,
      eaveY, ridgeY: eaveY + 1.86, lift: 0.22, flare: 0.036, thickness: 0.24,
      row: 0.275, detail: 0.7,
    }, palette);
    const geometries = new Set<THREE.BufferGeometry>();
    for (const mesh of group.children) {
      if (!(mesh instanceof THREE.Mesh)) continue;
      this.midpoint.copy(mesh.position);
      this.midpoint.x += x;
      this.midpoint.z += z;
      this.rotation.copy(mesh.quaternion);
      this.scale.copy(mesh.scale);
      this.add(mesh.geometry, mesh.material.color.toArray(), mesh.material === palette.tile);
      geometries.add(mesh.geometry);
    }
    for (const geometry of geometries) geometry.dispose();
    for (const material of Object.values(palette)) material.dispose();
  }
  turn(start: number, x: number, z: number, yaw: number) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (let k = start; k < this.points.length; k += 3) {
      const u = this.points[k] - x, v = this.points[k + 2] - z;
      this.points[k] = x + c * u + s * v;
      this.points[k + 2] = z - s * u + c * v;
      const a = this.normals[k], b = this.normals[k + 2];
      this.normals[k] = c * a + s * b;
      this.normals[k + 2] = -s * a + c * b;
    }
  }
  finish() {
    this.boxMesh.dispose();
    this.round.dispose();
    const geo = new THREE.BufferGeometry();
    for (const [name, list] of [
      ['position', this.points],
      ['normal', this.normals],
      ['color', this.colors],
    ] as const)
      geo.setAttribute(name, new THREE.Float32BufferAttribute(list, 3));
    geo.setAttribute('place', new THREE.Float32BufferAttribute(this.places, 2));
    return geo;
  }
}

export function house(m: Joinery, x: number, z: number, width: number, floor: number, rooms: number, awake = true) {
  const top = floor + 2.47;
  m.box(x, floor - 0.25, z, width + 0.78, 0.52, 5.15, stone);
  m.box(x, floor + 1.19, z, width, 2.38, 3.78, plaster);
  m.box(x, floor + 0.05, z + 2.19, width + 0.32, 0.16, 1.27, pine);
  const bay = width / rooms;
  for (let i = 0; i <= rooms; i++) {
    const l = x - width / 2 + i * bay;
    m.box(l, floor + 1.19, z + 2.29, 0.139, 2.51, 0.15, beam);
    m.box(l, floor + 0.16, z + 2.29, 0.22, 0.31, 0.22, stone);
    if (i === rooms) break;
    const u = l + bay * 0.5,
      glass = z + 1.96;
    m.box(u, floor + 1.18, glass - 0.041, bay * 0.93, 2.22, 0.08, beam);
    m.box(
      u,
      floor + 1.34,
      glass,
      bay * 0.79,
      1.44,
      0.061,
      i === 1 ? pine : !awake ? [0.42, 0.4, 0.36] : i === rooms - 1 ? [1.30, 0.41, 0.065] : [2.2, 0.764, 0.113]
    );
    for (let j = -3; j <= 3; j++)
      m.box(u + bay * j * 0.102, floor + 1.33, glass + 0.057, j === 0 ? 0.055 : 0.023, 1.54, 0.035, beam);
    for (const j of [0.69, 1.07, 1.86, 1.98]) m.box(u, floor + j, glass + 0.062, bay * 0.84, 0.03, 0.04, pine);
    m.box(u, floor + 2.21, z + 2.28, bay, 0.19, 0.16, beam);
    m.box(u, floor + 2.39, z + 2.52, bay, 0.13, 0.39, pine);
  }
  // Continuous lintel and deep timber ring below the four sloping faces.
  m.box(x, top + 0.056, z, width + 0.24, 0.38, 4.88, beam);
  m.box(x, top + 0.27, z, width + 0.47, 0.21, 5.02, pine);
  for (const side of [-1, 1]) {
    for (const depth of [-1.88, 0, 1.88]) {
      m.box(x + side * width * 0.5, floor + 1.19, z + depth, 0.134, 2.51, 0.16, beam);
    }
  }
  m.roof(x, z, width, top + 0.28);
}
