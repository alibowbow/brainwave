import * as THREE from 'three';

// Metres. The lens looks along -Z; distance along the path is positive.
export const eye = 2.24;
export const farm = { x: 14.25, depth: 32.5, yaw: -0.78, width: 7.8 };
export const yard = { left: farm.x - 5.95, right: farm.x + 6.4, near: farm.depth - 6.2, far: farm.depth + 6.2 };
export const gate = { x: yard.left, depth: yard.near + 2.7 };
// Crown positions also determine the dappled shade on the rice.
export const fieldTrees = [
  { x: -8.66, z: -13.12, size: 0.89, mirror: 1, near: true },
  { x: -4.94, z: -17.76, size: 0.612, mirror: -1, near: false },
  { x: 13.66, z: -16.37, size: 0.94, mirror: -1, near: true },
  { x: 4.81, z: -33.64, size: 0.55, mirror: 1, near: false },
  { x: 22.91, z: -32.43, size: 1.14, mirror: -1, near: false },
];
export const paddyLevel = -0.045;
const { smoothstep } = THREE.MathUtils;

// A single broad bend, with a long tangent leading left into the trees.
const bend = 9.5;
const radius = 2.65;
const grade = (d: number) => d < bend ? 0.63 : 0.64;
export function lane(d: number) {
  return 3.66 - grade(d) * (Math.hypot(d - bend, radius) - radius);
}
export function shoulder(d: number) {
  // Horizontal half-width compensates for the angle of the road in plan.
  const slope = grade(d) * (d - bend) / Math.hypot(d - bend, radius);
  const width = 1.14 + 0.04 * Math.sin(d * 1.61) + 0.018 * Math.sin(d * 3.4);
  return width * Math.hypot(1, slope);
}
const inside = (d: number) => lane(d) - shoulder(d);
export const lamp = { x: inside(10.9) - 0.78, depth: 10.9 };
export const handLight = { x: inside(4.96) - 0.06, depth: 4.96 };
export function bank(d: number, side: number) {
  const rut = (Math.abs(side) - 0.49 + 0.033 * Math.sin(d * 2.1)) / 0.18;
  const crown = 0.22 + 0.13 * smoothstep(d, 11, 29) + 0.022 * Math.cos(d * 1.48);
  return crown - 0.11 * side * side + 0.009 * Math.cos(d * 2.45 + side * 6) - 0.026 * Math.exp(-rut * rut);
}
export function stream(seed: number) {
  let value = seed;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}
export type Valley = {
  scene: THREE.Scene;
  uniforms: {
    uSeconds: THREE.IUniform<number>;
    uTouch: THREE.IUniform<THREE.Vector3>;
    uAir: THREE.IUniform<THREE.Texture>;
    uSoil: THREE.IUniform<THREE.Texture>;
    uMoon: THREE.IUniform<THREE.Vector3>;
    uField: THREE.IUniform<THREE.Texture>;
    uProjection: THREE.IUniform<THREE.Vector2>;
    uCloudWind: THREE.IUniform<THREE.Vector3>;
    uStarPixel: THREE.IUniform<number>;
    uLamp: THREE.IUniform<THREE.Vector3>;
  };
};

// Four independent periodic bands. Sampled with bilinear filtering and
// derivatives on the GPU instead of evaluating fractal noise per fragment.
export function fieldTexture() {
  const random = stream(1862),
    size = 256;
  const bytes = new Uint8Array(size * size * 4);
  for (const [c, n] of [8, 24, 72, 256].entries()) {
    const samples = Float32Array.from({ length: n * n }, () => random() * 255);
    const smooth = (s: number) => s * s * (3 - 2 * s);
    for (let y = 0; y < size; y++) {
      const v = (y * n) / size,
        j = Math.floor(v),
        ty = smooth(v - j);
      const row = j * n,
        next = ((j + 1) % n) * n;
      for (let x = 0; x < size; x++) {
        const u = (x * n) / size,
          i = Math.floor(u),
          k = (i + 1) % n,
          tx = smooth(u - i);
        bytes[(y * size + x) * 4 + c] =
          (samples[row + i] * (1 - tx) + samples[row + k] * tx) * (1 - ty) +
          (samples[next + i] * (1 - tx) + samples[next + k] * tx) * ty;
      }
    }
  }
  const tex = new THREE.DataTexture(bytes, size, size);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export const common = /* glsl */ `
  uniform float uSeconds;
  uniform vec3 uTouch, uLamp, uMoon;
  uniform sampler2D uField;
  float sq(float x) { return x*x; }
  float sat(float x) { return clamp(x,0.,1.); }
  const vec3 lantern = vec3(${handLight.x.toFixed(5)},.963,-${handLight.depth.toFixed(5)});
  const vec3 farmhouse = vec3(${farm.x.toFixed(3)}, 1.96, -${farm.depth.toFixed(3)});
  float falloff(vec3 p) { return 1. / (1. + dot(p,p)); }
  vec3 flameLight(vec3 p) {
    vec3 d = (p-lantern)*vec3(2.8,3.55,2.8);
    float flicker = .97+.031*sin(uSeconds*3.3)+.021*cos(uSeconds*7.03);
    return flicker * vec3(1.,.361,.068) * falloff(d) * (1. - smoothstep(1.,7.,length(d)));
  }
  // Dark adaptation in the blue hour. Geometry and lights emit linear radiance.
  vec3 haze(vec3 rgb, vec3 p) {
    float mist = (1. - exp(-.012 * max(0., -p.z - 3.))) * exp(-.11 * max(p.y,.0));
    return mix(rgb,vec3(.028,.087,.139),mist);
  }
`;
// One travelling pressure wave for the rice and the trees. Heights and
// stiffness determine how each plant follows it, on the scene clock only.
export const breeze = /* glsl */ `
  float windPhase(vec2 xz) {
    return dot(xz,vec2(1.36,.53)) - 1.7*uSeconds;
  }
  float gustAt(float phase) {
    return .36 + .64*sq(.5+.5*sin(phase*.51+.25*uSeconds));
  }
`;
export const output = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;
export const vertexWorld = /* glsl */ `
  varying vec3 vWorld;
  varying vec2 vUv;
  void main(){
    vUv = uv;
    vWorld = (modelMatrix * vec4(position,1.)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld,1.);
  }
`;
export const atmosphere = /* glsl */ `
  uniform sampler2D uAir;
  uniform vec2 uProjection;
  uniform vec3 uCloudWind;
  // Low cumulus and the higher streaks travel at different speeds. Fade
  // the wind out above the cloud tops and below them at the mountain line.
  vec3 nightAir(vec2 uv) {
    float x = uv.x, y = uv.y;
    float foot = .274-.041*smoothstep(.02,.40,min(x,1.-x));
    float top = .437 + .092*smoothstep(.66,.86,x) + .04*(1.-smoothstep(.08,.2,x));
    float banks = 1.-smoothstep(top-.021,top+.017,y);
    float cirrus = smoothstep(.49,.568,x)*(1.-smoothstep(.698,.75,x))
      * (1.-smoothstep(.036,.076,abs(y-.485-.59*(x-.58))));
    float drift = mix(uCloudWind.x,uCloudWind.y,cirrus) * smoothstep(0.,.115,min(x,1.-x));
    vec3 c = texture2D(uAir,clamp(uv,0.,1.)).rgb;
    // Wind shears the translucent edges continuously, even when the cloud
    // bank is almost still. The field texture repeats at its wrap boundary.
    float cover = max(banks,cirrus)*smoothstep(foot,foot+.025,y);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    if(cover>0.) {
      // Blend at the ridgeline instead of stretching the cloud bases down
      // to meet it. Explicit gradients keep filtering stable across the mask.
      vec3 cloud = textureGrad(uAir,uv+vec2(drift,0.),dx,dy).rgb;
      vec2 p = vec2(x*2.8+uCloudWind.z, y*3.9-.69*x);
      vec3 vapour = textureLod(uField,p,.65).rgb;
      float density = dot(vapour,vec3(.57,.31,.12))-.5;
      cloud *= 1.+density*.28;
      cloud += vec3(.034,.059,.083)*smoothstep(.06,.38,density);
      c = mix(c,cloud,cover);
    }
    return c;
  }
  // Angular coordinates on the dome. The same direction and radiance are
  // queried by the paddy and by the sky, including during a look gesture.
  vec3 sky(vec3 dir) {
    float az = atan(dir.x, -dir.z);
    float el = asin(clamp(dir.y,-1.,1.));
    float u = az * uProjection.x / (1. + abs(az) * .25);
    // Preserve the central lens and roll off toward the edge of the panorama,
    // even during a maximum yaw on a wide, shallow embedded player.
    if(abs(u)>.30) u = sign(u)*(.30+.199*(1.-exp(-5.025*(abs(u)-.30))));
    vec2 uv = vec2(0.5 + u, .04 + el * uProjection.y);
    vec3 c = nightAir(uv);
    float lunar = 1. - smoothstep(.024,.043,length(dir-uMoon));
    vec3 light = c * (.045 + c * .6) + c * pow(c.r,4.) * (.92 + lunar);
    return light + vec3(.008,.023,.042) * exp(-abs(el) * 8.)
      + vec3(.05,.105,.135) * exp(-length(dir-uMoon) * 10.);
  }
`;
