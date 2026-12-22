import * as THREE from 'three';

/*
 * One set of lights for a countryside at night, shared by everything that
 * stands in it: the moon with a real shadow map, the sky, a few lamps and
 * the damp air between. The moon and what it shines on stand still, so its
 * shadows are drawn once and only looked up afterwards.
 */

export const LAMPS = 4;

export type NightLight = {
  /** Toward the moon, as the light falls. */
  uMoonWay: THREE.IUniform<THREE.Vector3>;
  uMoonLight: THREE.IUniform<THREE.Vector3>;
  uSkyLight: THREE.IUniform<THREE.Vector3>;
  uGroundLight: THREE.IUniform<THREE.Vector3>;
  /** Place of each lamp and the radius of what glows, negative under a hood. */
  uLampAt: THREE.IUniform<THREE.Vector4[]>;
  uLampTint: THREE.IUniform<THREE.Vector3[]>;
  uMistTint: THREE.IUniform<THREE.Vector3>;
  /** Density per metre, how fast it thins with height, and where it begins. */
  uMist: THREE.IUniform<THREE.Vector3>;
  tShade: THREE.IUniform<THREE.Texture | null>;
  uShadeMatrix: THREE.IUniform<THREE.Matrix4>;
};

export function nightLight(options: { way: THREE.Vector3; moon: THREE.Vector3; sky: THREE.Vector3; ground: THREE.Vector3; mistTint: THREE.Vector3; mist: THREE.Vector3; lamps: { at: [number, number, number]; radius: number; tint: [number, number, number] }[] }): NightLight {
  const lamps = Array.from({ length: LAMPS }, (_, i) => options.lamps[i]);
  return {
    uMoonWay: { value: options.way.clone().normalize() }, uMoonLight: { value: options.moon }, uSkyLight: { value: options.sky }, uGroundLight: { value: options.ground },
    uLampAt: { value: lamps.map(l => l ? new THREE.Vector4(...l.at, l.radius) : new THREE.Vector4(0, -1e3, 0, 1)) },
    uLampTint: { value: lamps.map(l => new THREE.Vector3(...(l?.tint ?? [0, 0, 0]))) },
    uMistTint: { value: options.mistTint }, uMist: { value: options.mist }, tShade: { value: null }, uShadeMatrix: { value: new THREE.Matrix4().makeTranslation(0, 0, -9) },
  };
}

export const NIGHT_LIGHT = /* glsl */ `
uniform vec3 uMoonWay, uMoonLight, uSkyLight, uGroundLight, uMistTint, uMist;
uniform vec4 uLampAt[${LAMPS}];
uniform vec3 uLampTint[${LAMPS}];
uniform highp sampler2DShadow tShade;
uniform mat4 uShadeMatrix;
vec3 unit(vec3 v) { return v / max(length(v), 1e-5); }
/** Share of the moon that reaches a point; one lookup, filtered by the hardware. */
float moonOnce(vec3 p) {
  vec3 q = (uShadeMatrix * vec4(p, 1.0)).xyz;
  if (q.z < 0.0 || min(q.x, q.y) < 0.002 || max(q.x, q.y) > 0.998) return 1.0;
  return textureLod(tShade, q, 0.0);
}
/** The same through a disc of lookups, softened to the breadth of the moon. */
float moonReach(vec3 p, float spread) {
  vec3 q = (uShadeMatrix * vec4(p, 1.0)).xyz;
  if (q.z < 0.0 || min(q.x, q.y) < 0.002 || max(q.x, q.y) > 0.998) return 1.0;
  float s = 0.0;
  const vec2 disc[6] = vec2[6](vec2(-0.18, -0.36), vec2(0.42, 0.16), vec2(-0.45, 0.42), vec2(0.38, -0.80), vec2(0.30, 0.88), vec2(-0.92, -0.16));
  for (int i = 0; i < 6; i++) s += textureLod(tShade, vec3(q.xy + disc[i] * spread, q.z), 0.0);
  return s / 6.0;
}
/** Three lookups turned by a die: for the many small leaves that average out among themselves. */
float moonAmong(vec3 p, float spread, float die) {
  vec3 q = (uShadeMatrix * vec4(p, 1.0)).xyz;
  if (q.z < 0.0 || min(q.x, q.y) < 0.002 || max(q.x, q.y) > 0.998) return 1.0;
  vec2 a = spread * 0.62 * vec2(cos(die * 6.2831853), sin(die * 6.2831853)), b = -0.5 * a + 0.866 * vec2(-a.y, a.x);
  return (textureLod(tShade, vec3(q.xy + a, q.z), 0.0) + textureLod(tShade, vec3(q.xy + b, q.z), 0.0) + textureLod(tShade, vec3(q.xy - a - b, q.z), 0.0)) / 3.0;
}
/** Light of one lamp on a surface; wrap lets it round the edge of thin or rough things. */
vec3 lampOn(int i, vec3 p, vec3 n, float wrap) {
  vec3 d = uLampAt[i].xyz - p; float far2 = dot(d, d), r = uLampAt[i].w; d *= inversesqrt(max(far2, 1e-5));
  float face = clamp((dot(n, d) + wrap) / (1.0 + wrap), 0.0, 1.0);
  // A negative radius marks a hooded lamp, which shines down only.
  if (r < 0.0) face *= smoothstep(-0.12, 0.3, d.y);
  // Lamplight is lost among everything else some sixteen metres out.
  float reach = max(1.0 - far2 / 260.0, 0.0);
  return uLampTint[i] * face * reach * reach / (far2 + r * r);
}
vec3 lampsOn(vec3 p, vec3 n, float wrap) { vec3 sum = vec3(0.0); for (int i = 0; i < ${LAMPS}; i++) sum += lampOn(i, p, n, wrap); return sum; }
vec3 skyOn(vec3 n) { return mix(uGroundLight, uSkyLight, 0.5 + 0.5 * n.y); }
/** Damp air over the fields: thickest low down, and only far off. */
vec3 throughAir(vec3 c, vec3 p, vec3 eye) {
  float far = max(length(p - eye) - uMist.z, 0.0);
  float mist = (1.0 - exp(-uMist.x * far)) * exp(-uMist.y * max(p.y, 0.0));
  return mix(c, uMistTint, mist);
}
`;

const CAST_VERTEX = /* glsl */ `
varying vec2 vCut;
void main() {
  vCut = uv;
  vec4 p = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    p = instanceMatrix * p;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * p;
}
`;

/** A mesh that throws a shadow; `cut` is the picture whose alpha its cards are cut from. */
export interface Caster { mesh: THREE.Mesh; cut?: THREE.Texture | null }

/** Draws once, from the moon, what stands between it and the box given. */
export function drawMoonShade(renderer: THREE.WebGLRenderer, light: NightLight, casters: Caster[], box: THREE.Box3, size = 2048) {
  const way = light.uMoonWay.value, centre = box.getCenter(new THREE.Vector3()), camera = new THREE.OrthographicCamera();
  camera.position.copy(centre).addScaledVector(way, 120); camera.up.set(0, 1, 0); camera.lookAt(centre); camera.updateMatrixWorld();
  const seen = new THREE.Box3(), corner = new THREE.Vector3(), inverse = camera.matrixWorld.clone().invert();
  for (let i = 0; i < 8; i++) seen.expandByPoint(corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(inverse));
  Object.assign(camera, { left: seen.min.x, right: seen.max.x, bottom: seen.min.y, top: seen.max.y, near: Math.max(1, -seen.max.z - 60), far: -seen.min.z + 5 }); camera.updateProjectionMatrix();
  const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType); depth.compareFunction = THREE.LessEqualCompare; depth.minFilter = depth.magFilter = THREE.LinearFilter;
  const target = new THREE.WebGLRenderTarget(size, size, { depthTexture: depth });
  const scene = new THREE.Scene(), solid = new THREE.ShaderMaterial({ vertexShader: CAST_VERTEX, fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }', side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2 });
  const materials: THREE.Material[] = [solid];
  for (const { mesh, cut } of casters) {
    let material: THREE.Material = solid;
    if (cut) { material = solid.clone(); Object.assign(material, { uniforms: { tCut: { value: cut } }, fragmentShader: 'uniform sampler2D tCut; varying vec2 vCut; void main() { if (texture2D(tCut, vCut).a < 0.4) discard; gl_FragColor = vec4(1.0); }' }); materials.push(material); }
    const copy = mesh instanceof THREE.InstancedMesh ? new THREE.InstancedMesh(mesh.geometry, material, mesh.count) : new THREE.Mesh(mesh.geometry, material);
    if (copy instanceof THREE.InstancedMesh) copy.instanceMatrix = (mesh as THREE.InstancedMesh).instanceMatrix;
    mesh.updateMatrixWorld(); copy.matrixAutoUpdate = false; copy.matrix.copy(mesh.matrixWorld); copy.frustumCulled = false; scene.add(copy);
  }
  const before = renderer.getRenderTarget(), auto = renderer.autoClear;
  try { renderer.autoClear = true; renderer.setRenderTarget(target); renderer.render(scene, camera); }
  finally { renderer.setRenderTarget(before); renderer.autoClear = auto; for (const m of materials) m.dispose(); }
  light.tShade.value = depth;
  // From the world into the picture: xy across it, z the depth to compare, a hand's breadth in front.
  light.uShadeMatrix.value.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5 - .05 / (camera.far - camera.near), 0, 0, 0, 1).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  return { target, dispose() { depth.dispose(); target.dispose(); } };
}
