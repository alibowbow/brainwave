import * as THREE from 'three';

// Metres. The lens looks along -Z; distance along the path is positive.
export const eye = 2.24;
export const farm = { x: 7, depth: 30, yaw: -0.67, width: 7.8 };
export const yard = { left: 1.05, right: 13.4, near: 23.8, far: 36.2 };
export const gate = { x: yard.left, depth: 26.5, halfWidth: 0.72 };
export const lamp = { x: 5.61, depth: 11.4 };
export const paddyLevel = -0.045;
const { smoothstep } = THREE.MathUtils;

// After the lantern the lane bends around the west side of the house and
// crosses the far fields. All verges and planting margins follow this centreline.
export function lane(d: number) {
  return (
    -0.21 + 0.94 * smoothstep(d, 1.55, 6.45)
    - 2.21 * smoothstep(d, 6.45, 15.5)
    + 0.28 * smoothstep(d, 15.5, 20)
    - 7.4 * smoothstep(d, 20, 40)
    - 2.2 * smoothstep(d, 40, 56)
  );
}
export function shoulder(d: number) {
  return 1.14 + 0.055 * Math.sin(d * 1.61) + 0.025 * Math.sin(d * 3.4) - 0.06 * smoothstep(d, 16, 26);
}
export function bank(d: number, side: number) {
  return 0.22 + 0.13 * smoothstep(d, 11, 29) + 0.022 * Math.cos(d * 1.48) - 0.11 * side * side + 0.009 * Math.cos(d * 2.45 + side * 6);
}
// The short crossing to the courtyard meets the through road from the right.
export function atGate(x: number, depth: number, margin = 0) {
  return Math.abs(depth - gate.depth) < gate.halfWidth + margin
    && x > lane(depth) && x < gate.x + margin;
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
  const vec3 lantern = vec3(1.55,.963,-4.44);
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
    vec3 c = texture2D(uAir, clamp(uv,0.,1.)).rgb;
    float stars = smoothstep(.36,.63,c.b) * smoothstep(.25,.53,el);
    c *= 1. + .085 * stars * sin(1.6*uSeconds + uv.x*161. + uv.y*311.);
    float lunar = 1. - smoothstep(.024,.043,length(dir-uMoon));
    vec3 light = c * (.045 + c * .6) + c * pow(c.r,4.) * (.92 + lunar);
    return light + vec3(.008,.023,.042) * exp(-abs(el) * 8.)
      + vec3(.05,.105,.135) * exp(-length(dir-uMoon) * 10.);
  }
`;
