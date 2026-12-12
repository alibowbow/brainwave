import * as THREE from 'three';
import { bank, common, lane, output, shoulder, stream, type Valley } from './land';
import { bankRadius, crossBanks, fieldPoint, fieldSpan, inPlot, longBanks } from './plots';

const vertex = /* glsl */ `
  ${common}
  attribute float wind;
  varying vec3 vColor;
  varying vec3 vBank;
  void main() {
    vec3 p = position;
    vBank = wind < 0. ? p : vec3(0.);
    p.x += max(wind,0.)*(.038*sin(p.x+1.3*p.z-1.09*uSeconds)+.014*sin(p.z*2.8-2.3*uSeconds));
    vec3 n = normalize(normal);
    vec3 v = normalize(cameraPosition-p);
    float rim = pow(1. - abs(dot(v,n)),3.);
    float diff = .15+.85*abs(dot(n,uMoon));
    vec3 l = vec3(.39,.73,1.)*diff+vec3(.21,.39,.41)*rim;
    l += vec3(1.,.56,.17) * falloff((p-uLamp)*.21)*1.5;
    vColor = color*(l+flameLight(p)*11.4);
    gl_Position = projectionMatrix * viewMatrix * vec4(p,1.);
  }
`;
const fragment = /* glsl */ `
  ${common}
  uniform sampler2D uSoil;
  varying vec3 vColor;
  varying vec3 vBank;
  void main() {
    vec3 c = vColor;
    if(vBank.z < -.5){
      vec2 uv = vBank.xz+vec2(1.63,.72)*vBank.y;
      vec3 earth = texture2D(uSoil,uv*1.43).rgb;
      vec4 moss = texture2D(uField,uv*.6);
      c *= (.42+1.44*moss.b)*(.24+earth*1.81);
      c += smoothstep(.12,.25,vBank.y)*moss.g*moss.b*vec3(.034,.051,.021);
      c = haze(c,vBank);
    }
    gl_FragColor = vec4(c,1.);
    ${output}
  }
`;

type RGB = [number, number, number];

// One indexed batch of stones, white fleabane and the water-loving weeds
// that overhang the bank. Roots stay fixed as the flower tips stir.
export function verge({ scene, uniforms }: Valley) {
  const rng = stream(38450);
  const pos: number[] = [],
    color: number[] = [],
    wind: number[] = [],
    ix: number[] = [];
  const point = (x: number, y: number, z: number, rgb: RGB, w = 0) => {
    pos.push(x, y, z);
    color.push(...rgb);
    wind.push(w);
    return pos.length / 3 - 1;
  };
  function meadow(x: number, y: number, z: number, h: number, bloom: boolean) {
    const a = rng() * 6.28;
    const u = Math.cos(a) * h * 0.31,
      v = Math.sin(a) * h * 0.31;
    const green: RGB = [0.009, 0.021, 0.018];
    const k = point(x - 0.003, y, z, green);
    point(x + 0.003, y, z, green);
    point(x + u - 0.002, y + h, z + v, green, h);
    point(x + u + 0.002, y + h, z + v, green, h);
    ix.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
    for (let i = 0; i < 6; i++) {
      const theta = a + i * 2.41;
      const f = i * 0.12 + 0.07,
        len = (0.84 - f * 0.45) * h * (0.19 + rng() * 0.26);
      const dx = Math.cos(theta) * len,
        dz = Math.sin(theta) * len;
      const baseY = y + h * f;
      const bright: RGB = [0.025, 0.061, 0.048];
      const p = point(x + u * f, baseY, z + v * f, green, h * f);
      point(
        x + u * f + 0.48 * dx + 0.145 * dz,
        baseY + 0.35 * len,
        z + v * f + 0.48 * dz - 0.145 * dx,
        bright,
        h * f
      );
      point(x + u * f + 0.56 * dx, baseY + 0.44 * len, z + v * f + 0.56 * dz, green, h * f);
      point(
        x + u * f + 0.48 * dx - 0.145 * dz,
        baseY + 0.35 * len,
        z + v * f + 0.48 * dz + 0.145 * dx,
        bright,
        h * f
      );
      point(x + u * f + dx, baseY + 0.16 * len, z + v * f + dz, green, h * f);
      ix.push(p, p + 1, p + 2, p, p + 2, p + 3, p + 2, p + 1, p + 4, p + 3, p + 2, p + 4);
    }
    if (!bloom) return;
    const r = 0.014 + rng() * 0.017;
    const ivory: RGB = [0.49, 0.54, 0.52];
    const gold: RGB = [0.81, 0.44, 0.062];
    const incline = rng() * 0.54 + 0.07;
    const petal = (t: number, l: number, rise: number, c: RGB) => {
      const w = r * l * Math.sin(t);
      return point(x + u + r * l * Math.cos(t), y + h + w * incline + r * rise, z + v + w + rise * r * 0.21, c, h);
    };
    for (let i = 0; i < 10; i++) {
      const t = a + 0.6283 * i;
      const j = petal(t, 0, 0.15, gold);
      petal(t - 0.51, 0.29, 0, gold);
      petal(t + 0.51, 0.29, 0, gold);
      petal(t - 0.19, 1, 0.25, ivory);
      petal(t + 0.19, 1, 0.24, ivory);
      ix.push(j, j + 1, j + 2, j + 1, j + 3, j + 2, j + 2, j + 3, j + 4);
    }
  }
  for (let i = 0; i < 350; i++) {
    const d = 1.1 + rng() ** 1.22 * 9.1;
    const s = (rng() < 0.5 ? -1 : 1) * (0.84 + rng() * 0.41);
    const x = lane(d) + s * shoulder(d);
    const patch = Math.cos(d * 4.1 + s * 0.79);
    meadow(x, bank(d, s), -d, (0.11 + 0.24 * rng()) * (1 + 0.33 * patch), patch > 0.58 && rng() < 0.57);
  }

  for (let i = 0; i < 1230; i++) {
    const d = 1.3 + rng() ** 1.66 * 9.6;
    const s = (rng() < 0.5 ? -1 : 1) * (0.17 * rng() + 0.86 * Math.sqrt(rng()));
    const x = lane(d) + s * shoulder(d),
      y = bank(d, s);
    const r = (0.003 + 0.029 * rng() ** 4) * (0.32 + 0.94 * s * s);
    const shade = 0.033 + 0.116 * rng() ** 2;
    const c: RGB = [shade, shade * 0.92, shade * 0.86];
    const k = point(x, y + 0.58 * r, -d, c);
    for (let j = 0; j < 5; j++) {
      const a = j * 1.2566 + 1.8 * s;
      point(x + r * Math.cos(a), y - 0.003, -d + 0.69 * r * Math.sin(a), c);
      ix.push(k, k + 1 + j, k + 1 + ((j + 1) % 5));
    }
  }
  // Tapered packed-earth banks divide the paddies, with shorter grass on
  // their crests. Break each strip where the road or the farmyard cuts it.
  const profile = [
    [-1, -0.09], [-0.75, 0.09], [-0.53, 0.19], [0, 0.235], [0.53, 0.19], [0.75, 0.09], [1, -0.09],
  ];
  function divider(cut: number, across: boolean) {
    let prev = -1;
    const reach = across ? 62 : 36;
    for (let s = across ? -reach : 0; s < reach; s += 0.18) {
      const at = (offset: number) => across ? fieldPoint(s, cut + offset) : fieldPoint(cut + offset, s);
      const { x, depth } = at(0);
      if (depth < 1 || depth > 32 || Math.abs(x) > depth * fieldSpan + 1 || !inPlot(x, depth, across ? 0.05 : bankRadius)) {
        prev = -1;
        continue;
      }
      const base = pos.length / 3;
      const lift = 0.021 * Math.sin(s * 2.1) + 0.032 * rng();
      for (let i = 0; i < profile.length; i++) {
        const [w, y] = profile[i];
        const p = at(w * bankRadius + 0.027 * Math.cos(s * 1.2) + 0.018 * rng());
        const shade = 0.56 + 0.4 * rng();
        const k = point(p.x, y + lift, -p.depth, y > 0.15
          ? [0.084 * shade, 0.093 * shade, 0.051 * shade]
          : [0.046 * shade, 0.039 * shade, 0.027 * shade], -1);
        if (prev >= 0 && i > 0) ix.push(prev + i - 1, prev + i, k, prev + i - 1, k, k - 1);
      }
      prev = base;
      // Irregular grassy edges keep the narrow ridge from reading as a pipe.
      const blades = depth < 12 ? 19 : 6;
      for (let i = 0; i < blades; i++) {
        const side = (rng() - 0.5) * 0.40;
        const tuft = at(side);
        const x0 = tuft.x + 0.16 * (rng() - 0.5);
        const y0 = 0.203 + lift - Math.abs(side) * 0.28;
        const z0 = -tuft.depth + 0.16 * (rng() - 0.5);
        const h = 0.045 + 0.14 * rng() ** 2;
        const green: RGB = [0.013, 0.028, 0.009];
        const k = point(x0 - 0.008, y0, z0, green);
        point(x0 + 0.008, y0, z0, green);
        point(x0 + (rng() - 0.5) * 0.14, y0 + h, z0 + (rng() - 0.5) * 0.17,
          [0.09, 0.124, 0.052], h * 1.8);
        ix.push(k, k + 1, k + 2);
      }
    }
  }
  for (const v of crossBanks) divider(v, true);
  for (const u of longBanks) divider(u, false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  g.setAttribute('wind', new THREE.Float32BufferAttribute(wind, 1));
  g.setIndex(ix);
  g.computeVertexNormals();
  scene.add(
    new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        uniforms,
        vertexShader: vertex,
        fragmentShader: fragment,
        vertexColors: true,
        side: THREE.DoubleSide,
      })
    )
  );
}
