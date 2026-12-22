// Measures and photographs 수면 준비 against SLEEP_PREP_CRITERIA.md.
//   node components/immersiveWorlds/cozyRooms/qa/sleep-review.mjs <output> [view,view…]
//   SLEEP_SKIP_BUILD=1 reuses the bundle in <output>/bundle; SLEEP_STRICT=1 makes undefined maths show as NaN,
//   which
//   the last pass paints magenta and `undefinedPixels` counts (SLEEP_STRICT=control plants one in the lake, to prove the check can see it).
// SwiftShader draws correctly but slowly: looks and counts are real, frame time is not a phone's.
import { build, preview } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATES = [['dim', 'lamp'], ['night', 'curtain'], ['open', 'lamp']];
const VIEWS = {
  wide: { width: 1280, height: 800, states: STATES }, tall: { width: 390, height: 844, dpr: 2, states: STATES }, square: { width: 860, height: 800 },
  turned: { width: 1280, height: 800, drag: [.8, .5] }, 
  // Movement is measured without the image pipeline, which would lower its own resolution on a slow renderer and count that as change.
  motion: { width: 640, height: 400, query: '', play: 4 }, noise: { width: 640, height: 400, play: .3 },
  resized: { width: 640, height: 400, to: { width: 390, height: 700 } }, low: { width: 844, height: 390, dpr: 2 }, direct: { width: 1280, height: 800, query: '' }, plain: { width: 1280, height: 800, query: '', noFloat: true },
};
const qa = path.dirname(fileURLToPath(import.meta.url)), output = path.resolve(process.argv[2] || '/tmp/sleep-review'), bundle = path.join(output, 'bundle');
const chosen = (process.argv[3] || Object.keys(VIEWS).join()).split(','), strict = process.env.SLEEP_STRICT;
await mkdir(output, { recursive: true });
if (!process.env.SLEEP_SKIP_BUILD) await build({ configFile: false, root: qa, base: './', logLevel: 'warn', plugins: [react()], build: { outDir: bundle, emptyOutDir: true, chunkSizeWarningLimit: 4000, minify: false } });
const server = await preview({ configFile: false, root: qa, build: { outDir: bundle }, preview: { host: '127.0.0.1', port: 0 } });
const { port } = server.httpServer.address();
const browser = await chromium.launch({ executablePath: process.env.SCENE_BROWSER_PATH || '/opt/pw-browsers/chromium', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'] });
const report = [];

/** Runs in the page before anything else: optional strict maths, no float targets, and an RGBA float probe for NaN. */
const prelude = ({ strict, noFloat }) => {
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    const gl = get.call(this, type, { ...options, preserveDrawingBuffer: true });
    if (!gl || type !== 'webgl2' || gl.__review) return gl;
    gl.__review = true; window.__gl = gl;
    if (noFloat) { const ext = gl.getExtension.bind(gl); gl.getExtension = name => /color_buffer/.test(name) ? null : ext(name); }
    if (strict) {
      const source = gl.shaderSource.bind(gl);
      gl.shaderSource = (shader, text) => {
        if (gl.getShaderParameter(shader, gl.SHADER_TYPE) !== gl.FRAGMENT_SHADER) return source(shader, text);
        // What GLSL leaves undefined becomes NaN, as some phones do.
        const kinds = ['float', 'vec2', 'vec3', 'vec4'], lines = ['float rvNan() { return uintBitsToFloat(0x7fc00000u); }'];
        const each = (kind, make) => kind === 'float' ? make('') : `${kind}(${['x', 'y', 'z', 'w'].slice(0, +kind[3]).map(c => make(`.${c}`)).join(', ')})`;
        for (const kind of kinds) {
          lines.push(`${kind} rvPow(${kind} a, ${kind} b) { return ${each(kind, c => `((a${c} < 0.0 || (a${c} == 0.0 && b${c} <= 0.0)) ? rvNan() : pow(a${c}, b${c}))`)}; }`);
          lines.push(`${kind} rvSqrt(${kind} a) { return ${each(kind, c => `(a${c} < 0.0 ? rvNan() : sqrt(a${c}))`)}; }`);
          lines.push(`${kind} rvLog(${kind} a) { return ${each(kind, c => `(a${c} <= 0.0 ? rvNan() : log(a${c}))`)}; }`);
          if (kind !== 'float') lines.push(`${kind} rvNormalize(${kind} a) { return dot(a, a) <= 0.0 ? ${kind}(rvNan()) : normalize(a); }`);
        }
        let swapped = text.replace(/\b(pow|sqrt|log|normalize)\s*\(/g, (_, name) => `rv${name[0].toUpperCase()}${name.slice(1)}(`);
        if (strict === 'control') swapped = swapped.replace('gl_FragColor = vec4(c * vec3(0.93, 0.97, 1.0), 1.0);', 'gl_FragColor = vec4(c + (vWorld.x > 0.0 ? rvPow(-1.0, 2.0) : 0.0), 1.0);');
        // The last pass paints whatever arrives undefined in pure magenta, which the scene never uses.
        if (/uniform sampler2D tLit;/.test(swapped)) swapped = swapped.replace(/\}\s*$/, 'if (any(isnan(texture2D(tLit, vUv))) || any(isnan(texture2D(tBloom, vUv)))) gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);\n}');
        const at = swapped.lastIndexOf('precision highp int;'), cut = at < 0 ? -1 : at + 'precision highp int;'.length;
        if (cut >= 0) window.__strict = (window.__strict ?? 0) + 1;
        return source(shader, cut < 0 ? text : `${swapped.slice(0, cut)}\n${lines.join('\n')}\n${swapped.slice(cut)}`);
      };
    }
    return gl;
  };
};

const settle = page => page.waitForFunction(() => { const d = window.__cozyQA.inspect(); return d && !d.image.dirty && !d.image.awaitingCompletion && d.gpu.inFlight === 0; });
/** Plays until the scene's own clock has moved on by some seconds. */
const play = async (page, seconds) => {
  const from = await page.evaluate(() => window.__cozyQA.inspect().time);
  await page.evaluate(() => window.__cozyQA.setActive(true));
  await page.waitForFunction(t => window.__cozyQA.inspect().time >= t, from + seconds, { polling: 50 });
  await page.evaluate(() => window.__cozyQA.setActive(false));
  await page.waitForFunction(() => !window.__cozyQA.inspect().running); await settle(page);
};
const pixels = page => page.evaluate(() => {
  const canvas = document.querySelector('canvas'), small = document.createElement('canvas'); small.width = canvas.width; small.height = canvas.height;
  const context = small.getContext('2d', { willReadFrequently: true }); context.drawImage(canvas, 0, 0);
  window.__before = window.__last; const data = window.__last = context.getImageData(0, 0, small.width, small.height).data, light = [];
  let blown = 0, sum = 0; const linear = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
  for (let i = 0; i < data.length; i += 4) { const y = (.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]) / 255; light.push(y); sum += y; if (Math.min(data[i], data[i + 1], data[i + 2]) >= 250) blown++; }
  void linear; light.sort((a, b) => a - b);
  let moved = 0, difference = 0;
  if (window.__before?.length === data.length) for (let i = 0; i < data.length; i += 4) { const d = Math.max(Math.abs(data[i] - window.__before[i]), Math.abs(data[i + 1] - window.__before[i + 1]), Math.abs(data[i + 2] - window.__before[i + 2])); if (d >= 4) moved++; difference += d; }
  const n = light.length, at = q => +light[Math.floor(q * (n - 1))].toFixed(3);
  let undefinedPixels = 0; for (let i = 0; i < data.length; i += 4) if (data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 255) undefinedPixels++;
  return { mean: +(sum / n).toFixed(3), p5: at(.05), p50: at(.5), p95: at(.95), blown: +(blown / n * 100).toFixed(2), undefinedPixels, moved: +(moved / n * 100).toFixed(2), difference: +(difference / n).toFixed(3) };
});

const shoot = async name => {
  const view = VIEWS[name], started = Date.now(), errors = [];
  const page = await browser.newPage({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dpr ?? 1, serviceWorkers: 'block' });
  page.setDefaultTimeout(240000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (/shader|program|GL_INVALID|error/i.test(message.text()) && ['warning', 'error'].includes(message.type()) && !/ReadPixels|favicon|404/.test(message.text())) errors.push(message.text().slice(0, 900)); });
  await page.addInitScript(prelude, { strict, noFloat: view.noFloat });
  try {
    await page.goto(`http://127.0.0.1:${port}/?world=sleep_prep${view.query ?? '&hdr=force'}`);
    await page.waitForSelector('.cozy-world[data-state="ready"], .cozy-world[data-state="failed"]');
    if (await page.locator('.cozy-world[data-state="failed"]').count()) throw new Error('world failed');
    await page.waitForFunction(({ w, h }) => { const c = document.querySelector('canvas'); return c.width === w && c.height === h; }, { w: view.width * (view.dpr ?? 1), h: view.height * (view.dpr ?? 1) });
    await settle(page);
    const ready = Date.now() - started;
    if (view.drag) {
      await page.evaluate(() => window.__cozyQA.setActive(true)); await page.mouse.move(view.width / 2, view.height * .4); await page.mouse.down();
      await page.mouse.move(view.width * (.5 + view.drag[0] / 2), view.height * (.4 + view.drag[1] / 2), { steps: 4 });
      const time = await page.evaluate(() => window.__cozyQA.inspect().time); await page.waitForFunction(t => window.__cozyQA.inspect().time > t + 1.2, time);
    }
    const file = path.join(output, `${name}.png`), result = { name, ready, ...(await pixels(page)) };
    await page.screenshot({ path: file });
    if (view.states) {
      // The light is worked out once; each tap only changes how brightly its parts shine.
      await page.evaluate(() => { window.__cozyQA.setStatic(true); window.__cozyQA.setActive(true); }); await page.waitForTimeout(200); await settle(page);
      for (const [state, action] of view.states) {
        const at = await page.evaluate(kind => window.__cozyQA.inspect().targets.find(target => target.action === kind), action), heard = await page.evaluate(() => window.__cozyQA.events.length);
        await page.mouse.click(at.x * view.width, at.y * view.height); await page.waitForTimeout(100); await settle(page);
        if (await page.evaluate(() => window.__cozyQA.events.length) === heard) errors.push(`tap on ${action} was not heard`);
        const { mean, p5, p50, p95, blown } = await pixels(page); result[state] = { mean, p5, p50, p95, blown };
        await page.screenshot({ path: path.join(output, `${name}-${state}.png`) });
      }
    }
    if (view.to) {
      // Rotating the screen settles the new view while frames keep coming; leaving must then give everything back.
      await page.setViewportSize(view.to); await page.waitForFunction(({ height }) => document.querySelector('canvas').height === height, view.to); await settle(page);
      await page.screenshot({ path: path.join(output, `${name}-later.png`) });
      await page.evaluate(() => { window.__canvas = document.querySelector('canvas'); window.__cozyQA.setMounted(false); });
      await page.waitForFunction(() => window.__canvas.dataset.liveSceneDisposal, null, { timeout: 60000 });
      result.left = await page.evaluate(() => { const { diagnostics, phase } = JSON.parse(window.__canvas.dataset.liveSceneDisposal); return { phase, memory: diagnostics?.memory, cleanupErrors: diagnostics?.gpu.cleanupErrors }; });
      report.push({ ...result, errors }); await page.close(); return;
    }
    if (view.play) {
      await play(page, view.play); const { moved, difference } = await pixels(page); result[`after ${view.play} s`] = { moved, difference };
      await page.screenshot({ path: path.join(output, `${name}-later.png`) });
    }
    const d = await page.evaluate(() => window.__cozyQA.inspect());
    if (strict) result.strictShaders = await page.evaluate(() => window.__strict ?? 0);
    Object.assign(result, { draws: d.drawCalls, triangles: d.triangles, phases: Math.round(d.phases.factoryEnd - d.phases.factoryStart), errors });
    report.push(result);
  } catch (error) { report.push({ name, failed: error.message.slice(0, 300), errors }); }
  await page.close();
};
const line = [...chosen];
try { await Promise.all([0, 1].map(async () => { while (line.length) await shoot(line.shift()); })); }
finally { await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 1)); await browser.close(); await new Promise(done => server.httpServer.close(done)); }
for (const row of report) console.log(JSON.stringify(row));
// One texture is three's own reflectance table, which it keeps for the life of every renderer.
if (report.some(row => row.failed || row.errors.length || row.left?.memory?.geometries || row.left?.memory?.textures > 1)) process.exitCode = 1;
