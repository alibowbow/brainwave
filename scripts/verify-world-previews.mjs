import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Against a production build. Hold every renderer import at the network
// boundary so even a fast dev machine exercises the intermediate paints.
const base = (process.env.SCENE_BASE_URL || 'http://127.0.0.1:4173').replace(/\/?$/, '/');
const root = 'public/immersive-worlds/previews';
const versions = new Map();
for (const dir of await readdir(root)) {
  if (!/^v[0-9]+$/.test(dir)) continue;
  for (const name of await readdir(root + '/' + dir)) {
    if (!name.endsWith('.webp')) continue;
    assert.ok(!versions.has(name), 'Stale preview for ' + name);
    versions.set(name, dir);
  }
}
const assets = [...versions.keys()];
assert.equal(assets.length, 32);
const browser = await chromium.launch({ executablePath: process.env.SCENE_BROWSER_PATH || undefined });
try {
  const home = await browser.newPage({ serviceWorkers: 'block' });
  await home.goto(base);
  const covers = home.locator('.home-listening .content-auto img');
  await covers.first().waitFor();
  const sources = await covers.evaluateAll(images => images.map(image => image.src.split('/').pop()));
  assert.deepEqual(sources.sort(), assets.sort());
  await home.close();

  // Switch quickly while every previous dynamic import is still pending.
  const studio = await browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' });
  const stale = [];
  studio.on('request', request => {
    if (/\/images\/(?:nature|presets)\/|\.mp4($|\?)/.test(request.url())) stale.push(request.url());
  });
  await studio.route(/\/assets\/world-.*\.js$/, () => {});
  await studio.goto(base + '#/nature', { waitUntil: 'domcontentloaded' });
  const choices = studio.locator('.sound-mix-grid > button');
  await choices.first().waitFor();
  assert.equal(await choices.count(), 13);
  for (const choice of await choices.all()) {
    const name = (await choice.locator('img').getAttribute('src')).split('/').pop();
    await choice.click();
    await studio.locator(`.sound-stage .world-preview img[src$="${name}"]`).waitFor({ state: 'visible' });
    assert.equal(await studio.locator('.sound-stage .world-preview').count(), 1);
  }
  assert.deepEqual(stale, []);
  await studio.close();
  console.log('PASS: 13 studio switches with outstanding imports and one matching preview each.');

  for (const [index, name] of assets.entries()) {
    const phone = !!(index % 2);
    const page = await browser.newPage({
      serviceWorkers: 'block', reducedMotion: 'reduce',
      viewport: phone ? { width: 344, height: 800 } : { width: 884, height: 700 },
    });
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await page.addInitScript(() => {
      window.stalePaints = [];
      const stale = '.home-listening, .landscape, .landscape-video, [data-scene-renderer] video';
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.nodeType === 1 && (node.matches(stale) || node.querySelector(stale))) {
            window.stalePaints.push(node.className);
          }
        }
      }).observe(document, { childList: true, subtree: true });
    });
    let held = 0;
    await page.route(/\/assets\/(?:world-|RainyWindowScene-|OilSeaScene-).*\.js$/, () => { held++; });
    const id = name.replace('.webp', '').replace('-', '/');
    await page.goto(base + '#/play/' + id, { waitUntil: 'domcontentloaded' });
    const shot = page.locator('[data-scene-renderer] img');
    await shot.waitFor({ state: 'visible', timeout: 15000 });
    const current = await shot.evaluate(async image => {
      await image.decode();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { src: image.currentSrc, width: image.naturalWidth, stale: window.stalePaints };
    });
    assert.ok(held > 0, id + ' did not suspend');
    const prefix = '/previews/' + versions.get(name) + '/';
    const expected = prefix + (phone ? 'portrait/' : '') + name;
    assert.ok(current.src.endsWith(expected) && current.width >= (phone ? 380 : 800), id);
    const requested = requests.filter(url => url.includes('/previews/'));
    assert.ok(requested.length && requested.every(url => url.endsWith(expected)), id);
    assert.deepEqual(current.stale, [], id);
    assert.deepEqual(requests.filter(url => /\/images\/(?:nature|presets)\/|\.mp4($|\?)/.test(url)), [], id);
    // While still waiting, rotate the device. Check both encodings per scene,
    // including a fresh decode so a missing asset can't silently pass as black.
    const rotated = prefix + (phone ? '' : 'portrait/') + name;
    await page.setViewportSize(phone ? { width: 884, height: 700 } : { width: 344, height: 800 });
    await page.waitForFunction(suffix => {
      const image = document.querySelector('[data-scene-renderer] img');
      return image?.currentSrc.endsWith(suffix) && image.complete && image.naturalWidth > 0;
    }, rotated, { timeout: 10000 });
    await shot.evaluate(image => image.decode());
    assert.deepEqual(await page.evaluate(() => window.stalePaints), [], id);
    await page.close();
  }
  console.log('PASS: 32 catalog images, 32 delayed player imports and 64 decoded orientations without old artwork, video or a home flash.');
} finally {
  await browser.close();
}
