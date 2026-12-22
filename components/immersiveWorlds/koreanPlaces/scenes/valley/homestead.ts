import * as THREE from 'three';
import { buildRoof } from '../koreanRoof';
import { common, farm, gate, handLight, lamp, lane, output, stream, yard, type Valley } from './land';
import { grove } from './grove';

const woodwork = /* glsl */ `
  ${common}
  varying vec3 vWorld;
  varying vec3 vAlbedo;
  varying vec3 vNormal;
  varying vec2 vPlace;
  void main() {
    vec3 p = vWorld, n = unit(vNormal), v = unit(cameraPosition-p), c = vAlbedo;
    if(!gl_FrontFacing) n = -n;
    // Rounded sides seen edge on must not flip over to their far side.
    n = unit(n - v*min(dot(n,v),0.));
    vec2 flat_ = abs(n.y)>.6 ? p.xz : vec2(p.x+.62*p.z,p.y);
    vec4 grain = texture2D(uField,flat_*vec2(.29,.14)), fine = texture2D(uField,flat_*vec2(1.3,.31)+.2);
    float moon = moonReach(p+n*.05+uMoonWay*.05,.0016);
    vec3 shown;
    if(c.r<0.){
      // Rounded cover tiles over sunken pans, each course lapped on the next.
      vec2 at = c.gb/vec2(.275,.315);
      float seen = 1.-smoothstep(.34,.9,max(fwidth(at.x),fwidth(at.y))), across = fract(at.x)-.5;
      float row = floor(at.x), course = at.y+.4*fract(sin(row*12.9898)*43.758), lap = fract(course);
      float cover = 1.-smoothstep(.22,.30,abs(across)), bend = across/.27*cover - sin(across*6.2831853)*(1.-cover)*.6;
      // Which way the rows run: along the eave of the slope this tile lies on.
      vec3 along = unit(cross(vec3(0.,1.,0.),n)+vec3(1e-4));
      n = unit(n + along*bend*.95*seen + vec3(0.,.35,0.)*smoothstep(.86,1.,lap)*seen);
      float own = fract(sin(dot(vec2(row,floor(course)),vec2(12.9898,78.233)))*43758.5453);
      vec3 clay = vec3(.066,.076,.086)*mix(1.,mix(.5,1.15,cover)*(1.-.5*smoothstep(.0,.13,.13-lap)),seen)*(.72+.55*own*seen);
      clay = mix(clay,vec3(.078,.083,.058),.6*smoothstep(.56,.74,grain.g*.6+grain.r*.4));
      shown = clay*(uMoonLight*moon*max(dot(n,uMoonWay),0.) + skyOn(n)*1.25 + lampsOn(p,n,.05));
      float glance = max(dot(n,unit(uMoonWay+v)),0.); glance *= glance; glance *= glance; glance *= glance; glance *= glance;
      shown += uMoonLight*moon*glance*.34*mix(.6,1.,cover);
    } else if(c.r>1. && distance(p,lantern)<.113) {
      // Through the glass to a flame standing on its wick, wherever one looks from.
      vec3 facing = unit(vec3(v.x,0.,v.z)), q = p + v*dot(lantern-p,facing)/max(dot(v,facing),.1);
      float up = (q.y-.922)/.066, aside = dot(q-lantern,vec3(facing.z,0.,-facing.x)) - .0035*up*sin(4.3*uSeconds+3.*up);
      float wide = .034*sqrt(sat(up))*sat(1.-up), body = smoothstep(1.1,.35,abs(aside)/max(wide,1e-4))*step(0.,up)*step(up,1.);
      float glow = exp(-length(vec2(aside,q.y-.952))*27.), rim = 1.-abs(dot(v,n)); rim *= rim;
      shown = vec3(1.,.40,.085)*(.07+1.15*glow) + mix(vec3(2.6,.80,.13),vec3(7.2,4.1,1.5),body*smoothstep(.02,.3,up))*body;
      shown *= mix(1.,.12,step(up,0.)*smoothstep(.024,.019,abs(aside)));
      shown += uSkyLight*rim*1.6 + vec3(.55,.24,.07)*exp(-sq((abs(aside)-.058)*210.));
    } else if(length(p.xz-lantern.xz)<.125 && p.y>.775 && p.y<1.25) {
      // Tin, rolled and soldered: it shows the sky, the moon and the flame it carries.
      vec2 out_ = p.xz-lantern.xz; float away = max(length(out_),1e-4), flat2 = length(n.xz);
      if(away<.1045) n = unit(vec3(out_.x/away*flat2,n.y,out_.y/away*flat2));
      vec3 r = reflect(-v,n), h = unit(v+uMoonWay);
      vec3 around = mix(vec3(.020,.022,.012),uSkyLight*1.9,smoothstep(-.35,.55,r.y));
      float shine = max(dot(n,h),0.); shine *= shine; shine *= shine; shine *= shine; shine *= shine;
      shown = vec3(.40,.37,.32)*around*(.7+.5*fine.g) + uMoonLight*(.045*max(dot(n,uMoonWay),0.)+.55*shine);
      // Light spilling from the glass onto whatever lies next to it.
      float spill = exp(-abs(p.y-(p.y>.98?1.046:.903))*46.);
      shown += vec3(1.,.41,.10)*spill*(.10+.55*sat(.35-(p.y>.98?1.:-1.)*n.y));
      shown += vec3(.9,.36,.09)*sat(r.y*(p.y>.98?-1.:1.)-.2)*.16*smoothstep(.13,.02,abs(p.y-.97));
    } else if(c.r<1.){
      // Timber, plaster and stone; the grain runs with the longer side.
      float rough = .62+.5*grain.r+.42*fine.g-.12;
      vec3 stuff = c*rough*mix(.72,1.,smoothstep(.15,1.1,p.y));
      n = unit(n + vec3(fine.r-.5,(fine.b-.5)*.6,0.)*.34);
      // The lantern's own foot keeps its light off the post under it.
      float foot = length(p.xz-lantern.xz)<.21 ? .07 : 1.;
      if(foot<1.) moon = .85*smoothstep(.06,.13,length(p.xz-lantern.xz-.055*uMoonWay.xz)+step(.01,.76-p.y));
      // Under the eaves only a little of the sky is left.
      float roofed = smoothstep(6.2,4.6,length((p-vec3(${farm.x.toFixed(2)},0.,-${farm.depth.toFixed(2)})).xz))*step(.7,p.y);
      shown = stuff*(uMoonLight*moon*max(dot(n,uMoonWay),0.) + skyOn(n)*mix(1.1,.55,roofed) + lampOn(0,p,n,.10)+lampOn(1,p,n,.10)+lampOn(2,p,n,.10)+foot*lampOn(3,p,n,.10));
      shown += stuff*vec3(1.2,.46,.11)*.30*roofed*sat(.7-n.y*.5);
      float edge = 1.-max(dot(n,v),0.); edge *= edge;
      shown += uMoonLight*moon*edge*edge*.05*max(dot(n,uMoonWay)+.3,0.);
    } else {
      // Mulberry paper lit from a lamp somewhere low inside the room.
      float room = exp(-1.6*sq(vPlace.x)-1.1*sq(vPlace.y+.35));
      float fibre = .86+.17*fine.r+.12*grain.g;
      shown = c*(.30+.86*room)*fibre;
      shown *= mix(vec3(1.),vec3(1.,.86,.66),smoothstep(.2,-.9,vPlace.y)*.5);
    }
    gl_FragColor = vec4(haze(shown,p),1.);
    ${output}
  }
`;
const vertex = /* glsl */ `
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

type Point = [number, number, number];
type RGB = [number, number, number];
const beam: RGB = [0.185, 0.119, 0.092],
  pine: RGB = [0.39, 0.255, 0.16],
  plaster: RGB = [0.81, 0.72, 0.56];
const tile: RGB = [0.24, 0.31, 0.34],
  coal: RGB = [0.04, 0.044, 0.05],
  stone: RGB = [0.28, 0.27, 0.255];
const bulb: RGB = [8.9, 3.44, 0.83];

// Bake repeated building components into a single vertex-coloured batch.
// The ridge ornaments and the power lines both use tapered, faceted sweeps.
class Village {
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
  finish({ scene, uniforms, casters }: Valley) {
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
    const material = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: woodwork,
      side: THREE.DoubleSide,
      uniforms,
      vertexColors: true,
    });
    const mesh = new THREE.Mesh(geo, material);
    scene.add(mesh);
    casters?.push({ mesh });
  }
}

function house(m: Village, x: number, z: number, width: number, floor: number, rooms: number) {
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
      i === rooms - 1 ? [1.30, 0.41, 0.065] : i === 1 ? pine : [2.2, 0.764, 0.113]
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

function handLamp(m: Village) {
  const x = handLight.x,
    z = -handLight.depth;
  const iron: RGB = [0.057, 0.065, 0.061];
  m.box(x, 0.35, z, 0.176, 0.74, 0.176, beam);
  m.box(x, 0.722, z, 0.2, 0.03, 0.2, beam);
  m.box(x, 0.755, z, 0.262, 0.036, 0.262, pine);
  const a = (angle: number, r: number, h: number): Point => [x + r * Math.cos(angle), h, z + r * Math.sin(angle)];
  const lathe = (profile: number[][], c: RGB) => {
    for (let i = 0; i < 16; i++) {
      const t = (i * Math.PI) / 8,
        t2 = t + Math.PI / 8;
      for (let j = 1; j < profile.length; j++) {
        const [r1, h1] = profile[j - 1],
          [r2, h2] = profile[j];
        m.quad(a(t, r1, h1), a(t2, r1, h1), a(t2, r2, h2), a(t, r2, h2), c);
      }
    }
  };
  lathe(
    [
      [0.094, 0.776],
      [0.104, 0.797],
      [0.097, 0.851],
      [0.067, 0.879],
      [0.089, 0.885],
      [0.086, 0.899],
      [0.0, 0.907],
    ],
    iron
  );
  lathe(
    [
      [0.076, 0.902],
      [0.085, 0.927],
      [0.074, 0.977],
      [0.055, 1.045],
    ],
    [1.15, 0.261, 0.017]
  );
  lathe(
    [
      [0.087, 1.046],
      [0.09, 1.064],
      [0.059, 1.084],
      [0.053, 1.116],
      [0.077, 1.122],
      [0.037, 1.147],
      [0, 1.15],
    ],
    iron
  );
  lathe(
    [
      [0.059, 0.895],
      [0.085, 0.927],
    ],
    iron
  );
  for (const s of [-1, 1]) {
    const a: Point = [x + s * 0.081, 0.842, z],
      b: Point = [x + s * 0.117, 0.929, z],
      c: Point = [x + s * 0.092, 1.088, z];
    m.bar(a, b, 0.013, iron);
    m.bar(b, c, 0.013, iron);
    m.bar(c, [x, 1.104, z], 0.012, iron);
    m.bar([x + s * 0.066, 0.894, z + 0.055], [x - s * 0.066, 1.048, z + 0.061], 0.003, iron);
    m.bar([x + s * 0.088, 1.065, z], [x + s * 0.08, 1.197, z - 0.023], 0.004, iron);
  }
  for (let i = 0; i < 12; i++) {
    const h = (t: number): Point => [x + 0.08 * Math.cos(t), 1.197 + 0.067 * Math.sin(t), z - 0.023];
    m.bar(h((i * Math.PI) / 12), h(((i + 1) * Math.PI) / 12), 0.004, iron);
  }
}

function lines(m: Village) {
  const x = lamp.x,
    z = -lamp.depth;
  const poles: Point[] = [
    [x + 8.4, 5.7, 3.2],
    [x + 0.64, 5.22, z],
    [lane(21) - 2.42, 4.93, -21],
    [lane(32) - 2.1, 4.71, -32],
    [lane(45) - 2.1, 4.63, -45],
  ];
  for (let i = 1; i < poles.length; i++) {
    const [a, b, c] = poles[i];
    m.bar([a, 0, c], [a, b, c], 0.079, stone);
    m.box(a, b - 0.34, c, 1.29, 0.064, 0.07, beam);
    m.bar([a, b - 0.89, c], [a - 0.47, b - 0.34, c], 0.022, coal);
    m.bar([a, b - 0.89, c], [a + 0.47, b - 0.34, c], 0.022, coal);
    for (const off of [-0.53, 0, 0.53]) {
      const h = off === 0 ? 0.085 : -0.19;
      m.bar([a + off, b + h - 0.16, c], [a + off, b + h, c], 0.038, plaster);
      const sag = (t: number): Point => {
        const prev = poles[i - 1];
        return [
          a + off + (prev[0] - a) * t,
          b + h + (prev[1] - b) * t - (0.43 + off * 0.1) * 4 * t * (1 - t),
          c + (prev[2] - c) * t,
        ];
      };
      for (let j = 0; j < 12; j++) m.bar(sag(j / 12), sag((j + 1) / 12), 0.009, coal);
    }
  }
  m.bar([x + 0.64, 3.92, z], [x + 0.25, 4.185, z], 0.029, beam);
  m.bar([x + 0.25, 4.185, z], [x + 0.03, 4.16, z], 0.029, beam);
  m.bar([x + 0.64, 4.23, z], [x + 0.29, 4.16, z], 0.016, coal);
  m.bar([x + 0.04, 4.18, z], [x, 4.044, z], 0.03, coal);
  m.bar([x, 4.023, z], [x, 4.091, z], 0.181, coal);
  m.bar([x, 4.091, z], [x, 4.149, z], 0.096, coal);
  m.box(x, 3.97, z, 0.193, 0.064, 0.15, bulb);
}

export function homestead(valley: Valley) {
  const m = new Village();
  const rand = stream(1508);
  // Wet earth under the far rice, up to the trees at the foot of the hills.
  m.box(0, -0.69, -62, 190, 1.25, 60, [0.012, 0.017, 0.011]);
  m.box((yard.left + yard.right) / 2, 0.09, -(yard.near + yard.far) / 2,
    yard.right - yard.left, 0.69, yard.far - yard.near, stone);
  const start = m.points.length;
  house(m, farm.x, -farm.depth, farm.width, 0.82, 4);
  m.turn(start, farm.x, -farm.depth, farm.yaw);
  // The low stone wall stays inside the yard, behind unbroken rice.
  for (let j = 0; j < 3; j++) {
    for (const along of [false, true]) {
      for (let i = 0; i < 23; i++) {
        const t = (i + 0.5) * 0.53 + 0.12 * (j % 2);
        const x = yard.left + (along ? rand() * 0.09 : t);
        const d = yard.near + (along ? t : rand() * 0.09);
        if (along && Math.abs(d - gate.depth) < 1.1) continue;
        const c = 0.12 + rand() * 0.13;
        m.box(x, j * 0.22 + 0.32, -d, 0.516, 0.206, 0.516, [c, c * 0.96, c * 0.84]);
        if (j === 2) m.box(x, 0.91, -d, along ? 0.61 : 0.525, 0.09, along ? 0.525 : 0.61, tile);
      }
    }
  }
  const x = gate.x, z = -gate.depth;
  m.box(x, 1.01, z - 1.01, 0.15, 1.64, 0.15, beam);
  m.box(x, 1.66, z - 1.01, 0.248, 0.391, 0.25, bulb);
  m.box(x, 1.89, z - 1.01, 0.406, 0.092, 0.4, coal);
  lines(m);
  handLamp(m);
  m.finish(valley);
  grove(valley);
}
