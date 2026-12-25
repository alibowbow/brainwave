/** How the light of the hearth room becomes a picture. scripts/bake-hearth.py holds the same numbers. */
export const HEARTH_LOOK = {
  exposure: 1.33, bloomStrength: 0.13, saturation: 1.04, contrast: 1.1,
  shadowTint: [0.86, 0.94, 1.1] as [number, number, number], highlightTint: [1.07, 1.0, 0.9] as [number, number, number],
  vignette: 0.27, grain: 0.008,
};
