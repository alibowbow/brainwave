# Morning forest pilot

Card: `amb:morning_forest` · 아침 숲 · 30 minutes.

## Integration contract

The integration owner can lazy import the default export from `components/immersiveWorlds/forest/ForestWorld.tsx` into the existing scene routing. Its only required prop is `active: boolean`. `className?: string` and `onInteraction?: (event: ForestInteraction) => void` are optional. Provide a positioned, nonzero-size parent; the world fills it absolutely.

```tsx
const ForestWorld = lazy(() => import('./immersiveWorlds/forest/ForestWorld'));
// Render inside the app's existing Suspense boundary and scene container.
<ForestWorld active={isPlaying} onInteraction={handleForestInteraction} />
```

The shared `LiveSceneHost` moves one canvas to the most recently mounted holder, including a fullscreen holder. A holder receives callbacks only while it is the top holder and running. Callback refs update without rebuilding the engine. Closing fullscreen returns the same canvas to the prior holder. The last release stops animation immediately and the existing shared host disposes its engine after a five-second reuse window.

The existing `useSceneMotion` policy disables continuous rendering and interaction while inactive, hidden, under OS reduced motion, or while the app's `reduce-motion` class is present. A static 3D frame remains visible. Existing `useLookDrag` provides slight view rotation and engine-controlled slow return. Taps travel no more than six CSS pixels; drags do not also trigger touch effects. Coordinates sent to the engine are NDC in `[-1, 1]`, with positive Y upward. The engine raycasts actual scene surfaces.

Rendering follows display RAF without a fixed FPS cap. Nonblocking WebGL2 fences
keep at most two live submission batches queued ahead of the GPU across animation,
paused resize, holder transfer and diagnostic capture. Initialization is tracked
as one separate batch. A busy GPU delays submissions and coalesces static requests
to the latest requested size/holder; it does not accumulate stale frames. Pixel count, scene
geometry, material response, 2048px shadows and 1024px planar reflection are
preserved. Only ALREADY_SIGNALED/CONDITION_SATISFIED retire completed work;
WAIT_FAILED, null fences and context loss stop submission and fail the owned
renderer. Disposal clears retained handles without calling abandoned work complete.
The shared analytic camera
spring follows elapsed time (bounded at one second after a long frame); ambient
wind advances conservatively after long stalls. Inactive/hidden time is discarded
when the existing host resumes the engine.

`data-state="ready"` means initialization completed; the bounded first draw follows
on RAF. `data-frames > 0` verifies an actual submitted scene frame, while
`data-gpu-completed` records fence-confirmed batches. `failed` shows a clearly
labeled fallback. A submitted frame or fallback is not proof of GPU completion.

## Render-target compatibility refinement

RGBA16F targets require the real `EXT_color_buffer_float` or applicable
`EXT_color_buffer_half_float`, followed by actual FBO checks. Reflector's target
type is chosen before its first allocation. PMREM's full-size scene/filter
attachment preflights run before generation, and its actual output/filter targets
are checked afterward. The byte path never calls GPU PMREM: an independently
generated, prefiltered byte CubeUV sky avoids Three's implicit cube/equirectangular
PMREM conversion. Full-size live water reflection, geometry and lighting remain.
The atlas prefilter is an approximation, and byte reflections have less HDR range.

Directional PCF shadows use the existing 2048px byte color/unsigned-int depth
target, checked after Three allocates it. Dew keeps transmission=0 and uses thin
Fresnel alpha/specular transparency, so it introduces no transmission render target.
All framebuffer probes restore renderer target, cube face and mip level.

The owned harness supports `?paused=1&byte=1` to choose byte targets before
construction. It retains truthful extension reports and does not patch WebGL.
This is a diagnostic switch, not a required component prop or quality default.

## HDR rendering upgrade (2026-11)

The forest renders through the shared HDR pipeline
(`../shared/render/hdrPipeline.ts`: multisampled half-float scene target, SSAO,
a half-resolution 32-step volume pass, bloom, ACES, split-tone grade, vignette,
grain) only when the forest's own policy reports `native-half-float`, every
recorded framebuffer check is complete, and a half-float + depth-texture
preflight target is complete (`hdr-pipeline-preflight` in `data-target-checks`).
The forced-byte (`?byte=1`) and native-byte paths keep the direct renderer, with
fog for aerial perspective and soft crossed shaft cards in place of the volume
pass. The harness-only `?post=off` switch (`preferDirect`) does the same for
before/after comparisons. `data-post` holds the pipeline report or `direct`;
`data-post-reason` says why.

The whole multi-pass image (planar reflection, scene, AO, volume, bloom, grade)
is one submission inside the scheduler's fenced draw, so the at-most-two-batches
contract, `data-frames`, `data-gpu-completed`, paused/static-dirty redraws,
holder transfer, context loss and disposal behave as before. Pipeline targets
are resized inside the fenced draw (`applySize`) and every new allocation is
audited with `checkForestFramebuffer` before its first render (`data-post-checks`,
replaced per allocation so resizes do not grow the report). An incomplete
attachment disposes the pipeline and returns to the direct renderer
(`data-post-reason="framebuffer-incomplete"`). The shadow audit is unchanged.
On the HDR path the scene's programs are precompiled against a 1×1 half-float
target, because Three disables tone mapping and sRGB output for render targets;
custom shaders that include `tonemapping_fragment`/`colorspace_fragment` (sky,
water, motes) therefore emit linear HDR there and display values on the direct
path.

Light comes from one motivated key: a low (20°) warm sun ahead of the seated
viewer, behind the canopy (`forestLight.ts`). The canopy is a procedural light
cookie in the plane projected along the sun; surfaces multiply the sun by it, the
volume pass integrates shafts through it, and leaf clusters are thinned where it
is open, so ground flecks, shafts and canopy holes line up. Ambient is a PMREM
of a canopy-occluded probe (not the open sky) plus two small bounce lights.
Leaf clusters, ferns, grass, litter, twigs, moss cushions and floating leaves are
instanced; all tree wood is one merged mesh with a shared per-tree wind
attribute. Canopy leaves do not cast shadow-map shadows (the cookie stands in);
shadows stay static (`autoUpdate=false`) as before. Small undergrowth is hidden
during the planar reflection pass to bound its cost.

Frame cost (2026-11-28): the seat never moves, so the large meshes (wood,
canopy, floor, undergrowth) are split into wedges around it
(`shared/render/chunks.ts`) and each pass draws only the wedges its frustum
can hold (`EyeCulling`). The pool's mirror is scissored to the water's mirrored
screen rectangle and skips what cannot reach it (`MirrorCulling`); it draws
coarser stand-ins of the trees and floor (same shapes, `TreeSpec.tessellation`)
and, while the view is still, refreshes 15 times a second (a turn refreshes it
at once; round 2 below spreads each refresh over four frames instead). Fallen leaves beyond 8 m use a coarser leaf, and floor under the seat
that no view can reach is dropped. Captures before and after match to the
pixel outside the pool, and within ripple noise inside it.

Frame cost, round 2 (2026-11-28): no frame redraws the whole mirror any more.
Each refresh of the pool's mirror is spread over four animated frames
(`shared/render/rollingMirror.ts`): the objects the mirror can see are dealt
into four slices of about equal triangle count, drawn one per frame into a
second target on top of the previous slices' depth, and the targets swap when
the image is complete (the water never samples a half-drawn mirror; still 15
refreshes a second at 60 fps). The seat only turns, so an image drawn for an
earlier view direction stays exact through its own texture matrix; refreshes
taken while the view turns draw a slightly wider frustum to keep the water's
edges covered. The first frame, a resize and a new projection still draw a
whole mirror at once, exactly as before. Because the eye never moves, wood and
floor triangles that face away from it by more than about 7 degrees (wind
tilts wood by a degree at most) are back faces in every view: the views no
longer submit them, and the wood's share renders only into the shadow map,
which still sees every caster. The canopy and wood split into three
elevation bands (above 39 degrees only the mirror and the shadow map reach; 32
to 39 only the portrait view), the mirror-only band in finer pieces, and the
ground layers split off what lies under every view. Fern fronds beyond 16 m
(under 60 px long) and grass tufts beyond 14 m (blades under half a pixel
wide) use flatter versions with the same outlines and colours
(`farFrondGeometry`, `grassClumpGeometry(…, 2)`), and the bird's nine parts
are one draw per material. Static captures match the previous ones to the
pixel except inside those distant fronds and tufts, where pinna shading moves
by a few levels (0.2 % of pixels by more than 8 levels on desktop, 0.4 % on
portrait; no change is visible at twice the size). Measured heaviest frames (shadow and mirror
passes included): desktop 1280x800 typical 0.95M/112 draws → 0.77M/122,
mirror frames 1.39M/174 → 0.88M/138; portrait 390x844 typical 0.68M → 0.54M,
mirror frames 1.03M → 0.62M. The first frame (whole static shadow map, whole
mirror and the view together) is 1.74M → 1.53M desktop, 1.38M → 1.21M
portrait.

### Living brook and old-growth detail (2026-11-28)

- **Brook.** A brook runs down the valley floor from the mist and spills over a
  row of lip stones into the pool (`forestMath.ts`: analytic centreline,
  `streamSurface`, a carved channel in `groundHeight` and its GLSL twin
  `GLSL_STREAM`/`forestWaterSurface`). Its ribbon (`forestWater.ts`) hangs under
  the pool's reflector, so the reflector hides it during its own mirror pass
  (no feedback loop); it reads the pool's reflection near the lip and an
  analytic forest reflection higher up (the planar mirror would show it its own
  banks). Ripples are 2D gradient noise with analytic derivatives, advected
  along the flow in two cross-faded phases; riffle bars, stone collars, V-wakes
  and foam move with the current; leaves ride it down to the pool. The pool
  takes the current from the inlet (spreading ripples, rings, a drifting dust
  film, inlet foam). Underwater caustics and absorption follow whichever water
  surface lies above (`forestWaterSurface`). Taps on the brook ripple the pool
  like any water tap (the brook is a child of the reflector).
- **Trunks.** Near trunks are lofted with real furrows in cylinder space
  (`barkFurrow`, up to 4 cm deep) and carry their cylinder coordinates
  (`aBark`, `aRelief`) so the bark shader re-evaluates the same field per pixel
  (`GLSL_BARK_FURROW`): narrow black furrows, pale corky plates, horizontal
  checks, moss kept to the furrows and the foot. Buttress roots are tall planks
  that snake out over the litter and sink, with side roots.
- **Floor.** Leaf litter is drawn as individual overlapping leaves where they
  resolve (one leaf per cell, stacked by a layer order) over the earlier noise
  litter; cushion-moss mounds gather between roots and along the banks; wood
  sorrel trefoils; forked fallen branches. Stones gain a real moss mantle on
  their crowns (a displaced shell with a frayed, discarded margin), crustose
  lichen and a wet line where the brook touches; the brook bed has gravel,
  cobbles and bank stones.
- **Motes.** About 900 points, mostly seeded inside the canopy gaps' sun
  columns; they glow only in a shaft, brighten looking into the sun, drift a
  few centimetres a second, and the nearest blur into dim discs.
- **QA.** `harness.html?t=<seconds>` starts the scene clock later
  (`setForestQaStartTime`), so motion can be graded from two static captures:
  `FOREST_QA_QUERY=t=20` and `t=27`.
- **Cost.** First frame (shadow pass included, reflection pass included) went
  from about 1.85 M to 2.27 M triangles; the shadow map stays static, so later
  frames skip the shadow pass. Shader cost added: the brook (about 6 noise
  layers per pixel on a narrow ribbon), three noise layers on the pool, the
  per-pixel bark furrow (near trunks only) and a 3×3 leaf-cell loop on the floor
  where leaves resolve.

```ts
interface ForestInteraction {
  kind: 'water' | 'leaf';
  position: [number, number, number]; // forest world coordinates
  strength: number;                 // normalized strength
}
```

## Existing audio engine only

This scene creates no AudioContext, media element, player, sound file or independently scheduled audio. Its optional interaction callback is the sole scene-to-audio bridge. Integration should continue using the app's existing mixer, transport, mute state and session lifecycle.

Suggested layers are a quiet water bed near the listener, distant sparse bird calls with subtle left/right placement, and gentle canopy wind at two apparent distances. Bird sounds should come from the distant canopy, never move toward the listener, and leave long quiet intervals. Keep water/leaf touch accents quieter than the main environment bed and rate-limit them in the existing engine. Resolve world coordinates relative to the listener before mapping to an existing pan parameter; do not use raw world X as a pan value. Omit accents if the engine has no suitable licensed source or spatial API. Do not add a new context or fetch unreviewed recordings.

No audio capability is claimed as implemented by the pilot. The integration owner should verify available licensed sources and supported mixer controls in `audioEngine` before connecting anything. Shared audio/catalog/routing files are unchanged here.

Read-only inspection at base `1bb79ac` confirmed the existing bindings:

| Existing layer | Existing asset ID | Proposed apparent location |
| --- | --- | --- |
| `birds` | `forestBirdsAlishan` | Sparse, distant canopy left/right; no approach |
| `stream` | `creekBrook` | Low, close pool/stream bed; gentle level |
| `forest` | `forestField` | Wider middle-distance canopy |
| `bamboo` (optional) | `mountainWind` | Much quieter distant high canopy, only if it improves the mix |

Their provenance belongs to existing `THIRD_PARTY_AUDIO.md`; this PR adds no audio files.
The engine exposes `onSoundEvent`, while its `makePan`/per-voice panners are private.
The optional touch callback is therefore an integration contract, not a claim of an
already available public spatial one-shot API. If no suitable existing accent API
is exposed, retain the visual reaction and do not play a sound. Two independently
positioned wind beds would require an integration-owner engine change.

## Isolated harness

From the repository root, run:

```sh
npx vite --config components/immersiveWorlds/forest/harness.vite.config.ts
```

Open `http://127.0.0.1:4178/components/immersiveWorlds/forest/harness.html`. Add `?capture=1` to hide verification controls for screenshots. This URL uses only an in-repository Vite entry; no app routes, manifests, dependencies or protected scenes are changed. The optional standalone bundle uses the same config with `vite build` and writes only `.harness-build` below the owned forest directory.

Controls exercise active/pause, the app reduced-motion class, a second fullscreen holder and unmount/remount. `data-testid="interaction-status"` records main/second callback counts and the last event source. The engine's canvas data attributes provide frame, time, look, lifecycle and surface-hit counters for verification. Check OS reduced motion separately through browser emulation, and actual page visibility separately from the app reduced-motion toggle. Wait more than five seconds after the last holder unmounts when asserting final disposal.

### Same-origin cloud preview

For a browser environment that cannot reach localhost, build the isolated entry into the owned public directory:

```sh
node components/immersiveWorlds/forest/build-qa.mjs
```

The existing branch deployment can then serve `/immersive-worlds/forest/qa/index.html`. This generates a standalone `forest-qa.mjs` with inline HTML styles and bundled dependency license notices. The `.mjs` extension keeps the large QA-only bundle outside the existing app PWA's `*.js`/`*.css` precache patterns; shared build and PWA files remain unchanged. Re-run this command after changes to the scene or harness so the reviewed preview matches source. The bundle uses only the already-installed dependencies and no external runtime requests.

Viewport buttons use responsive desktop, an actual 344×800 CSS-pixel portrait scene, and an actual 882×344 CSS-pixel landscape scene. Capture links can use `?capture=1&viewport=portrait` or `?capture=1&viewport=landscape`. These are narrow-layout simulations, not a claim of physical Fold hardware testing.

`Run lifecycle QA` dispatches synthetic PointerEvents through the real component DOM handlers and reads engine diagnostics; it does not call engine methods. It checks live 3D rendering, advancing frames, leaf/water raycasts, active pause, the app reduced-motion class, gentle drag and slow return, single-canvas fullscreen ownership, delayed disposal and fresh remount. Results appear in `data-testid="qa-report"` and are downloadable as JSON. The report distinguishes the actual OS media-query value from the tested app class; it does not emulate or override OS reduced motion.

Real `visibilitychange` observations are logged separately. Hide the actual browser tab for at least 800 ms and return; the log compares the same canvas's frames and simulation time across the hidden interval. A successful observation permits at most two final transition frames and 0.1 seconds of simulation advance. The interactive harness itself never overrides document visibility. An absent visibility result means the real hidden-tab test has not been observed.

The separate `forest.browser.test.ts` runs only under `CI`, using the repository's already-declared `playwright-core`. It installs Chromium in the CI runner, serves this harness, checks native-resolution rendered screenshots, and exercises the real component. Its hidden-hook check explicitly overrides `document.hidden` only inside the isolated test page and restores it immediately afterward; its report labels that check as simulated, not actual tab backgrounding. It also uses browser media emulation for OS reduced motion. Local `npm test` skips this browser test. No workflow, package, shared route or browser permissions are changed. Software-rasterizer wait allowances are intentionally longer than human-device expectations; they do not change runtime quality or animation cadence.

The public preview includes `build-manifest.json` with SHA-256 hashes of scene sources and the resulting bundle. All preview dependencies retain their licenses in `LICENSES.txt`. A protected deployment may require the user's existing Vercel access; this pilot does not change deployment protection or create an access bypass.

All runtime visuals are generated by original code in the owned scene directory. No external assets or example source code are included. Design references inform broad principles only: branch hierarchy, small leaf motion, backlighting and depth-separated natural details. Reference inspection and final verification evidence are recorded by the implementing owner alongside this document.
