import React, { Component, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { ImmersiveWorldProps, WorldInteractionHandler } from './contract';
import { immersiveWorldRegistry } from './registry';
import { worldPosterUrl } from './worldPoster';
import './immersiveWorldSlot.css';

class WorldBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}

interface Props extends ImmersiveWorldProps {
  worldId?: string;
  fallback: ReactNode;
  onWorldInteraction?: WorldInteractionHandler;
}

/** Both the session player and the nature studio enter through this slot.
 * No loader, unavailable chunk, or render error keeps the existing experience.
 * The keyed stage prevents a failed world poisoning the next selection. */
export function ImmersiveWorldSlot({ worldId, fallback, onWorldInteraction, ...props }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ id: worldId, count: 0 });
  if (callbacks.current.id !== worldId) callbacks.current = { id: worldId, count: 0 };
  const onInteraction = useCallback((event: unknown) => {
    if (!worldId || callbacks.current.id !== worldId || !root.current?.isConnected) return;
    callbacks.current.count += 1;
    root.current?.setAttribute('data-world-callbacks', String(callbacks.current.count));
    onWorldInteraction?.(worldId, event);
  }, [onWorldInteraction, worldId]);
  const World = immersiveWorldRegistry.get(worldId);
  if (!World || !worldId) return <>{fallback}</>;
  return <div ref={root} data-immersive-world-id={worldId} data-world-callbacks={callbacks.current.count} className="absolute inset-0">
    <WorldStage key={worldId} id={worldId} World={World} fallback={fallback} props={{ ...props, onInteraction }} />
  </div>;
}

type Reveal = 'poster' | 'fading' | 'live';

/**
 * The world's own first frame is on screen from the first paint; the live
 * scene loads beneath it and the poster dissolves once the engine reports it
 * has presented warmed frames. A failed or unsupported world (render error,
 * unavailable chunk, or a failed engine) dissolves to the previous fallback.
 */
function WorldStage({ id, World, fallback, props }: { id: string; World: ComponentType<ImmersiveWorldProps>; fallback: ReactNode; props: ImmersiveWorldProps }) {
  const stage = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(() => typeof innerWidth === 'number' && innerWidth < innerHeight);
  const [failed, setFailed] = useState(false);
  const [reveal, setReveal] = useState<Reveal>('poster');
  const [poster, setPoster] = useState<'loading' | 'shown' | 'missing'>('loading');
  const fail = useCallback(() => { setFailed(true); setReveal(r => (r === 'poster' ? 'fading' : r)); }, []);
  // Layout effect: listening before any view's passive effect can report a status.
  useLayoutEffect(() => {
    const element = stage.current!;
    const mounted = performance.now();
    setTall(element.clientWidth < element.clientHeight);
    const onStatus = (event: Event) => {
      const { status, presented } = (event as CustomEvent<{ status?: string; presented?: boolean }>).detail ?? {};
      // Reveal once the first frame is on screen. Presented at mount (a warm
      // engine moving into a fullscreen view, a quick return) is already live:
      // show it as before, without a poster.
      if (status === 'ready' && presented !== false) setReveal(r => (r === 'poster' ? (performance.now() - mounted < 50 ? 'live' : 'fading') : r));
      else if (status === 'failed') fail();
    };
    element.addEventListener('livescene:status', onStatus);
    return () => element.removeEventListener('livescene:status', onStatus);
  }, [fail]);
  // The fade's own end removes the poster; the timer covers disabled transitions.
  useEffect(() => {
    if (reveal !== 'fading') return;
    const timer = setTimeout(() => setReveal('live'), 1000);
    return () => clearTimeout(timer);
  }, [reveal]);
  const image = useCallback((element: HTMLImageElement | null) => {
    if (element?.complete && element.naturalWidth) setPoster('shown');
  }, []);
  return <div ref={stage} className="iw-stage">
    {failed ? fallback : <div className="iw-live">
      <WorldBoundary onError={fail}><Suspense fallback={null}><World {...props} /></Suspense></WorldBoundary>
    </div>}
    {reveal !== 'live' && <div className="iw-poster" data-reveal={reveal} data-poster={poster} aria-hidden="true"
      onTransitionEnd={event => { if (event.target === event.currentTarget && reveal === 'fading') setReveal('live'); }}>
      {poster !== 'missing' && <img key={String(tall)} ref={image} src={worldPosterUrl(id, tall)} alt="" fetchPriority="high"
        onLoad={() => setPoster('shown')} onError={() => setPoster('missing')} />}
      <span className="iw-hint" />
    </div>}
  </div>;
}
