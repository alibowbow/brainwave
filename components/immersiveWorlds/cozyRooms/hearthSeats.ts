/*
 * The seats the hearth room is looked at from. Lengths are measured one unit in front of the eye:
 * half the frame is `x` wide and `y` high, wider than any screen shows, so the view can turn a little.
 */

/** How far the view turns either way, in radians. */
export const TURN = { yaw: 0.10, pitch: 0.05 };

export type SeatName = 'narrow' | 'square' | 'wide';

/** The great flames behind the billets, and the small ones that lick round them. */
export type FlameLayer = 'great' | 'lick';
export interface Rect { x0: number; x1: number; y0: number; y1: number }

interface Seat {
  /** A screen shape that chooses this seat. */
  like: number;
  /** What a screen of this seat shows from top to bottom, in degrees. */
  fov: number;
  x: number; y: number;
  /** Pixels per unit in the finished picture. */
  density: number;
  /** The parts of the frame the two layers of fire reach. */
  fire: Record<FlameLayer, Rect>;
}

export const SEATS: Record<SeatName, Seat> = {
  narrow: { like: 0.5, fov: 55, x: 0.56, y: 0.61, density: 2200, fire: { great: { x0: -0.095, x1: 0.095, y0: -0.105, y1: 0.210 }, lick: { x0: -0.085, x1: 0.085, y0: -0.165, y1: 0.005 } } },
  square: { like: 1, fov: 50, x: 0.74, y: 0.55, density: 1500, fire: { great: { x0: -0.095, x1: 0.085, y0: -0.150, y1: 0.120 }, lick: { x0: -0.075, x1: 0.075, y0: -0.215, y1: -0.050 } } },
  wide: { like: 1.78, fov: 45.4, x: 1.20, y: 0.53, density: 1700, fire: { great: { x0: -0.080, x1: 0.080, y0: -0.150, y1: 0.120 }, lick: { x0: -0.075, x1: 0.075, y0: -0.215, y1: -0.050 } } },
};

export const seatFor = (aspect: number): SeatName => aspect < 0.8 ? 'narrow' : aspect < 1.25 ? 'square' : 'wide';

/**
 * The fire as two closed loops of different length, so that together they hardly ever repeat.
 * `seconds` is the length of a loop, `density` the pixels per unit of its frames.
 */
export const FLAMES: Record<FlameLayer, { frames: number; seconds: number; density: number; /** The moment of the endless fire it is taken from. */ start: number }> = {
  great: { frames: 120, seconds: 12, density: 1200, start: 88 },
  lick: { frames: 108, seconds: 9, density: 1200, start: 9.2 },
};
