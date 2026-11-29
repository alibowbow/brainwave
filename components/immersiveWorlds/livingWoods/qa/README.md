# Isolated Living Woods QA

This harness imports only the four assigned entries. It neither changes the app route nor creates a second audio engine. Its generated bundle and evidence are QA artifacts, not production assets.

Run the actual browser contract after installing the repository dependencies and Chromium through the existing CI browser-install step:

```sh
node components/immersiveWorlds/livingWoods/qa/run.mjs
```

Optional environment variables:

- `SCENE_BROWSER_PATH`: an already-installed Chromium executable. The runner checks the Playwright install path and the available Work runtime; it never downloads a browser.
- `SCENE_SCREENSHOT_DIR`: output directory (default `qa/evidence`).
- `SCENE_SOURCE_REVISION`: exact Git revision label supplied by the caller. Regardless of that label, the report lists exact source-file and bundled-file SHA-256 hashes.
- `LIVING_WOODS_WORLDS=morning,rainy,ancient,bamboo`: choose scenes for diagnosis.
- `LIVING_WOODS_SCREENSHOTS_ONLY=1` (or `QA_CAPTURE_ONLY=1`, `--capture-only`): capture cold inactive viewport frames and stable paused pixels only, without motion/interaction/lifecycle checks. The report labels this reduced scope.
- `LIVING_WOODS_PORT`: serve the isolated preview on a fixed port (default: any free port).
- `LIVING_WOODS_QA_TIMEOUT` (ms): opt-in longer per-wait, readback and GPU-drain limits for heavily loaded machines running software WebGL; the default limits are unchanged.
- `LIVING_WOODS_BROWSER_TEST=1`: opt into the same runner through Vitest. Default `npm test` skips this wrapper because current CI installs the browser only afterward.

## Look captures (HDR upgrade)

`node components/immersiveWorlds/livingWoods/qa/capture-quality.mjs` builds this harness, serves it on port 4316 (`LIVING_WOODS_PORT` overrides) and writes canvas PNGs for 1280×800 and 390×844 to `LIVING_WOODS_QA_OUTPUT`. `LIVING_WOODS_QUERY=post=off` captures the direct renderer (no HDR pipeline) for comparison; `LIVING_WOODS_ACTIVE=<frames>` runs the animation (wind, rain, drips, water) and captures after that many frames. `LIVING_WOODS_WORLDS` and `LIVING_WOODS_VIEWPORTS` narrow the run. Page errors, shader errors and render faults fail the run. Side-by-side before/after JPGs live in `evidence/hdr-upgrade/`. SwiftShader output grades appearance only, not device speed or heat.

### GPU-safety diagnostics

Software Chromium computes every shader in fp32 and quietly returns sensible values where GLSL leaves a result undefined, so it never shows the NaN/Inf faults that phone GPUs turn into black blocks. The harness can expose them (QA only, see `debugTools.ts`):

- `strict=1` gives every shader strict `pow`/`log`/`log2`/`atan`/`normalize`: NaN for a negative or zero base, the log of zero, `atan(0, 0)` and zero-length vectors, as GPUs that evaluate `pow(x, y)` as `exp2(y * log2(x))` do.
- `nan=1` (or `captureCanvas({ nan: true })`) makes the HDR composite paint, before tone mapping, magenta where the scene target holds NaN/Inf, cyan for the volume target, yellow for the AO/volume combine, orange for bloom and blue above `nanThreshold` (default 30000, near the 65504 half-float ceiling). Count those flat colours in the PNG.
- `mediump=1` declares `precision mediump float` in fragment shaders (only meaningful on hardware that honours it).
- `t=<seconds>` or `captureCanvas({ time })` draws a frame at that scene time, for motion comparisons; `__livingWoodsQA.interactTarget(index, time)` performs a target's interaction (the tea's ripple) at a scene time; `debug()` returns a geometry audit (NaN/zero normals) and the triangle budget.

On the earlier morning scene, `strict=1&nan=1` painted 98 % of the frame cyan (the mist banks squared a negative distance with `pow`) and the three steam ribbons magenta (`pow` of a negative offset): on such a GPU the whole view would have gone black. The current scene reports no coded pixel on desktop or portrait.

For interactive inspection, run the existing Vite dev server and open `/components/immersiveWorlds/livingWoods/qa/index.html?world=morning&controls=1`. World keys are `morning`, `rainy`, `ancient`, and `bamboo`. `active=0` and `static=1` exercise first-frame states. `window.__livingWoodsQA` offers state toggles, captured interaction events, and projected target coordinates.

The runner first creates an independent production build, then checks actual WebGL pixel movement; stable frame and simulation-time counters for pause, static mode, reduced motion, and synthetic hidden state; raycast interaction using a real mouse click; drag versus tap; synthetic pointer cancellation; identical canvas/engine through a second-holder overlay; rapid remount reuse and delayed disposal. Desktop (1280×800), portrait (390×844), and Fold-inner-like (882×768) viewport PNGs are captured for every selected world. The latter is a viewport simulation, not physical Fold hardware. Hidden state is synthetic, not a real tab-switch claim. The overlay checks scene ownership; production fullscreen integration remains with the integration owner. No measured frame rate or thermal claim is made.

`evidence/report.json` binds each PNG to the exact bundle SHA-256. Visual approval also requires a human/model to inspect those PNGs; passing byte-size and lifecycle assertions alone does not judge composition or material quality.

The native-resolution screenshot viewports are captured first. Repeated motion and lifecycle assertions then use a 640×400 QA viewport to limit software-rendering cost, with the actual portrait tap tested separately at 390×844. Each check records its viewport. No production resolution or motion policy is changed. `LIVING_WOODS_REUSE_BUILD=1` is a diagnostic option that reuses the already-built bundle only when its hash matches the previous report; the report retains the original source inventory and separately records the current runner hash. Normal acceptance uses a fresh build. The recorded final run reused the exact freshly built e29 bundle after a QA-runner-only removal of optional redundant readbacks; the bundle hash and all rendered source files were verified unchanged. No production code or harness changed, so this diagnostic reuse preserves exact rendering provenance.

The initial browser-compositor captures succeeded for cold scenes but timed out after motion, with the same result in bounded single-process and standard multi-process Chromium diagnostics. The renderer's frame/time counters had already stopped correctly. The final runner therefore captures **actual WebGL canvas PNG pixels**, not browser UI screenshots, through a QA-only `renderFrame(0)` followed immediately by `canvas.toDataURL()` in the same browser task. This avoids the headless compositor failure without changing production code, rendering resolution, or browser permissions. Deliberate QA redraws are excluded from the paused-counter observation interval. The cold inactive buffer is compared with the retained desktop PNG. Motion policies check stable frame/time counters without repeated pixel readbacks; the report does not claim per-policy pixel equality. Cold inactive pixels remain in memory and are linked by hash to the retained desktop PNG when identical, avoiding duplicate files. Each scene's failure is recorded while remaining scenes are still attempted.
