import * as THREE from 'three';
import { RICE, tussock } from '../../../shared/countryside/rice';
import { bank, breeze, common, lane, output, paddyLevel, shoulder, stream, type Valley } from './land';
import { fieldPoint, fieldSpan, inPlot, skew } from './plots';

const wind = /* glsl */ `
  ${common}
  ${breeze}
  ${RICE}
  attribute vec4 detail; // arc length, signed blade edge, variation, chlorophyll/seed
  centroid varying vec3 vColor;
  centroid varying vec2 vBlade;
  void main(){
    vec3 root = instanceMatrix[3].xyz;
    // Lit where it stands at rest, so a swaying blade does not flicker
    // through its neighbours' shadows.
    vec3 rest = (instanceMatrix*vec4(position,1.)).xyz, p = rest;
    float h = detail.x;
    float phase = windPhase(root.xz);
    float gust = gustAt(phase);
    float sway = gust*(.47+.43*sin(phase)+.2*sin(phase*1.73+4.*detail.z));
    float age = uSeconds - uTouch.z;
    vec2 delta = p.xz - uTouch.xy;
    float push = exp(-2.8*abs(length(delta)-age*.96) - age*1.72);
    float bend = h*h*length(instanceMatrix[1].xyz);
    p.xz += bend*(vec2(.123*sway,.038*sin(phase*.67+detail.z*3.))+.48*push*delta/(length(delta)+.1));
    p.y -= bend*(.055*sq(sway)+push*.18);
    vec3 look = unit(cameraPosition-p), n = unit(mat3(instanceMatrix)*normal);
    if(dot(n,look)<0.) n = -n;
    vec3 albedo, glow;
    float moon = riceMoon(rest,root,h,detail.z), wave = .82+.36*smoothstep(.36,1.,gust)*(.5+.5*sin(phase));
    vec3 col = riceLit(n,look,root,h,detail.z,detail.w,moon*wave,albedo,glow);
    vec3 warm = lampOn(0,p,n,.75) + lampOn(1,p,n,.75) + lampOn(2,p,n,.75);
    col += (albedo+.35*glow)*(warm*mix(.35,1.,h) + lampOn(3,p,n,.75)*besidePost(p));
    col += vec3(.10,.13,.05)*push*h;
    vColor = haze(col,p);
    vBlade = vec2(detail.y,detail.w);
    gl_Position = projectionMatrix * viewMatrix * vec4(p,1.);
  }
`;
const chlorophyll = /* glsl */ `
  centroid varying vec3 vColor;
  centroid varying vec2 vBlade;
  void main() {
    float rib = 1. - smoothstep(.0,.13,abs(vBlade.x));
    float rim = smoothstep(.63,1.,vBlade.x);
    gl_FragColor = vec4(vColor*(.82+.25*rib+.44*rim),1.);
    ${output}
  }
`;

export function riceFields({ scene, uniforms, casters }: Valley) {
  const random = stream(838);
  const mat = new THREE.ShaderMaterial({
    vertexShader: wind,
    fragmentShader: chlorophyll,
    side: THREE.DoubleSide,
    uniforms,
  });
  const groups: number[][][] = [[], [], [], [], [], [], []];
  const farthest = 49;
  const detailLevel = (distance: number) => distance < 5.1 ? 0 : distance < 9.8 ? 1 : distance < 16.8 ? 2 : distance < 31 ? 3 : 6;
  // Plant at consistent intervals within each plot. Thin the distant rows
  // where multiple fine blades would occupy the same pixel.
  // Convert the outer viewing rays to the rotated planting coordinates.
  const left = (fieldSpan - skew) / (1 + fieldSpan * skew);
  const right = (fieldSpan + skew) / (1 - fieldSpan * skew);
  for (let v = 0.55; v < farthest * (1 + fieldSpan * skew); v += v < 9 ? 0.24 : v < 16 ? 0.34 : v < 31 ? 0.49 : 1.0) {
    const pitch = v < 9 ? 0.285 : v < 16 ? 0.36 : v < 31 ? 0.52 : 0.9;
    const reach = Math.ceil((right * v) / pitch);
    for (let i = -Math.ceil((left * v) / pitch); i <= reach; i++) {
      const u = i * pitch + (random() - 0.5) * 0.042;
      const along = v + (random() - 0.5) * 0.04;
      const { x, depth } = fieldPoint(u, along);
      if (depth < 0.7 || depth >= farthest || Math.abs(x) > fieldSpan * depth + 0.7) continue;
      if (!inPlot(x, depth, 0.19)) continue;
      const lod = Math.max(detailLevel(Math.hypot(x, depth)), Math.abs(x) > depth * 1.05 ? 2 : 0);
      const height = 0.97 + 0.15 * random() + 0.042 * Math.sin(x * 3.8 + depth);
      const spread = (lod === 6 ? 2.1 : 0.96 + 0.11 * lod) * (0.91 + 0.18 * random());
      groups[lod].push([x, paddyLevel, -depth, spread, height]);
    }
  }
  for (let d = 0.72; d < 31; d += d < 7 ? 0.325 : d < 14 ? 0.385 : 0.55) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < (d < 13 ? 6 : 3); i++) {
        const z = d + random() * 0.44;
        const u = side * (0.82 + 0.39 * random());
        const x = lane(z) + shoulder(z) * u;
        const s = 0.13 + 0.23 * random() ** 2;
        groups[4].push([x, bank(z, u) - 0.02, -z, s * 2.24, s * 1.16]);
      }
      if (d < 7 && random() < 0.42) {
        const x = lane(d) + side * shoulder(d) * 1.16;
        groups[5].push([x, 0.067, -d, 0.41, 0.33 + random() * 0.16]);
      }
    }
  }
  groups.forEach((plants, i) => {
    const mesh = new THREE.InstancedMesh(tussock(i === 4 ? 1 : i === 5 ? 0 : i === 6 ? 4 : i, i === 4), mat, plants.length);
    const row = new THREE.Object3D();
    plants.forEach(([x, y, z, w, h], j) => {
      row.position.set(x, y, z);
      row.rotation.y = random() * 6.28;
      row.scale.set(w, h, w);
      row.updateMatrix();
      mesh.setMatrixAt(j, row.matrix);
    });
    mesh.name = i < 4 || i === 6 ? 'Paddy ' + i : 'Embankment ' + i;
    scene.add(mesh);
    casters?.push({ mesh });
  });
}
