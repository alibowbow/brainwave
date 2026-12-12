import * as THREE from 'three';
import { common, farm, lane, output, stream, type Valley } from './land';

const twigVertex = /* glsl */ `
  ${common}
  attribute float shade;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vLight;
  void main() {
    vec3 p = position;
    #ifdef LEAVES
      float a = uv.y*(.45+.55*sin(p.z*.88+p.x*1.36-uSeconds*1.07));
      p.x += .057*a*a;
      p.y += .014*a*sin(p.x*6.3+p.z*3.8-1.8*uSeconds);
    #endif
    vWorld=p; vUv=uv;
    vLight = shade;
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

const twigFragment = /* glsl */ `
  ${common}
  uniform sampler2D uSpray;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vLight;
  void main() {
    vec3 p = vWorld;
    #ifdef LEAVES
      vec4 leaf = texture2D(uSpray,vUv);
      if(leaf.a<.38) discard;
      float vein = leaf.r*leaf.r;
      vec3 base = mix(vec3(.001,.005,.006),vec3(.015,.079,.054),vein*vLight);
      vec3 c = base + vec3(.091,.21,.27)*pow(vein,3.)*vLight;
      float transmit = .12+vein*.97;
    #else
      vec2 bark = texture2D(uField,p.xy*vec2(1.51,.13)+p.z*.25).gb;
      vec3 c = vec3(.011,.019,.026)*(.33+bark.x*bark.y)*(.35+vLight);
      float transmit = .21;
    #endif
    c += vec3(.91,.343,.073)*transmit*(.68*falloff((p-uLamp)*.54)+.63*falloff((p-vec3(5.3,2.12,-26.))*vec3(.39,.7,.73)));
    gl_FragColor = vec4(haze(c,p),1.);
    ${output}
  }
`;

// One tiny mipmapped leaf spray shared by all terminal twigs. The atlas
// encodes the veins and backlighting, not a tree silhouette.
function leafTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 384;
  const ctx = canvas.getContext('2d')!;
  const rnd = stream(294);
  const segment = (x: number, y: number, len: number, a: number, level: number) => {
    const ex = x + len * Math.sin(a),
      ey = y - len * Math.cos(a);
    ctx.strokeStyle = '#393939';
    ctx.lineWidth = 0.8 + level;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    for (let i = 0; i < 6; i++) {
      const u = 0.23 + i * 0.143;
      const ax = x + (ex - x) * u,
        ay = y + (ey - y) * u;
      const dir = a + (i % 2 ? 1 : -1) * (0.35 + 0.82 * rnd());
      if (level > 0 && i < 5) segment(ax, ay, len * (0.42 + 0.23 * rnd()), dir, level - 1);
      else {
        const l = 15 + rnd() * 27,
          w = l * (0.29 + 0.25 * rnd());
        const grey = Math.floor(48 + rnd() * 204);
        ctx.save();
        ctx.translate(ax, ay);
        ctx.rotate(dir);
        ctx.fillStyle = 'rgb(' + grey + ',' + grey + ',' + grey + ')';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(w * 0.81, -l * 0.38, w * 0.29, -l * 0.68, 0, -l);
        ctx.bezierCurveTo(-w * 0.61, -l * 0.69, -w * 0.58, -l * 0.26, 0, 0);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -l * 0.76);
        ctx.strokeStyle = 'rgba(20,22,27,.45)';
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.restore();
      }
    }
  };
  segment(192, 374, 179, 0, 2);
  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}

type P = THREE.Vector3;
class Batch {
  p: number[] = [];
  uv: number[] = [];
  shade: number[] = [];
  ix: number[] = [];
  point(v: P, u: number, w: number, light: number) {
    this.p.push(v.x, v.y, v.z);
    this.uv.push(u, w);
    this.shade.push(light);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('shade', new THREE.Float32BufferAttribute(this.shade, 1));
    g.setIndex(this.ix);
    return g;
  }
}

export function grove({ scene, uniforms }: Valley) {
  const stems = new Batch(),
    buds = new Batch(),
    rnd = stream(5053);
  const Y = new THREE.Vector3(0, 1, 0),
    Z = new THREE.Vector3(0, 0, 1);
  function branch(a: P, b: P, r: number, tip: number) {
    const axis = b.clone().sub(a).normalize();
    const right = axis.clone().cross(Z).normalize(),
      side = axis.clone().cross(right);
    const n = r > 0.073 ? 7 : 4;
    const first = stems.p.length / 3;
    for (let k = 0; k < n; k++) {
      const angle = (k * 6.283) / n;
      const dir = right.clone().multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle));
      const light = 0.23 + Math.max(0.0, -dir.z * 0.72 + dir.y * 0.49);
      stems.point(a.clone().addScaledVector(dir, r), 0, 0, light);
      stems.point(b.clone().addScaledVector(dir, tip), 1, 0, light);
      const i = first + 2 * k,
        j = first + 2 * ((k + 1) % n);
      stems.ix.push(i, i + 1, j, j, i + 1, j + 1);
    }
  }
  function spray(p: P, size: number, light: number, angle: number) {
    const d = new THREE.Vector3(Math.sin(angle), Math.cos(angle), rnd() - 0.53).normalize();
    const across = d
      .clone()
      .cross(Z)
      .normalize()
      .applyAxisAngle(d, (rnd() - 0.5) * 1.85);
    const k = buds.p.length / 3;
    for (const t of [0, 1])
      for (const w of [-1, 1])
        buds.point(
          p
            .clone()
            .addScaledVector(d, t * size)
            .addScaledVector(across, w * size * 0.5),
          (w + 1) * 0.5,
          t,
          light
        );
    buds.ix.push(k, k + 1, k + 2, k + 1, k + 2, k + 3);
  }
  function canopy(p: P, size: number, level: number, dir: P) {
    const tip = p.clone().addScaledVector(dir, size);
    const radius = size * (0.032 + level * 0.011);
    branch(p, tip, radius, radius * 0.57);
    if (!level) {
      for (let i = 0; i < 7; i++) {
        const a = rnd() * 6.28;
        const loc = tip.clone().addScaledVector(dir, -size * rnd() * 0.72);
        spray(loc, size * (0.72 + rnd() * 0.82), 0.28 + 0.88 * rnd() + 0.18 * Math.cos(a), a);
      }
      return;
    }
    for (let k = 0; k < 4; k++) {
      const a = k * 2.4 + rnd() * 1.3;
      const s = new THREE.Vector3(Math.cos(a), rnd() * 0.82 - 0.17, Math.sin(a));
      s.addScaledVector(dir, 0.66).normalize();
      canopy(tip.clone().addScaledVector(dir, -size * rnd() * 0.37), size * (0.5 + 0.27 * rnd()), level - 1, s);
    }
  }
  // Lower crowns obscure the join between the field edge and mountain pass.
  for (let i = -12; i < 13; i++) {
    const x = i * 3.7,
      z = -38 - rnd() * 9;
    const h = (Math.abs(x) < 10 ? 0.65 : 1.0) * (0.74 + 0.83 * rnd());
    const edge = lane(-z);
    const offset = x - edge;
    const outside = Math.abs(offset) < 1.7 ? edge + (offset < 0 ? -2 : 2) : x;
    canopy(new THREE.Vector3(outside, 0, z), h * 2.23, 2, Y);
  }
  for (const [x, z, h, lean] of [
    [-18, -21, 3.3, 0.4],
    [-11, -23, 2.75, -0.18],
    [-10.7, -31, 2.32, -0.17],
    [0.93, -35, 1.3, -0.12],
    [21, -35, 3.43, 0.43],
    [5.4, -31, 2.17, -0.28],
    [19, -21, 3.8, 0.4],
    [22, -22, 2.21, -0.49],
    [-11.2, -12.4, 2.49, 0.16],
    [18, -15.7, 1.15, -0.44],
  ]) {
    canopy(new THREE.Vector3(x, -0.18, z), h, 3, new THREE.Vector3(lean, 1, 0.22).normalize());
  }
  for (const [x, z] of [
    [1.2, -25.3],
    [1.18, -23.3],
    [1.8, -23.5],
    [7.3, -23.9],
    [8.51, -24.4],
    [9, -22.1],
    [10.2, -21.6],
    [11.2, -23.8],
    [-9.8, -24.5],
    [3.52, -25.6],
  ]) {
    const base = x < 0 ? new THREE.Vector3(x, 0, z) : new THREE.Vector3(x + farm.x - 7, 0, z - farm.depth + 30);
    canopy(base, 0.48 + rnd() * 0.49, 2, Y);
  }
  // An old branch at the edge of the viewer's field of vision.
  const origin = new THREE.Vector3(-5.83, 3.41, -5.6);
  let from = origin;
  for (let i = 0; i < 8; i++) {
    const end = from.clone().add(new THREE.Vector3(0.448, 0.063 + rnd() * 0.21, 0.071));
    branch(from, end, 0.143 - i * 0.015, 0.122 - i * 0.015);
    const side = new THREE.Vector3(0.41 + rnd() * 0.54, -0.15 - rnd() * 0.61, rnd() - 0.38).normalize();
    canopy(end, 0.48 - 0.034 * i, 1, side);
    from = end;
  }
  for (const [x, z] of [
    [6.2, -35.15],
    [19.5, -26.77],
    [20.8, -26.69],
    [-8, -21],
    [-10, -22.1],
    [-1, -36],
    [-15, -19],
    [24, -18],
    [20, -18],
  ]) {
    canopy(new THREE.Vector3(x, 0, z), 0.93 + rnd() * 0.72, 2, Y);
  }
  // The trunk also enters the frame in wider views.
  const trunk = new THREE.Vector3(-7.63, 0, -5.95);
  const fork = new THREE.Vector3(-7.23, 2.53, -5.9);
  const elbow = new THREE.Vector3(-6.55, 3.10, -5.67);
  branch(trunk, fork, 0.32, 0.247);
  branch(fork, elbow, 0.222, 0.191);
  branch(elbow, origin, 0.19, 0.154);
  canopy(fork, 1.06, 2, new THREE.Vector3(-0.14, 0.96, -0.21).normalize());
  canopy(elbow, 0.54, 2, new THREE.Vector3(0.21, 0.46, 0.83).normalize());
  const material = (leaf: boolean) =>
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: leaf ? { ...uniforms, uSpray: { value: leafTexture() } } : uniforms,
      defines: leaf ? { LEAVES: 1 } : {},
      vertexShader: twigVertex,
      fragmentShader: twigFragment,
    });
  scene.add(new THREE.Mesh(stems.geometry(), material(false)), new THREE.Mesh(buds.geometry(), material(true)));
}
