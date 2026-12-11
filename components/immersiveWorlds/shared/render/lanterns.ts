import * as T from 'three';
import { seeded } from './noise';

type Point = [number, number, number];
export interface LightField {
  center: Point;
  /** Half extents of this group in metres. */
  spread: Point;
  count: number;
  /** Radius in metres, including the veil around the point source. */
  radius: number;
  color: string;
  power: number;
  drift?: number;
  /** A hanging wire between the left and right ends, with this much sag. */
  cord?: number;
}

/** Stationary tungsten filaments, airborne pollen, fireflies and plankton.
 * World-space depth testing hides them behind props and trees. Very near
 * particles have a soft out-of-focus disc. No textures or per-frame uploads. */
export function lights(parent: T.Object3D, time: { value: number }, seed: number, ...fields: LightField[]) {
  const random = seeded(seed), positions: number[] = [], params: number[] = [], colors: number[] = [];
  const cords: number[] = [];
  for (const { center, spread, count, color, radius, power, drift = 0, cord } of fields) {
    const tint = new T.Color(color);
    const jitter = () => random() * 2 - 1;
    const span = (t: number) => [center[0] + spread[0] * t, center[1] + spread[1] * t - (cord ?? 0) * (1 - t*t), center[2] + spread[2] * t];
    if (cord !== undefined) {
      for (let i = 0; i < 40; i++) cords.push(...span(i/20-1), ...span((i+1)/20-1));
    }
    for (let i = 0; i < count; i++) {
      const p = cord !== undefined ? span((i + .5) * 2 / count - 1) : center.map((c, j) => c + spread[j] * jitter());
      const size = cord !== undefined ? 1 : .35 + random() ** 2;
      const brightness = power * (.55 + random() * .75);
      positions.push(...p);
      params.push(radius * size, random() * 6.28, drift, cord === undefined ? 0 : 1);
      colors.push(tint.r * brightness, tint.g * brightness, tint.b * brightness);
    }
  }
  if (cords.length) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(cords, 3));
    const wire = new T.LineSegments(g, new T.LineBasicMaterial({ color: '#392517', transparent: true, opacity: .65, depthWrite: false }));
    wire.name = 'copper-filament'; wire.raycast = () => {}; parent.add(wire);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(positions,3));
  g.setAttribute('source', new T.Float32BufferAttribute(colors,3));
  g.setAttribute('pulse', new T.Float32BufferAttribute(params,4));
  const mat = new T.ShaderMaterial({
    uniforms: { uTime: time, uPixels: { value: 600 } }, transparent: true, depthWrite: false,
    blending: T.AdditiveBlending,
    vertexShader: `
      attribute vec4 pulse;
      attribute vec3 source;
      uniform float uTime, uPixels;
      varying vec3 vLight;
      varying float vBlur;
      void main() {
        float t = uTime * (.17 + .14 * sin(pulse.y)) + pulse.y;
        vec3 p = position + vec3(sin(t*1.4), .56*cos(.87*t + .9*pulse.y), cos(t*1.24)) * pulse.z;
        vec4 view = modelViewMatrix * vec4(p,1.);
        gl_Position = projectionMatrix * view;
        float depth = max(.1,-view.z);
        float size = pulse.x * uPixels * projectionMatrix[1][1] / depth;
        gl_PointSize = clamp(size, 2.2, 96.);
        vBlur = (1.-smoothstep(.4,2.,depth)) * (1.-pulse.w);
        float sparkle = mix(.54 + .46*sin(.8*uTime+4.2*pulse.y), 1., step(pulse.z,0.));
        vLight = source * min(1., size*.42) * (.07 + .93*sparkle*sparkle);
      }`,
    fragmentShader: `
      varying vec3 vLight;
      varying float vBlur;
      void main() {
        vec2 uv = gl_PointCoord * 2. - 1.;
        float r = dot(uv, uv);
        float core = 1. - smoothstep(.004, .017 + .22*vBlur + .15*fwidth(r), r);
        float aura = .19*exp(-10.*r)+.026*exp(-3.4*r);
        gl_FragColor = vec4(vLight, min(1., (core*(1.-.86*vBlur) + aura) * (1.-smoothstep(.64,1.,r))));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const points = new T.Points(g, mat);
  const size = new T.Vector2();
  points.onBeforeRender = renderer => {
    mat.uniforms.uPixels.value = renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(size).y;
  };
  points.name = 'depth-lights';
  points.frustumCulled = false;
  points.raycast = () => {};
  parent.add(points);
  return points;
}
