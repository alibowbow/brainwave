import * as THREE from 'three';
import { bank, breeze, common, lane, output, paddyLevel, shoulder, stream, type Valley } from './land';
import { fieldPoint, fieldSpan, inPlot, skew } from './plots';

const wind = /* glsl */ `
  ${common}
  ${breeze}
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
    float q = detail.z, ear = detail.w;
    // Deep in the stand there is neither sky nor moon.
    float open = mix(.08,1.,h*h)*(.72+.28*q);
    float patchTone = texture2D(uField,root.xz*.021).g*.62+texture2D(uField,root.xz*.11).b*.38;
    float moon = smoothstep(.10,.74,h+.24*(q-.5));
    if(moon>0.) moon *= moonAmong(rest+vec3(0.,.16,0.)+uMoonWay*.12,.0034,fract(q*9.7+root.x*3.1));
    float face = dot(n,uMoonWay), front = max(face,0.), through = max(-face,0.);
    vec3 leaf = mix(vec3(.042,.070,.045),vec3(.088,.106,.056),sat(patchTone*1.5-.35)*.6+.4*q);
    leaf = mix(leaf,vec3(.150,.134,.064),.6*smoothstep(.72,1.,h)*q);
    vec3 grain = mix(vec3(.22,.185,.096),vec3(.33,.285,.16),q);
    vec3 albedo = mix(leaf,grain,ear);
    // Thin blades glow a warmer green when the moon stands behind them.
    vec3 glow = mix(leaf*vec3(1.4,1.52,1.05),grain*.7,ear);
    float glance = abs(dot(n,unit(uMoonWay+look)));
    float shine = pow(glance,20.)*(1.-.6*ear);
    float wave = .82+.36*smoothstep(.36,1.,gust)*(.5+.5*sin(phase));
    vec3 col = (albedo*front + glow*through*1.35 + vec3(.11)*shine)*uMoonLight*moon*wave;
    col += albedo*skyOn(n)*open*1.25;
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

// Curved, folded leaf ribbons. The uppermost panicles arch down under their own
// weight. Only the nearest plants pay for individual spikelets and midribs.
function tussock(lod: number, margin = false) {
  const rng = stream(4100 + lod + (margin ? 23 : 0));
  const positions: number[] = [],
    detail: number[] = [],
    ix: number[] = [];
  const count = margin ? 8 : [21, 13, 8, 5, 4][lod],
    cuts = margin ? 2 : [5, 3, 2, 2, 1][lod];
  for (let leaf = 0; leaf < count; leaf++) {
    const a = leaf * 2.4 + rng() * 0.62;
    const dx = Math.cos(a),
      dz = Math.sin(a);
    const shade = rng(),
      seed = !margin && (lod === 0 ? leaf % 7 === 0 : leaf === 0);
    const reach = seed ? 0.21 + 0.095 * shade : 0.10 + rng() * 0.245;
    const height = seed ? 0.93 + 0.105 * shade : (0.96 - 0.61 * reach) * (0.84 + rng() * 0.25);
    const size = seed ? 0.0035 : (0.0095 + rng() * 0.008) * [1, 1.36, 2.1, 3.7, 8][lod];
    const sx = dx * rng() * 0.092,
      sz = dz * rng() * 0.092;
    const curve = (t: number) => {
      if (!seed) {
        const r = reach * t * (0.28 + 0.72 * t);
        return [sx + r * dx, height * t - 0.66 * reach * t ** 3, sz + r * dz];
      }
      // The lower stem joins a cubic bow. Sample the crown more closely
      // than the stem so the hanging grain turns smoothly even in silhouette.
      const f = Math.max(0, (t - 0.6) / 0.4);
      const a = 1 - f;
      const r = reach * (t < 0.6 ? 0.21 * (t / 0.6) ** 2
        : 0.21 * a ** 3 + 1.14 * a * a * f + 2.84 * a * f * f + f ** 3);
      const y = t < 0.6 ? 1.3 * t
        : 0.78 * a ** 3 + 3.03 * a * a * f + 2.88 * a * f * f + (0.72 + 0.055 * shade) * f ** 3;
      return [sx + r * dx, height * y, sz + r * dz];
    };
    const n = seed ? [9, 7, 6, 5, 3][lod] : cuts;
    for (let j = 0; j <= n; j++) {
      const t = seed ? (j <= 2 ? 0.3 * j : 0.6 + 0.4 * (j - 2) / (n - 2)) : j / n;
      const [x, y, z] = curve(t);
      const w = seed && t > 0.6
        ? [0.0037, 0.0075, 0.01, 0.015, 0.03][lod] * (1 - 0.82 * t ** 10)
        : size * (1 - 0.94 * t * t);
      const angle = a + 1.65 + t * 1.05;
      const k = positions.length / 3;
      // A blade ends in a single point.
      if (!seed && j === n) {
        positions.push(x, y, z);
        detail.push(1, 0, shade, 0);
        ix.push(k - 2, k - 1, k);
        break;
      }
      for (const side of [-1, 1]) {
        positions.push(x + Math.cos(angle) * w * side, y, z + Math.sin(angle) * w * side);
        detail.push(t, side, shade, seed && t > 0.67 ? 0.62 : 0);
      }
      if (j) ix.push(k - 2, k - 1, k, k, k - 1, k + 1);
    }
    if (seed && lod === 0) {
      for (let i = 0; i < 12; i++) {
        const t = 0.675 + (0.32 * i) / 12;
        const [x, y, z] = curve(t);
        const angle = i * 2.41 + a;
        const length = 0.038 + 0.024 * rng();
        const px = Math.cos(angle) * 0.023;
        const pz = Math.sin(angle) * 0.023;
        const k = positions.length / 3;
        positions.push(
          x, y, z,
          x + px * 0.7 - pz * 0.25, y - length * 0.48, z + pz * 0.7 + px * 0.25,
          x + px * 0.7 + pz * 0.25, y - length * 0.48, z + pz * 0.7 - px * 0.25,
          x + px, y - length, z + pz
        );
        ix.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
        for (let j = 0; j < 4; j++) detail.push(t, j % 2 ? 1 : -1, shade, 0.96);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('detail', new THREE.Float32BufferAttribute(detail, 4));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}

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
