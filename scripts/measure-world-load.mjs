// Measures what choosing each immersive world costs: chunk download and
// evaluation, engine init(), shader preparation, the first frame, the reveal
// (the first frame presented; before warm start existed, the ready status),
// the moment the page is free again, the longest main-thread block and the
// longest gap between animation frames (a frozen page, task or paint).
//   node scripts/measure-world-load.mjs                     every registered world
//   WORLDS=amb:focus_cafe,relax node scripts/measure-world-load.mjs
//   MEASURE_QUERY=hdr=force    keep the HDR pipeline on software rasterisers
//   MEASURE_VIEWPORT=1280x800  MEASURE_OUT=/tmp/world-load  WORLD_STAGE_PORT=4336
//   MEASURE_SKIP_BUILD=1       reuse the last stage build
// SwiftShader inflates GPU work; compare runs with each other, not with devices.
import { build, preview } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const config = 'scripts/world-stage/vite.config.ts';
const out = path.resolve(process.env.MEASURE_OUT || '/tmp/world-load');
const stageOut = path.join(out, 'stage');
const port = Number(process.env.WORLD_STAGE_PORT || 4336);
const [width, height] = (process.env.MEASURE_VIEWPORT || '1280x800').split('x').map(Number);
const query = process.env.MEASURE_QUERY ? `?${process.env.MEASURE_QUERY}` : '';
const registry = await readFile('components/immersiveWorlds/registry.ts', 'utf8');
const all = [...registry.matchAll(/^\s*'([^']+)': \(\) => import\(/gm)].map(match => match[1]);
const worlds = process.env.WORLDS ? process.env.WORLDS.split(',') : all;

await mkdir(out, { recursive: true });
process.env.WORLD_STAGE_OUT = stageOut;
if (!process.env.MEASURE_SKIP_BUILD) await build({ configFile: config, logLevel: 'warn' });
const server = await preview({ configFile: config, build: { outDir: stageOut }, preview: { port, strictPort: true, host: '127.0.0.1' } });
const browser = await chromium.launch({
  executablePath: process.env.SCENE_BROWSER_PATH || '/opt/pw-browsers/chromium',
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'],
});
const rows = [];
try {
  for (const world of worlds) {
    // A fresh context per world: cold HTTP and code caches, as on a first visit.
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(300_000);
    await page.goto(`http://127.0.0.1:${port}/scripts/world-stage/index.html${query}`);
    await page.waitForFunction(() => !!window.__stage);
    await page.waitForTimeout(400);
    await page.evaluate(id => window.__stage.select(id), world);
    const outcome = await page.waitForFunction(() => {
      // Warm-started worlds are revealed when presented; earlier hosts at ready.
      const warm = performance.getEntriesByName('live-scene:prepared').length > 0;
      if (performance.getEntriesByName(warm ? 'live-scene:presented' : 'live-scene:ready').length) return 'ready';
      if (document.querySelector('[data-state="failed"]')) return 'failed';
      return false;
    }, undefined, { polling: 50, timeout: 300_000 }).then(handle => handle.jsonValue(), () => 'timeout');
    // "Live" is when the main thread is free again after ready: some engines
    // submit their first real draw from a later task, so wait for one calm
    // second of animation frames and take its start.
    const live = outcome !== 'ready' ? null : await page.evaluate(() => new Promise(resolve => {
      const selected = performance.getEntriesByName('stage:select')[0]?.startTime ?? 0;
      let last = performance.now(), calmSince = last;
      const tick = now => {
        if (now - last > 100) calmSince = now;
        last = now;
        if (now - calmSince >= 1000) resolve(Math.round(calmSince - selected));
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }));
    // Let the long-task observer deliver before reading.
    await page.waitForTimeout(300);
    const result = await page.evaluate(() => window.__stage.result());
    const m = result.marks;
    const span = (from, to) => (m[to] != null && m[from] != null ? m[to] - m[from] : null);
    const row = {
      world, outcome,
      chunk: m['live-scene:acquire'] ?? null,
      create: span('live-scene:acquire', 'live-scene:created'),
      init: span('live-scene:created', 'live-scene:init'),
      prepare: span('live-scene:init', 'live-scene:prepared'),
      firstFrame: m['live-scene:prepared'] != null ? span('live-scene:prepared', 'live-scene:first-frame') : span('live-scene:init', 'live-scene:first-frame'),
      ready: m['live-scene:presented'] ?? m['live-scene:ready'] ?? null,
      usable: m['live-scene:ready'] ?? null,
      live,
      longest: result.longest,
      blocking: result.blocking,
      frameGap: result.frameGap ?? null,
      longTasks: result.tasks,
      errors,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
const cell = value => (value == null ? '–' : String(value));
const table = ['| world | chunk | create | init | prepare | first frame | reveal | live | longest task | blocking | longest frame gap |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...rows.map(r => `| ${r.world}${r.outcome === 'ready' ? '' : ` (${r.outcome})`} | ${cell(r.chunk)} | ${cell(r.create)} | ${cell(r.init)} | ${cell(r.prepare)} | ${cell(r.firstFrame)} | ${cell(r.ready)} | ${cell(r.live)} | ${cell(r.longest)} | ${cell(r.blocking)} | ${cell(r.frameGap)} |`)].join('\n');
await writeFile(path.join(out, 'load.json'), `${JSON.stringify({ viewport: { width, height }, query, rows }, null, 2)}\n`);
await writeFile(path.join(out, 'load.md'), `${table}\n`);
console.log(`\nAll times in ms from selection.\n${table}`);
