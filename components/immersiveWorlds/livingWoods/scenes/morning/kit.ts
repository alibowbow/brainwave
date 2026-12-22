import * as THREE from 'three';
import { TO_SUN } from './layout';

/*
 * What the garden and the porch share: soft, unspeckled sun shadows, light
 * through leaves, the breeze, and the wandering leaf shade under the eaves.
 */

type Shader = Parameters<THREE.Material['onBeforeCompile']>[0];

/** Adds a shader edit on top of whatever the material already does; `key` names the resulting program. */
export function edit<T extends THREE.Material>(material: T, key: string, change: (shader: Shader) => void): T {
  const previous = material.onBeforeCompile, base = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader, renderer) => { previous.call(material, shader, renderer); change(shader); };
  material.customProgramCacheKey = () => `${base()}|${key}`;
  return material;
}

/*
 * three's PCF dithers each penumbra with screen noise, which shows as grain on
 * smooth wood and glaze. A 3x3 tent of hardware-filtered taps has none.
 */
const DITHERED = /float phi = interleavedGradientNoise\( gl_FragCoord\.xy \) \* PI2;\s*shadow = \([\s\S]*?\) \* 0\.2;/;
const SMOOTH_SHADOW = THREE.ShaderChunk.shadowmap_pars_fragment.replace(DITHERED, `vec2 tap = texelSize * max( shadowRadius, 1.0 ) * 0.5;
				shadow = 0.0;
				for ( int tx = -1; tx <= 1; tx ++ ) for ( int ty = -1; ty <= 1; ty ++ )
					shadow += ( tx == 0 ? 2.0 : 1.0 ) * ( ty == 0 ? 2.0 : 1.0 ) * texture( shadowMap, vec3( shadowCoord.xy + vec2( float( tx ), float( ty ) ) * tap, shadowCoord.z ) );
				shadow *= 0.0625;`);

export const softShadow = <T extends THREE.Material>(material: T) => edit(material, 'soft-shadow', shader => {
  shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', SMOOTH_SHADOW);
});

/** The breeze: slow gusts that cross the garden, limbs that answer them, leaves that never quite rest. */
export const WIND_GLSL = /* glsl */ `
uniform float uWindTime;
float windGust(vec2 at) {
  float t = uWindTime;
  return 0.5 + 0.28 * sin(t * 0.47 + at.x * 0.31 + at.y * 0.12) + 0.22 * sin(t * 0.83 - at.x * 0.17 + at.y * 0.39 + 1.7);
}
vec3 windSway(vec3 p, vec3 weight, vec2 phase) {
  float t = uWindTime, gust = windGust(p.xz);
  float trunk = sin(t * 0.71 + phase.x) * 0.045 * weight.x;
  float limb = (sin(t * 1.23 + phase.y) + 0.45 * sin(t * 2.31 + phase.y * 1.7)) * 0.05 * weight.y * (0.35 + gust);
  float flutter = sin(t * 4.3 + p.x * 11.0 + p.z * 7.0 + phase.y * 3.0) * 0.011 * weight.z * (0.25 + gust * 1.1);
  return vec3((trunk + limb) * 0.95 + flutter, (limb * 0.35 + flutter) * 0.7, (trunk + limb) * 0.42 - flutter * 0.6);
}
`;

const LEAF_LIGHT = /* glsl */ `
#include <lights_lambert_pars_fragment>
uniform float uThrough;
/** A leaf glows where the sun comes through it and shines where its skin mirrors the light. */
void RE_Direct_Leaf(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight) {
  float nl = dot(geometryNormal, directLight.direction);
  float away = max(dot(-geometryViewDir, directLight.direction), 0.0);
  reflectedLight.directDiffuse += directLight.color * clamp(nl * 0.86 + 0.14, 0.0, 1.0) * BRDF_Lambert(material.diffuseColor);
  float through = (0.30 + 0.70 * clamp(0.5 - nl * 0.5, 0.0, 1.0)) * (0.55 + 0.45 * away * away);
  reflectedLight.directDiffuse += directLight.color * through * uThrough * BRDF_Lambert(material.diffuseColor * vec3(1.32, 1.28, 0.46));
  vec3 h = directLight.direction + geometryViewDir;
  float shine = max(dot(geometryNormal, h) / max(length(h), 1e-3), 0.0);
  shine *= shine; shine *= shine; shine *= shine; shine *= shine;
  reflectedLight.directDiffuse += directLight.color * shine * 0.035 * uThrough;
}
#undef RE_Direct
#define RE_Direct RE_Direct_Leaf
`;

/** Lambert foliage; reads an optional atlas of leaf colours and normals through `uv`. */
export function leafMaterial(o: { key: string; time: { value: number }; map?: THREE.Texture; normals?: THREE.Texture; through: number; vertex?: string }) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  if (o.map) { material.alphaToCoverage = true; material.alphaTest = 0.5; }
  edit(material, `leaf-${o.key}`, shader => {
    Object.assign(shader.uniforms, { uWindTime: o.time, uThrough: { value: o.through } });
    if (o.map) Object.assign(shader.uniforms, { tLeaf: { value: o.map }, tLeafNormal: { value: o.normals } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec3 aWind; attribute vec2 aWindPhase; varying vec2 vLeafUv;\n${WIND_GLSL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvLeafUv = uv;\n${o.vertex ?? 'transformed += windSway(position, aWind, aWindPhase);'}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vLeafUv;${o.map ? '\nuniform sampler2D tLeaf, tLeafNormal;' : ''}`)
      .replace('#include <lights_lambert_pars_fragment>', LEAF_LIGHT)
      // Light bounces from leaf to leaf: the shade inside a crown is green, never black.
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(/directLight\.color \*= \( directLight\.visible && receiveShadow \) \? (getShadow\( directionalShadowMap[^;]*) : 1\.0;/, 'directLight.color *= mix(vec3(0.17, 0.20, 0.11), vec3(1.0), $1);'));
    if (o.map) shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', /* glsl */ `
vec4 leaf = texture2D(tLeaf, vLeafUv);
{
  // A card seen along its edge would be a bright streak; let it go before that.
  vec3 plane = cross(dFdx(vViewPosition), dFdy(vViewPosition));
  leaf.a *= smoothstep(0.08, 0.30, abs(dot(plane, vViewPosition)) / max(length(plane) * length(vViewPosition), 1e-9));
  // Coverage thins out in the smaller mips; give it back, then sharpen it to a pixel-wide edge.
  vec2 texel = vLeafUv * vec2(textureSize(tLeaf, 0));
  vec2 px = dFdx(texel), py = dFdy(texel);
  float level = max(0.0, 0.5 * log2(max(max(dot(px, px), dot(py, py)), 1e-6)));
  leaf.a *= 1.0 + level * 0.22;
  leaf.a = clamp((leaf.a - 0.5) / max(fwidth(leaf.a), 1e-3) + 0.5, 0.0, 1.0);
}
diffuseColor.rgb *= leaf.rgb * leaf.rgb; diffuseColor.a = leaf.a;`)
      .replace('#include <alphatest_fragment>', 'if (diffuseColor.a < 0.06) discard;')
      .replace('#include <normal_fragment_begin>', /* glsl */ `
float faceDirection = 1.0;
vec3 normal = normalize(vNormal);
{
  vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
  vec2 dux = dFdx(vLeafUv), duy = dFdy(vLeafUv);
  float turn = dux.x * duy.y - duy.x * dux.y;
  vec3 tangent = (dpx * duy.y - dpy * dux.y) * sign(turn), up = (dpy * dux.x - dpx * duy.x) * sign(turn);
  vec3 m = texture2D(tLeafNormal, vLeafUv).xyz * 2.0 - 1.0;
  normal = normalize(normal * (0.55 + 0.45 * m.z) + tangent / max(length(tangent), 1e-6) * m.x * 0.75 + up / max(length(up), 1e-6) * m.y * 0.75);
}
vec3 nonPerturbedNormal = normal;`);
  });
  return softShadow(material);
}

/** Shadows of leaf cards follow the leaves' outline and their sway. */
export function leafDepth(time: { value: number }, map: THREE.Texture) {
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  return edit(depth, 'leaf-depth', shader => {
    Object.assign(shader.uniforms, { uWindTime: time, tLeaf: { value: map } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec3 aWind; attribute vec2 aWindPhase; varying vec2 vLeafUv;\n${WIND_GLSL}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLeafUv = uv;\ntransformed += windSway(position, aWind, aWindPhase);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLeafUv; uniform sampler2D tLeaf;')
      .replace('#include <map_fragment>', 'if (texture2D(tLeaf, vLeafUv).a < 0.45) discard;');
  });
}

/**
 * Draws modelled geometry into sheets (colour, slope...). Where nothing is
 * drawn the sheet keeps `background` under zero coverage: a canvas clear would
 * be multiplied by its own alpha and leave black there, which filtering then
 * pulls into every leaf edge.
 */
export function drawSheets(renderer: THREE.WebGLRenderer, geometry: THREE.BufferGeometry, columns: number, rows: number, passes: { into: THREE.WebGLRenderTarget; material: THREE.Material; background: THREE.Color }[]) {
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-columns, columns, rows, -rows, -4, 4);
  const mesh = new THREE.Mesh(geometry); mesh.frustumCulled = false; mesh.renderOrder = 1;
  const under = new THREE.ShaderMaterial({ uniforms: { uColor: { value: new THREE.Color() } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false, vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: 'uniform vec3 uColor; void main() { gl_FragColor = vec4(uColor, 0.0); }' });
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), under); sheet.frustumCulled = false;
  scene.add(sheet, mesh);
  const target = renderer.getRenderTarget(), autoClear = renderer.autoClear;
  try {
    renderer.autoClear = true;
    for (const { into, material, background } of passes) {
      under.uniforms.uColor.value.copy(background); mesh.material = material;
      renderer.setRenderTarget(into); renderer.render(scene, camera);
      material.dispose();
    }
  } finally { renderer.setRenderTarget(target); renderer.autoClear = autoClear; sheet.geometry.dispose(); under.dispose(); }
}

/** The low sun over the garden and the porch, with one still shadow map. */
export function createSunlight(color: THREE.Color, intensity: number) {
  const sun = new THREE.DirectionalLight(color, intensity), target = new THREE.Vector3(0, 0.4, -3.2);
  sun.target.position.copy(target);
  sun.position.copy(target).addScaledVector(TO_SUN, 30);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 6.4, bottom: -5.4, near: 8, far: 52 });
  sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.02; sun.shadow.radius = 1.6;
  return sun;
}
