/** A world's own first frame, rendered offline by scripts/generate-world-posters.mjs.
 * The file name is the world id, so no lookup table ships with the app. */
export const worldPosterUrl = (id: string, tall: boolean) =>
  `${import.meta.env.BASE_URL}immersive-worlds/posters/${id.replace(/:/g, '-')}-${tall ? 'tall' : 'wide'}.webp`;
