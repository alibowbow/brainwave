# Baking the hearth room (불멍 힐링)

The app does not draw the hearth room; it shows pictures of it (`../hearthRoom.ts`). The room itself
(`../hearth.ts` with `hearthFire.ts`, `hearthDecor.ts`, `stoneRelief.ts`, …) is only drawn here. After
changing anything in it, bake it again.

```sh
npx vite --port 5199 --strictPort &
export SCENE_BROWSER_PATH=/path/to/chromium
OUT=/tmp/hearth-raw
for S in narrow square wide; do
  # the room: large, many exposures; then small ones for the fire's share, the embers' share and the window
  node scripts/bake-hearth.mjs $OUT "[[\"still\",\"$S\",{\"samples\":12,\"label\":\"full\"}],
    [\"still\",\"$S\",{\"scale\":0.3,\"samples\":4,\"label\":\"day\"}],
    [\"still\",\"$S\",{\"scale\":0.3,\"samples\":4,\"flicker\":0,\"label\":\"nofire\"}],
    [\"still\",\"$S\",{\"scale\":0.3,\"samples\":4,\"heat\":0.8,\"label\":\"dim\"}],
    [\"glass\",\"$S\",0.3],[\"places\",\"$S\"],[\"flames\",\"$S\",\"great\"],[\"flames\",\"$S\",\"lick\"]]"
done
pip install numpy pillow opencv-python-headless
python3 scripts/bake-hearth.py $OUT
```

About ten minutes a seat without a GPU. The result is `public/immersive-worlds/hearth/v1/*.webp` and
`../hearthFilm.json`. Installed apps keep these files for good, so give the folder a new version
(`v2`, in `bake-hearth.py` and `hearthRoom.ts`) whenever pictures that were already released change.

What each file holds, per seat (`narrow` phones, `square`, `wide`):

| file | content |
| --- | --- |
| `room` | the still room in linear light, packed as `(x / (x + 0.45)) ^ (1 / 2.2)`, glow included |
| `parts` | three grey pictures, one under the other: share of the light that comes from the fire, share that comes from the embers, where window glass is seen |
| `great`, `lick` | a closed loop of the flames behind and in front of the logs: light above, cover below |
| `*-moves` | how every frame moves into the next, so that ten pictures a second become sixty |
