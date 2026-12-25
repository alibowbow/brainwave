import { existsSync, statSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import film from './hearthFilm.json';
import { createHearthRoom, viewOf } from './hearthRoom';
import { FLAMES, SEATS, TURN, seatFor, type SeatName } from './hearthSeats';

const seats = Object.keys(SEATS) as SeatName[], layers = ['great', 'lick'] as const;
const first = ['room', 'parts', 'great-first', 'lick-first'], later = ['great', 'great-moves', 'lick', 'lick-moves'], pictures = [...first, ...later];
const file = (seat: string, picture: string) => new URL(`../../../public/immersive-worlds/hearth/v2/${seat}-${picture}.webp`, import.meta.url);
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

/** Just enough of a renderer for pictures to be handed over. */
const renderer = () => ({ initTexture: vi.fn(), render: vi.fn(), setRenderTarget: vi.fn(), getRenderTarget: () => null }) as unknown as THREE.WebGLRenderer;
const online = (answer: () => Promise<unknown>) => {
  const close = vi.fn();
  vi.stubGlobal('fetch', vi.fn(answer)); vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 64, height: 128, close })));
  return close;
};
const good = async () => ({ ok: true, blob: async () => new Blob() });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the pictures of the hearth room', () => {
  it.each(seats)('%s: every file is there, light enough to fetch and small enough for any GPU', seat => {
    const weigh = (names: string[]) => names.reduce((sum, picture) => { expect(existsSync(file(seat, picture)), picture).toBe(true); return sum + statSync(file(seat, picture)).size; }, 0);
    expect(weigh(first)).toBeLessThan(1_600_000); expect(weigh(pictures)).toBeLessThan(2_400_000);
    expect(2 * SEATS[seat].x * SEATS[seat].density).toBeLessThanOrEqual(4096);
    for (const layer of layers) {
      const { tile, columns, rows, frames, seconds, rect } = film[seat][layer];
      expect(tile[0] * columns).toBeLessThanOrEqual(4096); expect(tile[1] * rows).toBeLessThanOrEqual(4096);
      expect(columns * rows).toBeGreaterThanOrEqual(frames);
      expect({ frames, seconds }).toEqual({ frames: FLAMES[layer].frames, seconds: FLAMES[layer].seconds });
      expect(rect[0]).toBeGreaterThan(-SEATS[seat].x); expect(rect[2]).toBeLessThan(SEATS[seat].x); expect(rect[1]).toBeGreaterThan(-SEATS[seat].y); expect(rect[3]).toBeLessThan(SEATS[seat].y);
    }
  });

  it('never shows an edge of the picture, on any screen and with the head fully turned', () => {
    for (let aspect = 0.3; aspect < 4; aspect *= 1.07) {
      const seat = SEATS[seatFor(aspect)], view = viewOf(seat, aspect);
      expect(view.x / view.y).toBeCloseTo(aspect, 6);
      for (const [x, y, yaw, pitch] of [-1, 1].flatMap(x => [-1, 1].flatMap(y => [-1, 0, 1].flatMap(a => [-1, 0, 1].map(b => [x, y, a, b]))))) {
        const p = new THREE.Vector3(x * view.x, y * view.y, -1).applyEuler(new THREE.Euler(pitch * TURN.pitch, yaw * TURN.yaw, 0, 'YXZ'));
        expect(Math.abs(p.x / p.z)).toBeLessThanOrEqual(seat.x + 1e-9); expect(Math.abs(p.y / p.z)).toBeLessThanOrEqual(seat.y + 1e-9);
      }
    }
    // Common screens keep the framing the seat was composed for, or nearly.
    for (const [seat, aspect] of [['narrow', 390 / 844], ['square', 1], ['wide', 16 / 9]] as const) {
      const composed = Math.tan(THREE.MathUtils.degToRad(SEATS[seat].fov / 2));
      expect(viewOf(SEATS[seat], aspect).y / composed).toBeGreaterThan(0.98);
    }
  });
});

describe('the hearth room in the app', () => {
  it('stays light: a handful of draws, no lights, no shadows', () => {
    const world = createHearthRoom(); world.resize(390 / 844); world.update(8, 0); world.update(8.5, 0.5);
    let draws = 0, triangles = 0, lamps = 0;
    world.scene.traverse(object => {
      if ((object as THREE.Light).isLight) lamps++;
      const mesh = object as THREE.Mesh; if (!mesh.geometry) return; draws++;
      if (mesh.isMesh) triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    });
    expect(lamps).toBe(0); expect(draws).toBeLessThan(14); expect(triangles).toBeLessThan(100); expect(createHearthRoom.flat).toBe(true); world.dispose!();
  });

  it('answers a touch on the logs and calms down again', () => {
    const world = createHearthRoom(); world.resize(1.7);
    expect(world.interact('nothing')).toBeNull(); expect(world.interact('log')).toEqual({ type: 'ember', intensity: 0.2 });
    const fire = world.scene.getObjectByName('cozy-fire-flames') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>, { uResponse, uLively } = fire.material.uniforms;
    world.update(1, 0.1); expect(uResponse.value).toBeGreaterThan(0.9); const roused = uLively.value;
    for (let t = 1; t < 40; t += 0.25) { world.update(t, 0.25); expect(uLively.value).toBeGreaterThan(0.85); expect(uLively.value).toBeLessThan(1.2); }
    world.update(1, 0.1); expect(uLively.value).toBeLessThan(roused);
    expect(uResponse.value).toBe(0);
    // The logs are where the eye finds them: a ray through the middle of the fire meets them.
    world.scene.updateMatrixWorld(true); const [x0, y0, x1] = film.wide.lick.rect, ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3((x0 + x1) / 2, y0 + 0.05, -1).normalize());
    expect(ray.intersectObjects(world.scene.children, true)[0]?.object.userData.cozyAction).toBe('log'); world.dispose!();
  });

  it('shows the room before the moving fire is fetched, one upload at a time, and changes seats when the phone is turned', async () => {
    const close = online(good), world = createHearthRoom(), gpu = renderer(); world.resize(0.5);
    expect(world.settle!(gpu, 10, 10)).toBe(false); await settled(); await settled();
    const asked = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url).split('/').pop()), names = (seat: string, list: string[]) => list.map(picture => `${seat}-${picture}.webp`);
    const sheet = () => (world.scene.getObjectByName('cozy-fire-flames') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms.uGreat.value;
    expect(asked()).toEqual(names('narrow', first));
    let steps = 0; while (!world.settle!(gpu, 10, 10)) { steps++; expect(vi.mocked(gpu.initTexture).mock.calls.length).toBeLessThanOrEqual(steps); }
    // The room is on the screen with one still moment of its fire; only now is the rest asked for.
    expect(vi.mocked(gpu.initTexture)).toHaveBeenCalledTimes(4); expect(asked()).toEqual(names('narrow', pictures)); expect(sheet().grid.z).toBe(1);
    world.update(20, 0.1); expect(sheet().frame).toBe(0); await settled(); await settled();
    for (let i = 5; i <= 8; i++) { expect(world.settle!(gpu, 10, 10)).toBe(true); expect(vi.mocked(gpu.initTexture)).toHaveBeenCalledTimes(i); }
    expect(close).toHaveBeenCalledTimes(8); expect(sheet().grid.z).toBe(FLAMES.great.frames);
    // The loop sets out from that same moment.
    world.update(20, 0); expect(Math.min(sheet().frame, FLAMES.great.frames - sheet().frame)).toBeLessThan(0.001); world.update(20.5, 0.5); expect(sheet().frame).toBeGreaterThan(1);
    world.resize(2); expect(world.settle!(gpu, 10, 10)).toBe(false); await settled(); await settled();
    for (let i = 0; i < 3; i++) expect(world.settle!(gpu, 10, 10)).toBe(false);
    expect(world.settle!(gpu, 10, 10)).toBe(true); expect(asked().slice(8)).toEqual(names('wide', pictures)); world.dispose!();
  });

  it('keeps the still fire when the moving one cannot be fetched', async () => {
    vi.useFakeTimers(); const world = createHearthRoom(), gpu = renderer(); world.resize(0.5);
    online(good); vi.mocked(fetch).mockImplementation((async (url: string) => { if (/-(great|lick)(-moves)?\.webp/.test(url)) throw new Error('offline'); return good(); }) as never);
    world.settle!(gpu, 10, 10); await vi.advanceTimersByTimeAsync(10); while (!world.settle!(gpu, 10, 10));
    await vi.advanceTimersByTimeAsync(3000); for (let i = 0; i < 6; i++) expect(world.settle!(gpu, 10, 10)).toBe(true);
    expect(vi.mocked(gpu.initTexture)).toHaveBeenCalledTimes(4); world.dispose!();
  });

  it('reports a room that cannot be fetched, but keeps the one it has', async () => {
    vi.useFakeTimers(); const world = createHearthRoom(), gpu = renderer(); world.resize(0.5);
    online(async () => { throw new Error('offline'); }); world.settle!(gpu, 10, 10); await vi.advanceTimersByTimeAsync(3000);
    expect(() => world.settle!(gpu, 10, 10)).toThrow('offline');
    online(good); world.settle!(gpu, 10, 10); await vi.advanceTimersByTimeAsync(10); while (!world.settle!(gpu, 10, 10));
    online(async () => { throw new Error('offline'); }); world.resize(2); expect(world.settle!(gpu, 10, 10)).toBe(false); await vi.advanceTimersByTimeAsync(3000);
    expect(world.settle!(gpu, 10, 10)).toBe(true); world.dispose!();
  });
});
