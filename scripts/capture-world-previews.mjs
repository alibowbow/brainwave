import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Render with the actual player cameras and materials. Optional arguments
// restrict the run to canonical IDs such as "amb:night_pond". ImageMagick
// is only used here, never in a production build or a user's browser.
const base = (process.env.SCENE_BASE_URL || 'http://127.0.0.1:4173').replace(/\/?$/, '/');
const browser = await chromium.launch({
  executablePath: process.env.SCENE_BROWSER_PATH || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const profiles = [
  { width: 930, height: 606, subdir: '', quality: 82 },
  { width: 400, height: 844, subdir: 'portrait/', quality: 81 },
];
try {
  const home = await browser.newPage({ serviceWorkers: 'block' });
  await home.goto(base);
  const cards = home.locator('.home-listening .content-auto img');
  await cards.first().waitFor();
  const paths = await cards.evaluateAll(images => images.map(img => new URL(img.src).pathname));
  await home.close();
  if (paths.length !== 32 || new Set(paths).size !== 32) throw new Error('Incomplete home catalog');
  const requested = new Set(process.argv.slice(2));
  for (const path of paths) {
    const match = path.match(/\/(immersive-worlds\/previews\/v\d+\/)([\w-]+)\.webp$/);
    if (!match) throw new Error('Unknown preview path ' + path);
    const [, directory, name] = match;
    const id = name.replace('-', ':');
    if (process.argv.length > 2 && !requested.delete(id)) continue;
    for (const { width, height, subdir, quality } of profiles) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block' });
      page.setDefaultTimeout(150000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error' && /shader|webgl|three\.js/i.test(message.text())) errors.push(message.text());
      });
      await page.goto(base + '?hdr=force#/play/' + id.replace(':', '/'), { waitUntil: 'domcontentloaded' });
      const canvas = page.locator('[data-scene-renderer] [data-motion]:is([data-status=ready],[data-state=ready]) canvas');
      await canvas.waitFor({ state: 'visible' });
      if (id === 'amb:morning_forest') {
        await page.waitForFunction(() => Number(document.querySelector('.forest-world-canvas')?.dataset.frames) > 0);
      }
      await page.addStyleTag({ content: `
        [data-scene-surface]:not(.forest-world) > :not([data-scene-renderer]),
        [data-scene-renderer] *:not(canvas):not(:has(canvas)) { visibility:hidden !important }
        [data-scene-surface] { border-radius:0 !important }
        [data-scene-renderer] canvas { opacity:1 !important; transition:none !important }
      ` });
      const clip = await canvas.boundingBox();
      const png = await page.screenshot({ clip });
      await page.close();
      if (errors.length) throw new Error(id + ' ' + errors.join('\n'));
      const webp = execFileSync('convert', ['png:-', '-strip', '-quality', String(quality), '-define', 'webp:method=5', 'webp:-'], { input: png });
      if (webp.length < 4000 || webp.length > 150 * 1024) throw new Error('Review unexpected capture size for ' + id);
      const folder = 'public/' + directory + subdir;
      await mkdir(folder, { recursive: true });
      await writeFile(folder + name + '.webp', webp);
      console.log(id, width, height, webp.length);
    }
  }
  if (requested.size) throw new Error('Unknown world IDs ' + [...requested].join(', '));
} finally {
  await browser.close();
}
