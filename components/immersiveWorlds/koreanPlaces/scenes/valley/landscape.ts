import * as THREE from 'three';
import { TRODDEN } from '../../../shared/countryside/ground';
import { atmosphere, bank, common, lane, output, paddyLevel, shoulder, vertexWorld, type Valley } from './land';

const skyShader = /* glsl */ `
  varying vec3 vWorld;
  ${common}
  ${atmosphere}
  void main(){
    vec3 dir = normalize(vWorld - cameraPosition);
    gl_FragColor = vec4(sky(throughLens(dir)),1.);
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
    // Only what lies ahead of the ray, never a lamp behind it.
    return step(0.,dot(ray,dir)) / (1. + dot(delta, delta) / sq(rough));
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
    vec3 lampDir = normalize(uLampAt[0].xyz-vWorld);
    vec3 windows = normalize(uLampAt[1].xyz-vWorld);
    // Faint, or a glint seen through a gap in the rice looks like litter.
    col += vec3(1.,.45,.13) * (.42*streak(r,lampDir,.045)+.10*streak(r,windows,.05));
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

// Trodden earth under one baked relief, sampled at two sizes so that it never
// repeats in step. Moon and lamps rake over it; carts have pressed the tracks.
const earthShader = /* glsl */ `
  varying vec3 vWorld;
  varying vec3 vUp;
  varying vec2 vUv;
  ${common}
  ${TRODDEN}
  void main() {
    vec3 p = vWorld;
    Earth e = trodden(p,vUv,vUp,1.);
    vec3 n = e.n, albedo = e.albedo; float wet = e.wet, pool = e.pool, open = e.open;
    float moon = moonReach(p,.0021)*smoothstep(.0,.16,dot(n,uMoonWay));
    vec3 v = unit(cameraPosition-p), h = unit(v+uMoonWay);
    vec3 c = albedo*(uMoonLight*moon*max(dot(n,uMoonWay),0.) + skyOn(n)*open);
    for(int i=0;i<3;i++) c += albedo*lampOn(i,p,n,.12);
    c += albedo*lampOn(3,p,n,.12)*besidePost(p);
    // Damp ground answers a low moon ahead of the eye with a broad sheen;
    // standing water mirrors the sky and keeps the moon small.
    float edge = 1.-max(dot(n,v),0.), rim = edge*edge;
    float glance = max(dot(n,h),0.), sheen = pow(glance,mix(26.,70.,wet))*mix(.035,.30,wet)*(1.-pool);
    c += uMoonLight*moon*sheen*(.25+.75*rim);
    float mirror = (.03+.97*rim*rim*edge)*pool;
    c = mix(c, uSkyLight*(1.5+1.7*rim) + uMoonLight*2.6*smoothstep(.9968,.9992,glance), min(mirror*2.2,.85));
    gl_FragColor = vec4(haze(c,p),1.);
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
  walk.computeVertexNormals();
  add(walk, earthShader).name = 'Lane';
}
