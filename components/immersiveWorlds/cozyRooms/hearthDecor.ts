import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { noise3 } from '../shared/render/noise';
import { taperedTube } from './geometry';

/*
 * What dresses the hearth room: an evergreen garland with small lights woven
 * into it, a window onto a blue evening, a painting and the steam of a mug.
 * Everything solid is ordinary lit geometry, so the fire shapes it too.
 */

type Random = () => number;

const tinted = (geometry: THREE.BufferGeometry, color: THREE.Color) => {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute('uv');
  const n = g.attributes.position.count, colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) colors.set([color.r, color.g, color.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (g !== geometry) geometry.dispose();
  return g;
};

/** Fir sprigs laid over one another along `path`, with cones and berries tucked in. */
export function createGarland(random: Random, path: THREE.Curve<THREE.Vector3>, sprigs: number, fullness = 1) {
  const position: number[] = [], normal: number[] = [], color: number[] = [];
  const extras: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0), a = new THREE.Vector3(), side = new THREE.Vector3(), n = new THREE.Vector3(), soft = new THREE.Vector3(0, 0.5, 0.87);
  const needle = (base: THREE.Vector3, tip: THREE.Vector3, width: number, c: THREE.Color) => {
    a.subVectors(tip, base).normalize();
    side.crossVectors(a, up).normalize();
    if (side.lengthSq() < 0.5) side.set(1, 0, 0);
    side.applyAxisAngle(a, random() * Math.PI);
    n.crossVectors(side, a).normalize();
    if (n.z < 0) { n.negate(); side.negate(); }
    n.lerp(soft, 0.5).normalize(); // a sprig is shaded as a tuft, not blade by blade
    const mid = base.clone().lerp(tip, 0.45);
    const l = mid.clone().addScaledVector(side, -width), r = mid.clone().addScaledVector(side, width);
    for (const [p, gain] of [[base, 0.50], [r, 0.9], [l, 0.9], [l, 0.9], [r, 0.9], [tip, 1.12]] as const) {
      position.push(p.x, p.y, p.z); normal.push(n.x, n.y, n.z); color.push(c.r * gain, c.g * gain, c.b * gain);
    }
  };
  const greens = ['#58794a', '#6a8a52', '#4c7052', '#7c965c'].map(c => new THREE.Color(c));
  const bark = new THREE.Color('#4a3524');
  for (let i = 0; i < sprigs; i++) {
    // More of them where the garland bends over the ends of the beam.
    const even = (i + random() * 0.8) / sprigs, t = even - 0.056 * Math.sin(even * Math.PI * 2), root = path.getPointAt(Math.min(1, t)), along = path.getTangentAt(Math.min(1, t));
    const lay = random() < 0.5 ? 1 : -1;
    const direction = along.clone().multiplyScalar(lay * (0.6 + random() * 0.5)).add(new THREE.Vector3((random() - 0.5) * 0.5, (random() - 0.44) * 0.72, 0.15 + random() * 0.55)).normalize();
    // Here and there a tuft of them trails over the edge.
    const trails = Math.floor(i / 6) % 5 === 2 && Math.abs(along.y) < 0.4;
    if (trails) { root.z += 0.080 + 0.03 * random(); direction.set(along.x * lay * (0.2 + 0.7 * random()), -0.75, 0.16 + 0.16 * random()).normalize(); }
    const length = (trails ? 0.075 + random() * 0.085 : 0.11 + random() * 0.10) * fullness, twig = 22;
    const c = greens[Math.floor(random() * greens.length)].clone().multiplyScalar(0.8 + random() * 0.45);
    const tip = root.clone().addScaledVector(direction, length); tip.y -= length * 0.16;
    needle(root, tip, 0.0022, bark);
    for (let k = 0; k < twig; k++) {
      const f = 0.08 + 0.92 * k / twig, at = root.clone().lerp(tip, f); at.y += Math.sin(f * Math.PI) * length * 0.05;
      const spin = k * 2.4 + random() * 0.6;
      const out = new THREE.Vector3(Math.cos(spin), Math.sin(spin) * 0.8 + 0.12, Math.sin(spin * 0.7)).cross(direction).normalize();
      const reach = (0.026 + random() * 0.012) * fullness * (1 - 0.35 * f);
      needle(at, at.clone().addScaledVector(out, reach).addScaledVector(direction, reach * 0.85), 0.0034, c);
    }
  }
  // The thick of it: shadowed foliage that no single needle can be told from.
  const heart = taperedTube(path.getPoints(90), t => 0.030 * fullness * (0.55 + 0.45 * THREE.MathUtils.smoothstep(Math.min(t, 1 - t), 0.07, 0.13)) * Math.sqrt(Math.min(1, t / 0.05, (1 - t) / 0.05)) * (1 + 0.45 * noise3(t * 60, 1.7, 4.2)), 260, 10);
  { const p = heart.attributes.position; for (let i = 0; i < p.count; i++) { const swell = 0.010 * noise3(p.getX(i) * 46, p.getY(i) * 46, p.getZ(i) * 46); p.setXYZ(i, p.getX(i), p.getY(i) + swell, p.getZ(i) + swell - 0.012); } heart.computeVertexNormals(); }
  extras.push(tinted(heart, new THREE.Color('#1a2615')));
  // Pine cones: overlapping scales spiralling around a core.
  const cone = (at: THREE.Vector3, size: number) => {
    const turn = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.25 + random() * 0.4, random() * 3, (random() < 0.5 ? -1 : 1) * (0.95 + random() * 0.45), 'ZXY'));
    const parts: THREE.BufferGeometry[] = [], core = new THREE.SphereGeometry(1, 14, 10); core.scale(size * 0.24, size * 0.56, size * 0.24);
    parts.push(tinted(core, new THREE.Color('#20140d')));
    const scales = 46, husk = new THREE.Color('#7d5637'), root = new THREE.Color('#2a1a10');
    for (let k = 0; k < scales; k++) {
      // Overlapping from the tip down, opening wider toward the stalk.
      const f = (k + 0.5) / scales, angle = k * 2.39996, r = size * 0.40 * Math.sin(Math.PI * (0.10 + 0.72 * (1 - f))) ** 0.8;
      const g = new THREE.SphereGeometry(1, 10, 6), long = r * 0.62 + size * 0.05, wide = size * (0.10 + 0.10 * (r / (size * 0.4)));
      g.scale(wide, size * 0.030, long);
      const p = g.attributes.position, shade = new Float32Array(p.count * 3), c = new THREE.Color(), light = 0.8 + 0.4 * random();
      for (let v = 0; v < p.count; v++) {
        const out = p.getZ(v) / long; // -1 at the core, 1 at the lip
        p.setY(v, p.getY(v) + size * 0.05 * out * out - size * 0.035 * (p.getX(v) / wide) ** 2);
        c.copy(root).lerp(husk, THREE.MathUtils.smoothstep(out, 0.05, 0.95)).multiplyScalar(light * (p.getY(v) > 0 ? 1.15 : 0.6)); shade.set([c.r, c.g, c.b], v * 3);
      }
      g.computeVertexNormals(); g.deleteAttribute('uv'); g.setAttribute('color', new THREE.BufferAttribute(shade, 3));
      g.translate(0, 0, r * 0.62); g.rotateX(-0.75 + 0.65 * (1 - f)); g.rotateY(angle); g.translate(0, size * (0.52 - f * 1.02), 0);
      parts.push(g.toNonIndexed()); g.dispose();
    }
    const merged = mergeGeometries(parts, false)!; parts.forEach(g => g.dispose());
    merged.applyMatrix4(turn); merged.translate(at.x, at.y, at.z);
    extras.push(merged);
  };
  for (const t of [0.07, 0.24, 0.39, 0.63, 0.8, 0.95]) cone(path.getPointAt(t).add(new THREE.Vector3(0, 0.03, 0.075)), 0.085 + random() * 0.025);
  for (const t of [0.13, 0.31, 0.46, 0.55, 0.71, 0.88]) for (let k = 0; k < 6; k++) {
    const g = new THREE.SphereGeometry(0.011 + random() * 0.004, 12, 8), p = path.getPointAt(Math.min(1, t + (random() - 0.5) * 0.022));
    const root = new THREE.Vector3(p.x, p.y - 0.01, p.z + 0.03), at = new THREE.Vector3(p.x + (random() - 0.5) * 0.02, p.y + 0.004 + random() * 0.034, p.z + 0.075 + random() * 0.035);
    needle(root, at, 0.0016, bark); needle(at, root, 0.0016, bark);
    g.translate(at.x, at.y, at.z);
    extras.push(tinted(g, new THREE.Color('#8e2a1e').multiplyScalar(0.8 + random() * 0.4)));
  }
  const needles = new THREE.BufferGeometry();
  needles.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  needles.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  needles.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  const props = mergeGeometries(extras, false)!; extras.forEach(g => g.dispose());
  return { needles, props };
}

/** Warm-white bulbs at given points: a round bright core inside a small soft halo. */
export function createBulbs(points: THREE.Vector3[], random: Random, time: { value: number }) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  geometry.setAttribute('glow', new THREE.Float32BufferAttribute(points.flatMap(() => [0.62 + random() ** 1.4 * 0.48, random() * 6.28]), 2));
  const uniforms = { uTime: time, uHeight: { value: 900 } };
  const bulbs = new THREE.Points(geometry, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec2 glow; uniform float uTime, uHeight; varying float vGlow;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        vec4 nearer = projectionMatrix * vec4(mv.xy, mv.z + 0.07, 1.0); gl_Position.z = nearer.z / nearer.w * gl_Position.w; // no needle cuts through the glow
        gl_PointSize = 0.170 * glow.x * uHeight * projectionMatrix[1][1] / -mv.z;
        vGlow = glow.x * (0.93 + 0.07 * sin(uTime * 0.6 + glow.y));
      }`,
    fragmentShader: `varying float vGlow;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 4.0;
        // A few pixels across, a plateau of light comes out square: only a small hot heart on a long slope reads as round.
        float few = smoothstep(0.05, 0.13, fwidth(r)), core = exp(-r * r * mix(60.0, 34.0, few)) * mix(1.0, 0.42, few);
        // The glass itself: a small drop with an edge, hanging from its cap.
        vec2 q = (gl_PointCoord - 0.5) * 4.0; q.x *= 1.0 + 1.1 * smoothstep(0.02, -0.24, q.y); float px = fwidth(r);
        float glass = 1.0 - smoothstep(0.205 - px, 0.205 + px, length(q * vec2(1.12, 0.86)));
        glass = mix(glass, 0.42 * exp(-r * r * 15.0), few);
        float halo = (0.42 * exp(-r * r * 7.0) + 0.30 * exp(-r * 2.6)) * (1.0 - smoothstep(1.1, 2.0, r));
        gl_FragColor = vec4((vec3(4.6, 3.1, 1.6) * core + vec3(1.5, 0.80, 0.27) * glass + vec3(0.86, 0.36, 0.10) * halo) * vGlow, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  const size = new THREE.Vector2();
  bulbs.onBeforeRender = renderer => { const target = renderer.getRenderTarget(); uniforms.uHeight.value = 0.5 * (target ? target.height : renderer.getDrawingBufferSize(size).y); };
  bulbs.renderOrder = 4; bulbs.name = 'hearth-fairy-lights';
  return bulbs;
}

/** The blue hour behind glass: sky, a few stars and pine ridges sinking into mist, with real parallax. */
export function createEveningPane(width: number, height: number, time: { value: number }) {
  return new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.ShaderMaterial({
    uniforms: { uTime: time, uFlakes: { value: 1 } },
    vertexShader: `varying vec3 vRay; varying vec2 vPane;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vRay = world.xyz - cameraPosition; vPane = uv;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: `uniform float uTime, uFlakes; varying vec3 vRay; varying vec2 vPane;
      float h1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
      float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n1(float x) { float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h1(i), h1(i + 1.0), f); }
      // One stand of firs: a ridge line, and trees whose boughs droop and thin out unevenly.
      float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y); }
      // x: trees, y: snow lying on their boughs, z: the white slope they stand on.
      vec3 pines(vec2 p, float scale, float ground, float seed, float soft) {
        float w = fwidth(p.x) * scale * 0.7 + soft, cover = 0.0, snow = 0.0;
        vec2 q = p * scale;
        float hill = ground * scale + (n1(q.x * 0.17 + seed) - 0.5) * 1.6;
        for (int k = -2; k <= 2; k++) {
          float id = floor(q.x) + float(k), r = h1(id + seed * 13.0), r2 = h1(id * 1.7 + seed * 7.0);
          float cx = id + 0.5 + (r - 0.5) * 0.9, tall = 1.3 + 2.6 * r2 * r2 + 0.5 * r;
          float dx = q.x - cx, side = dx < 0.0 ? 3.0 : 11.0, far = abs(dx);
          // Boughs droop from the trunk in uneven whorls and fray at their ends.
          float y = (q.y - hill) / tall, reach = max(1.0 - y, 0.0), climb = (y * tall + far * 0.62) * 6.5 + r * 40.0;
          climb += 1.7 * n1(climb * 0.55 + side);
          float whorl = fract(climb), lot = h1(floor(climb) + side + r * 9.0);
          float fray = mix(0.5, n2(vec2(dx * 19.0, q.y * 19.0) + seed), (1.0 - smoothstep(0.02, 0.10, w - soft)));
          float spread = (0.05 * smoothstep(0.0, 0.1, reach) + reach * (0.27 + 0.13 * r)) * (0.66 + 0.40 * lot) * (1.0 - 0.34 * whorl) * (0.80 + 0.40 * fray);
          float tree = step(y, 1.0) * smoothstep(w, -w, far - spread);
          if (tree > cover) snow = smoothstep(0.02, 0.34, whorl) * (1.0 - smoothstep(0.34, 0.86, whorl + 0.34 * (fray - 0.5))) * (0.30 + 0.70 * smoothstep(0.22, 0.80, fray + 0.30 * (lot - 0.5))) * smoothstep(0.02, 0.60, far / max(spread, 0.02)) * (dx < 0.0 ? 0.95 : 0.46); // the moon stands to the left
          cover = max(cover, tree);
        }
        return vec3(cover, snow, smoothstep(w, -w, q.y - hill));
      }
      // Share of a pixel px wide that a bar of half-width w covers, however thin the bar.
      float bar(float d, float w, float px) { return clamp((w - d) / px + 0.5, 0.0, 1.0) - clamp((-w - d) / px + 0.5, 0.0, 1.0); }
      float slope(float x) { return 0.064 + (n1((x + 0.405) * 3.4 + 21.0) - 0.5) * 0.08; }
      float brow(float x) { return slope(x) - 0.0170 - 0.0035 * n1(x * 17.0); }
      void main() {
        vec3 d = normalize(vRay);
        vec2 p = d.xy / -d.z;
        float up = clamp((p.y - 0.02) / 0.42, 0.0, 1.0);
        vec3 sky = mix(vec3(0.150, 0.235, 0.400), vec3(0.040, 0.085, 0.215), smoothstep(0.0, 0.7, up));
        sky = mix(sky, vec3(0.014, 0.036, 0.115), smoothstep(0.5, 1.0, up));
        sky += vec3(0.115, 0.075, 0.085) * exp(-up * 7.0);
        // Long thin cloud, lit from below by the last of the light.
        float veil = 0.55 * n2(p * vec2(4.2, 19.0) + vec2(uTime * 0.006, 3.0)) + 0.30 * n2(p * vec2(11.0, 47.0) + 9.0) + 0.15 * n2(p * vec2(31.0, 88.0));
        sky = mix(sky, vec3(0.205, 0.255, 0.390) - vec3(0.030, 0.050, 0.070) * up, 0.62 * smoothstep(0.44, 0.76, veil) * smoothstep(0.02, 0.22, up));
        vec2 cell = floor(p * 46.0), f = fract(p * 46.0) - 0.5;
        float r = h2(cell);
        vec2 o = (vec2(h2(cell + 3.1), h2(cell + 7.7)) - 0.5) * 0.6;
        float star = exp(-dot(f - o, f - o) * 260.0) * step(0.93, r) * smoothstep(0.35, 0.8, up);
        sky += vec3(0.8, 0.9, 1.0) * star * (0.8 + 0.2 * sin(uTime * 0.7 + r * 90.0)) * 1.4;
        vec3 color = sky;
        // Ridges recede into mist; snow lies along the boughs of the nearer trees. Four samples a pixel keep the boughs whole.
        vec2 stepX = dFdx(p), stepY = dFdy(p); color = vec3(0.0); float across = 0.9 * length(stepX), upright = 0.9 * length(stepY);
        for (int i = 0; i < 4; i++) {
          vec2 q = p + (i == 0 ? -0.375 * stepX - 0.125 * stepY : i == 1 ? 0.125 * stepX - 0.375 * stepY : i == 2 ? 0.375 * stepX + 0.125 * stepY : -0.125 * stepX + 0.375 * stepY);
          vec3 c = sky, stand = pines(q, 58.0, 0.118, 3.0, 0.10);
          c = mix(c, vec3(0.112, 0.170, 0.285), max(stand.x, stand.z) * 0.60);
          c = mix(c, vec3(0.155, 0.220, 0.340), 0.60 * exp(-pow(abs((q.y - 0.105) * 14.0), 2.0)));
          stand = pines(q + vec2(0.13, 0.0), 33.0, 0.098, 8.0, 0.040);
          c = mix(c, mix(vec3(0.060, 0.098, 0.176), vec3(0.215, 0.275, 0.392), stand.y * 0.9), stand.x * 0.90);
          c = mix(c, vec3(0.150, 0.205, 0.315), stand.z);
          c = mix(c, vec3(0.135, 0.190, 0.298), 0.50 * exp(-pow(abs((q.y - 0.080) * 22.0), 2.0)));
          // Someone is home across the valley: a snowed-in roof and one lit window.
          vec2 hut = q - vec2(-0.5915, 0.1000);
          float knoll = 0.0958 - 1.6 * hut.x * hut.x + 0.0030 * n1(q.x * 60.0) - q.y; // on a rise of its own
          c = mix(c, mix(vec3(0.225, 0.285, 0.400), vec3(0.150, 0.205, 0.315), smoothstep(0.0, 0.016, knoll)), 0.92 * smoothstep(-0.0008, 0.0008, knoll));
          // Seen from its corner: a log gable, the long side under a deep roof, a chimney with the stove going.
          vec2 gb = hut - vec2(-0.0078, 0.0);
          float pitch = 0.0112 - 1.14 * abs(gb.x), climb = (hut.y - 0.0040) / 0.0072;
          float gable = step(abs(gb.x), 0.0056) * step(-0.0062, hut.y) * step(hut.y, pitch), flank = step(-0.0022, hut.x) * step(hut.x, 0.0142) * step(-0.0062, hut.y) * step(hut.y, 0.0044);
          float roof = step(0.0, climb) * step(climb, 1.0) * step(mix(-0.0018, -0.0078, climb), hut.x) * step(hut.x, mix(0.0158, 0.0118, climb)), verge = step(abs(pitch - hut.y - 0.0002), 0.0011) * step(abs(gb.x), 0.0068);
          float logs = 0.80 + 0.36 * smoothstep(0.15, 0.6, fract(hut.y * 640.0)), stack = step(abs(hut.x - 0.0062), 0.0013) * step(0.0060, hut.y) * step(hut.y, 0.0150);
          // The smoke leans off down the valley and frays.
          float rise = (hut.y - 0.0150) / 0.0520, blown = hut.x - 0.0062 - 0.0200 * rise * rise - 0.0032 * rise * sin(rise * 9.0 - uTime * 0.35), broad = 0.0011 + 0.0068 * rise;
          c = mix(c, vec3(0.265, 0.310, 0.415), 0.55 * step(0.0, rise) * max(1.0 - rise, 0.0) * exp(-blown * blown / (broad * broad)) * (0.45 + 0.85 * n2(vec2(blown * 260.0, rise * 11.0 - uTime * 0.30))));
          c = mix(c, vec3(0.050, 0.050, 0.066), stack); c = mix(c, vec3(0.330, 0.395, 0.515), stack * step(0.0139, hut.y));
          c = mix(c, vec3(0.074, 0.060, 0.064) * logs, flank); c = mix(c, vec3(0.046, 0.046, 0.064) * logs, gable);
          c = mix(c, mix(vec3(0.225, 0.285, 0.400), vec3(0.350, 0.415, 0.535), climb) * (0.92 + 0.16 * n2(hut * vec2(900.0, 500.0))), roof);
          c = mix(c, vec3(0.120, 0.150, 0.225), roof * (1.0 - smoothstep(0.0, 0.16, climb)) * 0.7); // the shaded lip of the snow
          c = mix(c, vec3(0.345, 0.410, 0.530), verge);
          vec2 one = abs(gb - vec2(0.0, 0.0006)) - vec2(0.0019, 0.0021), two = abs(vec2(abs(hut.x - 0.0060) - 0.0046, hut.y - 0.0002)) - vec2(0.0015, 0.0019);
          float panes = max(step(max(one.x, one.y), 0.0) * (1.0 - 0.65 * step(abs(gb.x), 0.00032)), step(max(two.x, two.y), 0.0)), door = step(abs(hut.x - 0.0060), 0.0014) * step(hut.y, 0.0022) * flank;
          c = mix(c, vec3(0.034, 0.030, 0.038), door);
          c = mix(c, vec3(1.10, 0.56, 0.17) * (0.80 + 0.35 * smoothstep(0.0022, -0.0016, hut.y)), panes);
          // Lamplight lies on the snow below the windows, and hangs a little in the frosty air.
          vec2 near1 = (hut - vec2(-0.0078, -0.0095)) * vec2(1.0, 1.9), near2 = (hut - vec2(0.0060, -0.0100)) * vec2(0.62, 1.9);
          c += vec3(0.52, 0.225, 0.055) * (exp(-dot(near1, near1) * 52000.0) + 1.15 * exp(-dot(near2, near2) * 52000.0)) * step(hut.y, -0.0055) + vec3(0.135, 0.056, 0.014) * exp(-dot(hut, hut) * 5200.0);
          stand = pines(q + vec2(0.405, 0.0), 20.0, 0.064, 21.0, 0.014);
          c = mix(c, mix(vec3(0.028, 0.049, 0.092), vec3(0.265, 0.330, 0.455), stand.y), stand.x * 0.95);
          // The near slope: wind-laid drifts, bluer toward its foot.
          float crest = slope(q.x), down = clamp((crest - q.y) / 0.052, 0.0, 1.0);
          float drift = n2(vec2(q.x * 26.0 + 9.0 * down, q.y * 70.0 + q.x * 22.0)) * 0.62 + n2(vec2(q.x * 90.0, q.y * 210.0 + q.x * 60.0)) * 0.38;
          // Hollows lie in the blue shade of the drift before them, whose lip catches the moon.
          float wave = q.y * 34.0 + 3.0 * n1(q.x * 5.0 + 4.0) + 1.6 * n2(q * vec2(9.0, 20.0)), lip = fract(wave);
          drift += 0.20 * (smoothstep(0.0, 0.75, lip) * (1.0 - smoothstep(0.84, 1.0, lip)) - 0.45) * smoothstep(0.10, 0.45, down);
          c = mix(c, mix(vec3(0.235, 0.295, 0.410), vec3(0.122, 0.166, 0.262), smoothstep(0.0, 1.0, down)) * (0.62 + 0.74 * drift), stand.z);
          // A pasture fence half buried in it: posts not quite plumb, straight rails nailed from one to the next.
          float bay = (q.x + 0.4) / 0.0205, post = floor(bay + 0.5), off = (bay - post) * 0.0205, lean = 0.34 * (h1(post) - 0.5);
          float up = q.y - brow(post * 0.0205 - 0.4), tall = 0.0112 + 0.0052 * h1(post + 4.0);
          float span = floor(bay), rail = q.y - mix(brow(span * 0.0205 - 0.4), brow((span + 1.0) * 0.0205 - 0.4), bay - span), tilt = (bay - span - 0.5) * 0.0052, sag = 0.0011 * (1.0 - 4.0 * (bay - span - 0.5) * (bay - span - 0.5)) * h1(span + 2.0);
          float low = rail - 0.0044 + sag - tilt * (h1(span) - 0.5), high = rail - 0.0092 + sag - tilt * (h1(span + 7.0) - 0.5) + step(0.80, h1(span + 31.0)); // here and there the upper rail has come down
          float wood = max(max(bar(low, 0.00082, upright), bar(high, 0.00082, upright)), bar(off - lean * up, 0.00125, across) * step(-0.004, up) * step(up, tall));
          c = mix(c, vec3(0.058, 0.078, 0.122), wood * (0.62 + 0.26 * n2(q * vec2(420.0, 160.0))));
          // Snow lies along every top edge.
          float cap = max(max(bar(low - 0.0012, 0.0004, upright), bar(high - 0.0012, 0.0004, upright)), bar(off - lean * up, 0.0017, across) * step(tall, up) * step(up, tall + 0.0014));
          c = mix(c, vec3(0.270, 0.330, 0.440), cap);
          color += 0.25 * c;
        }
        // A few flakes drifting down, near and far.
        for (int k = 0; k < 3; k++) {
          float z = k == 0 ? 40.0 : k == 1 ? 24.0 : 13.0, far = float(k) * 0.5;
          vec2 s = p * z + vec2(0.35 * sin(uTime * 0.21 + float(k)) + far * 3.3, uTime * mix(0.60, 0.42, far));
          vec2 c = floor(s); s = fract(s) - 0.5;
          float lot = h2(c + 4.4), grain = h2(c + 6.3);
          vec2 at = (vec2(h2(c + 1.7), h2(c + 9.2)) - 0.5) * 0.7;
          at.x += 0.12 * sin(uTime * 0.6 + lot * 40.0);
          float size = mix(0.034, 0.088, grain * grain), soft = mix(0.32, 0.0, h2(c + 2.9));
          color += uFlakes * vec3(0.30, 0.37, 0.48) * smoothstep(size, size * soft, length(s - at)) * step(0.60, lot) * mix(0.34, 0.62, far) * (0.45 + 0.75 * h2(c + 8.8)) * (0.5 + 0.5 * soft + 0.4 * (1.0 - grain));
        }
        // Frost grown in from the lower corners of every pane.
        vec2 q = fract(vPane * vec2(2.0, 3.0)), corner = vec2(min(q.x, 1.0 - q.x) * ${(width / 2).toFixed(3)}, q.y * ${(height / 3 * 1.2).toFixed(3)});
        float fern = 0.55 * n2(vPane * 26.0) + 0.30 * n2(vPane.yx * 61.0) + 0.15 * n2(vPane * 140.0);
        color = mix(color, vec3(0.200, 0.265, 0.380) * (0.75 + 0.5 * fern), 0.34 * (1.0 - smoothstep(0.020, 0.095, length(corner) - 0.09 * (fern - 0.5))));
        // The lit room, faintly mirrored in old glass.
        vec2 g = (vPane - vec2(0.80, 0.26)) * vec2(1.0, 1.3);
        color += vec3(0.052, 0.025, 0.010) * exp(-dot(g, g) * 14.0) + vec3(0.012, 0.007, 0.004);
        gl_FragColor = vec4(color * 0.92, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
}

/** Steam curling off a hot drink; `mesh` is a small upright card. */
export function createSteam(noise: THREE.Data3DTexture, time: { value: number }) {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, premultipliedAlpha: true, side: THREE.DoubleSide,
    uniforms: { uNoise: { value: noise }, uTime: time },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `precision highp sampler3D; uniform sampler3D uNoise; uniform float uTime; varying vec2 vUv;
      void main() {
        vec2 p = vec2((vUv.x - 0.5) * 1.8, vUv.y); float t = uTime, a = 0.0;
        // Two strands wind about each other as one soft curl that widens and is gone.
        for (int i = 0; i < 2; i++) {
          float k = float(i), up = p.y;
          float drift = (texture(uNoise, vec3(0.2 + k * 0.31, up * 0.30 - t * 0.045, t * 0.012 + k * 0.17)).r - 0.5) * 1.05 * up
            + 0.215 * sin(up * (7.4 + 1.3 * k) - t * (0.46 + 0.05 * k) + k * 1.5) * smoothstep(0.0, 0.30, up);
          float off = p.x - (k - 0.5) * 0.075 * (1.0 - 0.3 * up) - drift, wide = 0.095 + 0.23 * up;
          float dense = texture(uNoise, vec3(off * 0.6 + k * 0.37, up * 0.36 - t * 0.066, 0.3 + t * 0.01)).g;
          float tall = 0.62 + 0.38 * sin(t * 0.21 + k * 2.4);
          a += exp(-off * off / (wide * wide)) * smoothstep(0.26, 0.70, dense) * smoothstep(0.02, 0.46, up) * pow(max(1.0 - up / (0.34 + 0.32 * tall), 0.0), 1.6);
        }
        a *= 0.62 * (1.0 - smoothstep(0.60, 0.88, abs(p.x)));
        gl_FragColor = vec4(vec3(0.72, 0.54, 0.40) * a, a * 0.16);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  return material;
}

/** Where a tied-back curtain is held, as a share of its drop. */
export const CURTAIN_TIE = 0.6;
export const CURTAIN_PLEATS = 5;
/** How far a fold stands forward, by its height on the drop. */
export const CURTAIN_DEPTH = (drop: number) => 0.0115 + 0.0105 * drop;

/** Curtain drawn to its outer edge (-1 left, 1 right) and held there by a tie: deep, uneven folds. */
export function curtainSurface(x0: number, x1: number, top: number, bottom: number, z: number, seed: number, outer: -1 | 1, tie = CURTAIN_TIE, drawn = 0.56) {
  return (u: number, v: number, target: THREE.Vector3) => {
    const drop = 1 - v, away = drop - tie;
    const held = Math.exp(-((away / (away < 0 ? 0.26 : 0.20)) ** 2)), width = 1 - drawn * held;
    // Gathers differ in width and depth, drift as they fall, and some die out on the way.
    const run = u + (0.250 * noise3(u * 3.4, seed, 3) + 0.115 * noise3(u * 2.5, v * 2.4, seed)) * Math.min(1, drop * 5);
    const deep = (0.76 + 0.70 * noise3(run * 5, v * 1.3, seed + 2) * Math.min(1, drop * 5)) * (1 - 0.62 * held);
    const wave = -Math.cos(run * CURTAIN_PLEATS * Math.PI * 2), pinch = Math.exp(-((drop / 0.05) ** 2)); // pleats are pinched at the heading
    const folds = (wave + 0.12 * Math.sin(run * 71 + seed * 3 + v * 1.2) * (1 - pinch) * (1 - THREE.MathUtils.smoothstep(drop, 0.72, 0.95))) * deep * (1 - 0.35 * pinch) + 0.42 * held * Math.sin(u * 53 + seed + 2.2 * noise3(u * 6, v * 5, seed));
    const x = outer < 0 ? x0 + (x1 - x0) * u * width : x1 - (x1 - x0) * (1 - u) * width;
    const inner = outer < 0 ? u : 1 - u; // the free edge hangs in a slack curve above the tie
    const sag = away < 0 ? -0.05 * inner * held : 0;
    target.set(x + 0.030 * drop * noise3(v * 2.1, seed + u * 0.8, 14), top + (bottom - top) * drop + sag + drop ** 6 * (0.017 * folds + 0.020 * noise3(u * 2.2, seed, 9)), z + folds * CURTAIN_DEPTH(drop) + noise3(u * 4, v * 3, seed + 5) * 0.012);
  };
}

/**
 * A stuffed leather pouf: wedges meeting at a button, a band of side panels, piped
 * seams between them. The seams are real geometry, so they stay clean at any distance.
 */
export function createPouf(radius: number, height: number) {
  const gores = 12, around = 192, rows = 44, tuft = 0.022;
  const surface = (turn: number, fall: number, target: THREE.Vector3, proud = 0) => {
    // fall: 0 at the button, 1 on the floor. A flat crown, full sides, tucked under.
    const phi = fall * Math.PI, bow = Math.abs(Math.sin(turn * gores / 2)), swell = 1 - (1 - bow) ** 2.4;
    const flank = Math.abs(Math.sin(phi)) ** 0.54, crown = Math.sign(Math.cos(phi)) * Math.abs(Math.cos(phi)) ** 0.60;
    const near = THREE.MathUtils.smoothstep(flank, 0.05, 0.55);
    const slack = 1 + 0.020 * noise3(Math.cos(turn) * 2.2, fall * 3, Math.sin(turn) * 2.2) + 0.006 * noise3(Math.cos(turn) * 7, fall * 11, Math.sin(turn) * 7);
    const r = radius * flank * (1 - 0.010 * (1 - swell) * near) * slack + proud * near;
    const y = height / 2 * crown * (1 - 0.022 * (1 - swell) * near * (crown > 0 ? 1 : 0)) - (crown > 0 ? tuft * Math.exp(-((r / 0.075) ** 2)) : 0) + proud * (1 - near);
    return target.set(Math.cos(turn) * r, y, Math.sin(turn) * r);
  };
  const v = new THREE.Vector3();
  const hide = new THREE.PlaneGeometry(1, 1, around, rows), p = hide.attributes.position, uv = hide.attributes.uv;
  for (let i = 0; i < p.count; i++) { surface(-uv.getX(i) * Math.PI * 2, 1 - uv.getY(i), v); p.setXYZ(i, v.x, v.y, v.z); }
  hide.deleteAttribute('uv'); hide.computeVertexNormals();
  const n = hide.attributes.normal; // close the seam where the sheet meets itself
  for (let j = 0; j <= rows; j++) {
    const a = j * (around + 1), b = a + around;
    v.set(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z); n.setXYZ(b, v.x, v.y, v.z);
  }
  const seams: THREE.BufferGeometry[] = [];
  for (let k = 0; k < gores; k++) {
    const points = Array.from({ length: 34 }, (_, i) => surface(k / gores * Math.PI * 2, 0.045 + i / 33 * 0.80, new THREE.Vector3(), 0.0015));
    seams.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 66, 0.0036, 8, false));
  }
  for (const fall of [0.285, 0.70]) {
    const ring = Array.from({ length: 96 }, (_, i) => surface(i / 96 * Math.PI * 2, fall, new THREE.Vector3(), 0.0015));
    seams.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, true), 192, 0.0040, 8, true));
  }
  const piping = mergeGeometries(seams, false)!; seams.forEach(g => g.dispose());
  piping.deleteAttribute('uv');
  return { hide, piping, buttonY: height / 2 - tuft };
}

/** Sparks: a few, slow, never a burst. */
export function createSparks(time: { value: number }, random: Random) {
  const count = 26, seeds = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) seeds.set([(random() - 0.5) * 0.9, (random() - 0.5) * 0.3, random(), 0.5 + random() * 0.5], i * 4);
  const sparkGeometry = new THREE.BufferGeometry();
  sparkGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  sparkGeometry.setAttribute('seed', new THREE.BufferAttribute(seeds, 4));
  const sparkMaterial = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    // Only their light is added. The target's alpha says how much of the wall shows: a spark that wrote its whole square there would print the shade between the bricks onto the fire.
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, uniforms: { uTime: time, uPixel: { value: 1 } },
    vertexShader: `uniform float uTime, uPixel; attribute vec4 seed; varying float vGlow, vSize; varying vec2 vLean;
      void main() {
        float clock = uTime * 0.40 * seed.w + fract(seed.z * 5.31 + seed.x * 3.7), life = fract(clock);
        vec3 p = vec3(seed.x * (1.0 - 0.45 * life), 0.34 + (1.25 * life + 0.45 * life * (1.0 - life)) * (0.75 + 0.5 * fract(seed.z * 17.3)), -3.49 + seed.y);
        p.x += sin(uTime * 1.7 * seed.w + seed.z * 40.0) * 0.10 * life + sin(life * (9.0 + 5.0 * seed.w) + seed.z * 61.0) * 0.055 * life + sin(seed.z * 91.0) * 0.22 * life;
        p.z += cos(uTime * 0.53 + seed.z * 23.0) * 0.04 * life;
        float alight = step(0.74, fract(seed.z * 7.13 + floor(clock) * 0.618));
        vGlow = alight * smoothstep(0.36, 0.60, life) * 2.0 * pow(max(1.0 - life, 0.0), 1.4);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vSize = 14.0; float lean = 0.75 * sin(uTime * 1.3 * seed.w + seed.z * 51.0); vLean = vec2(sin(lean), cos(lean));
        vGlow *= 0.55 + 0.75 * fract(seed.z * 31.7);
        gl_PointSize = vSize * uPixel;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying float vGlow, vSize; varying vec2 vLean; void main() {
      // A hot fleck drawn out along its path, in a small red halo.
      vec2 q = (gl_PointCoord - 0.5) * vSize; q = vec2(q.x * vLean.y + q.y * vLean.x, q.y * vLean.y - q.x * vLean.x);
      float hot = exp(-0.5 * (q.x * q.x / 0.42 + q.y * q.y / 2.6)), halo = exp(-0.5 * dot(q, q) / 4.8);
      gl_FragColor = vec4((vec3(5.6, 1.75, 0.32) * hot + vec3(3.0, 0.50, 0.05) * 0.16 * halo) * vGlow * 0.80 * (1.0 - smoothstep(0.36, 0.5, length(gl_PointCoord - 0.5))), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  return new THREE.Points(sparkGeometry, sparkMaterial);
}

/** The flame of a candle on an upright card. */
export function createCandleFlame(time: { value: number }) {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: time },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uTime; varying vec2 vUv;
      void main(){ vec2 p = vUv - vec2(0.5, 0.0); float h = vUv.y; float w = 0.16 * sin(h * 3.14159) * (1.0 - h * 0.45) + 0.015;
        float sway = sin(uTime * 1.1 + h * 2.0) * 0.012 * h;
        float d = abs(p.x - sway) / w; float core = exp(-d * d * 2.2) * smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.75, 1.0, h));
        vec3 c = mix(vec3(1.0, 0.24, 0.03), vec3(1.0, 0.66, 0.26), smoothstep(0.12, 0.80, core) * (1.0 - 0.75 * smoothstep(0.52, 0.92, h)));
        c *= core * mix(1.1, 4.6, smoothstep(0.06, 0.34, h));
        c += vec3(0.1, 0.2, 0.9) * exp(-d * d * 1.5) * (1.0 - smoothstep(0.0, 0.18, h)) * 0.8;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  return { geometry: new THREE.PlaneGeometry(0.062, 0.098), material };
}
