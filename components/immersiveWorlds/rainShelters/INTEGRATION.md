# Rain shelter worlds — integration contract

Four independent first-person 3D environments. Baseline: `14940149cc5c0fccb778b58d4d755a04aea55e53` (latest remote main at branch creation; includes protected seaside PR #51). The worker does not edit or merge the shared application.

| Canonical ID | Default component |
| --- | --- |
| `nature:tent_rain` | `components/immersiveWorlds/rainShelters/RainTentWorld.tsx` |
| `nature:window_rain` | `components/immersiveWorlds/rainShelters/GardenWindowWorld.tsx` |
| `nature:monsoon_eaves` | `components/immersiveWorlds/rainShelters/MonsoonPorchWorld.tsx` |
| `amb:summer_storm` | `components/immersiveWorlds/rainShelters/SummerStormWorld.tsx` |

```tsx
<World active={playing} onInteraction={handleShelterInteraction} />
```

`active: boolean` is the only required prop. `onInteraction` and `static3D` are optional. Place the component inside a positioned parent with nonzero width/height; it fills that parent. The existing player controls can be overlaid. `static3D` displays the actual 3D first frame and disables the loop. It does not replace the scene with a poster.

Each entry can be lazy-imported independently. All rendering/material helpers are private to this group. Existing `LiveSceneHost` and `useSceneMotion` are used read-only. One host per world moves the same canvas between player and topmost holder (e.g. fullscreen); it does not create a second context for that world. After the final holder releases, the existing host retains the stopped engine for five seconds, then disposes renderer, geometry, materials, textures, shadow targets and the garden refraction target. Pointer gestures are cancelled when their holder/motion policy changes, including synchronously before the canvas moves between holders. Each holder registers one removable cancellation callback; only the top holder accepts new gestures.

The default uses antialiased rendering at device pixel ratio up to 2; there is no FPS cap, adaptive low-resolution downgrade or poster-only main view. Animation follows requestAnimationFrame, with simulation step clamping to avoid a jump after suspension. Reduced motion, the app's `reduce-motion` root class, hidden documents and inactive sessions stop the loop. Resizing a paused scene draws one frame to keep the canvas intact. Camera look is bounded and eases back; movement over 8 CSS pixels is a drag and cannot become a tap. Pointer cancellation and window blur do not emit interaction events.

## Chrome-covered scene input

The pointer listener is attached to the closest `data-scene-surface` (or the scene root when isolated). It accepts targets inside its own scene subtree or the transparent `data-scene-drag` element itself. It rejects nested foreign surfaces and interactive chrome (`button`, inputs, links, labels, editable content, interactive roles and focusable controls). Noninteractive chrome descendants are not automatically treated as clear scene space. Raycast coordinates still use the actual scene bounds. No event propagation is stopped, so the application's reveal-chrome handler remains usable.

Player/fullscreen holder changes cancel existing gestures before relocation; drag cannot become tap, and pointercancel/window blur cancel without an interaction. QA includes a sibling full-cover drag layer and visible controls, not just a bare canvas.

**Shared touch policy remains an integration responsibility.** The baseline main's Player/ImmersiveMode only explicitly configure `touch-action` for the two protected live scenes. The integration owner should apply its live-scene surface policy to these new entries before real touch drags (keeping Player's intentional `detailsOpen` → `pan-y` behavior). A scene-root `touch-action:none` cannot govern a sibling overlay. This worker does not mutate shared core or impose a global scrolling override. Native desktop input and synthetic touch-event routing checks do not certify physical mobile scrolling behavior.

## Events and audio handoff

```ts
type ShelterInteraction = {
  world: 'tent' | 'window' | 'porch' | 'storm';
  action: 'opening' | 'glass-trace' | 'basin-ripple' | 'awning';
  value: number; // clamped 0..1
};
```

Events are emitted only for a successful explicit scene interaction. The small accessible button performs the same local action as touching its object. Its semantic callback is tested independently; a sibling full-cover drag layer can cover this local button. The integration owner should place the accessible action in reachable shared controls or arrange its hit area when wiring the worlds. Native object taps through the transparent layer are separately verified. No component creates an AudioContext, HTML audio element, timer-based sound or player. No sound has been synthesized or auditioned by this worker. The integrator can connect the callback to the single existing engine; opening state is session-local until central persistence is wired.

| Scene | Existing sound IDs verified in `types.ts` / engine | Recommended response in shared engine (not implemented here) |
| --- | --- | --- |
| Tent | `tent`, `rain`, `dthunder` | Preserve fabric-impact texture; use opening value to gently mix exterior rain and relax low-pass filtering. Gain/filter transition ≥0.8s; do not add an impact on every click. |
| Garden window | `window`, `eaves`, `rain` | Narrow near glass rain, quieter roof drips, broad low garden bed. A trace needs no added sound. |
| Monsoon porch | `eaves`, `rain`, `stream` | Near runoff, stone/water impacts at basin location, broad monsoon bed. Optional small damped water response, no pitched ping. |
| Summer storm | `rain`, `eaves`, `dthunder` | Prefer the existing distant-thunder layer over the `thunder` path's bright initial crack. Quiet gradual rolls plus separate near runoff. Awning value only changes the filtering/exterior balance. |

The current shared summer-storm preset still selects `thunder` at 0.8; this worker is prohibited from changing it. The integration owner must make the distant/no-sudden-peak audio choice centrally before approving the final experience. Thunder delay belongs in that engine; a plausible distant event at 1–3 km has roughly a 3–9s sound delay, if a coordinated weather event is ever introduced. This scene deliberately provides **no lightning flash or flash callback**.

## HDR rendering (2026-11 visual upgrade)

`ShelterEngine` renders through the shared `HdrPipeline` (`components/immersiveWorlds/shared/render`) when the context can render float colour buffers: half-float MSAA scene target, screen-space AO, a half-resolution rain-mist volume (tent, porch, storm; ≤30 steps, depth-aware blur), bloom, filmic tone curve and grade. Without float targets, or with the QA query `post=off`, it keeps the previous direct path (ACES on the canvas, built-in fog, no probes). Each world also captures prefiltered radiance probes of its own scene once at load (sky, the exterior and the shelter interior), so wet materials reflect the real sky and openings. Loading never holds the page for long: the builders are generators that yield between stages (a few trees per stage), each probe capture is a task of its own with the scene's programs compiled beforehand (`probeSteps`, `skyProbeSteps`), and leaf atlases, boulders and trees are cached for the page's lifetime, so a second visit skips them. The engine bounds queued GPU work to two frames with fences; a slow GPU skips submissions (simulated time is preserved) rather than stalling the page.

Everything remains procedural code: world-space timber/bark/ground/wet-surface shader patches (`engine/surfaces.ts`, `shared/render/wetSurface.ts`), GPU rain streaks, drips, splashes and eave runoff (`shared/render/rainStreaks.ts`), an HDR overcast/storm sky and the mist volume (`engine/atmosphere.ts`). Lightning and full-screen flashes are still absent; thunder stays audio-only. `ShelterEngine.setSize` normalises the renderer's scissor and viewport so the render-target audits restore exactly at any device pixel ratio (before this, worlds with directional shadows failed to start when `devicePixelRatio ≠ 1`). The QA harness accepts `qaScale=0.25` to run the behaviour suite at reduced resolution under software WebGL; production never sets it. `qa/capture-quality.mjs` writes comparison PNGs (port 4313 by default); `qa/evidence/hdr-upgrade/` holds the before/after JPGs. Software-rendered captures grade appearance, not device speed; phone performance is unmeasured.

### Window, tent and storm follow-up (2026-11)

- **Garden window glass.** Focus sits on the pane. Every garden material writes its view distance into the refraction target's alpha, and that target is now mipmapped (three regenerates the chain after each refraction render). The glass blurs the garden by depth with twelve prefiltered taps, so hydrangeas read as soft colour blobs. Beads come in four sizes plus slow stop-go sliding drops whose lanes clear the beads. Each drop shows a small, nearly sharp, inverted garden, with a dark rim and a bright lower crescent. Room-side condensation thickens toward the sill and corners. A faint warm reflection of the lamp behind the viewer sits on the pane. Tap-to-clear still wipes beads and mist, which then return; the wiped patch reads clearer and deeper, ringed by the water pushed aside.
- **Refraction pass.** The pass leaves out everything on the room side of the pane (frame, sill, bowl, walls). That stops the dark frame bleeding into the blur and drop lenses, and the timber is drawn once per frame. The exception is a pass that still has to draw a static shadow map: it keeps those casters.
- **Sill.** The sill is a single flat-sawn board built with `shared/render/woodSurface.ts`. Its pith line is tilted inside the board's own object frame, so the growth rings cross the face in cathedral arches. In the earlier version the pith ran parallel to the face, and the rings could only form even bands across the whole sill. Those bands were the horizontal "smeared streaks", not screen-space AO. The sill also has:
  - heartwood streaks and a worn nose
  - a satin coat
  - a damp ring where the bowl first stood
  - drips and a few water beads
  - a warm lamp pool, plus the cool window sheen from the room probe

  The bowl uses the shared celadon glaze, and the pane extends down behind the bottom rail so no strip of garden shows unglazed. The grade is cool and neutral, so the lamp is the only warm accent.
- **Tent.** The lantern's shadow is now softer, a dim warm bounce fills the far wall, and the interior probe is captured from a neutral-coloured bag. Together these remove the green band the teal bag used to leave on the canvas.
- **Storm.** A lower layer of heaped cloud is lit from the hidden sun, with dark cores and bellies. The shelterbelt crowns are now clusters of ragged lobes instead of smooth blobs, and they cost far fewer triangles: 7 welded lobes of 1,280 triangles per tree instead of 4 of 20,480.

### Porch, storm and tent rework (2026-11, second pass)

- **Rain.** The rain layers now use the new opt-in options of `shared/render/rainStreaks.ts` (existing defaults unchanged):
  - `variation`: drop sizes spread steeply, so most streaks are faint, slower drizzle and a few are bright, fast drops.
  - `occlusion`: a streak hides most of what is behind it. A drop shows the sky it refracts, so rain reads against dark foliage and ground and nearly vanishes against bright sky.
  - `gusts`: far rain gathers into broad bands of heavier and lighter rain that drift with the wind.
- **Eave runoff.** Runoff uses the new `chain` mode of `createRunoff`. Each stream is a short glassy rope that pinches off into an irregular chain of separate drops. Each drop is smeared only over its own shutter time and gets fainter as it speeds up. Drops thinner than a pixel keep their coverage. On the porch the flow differs from channel to channel: a few pour, most only drip. The storm gutter overflows at a few seams.
- **Monsoon porch.** The garden is rebuilt as layered planting:
  - Maples from the shared tree builder. Their crowns are leaf-cluster cards with a water film, in four depth layers that close the view with woodland.
  - Clipped azalea mounds and a box hedge, each with a dark solid core.
  - Mondo grass edging the drip trench, the stones and the path, on a darker moss lawn with hummocks and puddles.
  - A granite stone lantern beside the path, and a densely packed pebble trench.
  - Drips fall from the two wet rafter ends into the basin, and each drop starts a ring as it lands. The spout's trickle also spatters small rings around itself.
- **Summer storm.**
  - **Sky.** A heavy storm deck replaces the wispy overcast (`heavy` sky option, storm only). It has a low, lumpy shelf whose tiered underside is lit from a far clearing, ragged scud, distant towers and slanting rain shafts in the clearing, and dark rolls overhead.
  - **Trees.** The lollipop shelterbelt is replaced by woodland at several depths: a big field oak, a hedgerow with copses and a gate gap, and taller trees and poplars beyond. All use leaf-cluster cards.
  - **Field.** Gust fronts roll slowly across the field. The grass and seed heads bend and show paler, glossier blades as each front passes, so the waves read from far away. A farm track with puddled wheel ruts and an old post-and-wire fence lead the eye to the gate. Distant rain veils drift across the field.
  - **Wind chime.** The hanging ring on its rope is replaced by a brass wind chime that turns slowly. Tapping around it, or on the awning, still raises or lowers the awning.
  - **No lightning or flashes.**
- **Rain tent.**
  - **Fly.** The polka-dot beads are replaced. Beads of uneven sizes gather in clusters and cast soft shadows wider than themselves, with a small focused core just downhill. A few drops slide slowly on meandering paths and leave dark trails, and soaked patches darken the lower walls and seams.
  - **Wood.** The wood outside is darker and deeper. Cedar foliage hangs in spray cards. Vine-maple saplings and salal mounds form an understory, and a muddy footpath with rain-filled hollows winds away from the door.
- **Shared and family modules.** Shared changes are additive only: the `rainStreaks` options above and `createRunoff(...).setViewHeight`. New family module `engine/wetFoliage.ts` holds the wet leaf-card material, clipped-shrub cards, hanging spray cards and grass tufts. `engine/atmosphere.ts` gains the `heavy` sky.
- **QA.** The harness accepts `t=<seconds>` to start the scene clock at any moment. `capture-quality.mjs` accepts `RAIN_QA_TIMEOUT` for a busy machine. It also reports `sceneTriangles`: every visible triangle of the scene, counted before frustum culling, which is the steady-state cost of the main pass. The renderer counter for the first frame also includes the one-off shadow-map passes, because shadow maps are rendered once (they are static).
- **Budget.** The steady-state main pass is about 0.66M triangles for the porch, 0.75M for the storm and 0.39M for the tent. That keeps all three under the 0.9M phone budget.
- **Added shader cost.**
  - Leaf cards use a clearcoat film and alpha-to-coverage.
  - The storm sky evaluates about 35 noise octaves per sky pixel, fewer than the roughly 48 of the sky it replaces.
  - Gust-band rain layers evaluate two noise octaves per vertex.
  - Grass waves cost one noise call per vertex and one per terrain fragment.
  - No full-screen passes were added.

### Tent, porch and storm, third pass (2026-11)

- **Tent fly beads.** Every bead is a small lens seen through the glowing cloth:
  - a dark rim where its steep sides bend the light away;
  - a bright core just downhill of centre that focuses the open sky (several times brighter than the cloth), sometimes crossed by the edge of a branch;
  - a soft shadow on the cloth around it.

  Five size classes run from sub-pixel specks to a few 3 cm drops: many small beads, fewer medium ones and a few big ones, gathered in clusters. A bead smaller than about two pixels fades to an even faint shading instead of shimmering. Each side of the ridge has its own pattern, so the walls no longer mirror each other.
- **Tent runs.** On about half the lanes a drop slides down the slope in slow stop-go steps. It leaves a wet track as wide as the drop that darkens the cloth, narrows and dries uphill, and strands small beads along it. Older tracks stay as faint broken stretches. The canopy shades the fly more strongly.
- **Tent lantern.** The lantern's position and brightness feed the fly shader, so beads near the flame show a warm spark and a soft warm sheen. An enamel camp mug stands beside it. In portrait the lantern stands in front of the door and is no longer clipped.
- **Tent wood.**
  - The soaked cedar bark is darker.
  - Seventy bare boles fill the back layers, so the corridor closes with columns that fade into the mist instead of opening onto white sky.
  - Sword-fern clumps of arching frond cards replace the single-leaflet ferns.
  - The vine maples use the new palmate leaf-spray atlas.
  - Four rain veils drift between the trunk layers.
  - The path's pools are dark water, and the mist's in-scatter is darker.
- **Leaf-spray atlas** (`engine/leafAtlas.ts`). Each card is a spray of broad palmate, maple-like leaves on long stalks. The leaves overlap into one rounded, lobed mass. Outer leaves shade the ones beneath them, some leaves are tilted and foreshortened, and every leaf has its own tone, radiating veins, a darker margin and a few beads of water. It replaces the twig atlas on the porch maples, the tent's vine maples and the storm's field trees and hedges, so crown edges are lobed rather than spiky.
- **Porch ground cover.**
  - Low fern clumps of frond cards spread over the lawn.
  - Domed moss cushions (instanced, with a velvet-sheen moss material) grow in merging groups at the stones, the stepping stones and the trench edge, and as hummocks out on the lawn.
  - The lawn mixes dark wet moss, soil and fallen leaves. The pebbles are darker.
  - Mist in the garden is thinner and darker, so deep darks survive. The clipped shrubs are darker and reflect less sky.
- **Porch puddles** (`engine/puddles.ts`). Nine shallow hollows in the lawn hold level water whose shore the moss draws. The water mirrors a probe captured just above the moss. A probe holds no mist, so reflections near the horizon are hazed toward the mist colour. The water carries rain rings and a faint wind stir, and its shore is feathered.
- **Storm sky.** Overhead, the heavy deck is one plane-projected cloud base: broad slate regions and small rounded lumps, lit on the flanks that face the clearing. The stacked tiers and stretched billows that drew horizontal streaks are gone.
- **Storm trees.** Crown cards on twigs whose branches vanish at a distance used to float beside the trees as flecks. They are pruned with a neighbour count plus an 80th-percentile envelope (`pruneStrayCards` in `engine/wetFoliage.ts`).
- **Storm land.** Four wooded ridges stand behind the far woodland: silhouettes of mixed crowns, woods and open fields with hedgerows. Both wheel ruts of the track hold long pools of standing water with their own probe and haze. Timber on the porch and the storm deck has finer, lower-contrast grain.
- **No lightning or flashes.**
- **Shared code.** Unchanged. Everything new is family-local:
  - `engine/leafAtlas.ts`, `engine/puddles.ts` and `engine/rainVeils.ts` (the veils moved out of `storm.ts`);
  - `fernClumpGeometry`, `mossCushionGeometry`, `mossMaterial` and `pruneStrayCards` in `engine/wetFoliage.ts`;
  - `createMug` in `engine/props.ts`;
  - `engine/wetFoliage.test.ts`.

  The garden window does not use any of it and is unchanged.
- **Budget.** The steady-state main pass is now about 0.29M triangles for the tent (the frond cards cost far less than the single-leaflet ferns did), 0.73M for the porch (moss cushions and fern clumps) and 0.73M for the storm (pruned crowns). All three stay under the 0.9M phone budget.
- **Added shader cost.**
  - The tent fly has five single-hash bead lookups with early exits, one run lane (two noise calls), one stranded bead and a lantern spark (screen-derivative frame) per fragment.
  - Puddles cost two ripple gradients and two noise calls per water pixel.
  - Moss costs one 3-octave noise and one noise call plus sheen per pixel.
  - The storm deck evaluates two 3-octave and two 4-octave noises per sky pixel, about what it did before.
  - The ridges cost four noise calls per pixel.
  - Two more 128 px probes are captured at load (porch puddles, storm ruts).
  - No full-screen passes were added.

## QA separation

Everything under `qa/` is a development harness, test script, or evidence; it is not a production asset. The harness builds separately with its own Vite config and imports the same entry sources. Do not add the harness or evidence to app imports/PWA caches. The garden window uses a full-resolution, mipmapped HDR refraction target and two scene passes within the same WebGL context (the refraction pass draws only the garden side of the pane). Reported renderer.info counters are the final pass, not the sum of both passes; physical-device performance remains unmeasured.

No public runtime assets are required: all current geometry and material maps are locally generated and deterministic. `public/immersive-worlds/rainShelters/` is reserved for future group-owned assets.

See `qa/README.md` and evidence JSON for commands, exact source/bundle hashes and measured results. Screenshots are real local Chromium WebGL renders. Viewport emulation is not physical Fold hardware validation; synthetic hidden-state tests are not real tab switching. A second-holder test proves canvas reuse in this harness, not completed wiring of the shared fullscreen UI. Production integration and device/audio approval remain with the integration owner.
