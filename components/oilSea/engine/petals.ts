import * as THREE from 'three';
import { CAMERA } from './world';

/** A few petals from the meadow carried across the view on the wind, turning over as they go. */
export function createPetals(count: number) {
  const quad = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  let s = 31;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = rand();
  geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = count;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uForward: { value: new THREE.Vector3(Math.sin(CAMERA.yaw), 0, -Math.cos(CAMERA.yaw)) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uForward;
      attribute vec4 aSeed;
      varying vec2 vAt;
      varying vec3 vColour;
      void main() {
        vec3 right = vec3(-uForward.z, 0.0, uForward.x);
        float depth = 9.0 + 26.0 * aSeed.x;
        float t = uTime * (0.045 + 0.03 * aSeed.y) + aSeed.z * 7.0;
        float across = 0.75 - 1.5 * fract(t);
        float lift = 0.12 - 0.42 * aSeed.w + 0.06 * sin(t * 9.0 + aSeed.x * 20.0) + 0.05 * sin(t * 23.0);
        vec3 centre = cameraPosition + uForward * depth + right * across * depth + vec3(0.0, lift * depth, 0.0);
        // Turning over and over: seen flat, then on edge.
        float turn = uTime * (1.4 + 1.8 * aSeed.y) + aSeed.w * 20.0;
        vec2 corner = position.xy * vec2(1.0, 0.25 + 0.75 * abs(sin(turn)));
        float c = cos(turn * 0.6);
        float s = sin(turn * 0.6);
        corner = mat2(c, s, -s, c) * corner * (0.055 + 0.045 * aSeed.z);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vAt = position.xy * 2.0;
        vColour = mix(vec3(1.0, 1.0, 1.0), vec3(1.0, 0.76, 0.87), step(0.45, aSeed.y)) * (0.9 + 0.1 * sin(turn));
        gl_Position = projectionMatrix * viewMatrix * vec4(centre + right * corner.x + up * corner.y, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vAt;
      varying vec3 vColour;
      void main() {
        // A drop shape with a notch at its broad end.
        float width = 0.62 * (1.0 - 0.45 * vAt.y * vAt.y - 0.3 * vAt.y);
        float a = 1.0 - smoothstep(0.7, 1.0, length(vec2(vAt.x / max(width, 0.05), vAt.y)));
        a *= smoothstep(0.0, 0.2, length(vec2(vAt.x * 1.6, vAt.y + 1.0)) - 0.12);
        if (a < 0.02) discard;
        gl_FragColor = vec4(vColour, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 40;
  return { mesh, material };
}
