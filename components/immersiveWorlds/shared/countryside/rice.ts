import * as THREE from 'three';
import { stream } from './kit';

/** Colour and light of a rice plant, worked out per vertex. `h` runs from root to tip, `q` is the leaf's own die, `ear` how much of it is grain. */
export const RICE = /* glsl */ `
  float riceMoon(vec3 rest, vec3 root, float h, float q) {
    float moon = smoothstep(.10,.74,h+.24*(q-.5));
    return moon>0. ? moon*moonAmong(rest+vec3(0.,.16,0.)+uMoonWay*.12,.0034,fract(q*9.7+root.x*3.1)) : 0.;
  }
  vec3 riceLit(vec3 n, vec3 look, vec3 root, float h, float q, float ear, float moon, out vec3 albedo, out vec3 glow) {
    // Deep in the stand there is neither sky nor moon.
    float open = mix(.08,1.,h*h)*(.72+.28*q);
    float patchTone = texture2D(uField,root.xz*.021).g*.62+texture2D(uField,root.xz*.11).b*.38;
    float face = dot(n,uMoonWay), front = max(face,0.), through = max(-face,0.);
    vec3 leaf = mix(vec3(.042,.070,.045),vec3(.088,.106,.056),sat(patchTone*1.5-.35)*.6+.4*q);
    leaf = mix(leaf,vec3(.150,.134,.064),.6*smoothstep(.72,1.,h)*q);
    vec3 grain = mix(vec3(.22,.185,.096),vec3(.33,.285,.16),q);
    albedo = mix(leaf,grain,ear);
    // Thin blades glow a warmer green when the moon stands behind them.
    glow = mix(leaf*vec3(1.4,1.52,1.05),grain*.7,ear);
    float glance = abs(dot(n,unit(uMoonWay+look)));
    float shine = pow(glance,20.)*(1.-.6*ear);
    return (albedo*front + glow*through*1.35 + vec3(.11)*shine)*uMoonLight*moon + albedo*skyOn(n)*open*1.25;
  }
`;

// Curved, folded leaf ribbons. The uppermost panicles arch down under their own
// weight. Only the nearest plants pay for individual spikelets and midribs.
export function tussock(lod: number, margin = false) {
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
