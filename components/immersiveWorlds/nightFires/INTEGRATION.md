# Night Fires integration handoff

Exclusive worker roots: `components/immersiveWorlds/nightFires/` and `public/immersive-worlds/nightFires/`. No shared app, catalog, player, audio, package, CI or protected scene file is changed. Branch starts at main `14940149cc5c0fccb778b58d4d755a04aea55e53`. Integration owner must wire canonical IDs; this worker must not merge.

| Canonical ID | Default component entry | Independent spatial setting |
| --- | --- | --- |
| `amb:campfire_night` | `MountainCampfireWorld.tsx` (world id `mountain`) | Composed after the card poster: a teepee fire in a ring of rounded stones on a low bank above a sea inlet at nightfall; a weathered deck with a canvas chair, stacked firewood, a crate, a hurricane lantern and an enamel mug among lavender; pines on the left, spruce on the right, hazy hills, pink-lit cloud, the first stars and moving water lapping a pebble shore. |
| `amb:deep_night` | `DeepNightWorld.tsx` | A mountain lookout at night: laid paving behind a rubble parapet with flat coping, a lantern on a timber seat built against it, two old spruces framing the view, carved snowy alpine ranges, a valley of mixed conifers under slowly drifting mist with fog lying between the far ridges, a few house and village lights, a gibbous moon with a modest halo and twinkling stars; no fire or lake. |
| `nature:campfire` | `LakesideCampWorld.tsx` | Violet lake at the end of twilight: a seamed, sagging canvas tent glowing from inside with guy lines and pegs, chair, table/enamel cup, lantern and low campfire on a needle-strewn camp floor with grass, stones, roots and a chopping stump; split firewood with a charred log, a red camp chair turned to the fire, the crescent's wavering glitter path, a far cabin's light on the water and small waves lapping the stones with lace foam, a beached rowboat, shore sedge, mixed conifers on misty headlands and thin cloud streaks. |

All entries are default React components. **The only required prop is `active: boolean`.** Optional `static3D`, `onInteraction(event)` and `className` are available. `static3D` keeps a real rendered first frame while the audio/session can remain active. Import the entry lazily at the same boundary as the existing protected scenes. Give the component a positioned parent with a real height; its single canvas fills that parent. It has no app navigation, sound player, timekeeper or persistent storage.

```tsx
<MountainCampfireWorld active={playing} onInteraction={handleSceneInteraction} />
```

`onInteraction` is optional. Payload:

```ts
{ world: 'mountain' | 'deep' | 'lakeside', kind: 'log-embers' | 'lantern-brightness', value: number /* 0..1 */ }
```

The runtime throttles interaction emissions to one per 650 ms. Log taps gently raise the fire and the rate of rising embers for a few seconds (never a burst). Lantern taps cycle three quiet brightness levels. Pointer travel over 8 CSS pixels, press longer than 650 ms, pointer cancellation, lost capture, blur, hidden state and inactive session do not count as taps. Slow drag is limited to roughly 9° yaw/5° pitch, then eases home. Keyboard actions are focus-revealed buttons. Reduced-motion interaction changes the static rendered frame without restarting a loop.

Pointerdown is delegated to the nearest guarded `data-scene-surface`. It admits the scene subtree and the exact transparent sibling `data-scene-drag` target, excludes native/ARIA interactive chrome, rejects nested foreign surfaces, and gates input to the top holder before capture. All listeners are removed from the same surface on cleanup. The integration owner should include these worlds in the existing outer live-scene/touch-action classification (retain `detailsOpen` → `pan-y`); a scene subtree’s CSS cannot set touch-action on its sibling chrome.

Each canonical world has one `LiveSceneHost` instance. Multiple player/fullscreen holders move the **same canvas/context** to the top holder and return it on release. Hidden, paused, OS reduced motion and the existing `.reduce-motion` class stop rendering. Initialization/resize still produces a real 3D frame. Last release stops immediately; after the shared host's 5-second grace period, geometry, materials, generated texture maps, light shadow maps, render lists and WebGL context are disposed. A WebGL failure displays an explicit short accessible unavailable message; it is never labeled a successful 3D render.

## Existing-engine audio recommendations

No independent AudioContext, player or new recording is included. Suggested quiet layers for the integrator:

| World | Existing engine arrangement | Touch response recommendation |
| --- | --- | --- |
| Mountain | Close gentle fire; insects diffuse; distant owl/wind low and infrequent. | Optional tiny fire crackle gain increase, eased over at least 250 ms, never a loud one-shot. |
| Deep | Wide wind, sparse night birds/insects, low drone if the routine already uses it. | No extra sound required for lamp. |
| Lakeside | Fire near left; lake diffuse front; faint fabric/insects from sides. | Optional gentle fire gain or fabric response; lantern may remain silent. |

These are integration recommendations, not verified audio playback/panning in this isolated branch.

## Verification

See [QA.md](QA.md) for passed checks, exact tested source/bundle hashes and the final desktop/portrait/chrome PNG index. The full three-world run and the later deep-portrait correction are retained as separate, explicitly scoped evidence.

Main commands: `npm run typecheck`, `npm test`, `npm run build`, `npm run check:bundle`.

The main application intentionally does not import these entries until the integration owner wires them. Therefore the isolated production harness **also** compiles all scene code:

```sh
npx vite build --config components/immersiveWorlds/nightFires/qa/vite.config.ts
SCENE_BROWSER_PATH=/path/to/chromium node components/immersiveWorlds/nightFires/qa/verify-night-fires.mjs --serve
```

`--serve` starts and stops only the built QA preview on `127.0.0.1:4190` in the same execution environment. Without it set `SCENE_BASE_URL` to the existing harness. `qa/build/` is ignored and never a production asset. Modest actual PNGs, source/bundle SHA256, motion pairs and test evidence are committed under `qa/evidence/`. This harness uses the real components and shared host, not substitutes.

The software WebGL viewport checks do not establish physical Fold performance, battery/thermal behavior, hardware-GPU FPS, actual browser-tab switching or final app/audio integration. The hidden-state test is explicitly synthetic. The second-holder test exercises the canvas handoff used by fullscreen; the final shared app fullscreen controls remain the integration owner's gate. Water uses an original wave-normal shader that reflects the same procedural night sky and a precomputed skyline of the lake's hills; it is not a planar mirror of every near object.

## Rendering path

The engine renders through the shared HDR pipeline (`../shared/render/hdrPipeline.ts`): half-float MSAA scene target, SSAO, a half-resolution night volume pass (`atmosphere.ts`: height haze, valley/lake mist, analytic fire/lantern glow, smoke plume; 34 steps), bloom and the ACES grade. Without float render targets, or with `?post=off` in the QA harness, it keeps the direct renderer with simple fog. Fire and sky come from the reusable `../shared/render/fireFlame.ts` and `../shared/render/skyNight.ts`. `qa/capture-quality.mjs` captures desktop/portrait PNGs (default port 4312) for visual review.

Frame cost (2026-11-28): shadow maps are drawn when a composition is laid out (the first frame, and a resize that switches between the portrait and landscape layouts), not again on a resize that keeps the layout. Each same-layout resize (the QA harness makes one right after the first frame; a size observer can) used to redraw them: 0.41-0.50 M shadow triangles on that frame. Every frame after the first now costs 0.35-0.53 M triangles (desktop); the first frame, which draws the shadow maps, is unchanged at 0.85-0.99 M. The lakeside camp's small props (the tent's bedding, ropes and trim, the chair's frame and throw, the table's fittings, the mug's rim) and the lantern's brass and dark metal now draw once per material (`shared/render/mergeProps.ts`, baked into each prop group's own frame so the portrait layout still moves them; wood and bark, patterned in object space, stay separate): the lakeside frame drops from 208 to 134 draws on desktop and from 167 to 98 on portrait, the deep night's from 80 to 72 (69 to 61). Static captures match to within 1 level except for one lakeside pixel (10 levels).
