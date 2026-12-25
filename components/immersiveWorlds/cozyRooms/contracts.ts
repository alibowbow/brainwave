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
export interface WorldBuild {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** How far the view turns under a finger, in radians. */
  turn?: { yaw: number; pitch: number };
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
  /** GPU-dependent setup (radiance probes) that needs the live renderer; runs once after the world exists. */
  prepare?(renderer: THREE.WebGLRenderer): void;
  /** Told whether the HDR pipeline runs, so a world can keep simpler fallbacks for the direct path. */
  setPostActive?(active: boolean): void;
  /**
   * Light worked out once for a view of `width` by `height` rendered pixels.
   * Each call does a little and returns true when nothing is left. The first
   * picture is finished before the world is shown; after a change of size the
   * rest is spread over the following frames.
   */
  settle?(renderer: THREE.WebGLRenderer, width: number, height: number): boolean;
}
export interface WorldFactory {
  (): WorldBuild;
  /** Pictures laid out before the eye, already graded: drawn straight to the screen at its own resolution, without HDR chain, shadows or multisampling. */
  flat?: boolean;
}
