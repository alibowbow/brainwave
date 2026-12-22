import * as T from 'three';
import { seeded } from './noise';

type Point = [number, number, number];
type Swatch = [string, string, string];
type Position = T.Vector3;
type Clock = { value: number };
const v = (p: Point) => new T.Vector3(...p);
const tau = Math.PI * 2;
const polar = (a: number, radius: number, h: number) => new T.Vector3(Math.cos(a) * radius, h, Math.sin(a) * radius);

/**
 * Folded leaves, petals, branches and ceramics share one indexed draw.
 * Stems are tapered prisms. Each blade bends about a raised midrib and has
 * a second axis of curvature across the blade. All colours are scene-linear.
 * Wind is sampled in world space so tips stay attached to their own stalk.
 */
class Garden {
  private position: number[] = [];
  private pigment: number[] = [];
  private detail: number[] = [];
  private faces: number[] = [];
  private random: () => number;
  constructor(seed: number) { this.random = seeded(seed); }

  private vertex(p: Position, c: T.Color, gain: number, u: number, along: number, sway: number) {
    this.position.push(p.x, p.y, p.z);
    this.pigment.push(c.r * gain, c.g * gain, c.b * gain);
    this.detail.push(u, along, sway);
    return this.position.length / 3 - 1;
  }

  private quad(a: number, b: number, c: number, d: number) {
    this.faces.push(a, b, c, c, d, a);
  }

  private stem(a: Position, b: Position, radius: number, c: T.Color, sway = 0, tip = sway) {
    const axis = b.clone().sub(a).normalize();
    const side = new T.Vector3(0, 0, 1).cross(axis).normalize();
    const n = new T.Vector3().crossVectors(axis, side);
    const base = this.position.length / 3;
    for (let i = 0; i < 4; i++) {
      const d = side.clone().multiplyScalar(Math.cos(i * tau / 4)).addScaledVector(n, Math.sin(i * tau / 4));
      this.vertex(a.clone().addScaledVector(d, radius), c, .76, 2, 0, sway);
      this.vertex(b.clone().addScaledVector(d, radius * .78), c, 1, 2, 0, tip);
      const j = base + i * 2, k = base + ((i + 1) % 4) * 2;
      this.quad(j, k, k + 1, j + 1);
    }
  }

  private blade(p: Position, angle: number, len: number, w: number, height: number, arch: number,
    c: T.Color, start: number, end: number, petal = false) {
    const side = polar(angle + Math.PI / 2, w, (.5 - this.random()) * w * 1.2);
    const segments = petal ? 3 : 4;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const width = Math.pow(Math.max(0, Math.sin(t * Math.PI)), petal ? .43 : .8) * (petal ? t * 1.3 : 1.08 - t * .3);
      const mid = p.clone().add(polar(angle, len * t, height * t + arch * t * (1 - t) * 4));
      const gain = (.45 + .55 * Math.sqrt(t)) * (petal ? 1.4 : 1);
      for (let j = -1; j <= 1; j++) {
        const q = mid.clone().addScaledVector(side, j * width);
        q.y += Math.abs(j) * width * w * (petal ? .48 : -.36);
        const k = this.vertex(q, c, gain * (j ? 1 : 1.12), j, t, start + (end - start) * t);
        if (j > -1 && i > 0) this.quad(k - 4, k - 3, k, k - 1);
      }
    }
  }

  private bloom(p: Position, r: number, c: T.Color, sway: number, count = 7) {
    const a = this.random() * tau;
    for (let j = 0; j < count; j++) {
      const angle = a + tau * j / count;
      this.blade(p, angle, r * (.8 + this.random() * .3), r * .46,
        r * (.5 + .5 * Math.sin(angle) + this.random() * .4), -r * .12, c, sway, sway, true);
    }
    this.stem(p, p.clone().add(new T.Vector3(0, r * .52, 0)), .25 * r, new T.Color('#ffc453'), sway);
  }

  /** Fill an elliptical patch with loose clumps, rather than a uniform lawn. */
  meadow(at: Point, spread: [number, number], height: number, count: number, colors: Swatch, flowerSize = .078) {
    const [dark, light, petal] = colors.map(s => new T.Color(s));
    const random = this.random;
    for (let i = 0; i < count; i++) {
      const a = random() * tau, r = Math.sqrt(random());
      const root = v(at).add(new T.Vector3(spread[0] * r * Math.cos(a), 0, spread[1] * r * Math.sin(a)));
      const h = height * (.5 + .65 * random()) * (1 - .22 * r);
      const wind = h * .04;
      const tip = root.clone().add(polar(a, random() * h * .36, h));
      const c = dark.clone().lerp(light, random() ** 2);
      this.stem(root, tip, h * .0085, c, 0, wind);
      for (let k = 0; k < 5; k++) {
        const t = .08 + k * .137;
        const size = h * (.33 + .46 * random()) * (1 - t * .65);
        this.blade(root.clone().lerp(tip, t), a + k * 2.4, size * .7, size * .107,
          size * (.12 + random() * .52), size * .19, c, t * wind, wind * .64);
      }
      if (flowerSize && random() < .74) this.bloom(tip, h * flowerSize, petal.clone().lerp(new T.Color('#fff5e6'), random() * .32), wind);
    }
  }

  /** Thin, drooping sprays with alternate leaves or pendant blossom clusters. */
  branch(start: Point, end: Point, sag: number, spread: number, count: number, colors: Swatch, blooming = .3) {
    const [bark, leaf, flower] = colors.map(s => new T.Color(s));
    const random = this.random;
    let prev = v(start);
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const p = v(start).lerp(v(end), t);
      p.y -= 4 * sag * t * (1 - t) + spread * .065 * Math.sin(t * 13);
      p.z += spread * .17 * Math.sin(t * 7);
      this.stem(prev, p, spread * (.058 - .051 * t), bark);
      prev = p;
      const a = i * 2.4, scale = spread * (.35 + random() * .65);
      const tip = p.clone().add(polar(a, scale * .82, scale * (.52 - random() * 1.42)));
      this.stem(p, tip, .014 * scale, bark, 0, scale * .022);
      for (let j = 0; j < 7; j++) {
        const f = .16 + j * .136;
        const r = scale * (.27 + random() * .43);
        const c = leaf.clone().lerp(bark, random() * .45).multiplyScalar(.57 + random() * .89);
        this.blade(p.clone().lerp(tip, f), a + (j % 2 ? 1 : -1) * (1.48 - f * .94),
          r, r * .3, r * (.42 - random() * 1.24), r * .22, c, scale * .022 * f, r * .082);
      }
      if (random() < blooming) {
        for (let j = 0; j < 4; j++) {
          const q = tip.clone().add(polar(j * 2.4, scale * .14, -scale * j * .07));
          this.bloom(q, scale * .19, flower, scale * .022, 5);
        }
      }
    }
  }

  /** A small wheel-thrown vessel and its contact foot. */
  vase(at: Point, height: number, color: string, bouquet: Swatch) {
    const c = new T.Color(color);
    const rings = [[0,.24],[.04,.27],[.07,.26],[.16,.34],[.31,.39],[.48,.385],[.63,.34],[.76,.22],[.84,.15],[.96,.14],[.98,.16],[1,.16],[1,.12],[.91,.11]];
    for (let i = 0; i < rings.length; i++) {
      const [h, r] = rings[i];
      for (let j = 0; j <= 32; j++) {
        const a = tau * j / 32;
        const gain = (.23 + .76 * Math.sin(h * 2)) * (.72 + .4 * Math.sin(a + 1.7)) + .55 * Math.max(0,Math.cos(a-2)) ** 60;
        const k = this.vertex(v(at).add(polar(a, height * r, height * h)), c, i === 11 ? 1.7 : i > 11 ? .08 : gain, 2, 0, 0);
        if (i && j) this.quad(k - 34, k - 33, k, k - 1);
      }
    }
    for (let i = 0; i < 6; i++) {
      const top = v(at).add(polar(i * 2.4, height * (.44 + this.random() * .57), height * (1.48 + this.random() * .88)));
      this.branch([at[0], at[1] + .89 * height, at[2]], top.toArray(), height * .2, height * .28, 5, bouquet, .28);
    }
  }

  make(time: Clock) {
    if (!this.position.length) return;
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.position, 3));
    g.setAttribute('pigment', new T.Float32BufferAttribute(this.pigment, 3));
    g.setAttribute('blade', new T.Float32BufferAttribute(this.detail, 3));
    g.setIndex(this.faces);
    g.computeVertexNormals();
    const mesh = new T.Mesh(g, new T.ShaderMaterial({
      uniforms: { uTime: time }, side: T.DoubleSide,
      vertexShader: `
        attribute vec3 pigment, blade;
        uniform float uTime;
        varying vec2 vBlade;
        varying vec3 vColor;
        void main() {
          vec3 p = position;
          float phase = dot(p, vec3(.92, .68, .42));
          p.x += (sin(phase + .54*uTime) + .27*sin(phase*3. - 1.2*uTime)) * blade.z;
          p.y += .43*cos(phase*1.43 + .71*uTime) * blade.z;
          vec3 n = mat3(modelMatrix) * normal;
          float facing = dot(n, vec3(-.53, .79, -.3));
          vColor = pigment * (.33 + .95*max(facing,0.) + .56*max(-facing,0.));
          vBlade = blade.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.);
        }`,
      fragmentShader: `
        varying vec2 vBlade;
        varying vec3 vColor;
        void main() {
          float d = abs(vBlade.x);
          float vein = 1. - smoothstep(.01,.054+fwidth(d),d);
          float edge = smoothstep(.79,1.,d) * (1.-step(1.1,d));
          float f = vBlade.y * 10. - 2. * d;
          float fluting = sin(f*6.283) * (1. - smoothstep(.25,.55,fwidth(f)));
          gl_FragColor = vec4(vColor * (1. + .2*vein + .32*edge + .055*fluting),1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    mesh.name = 'botanical-detail';
    mesh.raycast = () => {};
    return mesh;
  }
}

export function plant(parent: T.Object3D, time: Clock, seed: number, arrange: (garden: Garden) => void) {
  const garden = new Garden(seed);
  arrange(garden);
  const mesh = garden.make(time);
  if (mesh) parent.add(mesh);
  return mesh;
}
