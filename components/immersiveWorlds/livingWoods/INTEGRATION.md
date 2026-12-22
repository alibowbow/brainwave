# Living woods — isolated integration handoff

Base: `14940149cc5c0fccb778b58d4d755a04aea55e53` (origin/main fetched 2026-10-04). Branch: `codex/living-woods-four-worlds`. Do not merge this worker PR automatically: shared integration is owned by another Work.

## Entry points

All files below default-export a React component. Only `active: boolean` is required. Optional `static3D?: boolean` requests a real first WebGL frame without animation. Optional `onInteraction?: (event: LivingWoodsInteraction) => void` supplies a bounded event to the existing shared audio engine.

| Canonical ID | Entry relative to this directory | Setting |
|---|---|---|
| `country_morning` | `MorningPorchWorld.tsx` | Seated wooden porch, celadon tea on a low table, flower garden, onggi jars, a terraced valley with a stream and hamlet |
| `amb:rainy_forest` | `RainyForestWorld.tsx` | Broad leaf shelter, wet fern understory, rain/puddles |
| `amb:deep_forest` | `AncientForestWorld.tsx` | Old-growth trunk, buttress roots, moss and shaded depth |
| `nature:bamboo_grove` | `BambooWorld.tsx` | Segmented bamboo grove beside shallow flowing stream |

Mount inside a positioned parent with a nonzero height. Entry fills that parent. The integration owner must wire the exact IDs in its own shared registry; this branch intentionally has no shared catalog/App/SessionBackdrop modifications. Code and materials for each world are independent; only renderer lifetime and interaction policy are shared inside this owned group.

## Lifetime, motion, and interaction

- Reuses the read-only shared `LiveSceneHost`. One canvas/engine per world is reparented to the top holder, including fullscreen. The second holder must use the same world entry; it does not make another context.
- The holder controls `active`; `useSceneMotion` also stops RAF for hidden documents, OS reduced-motion, and the app's `.reduce-motion` class. `static3D` is explicit and optional. The first frame renders even when inactive/static/reduced. Resize repaints frozen 3D.
- Last-holder release stops immediately; the shared host's existing 5-second retention window permits quick remount. After it expires, listeners, shadow maps, geometries, materials, textures and renderer/context are released.
- Real raycast hit on a near interactive object is required. A gesture must stay within 8 CSS px, last less than 700 ms, and not be cancelled. Dragging away and back is never treated as a tap. Non-primary pointers and UI controls are ignored.
- Slow bounded look is limited to ±0.14 rad yaw / ±0.08 rad pitch and eases back. Interactions require running motion, are separated by at least 650 ms, and emit strength `0.24`.
- `world`, `sceneId`, `kind`, `strength` are defined in `types.ts`. Kinds: `tea-ripple`, `leaf-drip`, `leaf-rustle`, `bamboo-leaf`. These are visual events, not new audio types. No AudioContext, playback, samples, network services or permissions are created here.

## Rendering

- Each world's scene module is loaded on demand from `engine.ts` (`import()` per world), so a session downloads only its own scene code; the shared foliage, tree and bark modules live in `../shared/render/`.
- When float colour targets are available, the engine renders through the shared HDR pipeline (`../shared/render/hdrPipeline.ts`): multisampled half-float scene, SSAO, a half-resolution world volume pass (mist and canopy god rays, ≤40 steps), bloom, ACES tone curve and a per-world grade. The pipeline is created in `init()` after the world is built, follows every applied resize and is disposed with the engine. Without float targets the previous direct renderer path is used unchanged (`canvas.dataset.post` reports `direct`).
- Lighting is one key light (sun, or the overcast opening for rain) whose visibility through the canopy is shared by every surface and the volume pass, plus a small PMREM radiance probe baked from each world's procedural sky. Foliage wind and leaf translucency are vertex/fragment shader work; the shadow map stays static between interactions as before.

## Existing audio recommendations

These are integration suggestions only; this branch does not change current mixes or claim audio QA.

| World | Existing engine layers | Direction |
|---|---|---|
| Morning | `birds`, `forest` | Near/far birds; light foliage, no loud close call |
| Rainy | `rain`, `forest`, restrained `stream` | Leaf/soil/water impact depth; no `thunder`/`dthunder` |
| Ancient | `forest`, `cuckoo`, `woodpecker`, `stream` | Restrained distant calls and quiet stream behind the seated listener |
| Bamboo | `bamboo`, `stream`, `birds` | Hollow knocks/leaf friction, close flowing water, distant birds |

Use existing gain ramps and the shared engine, maintaining user volume and mute choices. Do not map every touch to a loud or immediately repeated sample. A silent touch response is valid.

## Isolated QA

All harness, runner, source/bundle hashes and modest evidence files stay in `qa/` in this owned directory. The harness has no production route and its controls are test-only. See `qa/README.md` and generated evidence for commands, viewport sizes, actual checks and limitations. Screenshots must be read as viewport tests, not claims about physical Fold hardware or mobile performance. Software Chromium WebGL proves rendered geometry and lifecycle behavior, not real-device FPS or thermals.

No public textures are required: every material texture is procedurally generated from original code at initialization. `public/immersive-worlds/livingWoods/` is reserved and may remain empty. Source references and reuse restrictions are in `REFERENCE_REVIEW.md`.

## The morning porch (`scenes/morningPorch.ts`, `scenes/morning/`)

All of it is original procedural code: no image, model or network asset.

| File | What it holds |
|---|---|
| `layout.ts` | Where things stand: the sun, the seat, the garden's lie, the valley's terraces and stream |
| `sky.ts` | Morning sky, cumulus bank and high cloud, and the air between here and the ridges |
| `farLand.ts` | Valley, paddies, stream, woods and hamlet beyond the wall |
| `backdrop.ts` | Keeps that far land as one picture, drawn once (8 jittered samples) for the view and every turn of the head; each frame one triangle turns it and adds sky, mist, glitter and the stream's reflections |
| `tiles.ts`, `leaves.ts`, `stone.ts` | Material maps and leaf sprays drawn once by the GPU in `prepare()` |
| `kit.ts` | Unspeckled soft shadows, light through leaves, the breeze |
| `garden.ts`, `porch.ts`, `life.ts` | Lawn, shrubs, wall and jars; porch, table and tea things; tea, steam, dust, butterflies, swallows, chimney smoke |

- `WorldContent.beforeFrame(renderer, camera, still)` runs with the camera at rest before each frame. The far picture is redrawn only when the drawing buffer or the view changes, two samples at first and one more each frame; `still` finishes it at once.
- A portrait phone draws about 0.37 M triangles a frame (`morning.test.ts` holds the budget); the lawn is sown for the width of the view and the garden's wings are culled.
- Shaders are checked with `qa/index.html?world=morning&hdr=force&strict=1&nan=1` (see `qa/debugTools.ts`): undefined `pow`, `log`, `normalize` and `atan` become NaN there, as on some phone GPUs, and NaN pixels show magenta. `t=<seconds>` draws that moment.
