import * as THREE from 'three';
import { atmosphere, bank, common, lane, output, paddyLevel, shoulder, vertexWorld, type Valley } from './land';

const skyShader = /* glsl */ `
  varying vec3 vWorld;
  ${common}
  ${atmosphere}
  void main(){
    vec3 dir = normalize(vWorld - cameraPosition);
    gl_FragColor = vec4(sky(dir),1.);
    ${output}
  }
`;

// Narrow specular highlights travel in wind bands. The analytic lamps and
// lunar reflection use the actual camera ray, even on non-HDR devices.
const waterShader = /* glsl */ `
  varying vec3 vWorld;
  ${common}
  ${atmosphere}
  float streak(vec3 ray, vec3 dir, float rough) {
    vec2 delta = (ray.xy - dir.xy) * vec2(1.,.4);
    return 1. / (1. + dot(delta, delta) / sq(rough));
  }
  void main(){
    vec2 p = vWorld.xz;
    vec3 v = normalize(cameraPosition-vWorld);
    float t = uSeconds;
    vec2 n = texture2D(uField,p*vec2(.039,.087)+vec2(.017,-.013)*t).gb-.5;
    vec2 b = texture2D(uField,p*vec2(.123,.186)+vec2(.006,.018)*t).bg-.5;
    float dist = length(p-uTouch.xy);
    float age = t - uTouch.z;
    float radial = cos(32.*(dist-age*.62)) * exp(-8.*abs(dist-age*.62)-age*1.6);
    vec2 slope = (n*vec2(.044,.109)+b*vec2(.054,.125)) + .08*radial*(p-uTouch.xy)/(.001+dist);
    vec3 r = reflect(-v,normalize(vec3(slope.x,1.,slope.y)));
    vec3 col = sky(r) * vec3(.43,.66,.78) + vec3(.001,.008,.009);
    vec3 h = normalize(v+uMoon);
    float glitter = exp(-sq(h.x/.040) - sq((h.z+slope.y*.5)/.18));
    col += vec3(.38,.67,.84) * (glitter*.27 + .84*streak(r,uMoon,.021));
    vec3 lampDir = normalize(uLamp-vWorld);
    vec3 windows = normalize(farmhouse-vWorld);
    col += vec3(1.,.37,.072) * (1.4*streak(r,lampDir,.03)+.62*streak(r,windows,.021));
    col += vec3(.92,.21,.021)*1.04*streak(r,normalize(lantern-vWorld),.035);
    // The silt is stationary. Only small depressions in the soil catch a
    // reflection, and their outline stays fixed as the wind crosses the field.
    vec4 relief = texture2D(uField,p*vec2(.17,.135));
    float pool = smoothstep(.44,.63,dot(relief,vec4(.31,.43,.20,.06)));
    vec3 silt = vec3(.009,.014,.012)*(.55+.83*relief.b);
    // Small, separated flecks of skylight between planted clumps.
    col += vec3(.028,.063,.088)*smoothstep(.37,.76,b.x+.5)*smoothstep(.09,.42,v.y);
    col = mix(silt,col*.62,pool);
    gl_FragColor = vec4(haze(col, vWorld),1.);
    ${output}
  }
`;

const earthShader = /* glsl */ `
  varying vec3 vWorld;
  varying vec2 vUv;
  uniform sampler2D uSoil;
  ${common}
  void main() {
    vec3 p = vWorld;
    vec2 st = p.xz*.68;
    vec4 moss = texture2D(uField, st*.19);
    vec3 soil = texture2D(uSoil, st + .091*moss.rg).rgb;
    float gravel = dot(soil,vec3(.35,.49,.16));
    float rim = 1. - smoothstep(.55,1.17, abs(vUv.x)+.3*(moss.g-.5));
    float depth = sat(.5 + vWorld.y*2.);
    vec3 albedo = mix(vec3(.017,.057,.03),vec3(.173,.196,.224),rim) * sq(gravel+.08);
    albedo *= depth * (.49+.62*moss.r+.24*moss.g+.16*moss.b);
    vec3 toLamp = uLamp - p;
    float gold = falloff(toLamp*.41);
    vec3 view = normalize(cameraPosition - p);
    vec3 rn = normalize(vec3((gravel - soil.g)*2. + .18*(moss.a-.5),1.,(gravel-.4)*.55));
    vec3 r = reflect(-view,rn);
    float wet = .21*smoothstep(.62,.80,moss.r*.41+moss.b*.21+moss.g*.38+.74*(.37-gravel)) * rim;
    float glaze = pow(sat(dot(r,uMoon)),23.);
    float wheel = abs(vUv.x)-.49+.033*sin(vUv.y*2.1)+.093*(moss.b-.5);
    float track = exp(-sq(wheel/.18));
    float grass = (1.-smoothstep(.03,.24,abs(vUv.x+.15*(moss.r-.5)))) *
      smoothstep(.53,.72,dot(moss,vec4(.19,.34,.29,.18)));
    vec3 color = albedo * (.32+.68*rim) * (1.-.57*wet) * (.84+.65*track);
    color += vec3(.027,.03,.032)*track*soil.r;
    color = mix(color,vec3(.016,.042,.012)*(.47+moss.a),.56*grass);
    color += vec3(.031,.048,.060)*rim*smoothstep(6.,22.,-p.z)*(.55+.53*gravel+.22*track);
    color += vec3(.31,.49,.66) * (.09*glaze*gravel + wet*(.12+.29*glaze));
    color += vec3(1.,.43,.116) * (.54*gold*sq(gravel+.115) + .34*pow(sat(dot(r,normalize(toLamp))),37.) * (wet+.3));
    color += .97*flameLight(p)*(.26+.85*gravel+1.36*wet);
    gl_FragColor = vec4(haze(color, p),1.);
    ${output}
  }
`;

export function landscape({ scene, uniforms }: Valley) {
  const add = (geo: THREE.BufferGeometry, frag: string, side: THREE.Side = THREE.DoubleSide) => {
    const obj = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        uniforms,
        side,
        vertexShader: vertexWorld,
        fragmentShader: frag,
      })
    );
    scene.add(obj);
    return obj;
  };
  const dome = add(new THREE.SphereGeometry(162, 42, 22), skyShader, THREE.BackSide);
  dome.material.depthWrite = false;
  dome.renderOrder = -1;
  const water = add(new THREE.PlaneGeometry(120, 49), waterShader);
  // Draw after opaque rice and earth so depth testing can skip hidden reflections.
  water.renderOrder = 1;
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, paddyLevel, -23);
  const seg = 28,
    length = 272;
  const walk = new THREE.PlaneGeometry(1, 1, seg, length);
  const { position, uv } = walk.attributes;
  for (let j = 0; j <= length; j++) {
    const d = j <= 140 ? j * 0.12 : 16.8 + (j - 140) * 0.30;
    for (let i = 0; i <= seg; i++) {
      const s = ((2 * i) / seg - 1) * 1.53;
      const k = j * (seg + 1) + i;
      const y = bank(d, s) - 0.15 * Math.max(0, Math.abs(s) - 1);
      position.setXYZ(k, lane(d) + s * shoulder(d), y, -d);
      uv.setXY(k, s, d);
    }
  }
  add(walk, earthShader);
}
