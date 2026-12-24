import type * as THREE from 'three';
import type { PostSettings, VolumeEffect } from '../shared/render/hdrPipeline';

export type CozyWorldId = 'relax' | 'sleep_prep' | 'power_nap' | 'nature:winter_lodge';
export interface CozyInteraction {
  world: CozyWorldId;
  type: string;
  intensity: number;
}
export interface CozyWorldProps {
  active: boolean;
  onInteraction?: (event: CozyInteraction) => void;
  /** Freeze the real 3D scene at a fully rendered frame. */
  static3D?: boolean;
  className?: string;
}
/** Work that may be handed over in parts: at every yield the page and the GPU get to breathe. */
export type InParts<T> = T | Generator<void, T>;
export interface WorldBuild {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Absolute scene time only advances while active, visible and motion is allowed. */
  update(time: number, dt: number): void;
  /** Set the original camera composition for this aspect ratio. */
  resize(aspect: number): void;
  /** Raycast targets use userData.cozyAction. Return the bounded event kind. */
  interact(action: string): { type: string; intensity: number } | null;
  /** Optional cleanup for resources not reachable by traversing scene. */
  dispose?(): void;
  /** Image settings for the shared HDR pipeline (used only when it runs). */
  post?: Partial<PostSettings>;
  /** Optional participating medium (dust in window light, hearth haze). Owned by the pipeline once created. */
  createVolume?(): VolumeEffect;
  /** GPU-dependent setup (radiance probes) that needs the live renderer; runs once after the world exists.
   * Given in parts, the first picture is worked out in parts too. */
  prepare?(renderer: THREE.WebGLRenderer): InParts<void>;
  /** Told whether the HDR pipeline runs, so a world can keep simpler fallbacks for the direct path. */
  setPostActive?(active: boolean): void;
  /** Share of the resolution drawn on the direct path, which mostly a processor alone has to draw. Default 1. */
  directScale?: number;
  /**
   * Light worked out once for a view of `width` by `height` rendered pixels.
   * Each call does a little and returns true when nothing is left. The first
   * picture is finished before the world is shown; after a change of size the
   * rest is spread over the following frames.
   */
  settle?(renderer: THREE.WebGLRenderer, width: number, height: number): boolean;
}
export type WorldFactory = () => InParts<WorldBuild>;
