# Shared rendering for immersive worlds

Code-only building blocks for lifting the procedural worlds toward current
console quality. Nothing here loads external models or textures.

| Module | What it gives a world |
|---|---|
| `hdrPipeline.ts` | Half-float, multisampled scene target with depth; screen-space AO; an optional world-owned volume pass (god rays, mist) at half resolution with a depth-aware blur and upsample; Karis-weighted bloom pyramid; fitted ACES tone curve, split-tone grade, vignette, grain and dithering. Returns `null` without float colour buffers so the engine keeps its direct path. |
| `rockSurface.ts` | World-space stone for `MeshStandardMaterial`: mineral blotches, strata, stains, sparse fractures, wet band and drip streaks driving roughness, finite-difference bump, optional moving water caustics. |
| `rockGeometry.ts` | Faceted, eroded boulders normalised to a unit box. |
| `woodSurface.ts` | Sawn-timber grain (rings, figure, fibres, pores), optional shader-drawn boards, varnish clearcoat. |
| `fabricSurface.ts` | Plain, twill, knit and velvet weaves in uv space with sheen and an anti-aliasing fade. |
| `interiorSurface.ts` | Plaster and ceramic glaze, plus the `patchSurface` bump helper the other surfaces share. |
| `barkSurface.ts` | Furrowed, plated bark with lichen, moss and rain wetness, for `treeGeometry` trunks. |
| `treeGeometry.ts` / `foliageShading.ts` / `foliageTextures.ts` | Procedural branching trees with root flare and leaf-cluster cards; shared canopy-transmittance function (ground dapples and volume shafts agree), slow unsynchronised wind, leaf translucency, alpha that stays dense at distance; leaf, frond and bamboo atlases drawn in code. `layerCanopy` takes an optional `flicker` for fine, drifting leaf-scale dapples (off by default). |
| `translucentSurface.ts` | Wrap light, thin-sheet transmission and back-glow for membranes, petals and fabric. |
| `wetSurface.ts` / `rainStreaks.ts` | Rain-wet surfaces (darkening, puddles with ripple rings, dry zones under shelter); GPU rain at several depths with drips, splashes and eave runoff. |
| `snowSurface.ts` / `snowFall.ts` | Settled snow with blue shade and facet glints; GPU snowfall in depth layers. |
| `fireFlame.ts` | Ray-marched HDR flame from a tileable noise volume, embers, shimmer and a smooth light flicker. |
| `skyNight.ts` | HDR night sky (gradient, Milky Way, phased moon, stars) and a radiance probe built from it. |
| `noise.ts` / `glsl.ts` | The same PCG-hashed gradient noise on the CPU (geometry displacement) and GPU (shading), plus fBm and ridged variants. `GLSL_DEPTH` snaps depth reads to texel centres so half-resolution passes stay stable. |
| `targets.ts` | Full-screen pass, render-target helpers, bloom chain sizes, MSAA choice. |
| `prepare.ts` | The warm-up behind every engine's `prepare()`: compiles each scene for the output it is really drawn to (HDR target or canvas, plus reflections), the pipeline's passes, waits for the GPU, settles first-use queries one program per task and uploads textures in slices, so the first visible frame no longer freezes the page. Bakes too: `pmremSteps` is `PMREMGenerator.fromScene` as steps (same result) and `runBakeSteps` runs such steps a task at a time, compiling each probe scene and letting the GPU finish before every capture (`runBakeNow` runs them at once). |
| `stagedBuild.ts` | Staged CPU builds (the cosmic garden's pattern): a world's builder is a generator that yields between stages; `runBuildSteps` gives the page a frame between them and releases a build stopped part-way (`releaseObject`); `runBuildNow` builds the same world at once. |
| `cpuCache.ts` / `cachedProcedural.ts` | A byte-bounded, page-lifetime cache of deterministic CPU work (canvas atlases, noise-displaced stones, trees): each caller gets its own texture over the cached pixels or its own geometry copy, so a world's second visit skips the drawing and displacement. `cachedProcedural.ts` offers the shared foliage atlases, `cachedTree` and `cachedBoulder` with the same signatures and results. |
| `chunks.ts` | Splits a merged or instanced mesh into compact pieces with the same triangles, attributes and material (`chunkMesh`, `chunkInstances`), so each pass culls what it cannot see. With `eye`, pieces are wedges around a seated camera's eye; `bands` separate elevation bands first and `bandDepths` split each band to its own depth (e.g. finer pieces in a band only a mirror draws). |
| `rollingMirror.ts` | Spreads a planar water mirror's refresh over several frames: the objects it sees are dealt into slices of about equal triangle count, one slice per animated frame, drawn into a back buffer on top of the previous slices' depth; the buffers swap when the image is complete, so the water never samples a half-drawn image. Exact for a seat that only turns (refreshes taken while turning draw a slightly wider frustum). Whole images for the first frame, a resize or a new projection. |
| `seatFacing.ts` | For a seat that only turns: splits single-sided meshes into the triangles that can face the eye and those that never do (back faces in every view); views draw the first, `showForShadows` keeps the rest in shadow maps only. For meshes a planar mirror also draws, pass the mirror camera's positions (the eyes' images) too. |
| `mergeProps.ts` | One draw per material for a prop group's still meshes: merges those sharing a material, shadow flags, render order and attribute layout, baked into the group's own frame so a layout can still move the group. Only the listed materials merge; their shading must read uv or world space, never object-space position (which baking changes). |
| `shadowRegions.ts` | Partial shadow-map refreshes for a directional light whose casters mostly stand still: a whole redraw keeps the still casters' depth around the moving ones in a small cache; a refresh restores it under the moving casters (where they are and were) with a depth blit and redraws only those casters there, so the map equals a whole redraw at the cost of the moving casters alone. |
| `viewCulling.ts` | Culling for passes that can only show a known part of the scene: `EyeCulling` (a camera that turns but never moves: per-piece azimuth/elevation bounds, exact against the frustum's side planes; `attach` keeps shadow maps complete), `MirrorCulling` (a planar water mirror: scissors the reflection target to the water's mirrored screen rectangle and hides what cannot reach it or lies under the water) and `PortalCulling` (what is seen only through a window). |

## Adopting it in an engine

1. Create the pipeline after the world exists:
   `HdrPipeline.create(renderer, { settings, volume: () => world.createVolume() })`.
2. Forward `setSize(width, height, pixelRatio)` and replace `renderer.render(scene, camera)` with `pipeline.render(scene, camera, time)`.
3. Dispose it with the engine. Keep the direct path for `null`.
4. Offer `prepare()` to the shared host: `prepareWorld(renderer, { passes: scenePasses(scene, camera, !!pipeline), pipeline })`. Do not draw inside `init()`; the host draws one frame after `prepare()`, keeps the canvas out of the paint until the GPU has finished it (a software compositor would otherwise freeze the page reading it back), and only then reveals the world over its poster.
5. Keep every main-thread task short (about 1 s on SwiftShader, well under 100 ms on a GPU): build the world in stages (`stagedBuild.ts`), bake probes with `runBakeSteps` so each capture is a task of its own with its programs already compiled, and cache deterministic CPU work (`cpuCache.ts`).

The deep-water engine (`deepWater/engine/DeepWaterEngine.ts`) is the reference
integration; the cave (`deepWater/engine/cave.ts`) shows a volume pass, the
rock shader with caustics and a radiance probe for wet reflections. Every
upgraded family follows the same pattern, and each family's QA harness accepts
`post=off` to render the direct path for comparison.

## Software rasterisers

`HdrPipeline.create` also returns `null` on CPU rasterisers (SwiftShader,
llvmpipe, Microsoft Basic Render; see `isSoftwareRenderer`). There the
multi-pass chain takes seconds per frame and freezes the page, so worlds keep
their direct path. This covers the browser e2e suites in CI. Add `?hdr=force`
to a page URL to keep the pipeline anyway: every family's `capture-quality`
script does, so visual QA on SwiftShader still grades the HDR look.

## Checking the look

`node components/immersiveWorlds/deepWater/qa/capture-quality.mjs` builds the
isolated harness and writes PNGs. `DEEP_WATER_QUERY=post=off` captures the
previous direct renderer for comparison; `DEEP_WATER_ACTIVE=<frames>` captures
after animation. SwiftShader output grades appearance only, not device speed.
