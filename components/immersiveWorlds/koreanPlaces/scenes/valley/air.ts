import * as THREE from 'three';
import { common, farm, gate, handLight, lamp, lane, output, shoulder, stream, type Valley } from './land';

// Irregular sheets settle at different heights over the rice.
// Depth testing against the crop breaks the fog up without a ray march.
const mistFragment = /* glsl */ `
  ${common}
  varying vec2 vUv;
  varying vec3 vWorld;
  void main(){
    vec2 st = vUv - .5;
    float t = uSeconds;
    vec2 q = vWorld.xy*vec2(.019,.061)+vec2(.03,-.04)*vWorld.z;
    vec4 curl = texture2D(uField,q-vec2(.0029,.0003)*t);
    vec4 flow = texture2D(uField,q*.68+curl.gb*.067-vec2(.0034,.0008)*t);
    float mask = sq(sat(1.-4.*dot(st,st)));
    float f = mask*(.35*flow.r+.18*flow.g+.38*curl.r+.09*curl.b);
    vec3 c = mix(vec3(.113,.286,.39),vec3(.52,.23,.067),
      .94*exp(-sq((vWorld.x-farmhouse.x+2.)*.16)-sq((vWorld.z-farmhouse.z-7.)*.118)));
    gl_FragColor = vec4(c,.203*f*f*1.5);
    ${output}
  }
`;

const gleamVertex = /* glsl */ `
  ${common}
  uniform vec2 uProjection;
  uniform float uStarPixel;
  attribute vec4 params; // world size, pulse seed, light type, drift radius
  attribute vec3 tint;
  varying vec3 vTint;
  varying vec2 vUv;
  varying float vMode;
  void main(){
    float t = uSeconds;
    float seed = params.y;
    float kind = params.z;
    float gain = 1.;
    float size = params.x;
    vec3 p = position;
    vec2 quad = uv*2.-1.;
    if(kind>2.5){
      // Inverse of sky()'s angular projection. These lights stay at infinity
      // when leaning, and retain the same centres after a lens change.
      float u = p.x-.5;
      if(abs(u)>.30) u = sign(u)*(.30-log(1.-(abs(u)-.30)/.199)/5.025);
      float az = u/(uProjection.x-.25*abs(u));
      float el = (p.y-.04)/uProjection.y;
      vec3 dir = vec3(sin(az)*cos(el),sin(el),-cos(az)*cos(el));
      vec3 view = mat3(viewMatrix)*dir*155.;
      float phase = seed + t*params.w + .45*sin(t*.94+seed*2.3);
      float crest = pow(.5+.5*sin(phase),3.);
      float pulse = crest*(.84+.16*sin(t*4.1+seed)) + .042;
      view.xy += quad * size * (.61+.49*pulse) * uStarPixel * (-view.z)/projectionMatrix[1][1];
      vUv=quad;
      vMode=kind;
      vTint=tint*pulse;
      gl_Position=projectionMatrix*vec4(view,1.);
      return;
    }
    if(kind < .5){
      float s = t*(.37+.29*fract(seed*4.2))+seed;
      vec3 drift = vec3(sin(s*1.41)+.3*sin(s*2.53),.4*cos(s*2.16)+.15*sin(s*3.24),cos(s*.93));
      p += drift*params.w;
      float tapAge = t-uTouch.z;
      vec2 d = p.xz-uTouch.xy;
      float response = exp(-.95*tapAge-.46*dot(d,d)) * min(1.,tapAge*6.);
      p.y += response*.89;
      p.xz += d*response*.43;
      // Short warm pulse and a smaller after-flash. No global strobing.
      float cycle = t*(1.1+.94*fract(seed*9.21))+seed*8.;
      float burst = pow(.5+.5*cos(cycle),4.)+.25*pow(.5+.5*cos(cycle-1.72),12.);
      gain = .006+(.95+response)*burst;
      size *= .81+.27*gain;
    }
    vec4 mv = viewMatrix * vec4(p,1.);
    vec2 extent = vec2(size);
    if(kind>1.5 && kind<2.5) extent *= vec2(.62,1.24);
    mv.xy += quad*extent;
    vUv=quad;
    vTint=tint*gain;
    vMode=kind;
    gl_Position=projectionMatrix*mv;
  }
`;
const gleamFragment = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vTint;
  varying float vMode;
  void main(){
    float r = length(vUv);
    float f;
    if(vMode>2.5){
      // A tight white centre and a soft aureole. Keep the faint star in
      // the dome visible between crests instead of blinking on and off.
      f = exp(-r*r*98.) + .108*exp(-r*r*16.) + .017*exp(-r*r*5.);
    } else if(vMode<.5){
      float core = 1.-smoothstep(.023,.076,r);
      f = (3.96*core+.68*exp(-r*10.)+.069*exp(-r*r*4.5))*(1.-smoothstep(.72,1.,r));
    } else if(vMode>1.5 && vMode<2.5){
      float h = clamp(.5-.5*vUv.y,0.,1.);
      f = smoothstep(.0,.17,h)*(1.-smoothstep(.31,1.,h))
        * exp(-pow(abs(vUv.x)/(.083+1.1*h),2.));
    } else {
      f = exp(-r*r*5.)*.23+exp(-r*9.)*.83;
    }
    gl_FragColor=vec4(vTint*f,1.);
    ${output}
  }
`;

export function summerAir({ scene, uniforms }: Valley) {
  const rnd = stream(127);
  const m = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vUv=uv;
        vWorld=(instanceMatrix * vec4(position,1.)).xyz;
        gl_Position=projectionMatrix*viewMatrix*vec4(vWorld,1.);
      }`,
    fragmentShader: mistFragment,
  });
  const fog = new THREE.InstancedMesh(new THREE.PlaneGeometry(), m, 19);
  const o = new THREE.Object3D();
  for (let i = 0; i < fog.count; i++) {
    const z = 44 - i * 1.91;
    o.position.set((rnd() - 0.5) * z * 1.44, 0.58 + rnd() * 1.15, -z);
    o.scale.set(z * (0.51 + rnd() * 0.96), (0.7 + z * 0.09) * (0.65 + rnd()), 1);
    o.updateMatrix();
    fog.setMatrixAt(i, o.matrix);
  }
  fog.renderOrder = 2;
  scene.add(fog);

  const pos: number[] = [],
    colors: number[] = [],
    attributes: number[] = [],
    uv: number[] = [],
    ix: number[] = [];
  function spot(x: number, y: number, z: number, size: number, kind: number, color: number[], seed = 0, drift = 0) {
    const k = pos.length / 3;
    for (let i = 0; i < 4; i++) {
      pos.push(x, y, z);
      colors.push(...color);
      attributes.push(size, seed, kind, drift);
      uv.push(i % 2, i >> 1);
    }
    ix.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
  }
  // Amber practicals and a pool of light in the suspended droplets.
  spot(lamp.x, 3.957, -lamp.depth + 0.19, 1.48, 1, [0.87, 0.283, 0.043]);
  spot(lamp.x, 1.92, -lamp.depth + 0.16, 1.78, 2, [0.142, 0.057, 0.008]);
  spot(gate.x, 1.66, -gate.depth - 0.81, 1.35, 1, [0.82, 0.25, 0.041]);
  spot(farm.x - 1.66, 2.02, 5.39 - farm.depth, 5.98, 1, [0.104, 0.036, 0.009]);
  spot(handLight.x, 0.963, 0.075 - handLight.depth, 0.701, 1, [0.78, 0.195, 0.027]);
  for (let i = 0; i < 166; i++) {
    const z = 2.05 + Math.pow(rnd(), 0.8) * 22;
    let x = (rnd() - 0.5) * z * 1.93;
    const verge = shoulder(z);
    if (Math.abs(x - lane(z)) < verge) x -= verge + 0.32;
    const y = 0.57 + Math.pow(rnd(), 1.72) * 1.64;
    const color = [0.47 + rnd() * 0.68, 0.93 + rnd() * 0.37, 0.04 + rnd() * 0.115];
    spot(x, y, -z, (0.076 + 0.05 * rnd()) * (1 + 0.03 * z), 0, color, rnd() * 864, 0.24 + 0.54 * rnd());
  }
  for (const [x, y, d, seed] of [
    [-0.59, 0.89, 3.2, 1.58],
    [-0.76, 0.59, 5.89, 3.04],
    [0.45, 0.83, 4.6, 8.63],
    [1.74, 1.25, 4, 4.04],
    [-2.6, 1.31, 5.34, 7.13],
  ]) {
    spot(x, y, -d, 0.178, 0, [0.93, 1.26, 0.072], seed, 0.277);
  }
  // Bright peaks in ridges-1.webp, in descending brightness. Anchor to
  // texel centres once, without decoding or scanning the image at runtime.
  const stars = [
    [1111, 34], [1467, 39], [883, 151], [1336, 184], [773, 102], [813, 177], [1500, 273],
    [601, 288], [249, 38], [1308, 53], [1031, 41], [1227, 100], [1149, 289], [1228, 239],
    [972, 226], [210, 99], [931, 42], [649, 268], [1038, 230], [567, 54], [1374, 38],
    [586, 126], [1186, 30], [870, 72], [868, 118], [1118, 225], [430, 283], [1077, 180],
    [519, 183], [652, 193], [1170, 77], [387, 140], [1235, 174], [1153, 125], [1443, 125],
    [320, 285], [684, 22], [639, 42], [1147, 187], [1621, 39], [607, 89], [353, 112],
    [356, 329], [1012, 138], [758, 50], [815, 58], [297, 41], [710, 54], [651, 334],
    [222, 232], [1549, 111], [1093, 264], [1286, 289], [1509, 102], [1572, 267], [1414, 267],
    [1457, 374], [466, 157], [507, 32], [574, 218], [964, 142], [1634, 230], [515, 71],
    [1284, 341], [731, 162], [1018, 316], [299, 364], [1533, 197], [1363, 300], [1538, 323],
    [1436, 186], [958, 102], [983, 31], [1566, 227], [1426, 78], [260, 102], [1088, 137],
    [666, 158], [1014, 85], [600, 369], [531, 131], [1282, 228], [426, 179], [661, 121],
    [563, 182], [383, 268], [351, 233], [549, 303], [1415, 322], [815, 118], [1201, 290],
    [917, 268], [686, 299], [378, 30], [475, 69], [368, 181], [447, 361], [1324, 140],
    [707, 102], [936, 177], [497, 215], [772, 220], [243, 284], [819, 22], [1395, 172],
    [448, 236], [881, 24], [1622, 288], [1327, 356], [446, 37], [391, 102], [248, 160],
    [1190, 223], [1378, 379], [940, 396], [1104, 305], [991, 418], [1071, 348],
  ];
  const starSeed = stream(4471);
  stars.forEach(([x, y], i) => {
    const brightness = 1 - .62 * i / stars.length;
    const radius = 5.4 + 4.7 * brightness;
    const tint = starSeed() < .2 ? [1, .92, .8] : [.68, .84, 1];
    spot((x + .5) / 1859, 1 - (y + .5) / 846, 0, radius, 3,
      tint.map(c => c * brightness * .84), starSeed() * 62, 1.23 + 1.33 * starSeed());
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('tint', new THREE.Float32BufferAttribute(colors, 3));
  g.setAttribute('params', new THREE.Float32BufferAttribute(attributes, 4));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(ix);
  const lights = new THREE.Mesh(
    g,
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: gleamVertex,
      fragmentShader: gleamFragment,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  lights.renderOrder = 3;
  scene.add(lights);
}
