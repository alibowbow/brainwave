import * as THREE from 'three';
import { common, lamp, lane, output, stream, type Valley } from './land';

// Irregular sheets settle at different heights over the flooded plots.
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
      .94*exp(-sq((vWorld.x-5.)*.16)-sq((vWorld.z+23.)*.118)));
    gl_FragColor = vec4(c,.203*f*f*1.5);
    ${output}
  }
`;

const gleamVertex = /* glsl */ `
  ${common}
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
    if(kind < .5 || kind>3.5){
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
      if(kind>3.5){ float h = cameraPosition.y / (cameraPosition.y+p.y); p = mix(cameraPosition,vec3(p.x,-p.y,p.z),h); p.y = .016; size *= h; gain *= .21; }
    }
    vec4 mv = viewMatrix * vec4(p,1.);
    vec2 quad = uv*2.-1.;
    vec2 extent = vec2(size);
    if(kind>3.5) extent *= vec2(.56,2.16);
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
    if(vMode<.5 || vMode>3.5){
      float core = 1.-smoothstep(.023,.076,r);
      f = (3.96*core+.68*exp(-r*10.)+.069*exp(-r*r*4.5))*(1.-smoothstep(.72,1.,r));
      if(vMode>3.5) f *= .5+.5*sin(vUv.y*163.);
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
  for (const x of [1.62, 5.1]) spot(x, 1.95, -23.65, 1.56, 1, [0.97, 0.277, 0.055]);
  spot(5.51, 2.02, -23.61, 6.75, 1, [0.14, 0.046, 0.012]);
  spot(1.55, 0.963, -4.365, 0.701, 1, [0.78, 0.195, 0.027]);
  for (let i = 0; i < 166; i++) {
    const z = 2.05 + Math.pow(rnd(), 0.8) * 22;
    let x = (rnd() - 0.5) * z * 1.93;
    if (Math.abs(x - lane(z)) < 0.84) x -= 1.16;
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
    if (x < 0) spot(x, y, -d, 0.12, 4, [0.83, 1.05, 0.072], seed, 0.277);
  }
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
