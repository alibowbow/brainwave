import * as THREE from 'three';
import { beam, BUILT, BUILT_VERTEX, coal, house, Joinery, pine, plaster, stone, tile, type Point, type RGB } from '../../../shared/countryside/house';
import { common, farm, gate, handLight, lamp, lane, output, stream, yard, type Valley } from './land';
import { grove } from './grove';

const woodwork = /* glsl */ `
  ${common}
  ${BUILT}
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
      shown = tiled(c.gb,p,n,v,grain,moon,lampsOn(p,n,.05));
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
      // Under the eaves only a little of the sky is left.
      float roofed = smoothstep(6.2,4.6,length((p-vec3(${farm.x.toFixed(2)},0.,-${farm.depth.toFixed(2)})).xz))*step(.7,p.y);
      // The lantern's own foot keeps its light off the post under it.
      float foot = length(p.xz-lantern.xz)<.21 ? .07 : 1.;
      if(foot<1.) moon = .85*smoothstep(.06,.13,length(p.xz-lantern.xz-.055*uMoonWay.xz)+step(.01,.76-p.y));
      n = roughened(n,fine);
      shown = built(c*mix(.72,1.,smoothstep(.15,1.1,p.y)),p,n,v,grain,fine,moon,roofed,lampOn(0,p,n,.10)+lampOn(1,p,n,.10)+lampOn(2,p,n,.10)+foot*lampOn(3,p,n,.10));
    } else {
      shown = papered(c,vPlace,grain,fine);
    }
    gl_FragColor = vec4(haze(shown,p),1.);
    ${output}
  }
`;
const bulb: RGB = [8.9, 3.44, 0.83];

function handLamp(m: Joinery) {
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

function lines(m: Joinery) {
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
  const m = new Joinery();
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
  const material = new THREE.ShaderMaterial({ vertexShader: BUILT_VERTEX, fragmentShader: woodwork, side: THREE.DoubleSide, uniforms: valley.uniforms, vertexColors: true });
  const mesh = new THREE.Mesh(m.finish(), material);
  valley.scene.add(mesh);
  valley.casters?.push({ mesh });
  grove(valley);
}
