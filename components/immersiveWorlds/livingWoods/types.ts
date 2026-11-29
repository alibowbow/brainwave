import type * as THREE from 'three';
import type { PostSettings, VolumeEffect } from '../shared/render/hdrPipeline';
import type { BakeSteps } from '../shared/render/prepare';

export type LivingWorld = 'morning' | 'rainy' | 'ancient' | 'bamboo';
export interface WorldContent {
  update(time: number, dt: number): void;
  resize?(aspect: number): void;
  interactionTargets: THREE.Object3D[];
  interact?(hit: THREE.Intersection, time: number): void;
  dispose?(): void;
  /** GPU-dependent setup (radiance probe) that needs the live renderer, as bake
   * steps: each yields the scene its next capture draws (see runBakeSteps). */
  prepare?(renderer: THREE.WebGLRenderer): BakeSteps | void;
  /** Image settings for the shared HDR pipeline. */
  post?: Partial<PostSettings>;
  /** Participating medium (god rays, mist); owned by the pipeline once created. */
  createVolume?(): VolumeEffect;
  /** Told whether the HDR pipeline runs, so a world can show simpler fallbacks. */
  setPostActive?(active: boolean): void;
}
export interface LivingWoodsInteraction {
  world: LivingWorld;
  sceneId: 'country_morning' | 'amb:rainy_forest' | 'amb:deep_forest' | 'nature:bamboo_grove';
  kind: 'tea-ripple' | 'leaf-drip' | 'leaf-rustle' | 'bamboo-leaf';
  strength: number;
}
export interface LivingWoodsProps {
  active: boolean;
  static3D?: boolean;
  onInteraction?: (event: LivingWoodsInteraction) => void;
}
export const worldMetadata = {
  morning: { sceneId: 'country_morning', kind: 'tea-ripple', label: '상쾌한 아침' },
  rainy: { sceneId: 'amb:rainy_forest', kind: 'leaf-drip', label: '비 오는 숲' },
  ancient: { sceneId: 'amb:deep_forest', kind: 'leaf-rustle', label: '깊은 숲' },
  bamboo: { sceneId: 'nature:bamboo_grove', kind: 'bamboo-leaf', label: '대나무숲' },
} as const;
