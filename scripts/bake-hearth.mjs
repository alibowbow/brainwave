// Photographs the hearth room (불멍 힐링) into raw linear light: node scripts/bake-hearth.mjs <folder> '<json jobs>'
// Then scripts/bake-hearth.py turns the raw light into the pictures under public/immersive-worlds/hearth.
// Jobs: ["still", seat, {scale, samples, flicker, heat, small, label}] | ["glass", seat, scale] | ["flames", seat, {from, count, supersample}]
// Needs the dev server (BAKE_SERVER, default http://127.0.0.1:5199) and Chromium (SCENE_BROWSER_PATH).
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , folder, list] = process.argv, jobs = JSON.parse(list), site = process.env.BAKE_SERVER ?? 'http://127.0.0.1:5199';
mkdirSync(folder, { recursive: true });
// One origin for everything: pages come from the dev server, finished exposures are posted to /bake-out.
const receiver = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://local');
  if (url.pathname === '/bake-room') return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>bake</title>');
  if (url.pathname !== '/bake-out') {
    const answer = await fetch(site + request.url).catch(() => null);
    return response.writeHead(answer?.status ?? 502, { 'Content-Type': answer?.headers.get('content-type') ?? 'text/plain' }).end(answer && Buffer.from(await answer.arrayBuffer()));
  }
  const parts = []; for await (const part of request) parts.push(part);
  const info = Object.fromEntries(url.searchParams), file = `${folder}/${info.name}-${info.label}-${info.kind}`;
  writeFileSync(`${file}.f32`, Buffer.concat(parts)); writeFileSync(`${file}.json`, JSON.stringify(info));
  response.writeHead(200).end();
});
await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
const to = '/bake-out', room = `http://127.0.0.1:${receiver.address().port}/bake-room?hdr=force`;
const browser = await chromium.launch({ executablePath: process.env.SCENE_BROWSER_PATH, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage(); page.setDefaultTimeout(0);
  page.on('pageerror', error => console.log('page:', error.message));
  page.on('console', message => { if (message.type() === 'error' || /THREE/.test(message.text())) console.log(message.text().slice(0, 600)); });
  await page.goto(room);
  await page.evaluate(async () => { window.studio = (await import('/components/immersiveWorlds/cozyRooms/bake/studio.ts')).openStudio(); });
  for (const [kind, ...args] of jobs) {
    const started = Date.now();
    await page.evaluate(([kind, to, args]) => window.studio[kind](to, ...args), [kind, to, args]);
    console.log(kind, JSON.stringify(args), `${((Date.now() - started) / 1000).toFixed(1)} s`);
  }
} finally { await browser.close(); receiver.close(); }
