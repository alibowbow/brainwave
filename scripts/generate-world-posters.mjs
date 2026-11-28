// Renders each immersive world's own first frame (scene time 0, paused, the
// real HDR pipeline via ?hdr=force) and saves it as the poster the slot shows
// while the live world loads:
//   public/immersive-worlds/posters/<id with ':' as '-'>-wide.webp  1280x800
//   public/immersive-worlds/posters/<id with ':' as '-'>-tall.webp  390x844 at 2x
//   node scripts/generate-world-posters.mjs                every registered world
//   WORLDS=amb:focus_cafe,relax node scripts/generate-world-posters.mjs
//   POSTER_VARIANTS=wide  POSTER_QUALITY=0.7  POSTER_CONCURRENCY=2  POSTER_SKIP_BUILD=1  WORLD_STAGE_PORT=4336
// Regenerate whenever a world's look changes. Each world is drawn by its real
// engine through the bare world stage; SwiftShader is slow but exact.
import { build, preview } from 'vite';
import { chromium } from 'playwright-core';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const config = 'scripts/world-stage/vite.config.ts';
const stageOut = path.join(os.tmpdir(), 'world-poster-stage');
const output = path.resolve('public/immersive-worlds/posters');
const port = Number(process.env.WORLD_STAGE_PORT || 4336);
const quality = Number(process.env.POSTER_QUALITY || 0.7);
const variants = [
  { name: 'wide', width: 1280, height: 800, scale: 1 },
  { name: 'tall', width: 390, height: 844, scale: 2 },
].filter(({ name }) => !process.env.POSTER_VARIANTS || process.env.POSTER_VARIANTS.split(',').includes(name));
const registry = await readFile('components/immersiveWorlds/registry.ts', 'utf8');
const all = [...registry.matchAll(/^\s*'([^']+)': \(\) => import\(/gm)].map(match => match[1]);
const worlds = process.env.WORLDS ? process.env.WORLDS.split(',') : all;

await mkdir(output, { recursive: true });
process.env.WORLD_STAGE_OUT = stageOut;
if (!process.env.POSTER_SKIP_BUILD) await build({ configFile: config, logLevel: 'warn' });
const server = await preview({ configFile: config, build: { outDir: stageOut }, preview: { port, strictPort: true, host: '127.0.0.1' } });
const browser = await chromium.launch({
  executablePath: process.env.SCENE_BROWSER_PATH || '/opt/pw-browsers/chromium',
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'],
});
const failures = [];
const jobs = worlds.flatMap(world => variants.map(variant => ({ world, variant })));
const capture = async ({ world, variant }) => {
  const started = Date.now();
  const context = await browser.newContext({ viewport: { width: variant.width, height: variant.height }, deviceScaleFactor: variant.scale, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(1_800_000);
  try {
    await page.goto(`http://127.0.0.1:${port}/scripts/world-stage/index.html?world=${encodeURIComponent(world)}&bare=1&hdr=force`);
    // The host marks a warmed first frame presented once it is on screen.
    const status = await page.waitForFunction(() => {
      if (performance.getEntriesByName('live-scene:presented').length) return 'ready';
      return document.querySelector('[data-state="failed"]') ? 'failed' : false;
    }, undefined, { polling: 250, timeout: 1_800_000 }).then(handle => handle.jsonValue());
    if (status !== 'ready') throw new Error(`world ${status}`);
    // The poster is the rendered world only: the view's own controls and
    // status text are live DOM over it in the app.
    await page.addStyleTag({ content: '#stage button,#stage a,#stage input,#stage [role="button"],#stage [role="status"]{visibility:hidden!important}' });
    // Two more frames for the compositor, then capture what is on screen.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForTimeout(300);
    const png = await page.screenshot({ type: 'png' });
    const webp = await page.evaluate(async ({ data, quality }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      const url = canvas.toDataURL('image/webp', quality);
      return url.startsWith('data:image/webp') ? url.slice(url.indexOf(',') + 1) : null;
    }, { data: png.toString('base64'), quality });
    if (!webp) throw new Error('this browser cannot encode WebP');
    const file = path.join(output, `${world.replace(/:/g, '-')}-${variant.name}.webp`);
    await writeFile(file, Buffer.from(webp, 'base64'));
    console.log(`${file} ${Math.round(Buffer.from(webp, 'base64').length / 1024)} KiB ${((Date.now() - started) / 1000).toFixed(0)} s${errors.length ? ` (page errors: ${errors.join('; ')})` : ''}`);
  } catch (error) {
    failures.push(`${world}/${variant.name}: ${error.message}${errors.length ? ` (${errors.join('; ')})` : ''}`);
    console.error(`FAILED ${world}/${variant.name}: ${error.message}`);
  } finally {
    await context.close();
  }
};
try {
  // A software rasteriser leaves cores idle while it compiles; a second page uses them.
  const workers = Math.max(1, Number(process.env.POSTER_CONCURRENCY || 1));
  await Promise.all(Array.from({ length: workers }, async () => { for (let job; (job = jobs.shift());) await capture(job); }));
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
if (failures.length) {
  console.error(`\n${failures.length} poster(s) not written; the slot shows its neutral backdrop for them:\n${failures.join('\n')}`);
  process.exitCode = 1;
}
