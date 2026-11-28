# Korean Places — integration contract

This branch implements only the three Korean worlds. It does not change the app catalog, player, audio engine, shared scene host, protected scenes, package files, or CI. Base: `14940149cc5c0fccb778b58d4d755a04aea55e53` (includes protected seaside PR #51). Merge belongs to the integration owner.

| Canonical ID | Default component |
| --- | --- |
| `nature:temple_dawn` | `components/immersiveWorlds/koreanPlaces/TempleWorld.tsx` |
| `nature:scops_night` | `components/immersiveWorlds/koreanPlaces/ScopsNightWorld.tsx` |
| `nature:rural_summer_night` | `components/immersiveWorlds/koreanPlaces/RuralSummerNightWorld.tsx` |

Each entry requires only `{ active: boolean }`. Put it in a positioned parent with a nonzero height. Optional props: `static3D`, `onInteraction`, `subscribeEvents`. `active=false`, hidden document, OS reduced motion, application `.reduce-motion`, and `static3D=true` keep a real rendered 3D frame while stopping simulation. A resize redraws that static frame. Unsupported WebGL displays an explicit status, not an illustration disguised as 3D.

Use the same component for the player and fullscreen. The existing read-only `LiveSceneHost` transports one canvas per world to the most recently acquired holder, returns it to the previous holder on release, and disposes it five seconds after the final release. Do not mount a different renderer for fullscreen. A top inactive holder pauses even if the lower holder is active.

The world geometries are independently authored and dynamically imported. All three worlds use physically based materials and the shared HDR pipeline; rural no longer uses toon rendering. Default output uses antialiasing, native device pixel ratio up to 2, and a normal requestAnimationFrame loop; no blanket low-FPS mode. QA renderer counters are observations of this executor, not device FPS/thermal claims.

Temple dawn detail (`scenes/templeDetail.ts`): the pavilion floor is a well-frame floor (우물마루) of short oiled pine boards in wells between long and short beams (shared `woodSurface`, a per-well local frame, worn paths and edge grime); the bell carries cast relief bands, raised panel frames and two inscription tablets of cast glyphs, with verdigris in the recesses and rubbed bronze on the relief; steam curls from the cup and the pot; four sheets of valley mist lie between the mountain ranges, whose crests gained rock knuckles and a ragged forest line and whose albedo recedes toward the haze. The hall roof has real tile relief (`corrugate` in `koreanRoof.ts`, cover rows aligned with the end tiles), a white lime band under the main ridge and a 치미 at each end; the maple by the sun line joins the volume pass's shaft casters. First frame about 1.13 M triangles (was 1.07 M).

## Interactions and existing audio

Dragging turns the seated view at most about 4.9° horizontally / 2.6° vertically and eases back. A tap must stay within seven CSS pixels and complete within 700 ms; a cancelled pointer, long press, or drag does not emit an interaction. Only the active top holder can interact. Raycasting restricts interaction to the bell, lantern, or nearby rice. Events are rate-limited to one per 0.7 seconds of active scene time.

Pointer input is listened for at the nearest `data-scene-surface`, not only the scene root. The guard accepts the scene subtree or the transparent `data-scene-drag` element itself; interactive chrome, nested/unrelated surfaces, and covered holders are excluded. Coordinates still use the actual scene rectangle. Capture, pointer cancellation, lost capture, and window blur clean up the gesture. Owned CSS gives a surface containing a Korean world `touch-action:none`, so visible sibling chrome does not start native scrolling; an explicit shared-surface inline `pan-y` continues to take precedence for the app's detail-scrolling policy. The QA harness reproduces the Player/ImmersiveMode sibling-layer structure and verifies visible chrome input, control exclusion, touch policy, and repeated holder transport.

`onInteraction(event)` receives `{ scene, type, strength, position }`; `position` is a three-number scene-world coordinate, and `strength` is bounded by the scene. Types are `bell`, `lantern`, and `grass`. The callback is a recommendation to the integrator: it does not instantiate or directly manipulate an audio player.

`subscribeEvents` is directly compatible with the existing `BackgroundSoundType` callback signature. Pass a wrapper around the existing engine's `onSoundEvent` subscription. A `scops` event produces a subtle owl throat/head response; without the subscription it only blinks and rests. The world never schedules its own owl audio calls.

Audio recommendations for the shared engine:

- Temple: retain the `temple` bell's long soft decay, with low birds/tree wind. A user bell tap may request a gently bounded strike if the shared engine exposes an authorized one-shot API; do not create a competing oscillator/player here.
- Scops: retain `scops` rather than generic `owl`. Current engine has 15–30 second calling bouts and 20–60 second quiet intervals. Place the main source at the visible branch to the left, with a much quieter far answering source; adjust through the existing mixer only.
- Rural: preserve `ruralCrickets`, Jun's sample-only field recording. Its source is `rural-crickets-jun-v1.mp3`, SHA-256 `a4659b256c675494ae51090ae2c4e13dae9e8f5fab9267dba0949d4029f63f9c`, existing equal-power crossfade 1.25 s. Do not substitute generic synthetic insects or duplicate the loop out of phase. Near/far level and EQ improvements belong to the shared integration engine; this branch makes no audio-quality claim.

## QA separation

`qa/` contains the isolated harness, screenshot tests, evidence and build instructions. It is not a production asset directory or an application route. Do not import it into the app or copy its PNG evidence into the production public tree. App `build` alone cannot test these unintegrated entries; use the isolated harness build as well. See `qa/README.md` and the final evidence JSON for exact commands, source hashes and limitations.

Frame cost (2026-11-28): the temple's sun shadow no longer redraws every frame. Its map refreshes at 8 Hz while the bell, striker, chime and maple sway by centimetres (millimetre steps, under a texel), every frame while a struck bell or chime swings, and on resize. The baked static meshes are split into wedges around the seat (`shared/render/chunks.ts`) and culled by direction (`EyeCulling`). A typical frame went from about 1.13 M triangles (shadow included) to about 0.61 M; captures match the previous ones to the pixel.

Frame cost, round 2 (2026-11-28): no world redraws a whole shadow map while its casters stand still. The temple's whole redraw (first frame, resize) draws the still casters, keeps their depth around the bell, chime and maple in a small cache, and draws those on top; its refreshes then restore that cached depth under the bell (with its striker), the chime or the maple and redraw just those casters there, each patch at 8 Hz in turn and every frame while a struck bell or chime swings (`shared/render/shadowRegions.ts`). Depth testing keeps the nearer, so the map equals a whole redraw. The pine pads' 0.6 mrad sway keeps the shadow of their pose at the last whole redraw (resize). The scops night's moon shadow is drawn whole once and on resize; only the patch under the owl (head, tufts, lids, breath) refreshes the same way, at 8 Hz and every frame while it blinks or calls. The rural night's moon shadow is drawn once and again when a resize moves the moon or the lamps: nothing that casts it moves (wind sways leaves in shading only; depth passes draw them still). Desktop, every frame after the first: temple 0.61-0.65 M triangles (shadow-refresh frames were 1.09 M, at 8 Hz and every frame while the bell swung), scops 0.37 M (was 0.47 M every frame), rural 0.71 M (was 0.82 M every frame); portrait about the same. First frames (whole shadow map) are unchanged: 1.09 M, 0.47 M and 0.82 M.
