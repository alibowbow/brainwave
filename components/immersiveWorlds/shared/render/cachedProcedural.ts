import * as foliage from './foliageTextures';
import { buildTree, type TreeBuild, type TreeOptions } from './treeGeometry';
import { boulderGeometry } from './rockGeometry';
import { cacheKey, cachedGeometry, cachedTexture, cachedValue, geometrySize } from './cpuCache';

/*
 * The shared foliage atlases, trees and boulders, drawn, grown and carved once
 * per page (see cpuCache): same signatures and the same pixels and vertices as
 * foliageTextures / treeGeometry / rockGeometry, so a world's second visit
 * skips the canvas drawing and the noise-displaced bark and stone.
 */

export function broadleafClusterTexture(options: Parameters<typeof foliage.broadleafClusterTexture>[0]) {
  return cachedTexture(cacheKey('broadleafCluster', options), () => foliage.broadleafClusterTexture(options));
}

export function singleLeafTexture(options: Parameters<typeof foliage.singleLeafTexture>[0]) {
  return cachedTexture(cacheKey('singleLeaf', options), () => foliage.singleLeafTexture(options));
}

export function fernFrondTexture(options: Parameters<typeof foliage.fernFrondTexture>[0]) {
  return cachedTexture(cacheKey('fernFrond', options), () => foliage.fernFrondTexture(options));
}

export function bambooSprayTexture(options: Parameters<typeof foliage.bambooSprayTexture>[0]) {
  return cachedTexture(cacheKey('bambooSpray', options), () => foliage.bambooSprayTexture(options));
}

export function litterTexture(options: Parameters<typeof foliage.litterTexture>[0]) {
  return cachedTexture(cacheKey('litter', options), () => foliage.litterTexture(options));
}

/** buildTree, grown once per page for the same options; each call gets its own geometry and vectors. */
export function cachedTree(options: TreeOptions): TreeBuild {
  return cachedValue(cacheKey('tree', options), () => buildTree(options), (tree) => ({
    bark: tree.bark.clone(),
    leaves: tree.leaves?.clone() ?? null,
    crown: { centre: tree.crown.centre.clone(), radius: tree.crown.radius.clone() },
    tips: tree.tips.map((tip) => tip.clone()),
    triangles: tree.triangles,
  }), (tree) => geometrySize(tree.bark, tree.leaves));
}

/** boulderGeometry, carved once per page for the same seed and detail; each call gets its own copy. */
export function cachedBoulder(seed: number, detail: number) {
  return cachedGeometry(cacheKey('boulder', seed, detail), () => boulderGeometry(seed, detail));
}
