import * as THREE from 'three';
import { buildRoof } from '../koreanRoof';
import { common, farm, gate, lamp, lane, output, shoulder, stream, yard, type Valley } from './land';
import { grove } from './grove';

const woodwork = /* glsl */ `
  ${common}
  varying vec3 vWorld;
  varying vec3 vAlbedo;
  varying vec3 vNormal;
  void main() {
    vec3 p = vWorld;
    vec3 n = normalize(vNormal);
    vec3 c = vAlbedo;
    vec2 uv = vec2(p.x+.36*p.z,p.y+.16*p.z);
    vec4 grain = texture2D(uField, uv*vec2(.29,.14));
    if(c.r<0.){
      // Glazed cover tiles and staggered pans, filtered at the scale of a phone pixel.
      vec2 uvTile = c.gb / vec2(.275,.315);
      float fade = 1. - smoothstep(.30,1.,max(fwidth(uvTile.x),fwidth(uvTile.y)));
      float arch = cos(6.2831853*uvTile.x);
      float lap = fract(uvTile.y+.35*sin(floor(uvTile.x)*7.));
      float seam = smoothstep(.79,1.,lap);
      float relief = 1. + fade*(.28*arch+.24*sin(6.2831853*uvTile.x)-.32*seam);
      float light = .34+.81*sat(dot(n,uMoon))+.40*sat(n.y);
      c = vec3(.019,.046,.074)*light*relief*(.78+.39*grain.g);
      c += vec3(.08,.13,.17)*pow(sat(dot(n,normalize(uMoon+normalize(cameraPosition-p)))),12.)*relief;
    } else if(c.r>1. && distance(p,lantern)<.113) {
      vec3 gaze = normalize(cameraPosition-p);
      float fresnel = pow(1.-abs(dot(gaze,n)),1.62);
      float wick = (p.x-lantern.x)-(p.z-lantern.z)*lantern.x/lantern.z;
      float flame = (wick-.005*sin(4.3*uSeconds+14.*p.y))/.019;
      float hot = exp(-sq(flame)-sq((p.y-.946)*20.));
      c = c*(.35+.5*fresnel)+vec3(8.,2.66,.47)*hot
        + vec3(1.,.55,.19)*exp(-sq((abs(wick)-.063)*231.))*.64;
    } else if(c.r<1.){
      // Moonlight above, amber spill from the veranda and lamp below.
      float g = .64 + dot(grain.rgb,vec3(.2,.4,.19));
      float a = falloff((p-vec3(5.6,1.96,-28.1))*vec3(.38,1.20,.68));
      float b = falloff((p-vec3(1.05,1.65,-26.5))*1.11);
      vec3 daylight = vec3(.054,.119,.23)*(.40+1.14*max(dot(n,uMoon),0.));
      vec3 warm = vec3(1.,.37,.084) * (a*1.17+b*.83+.72*falloff((p-uLamp)*1.45));
      c *= g * (daylight * (.4+.6*sat(p.y*1.36)) + warm*(.64+n.z*.36));
      c += vec3(.18,.083,.012)*flameLight(p)*(.27+n.y*.26+n.x*.13);
      c += vec3(.008,.014,.018)*smoothstep(.15,.92,n.y);
    } else {
      float fall = smoothstep(.39,1.42,p.y)*(1.-.46*smoothstep(2.33,3.22,p.y));
      c *= (.38+.69*grain.r+.25*grain.g)*(.61+.44*fall);
    }
    gl_FragColor = vec4(haze(c,p),1.);
    ${output}
  }
`;
const vertex = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vAlbedo;
  varying vec3 vWorld;
  void main() {
    vAlbedo = color;
    vNormal = normal;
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
  finish({ scene, uniforms }: Valley) {
    this.boxMesh.dispose();
    this.round.dispose();
    const geo = new THREE.BufferGeometry();
    for (const [name, list] of [
      ['position', this.points],
      ['normal', this.normals],
      ['color', this.colors],
    ] as const)
      geo.setAttribute(name, new THREE.Float32BufferAttribute(list, 3));
    const material = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: woodwork,
      side: THREE.DoubleSide,
      uniforms,
      vertexColors: true,
    });
    scene.add(new THREE.Mesh(geo, material));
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
  const x = 1.55,
    z = -4.44;
  const iron: RGB = [0.057, 0.065, 0.061];
  m.bar([x, 0.0, z], [x, 0.766, z], 0.104, beam);
  for (let i = 0; i < 3; i++) m.box(x, 0.709 + i * 0.026, z, 0.245 - 0.011 * i, 0.026, 0.233, pine);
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
  m.box(0, -0.58, -52, 146, 1.25, 40, stone);
  m.box((yard.left + yard.right) / 2, 0.09, -(yard.near + yard.far) / 2,
    yard.right - yard.left, 0.69, yard.far - yard.near, stone);
  const start = m.points.length;
  house(m, farm.x, -farm.depth, farm.width, 0.82, 4);
  m.turn(start, farm.x, -farm.depth, farm.yaw);
  // Low boundary wall. Its only opening faces the lane from the side.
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
  const edge = lane(gate.depth) + shoulder(gate.depth) * 0.86;
  const crossing = x - edge;
  m.box(x - crossing * 0.5, 0.16, z, crossing, 0.26, 2 * gate.halfWidth, stone);
  const count = Math.ceil(crossing / 0.37);
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    m.box(edge + crossing * t, 0.276 + 0.11 * t, z, crossing / count - 0.014, 0.13, 2 * gate.halfWidth, pine);
  }
  m.box(x, 1.01, z - 1.01, 0.15, 1.64, 0.15, beam);
  m.box(x, 1.66, z - 1.01, 0.248, 0.391, 0.25, bulb);
  m.box(x, 1.89, z - 1.01, 0.406, 0.092, 0.4, coal);
  lines(m);
  handLamp(m);
  m.finish(valley);
  grove(valley);
}
