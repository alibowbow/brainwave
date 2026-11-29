import * as THREE from 'three';

/*
 * Page-lifetime cache for deterministic CPU-built data: canvas-drawn atlases,
 * noise-displaced geometry, procedural trees. A world's second visit reuses
 * what its first visit drew and displaced instead of doing it again.
 *
 * Every caller gets its own object: a texture sharing the cached pixels (three
 * uploads a shared source once per renderer and counts its users) or a clone
 * of the cached geometry, so disposing one world never touches another, and
 * nothing in the cache is ever handed to a renderer. Keys must name every
 * input of `make`. The least recently used entries go once the cache holds
 * more than its byte budget, so it stays small on phones.
 */

const BUDGET_BYTES = 48 * 1024 * 1024;
const entries = new Map<string, { value: unknown; bytes: number }>();
let total = 0;

function remember<T>(key: string, make: () => T, bytes: (value: T) => number): T {
  const hit = entries.get(key);
  if (hit) {
    // Most recently used last.
    entries.delete(key);
    entries.set(key, hit);
    return hit.value as T;
  }
  const value = make();
  const size = bytes(value);
  entries.set(key, { value, bytes: size });
  total += size;
  for (const [old, entry] of entries) {
    if (total <= BUDGET_BYTES || old === key) break;
    entries.delete(old);
    total -= entry.bytes;
  }
  return value;
}

function textureBytes(texture: THREE.Texture) {
  const image = texture.image as { data?: ArrayBufferView; width?: number; height?: number } | null;
  return image?.data?.byteLength ?? (image?.width ?? 0) * (image?.height ?? 0) * 4;
}

function geometryBytes(geometry: THREE.BufferGeometry | null) {
  if (!geometry) return 0;
  let bytes = geometry.index?.array.byteLength ?? 0;
  for (const attribute of Object.values(geometry.attributes)) bytes += (attribute as THREE.BufferAttribute).array.byteLength;
  return bytes;
}

/** A texture over the pixels `make` drew the first time this key was asked for. */
export function cachedTexture<T extends THREE.Texture>(key: string, make: () => T): T {
  return remember(`texture:${key}`, make, textureBytes).clone() as T;
}

/** A copy of the geometry `make` built the first time this key was asked for. */
export function cachedGeometry<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  return remember(`geometry:${key}`, make, geometryBytes).clone() as T;
}

/** A copy of a cached value built by `make`; `copy` must return an independent copy. */
export function cachedValue<T>(key: string, make: () => T, copy: (value: T) => T, bytes: (value: T) => number = () => 0): T {
  return copy(remember(`value:${key}`, make, bytes));
}

/** Bytes of geometry held by a value (for cachedValue's budget). */
export function geometrySize(...geometries: Array<THREE.BufferGeometry | null | undefined>) {
  return geometries.reduce((sum, geometry) => sum + geometryBytes(geometry ?? null), 0);
}

/** A key part for options objects (vectors and colours serialise to their components). */
export function cacheKey(...parts: unknown[]) {
  return JSON.stringify(parts);
}
