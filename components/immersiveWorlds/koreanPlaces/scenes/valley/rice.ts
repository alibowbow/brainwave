import * as THREE from 'three';
import { bank, common, lane, output, paddyLevel, shoulder, stream, type Valley } from './land';

const wind = /* glsl */ `
  ${common}
  attribute vec4 detail; // arc length, signed blade edge, variation, chlorophyll/seed
  varying vec3 vColor;
  varying vec2 vBlade;
  void main(){
    vec3 root = instanceMatrix[3].xyz;
    vec3 p = (instanceMatrix*vec4(position,1.)).xyz;
    float h = detail.x;
    float phase = 1.36*root.x + .53*root.z - uSeconds*1.7;
    float gust = .36 + .64*sq(.5+.5*sin(phase*.51+.25*uSeconds));
    float sway = gust*(.47+.43*sin(phase)+.2*sin(phase*1.73+4.*detail.z));
    float age = uSeconds - uTouch.z;
    vec2 delta = p.xz - uTouch.xy;
    float push = exp(-2.8*abs(length(delta)-age*.96) - age*1.72);
    float bend = h*h*length(instanceMatrix[1].xyz);
    p.xz += bend*(vec2(.182*sway,.045*sin(phase*.67+detail.z*3.))+.48*push*delta/(length(delta)+.1));
    p.y -= bend*(.055*sq(sway)+push*.18);
    vec3 look = normalize(cameraPosition-p);
    float facing = abs(dot(normalize(mat3(instanceMatrix)*normal), normalize(uMoon+look)));
    float edgeLight = pow(facing,18.);
    float back = pow(sat(dot(-look,uMoon)),4.);
    float q = detail.z;
    float mottled = .52+.48*sq(sin(dot(root.xz,vec2(.92,.59))));
    float lit = (.09+.91*h*h) * (.62+.38*q) * (.65+.55*mottled);
    vec3 blade = mix(vec3(.004,.034,.025),vec3(.018,.103,.061),q);
    vec3 seed = vec3(.091,.154,.078);
    vec3 silver = vec3(.131,.27,.32) * (edgeLight+.055) * (.16+back);
    vec3 fill = mix(blade,seed,detail.w);
    vec3 col = lit*(fill+silver) + vec3(.002,.008,.009);
    col += lit * vec3(1.,.49,.12) * (.78*falloff((uLamp-p)*.48)+.32*falloff((vec3(5.8,1.9,-27.)-p)*.4));
    col += lit*(.54+2.5*abs(dot(normalize(mat3(instanceMatrix)*normal),normalize(lantern-p))))*flameLight(p);
    col += vec3(.22,.28,.08)*push*h;
    vColor = haze(col,p);
    vBlade = vec2(detail.y,detail.w);
    gl_Position = projectionMatrix * viewMatrix * vec4(p,1.);
  }
`;
const chlorophyll = /* glsl */ `
  varying vec3 vColor;
  varying vec2 vBlade;
  void main() {
    float rib = 1. - smoothstep(.0,.13,abs(vBlade.x));
    float rim = smoothstep(.63,1.,vBlade.x);
    gl_FragColor = vec4(vColor*(.82+.25*rib+.44*rim),1.);
    ${output}
  }
`;

// Curved, folded leaf ribbons. The uppermost panicles arch down under their own
// weight. Only the nearest plants pay for individual spikelets and midribs.
function tussock(lod: number, margin = false) {
  const rng = stream(4100 + lod + (margin ? 23 : 0));
  const positions: number[] = [],
    detail: number[] = [],
    ix: number[] = [];
  const count = [22, 13, 7, 5][lod],
    cuts = [5, 3, 2, 1][lod];
  for (let leaf = 0; leaf < count; leaf++) {
    const a = leaf * 2.4 + rng() * 0.62;
    const dx = Math.cos(a),
      dz = Math.sin(a);
    const shade = rng(),
      seed = !margin && lod === 0 && leaf % 8 === 0;
    const reach = seed ? 0.22 : 0.12 + rng() * 0.39;
    const height = seed ? 0.9 : (0.95 - 0.72 * reach) * (0.72 + rng() * 0.48);
    const size = seed ? 0.005 : (0.009 + rng() * 0.009) * [1, 1.25, 2.2, 3.7][lod];
    const sx = dx * rng() * 0.092,
      sz = dz * rng() * 0.092;
    const curve = (t: number) => {
      const r = reach * t * (0.28 + 0.72 * t);
      const y = height * t - (seed ? 0.22 * Math.pow(t, 10) : 0.66 * reach * t * t * t);
      return [sx + r * dx, y, sz + r * dz];
    };
    const n = seed ? 9 : cuts;
    for (let j = 0; j <= n; j++) {
      const t = j / n,
        [x, y, z] = curve(t);
      const w = size * (1 - 0.94 * t * t);
      const angle = a + 1.65 + t * 1.05;
      const k = positions.length / 3;
      for (const side of [-1, 1]) {
        positions.push(x + Math.cos(angle) * w * side, y, z + Math.sin(angle) * w * side);
        detail.push(t, side, shade, seed ? 0.55 : 0);
      }
      if (j) ix.push(k - 2, k - 1, k, k, k - 1, k + 1);
    }
    if (seed)
      for (let s = 0; s < 12; s++) {
        const t = 0.78 + (0.22 * s) / 12;
        const [x, y, z] = curve(t);
        const a = s * 2.41;
        const k = positions.length / 3;
        const px = Math.cos(a) * 0.018,
          pz = Math.sin(a) * 0.018;
        positions.push(
          x,
          y,
          z,
          x + px * 0.63 - pz * 0.31,
          y - 0.014,
          z + pz * 0.63 + px * 0.31,
          x + px * 0.63 + pz * 0.31,
          y - 0.014,
          z + pz * 0.63 - px * 0.31,
          x + px,
          y - 0.032,
          z + pz
        );
        ix.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
        for (let j = 0; j < 4; j++) detail.push(t, j % 2 ? 1 : -1, shade, 0.94);
      }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('detail', new THREE.Float32BufferAttribute(detail, 4));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}

export function riceFields({ scene, uniforms }: Valley) {
  const random = stream(838);
  const mat = new THREE.ShaderMaterial({
    vertexShader: wind,
    fragmentShader: chlorophyll,
    side: THREE.DoubleSide,
    uniforms,
  });
  const groups: number[][][] = [[], [], [], [], [], []];
  const detailLevel = (distance: number) => distance < 5.8 ? 0 : distance < 11.8 ? 1 : distance < 19 ? 2 : 3;
  // Continue the same rows straight up to both banks, with no open canal.
  for (let d = 0.72; d < 31; d += d < 7 ? 0.325 : d < 14 ? 0.385 : 0.55) {
    const row = detailLevel(d);
    const pitch = [0.33, 0.38, 0.45, 0.55][row];
    for (let i = -Math.ceil((1.35 * d) / pitch); i <= Math.ceil((1.35 * d) / pitch); i++) {
      const x = i * pitch - d * 0.075 + (random() - 0.5) * pitch * 0.33;
      const depth = d + (random() - 0.5) * 0.12;
      const offset = x - lane(depth);
      if (Math.abs(offset) < shoulder(depth) + 0.15) continue;
      if (d > 21 && Math.abs(x - 6) < 5.8) continue;
      const height = d > 8 ? 0.67 + 0.33 * THREE.MathUtils.smoothstep(Math.abs(offset), 1.2, 4.7) : 1;
      const size = height * (0.81 + 0.32 * random()) * (0.96 + 0.11 * Math.cos(x * 2.7 + d)) * (1 + 0.094 * row);
      // Keep row spacing constant, but simplify distant clumps at the sides of wide views.
      const lod = detailLevel(Math.hypot(x, depth));
      groups[lod].push([x, paddyLevel, -depth, size * 1.08, size * (0.99 + 0.18 * random())]);
    }
    for (const side of [-1, 1]) {
      for (let i = 0; i < (d < 13 ? 7 : 4); i++) {
        const z = d + random() * 0.44;
        const u = side * (0.86 + 0.44 * random());
        const x = lane(z) + shoulder(z) * u;
        const s = 0.13 + 0.37 * random() ** 2;
        groups[4].push([x, bank(z, u) - 0.02, -z, s * 1.26, s]);
      }
      if (d < 7 && random() < 0.7) {
        const x = lane(d) + side * shoulder(d) * 1.16;
        groups[5].push([x, 0.067, -d, 0.73, 0.62 + random() * 0.44]);
      }
    }
  }
  groups.forEach((plants, i) => {
    const mesh = new THREE.InstancedMesh(tussock(i === 4 ? 1 : i === 5 ? 0 : i, i === 4), mat, plants.length);
    const row = new THREE.Object3D();
    plants.forEach(([x, y, z, w, h], j) => {
      row.position.set(x, y, z);
      row.rotation.y = random() * 6.28;
      row.scale.set(w, h, w);
      row.updateMatrix();
      mesh.setMatrixAt(j, row.matrix);
    });
    mesh.name = i < 4 ? 'Paddy ' + i : 'Embankment ' + i;
    scene.add(mesh);
  });
}
