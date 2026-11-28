import React, { Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ImmersiveWorldSlot } from '../../components/immersiveWorlds/ImmersiveWorldSlot';
import { immersiveWorldRegistry } from '../../components/immersiveWorlds/registry';

/*
 * One world, full viewport, mounted through the same slot the app uses.
 *   ?world=<id>   world to show when the page opens (omit and call __stage.select)
 *   ?active=1     run the animation (default paused, scene time 0)
 *   ?bare=1       the world view alone, without the slot's poster (poster capture)
 * window.__stage.select(id) mounts a world as a tap would; result() reports the
 * user-timing marks and long tasks since that moment.
 */
const query = new URLSearchParams(location.search);
const longTasks: Array<{ start: number; duration: number }> = [];
try {
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
  }).observe({ type: 'longtask', buffered: true });
} catch { /* long tasks are optional evidence */ }

let selectedAt = 0;
let choose: (id: string) => void = () => {};
// The longest gap between animation frames since the selection: a frozen
// page, whether a long task or a blocking paint (a software compositor reading
// a WebGL canvas back), shows here even when no long task is reported.
let lastFrame = 0, longestGap = 0;
const watchFrames = (now: number) => {
  if (selectedAt && lastFrame) longestGap = Math.max(longestGap, now - lastFrame);
  lastFrame = now;
  requestAnimationFrame(watchFrames);
};
requestAnimationFrame(watchFrames);
const reveal: Array<{ type: string; at: number }> = [];
document.addEventListener('livescene:status', event => {
  reveal.push({ type: (event as CustomEvent).detail?.status ?? 'unknown', at: performance.now() });
}, true);

function Stage() {
  const [world, setWorld] = useState(query.get('world') ?? undefined);
  choose = id => { selectedAt = performance.now(); longestGap = 0; performance.mark('stage:select'); setWorld(id); };
  const active = query.get('active') === '1';
  const Bare = query.get('bare') === '1' ? immersiveWorldRegistry.get(world) : undefined;
  return <div id="stage">
    {Bare ? <Suspense fallback={null}><Bare key={world} active={active} /></Suspense>
      : world && <ImmersiveWorldSlot key={world} worldId={world} active={active}
        fallback={<div data-stage-fallback style={{ position: 'absolute', inset: 0, background: '#401010' }} />} />}
  </div>;
}

Object.assign(window, {
  __stage: {
    select: (id: string) => choose(id),
    result: () => {
      const marks = Object.fromEntries(performance.getEntriesByType('mark')
        .filter(entry => entry.startTime >= selectedAt)
        .map(entry => [entry.name, Math.round(entry.startTime - selectedAt)]));
      const tasks = longTasks.filter(task => task.start + task.duration >= selectedAt);
      return {
        marks,
        reveal: reveal.filter(item => item.at >= selectedAt).map(item => ({ ...item, at: Math.round(item.at - selectedAt) })),
        longest: Math.round(Math.max(0, ...tasks.map(task => task.duration))),
        blocking: Math.round(tasks.reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0)),
        frameGap: Math.round(longestGap),
        tasks: tasks.length,
      };
    },
  },
});

createRoot(document.getElementById('root')!).render(<Stage />);
