import { inferNatureScene, isNatureSceneId, type NatureSceneId } from './sceneCatalog';
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrainCircuit, Headphones, RefreshCw, Save, X } from 'lucide-react';
import { DEFAULT_MIX_VOLUMES, defaultSoundLevel, normalizeMixVolumes, type MixVolumes } from './audioLevels';
import { SOUND_ORDER, getWaveColor } from './audioOptions';
import type { LastSession, UserPreset } from './experience';
import { BinauralEngine, type SoundLayer, type ToneMode, type SoundPlaybackSnapshot } from './services/audioEngine';
import {
  NATURE_MIXES,
  DEFAULT_VISUAL_MODE,
  WAVE_FREQS,
  getBrainWaveLabel,
  type AmbiencePreset,
  type AppSettings,
  type BackgroundSoundType,
  type BrainWaveType,
  type NatureMix,
  type SessionLog,
  type SessionPreset,
  type VisualMode,
} from './types';
import { AppShell, type AppView } from './components/app/AppShell';
import { sessionBackdropFor } from './components/session/sessionBackdrop';
import { WorldPoster } from './components/immersiveWorlds/WorldPoster';
import { isProtectedWorldId, isWorldId, worldIdForSession } from './components/immersiveWorlds/worldCatalog';
import { useImmersiveAudioBridge } from './components/immersiveWorlds/useImmersiveAudioBridge';
import { loadImmersiveSessionBridge } from './services/immersiveBridgeLoader';
import { createFreshImmersiveSelection } from './services/freshImmersiveSelection';
import { HomeDashboard } from './components/app/HomeDashboard';
import { NowPlayingBar } from './components/app/NowPlayingBar';
import {
  readAppHistoryEntry,
  sameLocation,
  withAppHistoryEntry,
  type AppHistoryEntry,
  type AppLocation,
  type AppViewMode,
} from './appNavigation';
import {
  appRouteHash,
  readAppRoute,
  resolveSessionLink,
  sessionForLink,
  sessionShareUrl,
  withAppRoute,
  type AppRoute,
} from './appLink';
import {
  prepareForcedRefresh,
  stripForceUpdateNonce,
  waitForWaitingWorker,
  type AppUpdateStatus,
} from './appUpdate';
import {
  activateWaitingPwaUpdate,
  checkForPwaUpdate,
  getPwaRegistration,
  startPwaClient,
  subscribeToPwaUpdates,
} from './pwaClient';

const NatureMode = lazy(() => import('./components/NatureMode').then((module) => ({ default: module.NatureMode })));
const StatsDashboard = lazy(() => import('./components/StatsDashboard').then((module) => ({ default: module.StatsDashboard })));
const ImmersiveMode = lazy(() => import('./components/ImmersiveMode').then((module) => ({ default: module.ImmersiveMode })));
const Player = lazy(() => import('./components/Player').then((module) => ({ default: module.Player })));
const RoutineLibrary = lazy(() => import('./components/app/RoutineLibrary').then((module) => ({ default: module.RoutineLibrary })));
const BrainwaveGuidePage = lazy(() => import('./components/app/BrainwaveGuidePage').then((module) => ({ default: module.BrainwaveGuidePage })));
const SettingsView = lazy(() => import('./components/app/SettingsView').then((module) => ({ default: module.SettingsView })));
const SessionSetup = lazy(() => import('./components/session/SessionSetup').then((module) => ({ default: module.SessionSetup })));
const SessionReflection = lazy(() => import('./components/redesign/SessionReflection').then((module) => ({ default: module.SessionReflection })));

const DEFAULT_SETTINGS: AppSettings = {
  darkMode: true,
  showSoundNotice: true,
  dailyGoalMinutes: 30,
  reduceMotion: false,
};

const readStorage = <T,>(key: string, fallback: T): T => {
  try {
    const value = localStorage.getItem(key);
    return value ? { ...fallback as object, ...JSON.parse(value) } as T : fallback;
  } catch {
    return fallback;
  }
};

const readArray = <T,>(key: string): T[] => {
  try {
    const value = localStorage.getItem(key);
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const WorldOpening = ({ id }: { id?: string }) => {
  return <div className="world-opening" role="status" aria-label="공간을 준비하고 있어요">
    <WorldPoster id={id} />
  </div>;
};

const LoadingPanel = () => (
  <div className="route-loading" role="status">
    <span><BrainCircuit size={22} /></span>
    <p>공간을 준비하고 있어요</p>
  </div>
);

export default function App() {
  const initialSettings = readStorage<AppSettings>('mc_brain_settings', DEFAULT_SETTINGS);
  const [activeView, setActiveView] = useState<AppView>('home');
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [logs, setLogs] = useState<SessionLog[]>(() => readArray<SessionLog>('mc_brain_logs'));
  const [userPresets, setUserPresets] = useState<UserPreset[]>(() => readArray<UserPreset>('mc_brain_presets'));
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => readArray<string>('mc_brain_favorites'));
  const [lastSession, setLastSession] = useState<LastSession | null>(() => {
    try { return JSON.parse(localStorage.getItem('mc_brain_last') ?? 'null'); } catch { return null; }
  });

  const [linkedPlaybackHint, setLinkedPlaybackHint] = useState<'starting' | 'blocked' | 'error' | null>(null);
  const linkedStartRef = useRef<AbortController | null>(null);
  const cancelLinkedStart = useCallback(() => {
    linkedStartRef.current?.abort();
    linkedStartRef.current = null;
    setLinkedPlaybackHint(null);
  }, []);

  const [playbackStatus, setPlaybackStatus] = useState<'idle' | 'running' | 'paused'>('idle');
  const [viewMode, setViewMode] = useState<AppViewMode>('list');
  const [selectedPreset, setSelectedPreset] = useState<SessionPreset | null>(null);
  const [currentBrainWave, setCurrentBrainWave] = useState<BrainWaveType>('alpha');
  const [activeLayers, setActiveLayers] = useState<SoundLayer[]>([{ type: 'rain', volume: defaultSoundLevel('rain') }]);
  const [toneMode, setToneMode] = useState<ToneMode>('binaural');
  const [timeLeft, setTimeLeft] = useState(30 * 60);
  const [sessionTotalSeconds, setSessionTotalSeconds] = useState(30 * 60);
  const [volumes, setVolumes] = useState<MixVolumes>(() => {
    try {
      const value = localStorage.getItem('mc_brain_volumes_v2');
      return value ? normalizeMixVolumes(JSON.parse(value)) : DEFAULT_MIX_VOLUMES;
    } catch { return DEFAULT_MIX_VOLUMES; }
  });
  const [brainwaveEnabled, setBrainwaveEnabled] = useState(true);
  const [sleepMode, setSleepMode] = useState(false);
  const [intention, setIntention] = useState('');
  const [moodBefore, setMoodBefore] = useState<number | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [immersive, setImmersive] = useState(false);
  const [visualMode, setVisualMode] = useState<VisualMode>(DEFAULT_VISUAL_MODE);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [appUpdateStatus, setAppUpdateStatus] = useState<AppUpdateStatus>('idle');
  const sessionBackgroundVariant = sessionBackdropFor(selectedPreset);
  const sessionWorldId = worldIdForSession(selectedPreset);

  const [natureLayers, setNatureLayers] = useState<SoundLayer[]>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('mc_nature_state') ?? 'null');
      if (!Array.isArray(stored?.layers)) return [{ type: 'rain', volume: defaultSoundLevel('rain') }];
      const known = new Set<string>(SOUND_ORDER);
      return stored.layers.filter((layer: SoundLayer) => layer && known.has(layer.type));
    } catch { return [{ type: 'rain', volume: defaultSoundLevel('rain') }]; }
  });
  const [natureStatus, setNatureStatus] = useState<'idle' | 'running'>('idle');
  const [natureTimerMin, setNatureTimerMin] = useState<number | null>(() => {
    try {
      const value = JSON.parse(localStorage.getItem('mc_nature_state') ?? 'null')?.timerMin;
      return value == null || typeof value === 'number' ? value ?? null : null;
    } catch { return null; }
  });
  const [natureTimeLeft, setNatureTimeLeft] = useState(0);
  const [natureVol, setNatureVol] = useState(() => {
    try {
      const value = JSON.parse(localStorage.getItem('mc_nature_state') ?? 'null')?.volume;
      return typeof value === 'number' ? value : 0.78;
    } catch { return 0.78; }
  });
  const [natureMixId, setNatureMixId] = useState<string | null>(() => {
    try {
      const value = JSON.parse(localStorage.getItem('mc_nature_state') ?? 'null')?.mixId;
      return typeof value === 'string' ? value : null;
    } catch { return null; }
  });
  const [natureSceneId, setNatureSceneId] = useState<NatureSceneId>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('mc_nature_state') ?? 'null');
      if (isNatureSceneId(saved?.sceneId)) return saved.sceneId;
      if (isNatureSceneId(saved?.mixId)) return saved.mixId;
    } catch { /* Older or malformed saved state uses the current layers. */ }
    return inferNatureScene(natureLayers.map(layer => layer.type));
  });
  const [natureLaunchMode, setNatureLaunchMode] = useState<'studio' | 'scene'>('studio');

  const audioEngine = useRef<BinauralEngine | null>(null);
  if (!audioEngine.current) audioEngine.current = new BinauralEngine();
  const engine = audioEngine.current;
  const [selectionPending, setSelectionPending] = useState(false);
  const sceneHolder = viewMode === 'player' && visualMode === 'nature' ? (immersive ? 'immersive' : 'player')
    : viewMode === 'list' && activeView === 'nature' ? 'nature' : null;
  const sceneAudio = useImmersiveAudioBridge({
    engine,
    holder: sceneHolder,
    pending: selectionPending || linkedPlaybackHint === 'starting',
    worldId: sceneHolder === 'nature' ? `nature:${natureSceneId}` : sessionWorldId,
    playing: sceneHolder === 'nature' ? natureStatus === 'running' : playbackStatus === 'running',
    layers: sceneHolder === 'nature' ? natureLayers : activeLayers,
    master: sceneHolder === 'nature' ? natureVol : volumes.master,
    nature: sceneHolder === 'nature' ? 1 : volumes.bg,
  });
  const [selectionError, setSelectionError] = useState(false);
  const freshSelection = useRef<ReturnType<typeof createFreshImmersiveSelection> | null>(null);
  if (!freshSelection.current) freshSelection.current = createFreshImmersiveSelection({
    load: loadImmersiveSessionBridge,
    prime: (signal) => engine.preparePlayback(signal),
    pending: setSelectionPending,
    error: () => setSelectionError(true),
  });
  const cancelFreshSelection = useCallback(() => freshSelection.current?.cancel(), []);
  useEffect(() => cancelFreshSelection, [cancelFreshSelection]);
  const freshBuiltin = (id: string | undefined, candidate: readonly SoundLayer[], play: boolean, accept: (layers: SoundLayer[]) => void) => {
    cancelLinkedStart();
    sceneAudio.invalidate();
    setSelectionError(false);
    if (!isWorldId(id) || isProtectedWorldId(id)) {
      cancelFreshSelection();
      accept(candidate.map(layer => ({ ...layer })));
    } else freshSelection.current!.run(id, candidate, play, accept);
  };
  const invalidateSceneState = useCallback(() => {
    setSelectionError(false);
    cancelFreshSelection();
    cancelLinkedStart();
    sceneAudio.invalidate();
  }, [cancelFreshSelection, cancelLinkedStart, sceneAudio.invalidate]);
  const changeMixVolumes = (value: MixVolumes) => {
    invalidateSceneState();
    const next = normalizeMixVolumes(value);
    if (playbackStatus === 'running') engine.setVolumes(next.master, brainwaveEnabled ? next.binaural : 0, next.bg);
    setVolumes(next);
  };
  const changeNatureVolume = (value: number) => {
    invalidateSceneState();
    const next = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    if (natureStatus === 'running') engine.setVolumes(next, 0, 1);
    setNatureVol(next);
  };
  const changeVisualMode = (mode: VisualMode) => { invalidateSceneState(); setVisualMode(mode); };
  const changeNatureScene = (id: NatureSceneId) => { invalidateSceneState(); setNatureSceneId(id); };
  const [soundPlayback, setSoundPlayback] = useState<SoundPlaybackSnapshot>({});
  useEffect(() => engine.onPlaybackState(setSoundPlayback), [engine]);
  const endTimeRef = useRef<number | null>(null);
  const runStartRef = useRef<number | null>(null);
  const playedMsRef = useRef(0);
  const sessionStartedAtRef = useRef<string>(new Date().toISOString());
  const natureEndRef = useRef<number | null>(null);
  const wakeLockRef = useRef<any>(null);
  const pendingStartRef = useRef<(() => void) | null>(null);
  /** A routine opened from a link, waiting on the player for its first play. */
  const readySnapshotRef = useRef<LastSession | null>(null);
  const updateBusyRef = useRef(false);
  const updateFallbackTimerRef = useRef<number | null>(null);
  const navigationRef = useRef<AppHistoryEntry>({
    activeView: 'home',
    viewMode: 'list',
    immersive: false,
    index: readAppHistoryEntry(window.history.state)?.index ?? 0,
    version: 1,
  });

  const navigate = useCallback((location: AppLocation, behavior: 'push' | 'replace' = 'push') => {
    setSelectionError(false);
    cancelFreshSelection();
    sceneAudio.invalidate();
    if (location.viewMode !== 'player') cancelLinkedStart();
    const current = navigationRef.current;
    if (behavior === 'push' && sameLocation(current, location)) return;
    const entry: AppHistoryEntry = {
      ...location,
      index: behavior === 'push' ? current.index + 1 : current.index,
      version: 1,
    };
    navigationRef.current = entry;
    const state = withAppHistoryEntry(window.history.state, entry);
    if (behavior === 'push') window.history.pushState(state, '', window.location.href);
    else window.history.replaceState(state, '', window.location.href);
    setActiveView(entry.activeView);
    setViewMode(entry.viewMode);
    setImmersive(entry.immersive);
  }, []);

  const navigateBack = useCallback((fallback: AppLocation) => {
    cancelFreshSelection();
    sceneAudio.invalidate();
    if (navigationRef.current.index > 0) {
      window.history.back();
      return;
    }
    navigate(fallback, 'replace');
  }, [navigate]);

  const beginRun = (seconds: number) => {
    endTimeRef.current = Date.now() + seconds * 1000;
    runStartRef.current = Date.now();
  };

  const accumulateRun = () => {
    if (runStartRef.current != null) {
      playedMsRef.current += Date.now() - runStartRef.current;
      runStartRef.current = null;
    }
  };

  const persistLastSession = (snapshot: LastSession) => {
    setLastSession(snapshot);
    localStorage.setItem('mc_brain_last', JSON.stringify(snapshot));
  };

  const playEngineSession = (seconds: number, snapshot: LastSession) => {
    readySnapshotRef.current = snapshot;
    setVisualMode(DEFAULT_VISUAL_MODE);
    setPlaybackStatus('paused');
    navigate({ activeView: 'home', viewMode: 'player', immersive: false });
    startLinkedSession(snapshot, seconds);
  };

  const runAfterHeadphoneNotice = (callback: () => void, enabled = brainwaveEnabled, mode = toneMode) => {
    let acknowledged = false;
    try { acknowledged = sessionStorage.getItem('brainwave_headphone_ack') === '1'; } catch { /* storage unavailable */ }
    if (settings.showSoundNotice && enabled && mode === 'binaural' && !acknowledged) {
      pendingStartRef.current = callback;
      setNoticeOpen(true);
      return;
    }
    callback();
  };

  const confirmHeadphoneNotice = (remember = false) => {
    setNoticeOpen(false);
    try { sessionStorage.setItem('brainwave_headphone_ack', '1'); } catch { /* storage unavailable */ }
    if (remember) setSettings((current) => ({ ...current, showSoundNotice: false }));
    const pending = pendingStartRef.current;
    pendingStartRef.current = null;
    pending?.();
  };

  const startSessionNow = () => {
    invalidateSceneState();
    if (!selectedPreset) return;
    if (natureStatus === 'running') stopNature();
    playedMsRef.current = 0;
    sessionStartedAtRef.current = new Date().toISOString();
    setSessionTotalSeconds(timeLeft);
    const snapshot: LastSession = {
      name: selectedPreset.name,
      worldId: sessionWorldId,
      brainWaveType: currentBrainWave,
      toneMode,
      brainwaveEnabled,
      durationMinutes: Math.max(1, Math.round(timeLeft / 60)),
      layers: activeLayers.map((layer) => ({ ...layer })),
      sleepMode,
      mix: { ...volumes },
      intention: intention.trim() || undefined,
    };
    playEngineSession(timeLeft, snapshot);
  };

  const startSession = () => runAfterHeadphoneNotice(startSessionNow);

  const quickStartPresetNow = (preset: SessionPreset, prepared?: SoundLayer[]) => {
    if (!prepared) {
      freshBuiltin(worldIdForSession(preset), preset.defaultBackgroundSound === 'none' ? [] : [{ type: preset.defaultBackgroundSound, volume: defaultSoundLevel(preset.defaultBackgroundSound) }], true, layers => quickStartPresetNow(preset, layers));
      return;
    }
    if (natureStatus === 'running') stopNature();
    if (playbackStatus !== 'idle') engine.stop();
    const layers = prepared;
    const seconds = preset.defaultDurationMinutes * 60;
    setSelectedPreset(preset);
    setCurrentBrainWave(preset.brainWaveType);
    setToneMode('binaural');
    setBrainwaveEnabled(true);
    setActiveLayers(layers);
    setSleepMode(preset.id === 'sleep_prep');
    setIntention('');
    setMoodBefore(null);
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    playedMsRef.current = 0;
    sessionStartedAtRef.current = new Date().toISOString();
    playEngineSession(seconds, {
      name: preset.name,
      worldId: worldIdForSession(preset),
      brainWaveType: preset.brainWaveType,
      toneMode: 'binaural',
      brainwaveEnabled: true,
      durationMinutes: preset.defaultDurationMinutes,
      layers,
      sleepMode: preset.id === 'sleep_prep',
      mix: { ...volumes },
    });
  };

  const quickStartPreset = quickStartPresetNow;

  const quickStartAmbienceNow = (preset: AmbiencePreset, prepared?: SoundLayer[]) => {
    if (!prepared) {
      freshBuiltin(`amb:${preset.id}`, preset.layers, true, layers => quickStartAmbienceNow(preset, layers));
      return;
    }
    if (natureStatus === 'running') stopNature();
    if (playbackStatus !== 'idle') engine.stop();
    const layers = prepared;
    const selected: SessionPreset = {
      id: `amb:${preset.id}`,
      name: preset.name,
      description: preset.description,
      defaultDurationMinutes: preset.durationMinutes,
      brainWaveType: preset.brainWaveType,
      defaultBackgroundSound: 'none',
    };
    const seconds = preset.durationMinutes * 60;
    setSelectedPreset(selected);
    setCurrentBrainWave(preset.brainWaveType);
    setToneMode('binaural');
    setBrainwaveEnabled(true);
    setActiveLayers(layers);
    setSleepMode(false);
    setIntention('');
    setMoodBefore(null);
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    playedMsRef.current = 0;
    sessionStartedAtRef.current = new Date().toISOString();
    playEngineSession(seconds, {
      name: preset.name,
      worldId: worldIdForSession(selected),
      brainWaveType: preset.brainWaveType,
      toneMode: 'binaural',
      brainwaveEnabled: true,
      durationMinutes: preset.durationMinutes,
      layers,
      sleepMode: false,
      mix: { ...volumes },
    });
  };

  const quickStartAmbience = quickStartAmbienceNow;

  const pauseSession = () => {
    invalidateSceneState();
    accumulateRun();
    setPlaybackStatus('paused');
    engine.fadeOutStop(0.08);
  };

  const resumeSession = () => {
    invalidateSceneState();
    if (!selectedPreset) return;
    if (natureStatus === 'running') stopNature();
    startLinkedSession({
      name: selectedPreset.name, worldId: sessionWorldId,
      brainWaveType: currentBrainWave, toneMode, brainwaveEnabled,
      durationMinutes: Math.max(1, Math.round(sessionTotalSeconds / 60)),
      layers: activeLayers.map(layer => ({ ...layer })), sleepMode,
      mix: { ...volumes }, intention: intention.trim() || undefined,
    }, timeLeft, true);
  };

  const startLinkedSession = (snapshot: LastSession, seconds: number, resuming = false) => {
    cancelLinkedStart();
    const controller = new AbortController();
    linkedStartRef.current = controller;
    setLinkedPlaybackHint('starting');
    const frequencies = WAVE_FREQS[snapshot.brainWaveType];
    void engine.tryStart({
      base: frequencies.base,
      beat: frequencies.beat,
      mode: snapshot.toneMode,
      masterVol: snapshot.mix?.master ?? volumes.master,
      binauralVol: snapshot.brainwaveEnabled ? snapshot.mix?.binaural ?? volumes.binaural : 0,
      bgVol: snapshot.mix?.bg ?? volumes.bg,
      sounds: snapshot.layers.map((layer) => ({ ...layer, volume: layer.muted ? 0 : layer.volume })),
    }, controller.signal).then((result) => {
      if (linkedStartRef.current !== controller) return;
      linkedStartRef.current = null;
      if (result !== 'started') {
        setLinkedPlaybackHint(result === 'cancelled' ? null : result);
        return;
      }
      readySnapshotRef.current = null;
      setLinkedPlaybackHint(null);
      if (!resuming) sessionStartedAtRef.current = new Date().toISOString();
      beginRun(seconds);
      setPlaybackStatus('running');
      persistLastSession({ ...snapshot, mix: snapshot.mix ?? { ...volumes } });
    });
  };

  /** A blocked deep link retries directly in the tap, with no second dialog. */
  const playSession = () => {
    invalidateSceneState();
    if (readySnapshotRef.current) startLinkedSession({
      ...readySnapshotRef.current,
      brainWaveType: currentBrainWave,
      toneMode,
      brainwaveEnabled,
      layers: activeLayers,
      mix: { ...volumes },
      sleepMode,
    }, timeLeft);
    else resumeSession();
  };

  /**
   * A linked routine attempts playback immediately. A blocked browser leaves
   * it ready on the player, with its timer untouched and a one-tap fallback.
   */
  const prepareSession = (selected: SessionPreset, snapshot: LastSession, behavior: 'push' | 'replace') => {
    cancelFreshSelection();
    sceneAudio.invalidate();
    cancelLinkedStart();
    pendingStartRef.current = null;
    setNoticeOpen(false);
    if (natureStatus === 'running') stopNature();
    engine.stop();
    const seconds = snapshot.durationMinutes * 60;
    endTimeRef.current = null;
    runStartRef.current = null;
    playedMsRef.current = 0;
    sessionStartedAtRef.current = new Date().toISOString();
    setSelectedPreset(selected);
    setCurrentBrainWave(snapshot.brainWaveType);
    setToneMode(snapshot.toneMode);
    setBrainwaveEnabled(snapshot.brainwaveEnabled);
    setActiveLayers(snapshot.layers.map((layer) => ({ ...layer })));
    if (snapshot.mix) setVolumes((current) => normalizeMixVolumes({ ...current, ...snapshot.mix }));
    setSleepMode(snapshot.sleepMode);
    setIntention(snapshot.intention ?? '');
    setMoodBefore(null);
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    setVisualMode(DEFAULT_VISUAL_MODE);
    setPlaybackStatus('paused');
    readySnapshotRef.current = snapshot;
    navigate({ activeView: 'home', viewMode: 'player', immersive: false }, behavior);
    startLinkedSession(snapshot, seconds);
  };

  /** Show the page or routine an address names; false when this device has no such routine. */
  const applyRoute = (route: AppRoute, behavior: 'push' | 'replace') => {
    if (route.kind === 'view') {
      navigate({ activeView: route.view, viewMode: 'list', immersive: false }, behavior);
      return true;
    }
    if (selectedPreset?.id === route.sessionId && playbackStatus !== 'idle') {
      navigate({ activeView: 'home', viewMode: 'player', immersive: false }, behavior);
      if (readySnapshotRef.current && !linkedStartRef.current) playSession();
      return true;
    }
    const target = resolveSessionLink(route.sessionId, { userPresets, lastSession });
    if (!target) return false;
    const { selected, snapshot } = sessionForLink(target, natureTimerMin ?? 30);
    if (target.kind === 'user' || target.kind === 'last') prepareSession(selected, snapshot, behavior);
    else freshBuiltin(snapshot.worldId, snapshot.layers, true, layers => prepareSession(selected, { ...snapshot, layers }, behavior));
    return true;
  };
  const applyRouteRef = useRef(applyRoute);
  applyRouteRef.current = applyRoute;

  const stopSession = ({ reflect = false, goHome = false }: { reflect?: boolean; goHome?: boolean } = {}) => {
    cancelFreshSelection();
    sceneAudio.invalidate();
    cancelLinkedStart();
    readySnapshotRef.current = null;
    accumulateRun();
    endTimeRef.current = null;
    setPlaybackStatus('idle');
    setImmersive(false);
    const hasMeaningfulProgress = playedMsRef.current >= 60_000;
    setViewMode(reflect && hasMeaningfulProgress && selectedPreset ? 'feedback' : 'list');
    if (goHome || (reflect && hasMeaningfulProgress)) setActiveView('home');
    setTimeLeft(0);
    engine.fadeOutStop(0.08);
  };

  const saveSessionLog = (moodAfter: number, note = '') => {
    if (!selectedPreset) return;
    const newLog: SessionLog = {
      id: `${Date.now()}`,
      modeId: selectedPreset.id,
      modeName: selectedPreset.name,
      startedAt: sessionStartedAtRef.current,
      durationMinutes: Math.max(1, Math.round(playedMsRef.current / 60000)),
      moodBefore,
      moodAfter,
      helpfulScore: moodAfter,
      intention: intention.trim() || undefined,
      note: note || undefined,
    };
    const next = [newLog, ...logs];
    setLogs(next);
    localStorage.setItem('mc_brain_logs', JSON.stringify(next));
  };

  const handleSessionComplete = () => {
    if (endTimeRef.current == null) return;
    accumulateRun();
    endTimeRef.current = null;
    setPlaybackStatus('idle');
    setImmersive(false);
    if (sleepMode) {
      engine.fadeOutStop(12);
      saveSessionLog(moodBefore ?? 3, '수면 모드 자동 완료');
      setViewMode('list');
      return;
    }
    engine.stop();
    engine.playCompletionChime();
    try { navigator.vibrate?.([160, 80, 160]); } catch { /* unsupported */ }
    setViewMode('feedback');
  };

  const configurePreset = (preset: SessionPreset, prepared?: SoundLayer[]) => {
    if (!prepared) {
      freshBuiltin(worldIdForSession(preset), preset.defaultBackgroundSound === 'none' ? [] : [{ type: preset.defaultBackgroundSound, volume: defaultSoundLevel(preset.defaultBackgroundSound) }], false, layers => configurePreset(preset, layers));
      return;
    }
    if (playbackStatus !== 'idle') stopSession();
    setSelectedPreset(preset);
    setCurrentBrainWave(preset.brainWaveType);
    setToneMode('binaural');
    setBrainwaveEnabled(true);
    setActiveLayers(prepared);
    setSleepMode(preset.id === 'sleep_prep');
    setIntention('');
    setMoodBefore(null);
    const seconds = preset.defaultDurationMinutes * 60;
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    navigate({ activeView, viewMode: 'config', immersive: false });
  };

  const loadAmbience = (preset: AmbiencePreset, prepared?: SoundLayer[]) => {
    if (!prepared) {
      freshBuiltin(`amb:${preset.id}`, preset.layers, false, layers => loadAmbience(preset, layers));
      return;
    }
    if (playbackStatus !== 'idle') stopSession();
    setSelectedPreset({
      id: `amb:${preset.id}`,
      name: preset.name,
      description: preset.description,
      defaultDurationMinutes: preset.durationMinutes,
      brainWaveType: preset.brainWaveType,
      defaultBackgroundSound: 'none',
    });
    setCurrentBrainWave(preset.brainWaveType);
    setToneMode('binaural');
    setBrainwaveEnabled(true);
    setActiveLayers(prepared);
    setSleepMode(false);
    setIntention('');
    setMoodBefore(null);
    const seconds = preset.durationMinutes * 60;
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    navigate({ activeView, viewMode: 'config', immersive: false });
  };

  const loadNatureMix = (mix: NatureMix, prepared?: SoundLayer[]) => {
    if (!prepared) {
      freshBuiltin(`nature:${mix.id}`, mix.layers, false, layers => loadNatureMix(mix, layers));
      return;
    }
    if (playbackStatus !== 'idle') stopSession();
    if (natureStatus === 'running') stopNature();
    const durationMinutes = natureTimerMin ?? 30;
    setSelectedPreset({
      id: `nature:${mix.id}`,
      name: mix.name,
      description: '자연음만으로 구성하는 사운드 장면',
      defaultDurationMinutes: durationMinutes,
      brainWaveType: 'alpha',
      defaultBackgroundSound: 'none',
    });
    setCurrentBrainWave('alpha');
    setToneMode('binaural');
    setBrainwaveEnabled(false);
    setActiveLayers(prepared);
    setSleepMode(false);
    setIntention('');
    setMoodBefore(null);
    const seconds = durationMinutes * 60;
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    navigate({ activeView: 'home', viewMode: 'config', immersive: false });
  };

  const loadUserPreset = (preset: UserPreset) => {
    cancelFreshSelection();
    sceneAudio.invalidate();
    if (playbackStatus !== 'idle') stopSession();
    setSelectedPreset({
      id: `user:${preset.id}`,
      name: preset.name,
      worldId: worldIdForSession({ id: `user:${preset.id}`, worldId: preset.worldId }),
      description: '내가 저장한 리듬과 사운드 조합',
      defaultDurationMinutes: preset.durationMinutes,
      brainWaveType: preset.brainWaveType,
      defaultBackgroundSound: 'none',
    });
    setCurrentBrainWave(preset.brainWaveType);
    setToneMode(preset.toneMode);
    setBrainwaveEnabled(preset.brainwaveEnabled);
    setActiveLayers(preset.layers.map((layer) => ({ ...layer })));
    setVolumes((current) => normalizeMixVolumes({ ...current, ...(preset.mix ?? {}) }));
    setSleepMode(false);
    setIntention('');
    setMoodBefore(null);
    const seconds = preset.durationMinutes * 60;
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    navigate({ activeView, viewMode: 'config', immersive: false });
  };

  const resumeLastSession = () => {
    cancelFreshSelection();
    sceneAudio.invalidate();
    if (!lastSession) return;
    const worldId = worldIdForSession({ id: 'last', name: lastSession.name, worldId: lastSession.worldId });
    if (natureStatus === 'running') stopNature();
    if (playbackStatus !== 'idle') engine.stop();
    const seconds = lastSession.durationMinutes * 60;
    setSelectedPreset({
      id: 'last',
      name: lastSession.name,
      worldId,
      description: '최근 사용한 리듬과 사운드 조합',
      defaultDurationMinutes: lastSession.durationMinutes,
      brainWaveType: lastSession.brainWaveType,
      defaultBackgroundSound: 'none',
    });
    setCurrentBrainWave(lastSession.brainWaveType);
    setToneMode(lastSession.toneMode);
    setBrainwaveEnabled(lastSession.brainwaveEnabled);
    setActiveLayers(lastSession.layers.map((layer) => ({ ...layer })));
    if (lastSession.mix) setVolumes((current) => normalizeMixVolumes({ ...current, ...lastSession.mix }));
    setSleepMode(lastSession.sleepMode);
    setIntention(lastSession.intention ?? '');
    setMoodBefore(null);
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    playedMsRef.current = 0;
    sessionStartedAtRef.current = new Date().toISOString();
    playEngineSession(seconds, {
      ...lastSession,
      worldId,
      layers: lastSession.layers.map((layer) => ({ ...layer })),
      mix: lastSession.mix ? { ...lastSession.mix } : { ...volumes },
    });
  };

  const persistPresets = (next: UserPreset[]) => {
    setUserPresets(next);
    localStorage.setItem('mc_brain_presets', JSON.stringify(next));
  };

  const saveCurrentPreset = () => {
    const preset: UserPreset = {
      id: `${Date.now()}`,
      name: presetNameDraft.trim() || selectedPreset?.name || '내 프리셋',
      worldId: sessionWorldId,
      brainWaveType: currentBrainWave,
      toneMode,
      brainwaveEnabled,
      durationMinutes: Math.max(1, Math.round(timeLeft / 60)),
      layers: activeLayers.map((layer) => ({ ...layer })),
      mix: { ...volumes },
    };
    persistPresets([preset, ...userPresets]);
    setPresetNameDraft('');
    setSaveOpen(false);
  };

  const handleTimeChange = (minutes: number) => {
    invalidateSceneState();
    const seconds = minutes * 60;
    setTimeLeft(seconds);
    setSessionTotalSeconds(seconds);
    if (playbackStatus === 'running') endTimeRef.current = Date.now() + seconds * 1000;
  };

  const handleLiveWaveChange = (wave: BrainWaveType) => {
    invalidateSceneState();
    setCurrentBrainWave(wave);
    if (playbackStatus === 'running') {
      const frequencies = WAVE_FREQS[wave];
      engine.setBrainwave(frequencies.base, frequencies.beat);
    }
  };

  const handleToneModeChange = (mode: ToneMode) => {
    invalidateSceneState();
    setToneMode(mode);
    if (playbackStatus === 'running') engine.setMode(mode);
  };

  const toggleLayer = (type: BackgroundSoundType) => {
    invalidateSceneState();
    if (activeLayers.some(layer => layer.type === type)) {
      if (playbackStatus === 'running') engine.removeSound(type);
      setActiveLayers(current => current.filter(layer => layer.type !== type));
    } else {
      const volume = defaultSoundLevel(type);
      if (playbackStatus === 'running') engine.addSound(type, volume);
      setActiveLayers(current => [...current, { type, volume }]);
    }
  };

  const setLayerVolume = (type: BackgroundSoundType, volume: number) => {
    invalidateSceneState();
    setActiveLayers((current) => current.map((layer) => layer.type === type ? { ...layer, volume } : layer));
    if (playbackStatus === 'running') engine.setSoundVolume(type, activeLayers.find(layer => layer.type === type)?.muted ? 0 : volume);
  };

  const balanceLayers = () => {
    invalidateSceneState();
    const next = activeLayers.map((layer) => ({ ...layer, volume: defaultSoundLevel(layer.type) }));
    setActiveLayers(next);
    if (playbackStatus === 'running') engine.setSounds(next);
  };

  const startNature = () => {
    invalidateSceneState();
    if (natureLayers.length === 0) return;
    if (playbackStatus !== 'idle') stopSession();
    startNatureGraph(natureLayers);
  };

  const startNatureGraph = (layers: SoundLayer[]) => {
    cancelLinkedStart();
    const controller = new AbortController();
    linkedStartRef.current = controller;
    setNatureStatus('idle');
    setLinkedPlaybackHint('starting');
    void engine.tryStart({
      base: WAVE_FREQS.alpha.base,
      beat: WAVE_FREQS.alpha.beat,
      mode: 'binaural',
      masterVol: natureVol,
      binauralVol: 0,
      bgVol: 1,
      sounds: layers.map(layer => ({ ...layer, volume: layer.muted ? 0 : layer.volume })),
    }, controller.signal).then(result => {
      if (linkedStartRef.current !== controller) return;
      linkedStartRef.current = null;
      if (result !== 'started') {
        setLinkedPlaybackHint(result === 'cancelled' ? null : result);
        return;
      }
      setLinkedPlaybackHint(null);
      setNatureStatus('running');
      if (natureTimerMin != null) {
        natureEndRef.current = Date.now() + natureTimerMin * 60 * 1000;
        setNatureTimeLeft(natureTimerMin * 60);
      } else natureEndRef.current = null;
    });
  };

  const stopNature = (fade = false) => {
    invalidateSceneState();
    setNatureStatus('idle');
    natureEndRef.current = null;
    if (fade) engine.fadeOutStop(12); else engine.stop();
  };

  const handleNatureTimer = (minutes: number | null) => {
    invalidateSceneState();
    setNatureTimerMin(minutes);
    if (natureStatus !== 'running') return;
    if (minutes == null) natureEndRef.current = null;
    else {
      natureEndRef.current = Date.now() + minutes * 60 * 1000;
      setNatureTimeLeft(minutes * 60);
    }
  };

  const toggleNatureLayer = (type: BackgroundSoundType) => {
    invalidateSceneState();
    setNatureMixId(null);
    if (natureLayers.some((layer) => layer.type === type)) {
      const next = natureLayers.filter((layer) => layer.type !== type);
      setNatureLayers(next);
      if (natureStatus === 'running') {
        engine.removeSound(type);
        if (!next.length) stopNature();
      }
    } else {
      const volume = defaultSoundLevel(type);
      setNatureLayers([...natureLayers, { type, volume }]);
      if (natureStatus === 'running') engine.addSound(type, volume);
    }
  };

  const setNatureLayerVolume = (type: BackgroundSoundType, volume: number) => {
    invalidateSceneState();
    setNatureLayers((current) => current.map((layer) => layer.type === type ? { ...layer, volume, muted: false } : layer));
    if (natureStatus === 'running') engine.setSoundVolume(type, volume);
  };

  const toggleNatureMute = (type: BackgroundSoundType) => {
    invalidateSceneState();
    const layer = natureLayers.find(item => item.type === type);
    if (!layer) return;
    const muted = !layer.muted;
    if (natureStatus === 'running') engine.setSoundVolume(type, muted ? 0 : layer.volume);
    setNatureLayers(current => current.map(item => item.type === type ? { ...item, muted } : item));
  };

  const selectNatureMix = (mix: NatureMix, prepared?: SoundLayer[]) => {
    if (!prepared) {
      freshBuiltin(`nature:${mix.id}`, mix.layers, false, layers => selectNatureMix(mix, layers));
      return;
    }
    const layers = prepared;
    setNatureLayers(layers);
    setNatureMixId(mix.id);
    if (isNatureSceneId(mix.id)) setNatureSceneId(mix.id);
    if (natureStatus === 'running') engine.setSounds(layers, 3);
  };

  const quickStartNature = (mix: NatureMix, prepared?: SoundLayer[]) => {
    if (!prepared) {
      freshBuiltin(`nature:${mix.id}`, mix.layers, true, layers => quickStartNature(mix, layers));
      return;
    }
    const layers = prepared;
    if (playbackStatus !== 'idle') {
      engine.stop();
      setPlaybackStatus('idle');
      setImmersive(false);
    }
    if (natureStatus === 'running') engine.stop();
    setNatureLayers(layers);
    setNatureMixId(mix.id);
    if (isNatureSceneId(mix.id)) setNatureSceneId(mix.id);
    setNatureLaunchMode('studio');
    navigate({ activeView: 'nature', viewMode: 'list', immersive: false });
    startNatureGraph(layers);
  };

  const updateScenePositions = useCallback((positions: Partial<Record<BackgroundSoundType, number>>) => engine.setScenePositions(positions), [engine]);
  const subscribeNatureEvents = useCallback((callback: (type: BackgroundSoundType) => void) => engine.onSoundEvent(callback), [engine]);

  const exportData = async () => {
    try {
      const { createBackupPayload } = await import('./experience');
      const blob = new Blob([JSON.stringify(createBackupPayload(logs, userPresets, lastSession), null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `brainwave-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch { setImportMessage('백업을 준비하지 못했어요. 다시 눌러 주세요.'); }
  };

  const importData = async (file: File) => {
    invalidateSceneState();
    try {
      if (file.size > 5_000_000) throw new Error('too-large');
      const { parseBackupPayload } = await import('./experience');
      const payload = parseBackupPayload(JSON.parse(await file.text()));
      if (!payload) throw new Error('invalid');
      if (!window.confirm('현재 기록과 프리셋을 백업 파일의 내용으로 교체할까요?')) return;
      setLogs(payload.logs);
      setUserPresets(payload.presets);
      setLastSession(payload.lastSession);
      localStorage.setItem('mc_brain_logs', JSON.stringify(payload.logs));
      localStorage.setItem('mc_brain_presets', JSON.stringify(payload.presets));
      if (payload.lastSession) localStorage.setItem('mc_brain_last', JSON.stringify(payload.lastSession));
      else localStorage.removeItem('mc_brain_last');
      setImportMessage(`기록 ${payload.logs.length}개와 프리셋 ${payload.presets.length}개를 복원했습니다.`);
    } catch {
      setImportMessage(file.size > 5_000_000 ? '백업 파일은 5MB 이하여야 합니다.' : '올바른 Brainwave 백업 파일이 아닙니다.');
    }
  };

  const clearHistory = () => {
    if (!window.confirm('완료한 세션 기록만 모두 지울까요? 저장한 루틴은 유지됩니다.')) return;
    localStorage.removeItem('mc_brain_logs');
    setLogs([]);
    setImportMessage('세션 기록을 삭제했습니다.');
  };

  const resetPreferences = () => {
    if (!window.confirm('화면, 안내, 하루 목표 설정을 기본값으로 되돌릴까요?')) return;
    setSettings(DEFAULT_SETTINGS);
    setImportMessage('환경 설정을 기본값으로 되돌렸습니다.');
  };

  const installApp = async () => {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      await installPrompt.userChoice;
    } finally {
      setInstallPrompt(null);
    }
  };

  const reloadLatestApp = useCallback(async (registration: ServiceWorkerRegistration | null) => {
    const scopeUrl = new URL(import.meta.env.BASE_URL, window.location.origin).toString();
    const nextUrl = await prepareForcedRefresh({
      registration,
      scopeUrl,
      currentUrl: window.location.href,
    });
    window.location.replace(nextUrl);
  }, []);

  const forceAppUpdate = useCallback(async () => {
    if (updateBusyRef.current) return;
    updateBusyRef.current = true;
    setAppUpdateStatus('checking');

    try {
      if (!('serviceWorker' in navigator)) {
        await reloadLatestApp(null);
        return;
      }

      const scopeUrl = new URL(import.meta.env.BASE_URL, window.location.origin).toString();
      const registration = getPwaRegistration()
        ?? await navigator.serviceWorker.getRegistration(scopeUrl)
        ?? null;

      if (registration) {
        await registration.update();
        if (await waitForWaitingWorker(registration)) {
          setAppUpdateStatus('installing');
          await activateWaitingPwaUpdate();
          updateFallbackTimerRef.current = window.setTimeout(() => {
            void reloadLatestApp(registration).catch(() => {
              updateBusyRef.current = false;
              setAppUpdateStatus('error');
            });
          }, 4_000);
          return;
        }
      }

      await reloadLatestApp(registration);
    } catch {
      updateBusyRef.current = false;
      setAppUpdateStatus('error');
    }
  }, [reloadLatestApp]);

  const handleNavigate = (view: AppView) => {
    if (viewMode === 'feedback') saveSessionLog(moodBefore ?? 3);
    if (view === 'nature') setNatureLaunchMode('studio');
    navigate({ activeView: view, viewMode: 'list', immersive: false });
  };

  const dailyMinutes = useMemo(() => {
    const today = new Date().toDateString();
    return logs.reduce((total, log) => new Date(log.startedAt).toDateString() === today ? total + log.durationMinutes : total, 0);
  }, [logs]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', settings.darkMode);
    document.documentElement.classList.toggle('reduce-motion', settings.reduceMotion);
    document.documentElement.style.colorScheme = settings.darkMode ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', settings.darkMode ? '#07100e' : '#f4f1e9');
    localStorage.setItem('mc_brain_settings', JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    const unsubscribe = subscribeToPwaUpdates((nextSignal) => {
      setAppUpdateStatus((current) => {
        if (current === 'checking' || current === 'installing') return current;
        return nextSignal === 'ready' ? 'ready' : nextSignal === 'error' ? 'error' : current;
      });
    });
    startPwaClient();

    const checkForUpdate = () => {
      if (document.visibilityState !== 'visible' || updateBusyRef.current) return;
      void checkForPwaUpdate().catch(() => undefined);
    };
    const onVisibilityChange = () => checkForUpdate();
    const interval = window.setInterval(checkForUpdate, 30 * 60 * 1_000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', checkForUpdate);

    return () => {
      window.clearInterval(interval);
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', checkForUpdate);
      if (updateFallbackTimerRef.current != null) window.clearTimeout(updateFallbackTimerRef.current);
    };
  }, []);

  useEffect(() => { localStorage.setItem('mc_brain_volumes_v2', JSON.stringify(volumes)); }, [volumes]);
  useEffect(() => { localStorage.setItem('mc_brain_favorites', JSON.stringify(favoriteIds)); }, [favoriteIds]);
  useEffect(() => {
    localStorage.setItem('mc_nature_state', JSON.stringify({ layers: natureLayers, timerMin: natureTimerMin, volume: natureVol, mixId: natureMixId, sceneId: natureSceneId }));
  }, [natureLayers, natureTimerMin, natureVol, natureMixId, natureSceneId]);

  useEffect(() => {
    document.querySelector<HTMLElement>('[data-app-scroll]')?.scrollTo({ top: 0, behavior: 'auto' });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeView, viewMode]);

  useEffect(() => {
    const initial: AppHistoryEntry = {
      activeView,
      viewMode,
      immersive,
      index: readAppHistoryEntry(window.history.state)?.index ?? navigationRef.current.index,
      version: 1,
    };
    navigationRef.current = initial;
    window.history.replaceState(
      withAppHistoryEntry(window.history.state, initial),
      '',
      stripForceUpdateNonce(window.location.href),
    );

    const onPopState = (event: PopStateEvent) => {
      invalidateSceneState();
      const entry = readAppHistoryEntry(event.state);
      if (!entry) return;
      navigationRef.current = entry;
      const route = readAppRoute(window.location.href);
      if (route?.kind === 'play' && !entry.immersive) {
        applyRouteRef.current(route, 'replace');
        return;
      }
      if (entry.viewMode !== 'player') cancelLinkedStart();
      setActiveView(entry.activeView);
      setViewMode(entry.viewMode);
      setImmersive(entry.immersive);
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const location = { activeView, viewMode, immersive };
    const current = navigationRef.current;
    if (sameLocation(current, location)) return;
    const entry: AppHistoryEntry = { ...location, index: current.index, version: 1 };
    navigationRef.current = entry;
    window.history.replaceState(withAppHistoryEntry(window.history.state, entry), '', window.location.href);
  }, [activeView, immersive, viewMode]);

  // Every page and every routine on the player has an address after `#`, so
  // it can be copied, shared, bookmarked or reloaded.
  const initialRouteRef = useRef<AppRoute | null | undefined>(undefined);
  if (initialRouteRef.current === undefined) initialRouteRef.current = readAppRoute(window.location.href);
  const routePendingRef = useRef(initialRouteRef.current !== null);
  // An initial deep link can wait for the audio bridge as well as the player
  // chunk. Keep the catalog (and its unrelated images) out of those paints.
  const [openingRoute, setOpeningRoute] = useState(initialRouteRef.current);
  useEffect(() => {
    if (!initialRouteRef.current && !selectionPending) setOpeningRoute(null);
  }, [selectionPending, selectionError, activeView, viewMode]);

  useEffect(() => {
    // Defer past StrictMode's setup/cleanup probe so it cannot consume the
    // initial link and then dispose the only autoplay attempt.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const route = initialRouteRef.current;
      initialRouteRef.current = null;
      if (!route) return;
      if (route.kind === 'view') {
        applyRouteRef.current(route, 'replace');
        return;
      }
      // Keep home underneath a linked routine so Back returns to the app.
      window.history.replaceState(window.history.state, '', withAppRoute(window.location.href, null));
      if (!applyRouteRef.current(route, 'push')) {
        routePendingRef.current = false;
        setOpeningRoute(null);
      }
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const route: AppRoute = viewMode === 'player' && selectedPreset
      ? { kind: 'play', sessionId: selectedPreset.id }
      : { kind: 'view', view: activeView };
    if (routePendingRef.current) {
      // The address the app was opened with is still being applied.
      if (route.kind === 'view' && route.view === 'home') return;
      routePendingRef.current = false;
    }
    const next = withAppRoute(window.location.href, route);
    if (next !== window.location.href) window.history.replaceState(window.history.state, '', next);
  }, [activeView, viewMode, selectedPreset?.id]);

  useEffect(() => {
    // An address typed or followed within the page (the app's own history
    // entries are restored by popstate instead).
    const onHashChange = () => {
      if (readAppHistoryEntry(window.history.state)) return;
      const route = readAppRoute(window.location.href);
      if (!route) return;
      navigationRef.current = { ...navigationRef.current, index: navigationRef.current.index + 1 };
      if (applyRouteRef.current(route, 'replace')) return;
      // Invalid links must not leave the previous routine playing under a home URL.
      cancelLinkedStart();
      engine.stop();
      setNatureStatus('idle');
      natureEndRef.current = null;
      readySnapshotRef.current = null;
      endTimeRef.current = null;
      runStartRef.current = null;
      setPlaybackStatus('idle');
      navigate({ activeView: 'home', viewMode: 'list', immersive: false }, 'replace');
      window.history.replaceState(window.history.state, '', withAppRoute(window.location.href, null));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!noticeOpen && !saveOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      pendingStartRef.current = null;
      setNoticeOpen(false);
      setSaveOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [noticeOpen, saveOpen]);

  useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    if (playbackStatus !== 'running') return;
    const tick = () => {
      if (endTimeRef.current == null) return;
      const remaining = Math.max(0, Math.round((endTimeRef.current - Date.now()) / 1000));
      setTimeLeft(remaining);
      if (remaining <= 0) handleSessionComplete();
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [playbackStatus, sleepMode, selectedPreset, logs, moodBefore, intention]);

  useEffect(() => {
    if (natureStatus !== 'running' || natureTimerMin == null) return;
    const tick = () => {
      if (natureEndRef.current == null) return;
      const remaining = Math.max(0, Math.round((natureEndRef.current - Date.now()) / 1000));
      setNatureTimeLeft(remaining);
      if (remaining <= 0) stopNature(true);
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [natureStatus, natureTimerMin]);

  useEffect(() => {
    if (playbackStatus === 'running') engine.setVolumes(volumes.master, brainwaveEnabled ? volumes.binaural : 0, volumes.bg);
  }, [engine, volumes, playbackStatus, brainwaveEnabled]);

  useEffect(() => {
    if (natureStatus === 'running') engine.setVolumes(natureVol, 0, 1);
  }, [engine, natureVol, natureStatus]);

  useEffect(() => {
    if (playbackStatus !== 'running' && natureStatus !== 'running') return;
    let active = true;
    const requestWakeLock = async () => {
      try { if ('wakeLock' in navigator) wakeLockRef.current = await (navigator as any).wakeLock.request('screen'); } catch { /* unsupported */ }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        engine.resume();
        if (active) requestWakeLock();
      }
    };
    requestWakeLock();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      try { wakeLockRef.current?.release?.(); } catch { /* unsupported */ }
      wakeLockRef.current = null;
    };
  }, [engine, playbackStatus, natureStatus]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const media = navigator.mediaSession;
    const natureActive = natureStatus === 'running';
    try {
      media.metadata = new MediaMetadata({
        title: natureActive ? NATURE_MIXES.find((mix) => mix.id === natureMixId)?.name ?? '자연의 소리' : selectedPreset?.name ?? 'Brainwave',
        artist: natureActive ? 'Living soundscape' : brainwaveEnabled ? getBrainWaveLabel(currentBrainWave) : '자연음 전용',
        album: 'Brainwave Ritual Studio',
      });
    } catch { /* unsupported */ }
    media.playbackState = natureActive || playbackStatus === 'running' ? 'playing' : playbackStatus === 'paused' ? 'paused' : 'none';
    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try { media.setActionHandler(action, handler); } catch { /* unsupported */ }
    };
    if (natureActive) {
      setHandler('pause', () => stopNature());
      setHandler('stop', () => stopNature());
    } else {
      setHandler('play', playSession);
      setHandler('pause', pauseSession);
      setHandler('stop', () => stopSession({ reflect: true, goHome: true }));
    }
    return () => { setHandler('play', null); setHandler('pause', null); setHandler('stop', null); };
  }, [natureStatus, natureMixId, playbackStatus, selectedPreset, brainwaveEnabled, currentBrainWave]);

  useEffect(() => () => {
    linkedStartRef.current?.abort();
    linkedStartRef.current = null;
    engine.dispose();
  }, [engine]);

  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const lastSessionSummary = lastSession ? {
    name: lastSession.name,
    durationMinutes: lastSession.durationMinutes,
    brainwaveEnabled: lastSession.brainwaveEnabled,
    layerCount: lastSession.layers.length,
    waveLabel: lastSession.brainwaveEnabled ? getBrainWaveLabel(lastSession.brainWaveType).split(' ')[0] : '자연음 전용',
  } : null;

  const floating = playbackStatus !== 'idle' && viewMode !== 'player'
    ? (
      <NowPlayingBar
        tone="session"
        title={selectedPreset?.name ?? '세션'}
        subtitle={`${Math.floor(timeLeft / 60)}:${String(timeLeft % 60).padStart(2, '0')} · ${playbackStatus === 'running' ? '재생 중' : '일시정지'}`}
        isPlaying={playbackStatus === 'running'}
        onOpen={() => navigate({ activeView: 'home', viewMode: 'player', immersive: false })}
        onToggle={playbackStatus === 'running' ? pauseSession : playSession}
        onStop={() => stopSession({ reflect: true, goHome: true })}
      />
    )
    : natureStatus === 'running' && activeView !== 'nature'
      ? (
        <NowPlayingBar
          tone="nature"
          title={NATURE_MIXES.find((mix) => mix.id === natureMixId)?.name ?? '자연의 소리'}
          subtitle={natureTimerMin == null ? '∞ 계속 재생' : `${Math.floor(natureTimeLeft / 60)}:${String(natureTimeLeft % 60).padStart(2, '0')}`}
          isPlaying
          onOpen={() => navigate({ activeView: 'nature', viewMode: 'list', immersive: false })}
          onToggle={() => stopNature()}
          onStop={() => stopNature()}
        />
      )
      : null;

  if (openingRoute && viewMode === 'list' && activeView === 'home' && !selectionError) {
    if (openingRoute.kind === 'play') return <WorldOpening id={openingRoute.sessionId} />;
    if (openingRoute.view === 'nature') return <WorldOpening id={`nature:${natureSceneId}`} />;
  }

  return (
    <>
      <AppShell
        activeView={activeView}
        dailyMinutes={dailyMinutes}
        dailyGoalMinutes={settings.dailyGoalMinutes}
        darkMode={settings.darkMode}
        focusMode={viewMode === 'player'}
        pageMeta={viewMode === 'config'
          ? { eyebrow: 'SESSION STUDIO', title: selectedPreset?.name.replace(/\s*\([^)]*\)/, '') ?? '세션 설정' }
          : viewMode === 'feedback'
            ? { eyebrow: 'SESSION COMPLETE', title: '세션 회고' }
            : undefined}
        onNavigate={handleNavigate}
        onToggleTheme={() => setSettings((current) => ({ ...current, darkMode: !current.darkMode }))}
      >
        {(selectionPending || selectionError) && <p role={selectionError ? 'alert' : 'status'} className="pointer-events-none fixed inset-x-4 top-3 z-[210] mx-auto w-fit rounded-full bg-slate-900/95 px-4 py-2 text-sm text-white shadow-lg">
          {selectionError ? '공간 설정을 불러오지 못했어요. 다시 선택해 주세요.' : '공간을 준비하고 있어요'}
        </p>}
        {activeView === 'nature' && viewMode === 'list' && linkedPlaybackHint && <p role={linkedPlaybackHint === 'starting' ? 'status' : 'alert'} className="mx-4 rounded-xl bg-white/90 px-4 py-2 text-sm text-slate-700 dark:bg-slate-900 dark:text-slate-200">
          {linkedPlaybackHint === 'starting' ? '소리를 준비하고 있어요' : '소리를 시작하지 못했어요. 재생 버튼을 다시 눌러 주세요.'}
        </p>}
        {viewMode === 'list' && activeView === 'home' && (
          <HomeDashboard
            logs={logs}
            dailyGoalMinutes={settings.dailyGoalMinutes}
            lastSession={lastSessionSummary}
            savedRoutines={userPresets.map((preset) => ({
              id: preset.id,
              name: preset.name,
              durationMinutes: preset.durationMinutes,
              layerCount: preset.layers.length,
              waveLabel: preset.brainwaveEnabled ? getBrainWaveLabel(preset.brainWaveType).split(' ')[0] : '자연음',
            }))}
            favoriteIds={favoriteSet}
            onResumeLast={resumeLastSession}
            onCreateCustom={() => configurePreset({
              id: 'custom', name: '나만의 사운드', description: '시간·뇌파·사운드를 한 화면에서 직접 조합합니다.',
              defaultDurationMinutes: 30, brainWaveType: 'alpha', defaultBackgroundSound: 'rain',
            })}
            onOpenPreset={configurePreset}
            onQuickStartPreset={quickStartPreset}
            onOpenAmbience={loadAmbience}
            onQuickStartAmbience={quickStartAmbience}
            onOpenNatureMix={loadNatureMix}
            onOpenNatureStudio={(mix) => {
              selectNatureMix(mix);
              setNatureLaunchMode('studio');
              navigate({ activeView: 'nature', viewMode: 'list', immersive: false });
            }}
            onQuickStartNature={quickStartNature}
            onOpenSaved={(id) => { const preset = userPresets.find((item) => item.id === id); if (preset) loadUserPreset(preset); }}
            onDeleteSaved={(id) => {
              const preset = userPresets.find((item) => item.id === id);
              if (!preset || !window.confirm(`“${preset.name}” 루틴을 삭제할까요?`)) return;
              persistPresets(userPresets.filter((item) => item.id !== id));
            }}
            onToggleFavorite={(id) => setFavoriteIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])}
          />
        )}

        {viewMode === 'list' && activeView === 'library' && (
          <Suspense fallback={<LoadingPanel />}>
            <RoutineLibrary
              savedRoutines={userPresets.map((preset) => ({
                id: preset.id,
                name: preset.name,
                durationMinutes: preset.durationMinutes,
                layerCount: preset.layers.length,
                waveLabel: preset.brainwaveEnabled ? getBrainWaveLabel(preset.brainWaveType).split(' ')[0] : '자연음',
              }))}
              favoriteIds={favoriteSet}
              onCreateCustom={() => configurePreset({
                id: 'custom', name: '나만의 세션', description: '시간·뇌파·사운드를 직접 조합합니다.',
                defaultDurationMinutes: 30, brainWaveType: 'alpha', defaultBackgroundSound: 'rain',
              })}
              onOpenPreset={configurePreset}
              onQuickStartPreset={quickStartPreset}
              onOpenAmbience={loadAmbience}
              onQuickStartAmbience={quickStartAmbience}
              onOpenSaved={(id) => { const preset = userPresets.find((item) => item.id === id); if (preset) loadUserPreset(preset); }}
            onDeleteSaved={(id) => {
              const preset = userPresets.find((item) => item.id === id);
              if (!preset || !window.confirm(`“${preset.name}” 루틴을 삭제할까요?`)) return;
              persistPresets(userPresets.filter((item) => item.id !== id));
            }}
              onToggleFavorite={(id) => setFavoriteIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])}
            />
          </Suspense>
        )}

        {viewMode === 'list' && activeView === 'guide' && (
          <Suspense fallback={<LoadingPanel />}>
            <BrainwaveGuidePage
              wave={currentBrainWave}
              onWaveChange={handleLiveWaveChange}
              onCreateSound={() => configurePreset({
                id: 'custom', name: '나만의 사운드', description: '시간·뇌파·사운드를 한 화면에서 직접 조합합니다.',
                defaultDurationMinutes: 30, brainWaveType: currentBrainWave, defaultBackgroundSound: 'rain',
              })}
            />
          </Suspense>
        )}

        {viewMode === 'config' && selectedPreset && (
          <Suspense fallback={<LoadingPanel />}>
            <SessionSetup
              preset={selectedPreset}
              durationMinutes={Math.max(1, Math.round(timeLeft / 60))}
              brainWave={currentBrainWave}
              brainwaveEnabled={brainwaveEnabled}
              toneMode={toneMode}
              layers={activeLayers}
              volumes={volumes}
              sleepMode={sleepMode}
              moodBefore={moodBefore}
              intention={intention}
              onBack={() => navigateBack({ activeView, viewMode: 'list', immersive: false })}
              onStart={startSession}
              onDurationChange={handleTimeChange}
              onWaveChange={handleLiveWaveChange}
              onToggleBrainwave={() => { invalidateSceneState(); setBrainwaveEnabled(value => !value); }}
              onToneModeChange={handleToneModeChange}
              onToggleLayer={toggleLayer}
              onLayerVolume={setLayerVolume}
              onBalanceLayers={balanceLayers}
              onMixChange={changeMixVolumes}
              onToggleSleepMode={() => { invalidateSceneState(); setSleepMode(value => !value); }}
              onMoodBeforeChange={value => { invalidateSceneState(); setMoodBefore(value); }}
              onIntentionChange={value => { invalidateSceneState(); setIntention(value); }}
              onSave={() => { setPresetNameDraft(selectedPreset.name.replace(/\s*\([^)]*\)/, '')); setSaveOpen(true); }}
            />
          </Suspense>
        )}

        {viewMode === 'player' && selectedPreset && (
          <Suspense fallback={<WorldOpening id={sessionWorldId} />}>
            <Player
              playbackHint={linkedPlaybackHint}
              playbackStates={soundPlayback}
              onRetrySound={(type) => engine.retrySound(type)}
              shareUrl={appRouteHash({ kind: 'play', sessionId: selectedPreset.id }) ? sessionShareUrl(window.location.href, selectedPreset.id) : undefined}
              subscribeEvents={subscribeNatureEvents}
              onWorldInteraction={sceneAudio.onPlayerInteraction}
              sessionName={selectedPreset.name.replace(/\s*\([^)]*\)/, '')}
              intention={intention}
              timeLeft={timeLeft}
              totalSeconds={sessionTotalSeconds}
              isPlaying={playbackStatus === 'running'}
              onPlay={playSession}
              onPause={pauseSession}
              onStop={() => stopSession({ reflect: true, goHome: true })}
              onMinimize={() => navigateBack({ activeView: 'home', viewMode: 'list', immersive: false })}
              onTimeChange={handleTimeChange}
              currentBrainWave={currentBrainWave}
              onWaveChange={handleLiveWaveChange}
              activeLayers={activeLayers}
              onToggleLayer={toggleLayer}
              onLayerVolume={setLayerVolume}
              onBalanceLayers={balanceLayers}
              volumes={volumes}
              onMixChange={changeMixVolumes}
              brainwaveEnabled={brainwaveEnabled}
              onToggleBrainwave={() => { invalidateSceneState(); setBrainwaveEnabled(value => !value); }}
              toneMode={toneMode}
              onToneModeChange={handleToneModeChange}
              visualMode={visualMode}
              onVisualModeChange={changeVisualMode}
              getAnalyser={() => engine.getAnalyser()}
              onImmersive={() => navigate({ activeView: 'home', viewMode: 'player', immersive: true })}
              backgroundVariant={sessionBackgroundVariant}
              worldId={sessionWorldId}
              sceneCovered={immersive}
            />
          </Suspense>
        )}

        {viewMode === 'feedback' && (
          <Suspense fallback={<LoadingPanel />}>
            <SessionReflection
              moodBefore={moodBefore}
              durationMinutes={Math.max(1, Math.round(playedMsRef.current / 60000))}
              onSave={(mood, note) => { saveSessionLog(mood, note); navigate({ activeView: 'insights', viewMode: 'list', immersive: false }, 'replace'); }}
              onSkip={() => { saveSessionLog(moodBefore ?? 3); navigate({ activeView: 'home', viewMode: 'list', immersive: false }, 'replace'); }}
            />
          </Suspense>
        )}

        {viewMode === 'list' && activeView === 'nature' && (
          <div className="nature-route">
            <Suspense fallback={<WorldOpening id={`nature:${natureSceneId}`} />}>
              <NatureMode
                key={natureLaunchMode}
                layers={natureLayers}
                isPlaying={natureStatus === 'running'}
                timerMin={natureTimerMin}
                timeLeft={natureTimeLeft}
                volume={natureVol}
                sceneId={natureSceneId}
                onSceneChange={changeNatureScene}
                onWorldInteraction={sceneAudio.onNatureInteraction}
                onPositionsChange={updateScenePositions}
                onPlay={startNature}
                onStop={() => stopNature()}
                onToggleLayer={toggleNatureLayer}
                onLayerVolume={setNatureLayerVolume}
                onToggleMute={toggleNatureMute}
                onSelectMix={selectNatureMix}
                onTimerChange={handleNatureTimer}
                onVolumeChange={changeNatureVolume}
                playbackStates={soundPlayback}
                onRetrySound={(type) => engine.retrySound(type)}
                subscribeEvents={subscribeNatureEvents}
                initialSceneOnly={natureLaunchMode === 'scene'}
              />
            </Suspense>
          </div>
        )}

        {viewMode === 'list' && activeView === 'insights' && (
          <Suspense fallback={<LoadingPanel />}><StatsDashboard logs={logs} dailyGoalMinutes={settings.dailyGoalMinutes} onStartSession={() => handleNavigate('library')} /></Suspense>
        )}

        {viewMode === 'list' && activeView === 'settings' && (
          <Suspense fallback={<LoadingPanel />}>
            <SettingsView
              darkMode={settings.darkMode}
              showSoundNotice={settings.showSoundNotice}
              reduceMotion={settings.reduceMotion}
              dailyGoalMinutes={settings.dailyGoalMinutes}
              logCount={logs.length}
              presetCount={userPresets.length}
              canInstall={!!installPrompt}
              updateStatus={appUpdateStatus}
              importMessage={importMessage}
              onToggleDarkMode={() => setSettings((current) => ({ ...current, darkMode: !current.darkMode }))}
              onToggleSoundNotice={() => setSettings((current) => ({ ...current, showSoundNotice: !current.showSoundNotice }))}
              onToggleReduceMotion={() => setSettings((current) => ({ ...current, reduceMotion: !current.reduceMotion }))}
              onDailyGoalChange={(minutes) => setSettings((current) => ({ ...current, dailyGoalMinutes: minutes }))}
              onInstall={installApp}
              onForceUpdate={() => void forceAppUpdate()}
              onExport={exportData}
              onImport={importData}
              onClearHistory={clearHistory}
              onResetPreferences={resetPreferences}
            />
          </Suspense>
        )}
      </AppShell>
      {floating}

      {appUpdateStatus === 'ready' && (
        <div className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] left-1/2 z-[140] flex w-[min(calc(100%-1.5rem),29rem)] -translate-x-1/2 items-center gap-3 rounded-2xl border border-amber-200/70 bg-[#fffaf0]/95 px-3 py-2.5 text-slate-800 shadow-[0_18px_50px_rgba(53,43,22,0.22)] backdrop-blur-xl dark:border-amber-200/15 dark:bg-[#252117]/95 dark:text-amber-50 sm:bottom-6">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-200/10 dark:text-amber-200"><RefreshCw size={16} /></span>
          <div className="min-w-0 flex-1">
            <strong className="block text-xs font-black">새 버전이 준비됐어요</strong>
            <span className="block truncate text-[10px] text-slate-500 dark:text-amber-100/55">기록은 그대로 두고 앱만 교체합니다.</span>
          </div>
          <button type="button" onClick={() => void forceAppUpdate()} className="min-h-10 shrink-0 rounded-xl bg-amber-300 px-3 text-[11px] font-black text-amber-950 transition-colors hover:bg-amber-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300">업데이트</button>
        </div>
      )}

      {immersive && viewMode === 'player' && playbackStatus !== 'idle' && (
        <Suspense fallback={null}>
          <ImmersiveMode
              subscribeEvents={subscribeNatureEvents}
            onWorldInteraction={sceneAudio.onImmersiveInteraction}
            timeLeft={timeLeft}
            isPlaying={playbackStatus === 'running'}
            sessionName={selectedPreset?.name ?? '세션'}
            color={brainwaveEnabled ? getWaveColor(currentBrainWave) : '#34d399'}
            visualMode={visualMode}
            activeLayers={activeLayers}
            getAnalyser={() => engine.getAnalyser()}
            onVisualModeChange={changeVisualMode}
            onPlay={playSession}
            onPause={pauseSession}
            onStop={() => stopSession({ reflect: true, goHome: true })}
            onExit={() => navigateBack({ activeView: 'home', viewMode: 'player', immersive: false })}
            backgroundVariant={sessionBackgroundVariant}
            worldId={sessionWorldId}
            playbackStates={soundPlayback}
            onRetrySound={(type) => engine.retrySound(type)}
          />
        </Suspense>
      )}

      {noticeOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="notice-title" onMouseDown={(event) => { if (event.target === event.currentTarget) { pendingStartRef.current = null; setNoticeOpen(false); } }}>
          <div className="bw-modal">
            <button type="button" className="modal-close" onClick={() => { pendingStartRef.current = null; setNoticeOpen(false); }} aria-label="닫기"><X size={18} /></button>
            <span className="modal-icon"><Headphones size={25} /></span>
            <p className="eyebrow">Before you begin</p>
            <h2 id="notice-title">편안한 볼륨에서<br />헤드폰으로 시작하세요.</h2>
            <p>바이노럴 리듬은 좌우 귀에 서로 다른 주파수를 전달합니다. 주변 소리가 희미하게 들릴 정도의 볼륨으로 시작하세요.</p>
            <button type="button" className="primary-button" autoFocus onClick={() => confirmHeadphoneNotice(false)}>확인하고 시작</button>
            <button type="button" className="text-button" onClick={() => confirmHeadphoneNotice(true)}>다시 보지 않고 시작</button>
          </div>
        </div>
      )}

      {saveOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="save-title" onMouseDown={(event) => { if (event.target === event.currentTarget) setSaveOpen(false); }}>
          <div className="bw-modal compact-modal">
            <button type="button" className="modal-close" onClick={() => setSaveOpen(false)} aria-label="닫기"><X size={18} /></button>
            <span className="modal-icon"><Save size={23} /></span>
            <h2 id="save-title">이 리듬을 저장할까요?</h2>
            <p>다음에는 홈에서 바로 불러올 수 있습니다.</p>
            <label className="modal-input"><span>프리셋 이름</span><input autoFocus value={presetNameDraft} maxLength={24} onChange={(event) => setPresetNameDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') saveCurrentPreset(); }} /></label>
            <button type="button" className="primary-button" onClick={saveCurrentPreset}>프리셋 저장</button>
          </div>
        </div>
      )}
    </>
  );
}
