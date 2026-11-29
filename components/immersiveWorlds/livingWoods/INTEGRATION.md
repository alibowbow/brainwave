# Living woods — isolated integration handoff

Base: `14940149cc5c0fccb778b58d4d755a04aea55e53` (origin/main fetched 2026-10-04). Branch: `codex/living-woods-four-worlds`. Do not merge this worker PR automatically: shared integration is owned by another Work.

## Entry points

All files below default-export a React component. Only `active: boolean` is required. Optional `static3D?: boolean` requests a real first WebGL frame without animation. Optional `onInteraction?: (event: LivingWoodsInteraction) => void` supplies a bounded event to the existing shared audio engine.

| Canonical ID | Entry relative to this directory | Setting |
|---|---|---|
| `country_morning` | `MorningPorchWorld.tsx` | Seated rural porch on a clear, fresh morning: glazed cup of rippling amber-green tea with steam rising and curling, a porch-side shrub throwing drifting dapples over the table, dust and pollen in the sunbeams, a breezy garden, shrubs, low wall and tree rows beyond with only a thin far haze |
| `amb:rainy_forest` | `RainyForestWorld.tsx` | Rooted broad-leaved understorey, ferns, mossy log, wet stones, layered rain, drips, puddles |
| `amb:deep_forest` | `AncientForestWorld.tsx` | Old-growth trunk, buttress roots, moss, fallen logs and branches, light shafts and shaded depth |
| `nature:bamboo_grove` | `BambooWorld.tsx` | Bamboo grove of mixed ages (sheathed new shoots, glossy mature culms, yellowing old and a few dead) beside a shallow flowing stream with wandering banks; fallen-leaf carpet and shed sheaths; a young culm leaning in from the bank with leaf sprays within reach |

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
- All four scenes build in stages (`morningPorchSteps`, `rainyForestSteps`, `ancientForestSteps`, `bambooSteps`: a few trees, shrubs or culms, the lawn, the stone, the porch or one table map per stage, a frame apart); the engine still accepts a builder that returns its world at once, and `createMorningPorch` runs the same stages at once. The sky probe is captured as bake steps (`environmentSteps`, same result as `bakeEnvironment`), and leaf atlases, trees and boulders are cached for the page's lifetime.
- When float colour targets are available, the engine renders through the shared HDR pipeline (`../shared/render/hdrPipeline.ts`): multisampled half-float scene, SSAO, a half-resolution world volume pass (mist and canopy god rays, ≤40 steps), bloom, ACES tone curve and a per-world grade. The pipeline is created in `init()` after the world is built, follows every applied resize and is disposed with the engine. Without float targets the previous direct renderer path is used unchanged (`canvas.dataset.post` reports `direct`).
- Bamboo detail: culms carry an age attribute (`aAge`) that drives colour, sheen, waxy bloom, lichen, sooty mould and splits; near new shoots keep papery sheaths on their lowest nodes. The canopy layer uses the shared `layerCanopy` `flicker` option for small, drifting leaf dapples. The floor adds instanced curled fallen leaves (four layers, densest before the seat) and shed sheaths; the banks wander at several scales and slope under the water. The tap target is a young culm leaning from the right bank, pivoting at its foot (`touchBranch`), with palmate leaf sprays and one separate hero leaf. First frame about 0.83 M triangles (was 0.87 M): the cut-out litter cards, far pebbles and bank stones were trimmed to pay for the fuller crowns and leaf carpet.
- Morning porch details (`scenes/morningLife.ts`): the tea is a height-field liquid (slow sloshing, breeze ripples, a meniscus at the glaze, tap rings that also echo off the wall) whose per-pixel normals carry the sky reflection and the sun glint on the meniscus crest; its specular output is capped below the half-float ceiling. Steam is three camera-facing columns of upward-advected, curled, breeze-leaning noise with forward-scattered sun. About 220 motes drift in the beams, lit only where the shared canopy lets the sun through. The porch timber, table, linen, cup and book use that same canopy, which adds the porch-side shrub's swaying leaf gaps, so the dapples move with the breeze and agree with the volume's sunbeams.
- GPU safety: every shader of the family avoids `pow()` of a possibly negative base, `log2(0)`, `atan(0, 0)` and unguarded normalisations of possibly zero vectors (three.js bump mapping included, through a guarded copy of its chunk). The QA harness can prove it: `strict=1` gives every shader strict GLSL maths (NaN wherever the spec leaves a result undefined, as several phone GPUs do), and `nan=1` paints NaN/Inf in the scene, volume, combine or bloom targets in flat colours before tone mapping (see `qa/debugTools.ts`).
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
