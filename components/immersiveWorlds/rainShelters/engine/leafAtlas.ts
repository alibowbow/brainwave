import * as THREE from 'three';
import { seeded } from '../../shared/render/noise';
import { canvasToFoliageTexture, type LeafPalette } from '../../shared/render/foliageTextures';
import { cacheKey, cachedTexture } from '../../shared/render/cpuCache';

/*
 * Leaf-spray atlases for the shelters' broadleaf trees, drawn in code (Canvas
 * 2D). Each card is a whole spray seen from above and a little below: a short
 * twig that forks, long petioles and broad palmate (maple-like) leaves that
 * overlap into one rounded, lobed mass. Leaves further out lie on top and cast
 * soft shadows on the ones beneath, some are tilted (foreshortened), and every
 * leaf has its own tone, radiating veins, a darker margin and a few beads of
 * water. Two variants side by side, stem end at v = 0, the same layout as the
 * shared broadleaf atlas so treeGeometry cards use it unchanged. Original
 * drawings, no external images.
 */

type Ctx = CanvasRenderingContext2D;

function jitter(color: string, random: () => number, hue: number, light: number, sat = 0.3) {
  const c = new THREE.Color(color);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h + (random() - 0.5) * hue, THREE.MathUtils.clamp(hsl.s * (1 - sat / 2 + random() * sat), 0, 1), THREE.MathUtils.clamp(hsl.l * (1 + (random() - 0.5) * light), 0, 1));
  return `#${c.getHexString()}`;
}

function shade(color: string, k: number) {
  const c = new THREE.Color(color).multiplyScalar(k);
  c.r = Math.min(1, c.r); c.g = Math.min(1, c.g); c.b = Math.min(1, c.b);
  return `#${c.getHexString()}`;
}

/** Lobes of a broad palmate leaf: angle from the main axis, length, half-width (radians). */
const LOBES: [number, number, number][] = [[0, 1, 0.66], [1.0, 0.9, 0.64], [-1.0, 0.9, 0.64], [1.95, 0.62, 0.6], [-1.95, 0.62, 0.6]];

/** Radius of the leaf margin at angle `a` from the main axis (junction at the origin). */
function marginRadius(a: number, lobes: [number, number, number][], teeth: number) {
  const back = Math.abs(a);
  // The blade wraps round the junction; a shallow notch at the stalk (a cordate base).
  const sinus = 0.52;
  let r = sinus * (1 - 0.6 * THREE.MathUtils.smoothstep(back, 2.4, Math.PI));
  for (const [at, length, width] of lobes) {
    const x = Math.abs(a - at) / width;
    // Broad lobes with a short pointed tip.
    if (x < 1) r = Math.max(r, sinus + (length - sinus) * (0.65 * Math.pow(1 - x, 2.2) + 0.35 * Math.pow(1 - x, 0.9)));
  }
  // Small irregular teeth along the margin.
  const tooth = Math.pow(Math.abs(Math.sin(a * teeth)), 4);
  return r * (1 + 0.035 * tooth);
}

function leafOutline(ctx: Ctx, radius: number, lobes: [number, number, number][], teeth: number) {
  ctx.beginPath();
  const steps = 140;
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI + (i / steps) * Math.PI * 2;
    const r = marginRadius(a, lobes, teeth) * radius;
    const x = Math.sin(a) * r, y = -Math.cos(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

interface MapleLeaf { x: number; y: number; angle: number; radius: number; squash: number; tone: number; colors: { body: string; light: string; edge: string; vein: string } }

function drawMapleLeaf(ctx: Ctx, random: () => number, leaf: MapleLeaf) {
  const lobes = LOBES.map(([a, l, w]) => [a + (random() - 0.5) * 0.12, l * (0.92 + random() * 0.14), w] as [number, number, number]);
  const teeth = 18 + Math.floor(random() * 8);
  const { radius: R, colors } = leaf;
  ctx.save();
  ctx.translate(leaf.x, leaf.y);
  ctx.rotate(leaf.angle);
  ctx.scale(1, leaf.squash);
  // Soft shadow on the leaves already drawn beneath (never on empty card).
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.filter = `blur(${Math.max(2, R * 0.09).toFixed(1)}px)`;
  ctx.translate(R * 0.06, R * 0.12);
  leafOutline(ctx, R * 1.04, lobes, teeth);
  ctx.fillStyle = 'rgba(6,14,4,0.5)';
  ctx.fill();
  ctx.restore();
  // Blade: lighter toward the lobes' shoulders, darker at the junction.
  leafOutline(ctx, R, lobes, teeth);
  const body = ctx.createRadialGradient(0, -R * 0.35, R * 0.05, 0, -R * 0.2, R * 1.05);
  body.addColorStop(0, colors.light);
  body.addColorStop(0.55, colors.body);
  body.addColorStop(1, colors.edge);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // The blade folds slightly along each main vein: alternate soft light and dark wedges.
  for (const [at] of lobes) {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      const a0 = at, a1 = at + side * 0.42;
      ctx.lineTo(Math.sin(a0) * R * 1.2, -Math.cos(a0) * R * 1.2);
      ctx.lineTo(Math.sin(a1) * R * 1.2, -Math.cos(a1) * R * 1.2);
      ctx.closePath();
      ctx.fillStyle = side > 0 ? 'rgba(255,255,225,0.07)' : 'rgba(5,15,5,0.1)';
      ctx.fill();
    }
  }
  // Mottling so no two leaves match.
  for (let i = 0; i < 26; i++) {
    ctx.fillStyle = random() > 0.5 ? 'rgba(255,255,210,0.05)' : 'rgba(8,18,4,0.08)';
    ctx.beginPath();
    ctx.ellipse((random() - 0.5) * R * 1.8, -random() * R, 2 + random() * R * 0.18, 2 + random() * R * 0.12, random() * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  // Main veins radiate from the junction to each lobe tip; secondaries run to the margin.
  ctx.strokeStyle = colors.vein;
  ctx.lineCap = 'round';
  for (const [at, length] of lobes) {
    const tipX = Math.sin(at) * R * length * 0.95, tipY = -Math.cos(at) * R * length * 0.95;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = Math.max(0.8, R * 0.028);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.quadraticCurveTo(tipX * 0.5 + Math.cos(at) * R * 0.03, tipY * 0.5 + Math.sin(at) * R * 0.03, tipX, tipY); ctx.stroke();
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = Math.max(0.6, R * 0.012);
    for (let k = 1; k <= 4; k++) {
      const t = k / 5.2;
      const px = tipX * t, py = tipY * t;
      for (const side of [-1, 1]) {
        const a = at + side * 0.75;
        const len = R * length * 0.32 * (1 - t * 0.6);
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + Math.sin(a) * len, py - Math.cos(a) * len); ctx.stroke();
      }
    }
  }
  ctx.globalAlpha = 1;
  // A darker rim inside the margin, and a few beads of water sitting on the blade.
  ctx.lineWidth = Math.max(1.2, R * 0.05);
  ctx.strokeStyle = 'rgba(10,22,6,0.35)';
  leafOutline(ctx, R, lobes, teeth);
  ctx.stroke();
  const beads = Math.floor(random() * 4);
  for (let i = 0; i < beads; i++) {
    const a = (random() - 0.5) * 3.4, d = random() * 0.6 * R;
    const bx = Math.sin(a) * d, by = -Math.cos(a) * d, br = R * (0.03 + random() * 0.035);
    ctx.fillStyle = 'rgba(4,10,3,0.35)';
    ctx.beginPath(); ctx.ellipse(bx + br * 0.25, by + br * 0.35, br, br * 0.9, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(220,235,225,0.55)';
    ctx.beginPath(); ctx.ellipse(bx - br * 0.3, by - br * 0.3, br * 0.35, br * 0.3, 0, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
  ctx.restore();
}

/**
 * Sprays of broad palmate leaves (sycamore, Norway maple): a dense rounded
 * cluster on each card, lobed at its edge rather than spiky.
 */
function drawMapleSprayTexture(options: { seed: number; palette: LeafPalette; size?: number; leaves?: number; leafSize?: number }) {
  const size = options.size ?? 512;
  const element = document.createElement('canvas');
  element.width = size * 2; element.height = size;
  const ctx = element.getContext('2d', { willReadFrequently: true })!;
  const random = seeded(options.seed);
  const { palette } = options;
  for (let variant = 0; variant < 2; variant++) {
    const ox = variant * size;
    const base: [number, number] = [ox + size * 0.5, size * 0.995];
    // Leaf positions fill a rounded fan above the twig: a jittered spiral, kept apart.
    const count = options.leaves ?? 20;
    const centre: [number, number] = [ox + size * (0.5 + (random() - 0.5) * 0.06), size * 0.43];
    const leaves: MapleLeaf[] = [];
    let tries = 0;
    while (leaves.length < count && tries++ < 600) {
      const a = random() * Math.PI * 2, d = Math.sqrt(random());
      const x = centre[0] + Math.cos(a) * d * size * 0.33, y = centre[1] + Math.sin(a) * d * size * 0.29;
      const radius = size * (0.15 + random() * 0.05) * (options.leafSize ?? 1) * (1 - 0.15 * d);
      if (leaves.some(l => Math.hypot(l.x - x, l.y - y) < (l.radius + radius) * 0.42)) continue;
      // Each leaf points away from where its stalk joins the twig, fanning outward.
      const angle = Math.atan2(x - base[0], base[1] - y) + (random() - 0.5) * 0.7;
      const outer = Math.min(1, Math.hypot(x - centre[0], y - centre[1]) / (size * 0.31));
      const tone = 0.72 + 0.38 * outer + (random() - 0.5) * 0.12;
      const pick = random();
      const bodyColor = jitter(pick < 0.3 ? palette.light : pick < 0.6 ? palette.dark : palette.base, random, 0.04, 0.22);
      leaves.push({
        x, y, angle, radius, squash: random() < 0.35 ? 0.55 + random() * 0.3 : 0.88 + random() * 0.12, tone,
        colors: {
          body: shade(bodyColor, tone), light: shade(jitter(palette.light, random, 0.03, 0.15), tone * 1.05),
          edge: shade(jitter(palette.dark, random, 0.02, 0.15), tone * 0.95), vein: jitter(palette.light, random, 0.02, 0.1),
        },
      });
    }
    // Twig: forks toward the left and right halves of the spray.
    ctx.strokeStyle = palette.stem; ctx.lineCap = 'round';
    const fork: [number, number] = [base[0] + (random() - 0.5) * size * 0.04, size * 0.72];
    ctx.lineWidth = size * 0.02;
    ctx.beginPath(); ctx.moveTo(...base); ctx.quadraticCurveTo(base[0], size * 0.85, ...fork); ctx.stroke();
    const shoots: [number, number][] = [[ox + size * 0.3, size * 0.42], [ox + size * 0.7, size * 0.4], [ox + size * 0.52, size * 0.26]];
    ctx.lineWidth = size * 0.011;
    for (const shoot of shoots) { ctx.beginPath(); ctx.moveTo(...fork); ctx.quadraticCurveTo(fork[0] + (shoot[0] - fork[0]) * 0.3, (fork[1] + shoot[1]) / 2, ...shoot); ctx.stroke(); }
    // Inner, lower leaves first: outer leaves lie over them and shade them.
    leaves.sort((a, b) => Math.hypot(a.x - centre[0], a.y - centre[1]) - Math.hypot(b.x - centre[0], b.y - centre[1]));
    for (const leaf of leaves) {
      // Long petiole from the nearest shoot, slightly arched.
      const from = shoots.reduce((best, s) => Math.hypot(s[0] - leaf.x, s[1] - leaf.y) < Math.hypot(best[0] - leaf.x, best[1] - leaf.y) ? s : best, fork);
      const jx = from[0] + (leaf.x - from[0]) * 0.25, jy = from[1] + (leaf.y - from[1]) * 0.25;
      ctx.strokeStyle = jitter(palette.stem, random, 0.03, 0.2);
      ctx.lineWidth = Math.max(1.2, size * 0.0055);
      ctx.beginPath(); ctx.moveTo(jx, jy); ctx.quadraticCurveTo((jx + leaf.x) / 2 + (random() - 0.5) * 8, (jy + leaf.y) / 2 - 6, leaf.x, leaf.y); ctx.stroke();
      drawMapleLeaf(ctx, random, leaf);
    }
  }
  return canvasToFoliageTexture(element);
}

/** mapleSprayTexture, drawn once per page for the same inputs (see cpuCache). */
export function mapleSprayTexture(options: { seed: number; palette: LeafPalette; size?: number; leaves?: number; leafSize?: number }) {
  return cachedTexture(cacheKey('rain:mapleSpray', options), () => drawMapleSprayTexture(options));
}
