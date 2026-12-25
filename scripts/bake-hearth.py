"""Second half of the hearth bake: raw linear light (from bake-hearth.mjs) to the files the app loads.

  python3 scripts/bake-hearth.py <raw folder> [seat ...]

Writes public/immersive-worlds/hearth/v1/<seat>-*.webp and components/immersiveWorlds/cozyRooms/hearthFilm.json.
Needs numpy, Pillow and opencv-python-headless. The packing must match `unpack` in hearthRoom.ts.
"""
import glob, json, math, os, sys
import cv2
import numpy as np
from PIL import Image

RAW, SEATS = sys.argv[1], sys.argv[2:] or ['narrow', 'square', 'wide']
HOME = os.path.join(os.path.dirname(__file__), '..')
OUT, FILM = os.path.join(HOME, 'public/immersive-worlds/hearth/v1'), os.path.join(HOME, 'components/immersiveWorlds/cozyRooms/hearthFilm.json')
BLOOM, SECONDS, FINE = 0.13, {'great': 12, 'lick': 9}, 8
DENSITY, SUPER = 1200, 2
cv2.setNumThreads(2)


def load(name):
    info = json.load(open(f'{RAW}/{name}.json'))
    return np.fromfile(f'{RAW}/{name}.f32', np.float32).reshape(int(info['height']), int(info['width']), int(info['channels']))[::-1]


def pack(x):  # bright light squeezed into 0..1, about as evenly spaced as the eye sees it
    x = np.maximum(x, 0); return np.power(x / (x + 0.45), 1 / 2.2)


def save(name, image, **options):
    path = f'{OUT}/{name}.webp'
    Image.fromarray((np.clip(image, 0, 1) * 255 + 0.5).astype(np.uint8)).save(path, method=6, **options)
    print(f'{name}: {image.shape[1]}x{image.shape[0]}, {os.path.getsize(path) / 1024:.0f} KiB', flush=True)


def fit(image, like): return cv2.resize(image, (like.shape[1], like.shape[0]), interpolation=cv2.INTER_LINEAR)
def shrink(image, like): return cv2.resize(image, (like.shape[1], like.shape[0]), interpolation=cv2.INTER_AREA)


def halation(veil):  # as in the composite of the HDR pipeline
    y = veil @ np.array([.2126, .7152, .0722], np.float32); k = np.clip((y - .35) / 1.65, 0, 1); k = (k * k * (3 - 2 * k))[..., None]
    return veil * (1 - k) + veil * np.array([1.07, .97, .91], np.float32) * k


def crisp(image, amount=0.75):
    """Brings out grain and relief before the compression dulls them; strong edges are left alone, so nothing gets a halo."""
    y = np.maximum(image @ np.array([.2126, .7152, .0722], np.float32), 0); near = cv2.GaussianBlur(y, (0, 0), 1.2)
    d = (y - near) / (0.01 + y + near); k = np.clip((np.abs(d) - .12) / .43, 0, 1)
    return image * (1 + 2 * amount * d * (1 - k * k * (3 - 2 * k)))[..., None]


def flow(a, b):
    grey = lambda f: (np.clip(.5 * f[..., 3] + .5 * f[..., :3] @ np.array([.3, .5, .2], np.float32), 0, 1) * 255).astype(np.uint8)
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM); dis.setFinestScale(1); dis.setVariationalRefinementAlpha(40)
    return dis.calc(grey(a), grey(b), None)


def flames(seat, layer, rect):
    """Crops a loop to where it burns, lays its frames side by side, and finds how each moves into the next."""
    names = sorted(os.path.basename(p)[:-5] for p in glob.glob(f'{RAW}/{seat}-{layer}-*-flame.json'))
    frames = []
    for name in names:
        f = load(name).copy(); f[..., 3] = 1 - f[..., 3]
        frames.append(cv2.resize(f, (f.shape[1] // SUPER, f.shape[0] // SUPER), interpolation=cv2.INTER_AREA))
    seen = np.max([np.maximum(f[..., :3].max(-1), f[..., 3]) for f in frames], 0) > 0.012
    ys, xs = np.where(seen); full = frames[0].shape
    x0, x1, y0, y1 = max(xs.min() - 3, 0), min(xs.max() + 4, full[1]), max(ys.min() - 3, 0), min(ys.max() + 4, full[0])
    if 0 in (x0, y0) or x1 == full[1] or y1 == full[0]: print('  the fire touches its frame:', seat, layer, x0, x1, y0, y1, full)
    mean = np.mean(frames, 0)
    frames = [f[y0:y1, x0:x1] for f in frames]
    h, w = frames[0].shape[:2]; n = len(frames); columns = max(1, round(math.sqrt(n * 2 * h / w))); rows = math.ceil(n / columns)
    colour = [np.concatenate([pack(f[..., :3] * (1 - BLOOM)), f[..., 3:]], -1).astype(np.float32) for f in frames]
    sheet = np.zeros((rows * h * 2, columns * w, 3), np.float32)
    mh, mw = max(4, round(h / FINE)), max(4, round(w / FINE)); moves = np.full((rows * mh, columns * mw, 3), 128 / 255, np.float32); most = 0
    for i, f in enumerate(colour):
        r, c = divmod(i, columns); after = colour[(i + 1) % n]
        sheet[r * h:(r + 1) * h, c * w:(c + 1) * w] = f[..., :3]
        sheet[(rows + r) * h:(rows + r + 1) * h, c * w:(c + 1) * w] = f[..., 3:]
        m = cv2.GaussianBlur(.5 * (flow(f, after) - flow(after, f)), (0, 0), 3); m = cv2.resize(m, (mw, mh), interpolation=cv2.INTER_AREA); most = max(most, np.abs(m).max())
        moves[r * mh:(r + 1) * mh, c * mw:(c + 1) * mw, :2] = (128 + np.clip(m * 5, -127, 127)) / 255
    print(f'  {layer}: {n} frames of {w}x{h}, moves up to {most:.1f} px')
    save(f'{seat}-{layer}', sheet, quality=84, use_sharp_yuv=True)
    save(f'{seat}-{layer}-moves', moves, lossless=True)
    at = lambda px, py: (rect[0] + px / full[1] * (rect[1] - rect[0]), rect[3] - py / full[0] * (rect[3] - rect[2]))
    left, top = at(x0, y0); right, bottom = at(x1, y1)
    return mean, dict(rect=[round(float(v), 6) for v in (left, bottom, right, top)], tile=[w, h], columns=columns, rows=rows, frames=n, seconds=SECONDS[layer])


os.makedirs(OUT, exist_ok=True)
film = json.load(open(FILM)) if os.path.exists(FILM) else {}
bounds = json.load(open(f'{RAW}/seats-all-json.f32'))
for seat in SEATS:
    about = bounds[seat]; X, Y = about['x'], about['y']
    lit = load(f'{seat}-full-lit'); height, width = lit.shape[:2]
    # The fire's own glow over the room, from its average look.
    glow = np.zeros((height // 2, width // 2, 4), np.float32); layers = {}
    for layer in ('great', 'lick'):
        r = about['fire'][layer]; rect = (r['x0'], r['x1'], r['y0'], r['y1']); mean, layers[layer] = flames(seat, layer, rect)
        px = lambda x, y: (int(round((x / X + 1) / 2 * glow.shape[1])), int(round((1 - y / Y) / 2 * glow.shape[0])))
        (ax, ay), (bx, by) = px(rect[0], rect[3]), px(rect[1], rect[2]); part = cv2.resize(mean, (bx - ax, by - ay), interpolation=cv2.INTER_AREA)
        glow[ay:by, ax:bx, :3] = glow[ay:by, ax:bx, :3] * (1 - part[..., 3:]) + part[..., :3]
    glow = glow[..., :3].copy(); scale = height / 1600
    halo = np.mean([cv2.GaussianBlur(glow, (0, 0), s * scale) for s in (1, 2, 4, 8, 16, 32)], 0)
    room = lit * (1 - BLOOM) + BLOOM * halation(fit(load(f'{seat}-full-veil'), lit) + fit(halo, lit))
    save(f'{seat}-room', pack(crisp(room)), quality=93, use_sharp_yuv=True)
    day, dark, dim = (load(f'{seat}-{k}-lit') for k in ('day', 'nofire', 'dim'))
    veiled = lambda image, k: image * (1 - BLOOM) + BLOOM * halation(fit(load(f'{seat}-{k}-veil'), image))
    luma = lambda image: cv2.GaussianBlur(image, (0, 0), .7) @ np.array([.3, .5, .2], np.float32) + 1e-5
    whole = luma(veiled(day, 'day') + BLOOM * shrink(halo, day))
    share = 1 - luma(veiled(dark, 'nofire')) / whole
    ember = (luma(day) - luma(dim)) / luma(day) / .17
    print(f'  fire share {np.percentile(share, [1, 50, 99]).round(2)}, embers up to {ember.max():.1f}')
    save(f'{seat}-parts', np.vstack([np.repeat(p[..., None], 3, -1) for p in (share, ember / 8, load(f'{seat}-glass-lit')[..., 0])]), quality=86)
    film[seat] = dict(x=X, y=Y, fov=about['fov'], **layers, places=json.loads(open(f'{RAW}/{seat}-places-json.f32').read()))
for info in film.values():
    p = info['places']; info['places'] = {k: np.round(v, 4).tolist() for k, v in p.items()}
json.dump(film, open(FILM, 'w'), separators=(',', ':'))
print('film', os.path.getsize(FILM), 'bytes')
