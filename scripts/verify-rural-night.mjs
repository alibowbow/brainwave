import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Use the real player, hold the distant sky decode, and check the transfer
// to the live scene. Also exercise motion, hit testing and canvas ownership.
const base = (process.env.SCENE_BASE_URL || 'http://127.0.0.1:4173').replace(/\/?$/, '/');
const browser = await chromium.launch({
  executablePath: process.env.SCENE_BROWSER_PATH || undefined,
  args: [
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
try {
  const page = await browser.newPage({ viewport: { width: 926, height: 630 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(80000);
  const requests = [];
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /shader|webgl|three\.js/i.test(msg.text())) errors.push(msg.text());
  });
  page.on('request', (r) => requests.push(r.url()));
  let release;
  const sky = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/valley/ridges-1.webp', async (route) => {
    await sky;
    await route.continue();
  });
  const press = async (name) => {
    // The fullscreen toolbar auto-hides. Moving to the previous button
    // coordinates can be a no-op if the pointer is already there.
    if (name === '전체화면 나가기') {
      const { width, height } = page.viewportSize();
      await page.mouse.move(width / 2, height / 2, { steps: 2 });
      await page.locator('.nature-viewer-root[data-controls="visible"]').waitFor();
    }
    const control = page.getByRole('button', { name, exact: true, includeHidden: true }).first();
    const box = await control.boundingBox();
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await control.click();
  };
  await page.goto(base);
  const card = page.locator('article', { has: page.locator('h3', { hasText: '시골 여름밤' }) }).first();
  await card.waitFor();
  assert.match(await card.locator('img').first().getAttribute('src'), /v8\/nature-rural_summer_night\.webp$/);
  assert.ok(!requests.some((r) => r.includes('/valley/')), 'no live textures fetched by the home page');
  const request = page.waitForRequest('**/valley/ridges-1.webp');
  await card.getByRole('button', { name: '재생', exact: true }).click();
  const confirm = page.getByRole('button', { name: '확인하고 시작', exact: true });
  if (await confirm.isVisible()) await confirm.click();
  await request;
  const poster = page.locator('.world-stage .world-preview img');
  await poster.waitFor({ state: 'visible' });
  await poster.evaluate((img) => img.decode());
  assert.match(await poster.getAttribute('src'), /v8\/nature-rural_summer_night\.webp$/);
  assert.equal(await page.locator('.korean-world[data-state=ready]').count(), 0);
  release();
  await page.locator('.korean-world-rural[data-state=ready][data-motion=running]').waitFor();
  await poster.waitFor({ state: 'hidden' });
  const canvas = page.locator('.korean-world-rural canvas');
  await page.waitForFunction(() => Number(document.querySelector('.korean-world-canvas')?.dataset.frames) > 2);
  const info = await canvas.evaluate((el) => {
    window.ruralCanvas = el;
    return { ...el.dataset };
  });
  assert.ok(+info.drawCalls > 5 && +info.drawCalls < 55 && +info.triangles < 500000, JSON.stringify(info));
  console.log('Live rural night', info);
  const frame = await canvas.boundingBox();
  const x = frame.x + frame.width * 0.28,
    y = frame.y + frame.height * 0.67;
  await page.mouse.click(x, y);
  await page.waitForSelector('[data-world-callbacks="1"]');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 75, y - 24, { steps: 3 });
  assert.equal(await page.locator('.korean-world-rural').getAttribute('data-look'), 'drag');
  await page.mouse.up();
  await press('정지');
  await page.waitForSelector('.korean-world-rural[data-motion=paused]');
  const stopped = await canvas.getAttribute('data-time');
  await page.waitForTimeout(350);
  assert.equal(await canvas.getAttribute('data-time'), stopped);
  if (await page.locator('.nature-viewer-root').count()) await press('전체화면 나가기');
  await press('장면만 보기');
  await page.waitForSelector('.nature-viewer-root canvas.korean-world-canvas');
  assert.equal(await canvas.count(), 1);
  assert.ok(await canvas.evaluate((el) => el === window.ruralCanvas));
  await page.locator('.nature-viewer-root[data-controls="hidden"]').waitFor();
  await press('전체화면 나가기');
  await page.locator('.nature-viewer-root').waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 344, height: 882 });
  await page.waitForFunction(() => window.ruralCanvas.width <= 344);
  await press('재생');
  await page.waitForSelector('.korean-world-rural[data-motion=running]');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForSelector('.korean-world-rural[data-motion=paused]');
  assert.ok(await canvas.evaluate((el) => el === window.ruralCanvas));
  assert.equal(requests.filter((url) => url.includes('/valley/')).length, 1);
  assert.deepEqual(
    requests.filter((url) => /rural-ghibli|previews\/v[1234567]\/(portrait\/)?nature-rural/.test(url)),
    []
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS: delayed material, no old rural art, touch, drag, pause, fullscreen, rotation and reduced motion.'
  );
} finally {
  await browser.close();
}
