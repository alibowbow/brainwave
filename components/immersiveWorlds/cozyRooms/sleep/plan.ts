import * as THREE from 'three';

/*
 * 수면 준비: measurements every part of the bedroom shares, and the window's
 * own shadow. The viewer leans against the headboard and looks down the bed
 * at a window over rice fields. Metres; the window wall is at negative z.
 */

export const ROOM = { x0: -2.9, x1: 1.98, z0: -2.9, z1: 3.5, height: 3.02 } as const;
/** Clear opening of the window in the wall's plane. */
export const WIN = { x0: -1.14, x1: .84, y0: .5, y1: 2.56 } as const;
/** The panes stand back in the thickness of the wall. */
export const GLASS_Z = ROOM.z0 - .16;
/** Plane the sheer curtains hang in. */
export const SHEER_Z = ROOM.z0 + .16;
export const BED = { x0: -1.36, x1: .6, z0: .52, z1: 3.3, top: .56 } as const;

/** Direction the moonlight travels. */
export const MOON_TRAVEL = new THREE.Vector3(-.1, -.37, 1).normalize();
/** Where the moon is seen in the sky, lower than its light suggests so the window can frame it. */
export const MOON_SEEN = new THREE.Vector3(-.052, .128, -1).normalize();

/** Glazing bars: two sashes, each two panes wide and three high. */
export const BARS = {
  x: [[(WIN.x0 + WIN.x1) / 2, .05], [WIN.x0 + (WIN.x1 - WIN.x0) * .25, .013], [WIN.x0 + (WIN.x1 - WIN.x0) * .75, .013]] as const,
  y: [[WIN.y0 + (WIN.y1 - WIN.y0) * .345, .013], [WIN.y0 + (WIN.y1 - WIN.y0) * .67, .013]] as const,
  frame: .06,
};

const f = (n: number) => n.toFixed(4);

/** Uniforms of the moving window shadow, shared by every surface the moon reaches. */
export interface GateUniforms {
  uGap: THREE.IUniform<THREE.Vector2>;
  tBranch: THREE.IUniform<THREE.Texture | null>;
  uSway: THREE.IUniform<THREE.Vector2>;
}

/**
 * moonGate(p): how much of the moon a point sees through the window. Bars,
 * sheer curtains and the branch outside cast the shadow; it is worked out
 * rather than drawn, so it can move with curtain and wind at no cost, and
 * each edge softens with its distance as the moon's real disc makes it.
 */
export const MOON_GATE = /* glsl */ `
uniform vec2 uGap;
uniform sampler2D tBranch;
uniform vec2 uSway;
const vec3 MOON_TRAVEL = vec3(${f(MOON_TRAVEL.x)}, ${f(MOON_TRAVEL.y)}, ${f(MOON_TRAVEL.z)});
/** Share of a soft footprint of half-width s at q that lies between a and b. */
float gateSpan(float q, float s, float a, float b) { return clamp((min(q + s, b) - max(q - s, a)) / (2.0 * s), 0.0, 1.0); }
float moonGate(vec3 p) {
  float run = (p.z - ${f(GLASS_Z)}) / MOON_TRAVEL.z;
  if (run <= 0.0) return 1.0;
  vec2 q = p.xy - MOON_TRAVEL.xy * run;
  float s = 0.006 + run * 0.0085;
  float open = gateSpan(q.x, s, ${f(WIN.x0 + BARS.frame)}, ${f(WIN.x1 - BARS.frame)}) * gateSpan(q.y, s, ${f(WIN.y0 + BARS.frame)}, ${f(WIN.y1 - BARS.frame)});
  if (open <= 0.0) return 0.0;
  ${BARS.x.map(([x, h]) => `open *= 1.0 - gateSpan(q.x, s, ${f(x - h)}, ${f(x + h)});`).join('\n  ')}
  ${BARS.y.map(([y, h]) => `open *= 1.0 - gateSpan(q.y, s, ${f(y - h)}, ${f(y + h)});`).join('\n  ')}
  float bare = gateSpan(q.x + 0.012 * sin(q.y * 5.0), s * 1.6, uGap.x, uGap.y);
  open *= mix(0.2, 1.0, p.z < ${f(SHEER_Z)} ? 1.0 : bare);
  vec2 at = vec2((q.x - ${f(WIN.x0)}) / ${f(WIN.x1 - WIN.x0)}, (q.y - ${f(WIN.y0)}) / ${f(WIN.y1 - WIN.y0)}) + uSway * (0.4 + q.y * 0.3);
  return open * (1.0 - 0.8 * textureLod(tBranch, at, clamp(1.0 + run * 0.55, 0.0, 5.0)).r);
}
`;
