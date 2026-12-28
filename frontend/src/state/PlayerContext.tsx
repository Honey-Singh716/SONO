import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { audioEngine } from '../audio/AudioEngine';
import { idbDelete, idbGet, idbPut, scopedKey, store } from '../lib/storage';
import { lyricsTrackPatch, requestTrackLyrics, validateTimedLyrics } from '../lyric/service';
import { resolveMediaUrl } from '../services/apiClient';
import {
  addPlaylistTracksApi,
  createPlaylistApi,
  deletePlaylistApi,
  deletePresetApi,
  deletePrivateTrackApi,
  fetchUserState,
  migrateLocalState,
  recordHistoryApi,
  removePlaylistTracksApi,
  reorderPlaylistTracksApi,
  savePresetApi,
  savePrivateLyricsApi,
  saveUserPreferences,
  syncCatalogTracksApi,
  toggleLikedTrackApi,
  updatePlaylistApi,
  updatePrivateTrackApi,
  uploadPrivateTrackApi,
} from '../services/userApi';
import type { AudioState, LyricLine, Playlist, Settings, Track, UserStateBundle, VisualPreset } from '../types';

export interface UploadProgressInfo {
  pct: number;
  loaded: number;
  total: number;
  stage: 'uploading' | 'saving';
}

export interface UploadItem {
  id?: string;
  file: File;
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  style?: Track['style'];
  /** data URL artwork (embedded tag or user-picked) */
  artwork?: string;
  lyrics?: LyricLine[];
  lyricsText?: string;
  lyricsMeta?: Track['lyricsMeta'];
  waveform?: number[];
  duration?: number;
  onProgress?: (info: UploadProgressInfo) => void;
  onSaved?: (track: Track) => void;
  onFailed?: (error: Error) => void;
}

const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac|webm)$/i;

const DEFAULT_SETTINGS: Settings = {
  lyricsOn: true,
  effectsOn: true,
  shuffle: false,
  repeat: 'off',
  volume: 0.8,
  visualStyle: 'cinematic',
  intensity: 0.7,
  particleDensity: 0.6,
  accent: '#d8a24a',
  quality: 'auto',
  showUpNext: true,
  lyricTemplate: 'wordfall',
  adaptMode: 'auto',
  adaptMax: 0.9,
  manualSpeed: 1,
  manualIntensity: 0.7,
  lyricsPrepareTimeoutMs: 1200,
};

export type LyricsPreparationPhase =
  | 'idle'
  | 'checking'
  | 'fetching'
  | 'preparing'
  | 'ready'
  | 'unavailable'
  | 'playing-without';

export interface LyricsPreparationState {
  trackId: string | null;
  phase: LyricsPreparationPhase;
}

export interface BackgroundUploadTask {
  id: string;
  title: string;
  artist: string;
  artwork?: string;
  size: number;
  status: 'queued' | 'uploading' | 'saving' | 'done' | 'error';
  pct: number;
  loaded: number;
  error?: string;
  playlistId?: string;
  localSrc: string;
  item: UploadItem;
}

interface PlayerApi {
  tracks: Track[];
  catalogTracks: Track[];
  current: Track | null;
  queue: Track[];
  queueIndex: number;
  settings: Settings;
  playlists: Playlist[];
  recentIds: string[];
  catalogFavoriteIds: string[];
  audio: AudioState;
  lyricsPreparation: LyricsPreparationState;
  uploadTasks: BackgroundUploadTask[];
  playTrack: (t: Track, queue?: Track[]) => void;
  playQueue: (tracks: Track[], index?: number) => void;
  removeFromQueue: (index: number) => void;
  reorderQueue: (from: number, to: number) => void;
  clearQueue: () => void;
  playNextTrack: (t: Track) => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  seek: (t: number) => void;
  setVolume: (v: number) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  toggleFavorite: (id: string) => void;
  toggleCatalogFavorite: (id: string) => void;
  isCatalogFavorite: (id: string) => boolean;
  updateTrack: (id: string, patch: Partial<Track>) => void;
  removeTrack: (id: string) => void;
  addUploadedTracks: (items: UploadItem[]) => Promise<Track[]>;
  startBackgroundUploads: (items: UploadItem[], options?: { playlistId?: string }) => Track[];
  retryFailedUploads: () => void;
  dismissUploadTasks: () => void;
  addPlaylist: (name: string, trackIds: string[], description?: string) => string;
  addToPlaylist: (playlistId: string, trackIds: string[]) => void;
  updatePlaylist: (playlistId: string, patch: Partial<Pick<Playlist, 'name' | 'description' | 'artwork'>>) => void;
  removePlaylistTracks: (playlistId: string, trackIds: string[]) => void;
  reorderPlaylistTrack: (playlistId: string, from: number, to: number) => void;
  togglePlaylistFavorite: (playlistId: string) => void;
  deletePlaylist: (id: string) => void;
  presets: VisualPreset[];
  savePreset: (name: string) => void;
  applyPreset: (id: string) => void;
  deletePreset: (id: string) => void;
  getTrack: (id: string) => Track | undefined;
}

const Ctx = createContext<PlayerApi | null>(null);

function initialSettings(): Settings {
  const saved = store.settings.get() as Settings & { groqKey?: string };
  delete saved.groqKey;
  return { ...DEFAULT_SETTINGS, ...saved };
}

export function usePlayer(): PlayerApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePlayer outside provider');
  return v;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [tracks, setTracks] = useState<Track[]>(() => {
    return store.tracks.get().filter((track) => !isDemoTrack(track)).map(normalizeTrackSrc);
  });
  const [catalogTracks, setCatalogTracks] = useState<Track[]>(() => store.catalogTracks.get().map(normalizeTrackSrc));
  const [playlists, setPlaylists] = useState<Playlist[]>(() => store.playlists.get());
  const [queueIds, setQueueIds] = useState<string[]>(() => store.queue.get().filter((id) => !id.startsWith('demo-')));
  const [queueIndex, setQueueIndex] = useState<number>(() =>
    Math.min(store.queueIndex.get(), Math.max(0, store.queue.get().filter((id) => !id.startsWith('demo-')).length - 1)),
  );
  const [recentIds, setRecentIds] = useState<string[]>(() => store.recent.get());
  const [catalogFavoriteIds, setCatalogFavoriteIds] = useState<string[]>(() => store.catalogFavorites.get());
  const [presets, setPresets] = useState<VisualPreset[]>(() => store.presets.get());
  const [audio, setAudio] = useState<AudioState>(audioEngine.snapshot());
  const [lyricsPreparation, setLyricsPreparation] = useState<LyricsPreparationState>({
    trackId: null,
    phase: 'idle',
  });
  const [uploadTasks, setUploadTasks] = useState<BackgroundUploadTask[]>([]);
  const uploadTasksRef = useRef<BackgroundUploadTask[]>([]);
  const activeUploadWorkersRef = useRef(0);
  const uploadHelpersRef = useRef<{
    updateTrack: (id: string, patch: Partial<Track>) => void;
    addToPlaylist: (playlistId: string, trackIds: string[]) => void;
  }>({
    updateTrack: () => {},
    addToPlaylist: () => {},
  });
  const currentIdRef = useRef<string | null>(null);
  const playbackGenerationRef = useRef(0);
  const playbackIntentRef = useRef<{
    trackId: string;
    generation: number;
    started: boolean;
    playRequested: boolean;
  } | null>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const hydratedServerRef = useRef(false);
  const syncEpoch = useRef(0);

  const registerObjectUrl = useCallback((url: string) => {
    if (url.startsWith('blob:')) objectUrlsRef.current.add(url);
    return url;
  }, []);

  const revokeTrackObjectUrls = useCallback((track: Track | undefined) => {
    if (!track) return;
    if (track.src.startsWith('blob:')) {
      URL.revokeObjectURL(track.src);
      objectUrlsRef.current.delete(track.src);
    }
    if (track.artwork?.startsWith('blob:')) {
      URL.revokeObjectURL(track.artwork);
      objectUrlsRef.current.delete(track.artwork);
    }
  }, []);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const applyServerBundle = useCallback((bundle: UserStateBundle) => {
    const likedSet = new Set(bundle.likedTrackIds);
    const serverIds = new Set(bundle.tracks.map((track) => track.id));
    const pending = store.tracks.get().filter((track) => (
      !isDemoTrack(track) && !!track.blobKey && !serverIds.has(track.id)
    )).map((track) => ({ ...normalizeTrackSrc(track), pendingUpload: true }));
    hydratedServerRef.current = true;
    setSettings({ ...DEFAULT_SETTINGS, ...bundle.settings });
    setTracks((prev) => {
      const prevById = new Map(prev.map((t) => [t.id, t]));
      const activeLocalTasks = uploadTasksRef.current.filter((task) => task.status !== 'done' && !serverIds.has(task.id));
      const mergedPending = pending.map((t) => {
        const live = prevById.get(t.id);
        return live?.src?.startsWith('blob:') ? { ...t, src: live.src, artwork: live.artwork || t.artwork } : t;
      });
      const inFlightTracks = activeLocalTasks
        .filter((task) => !mergedPending.some((t) => t.id === task.id))
        .map((task) => prevById.get(task.id))
        .filter((t): t is Track => !!t);
      return [
        ...inFlightTracks,
        ...mergedPending,
        ...bundle.tracks.map((track) => ({ ...normalizeTrackSrc(track), favorite: track.favorite || likedSet.has(track.id) })),
      ];
    });
    setCatalogTracks(bundle.catalogTracks.map((track) => ({ ...normalizeTrackSrc(track), favorite: likedSet.has(track.id) })));
    setPlaylists(bundle.playlists);
    setCatalogFavoriteIds(bundle.likedTrackIds);
    setRecentIds(bundle.recentIds);
    setPresets(bundle.presets);
    setQueueIds(bundle.queueIds);
    setQueueIndex(Math.min(bundle.queueIndex, Math.max(0, bundle.queueIds.length - 1)));
    if (pending.length) {
      void Promise.all(pending.map(async (t) => {
        let next = t;
        if (t.blobKey && (!t.src || t.src.startsWith('blob:') || t.src === '')) {
          const blob = await idbGet(t.blobKey).catch(() => undefined);
          if (blob) next = { ...next, src: registerObjectUrl(URL.createObjectURL(blob)) };
        }
        if (t.artKey && (!t.artwork || t.artwork.startsWith('blob:') || t.artwork === '')) {
          const blob = await idbGet(t.artKey).catch(() => undefined);
          if (blob) next = { ...next, artwork: registerObjectUrl(URL.createObjectURL(blob)) };
        }
        return next;
      })).then((hydratedPending) => {
        const byId = new Map(hydratedPending.map((item) => [item.id, item]));
        setTracks((prev) => prev.map((item) => byId.get(item.id) ?? item));
      });
    }
  }, [registerObjectUrl]);

  const refreshServerState = useCallback(async () => {
    const epoch = ++syncEpoch.current;
    const bundle = await fetchUserState();
    if (epoch !== syncEpoch.current) return;
    applyServerBundle(bundle);
  }, [applyServerBundle]);

  // Load private user state from backend DB + migrate legacy browser state if present
  useEffect(() => {
    let cancelled = false;
    const epoch = ++syncEpoch.current;
    (async () => {
      try {
        let bundle = await fetchUserState();
        if (cancelled || epoch !== syncEpoch.current) return;

        const localTracks = store.tracks.get().filter((track) => !isDemoTrack(track));
        const serverTrackIds = new Set(bundle.tracks.map((t) => t.id));
        const deadTrackIds = new Set<string>();
        for (const lt of localTracks) {
          if (serverTrackIds.has(lt.id) || !lt.blobKey) continue;
          try {
            const audioBlob = await idbGet(lt.blobKey);
            if (cancelled || epoch !== syncEpoch.current) continue;
            if (!audioBlob) {
              // Blob was already migrated (and deleted locally) but the server
              // lost the track — e.g. after an account reset. The audio is
              // unrecoverable, so drop the ghost entry instead of showing a
              // track that can never play.
              deadTrackIds.add(lt.id);
              continue;
            }
            let artDataUrl: string | undefined;
            if (lt.artKey) {
              const artBlob = await idbGet(lt.artKey);
              if (artBlob) artDataUrl = await blobToDataUrl(artBlob);
            }
            await uploadPrivateTrackApi({
              id: lt.id,
              title: lt.title,
              artist: lt.artist,
              album: lt.album,
              year: lt.year,
              duration: lt.duration,
              waveform: lt.waveform,
              style: lt.style,
              favorite: lt.favorite,
              lyrics: lt.lyrics,
              lyricsText: lt.lyricsText,
              lyricsStatus: lt.lyricsStatus,
              lyricsMeta: lt.lyricsMeta,
              lyricsOffset: lt.lyricsOffset,
              createdAt: lt.createdAt,
            }, audioBlob, artDataUrl);
            await idbDelete(lt.blobKey);
            if (lt.artKey) await idbDelete(lt.artKey);
            serverTrackIds.add(lt.id);
          } catch {
            // Keep the local blob. The next visit retries this id.
          }
        }
        if (deadTrackIds.size) {
          store.tracks.set(store.tracks.get().filter((t) => !deadTrackIds.has(t.id)));
        }

        const metaKey = scopedKey('sw:migratedMetaV1');
        if (localStorage.getItem(metaKey) !== '1') {
          const localPlaylists = store.playlists.get();
          const localCatalog = store.catalogTracks.get();
          const localFavs = store.catalogFavorites.get();
          const localRecent = store.recent.get();
          const localPresets = store.presets.get();
          const localSettings = store.settings.get();
          const localQueue = store.queue.get().filter((id) => !id.startsWith('demo-'));
          const localQueueIdx = store.queueIndex.get();
          if (
            localPlaylists.length || localCatalog.length || localFavs.length
            || localRecent.length || localPresets.length || Object.keys(localSettings).length
          ) {
            bundle = await migrateLocalState({
              settings: localSettings,
              playlists: localPlaylists,
              catalogTracks: localCatalog,
              likedTrackIds: [
                ...localFavs,
                ...localTracks.filter((t) => t.favorite).map((t) => t.id),
              ],
              recentIds: localRecent,
              presets: localPresets,
              queueIds: localQueue,
              queueIndex: localQueueIdx,
            });
          } else {
            bundle = await fetchUserState();
          }
          if (!cancelled && epoch === syncEpoch.current) {
            try { localStorage.setItem(metaKey, '1'); } catch { /* ignore */ }
          }
        } else {
          bundle = await fetchUserState();
        }

        if (cancelled || epoch !== syncEpoch.current) return;
        applyServerBundle(bundle);
      } catch {
        // Fallback to local IndexedDB hydration if API is temporarily unreachable
        const localTracks = store.tracks.get().filter((track) => !isDemoTrack(track));
        const hydrated = await Promise.all(
          localTracks.map(async (t) => {
            let next = t;
            if (t.blobKey && (!t.src || t.src.startsWith('blob:') || t.src === '')) {
              const blob = await idbGet(t.blobKey);
              if (blob && !cancelled) next = { ...next, src: registerObjectUrl(URL.createObjectURL(blob)) };
            }
            if (t.artKey && (!t.artwork || t.artwork.startsWith('blob:'))) {
              const blob = await idbGet(t.artKey);
              if (blob && !cancelled) next = { ...next, artwork: registerObjectUrl(URL.createObjectURL(blob)) };
            }
            return next;
          }),
        );
        if (!cancelled) {
          hydratedServerRef.current = true;
          setTracks(hydrated);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyServerBundle, registerObjectUrl]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !hydratedServerRef.current) return;
      void refreshServerState().catch(() => { /* keep the last confirmed state */ });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshServerState]);

  useEffect(() => audioEngine.subscribe(setAudio), []);

  useEffect(() => {
    store.settings.set(settings);
    if (!hydratedServerRef.current) return;
    const timer = window.setTimeout(() => {
      void saveUserPreferences({ settings }).catch(() => { /* retry on next change */ });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [settings]);

  useEffect(
    () =>
      store.tracks.set(
        tracks.map((t) =>
          t.blobKey || t.artKey
            ? {
                ...t,
                src: t.blobKey ? '' : t.src,
                artwork: t.artKey || t.artwork?.startsWith('blob:') ? '' : t.artwork,
              }
            : t,
        ),
      ),
    [tracks],
  );
  useEffect(() => store.playlists.set(playlists), [playlists]);
  useEffect(() => store.catalogTracks.set(catalogTracks), [catalogTracks]);
  useEffect(() => {
    const savedQueue = queueIds.filter((id) =>
      tracks.some((track) => track.id === id) || catalogTracks.some((track) => track.id === id),
    );
    const boundedIndex = Math.min(queueIndex, Math.max(0, savedQueue.length - 1));
    store.queue.set(savedQueue);
    store.queueIndex.set(boundedIndex);
    if (!hydratedServerRef.current) return;
    const timer = window.setTimeout(() => {
      void saveUserPreferences({ queueIds: savedQueue, queueIndex: boundedIndex }).catch(() => { /* optional */ });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [queueIds, queueIndex, tracks, catalogTracks]);

  useEffect(() => store.recent.set(recentIds), [recentIds]);
  useEffect(() => store.catalogFavorites.set(catalogFavoriteIds), [catalogFavoriteIds]);
  useEffect(() => store.presets.set(presets), [presets]);

  useEffect(() => {
    audioEngine.setVolume(settings.volume);
    audioEngine.setAdapt({
      mode: settings.adaptMode,
      max: settings.adaptMax,
      manualSpeed: settings.manualSpeed,
      manualIntensity: settings.manualIntensity,
    });
  }, [settings.volume, settings.adaptMode, settings.adaptMax, settings.manualSpeed, settings.manualIntensity]);

  const queue = useMemo(
    () => queueIds
      .map((id) => tracks.find((t) => t.id === id) ?? catalogTracks.find((t) => t.id === id))
      .filter(Boolean) as Track[],
    [queueIds, tracks, catalogTracks],
  );
  const current = queue[queueIndex] ?? null;

  useEffect(() => {
    currentIdRef.current = current?.id ?? null;
  }, [current?.id]);

  // keep the audio element pointed at the current track (paused until play)
  useEffect(() => {
    if (!current) return;
    const playableSrc = current.src?.startsWith('/api/') ? resolveMediaUrl(current.src) : current.src;
    if (!playableSrc) return;
    if (!audioEngine.isCurrentSrc(playableSrc)) {
      audioEngine.setSrc(playableSrc);
    } else {
      audioEngine.warmSrc(playableSrc);
    }
  }, [current]);

  const loadAndPlay = useCallback(
    (t: Track) => {
      audioEngine.unlock();
      const targetSrc = t.src?.startsWith('/api/') ? resolveMediaUrl(t.src) : t.src;
      if (targetSrc) {
        if (!audioEngine.isCurrentSrc(targetSrc)) audioEngine.setSrc(targetSrc);
        audioEngine.play();
      } else if (t.blobKey) {
        void idbGet(t.blobKey).then((blob) => {
          if (!blob) return;
          const url = registerObjectUrl(URL.createObjectURL(blob));
          setTracks((prev) => prev.map((item) => (item.id === t.id ? { ...item, src: url } : item)));
          audioEngine.setSrc(url);
          audioEngine.play();
        });
      }
      setRecentIds((prev) => [t.id, ...prev.filter((x) => x !== t.id)].slice(0, 30));
      void recordHistoryApi(t.id).catch(() => { /* non-blocking */ });
    },
    [registerObjectUrl],
  );

  const updateTrack = useCallback((id: string, patch: Partial<Track>) => {
    setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    setCatalogTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));

    const local = store.tracks.get().find((track) => track.id === id);
    const inFlightUpload = uploadTasksRef.current.some((task) => task.id === id && task.status !== 'done');
    if (!isCatalogTrack(id) && !local?.pendingUpload && !local?.blobKey && !inFlightUpload) {
      const isTransientSearching = Object.keys(patch).length === 1 && patch.lyricsStatus === 'searching';
      if (!isTransientSearching) {
        void updatePrivateTrackApi(id, patch).then(({ track: saved }) => {
          setTracks((prev) => prev.map((track) => (track.id === id ? { ...track, ...saved } : track)));
        }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
      }
    } else {
      if (patch.lyrics?.length) {
        void savePrivateLyricsApi(id, {
          source: (patch.lyricsMeta?.source === 'lrc' || patch.lyricsMeta?.source === 'embedded')
            ? patch.lyricsMeta.source
            : 'manual',
          status: patch.lyricsMeta?.status ?? 'ready',
          language: patch.lyricsMeta?.language ?? null,
          confidence: patch.lyricsMeta?.confidence ?? null,
          lines: patch.lyrics,
        }).catch(() => { /* non-blocking */ });
      }
      setCatalogTracks((prev) => {
        const updated = prev.find((t) => t.id === id);
        if (updated) void syncCatalogTracksApi([updated]).catch(() => { /* non-blocking */ });
        return prev;
      });
    }
  }, [refreshServerState]);

  const rememberCatalogTracks = useCallback((list: Track[]) => {
    const incoming = list.filter((track) => isCatalogTrack(track.id));
    if (!incoming.length) return;
    const synced: Track[] = [];
    setCatalogTracks((previous) => {
      const byId = new Map(previous.map((track) => [track.id, track]));
      for (const track of incoming) {
        const existing = byId.get(track.id);
        const merged = {
          ...mergeCachedLyrics(track, existing),
          favorite: catalogFavoriteIds.includes(track.id),
        };
        byId.set(track.id, merged);
        synced.push(merged);
      }
      return [...byId.values()];
    });
    if (synced.length) {
      void syncCatalogTracksApi(synced.slice(0, 50)).catch(() => { /* non-blocking */ });
    }
  }, [catalogFavoriteIds]);

  const prepareAndPlay = useCallback((track: Track) => {
    const intent = {
      trackId: track.id,
      generation: ++playbackGenerationRef.current,
      started: false,
      playRequested: true,
    };
    playbackIntentRef.current = intent;
    // Unlock AudioContext and begin playback synchronously inside the user
    // click/tap gesture so Safari, mobile Chrome, and autoplay policies never
    // block audio behind async lyrics network requests.
    audioEngine.unlock();

    const isActive = () =>
      playbackIntentRef.current === intent
      && playbackGenerationRef.current === intent.generation
      && intent.playRequested;
    const start = (prepared: Track, phase: LyricsPreparationPhase) => {
      if (!isActive()) return;
      intent.started = true;
      setLyricsPreparation({ trackId: track.id, phase });
      loadAndPlay(prepared);
    };

    const oldEstimatedLines = track.lyricsMeta?.status === 'estimated'
      && (track.lyricsMeta.source === 'embedded' || track.lyricsMeta.source === 'provider')
      ? track.lyrics
      : undefined;
    const cachedLines = oldEstimatedLines ? [] : validateTimedLyrics(track.lyrics ?? [], track.duration ?? 0);
    if (cachedLines.length) {
      start({ ...track, lyrics: cachedLines }, 'ready');
      return;
    }

    const cachedText = track.lyricsText?.trim()
      || oldEstimatedLines?.map((line) => line.text).join('\n')
      || '';
    if (cachedText) {
      const prepared = {
        ...track,
        lyrics: undefined,
        lyricsText: cachedText,
        lyricsMeta: oldEstimatedLines
          ? { source: track.lyricsMeta?.source ?? 'embedded', status: 'unverified' as const }
          : track.lyricsMeta,
      };
      updateTrack(track.id, {
        lyrics: undefined,
        lyricsText: cachedText,
        ...(prepared.lyricsMeta ? { lyricsMeta: prepared.lyricsMeta } : {}),
      });
      start(prepared, 'ready');
      return;
    }

    if (track.pendingUpload && !isCatalogTrack(track.id)) {
      start(track, 'playing-without');
      return;
    }

    updateTrack(track.id, { lyricsStatus: 'searching' });
    start(track, 'fetching');
    void requestTrackLyrics(track).then((result) => {
      if (playbackGenerationRef.current !== intent.generation) return;
      if (!result) {
        updateTrack(track.id, { lyricsStatus: 'unavailable' });
        setLyricsPreparation({ trackId: track.id, phase: 'unavailable' });
        return;
      }
      const patch = lyricsTrackPatch(result);
      updateTrack(track.id, patch);
      setLyricsPreparation({ trackId: track.id, phase: 'ready' });
    }).catch(() => {
      if (playbackGenerationRef.current !== intent.generation) return;
      updateTrack(track.id, { lyricsStatus: 'unavailable' });
      setLyricsPreparation({ trackId: track.id, phase: 'unavailable' });
    });
  }, [loadAndPlay, updateTrack]);

  const playTrack = useCallback(
    (t: Track, q?: Track[]) => {
      const list = q ?? queue;
      const cached = tracks.find((item) => item.id === t.id)
        ?? catalogTracks.find((item) => item.id === t.id);
      const selected = mergeCachedLyrics(t, cached);
      const incoming = list.some((item) => item.id === t.id)
        ? list.map((item) => item.id === t.id ? selected : item)
        : [...list, selected];
      rememberCatalogTracks(incoming);
      const idx = list.findIndex((x) => x.id === t.id);
      if (idx >= 0) {
        setQueueIds(list.map((x) => x.id));
        setQueueIndex(idx);
      } else {
        setQueueIds([t.id, ...queueIds.filter((id) => id !== t.id)]);
        setQueueIndex(0);
      }
      prepareAndPlay(selected);
    },
    [tracks, catalogTracks, queue, queueIds, prepareAndPlay, rememberCatalogTracks],
  );

  const playQueue = useCallback(
    (list: Track[], index = 0) => {
      const playable = list.filter(Boolean);
      if (!playable.length) return;
      const selectedIndex = Math.max(0, Math.min(index, playable.length - 1));
      const selectedTrack = playable[selectedIndex];
      const cached = tracks.find((item) => item.id === selectedTrack.id)
        ?? catalogTracks.find((item) => item.id === selectedTrack.id);
      const selected = mergeCachedLyrics(selectedTrack, cached);
      rememberCatalogTracks(playable.map((track, i) => i === selectedIndex ? selected : track));
      setQueueIds(playable.map((t) => t.id));
      setQueueIndex(selectedIndex);
      prepareAndPlay(selected);
    },
    [tracks, catalogTracks, prepareAndPlay, rememberCatalogTracks],
  );

  const next = useCallback(() => {
    if (!queue.length) return;
    let idx: number;
    if (settings.shuffle && queue.length > 1) {
      idx = queueIndex;
      while (idx === queueIndex) idx = Math.floor(Math.random() * queue.length);
    } else {
      idx = queueIndex + 1;
      if (idx >= queue.length) {
        if (settings.repeat === 'all') idx = 0;
        else {
          audioEngine.pause();
          return;
        }
      }
    }
    setQueueIndex(idx);
    prepareAndPlay(queue[idx]);
  }, [queue, queueIndex, settings.repeat, settings.shuffle, prepareAndPlay]);

  const removeFromQueue = useCallback((index: number) => {
    setQueueIds((ids) => {
      if (index < 0 || index >= ids.length) return ids;
      const nextIds = ids.filter((_, i) => i !== index);
      setQueueIndex((qi) => {
        if (index < qi) return qi - 1;
        if (index === qi) return Math.min(qi, Math.max(0, nextIds.length - 1));
        return qi;
      });
      return nextIds;
    });
  }, []);

  const reorderQueue = useCallback((from: number, to: number) => {
    setQueueIds((ids) => {
      if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) return ids;
      const next = [...ids];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      setQueueIndex((index) => {
        if (from === index) return to;
        if (from < index && to >= index) return index - 1;
        if (from > index && to <= index) return index + 1;
        return index;
      });
      return next;
    });
  }, []);

  const clearQueue = useCallback(() => {
    if (!current) return;
    setQueueIds([current.id]);
    setQueueIndex(0);
  }, [current]);

  const playNextTrack = useCallback(
    (t: Track) => {
      rememberCatalogTracks([t]);
      setQueueIds((ids) => {
        const at = Math.min(queueIndex + 1, ids.length);
        const nextIds = [...ids];
        nextIds.splice(at, 0, t.id);
        return nextIds;
      });
    },
    [queueIndex, rememberCatalogTracks],
  );

  const prev = useCallback(() => {
    if (!queue.length) return;
    if (audioEngine.snapshot().time > 3) {
      audioEngine.seek(0);
      return;
    }

    const idx = (queueIndex - 1 + queue.length) % queue.length;
    setQueueIndex(idx);
    prepareAndPlay(queue[idx]);
  }, [queue, queueIndex, prepareAndPlay]);

  const toggle = useCallback(() => {
    if (!current) return;
    if (!audioEngine.element.paused) {
      audioEngine.pause();
      return;
    }

    const intent = playbackIntentRef.current;
    if (intent?.trackId === current.id && intent.started) {
      audioEngine.play();
      return;
    }
    if (intent?.trackId === current.id && intent.playRequested) {
      intent.playRequested = false;
      playbackGenerationRef.current += 1;
      playbackIntentRef.current = null;
      setLyricsPreparation({ trackId: current.id, phase: 'idle' });
      audioEngine.pause();
      return;
    }
    prepareAndPlay(current);
  }, [current, prepareAndPlay]);

  useEffect(() => {
    const el = audioEngine.element;
    const onEnded = () => {
      if (settings.repeat === 'one') {
        audioEngine.seek(0);
        audioEngine.play();
        return;
      }
      next();
    };
    el.addEventListener('ended', onEnded);
    return () => el.removeEventListener('ended', onEnded);
  }, [next, settings.repeat, queueIndex]);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => ({ ...s, ...patch }));
  }, []);

  const toggleFavorite = useCallback((id: string) => {
    let nextLiked = false;
    setTracks((prev) => prev.map((t) => {
      if (t.id !== id) return t;
      nextLiked = !t.favorite;
      return { ...t, favorite: nextLiked };
    }));
    if (isCatalogTrack(id)) {
      const willLike = !catalogFavoriteIds.includes(id);
      nextLiked = willLike;
      setCatalogFavoriteIds((prev) => willLike ? [...prev, id] : prev.filter((favoriteId) => favoriteId !== id));
      setCatalogTracks((prev) => prev.map((track) => (
        track.id === id ? { ...track, favorite: willLike } : track
      )));
    }
    const epoch = syncEpoch.current;
    void toggleLikedTrackApi(id, nextLiked).then((res) => {
      if (epoch !== syncEpoch.current) return;
      setCatalogFavoriteIds(res.trackIds);
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [catalogFavoriteIds, refreshServerState]);

  const toggleCatalogFavorite = useCallback((id: string) => {
    const willLike = !catalogFavoriteIds.includes(id);
    setCatalogFavoriteIds((prev) => willLike ? [...prev, id] : prev.filter((favoriteId) => favoriteId !== id));
    setCatalogTracks((prev) => prev.map((track) => (
      track.id === id ? { ...track, favorite: willLike } : track
    )));
    const epoch = syncEpoch.current;
    void toggleLikedTrackApi(id, willLike).then((res) => {
      if (epoch !== syncEpoch.current) return;
      setCatalogFavoriteIds(res.trackIds);
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [catalogFavoriteIds, refreshServerState]);

  const isCatalogFavorite = useCallback(
    (id: string) => catalogFavoriteIds.includes(id),
    [catalogFavoriteIds],
  );

  const removeTrack = useCallback(
    (id: string) => {
      const target = tracks.find((t) => t.id === id);
      if (target) revokeTrackObjectUrls(target);
      setTracks((prev) => prev.filter((t) => t.id !== id));
      setPlaylists((prev) => prev.map((p) => (
        p.trackIds.includes(id) ? { ...p, trackIds: p.trackIds.filter((tid) => tid !== id) } : p
      )));
      setQueueIds((prev) => {
        const nextIds = prev.filter((x) => x !== id);
        setQueueIndex((qi) => Math.max(0, Math.min(qi, nextIds.length - 1)));
        return nextIds;
      });
      if (currentIdRef.current === id) {
        playbackGenerationRef.current += 1;
        playbackIntentRef.current = null;
        setLyricsPreparation({ trackId: id, phase: 'idle' });
        audioEngine.pause();
      }
      void deletePrivateTrackApi(id).then(() => {
        if (target?.blobKey) void idbDelete(target.blobKey).catch(() => { /* ignore */ });
        if (target?.artKey) void idbDelete(target.artKey).catch(() => { /* ignore */ });
      }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
    },
    [tracks, refreshServerState, revokeTrackObjectUrls],
  );

    const updateTask = (taskId: string, patch: Partial<BackgroundUploadTask>) => {
      const next = uploadTasksRef.current.map((t) => (t.id === taskId ? { ...t, ...patch } : t));
      uploadTasksRef.current = next;
      setUploadTasks(next);
    };

    const runBackgroundTask = async (task: BackgroundUploadTask) => {
      const item = task.item;
      const f = item.file;
      const blobKey = `blob:${task.id}`;
      const lyricsStatus: Track['lyricsStatus'] = item.lyrics?.length
        ? item.lyricsMeta?.source === 'lrc' ? 'lrc'
        : item.lyricsMeta?.source === 'embedded' ? 'embedded'
        : item.lyricsMeta?.source === 'provider' ? 'provider'
        : 'lrc'
        : item.lyricsText?.trim() ? 'embedded' : 'none';

      updateTask(task.id, { status: 'uploading', pct: Math.max(2, task.pct), error: undefined });
      try {
        const uploaded = await uploadPrivateTrackApi({
          id: task.id,
          title: task.title,
          artist: task.artist,
          album: item.album?.trim() || undefined,
          year: item.year?.trim() || undefined,
          duration: item.duration,
          waveform: item.waveform?.length ? item.waveform : undefined,
          style: item.style ?? 'cinematic',
          lyrics: item.lyrics?.length ? item.lyrics : undefined,
          lyricsText: item.lyricsText?.trim() || undefined,
          lyricsStatus,
          lyricsMeta: item.lyricsMeta,
          createdAt: Date.now(),
        }, f, item.artwork, (progress) => {
          updateTask(task.id, {
            status: progress.stage,
            pct: progress.pct,
            loaded: progress.loaded,
          });
          item.onProgress?.(progress);
        });

        audioEngine.promoteSrc(task.localSrc, uploaded.src);
        setTracks((prev) => prev.map((t) => (
          t.id === task.id
            ? {
                ...uploaded,
                style: item.style ?? uploaded.style,
                lyrics: t.lyrics?.length ? t.lyrics : uploaded.lyrics,
                lyricsText: t.lyricsText ?? uploaded.lyricsText,
                lyricsStatus: t.lyrics?.length ? t.lyricsStatus : uploaded.lyricsStatus,
                lyricsMeta: t.lyrics?.length ? t.lyricsMeta : uploaded.lyricsMeta,
                pendingUpload: undefined,
                blobKey: undefined,
                artKey: undefined,
              }
            : t
        )));
        void idbDelete(blobKey).catch(() => { /* ignore */ });
        void idbDelete(`art:${task.id}`).catch(() => { /* ignore */ });

        if (task.playlistId) {
          uploadHelpersRef.current.addToPlaylist(task.playlistId, [uploaded.id]);
        }
        if (!uploaded.lyrics?.length && !uploaded.lyricsText?.trim()) {
          void requestTrackLyrics(uploaded).then((res) => {
            uploadHelpersRef.current.updateTrack(uploaded.id, res ? lyricsTrackPatch(res) : { lyricsStatus: 'unavailable' });
          }).catch(() => { /* optional */ });
        }
        updateTask(task.id, { status: 'done', pct: 100, loaded: task.size, error: undefined });
        item.onSaved?.(uploaded);
      } catch (error) {
        const err = error instanceof Error ? error : new Error('Upload failed');
        updateTask(task.id, { status: 'error', pct: 0, error: err.message });
        item.onFailed?.(err);
      }
    };

    const pumpBackgroundQueue = () => {
      const MAX_WORKERS = 2;
      while (activeUploadWorkersRef.current < MAX_WORKERS) {
        const nextTask = uploadTasksRef.current.find((t) => t.status === 'queued');
        if (!nextTask) break;
        activeUploadWorkersRef.current += 1;
        void runBackgroundTask(nextTask).finally(() => {
          activeUploadWorkersRef.current = Math.max(0, activeUploadWorkersRef.current - 1);
          pumpBackgroundQueue();
        });
      }
    };

    const startBackgroundUploads = useCallback((items: UploadItem[], options?: { playlistId?: string }): Track[] => {
      const valid = items.filter((item) => {
        const f = item.file;
        const isAudio = /audio\//.test(f.type) || AUDIO_EXT.test(f.name);
        return isAudio && f.size > 0 && f.size <= MAX_UPLOAD_BYTES;
      });
      if (!valid.length) return [];

      const createdTracks: Track[] = [];
      const newTasks: BackgroundUploadTask[] = [];

      for (const item of valid) {
        const f = item.file;
        const id = item.id && /^[0-9a-f-]{8,64}$/i.test(item.id) ? item.id : crypto.randomUUID();
        const title = item.title?.trim() || f.name.replace(/\.[^.]+$/, '');
        const artist = item.artist?.trim() || 'Unknown artist';
        const album = item.album?.trim() || undefined;
        const year = item.year?.trim() || undefined;
        const style = item.style ?? 'cinematic';
        const lyricsStatus: Track['lyricsStatus'] = item.lyrics?.length
          ? item.lyricsMeta?.source === 'lrc' ? 'lrc'
          : item.lyricsMeta?.source === 'embedded' ? 'embedded'
          : item.lyricsMeta?.source === 'provider' ? 'provider'
          : 'lrc'
          : item.lyricsText?.trim() ? 'embedded' : 'none';

        const localSrc = registerObjectUrl(URL.createObjectURL(f));
        const blobKey = `blob:${id}`;
        const artKey = item.artwork ? `art:${id}` : undefined;
        void idbPut(blobKey, f).catch(() => { /* optional local cache */ });
        if (item.artwork && artKey) {
          void fetch(item.artwork)
            .then((res) => res.blob())
            .then((blob) => idbPut(artKey, blob))
            .catch(() => { /* optional */ });
        }

        createdTracks.push({
          id,
          title,
          artist,
          album,
          year,
          format: (f.name.split('.').pop() || 'audio').toLowerCase(),
          src: localSrc,
          artwork: item.artwork ?? '',
          artKey,
          duration: item.duration,
          waveform: item.waveform?.length ? item.waveform : undefined,
          lyrics: item.lyrics?.length ? item.lyrics : undefined,
          lyricsText: item.lyricsText?.trim() || undefined,
          lyricsStatus,
          lyricsMeta: item.lyricsMeta,
          style,
          source: 'upload',
          blobKey,
          pendingUpload: true,
          createdAt: Date.now(),
        });

        newTasks.push({
          id,
          title,
          artist,
          artwork: item.artwork,
          size: f.size,
          status: 'queued',
          pct: 0,
          loaded: 0,
          playlistId: options?.playlistId,
          localSrc,
          item: { ...item, id },
        });
      }

      setTracks((prev) => [
        ...createdTracks.filter((t) => !prev.some((p) => p.id === t.id)),
        ...prev,
      ]);
      setQueueIds((prev) => [
        ...createdTracks.map((t) => t.id),
        ...prev.filter((id) => !createdTracks.some((track) => track.id === id)),
      ]);

      const nextTasks = [...uploadTasksRef.current.filter((t) => t.status !== 'done'), ...newTasks];
      uploadTasksRef.current = nextTasks;
      setUploadTasks(nextTasks);
      pumpBackgroundQueue();
      return createdTracks;
    }, [registerObjectUrl]);

    const retryFailedUploads = useCallback(() => {
      const next = uploadTasksRef.current.map((t) => (
        t.status === 'error' ? { ...t, status: 'queued' as const, pct: 0, loaded: 0, error: undefined } : t
      ));
      uploadTasksRef.current = next;
      setUploadTasks(next);
      pumpBackgroundQueue();
    }, []);

    const dismissUploadTasks = useCallback(() => {
      const remaining = uploadTasksRef.current.filter((t) => t.status === 'queued' || t.status === 'uploading' || t.status === 'saving');
      uploadTasksRef.current = remaining;
      setUploadTasks(remaining);
    }, []);

    const addUploadedTracks = useCallback(async (items: UploadItem[]) => {
    const valid = items.filter((item) => {
      const f = item.file;
      const isAudio = /audio\//.test(f.type) || AUDIO_EXT.test(f.name);
      return isAudio && f.size > 0 && f.size <= MAX_UPLOAD_BYTES;
    });
    if (!valid.length) return [];

    const results = new Array<Track | null>(valid.length).fill(null);
    let rejected = 0;
    let cursor = 0;
    const concurrency = Math.min(2, valid.length);

    const worker = async () => {
      while (cursor < valid.length) {
        const index = cursor++;
        const item = valid[index];
        const f = item.file;
        const id = item.id && /^[0-9a-f-]{8,64}$/i.test(item.id) ? item.id : crypto.randomUUID();
        const title = item.title?.trim() || f.name.replace(/\.[^.]+$/, '');
        const artist = item.artist?.trim() || 'Unknown artist';
        const album = item.album?.trim() || undefined;
        const year = item.year?.trim() || undefined;
        const style = item.style ?? 'cinematic';
        const lyricsStatus: Track['lyricsStatus'] = item.lyrics?.length
          ? item.lyricsMeta?.source === 'lrc' ? 'lrc'
          : item.lyricsMeta?.source === 'embedded' ? 'embedded'
          : item.lyricsMeta?.source === 'provider' ? 'provider'
          : 'lrc'
          : item.lyricsText?.trim() ? 'embedded' : 'none';

        try {
          const uploaded = await uploadPrivateTrackApi({
            id,
            title,
            artist,
            album,
            year,
            duration: item.duration,
            waveform: item.waveform?.length ? item.waveform : undefined,
            style,
            lyrics: item.lyrics?.length ? item.lyrics : undefined,
            lyricsText: item.lyricsText?.trim() || undefined,
            lyricsStatus,
            lyricsMeta: item.lyricsMeta,
            createdAt: Date.now(),
          }, f, item.artwork, item.onProgress);
          results[index] = uploaded;
          item.onSaved?.(uploaded);
        } catch (error) {
          const err = error instanceof Error ? error : new Error('Upload failed');
          item.onFailed?.(err);
          const blobKey = `blob:${id}`;
          await idbPut(blobKey, f);
          const artDataUrl = item.artwork;
          const artKey = artDataUrl ? `art:${id}` : undefined;
          if (artDataUrl && artKey) {
            try {
              const res = await fetch(artDataUrl);
              const blob = await res.blob();
              await idbPut(artKey, blob);
            } catch {
              /* embedded artwork is optional */
            }
          }
          results[index] = {
            id,
            title,
            artist,
            album,
            year,
            format: (f.name.split('.').pop() || 'audio').toLowerCase(),
            src: registerObjectUrl(URL.createObjectURL(f)),
            artwork: artDataUrl ?? '',
            artKey,
            duration: item.duration,
            waveform: item.waveform?.length ? item.waveform : undefined,
            lyrics: item.lyrics?.length ? item.lyrics : undefined,
            lyricsText: item.lyricsText?.trim() || undefined,
            lyricsStatus,
            lyricsMeta: item.lyricsMeta,
            style,
            source: 'upload',
            blobKey,
            pendingUpload: true,
            createdAt: Date.now(),
          };
          rejected += 1;
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, worker));
    const out = results.filter((t): t is Track => t !== null);
    if (out.length) {
      setTracks((prev) => [...out.filter((t) => !prev.some((p) => p.id === t.id)), ...prev.map((p) => out.find((t) => t.id === p.id) ?? p)]);
      setQueueIds((prev) => [...out.map((t) => t.id), ...prev.filter((id) => !out.some((track) => track.id === id))]);
    }
    if (rejected) {
      throw new Error(
        rejected === 1
          ? 'That song stayed on this device and will upload when your library is reachable.'
          : `${rejected} songs stayed on this device and will upload when your library is reachable.`,
      );
    }
    return out.filter((track) => !track.pendingUpload);
  }, [registerObjectUrl]);

  const addPlaylist = useCallback((name: string, trackIds: string[], description?: string) => {
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    setPlaylists((prev) => [
      ...prev,
      { id, name, trackIds, description, createdAt },
    ]);
    const epoch = syncEpoch.current;
    void createPlaylistApi({ id, name, trackIds, description, createdAt }).then(({ playlist }) => {
      if (epoch !== syncEpoch.current) return;
      setPlaylists((prev) => prev.map((item) => (item.id === id ? playlist : item)));
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
    return id;
  }, [refreshServerState]);

  const addToPlaylist = useCallback((playlistId: string, trackIds: string[]) => {
    setPlaylists((prev) =>
      prev.map((p) =>
        p.id === playlistId
          ? { ...p, trackIds: [...p.trackIds, ...trackIds.filter((id) => !p.trackIds.includes(id))] }
          : p,
      ),
    );
    const expectedUpdatedAt = store.playlists.get().find((playlist) => playlist.id === playlistId)?.updatedAt;
    const epoch = syncEpoch.current;
    void addPlaylistTracksApi(playlistId, trackIds, expectedUpdatedAt).then(({ playlist }) => {
      if (epoch !== syncEpoch.current) return;
      setPlaylists((prev) => prev.map((item) => (item.id === playlist.id ? playlist : item)));
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [refreshServerState]);

  const updatePlaylist = useCallback((
    playlistId: string,
    patch: Partial<Pick<Playlist, 'name' | 'description' | 'artwork'>>,
  ) => {
    setPlaylists((prev) => prev.map((playlist) => (
      playlist.id === playlistId ? { ...playlist, ...patch } : playlist
    )));
    const expectedUpdatedAt = store.playlists.get().find((playlist) => playlist.id === playlistId)?.updatedAt;
    const epoch = syncEpoch.current;
    void updatePlaylistApi(playlistId, { ...patch, expectedUpdatedAt }).then(({ playlist }) => {
      if (epoch !== syncEpoch.current) return;
      setPlaylists((prev) => prev.map((item) => (item.id === playlist.id ? playlist : item)));
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [refreshServerState]);

  const removePlaylistTracks = useCallback((playlistId: string, trackIds: string[]) => {
    const removed = new Set(trackIds);
    setPlaylists((prev) => prev.map((playlist) => (
      playlist.id === playlistId
        ? { ...playlist, trackIds: playlist.trackIds.filter((id) => !removed.has(id)) }
        : playlist
    )));
    const expectedUpdatedAt = store.playlists.get().find((playlist) => playlist.id === playlistId)?.updatedAt;
    const epoch = syncEpoch.current;
    void removePlaylistTracksApi(playlistId, trackIds, expectedUpdatedAt).then(({ playlist }) => {
      if (epoch !== syncEpoch.current) return;
      setPlaylists((prev) => prev.map((item) => (item.id === playlist.id ? playlist : item)));
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [refreshServerState]);

  const reorderPlaylistTrack = useCallback((playlistId: string, from: number, to: number) => {
    const current = store.playlists.get().find((playlist) => playlist.id === playlistId);
    if (!current || from < 0 || from >= current.trackIds.length || to < 0 || to >= current.trackIds.length) return;
    const ordered = [...current.trackIds];
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    setPlaylists((prev) => prev.map((playlist) => (
      playlist.id === playlistId ? { ...playlist, trackIds: ordered } : playlist
    )));
    const epoch = syncEpoch.current;
    void reorderPlaylistTracksApi(playlistId, ordered, current.updatedAt).then(({ playlist }) => {
      if (epoch !== syncEpoch.current) return;
      setPlaylists((prev) => prev.map((item) => (item.id === playlist.id ? playlist : item)));
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [refreshServerState]);

  const togglePlaylistFavorite = useCallback((playlistId: string) => {
    let nextFav = false;
    setPlaylists((prev) => prev.map((playlist) => {
      if (playlist.id !== playlistId) return playlist;
      nextFav = !playlist.favorite;
      return { ...playlist, favorite: nextFav };
    }));
    const expectedUpdatedAt = store.playlists.get().find((playlist) => playlist.id === playlistId)?.updatedAt;
    const epoch = syncEpoch.current;
    void updatePlaylistApi(playlistId, { favorite: nextFav, expectedUpdatedAt }).then(({ playlist }) => {
      if (epoch !== syncEpoch.current) return;
      setPlaylists((prev) => prev.map((item) => (item.id === playlist.id ? playlist : item)));
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [refreshServerState]);

  const deletePlaylist = useCallback((id: string) => {
    setPlaylists((prev) => prev.filter((p) => p.id !== id));
    const epoch = syncEpoch.current;
    void deletePlaylistApi(id).catch(() => {
      if (epoch !== syncEpoch.current) return;
      void refreshServerState().catch(() => { /* keep last confirmed state */ });
    });
  }, [refreshServerState]);

  const savePreset = useCallback(
    (name: string) => {
      const n = name.trim();
      if (!n) return;
      const preset: VisualPreset = {
        id: crypto.randomUUID(),
        name: n,
        visualStyle: settings.visualStyle,
        lyricTemplate: settings.lyricTemplate,
        intensity: settings.intensity,
        particleDensity: settings.particleDensity,
        accent: settings.accent,
        adaptMode: settings.adaptMode,
        adaptMax: settings.adaptMax,
        createdAt: Date.now(),
      };
      setPresets((prev) => [
        ...prev.filter((p) => p.name.toLowerCase() !== n.toLowerCase()),
        preset,
      ]);
      const epoch = syncEpoch.current;
      void savePresetApi(preset).then(({ presets: saved }) => {
        if (epoch !== syncEpoch.current) return;
        setPresets(saved);
      }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
    },
    [refreshServerState, settings],
  );

  useEffect(() => {
    uploadHelpersRef.current = { updateTrack, addToPlaylist };
  }, [updateTrack, addToPlaylist]);

  const applyPreset = useCallback(
    (id: string) => {
      const p = presets.find((x) => x.id === id);
      if (!p) return;
      updateSettings({
        visualStyle: p.visualStyle,
        lyricTemplate: p.lyricTemplate,
        intensity: p.intensity,
        particleDensity: p.particleDensity,
        accent: p.accent,
        adaptMode: p.adaptMode,
        adaptMax: p.adaptMax,
      });
    },
    [presets, updateSettings],
  );

  const deletePreset = useCallback((id: string) => {
    setPresets((prev) => prev.filter((p) => p.id !== id));
    const epoch = syncEpoch.current;
    void deletePresetApi(id).then(({ presets: saved }) => {
      if (epoch !== syncEpoch.current) return;
      setPresets(saved);
    }).catch(() => { void refreshServerState().catch(() => { /* keep last confirmed state */ }); });
  }, [refreshServerState]);

  const getTrack = useCallback(
    (id: string) => tracks.find((t) => t.id === id) ?? catalogTracks.find((t) => t.id === id),
    [tracks, catalogTracks],
  );

  const api = useMemo<PlayerApi>(
    () => ({
      tracks,
      catalogTracks,
      current,
      queue,
      queueIndex,
      settings,
      playlists,
      recentIds,
      catalogFavoriteIds,
      audio,
      lyricsPreparation,
      uploadTasks,
      playTrack,
      playQueue,
      removeFromQueue,
      reorderQueue,
      clearQueue,
      playNextTrack,
      toggle,
      next,
      prev,
      seek: (t) => audioEngine.seek(t),
      setVolume: (v) => updateSettings({ volume: v }),
      updateSettings,
      toggleFavorite,
      toggleCatalogFavorite,
      isCatalogFavorite,
      updateTrack,
      removeTrack,
      addUploadedTracks,
      startBackgroundUploads,
      retryFailedUploads,
      dismissUploadTasks,
      addPlaylist,
      addToPlaylist,
      updatePlaylist,
      removePlaylistTracks,
      reorderPlaylistTrack,
      togglePlaylistFavorite,
      deletePlaylist,
      presets,
      savePreset,
      applyPreset,
      deletePreset,
      getTrack,
    }),
    [
      tracks, catalogTracks, current, queue, queueIndex, settings, playlists, recentIds, audio, lyricsPreparation,
      uploadTasks, catalogFavoriteIds, toggleCatalogFavorite, isCatalogFavorite,
      playTrack, playQueue, removeFromQueue, reorderQueue, clearQueue, playNextTrack, toggle, next, prev, updateSettings, toggleFavorite,
      updateTrack, removeTrack, addUploadedTracks, startBackgroundUploads, retryFailedUploads, dismissUploadTasks, addPlaylist, addToPlaylist,
      updatePlaylist, removePlaylistTracks, reorderPlaylistTrack, togglePlaylistFavorite, deletePlaylist, getTrack,
      presets, savePreset, applyPreset, deletePreset,
    ],
  );

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

function normalizeTrackSrc(track: Track): Track {
  return {
    ...track,
    ...(track.src?.startsWith('/api/') ? { src: resolveMediaUrl(track.src) } : {}),
    ...(track.artwork?.startsWith('/api/') ? { artwork: resolveMediaUrl(track.artwork) } : {}),
  };
}

function isCatalogTrack(id: string): boolean {
  return id.startsWith('openverse:')
    || id.startsWith('archive:')
    || id.startsWith('audius:')
    || id.startsWith('jamendo:');
}

function mergeCachedLyrics(track: Track, cached?: Track): Track {
  if (!cached) return track;
  const merged = { ...cached, ...track };
  if (track.lyrics?.length) return { ...merged, lyricsText: undefined };
  if (cached.lyrics?.length) {
    return {
      ...merged,
      lyrics: cached.lyrics,
      lyricsText: undefined,
      lyricsStatus: cached.lyricsStatus,
      lyricsMeta: cached.lyricsMeta,
      lyricsOffset: cached.lyricsOffset,
    };
  }
  if (track.lyricsText?.trim()) return merged;
  if (cached.lyricsText?.trim()) {
    return {
      ...merged,
      lyricsText: cached.lyricsText,
      lyricsStatus: cached.lyricsStatus,
      lyricsMeta: cached.lyricsMeta,
    };
  }
  return merged;
}

function isDemoTrack(track: Track): boolean {
  return track.id.startsWith('demo-') || track.src.startsWith('/demo/');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read blob'));
    reader.readAsDataURL(blob);
  });
}
