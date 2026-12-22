import * as THREE from 'three';
import { bank, common, lane, output, shoulder, stream, type Valley } from './land';

const vertex = /* glsl */ `
  ${common}
  attribute float wind;
  centroid varying vec3 vColor;
  void main() {
    vec3 p = position;
    p.x += wind*(.038*sin(p.x+1.3*p.z-1.09*uSeconds)+.014*sin(p.z*2.8-2.3*uSeconds));
    vec3 n = unit(normal), v = unit(cameraPosition-p);
    if(dot(n,v)<0.) n = -n;
    float moon = moonReach(position+vec3(0.,.03,0.),.0018), face = dot(n,uMoonWay);
    vec3 l = uMoonLight*moon*(max(face,0.)+.8*max(-face,0.)*step(1e-4,wind)) + skyOn(n)*.9;
    l += lampOn(0,p,n,.5)+lampOn(1,p,n,.5)+lampOn(2,p,n,.5)+lampOn(3,p,n,.5)*besidePost(p);
    vColor = haze(color*l,p);
    gl_Position = projectionMatrix * viewMatrix * vec4(p,1.);
  }
`;
const fragment = /* glsl */ `
  centroid varying vec3 vColor;
  void main() {
    gl_FragColor = vec4(vColor,1.);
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
    const green: RGB = [0.014, 0.037, 0.022];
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
      const bright: RGB = [0.049, 0.115, 0.048];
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
    const s = (rng() < 0.5 ? -1 : 1) * (0.82 + rng() * 0.38);
    const x = lane(d) + s * shoulder(d);
    const patch = Math.cos(d * 4.1 + s * 0.79);
    meadow(x, bank(d, s), -d, (0.11 + 0.24 * rng()) * (1 + 0.33 * patch), patch > 0.58 && rng() < 0.57);
  }

  // Short, broken tufts between the two worn wheel tracks.
  for (let j = 0; j < 16; j++) {
    const start = 2.2 + rng() * 11.4;
    const drift = rng() * 0.31 - 0.155;
    const length = 0.12 + rng() * 0.64;
    for (let i = 0; i < 10; i++) {
      const d = start + length * rng();
      const s = drift + 0.10 * (rng() - 0.5);
      meadow(lane(d) + s * shoulder(d), bank(d, s) - 0.004, -d, 0.03 + 0.046 * rng(), false);
    }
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
