import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// A world whose code never arrives: the slot must already show its poster.
vi.mock('./registry', async () => {
  const { createWorldRegistry } = await vi.importActual<typeof import('./registry')>('./registry');
  return { immersiveWorldRegistry: createWorldRegistry({ 'amb:focus_cafe': () => new Promise(() => {}) }) };
});

const { ImmersiveWorldSlot } = await import('./ImmersiveWorldSlot');
const fallback = createElement('div', { className: 'landscape' }, 'illustrated scene');

describe('world slot first paint', () => {
  it('shows the world\'s own poster while its code loads, never the illustrated fallback', () => {
    const html = renderToString(createElement(ImmersiveWorldSlot, { worldId: 'amb:focus_cafe', active: false, fallback }));
    expect(html).toContain('class="iw-poster"');
    expect(html).toContain('immersive-worlds/posters/amb-focus_cafe-wide.webp');
    expect(html).not.toContain('landscape');
    expect(html).not.toContain('준비');
  });

  it('keeps the previous experience for a world without a live scene', () => {
    const html = renderToString(createElement(ImmersiveWorldSlot, { worldId: 'focus', active: false, fallback }));
    expect(html).toContain('illustrated scene');
    expect(html).not.toContain('iw-poster');
  });
});
