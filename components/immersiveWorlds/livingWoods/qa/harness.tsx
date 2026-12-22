import React, { useCallback, useEffect, useState } from 'react';
import { Box3, Vector2, Vector3 } from 'three';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import MorningPorchWorld from '../MorningPorchWorld';
import RainyForestWorld from '../RainyForestWorld';
import AncientForestWorld from '../AncientForestWorld';
import BambooWorld from '../BambooWorld';
import { getWoodsHost } from '../host';
import { auditGeometry, installNanDetector, installShaderDebug, triangleBudget } from './debugTools';

const worlds = { morning: MorningPorchWorld, rainy: RainyForestWorld, ancient: AncientForestWorld, bamboo: BambooWorld };
type WorldName = keyof typeof worlds;
type Target = { x: number; y: number; name?: string; clientX: number; clientY: number };

declare global {
  interface Window {
    __livingWoodsQA: {
      setActive: (value: boolean) => void;
      setStatic: (value: boolean) => void;
      setMounted: (value: boolean) => void;
      setSecond: (value: boolean) => void;
      events: () => unknown[];
      clearEvents: () => void;
      targets: () => Target[];
      /** `time`: draw at that scene time; `nan`: install the NaN/Inf detector first (QA diagnostics). */
      captureCanvas: (options?: { time?: number; nan?: boolean; hide?: string[] }) => Promise<string>;
      /** QA diagnostics: geometry audit, pipeline report and frame counters. */
      debug: () => unknown;
      /** QA only: the world's interaction at interaction target `index` (as a tap there would) at scene `time`. */
      interactTarget: (index: number, time: number) => boolean;
      /** QA timing: one synchronous frame + readback with meshes whose program key contains any `hide` text hidden. */
      timeFrame: (options: { hide?: string[]; shadow?: boolean }) => number;
      world: WorldName;
    };
  }
}

const interactions: unknown[] = [];
/** QA only: hides meshes whose material type, program key or uniform names contain any of `hide`. */
function hideByKey(scene: import('three').Scene, hide: string[]) {
  const hidden: import('three').Object3D[] = [];
  if (!hide.length) return hidden;
  scene.traverse((object) => {
    const material = (object as import('three').Mesh).material as (import('three').Material & { uniforms?: Record<string, unknown> }) | undefined;
    if (!material || Array.isArray(material) || !object.visible) return;
    const key = `${material.type}|${material.customProgramCacheKey?.() ?? ''}|${Object.keys(material.uniforms ?? {}).join(',')}`;
    if (hide.some(text => key.includes(text))) { object.visible = false; hidden.push(object); }
  });
  return hidden;
}
const params = new URLSearchParams(location.search);
// QA comparison only: `post=off` keeps the previous direct renderer instead of the HDR pipeline.
(window as Window & { __livingWoodsQADirect?: boolean }).__livingWoodsQADirect = params.get('post') === 'off';
// QA diagnostics only (see debugTools.ts): strict GPU maths, forced mediump, NaN/Inf detector, fixed scene time.
installShaderDebug({ strict: params.get('strict') === '1', mediump: params.get('mediump') === '1' });
const captureTime = params.has('t') ? Number(params.get('t')) : null;
const requested = params.get('world') as WorldName;
const world = requested in worlds ? requested : 'morning';

function Harness() {
  const [active, setActive] = useState(params.get('active') !== '0');
  const [static3D, setStatic] = useState(params.get('static') === '1');
  const [mounted, setMounted] = useState(true);
  const [second, setSecond] = useState(false);
  const interact = useCallback((event: unknown) => { interactions.push(event); }, []);
  const World = worlds[world];

  useEffect(() => {
    window.__livingWoodsQA = {
      world,
      setActive: (value) => flushSync(() => setActive(value)),
      setStatic: (value) => flushSync(() => setStatic(value)),
      setMounted: (value) => flushSync(() => setMounted(value)),
      setSecond: (value) => flushSync(() => setSecond(value)),
      events: () => interactions.slice(),
      clearEvents: () => { interactions.length = 0; },
      captureCanvas: async (options = {}) => {
        // QA only: obtain actual WebGL pixels synchronously in the same task
        // before a non-preserved drawing buffer is cleared by the browser.
        // This avoids a proven headless compositor readback timeout without
        // changing production renderer settings or adding a production hook.
        const engine = (getWoodsHost(world) as unknown as { engine: { captureFrame: () => string } | null }).engine;
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-engine-id]');
        if (!engine || !canvas) throw new Error('Scene engine is not mounted');
        const start = performance.now();
        while (Number(canvas.dataset.pendingSubmissions || 0) > 0 || canvas.dataset.pendingStaticFrame === 'true') {
          if (performance.now() - start > ((window as Window & { __livingWoodsQADrainMs?: number }).__livingWoodsQADrainMs ?? 55_000)) throw new Error('Supplemental readback could not drain pending renderer work');
          await new Promise(resolve => setTimeout(resolve, 16));
        }
        if (options.nan || params.get('nan') === '1') installNanDetector(engine, Number(params.get('nanThreshold') || 30000));
        // `t=<seconds>`: draw the frame at that scene time (wind, steam, ripples are functions of time).
        const time = options.time ?? captureTime;
        if (time !== null && Number.isFinite(time)) (engine as unknown as { time: number }).time = time;
        const hidden = hideByKey((engine as unknown as { scene: import('three').Scene }).scene, options.hide ?? []);
        try { return engine.captureFrame(); } finally { hidden.forEach(object => { object.visible = true; }); }
      },
      interactTarget: (index, time) => {
        type Internals = { camera: import('three').PerspectiveCamera; raycaster: import('three').Raycaster; content: { interactionTargets: import('three').Object3D[]; interact?: (hit: import('three').Intersection, time: number) => void } | null };
        const engine = (getWoodsHost(world) as unknown as { engine: Internals | null }).engine;
        const target = engine?.content?.interactionTargets[index];
        if (!engine || !target) return false;
        const centre = new Vector3();
        new Box3().setFromObject(target).getCenter(centre).project(engine.camera);
        engine.raycaster.setFromCamera(new Vector2(centre.x, centre.y), engine.camera);
        const hit = engine.raycaster.intersectObjects(engine.content!.interactionTargets, true)[0];
        if (!hit) return false;
        engine.content!.interact?.(hit, time);
        return true;
      },
      timeFrame: ({ hide = [], shadow = false }) => {
        const engine = (getWoodsHost(world) as unknown as { engine: { scene: import('three').Scene; renderer: import('three').WebGLRenderer; captureFrame: () => string } | null }).engine;
        if (!engine) return -1;
        const hidden = hideByKey(engine.scene, hide);
        if (shadow) engine.renderer.shadowMap.needsUpdate = true;
        const start = performance.now();
        engine.captureFrame();
        const elapsed = performance.now() - start;
        hidden.forEach(object => { object.visible = true; });
        return elapsed;
      },
      debug: () => {
        const engine = (getWoodsHost(world) as unknown as { engine: { scene: import('three').Scene; post: { report: unknown } | null } | null }).engine;
        if (!engine) return null;
        return { geometry: auditGeometry(engine.scene), post: engine.post?.report ?? null, triangles: triangleBudget(engine.scene) };
      },
      targets: () => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-engine-id]');
        if (!canvas) return [];
        const box = canvas.getBoundingClientRect();
        try {
          const targets = JSON.parse(canvas.dataset.targets || '[]') as (Target | [number, number])[];
          return targets.map((target) => {
            const x = Array.isArray(target) ? target[0] : target.x;
            const y = Array.isArray(target) ? target[1] : target.y;
            return { x, y, name: Array.isArray(target) ? undefined : target.name, clientX: box.left + x * box.width, clientY: box.top + y * box.height };
          }).filter((target) => Number.isFinite(target.x) && Number.isFinite(target.y) && target.x >= 0 && target.x <= 1 && target.y >= 0 && target.y <= 1);
        } catch { return []; }
      },
    };
  }, []);

  return <>
    {mounted && <div className="qa-holder" data-qa-holder="primary"><World active={active} static3D={static3D} onInteraction={interact} /></div>}
    {mounted && second && <div className="qa-holder qa-holder-secondary" data-qa-holder="secondary"><World active={active} static3D={static3D} onInteraction={interact} /></div>}
    {params.get('controls') === '1' && <nav className="qa-controls" aria-label="Isolated scene test controls">
      <button onClick={() => setActive((value) => !value)}>{active ? 'Pause' : 'Resume'}</button>
      <button onClick={() => setStatic((value) => !value)}>Static: {String(static3D)}</button>
      <button onClick={() => setSecond((value) => !value)}>Second holder: {String(second)}</button>
      <button onClick={() => setMounted((value) => !value)}>{mounted ? 'Unmount' : 'Mount'}</button>
    </nav>}
  </>;
}

createRoot(document.getElementById('root')!).render(<Harness />);
