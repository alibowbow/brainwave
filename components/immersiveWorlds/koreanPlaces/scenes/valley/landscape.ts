import * as THREE from 'three';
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
  uniform sampler2D uSoil;
  ${common}
  void main() {
    vec3 p = vWorld;
    vec4 broad = texture2D(uField, p.xz*.029), patches = texture2D(uField, p.xz*.113+.31);
    const mat2 aside = mat2(.8,.6,-.6,.8);
    vec4 near = texture2D(uSoil, p.xz*.57+.06*(patches.rg-.5)), far = texture2D(uSoil, aside*p.xz*.21+.37);
    float track = exp(-sq((abs(vUv.x)-.49+.033*sin(vUv.y*2.1)+.07*(patches.g-.5))/.19));
    float verge = smoothstep(.70,1.06,abs(vUv.x)+.34*(patches.b-.5)+.18*(patches.r-.5));
    float middle = (1.-smoothstep(.05,.24,abs(vUv.x+.13*(patches.r-.5))))*smoothstep(.44,.66,patches.g*.6+broad.r*.4);
    float loose = 1.-.62*track;
    vec2 slope = (near.rg-.5)*1.9*loose + (far.rg-.5)*aside*1.5;
    // Relief finer than a pixel would only sparkle.
    slope *= 1./(1.+sq(fwidth(p.z)*22.));
    float hollow = near.b*.65+far.b*.35, damp = track*smoothstep(.54,.68,broad.g*.55+broad.b*.45+.30*(.5-hollow));
    // Rain still stands in the lowest hollows of the ruts, with a clean shoreline.
    float pool = damp*smoothstep(.035,.075,.565-hollow-.30*(1.-damp));
    slope *= 1.-.35*damp;
    vec2 ripple = (texture2D(uField,p.xz*.9+vec2(.021,-.013)*uSeconds).rg-.5)*.007;
    vec3 n = unit(mix(unit(vUp)*sign(vUp.y) + vec3(slope.x,0.,slope.y), vec3(ripple.x,1.,ripple.y), pool));
    float high = hollow, stone = near.a*.75*loose+far.a*.35*loose;
    vec3 soil = mix(vec3(.052,.041,.031),vec3(.155,.126,.094),smoothstep(.30,.72,high+.18*(patches.g-.5)));
    soil = mix(soil,vec3(.19,.162,.126),track*(.42+.4*patches.b));
    vec3 albedo = mix(soil,vec3(.215,.205,.19)*(.55+.9*patches.a),stone);
    albedo = mix(albedo,vec3(.034,.047,.02)*(.6+1.1*high+.5*patches.a),max(verge,.75*middle));
    float wet = damp;
    albedo *= (1.-.38*wet)*(1.-.62*pool);
    float open = mix(1.,.42,verge)*mix(.72,1.,high);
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
c += uLampTint[0]*.02*pool*smoothstep(.985,.9995,max(dot(n,unit(v+unit(uLampAt[0].xyz-p))),0.))*(.2+rim);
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
