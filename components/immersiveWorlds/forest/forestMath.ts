/** Deterministic forest layout, in metres. No downloaded meshes or textures. */
export function forestRandom(seed = 7391) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function pondRadius(x: number, z: number) {
  return Math.hypot((x + 0.18) / 2.55, (z + 0.55) / 3.45);
}

/*
 * A brook runs down the valley floor from the misty distance and spills over a
 * stone lip into the pool. Its centreline is analytic in z, so the CPU, the
 * ground shader, the water and the underwater light all agree cheaply.
 */
const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const STREAM = { start: -17.6, lip: -3.7, end: -3.3 };
/** Centreline x of the brook at depth z. */
export function streamX(z: number) { return 0.35 + 0.85 * Math.sin((z + 4) * 0.7); }
/** Horizontal distance from the brook's centreline. */
export function streamDistance(x: number, z: number) {
  const slope = 0.595 * Math.cos((z + 4) * 0.7);
  return Math.abs(x - streamX(z)) / Math.sqrt(1 + slope * slope);
}
/** How much of the brook exists at depth z: it fades out upstream in the mist and ends in the pool. */
export function streamMask(z: number) { return smoothstep(-19, -16.5, z) * (1 - smoothstep(-3.4, -2.9, z)); }
/** Water surface of the brook: a gentle fall toward the pool, then a 12 cm riffle over the lip. */
export function streamSurface(z: number) { return 0.075 + 0.12 * smoothstep(-3.45, -3.95, z) + 0.021 * Math.max(0, -z - 3.95); }
/** Bank profile around the brook bed (metres above the bed at distance d). */
const streamBank = (d: number, z: number) => { const w = 0.24 + 0.07 * Math.sin(z * 1.3 + 0.8); return 1.1 * Math.max(0, d - w) ** 2; };

export function groundHeight(x: number, z: number) {
  const r = pondRadius(x, z);
  const basin = 0.32 - 0.77 * Math.exp(-Math.pow(r / 0.91, 6));
  const hills = Math.max(0, -z - 5) * 0.034;
  const detail = Math.sin(x * 1.7 + z * 0.37) * 0.064 + Math.sin(z * 2.3 - x * 0.67) * 0.032;
  const mask = streamMask(z);
  if (mask <= 0) return basin + hills + detail * Math.min(1, r);
  // The valley floor flattens beside the brook, so its banks stay above the water.
  const d = streamDistance(x, z);
  const g = basin + hills + detail * Math.min(1, r) * (1 - 0.85 * mask * smoothstep(2.2, 0.7, d));
  const bed = streamSurface(z) - 0.09 + streamBank(d, z);
  // Smooth minimum: the channel's banks blend into the floor without a crease.
  const k = 0.06, h = Math.max(k - Math.abs(g - bed), 0) / k;
  return g + (Math.min(g, bed) - h * h * k * 0.25 - g) * mask;
}

let qaStartTime = 0;
/** Owned QA harness only: start the scene clock at a given time (seconds). */
export function setForestQaStartTime(seconds: number) { qaStartTime = Math.max(0, seconds) || 0; }
export function forestQaStartTime() { return qaStartTime; }

export const FOREST_LOOK = { yaw: 0.105, pitch: 0.057 };
export const FOREST_FEEL = { follow: 0.38, settle: 2.8 };

/** GPU twin of the brook's centreline, extent and surface (no dependencies). */
export const GLSL_STREAM = /* glsl */ `
#ifndef FOREST_STREAM_GLSL
#define FOREST_STREAM_GLSL
float forestStreamX(float z) { return 0.35 + 0.85 * sin((z + 4.0) * 0.7); }
float forestStreamDistance(vec2 p) {
  float slope = 0.595 * cos((p.y + 4.0) * 0.7);
  return abs(p.x - forestStreamX(p.y)) * inversesqrt(1.0 + slope * slope);
}
float forestStreamMask(float z) { return smoothstep(-19.0, -16.5, z) * (1.0 - smoothstep(-3.4, -2.9, z)); }
float forestStreamSurface(float z) { return 0.075 + 0.12 * smoothstep(-3.45, -3.95, z) + 0.021 * max(0.0, -z - 3.95); }
/** Height of whichever water lies over p: the pool, or the brook inside its channel. */
float forestWaterSurface(vec2 p) {
  float inBrook = forestStreamMask(p.y) * (1.0 - smoothstep(0.5, 0.7, forestStreamDistance(p)));
  return mix(0.075, max(0.075, forestStreamSurface(p.y)), inBrook);
}
#endif
`;

/** GPU twin of groundHeight() and pondRadius(), for water depth, bed shading and bark moss lines. */
export const GLSL_GROUND = /* glsl */ `
float forestPondRadius(vec2 p) { return length(vec2((p.x + 0.18) / 2.55, (p.y + 0.55) / 3.45)); }
${GLSL_STREAM}
float forestGroundHeight(vec2 p) {
  float r = forestPondRadius(p);
  float basin = 0.32 - 0.77 * exp(-pow(r / 0.91, 6.0));
  float hills = max(0.0, -p.y - 5.0) * 0.034;
  float detail = sin(p.x * 1.7 + p.y * 0.37) * 0.064 + sin(p.y * 2.3 - p.x * 0.67) * 0.032;
  float mask = forestStreamMask(p.y);
  if (mask <= 0.0) return basin + hills + detail * min(1.0, r);
  float d = forestStreamDistance(p);
  float g = basin + hills + detail * min(1.0, r) * (1.0 - 0.85 * mask * smoothstep(2.2, 0.7, d));
  float w = 0.24 + 0.07 * sin(p.y * 1.3 + 0.8);
  float bed = forestStreamSurface(p.y) - 0.09 + 1.1 * pow(max(0.0, d - w), 2.0);
  float k = 0.06, h = max(k - abs(g - bed), 0.0) / k;
  return g + (min(g, bed) - h * h * k * 0.25 - g) * mask;
}
`;

/** Preserve full native DPR on normal displays; cap only excessive pixel counts. */
export function forestPixelRatio(width: number, height: number, deviceRatio: number) {
  return Math.max(1, Math.min(2, deviceRatio || 1, Math.sqrt(4_200_000 / Math.max(1, width * height))));
}
