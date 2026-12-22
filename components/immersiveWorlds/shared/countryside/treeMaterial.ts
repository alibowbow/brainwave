import * as THREE from 'three';
import { breeze, COUNTRY, output, stream, type Countryside } from './kit';

// The center of each wood ring, and the attachment point of each leaf,
// carry the same deformation at a fork. The root has zero compliance.
const vertex = /* glsl */ `
  ${COUNTRY}
  ${breeze}
  attribute vec4 joint;
  attribute float shade;
  centroid varying vec2 vUv;
  centroid varying vec3 vWorld;
  centroid varying float vLight;
  centroid varying vec3 vNormalAt;
  #ifdef LEAVES
    attribute vec2 flutter;
    centroid varying float vGlint;
    vec2 twist(vec2 dir, float angle) {
      float c = cos(angle), s = sin(angle);
      return mat2(c,s,-s,c)*dir;
    }
  #endif
  void main(){
    vec3 q = joint.xyz;
    float f = joint.w;
    float t = uSeconds;
    // A short phase lag grows from the anchored trunk to the tips.
    float phase = windPhase(q.xz) + .58*f;
    // The rice feels the whole wave. Wood follows the slower swell;
    // fine flutter only picks up near the crest of a gust.
    float swell = smoothstep(.47,.98,gustAt(phase));
    float slow = sin(.31*phase-.14*t+.44*f-.13*q.y);
    float ripple = sin(.65*phase-.23*t+.53*q.y+.38*slow);
    float bend = f*(.24+.76*f)*(.48+.52*swell);
    vec3 push = bend*vec3(
      .052*slow+.013*f*ripple+.029*swell,
      .015*sin(phase*.41+.45*q.y)+.009*f*ripple-.012*swell,
      .019*cos(.31*phase-.19*t+.62*q.y)
    );
    push.x += .064*f;
    vec3 d = position-q;
    vLight = shade;
    vNormalAt = normal;
    #ifdef LEAVES
      // Bending the petiole and twisting the blade run at different rates.
      float beat = flutter.x + 1.15*phase-.47*t;
      float rustle = sin(beat+.5*ripple) + .35*sin(1.41*beat-.37*t);
      float flutterAmount = flutter.y*(.07+.22*swell);
      float turn = flutterAmount*(.58*ripple+.41*slow+.74*rustle);
      d.xy = twist(d.xy,turn);
      d.yz = twist(d.yz,turn*.56+.22*flutterAmount*cos(beat));
      float reflection = .5+.5*sin(flutter.x+turn*3.+.14*ripple);
      vGlint = reflection*reflection;
    #endif
    vWorld = q+push+d;
    vUv = uv;
    gl_Position = projectionMatrix*viewMatrix*vec4(vWorld,1.);
  }
`;

export const FOLIAGE = /* glsl */ `
  /** One texel of a spray: leaf.r is the fold, g the age, b the veins; \`light\` how open to the sky it hangs. */
  vec3 leafLit(vec3 p, vec3 n, vec3 v, vec4 sampleLeaf, float light, float glint) {
    // The fold and veins of each leaf tilt it a little off its spray.
    // Every leaf hangs its own way; its age serves as its dice. Waves rather than
    // jumps, and calmer where a pixel spans several leaves, or a crown would sparkle.
    float calm = 1./(1.+sq(fwidth(sampleLeaf.g)*9.)), own = sampleLeaf.g*9.;
    n = unit(n + (sampleLeaf.r-.62)*vec3(1.1,.9,0.)*(.4+.6*calm) + vec3(sin(own),cos(own*1.7),sin(own*2.3+1.))*.55*calm);
    float tone = .30+1.05*sampleLeaf.r, open = clamp(light,.06,1.3);
    vec3 leaf = mix(vec3(.034,.056,.036),vec3(.088,.104,.052),sampleLeaf.g)*tone;
    // Some of the moon always finds a way through a crown.
    float moon = mix(.20*open,1.,moonAmong(p+uMoonWay*.22,.0066,fract(dot(p,vec3(.71,.53,.37))))), face = dot(n,uMoonWay);
    vec3 c = uMoonLight*moon*(leaf*max(face,0.) + leaf*vec3(1.05,1.15,.72)*max(-face,0.)*.85);
    float glance = max(dot(n,unit(uMoonWay+v)),0.); glance *= glance; glance *= glance; glance *= glance;
    c += uMoonLight*vec3(.80,.98,.92)*moon*glance*(.07+.15*sat(glint))*tone*tone;
    c += leaf*skyOn(n)*open*2.3 + vec3(.008,.013,.017)*open*sampleLeaf.b*.5;
    c += leaf*vec3(.62,.80,.70)*lampsOn(p,n,.45);
    return c;
  }
  vec3 barkLit(vec3 p, vec3 n, vec3 v, vec2 at, float light) {
    // The longitudinal bark grain follows the sweep even on horizontal limbs.
    vec2 coord = at*vec2(.49,.122);
    vec4 relief = texture2D(uField,coord);
    vec4 split = texture2D(uField,coord*1.74+.16*relief.rg), fine = texture2D(uField,coord*5.3);
    float ridge = smoothstep(.36,.66,split.g*.72+.28*fine.b);
    float lichen = smoothstep(.60,.74,relief.r*.48+.28*split.b+.24*relief.g);
    vec3 side = unit(cross(n,vec3(0.,1.,0.)) + vec3(1e-4));
    n = unit(n + side*(fine.g-.5)*1.1 + side*(split.g-.5)*.9);
    vec3 bark = mix(vec3(.020,.016,.013),vec3(.098,.083,.068),ridge)*(.7+.6*fine.r);
    bark = mix(bark,vec3(.105,.118,.088),lichen*.6);
    float moon = moonReach(p+uMoonWay*.16,.0022);
    vec3 c = bark*(uMoonLight*moon*max(dot(n,uMoonWay),0.) + skyOn(n)*(.35+.55*sat(light)) + lampsOn(p,n,.15));
    float edge = 1.-abs(dot(n,v)); edge *= edge;
    c += uMoonLight*moon*edge*max(dot(n,uMoonWay)+.25,0.)*.05*ridge;
    return c;
  }
`;

const fragment = /* glsl */ `
  ${COUNTRY}
  ${FOLIAGE}
  centroid varying vec2 vUv;
  centroid varying vec3 vWorld;
  centroid varying float vLight;
  centroid varying vec3 vNormalAt;
  #ifdef LEAVES
    uniform sampler2D uSpray;
    centroid varying float vGlint;
  #endif
  void main(){
    vec3 p = vWorld, v = unit(cameraPosition-p), n = unit(vNormalAt);
    float coverage = 1.;
    #ifdef LEAVES
      vec4 sampleLeaf = texture2D(uSpray,vUv);
      if(sampleLeaf.a<.27) discard;
      coverage = smoothstep(.25,.64,sampleLeaf.a);
      vec3 c = leafLit(p,n,v,sampleLeaf,vLight,vGlint);
    #else
      vec3 c = barkLit(p,n,v,vUv,vLight);
    #endif
    gl_FragColor = vec4(haze(c,p),coverage);
    ${output}
  }
`;

// Four scales on a single mipmapped sheet. Red holds the leaf fold, green
// the age of the leaf, and blue the edge and central vein.
export function leafTexture() {
  const canvas = document.createElement('canvas');
  const size = 512;
  canvas.width = canvas.height = size * 2;
  const ctx = canvas.getContext('2d')!;
  // Drawn in units of the first sheet, 384 to a cell.
  ctx.scale(size / 384, size / 384);
  const random = stream(906);
  function leaf(x: number, y: number, a: number, length: number) {
    const w = length * (0.155 + random() * 0.09);
    const hue = Math.floor(9 + random() ** 3 * 174);
    const value = Math.floor(97 + random() * 154);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    for (const side of [1, -1]) {
      const k = side === 1 ? value : Math.floor(value * 0.76);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(w * side * 1.45, -length * 0.18, w * side * 0.95, -length * 0.55, 0, -length);
      ctx.quadraticCurveTo(0.11 * w, -length * 0.4, 0, 0);
      ctx.fillStyle = 'rgb(' + k + ',' + hue + ',0)';
      ctx.fill();
      if (length > 90) {
        for (let i = 1; i <= 6; i++) {
          const t = i / 9;
          ctx.beginPath();
          ctx.moveTo(0, -length * t);
          ctx.quadraticCurveTo(0.55 * w * side, -length * (t + 0.055), w * side * (1.05 - t), -length * (t + 0.21));
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = 'rgba(196,62,170,.56)';
          ctx.stroke();
        }
      }
    }
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(0.11 * w, -length * 0.43, 0, -length * 0.95);
    ctx.strokeStyle = 'rgb(196,73,215)';
    ctx.lineWidth = 0.018 * length + 0.55;
    ctx.stroke();
    ctx.restore();
  }
  function twig(x: number, y: number, a: number, len: number, count: number, leafSize = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    const bend = (random() - 0.5) * len * 0.37;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(0, -len * 0.52, bend, -len);
    ctx.strokeStyle = 'rgb(95,24,12)';
    ctx.lineWidth = Math.max(2, len * 0.017);
    ctx.stroke();
    for (let i = 0; i < count; i++) {
      const t = 0.16 + (0.78 * i) / count;
      const angle = (i % 2 ? 1 : -1) * (1.36 - 0.74 * t + random() * 0.31);
      leaf(bend * t * t, -t * len, angle, leafSize * len * (0.32 + 0.18 * random() - 0.13 * t));
    }
    leaf(bend, -len, bend / len, len * 0.28 * leafSize);
    ctx.restore();
  }
  leaf(192, 380, 0, 369);
  twig(576, 380, -0.06, 276, 12);
  for (let tile = 0; tile < 2; tile++) {
    const x = 192 + tile * 384;
    // Many small leaves on alternating shoots, darkest where they were drawn first.
    for (let j = 0; j < 11; j++) {
      twig(x, 748 - j * 20, (j % 2 ? -1 : 1) * (1.16 - 0.075 * j + random() * 0.16), 158 - 5 * Math.abs(j - 5) + random() * 18, 15, 0.62);
    }
    twig(x, 764, 0, 268, 20, 0.62);
  }
  return new THREE.CanvasTexture(canvas);
}

export function treeMaterial(uniforms: Countryside, leaves: boolean) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    alphaToCoverage: leaves,
    uniforms: leaves ? { ...uniforms, uSpray: { value: leafTexture() } } : uniforms,
    defines: leaves ? { LEAVES: 1 } : {},
    vertexShader: vertex,
    fragmentShader: fragment,
  });
}
