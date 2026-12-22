import * as THREE from 'three';
import { CLOUD_SHADOW_GLSL } from './clouds';
import { WATERLINE_ROCKS, type WaterlineRock } from './rocks';
import { NOISE_GLSL, SKY_GLSL } from './sky';
import { STYLE_GLSL } from './style';
import { WORLD_GLSL } from './world';

/*
 * The sea, on a flat plane seen from a fixed place on the headland. Since the
 * viewer never moves, it is split in two:
 *  - what stays the same at each pixel is worked out once, when the size of
 *    the view changes: the water's colour from its depth and the sand under
 *    it (seaBase), and how far out it is, where the crests lie and how near a
 *    rock is (seaField);
 *  - what moves is drawn over that every frame (SEA_GLSL): the swell's light
 *    and shade, the surf with its lace of foam and the foam's shadow on the
 *    sand, light playing over the shallows, the sun's sheen, and passing clouds.
 */

/** A full-screen quad whose vRay is the direction of the view through each pixel. */
export const RAY_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vRay;
void main() {
  vUv = uv;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 back = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  // Read back from the projection, which may be shifted by less than a pixel.
  float x = (position.x + projectionMatrix[2][0]) / projectionMatrix[0][0];
  float y = (position.y + projectionMatrix[2][1]) / projectionMatrix[1][1];
  vRay = right * x + up * y - back;
  gl_Position = vec4(position.xy, 0.999999, 1.0);
}
`;

const SURF_GLSL = /* glsl */ `
// Distance along the coast, for what varies from one stretch of a crest to the next.
float alongShore(vec2 p) { return p.y - 0.55 * p.x; }
// How many crests out from the shore: they close up over the shallows and
// come in staggered sections, each a little ahead of or behind the next.
float surfPhase(vec2 p, float d) {
  float along = alongShore(p);
  float spacing = (d + 36.0 * (1.0 - exp(-d / 60.0))) / 36.0;
  float section = along / 75.0 + 0.6 * vnoise(vec2(d * 0.02, 5.0));
  float here = hash12(vec2(floor(section), 3.0));
  float next = hash12(vec2(floor(section) + 1.0, 3.0));
  spacing += 0.42 * (mix(here, next, smoothstep(0.45, 1.0, fract(section))) - 0.5) * smoothstep(20.0, 120.0, d);
  return spacing + 0.5 * (vnoise(vec2(along * 0.004, 1.3)) - 0.5) + 0.7 * (fbm3(p * 0.007) - 0.5) + 0.4 * (fbm3(p * 0.02 + 3.0) - 0.5) + 0.16 * (vnoise(p * 0.045 + 9.0) - 0.5);
}
`;

/** The parts of the sea that stay put, drawn into the kept picture behind the land (with the sky above it). */
export function createSeaBase(sunDirection: THREE.Vector3) {
  const material = new THREE.ShaderMaterial({
    uniforms: { uSunDir: { value: sunDirection }, uGeo: { value: 0 } },
    depthTest: false,
    depthWrite: false,
    vertexShader: RAY_VERTEX,
    fragmentShader: /* glsl */ `
      varying vec3 vRay;
      ${NOISE_GLSL}
      ${SKY_GLSL}
      ${WORLD_GLSL}
      ${STYLE_GLSL}
      const vec2 SWELL_DIR = vec2(0.7596, 0.6504);
      void main() {
        if (uGeo > 0.5) { gl_FragColor = vec4(0.0); return; }
        vec3 dir = normalize(vRay);
        if (dir.y >= -1e-5) {
          vec3 sky = skyLight(dir, 1.0);
          // An aeroplane's trail, drawn high across the blue and drifting apart behind it.
          vec2 at = vec2(atan(dir.x, -dir.z) - 0.02, asin(dir.y) - 0.25);
          float along = at.x * 0.94 + at.y * 0.34;
          float off = at.y * 0.94 - at.x * 0.34 + 0.25 * along * along;
          float age = smoothstep(0.2, -0.36, along);
          float width = mix(0.0012, 0.0085, age) * (0.75 + 0.5 * vnoise(vec2(along * 90.0, 3.0)));
          float trail = smoothstep(width, width * 0.35, abs(off)) * smoothstep(0.2, 0.19, along) * smoothstep(-0.42, -0.1, along);
          sky = mix(sky, vec3(1.0), trail * mix(0.95, 0.5, age));
          gl_FragColor = vec4(anime(sky), 0.0);
          return;
        }
        float dist = cameraPosition.y / -dir.y;
        vec2 p = cameraPosition.xz + dir.xz * dist;
        float d = min(coastDistance(p), islandDistance(p));
        float depth = seaDepth(d);
        vec2 across = vec2(SWELL_DIR.y, -SWELL_DIR.x);
        // Cobalt where it runs deep, azure, then turquoise and a milky
        // emerald over the shallows, each colour clear of the next.
        vec3 water = mix(vec3(0.05, 0.31, 0.68), vec3(0.05, 0.5, 0.8), exp(-depth / 17.0));
        water = mix(water, vec3(0.18, 0.84, 0.87), exp(-depth / 6.5));
        // Broad patches where the bottom rises or the wind changes the colour.
        float tide = fbm3(vec2(dot(p, across) * 0.0035, dot(p, SWELL_DIR) * 0.0055) + 13.0);
        // (Only out where it is deep: the shallows stay one clear colour.)
        float deep = smoothstep(5.0, 16.0, depth);
        water = mix(water, water * vec3(0.8, 1.16, 1.06) + vec3(0.0, 0.05, 0.03), smoothstep(0.48, 0.6, tide) * 0.6 * deep);
        water = mix(water, water * vec3(0.9, 0.9, 1.0), smoothstep(0.42, 0.34, tide) * 0.6 * deep);
        vec3 body = water;
        if (depth < 14.0) {
          // Clean pale sand under clear water, barely rippled.
          float ripples = sin(dot(p, vec2(0.52, 0.85)) * 1.7 + 3.0 * vnoise(p * 0.2));
          vec3 sand = vec3(0.9, 1.02, 0.97) * (0.985 + 0.015 * ripples);
          body = mix(water, sand, exp(-depth * vec3(0.42, 0.16, 0.16)));
        }
        // The sky lies on the water where it is seen edge on, and far water sinks into the haze.
        float fresnel = 0.02 + 0.55 * pow(1.0 + dir.y, 7.0);
        body = mix(body, vec3(0.2, 0.62, 0.98), fresnel * 0.55);
        body = mix(body, vec3(0.62, 0.9, 1.0), (1.0 - exp(-dist / 15000.0)) * 0.85);
        gl_FragColor = vec4(anime(body), 0.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return { mesh, material };
}

/** Per pixel of the sea: metres to the shore, which crest it lies on, metres to the nearest rock, and how much of a wave it spans. */
export function createSeaField(rocks: WaterlineRock[]) {
  const material = new THREE.ShaderMaterial({
    uniforms: { uRocks: { value: Array.from({ length: WATERLINE_ROCKS }, (_, i) => (rocks[i] ? new THREE.Vector3(rocks[i].x, rocks[i].z, rocks[i].radius) : new THREE.Vector3())) } },
    depthTest: false,
    depthWrite: false,
    vertexShader: RAY_VERTEX,
    fragmentShader: /* glsl */ `
      varying vec3 vRay;
      uniform vec3 uRocks[${WATERLINE_ROCKS}];
      ${NOISE_GLSL}
      ${WORLD_GLSL}
      ${SURF_GLSL}
      void main() {
        vec3 dir = normalize(vRay);
        float dist = cameraPosition.y / max(-dir.y, 1e-5);
        vec2 p = cameraPosition.xz + dir.xz * min(dist, 60000.0);
        float d = coastDistance(p);
        float gap = 20.0;
        for (int i = 0; i < ${WATERLINE_ROCKS}; i++) {
          if (uRocks[i].z > 0.0) gap = min(gap, distance(p, uRocks[i].xy) - uRocks[i].z);
        }
        float phase = surfPhase(p, max(d, 0.0));
        gl_FragColor = vec4(min(d, 2000.0), min(phase, 60.0), gap, min(fwidth(phase), 1.0));
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  return { mesh, material };
}

/**
 * The moving sea, over its still picture. Needs tNoise, uTime, uEnergy, uDetail.
 * Every look-up names its own level of the noise (blur + log2 of its scale):
 * cheaper than letting the card work it out, and right on both sides of a branch.
 */
const SEA_GLSL = /* glsl */ `
const vec2 SWELL = vec2(0.7596, 0.6504);
vec3 movingSea(vec3 col, vec3 ray, vec4 field, float shadow) {
  float reach = cameraPosition.y / -ray.y;
  vec2 rel = ray.xz * reach;
  vec2 p = cameraPosition.xz + rel;
  float dist = length(ray) * reach;
  float d = field.x;
  // Footprint of a pixel on the water, away from the viewer and across.
  float wide = dist * uDetail;
  float fade = wide * dist / cameraPosition.y;
  float blur = 9.0 + 0.5 * log2(fade * wide);
  float clear = exp(-dist / 5200.0);
  vec2 sea = vec2(dot(p, vec2(SWELL.y, -SWELL.x)), dot(p, SWELL));

  // The swell: long broken bands rolling in, a lit side and a deep side to
  // each, with a painter's few bright strokes along the crests.
  float bands = textureLod(tNoise, vec2(sea.x * 0.00115, sea.y * 0.0042 - uTime * 0.013), blur - 7.6).r;
  float chop = textureLod(tNoise, vec2(sea.x * 0.0052 + uTime * 0.004, sea.y * 0.017 - uTime * 0.034), blur - 5.3).g;
  float swell = bands * 0.55 + chop * 0.45 - 0.5;
  float open = smoothstep(6.0, 60.0, d);
  // Over the shallows the swell only ever brightens the water, so the bottom stays clean.
  float offshore = smoothstep(50.0, 260.0, d);
  col *= 1.0 + 0.62 * mix(max(swell, 0.0) * 0.5, swell, offshore) * clear * open;
  col += vec3(0.06, 0.12, 0.07) * smoothstep(0.02, 0.2, swell) * clear * open;
  float stroke = smoothstep(0.54, 0.66, chop) * smoothstep(0.46, 0.62, bands);
  col = mix(col, vec3(0.5, 0.86, 0.98), stroke * 0.36 * clear * open * smoothstep(16.0, 4.0, fade));

  float foam = 0.0;
  float foamShade = 0.0;
  float lace = 1.0;
  if (d < 330.0) {
    float along = p.y - 0.55 * p.x;
    float phase = field.y + uTime / 9.0;
    float cycle = fract(phase);
    float wave = floor(phase + 0.5);
    // Where a point is from the nearest crest: negative on its face, positive behind it.
    float behind = cycle < 0.5 ? cycle : cycle - 1.0;
    // How much of a wave a pixel spans.
    float pixel = max(field.w, 1e-3);
    float breakLine = 195.0 + 18.0 * (sin(along * 0.013) + sin(along * 0.0047 + 2.0));
    // The surf under the farthest cliffs is finer than a pixel: leave it to the kept picture.
    float seen = smoothstep(26.0, 9.0, fade);
    float zone = smoothstep(330.0, 190.0, d) * seen;
    float inner = smoothstep(80.0, 20.0, d) * seen;
    float progress = smoothstep(breakLine + 10.0, breakLine - 100.0, d);
    // The crests come in sets, and each breaks in stretches that spread along it.
    vec4 crest = textureLod(tNoise, vec2(along * 0.0016, wave * 0.137), 0.0);
    vec4 edge = textureLod(tNoise, vec2(along * 0.011, wave * 0.31 + 0.2), max(blur - 6.5, 0.0));
    float size = (0.45 + 0.55 * crest.r) * (0.55 + 0.45 * sin(wave * 1.25 + crest.a * 2.0)) * zone;
    float broken = smoothstep(0.62 - 0.4 * progress, 0.8 - 0.4 * progress, crest.g + 0.25 * (edge.r - 0.5)) * smoothstep(breakLine + 25.0, breakLine, d) * seen;
    // The net of foam, carried in with the waves, and the same net a step
    // towards the sun: its shadow, on the sand below or on its own far side.
    vec2 net = vec2(along * 0.0125, (d + uTime * 1.3) * 0.021) + (edge.rg - 0.5) * 0.02;
    float energy = 0.8 + 0.25 * uEnergy;
    float trail = broken * exp(-cycle / (0.07 + 0.3 * size)) * 1.05;
    float patches = smoothstep(0.4, 0.75, bands + 0.5 * (crest.r - 0.5));
    float amount = max(trail, max(inner * 0.4, zone * 0.24) * patches) * energy;
    float sharp = 0.05 + 0.05 * smoothstep(0.3, 2.0, fade);
    float cut = 0.97 - 0.62 * amount;
    float there = smoothstep(0.03, 0.12, amount);
    // Only looked up where there is foam to be drawn: on the crests, behind them, by the shore and the rocks.
    float web = 0.55;
    float thrown = 0.0;
    if (amount > 0.03 || abs(behind) < 0.16 + 2.0 * pixel || d < 5.0 || field.z < 3.5) {
      web = textureLod(tNoise, net, blur - 6.0).b;
      float fine = textureLod(tNoise, net * 2.7 + 0.37, blur - 4.6).b;
      lace = web * 0.66 + fine * 0.34;
      // (Too fine to be seen far off.)
      thrown = fade < 2.5 && amount > 0.03 ? textureLod(tNoise, net + vec2(0.012, 0.024), blur - 6.0).b * 0.66 + fine * 0.34 : lace;
    }
    foam = smoothstep(cut - sharp, cut + sharp, lace) * there;
    foamShade = smoothstep(cut - sharp, cut + sharp, thrown) * there;
    // Each wave's face stands up glassy and green, darkest at its foot.
    float face = smoothstep(-0.34, -0.03, behind) * smoothstep(0.01, -0.01, behind) * smoothstep(0.1, 0.5, size) * zone;
    vec3 foot = mix(vec3(0.16, 0.76, 0.84), vec3(0.0, 0.46, 0.76), offshore);
    col = mix(col, mix(foot, vec3(0.3, 0.95, 0.9), smoothstep(-0.2, -0.02, behind)), face * mix(0.35, 0.6, offshore));
    // The crest itself: a crisp white lip with a scalloped edge, thin where
    // the wave runs whole and thick where it breaks. It never drops below a pixel or two.
    float scallop = (web - 0.55) * 0.055 + (edge.g - 0.5) * 0.03;
    float lipHalf = max((0.007 + 0.055 * broken * (0.55 + 0.9 * edge.r)) * energy, 0.9 * pixel);
    float lip = 1.0 - smoothstep(lipHalf - pixel, lipHalf + pixel * 1.2, abs(behind - lipHalf * 0.7 + scallop * broken));
    float whole = smoothstep(0.12, 0.42, size) * (0.55 + 0.45 * smoothstep(0.3, 0.6, edge.r));
    foam = max(foam, lip * max(broken, whole * 0.9));
    foamShade = max(foamShade, (1.0 - smoothstep(lipHalf, lipHalf * 2.0 + pixel, abs(behind + lipHalf * 0.6))) * broken);
    // The last thin sheet at the water's edge, and a collar round each rock.
    foam = max(foam, seen * smoothstep(5.0, 0.5, d) * smoothstep(0.45, 0.6, lace + 0.25 * smoothstep(3.0, 0.0, d)));
    float surge = 1.5 + 0.9 * sin(uTime * 1.3 + along * 0.4);
    foam = max(foam, smoothstep(surge, surge - 0.7, field.z + (web - 0.5) * 1.6));
    // Sunlight drawn into nets by the ripples, playing over the shallows.
    float shallow = smoothstep(95.0, 8.0, d) * smoothstep(1.6, 0.4, fade);
    if (shallow > 0.01) {
      float net1 = textureLod(tNoise, p * 0.014 + vec2(uTime * 0.006, uTime * 0.004), blur - 6.2).b;
      float net2 = textureLod(tNoise, p * 0.017 + vec2(-uTime * 0.005, uTime * 0.007) + 0.4, blur - 5.9).b;
      col += vec3(0.08, 0.06, 0.05) * smoothstep(0.45, 1.05, min(net1, net2) + 0.1) * shallow;
    }
  } else {
    // A few soft whitecaps along the crests of the open sea.
    foam = smoothstep(0.68, 0.76, chop) * smoothstep(0.58, 0.72, bands) * smoothstep(9.0, 3.0, fade) * 0.7;
  }

  // The sun's light on the water: a broad, soft sheen that comes and goes
  // with the swell, where it lies towards the light. No sparks: they read as dust.
  float glint = smoothstep(0.5, 0.72, chop) * smoothstep(300.0, 1500.0, dist) * 0.16 * (1.0 - shadow);

  // Under a cloud the water goes deep blue and stops glinting.
  col *= mix(vec3(1.0), vec3(0.7, 0.84, 0.95), shadow * (0.25 + 0.75 * clear) * mix(0.45, 1.0, offshore));
  // The foam's own shadow, out on deep water only: over the pale bottom it would read as stains.
  col *= 1.0 - 0.2 * foamShade * (1.0 - foam) * offshore;
  // White on top, pale blue in its hollows and on the side turned from the light.
  float hollow = smoothstep(0.7, 0.56, lace) * smoothstep(4.0, 1.0, fade);
  vec3 white = mix(vec3(1.0, 1.0, 0.985), vec3(0.6, 0.9, 1.0), max(hollow * 0.8, 0.5 * smoothstep(0.1, 0.5, foamShade - foam))) * mix(vec3(1.0), vec3(0.9, 0.96, 1.0), shadow);
  col = mix(col, white, foam);
  return min(col + vec3(1.0, 0.99, 0.92) * glint * (1.0 - foam), 1.0);
}
`;

/** The one full-screen drawing of each frame: the kept picture, with the light, wind and water moving over it. */
export function createSeaside(noise: THREE.Texture) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      tBase: { value: null },
      tGround: { value: null },
      tField: { value: null },
      tNoise: { value: noise },
      uTime: { value: 0 },
      uEnergy: { value: 1 },
      uDetail: { value: 0.002 },
    },
    depthTest: false,
    depthWrite: false,
    // Only where nothing nearer has been drawn already.
    stencilWrite: true,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilRef: 1,
    vertexShader: RAY_VERTEX,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vRay;
      uniform sampler2D tBase;
      uniform sampler2D tGround;
      uniform sampler2D tField;
      uniform float uEnergy;
      uniform float uDetail;
      ${CLOUD_SHADOW_GLSL}
      ${SEA_GLSL}
      void main() {
        vec4 base = texture2D(tBase, vUv);
        vec3 col = base.rgb;
        float land = base.a;
        if (land > 0.004) {
          vec4 ground = texture2D(tGround, vUv);
          float shadow = cloudShadow(ground.xy) * ground.w;
          if (ground.z < -5.0 && land > 0.99) {
            // Wind combing the meadow: it leans with each gust and shows its paler side.
            float gust = gustAt(ground.xy);
            float stir = sin(uTime * 1.7 + ground.x * 0.32 + ground.y * 0.21);
            vec3 leaning = textureLod(tBase, vUv + vec2((stir * 0.35 + 1.6 * gust) * uDetail * 1.1, 0.0), 0.0).rgb;
            col = leaning * (1.0 + 0.2 * gust) + vec3(0.05, 0.06, 0.0) * gust;
          } else if (ground.z > -1.0 && ground.z < 17.0 && distance(ground.xy, cameraPosition.xz) < 3300.0) {
            // Each wave runs up the sand in a bright sheet edged with foam, then slides back.
            float shore = ground.y - 0.55 * ground.x;
            vec4 n = textureLod(tNoise, vec2(shore * 0.004, 0.37), 0.0);
            float wave = uTime / 9.0 + 0.9 * n.r;
            float phase = fract(wave);
            float reach = 12.0 * sin(3.1416 * pow(phase, 0.45)) * (0.55 + 0.45 * n.g) + 2.0 * (textureLod(tNoise, ground.xy * 0.03, 1.0).r - 0.5);
            float sheet = smoothstep(reach + 0.5, reach - 0.5, ground.z);
            float edge = smoothstep(reach - 2.6, reach - 0.4, ground.z) * sheet;
            col = mix(col, vec3(0.55, 0.9, 0.93), sheet * 0.55 * land);
            col = mix(col, vec3(1.0), edge * land);
          }
          col *= mix(vec3(1.0), vec3(0.78, 0.86, 0.95), shadow * land);
        }
        if (land < 0.996 && vRay.y < -1e-4) {
          vec2 p = cameraPosition.xz + vRay.xz * (cameraPosition.y / -vRay.y);
          // Close by, a passing cloud only dims the light a little.
          float shadow = cloudShadow(p) * mix(0.25, 1.0, smoothstep(150.0, 900.0, length(vRay) * cameraPosition.y / -vRay.y));
          vec3 sea = movingSea(land > 0.0 ? col : base.rgb, vRay, texture2D(tField, vUv), shadow);
          col = mix(sea, col, land);
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  return { mesh, material };
}
