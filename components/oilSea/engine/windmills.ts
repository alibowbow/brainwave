import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { NOISE_GLSL, SKY_GLSL } from './sky';
import { STYLE_GLSL } from './style';
import { LIGHT_GLSL } from './terrain';
import { CAMERA, terrainHeight, WINDMILLS } from './world';

/** Height of a mill's hub above the ground, and how far its sails stand out in front of the tower (for size 1). */
export const HUB = { up: 21, out: 6.5 };

/** Which way a mill looks: towards the viewer, a little aside, so that its sails show as a cross. */
export const millFacing = (index: number) => Math.atan2(CAMERA.x - WINDMILLS[index].x, CAMERA.z - WINDMILLS[index].z) + [0.35, -0.4, 0.3][index % 3];

/** Four sails on their cross of spars, in the plane facing +z. */
function sails(index: number) {
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 4; k++) {
    const spar = new THREE.BoxGeometry(0.7, 16, 0.5).translate(0, 8, 0);
    const cloth = new THREE.BoxGeometry(3.6, 11.5, 0.15).translate(1.9, 9.6, 0);
    for (const [part, shade] of [[spar, 0], [cloth, 1]] as const) {
      part.deleteAttribute('uv');
      part.rotateZ((k * Math.PI) / 2);
      const kind = new Float32Array(part.attributes.position.count * 2);
      for (let i = 0; i < kind.length; i += 2) kind.set([index, shade], i);
      part.setAttribute('aMill', new THREE.BufferAttribute(kind, 2));
      parts.push(part);
    }
  }
  return mergeGeometries(parts, false);
}

/** The windmills' sails, turning slowly on the hills. (Their towers stand in the kept picture.) */
export function createWindmillSails(sunDirection: THREE.Vector3) {
  const geometry = mergeGeometries(WINDMILLS.map((_, i) => sails(i)), false);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDirection },
      uTime: { value: 0 },
      uGeo: { value: 0 },
      uHaze: { value: 1 },
      uHub: { value: WINDMILLS.map((mill, i) => {
        const facing = millFacing(i);
        const out = HUB.out * mill.size;
        return new THREE.Vector4(mill.x + Math.sin(facing) * out, terrainHeight(mill.x, mill.z) + HUB.up * mill.size, mill.z + Math.cos(facing) * out, facing);
      }) },
      uSize: { value: WINDMILLS.map((mill) => mill.size) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec4 uHub[${WINDMILLS.length}];
      uniform float uSize[${WINDMILLS.length}];
      attribute vec2 aMill;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vCloth;
      void main() {
        int mill = int(aMill.x + 0.5);
        vec4 hub = uHub[mill];
        float turn = uTime * (0.34 + 0.05 * aMill.x) + aMill.x * 1.1;
        vec2 p = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * position.xy * uSize[mill];
        vec3 across = vec3(cos(hub.w), 0.0, -sin(hub.w));
        vec3 ahead = vec3(sin(hub.w), 0.0, cos(hub.w));
        vWorld = hub.xyz + across * p.x + vec3(0.0, p.y, 0.0) + ahead * position.z;
        vNormal = ahead;
        vCloth = aMill.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying float vCloth;
      ${NOISE_GLSL}
      ${SKY_GLSL}
      ${LIGHT_GLSL}
      ${STYLE_GLSL}
      void main() {
        vec3 paint = mix(vec3(0.5, 0.36, 0.26), vec3(1.0, 0.97, 0.9), vCloth);
        vec3 col = lightGround(paint, normalize(vNormal), 1.0);
        gl_FragColor = vec4(anime(addHaze(col, vWorld, cameraPosition)), 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 15;
  return { mesh, material };
}
