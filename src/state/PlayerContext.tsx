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
import { idbGet, idbPut, store } from '../lib/storage';
import { lyricsTrackPatch, requestTrackLyrics, validateTimedLyrics, waitForLyrics } from '../lyric/service';
import type { AudioState, LyricLine, Playlist, Settings, Track, VisualPreset } from '../types';

export interface UploadItem {
  file: File;
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  /** data URL artwork (embedded tag or user-picked) */
  artwork?: string;
  lyrics?: LyricLine[];
  lyricsText?: string;
  lyricsMeta?: Track['lyricsMeta'];
  waveform?: number[];
  duration?: number;
}

const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;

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
  lyricTemplate: 'default',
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
    return store.tracks.get().filter((track) => !isDemoTrack(track));
  });
  const [catalogTracks, setCatalogTracks] = useState<Track[]>(() => store.catalogTracks.get());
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
  const currentIdRef = useRef<string | null>(null);
  const playbackGenerationRef = useRef(0);
  const playbackIntentRef = useRef<{
    trackId: string;
    generation: number;
    started: boolean;
    playRequested: boolean;
  } | null>(null);

  // hydrate uploaded blobs -> object URLs
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const hydrated = await Promise.all(
        tracks.map(async (t) => {
          let next = t;
          if (t.blobKey && (!t.src || t.src.startsWith('blob:') || t.src === '')) {
            const blob = await idbGet(t.blobKey);
            if (blob && !cancelled) next = { ...next, src: URL.createObjectURL(blob) };
          }
          if (t.artKey && (!t.artwork || t.artwork.startsWith('blob:'))) {
            const blob = await idbGet(t.artKey);
            if (blob && !cancelled) next = { ...next, artwork: URL.createObjectURL(blob) };
          }
          return next;
        }),
      );
      if (!cancelled) setTracks(hydrated);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => audioEngine.subscribe(setAudio), []);

  useEffect(() => store.settings.set(settings), [settings]);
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
    store.queue.set(savedQueue);
    store.queueIndex.set(Math.min(queueIndex, Math.max(0, savedQueue.length - 1)));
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
  currentIdRef.current = current?.id ?? null;

  // keep the audio element pointed at the current track (paused until play)
  useEffect(() => {
    if (!current) return;
    const el = audioEngine.element;
    const attr = el.getAttribute('src') ?? '';
    if (!attr.endsWith(current.src)) audioEngine.setSrc(current.src);
  }, [current]);

  const loadAndPlay = useCallback(
    (t: Track) => {
      if (!audioEngine.element.src.endsWith(t.src)) audioEngine.setSrc(t.src);
      audioEngine.play();
      setRecentIds((prev) => [t.id, ...prev.filter((x) => x !== t.id)].slice(0, 30));
    },
    [],
  );

  const updateTrack = useCallback((id: string, patch: Partial<Track>) => {
    setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    setCatalogTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const rememberCatalogTracks = useCallback((list: Track[]) => {
    const incoming = list.filter((track) => isCatalogTrack(track.id));
    if (!incoming.length) return;
    setCatalogTracks((previous) => {
      const byId = new Map(previous.map((track) => [track.id, track]));
      for (const track of incoming) {
        const existing = byId.get(track.id);
        byId.set(track.id, {
          ...mergeCachedLyrics(track, existing),
          favorite: catalogFavoriteIds.includes(track.id),
        });
      }
      return [...byId.values()];
    });
  }, [catalogFavoriteIds]);

  const prepareAndPlay = useCallback((track: Track) => {
    const intent = {
      trackId: track.id,
      generation: ++playbackGenerationRef.current,
      started: false,
      playRequested: true,
    };
    playbackIntentRef.current = intent;
    audioEngine.pause();
    setLyricsPreparation({ trackId: track.id, phase: 'checking' });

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
      setLyricsPreparation({ trackId: track.id, phase: 'preparing' });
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

    updateTrack(track.id, { lyricsStatus: 'searching' });
    setLyricsPreparation({ trackId: track.id, phase: 'fetching' });
    const request = requestTrackLyrics(track);
    void (async () => {
      const result = await waitForLyrics(request, settings.lyricsPrepareTimeoutMs);
      if (!isActive()) return;
      if (result.kind === 'ready') {
        setLyricsPreparation({ trackId: track.id, phase: 'preparing' });
        const patch = lyricsTrackPatch(result.result);
        updateTrack(track.id, patch);
        start({ ...track, ...patch }, 'ready');
        return;
      }
      if (result.kind === 'unavailable') {
        updateTrack(track.id, { lyricsStatus: 'unavailable' });
        start(track, 'unavailable');
        return;
      }

      start(track, 'playing-without');
      void request.then((lateResult) => {
        if (!isActive()) return;
        if (!lateResult) {
          updateTrack(track.id, { lyricsStatus: 'unavailable' });
          setLyricsPreparation({ trackId: track.id, phase: 'unavailable' });
          return;
        }
        setLyricsPreparation({ trackId: track.id, phase: 'preparing' });
        const patch = lyricsTrackPatch(lateResult);
        updateTrack(track.id, patch);
        setLyricsPreparation({ trackId: track.id, phase: 'ready' });
      });
    })();
  }, [loadAndPlay, settings.lyricsPrepareTimeoutMs, updateTrack]);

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
        if (index === qi) return Math.min(qi, nextIds.length - 1);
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

  // auto-advance on ended
  useEffect(() => {
    const el = audioEngine.element;
    const onEnded = () => {
      const st = audioEngine.snapshot();
      void st;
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
    setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, favorite: !t.favorite } : t)));
    if (isCatalogTrack(id)) {
      setCatalogFavoriteIds((prev) => prev.includes(id)
        ? prev.filter((favoriteId) => favoriteId !== id)
        : [...prev, id]);
      setCatalogTracks((prev) => prev.map((track) => (
        track.id === id ? { ...track, favorite: !track.favorite } : track
      )));
    }
  }, []);
  const toggleCatalogFavorite = useCallback((id: string) => {
    setCatalogFavoriteIds((prev) => prev.includes(id) ? prev.filter((favoriteId) => favoriteId !== id) : [...prev, id]);
    setCatalogTracks((prev) => prev.map((track) => (
      track.id === id ? { ...track, favorite: !track.favorite } : track
    )));
  }, []);
  const isCatalogFavorite = useCallback(
    (id: string) => catalogFavoriteIds.includes(id),
    [catalogFavoriteIds],
  );

  const removeTrack = useCallback(
    (id: string) => {
      setTracks((prev) => prev.filter((t) => t.id !== id));
      setQueueIds((prev) => prev.filter((x) => x !== id));
      setQueueIndex((i) => Math.max(0, Math.min(i, queueIds.length - 2)));
      if (currentIdRef.current === id) {
        playbackGenerationRef.current += 1;
        playbackIntentRef.current = null;
        setLyricsPreparation({ trackId: id, phase: 'idle' });
        audioEngine.pause();
      }
    },
    [queueIds.length],
  );

  const addUploadedTracks = useCallback(async (items: UploadItem[]) => {
    const out: Track[] = [];
    for (const item of items) {
      const f = item.file;
      const isAudio = /audio\//.test(f.type) || AUDIO_EXT.test(f.name);
      if (!isAudio || f.size === 0 || f.size > MAX_UPLOAD_BYTES) continue;
      const id = crypto.randomUUID();
      const blobKey = `blob:${id}`;
      await idbPut(blobKey, f);

      const title = item.title?.trim() || f.name.replace(/\.[^.]+$/, '');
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

      out.push({
        id,
        title,
        artist: item.artist?.trim() || 'Unknown artist',
        album: item.album?.trim() || undefined,
        year: item.year?.trim() || undefined,
        format: (f.name.split('.').pop() || 'audio').toLowerCase(),
        src: URL.createObjectURL(f),
        artwork: artDataUrl ?? '',
        artKey,
        duration: item.duration,
        waveform: item.waveform?.length ? item.waveform : undefined,
        lyrics: item.lyrics?.length ? item.lyrics : undefined,
        lyricsText: item.lyricsText?.trim() || undefined,
        lyricsStatus: item.lyrics?.length
          ? item.lyricsMeta?.source === 'lrc' ? 'lrc'
          : item.lyricsMeta?.source === 'embedded' ? 'embedded'
          : item.lyricsMeta?.source === 'provider' ? 'provider'
          : 'lrc'
          : item.lyricsText?.trim() ? 'embedded' : 'none',
        lyricsMeta: item.lyricsMeta,
        style: 'cinematic',
        source: 'upload',
        blobKey,
        createdAt: Date.now(),
      });
    }
    if (out.length) {
      setTracks((prev) => [...out, ...prev]);
      setQueueIds((prev) => [...out.map((t) => t.id), ...prev]);
    }
    return out;
  }, []);

  const addPlaylist = useCallback((name: string, trackIds: string[], description?: string) => {
    const id = crypto.randomUUID();
    setPlaylists((prev) => [
      ...prev,
      { id, name, trackIds, description, createdAt: Date.now() },
    ]);
    return id;
  }, []);

  const addToPlaylist = useCallback((playlistId: string, trackIds: string[]) => {
    setPlaylists((prev) =>
      prev.map((p) =>
        p.id === playlistId
          ? { ...p, trackIds: [...p.trackIds, ...trackIds.filter((id) => !p.trackIds.includes(id))] }
          : p,
      ),
    );
  }, []);

  const updatePlaylist = useCallback((
    playlistId: string,
    patch: Partial<Pick<Playlist, 'name' | 'description' | 'artwork'>>,
  ) => {
    setPlaylists((prev) => prev.map((playlist) => (
      playlist.id === playlistId ? { ...playlist, ...patch } : playlist
    )));
  }, []);

  const removePlaylistTracks = useCallback((playlistId: string, trackIds: string[]) => {
    const removed = new Set(trackIds);
    setPlaylists((prev) => prev.map((playlist) => (
      playlist.id === playlistId
        ? { ...playlist, trackIds: playlist.trackIds.filter((id) => !removed.has(id)) }
        : playlist
    )));
  }, []);

  const reorderPlaylistTrack = useCallback((playlistId: string, from: number, to: number) => {
    setPlaylists((prev) => prev.map((playlist) => {
      if (playlist.id !== playlistId || from < 0 || from >= playlist.trackIds.length || to < 0 || to >= playlist.trackIds.length) {
        return playlist;
      }
      const trackIds = [...playlist.trackIds];
      const [moved] = trackIds.splice(from, 1);
      trackIds.splice(to, 0, moved);
      return { ...playlist, trackIds };
    }));
  }, []);

  const togglePlaylistFavorite = useCallback((playlistId: string) => {
    setPlaylists((prev) => prev.map((playlist) => (
      playlist.id === playlistId ? { ...playlist, favorite: !playlist.favorite } : playlist
    )));
  }, []);

  const deletePlaylist = useCallback((id: string) => {
    setPlaylists((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const savePreset = useCallback(
    (name: string) => {
      const n = name.trim();
      if (!n) return;
      setPresets((prev) => [
        ...prev.filter((p) => p.name.toLowerCase() !== n.toLowerCase()),
        {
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
        },
      ]);
    },
    [settings],
  );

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
  }, []);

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
      catalogFavoriteIds, toggleCatalogFavorite, isCatalogFavorite,
      playTrack, playQueue, removeFromQueue, reorderQueue, clearQueue, playNextTrack, toggle, next, prev, updateSettings, toggleFavorite,
      updateTrack, removeTrack, addUploadedTracks, addPlaylist, addToPlaylist,
      updatePlaylist, removePlaylistTracks, reorderPlaylistTrack, togglePlaylistFavorite, deletePlaylist, getTrack,
      presets, savePreset, applyPreset, deletePreset,
    ],
  );

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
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
