import { loadImmersiveSessionBridge } from '../../services/immersiveBridgeLoader';
import { worldPosterUrl } from './worldPoster';
import { isProtectedWorldId, isWorldId } from './worldCatalog';

/*
 * Loaded lazily by the app shell, so none of this weighs on the first load.
 * On a sign of intent (a touch, press or focus on a card, a pointer resting
 * on it, an opened session screen) it fetches what playing that world needs:
 * its poster, its code, the sound metadata and the screen it opens in.
 * Nothing is mounted or drawn: the engine and its GPU context start only when
 * the world is shown.
 */

const started = new Set<string>();

export function prefetchWorld(id: string | undefined) {
  if (!isWorldId(id) || isProtectedWorldId(id) || started.has(id)) return;
  started.add(id);
  new Image().src = worldPosterUrl(id, innerWidth < innerHeight);
  import('./registry').then(({ immersiveWorldRegistry }) => immersiveWorldRegistry.preload(id), () => started.delete(id));
  loadImmersiveSessionBridge().catch(() => {});
  (id.startsWith('nature:') ? import('../NatureMode') : import('../Player')).catch(() => {});
}

/** Prefetches the `data-world` of what the user touches, presses or focuses,
 * or rests the pointer on for a moment (passing over does not count). */
export function watchWorldIntent() {
  let timer = 0, hovered: Element | null = null;
  const world = (target: EventTarget | null) => (target as Element | null)?.closest?.('[data-world]') ?? null;
  const now = (event: Event) => prefetchWorld(world(event.target)?.getAttribute('data-world') ?? undefined);
  const over = (event: Event) => {
    const element = world(event.target);
    if (element === hovered) return;
    hovered = element;
    clearTimeout(timer);
    if (element) timer = window.setTimeout(() => prefetchWorld(element.getAttribute('data-world') ?? undefined), 120);
  };
  const events: Array<[string, (event: Event) => void]> = [['pointerover', over], ['pointerdown', now], ['focusin', now]];
  for (const [type, listener] of events) document.addEventListener(type, listener, true);
  return () => { clearTimeout(timer); for (const [type, listener] of events) document.removeEventListener(type, listener, true); };
}
