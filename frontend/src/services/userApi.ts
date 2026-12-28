import type { Playlist, Settings, Track, UserStateBundle, VisualPreset } from '../types';
import { apiFetch, apiUrl, getCsrfToken, resolveMediaUrl } from './apiClient';

/** Upload/catalog media paths are stored relative (`/api/v1/...`); resolve
 *  them against the API base so they work when frontend and API are on
 *  different origins. Identity transform in local dev (no base URL). */
function normalizeTrackMedia<T extends Track>(track: T): T {
  return {
    ...track,
    ...(track.src?.startsWith('/api/') ? { src: resolveMediaUrl(track.src) } : {}),
    ...(track.artwork?.startsWith('/api/') ? { artwork: resolveMediaUrl(track.artwork) } : {}),
  };
}

function normalizeBundle(bundle: UserStateBundle): UserStateBundle {
  return {
    ...bundle,
    tracks: (bundle.tracks ?? []).map(normalizeTrackMedia),
    catalogTracks: (bundle.catalogTracks ?? []).map(normalizeTrackMedia),
  };
}

export async function fetchUserState(): Promise<UserStateBundle> {
  return normalizeBundle(await apiFetch<UserStateBundle>('/api/v1/me/state'));
}

export function migrateLocalState(payload: {
  settings?: Partial<Settings>;
  playlists?: Playlist[];
  catalogTracks?: Track[];
  likedTrackIds?: string[];
  recentIds?: string[];
  presets?: VisualPreset[];
  queueIds?: string[];
  queueIndex?: number;
}): Promise<UserStateBundle> {
  return apiFetch<UserStateBundle>('/api/v1/me/migrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).then(normalizeBundle);
}

export function saveUserPreferences(payload: {
  settings?: Partial<Settings>;
  queueIds?: string[];
  queueIndex?: number;
}): Promise<{ ok: boolean }> {
  return apiFetch('/api/v1/me/preferences', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function syncCatalogTracksApi(tracks: Track[]): Promise<{ ok: boolean }> {
  return apiFetch('/api/v1/me/catalog-tracks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tracks }),
  });
}

export function toggleLikedTrackApi(trackId: string, liked: boolean): Promise<{ trackIds: string[]; liked: boolean }> {
  return apiFetch('/api/v1/me/liked-tracks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trackId, liked }),
  });
}

export function recordHistoryApi(trackId: string, listenedMs = 0): Promise<{ trackIds: string[] }> {
  return apiFetch('/api/v1/me/history', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trackId, listenedMs }),
  });
}

export function savePresetApi(preset: VisualPreset): Promise<{ presets: VisualPreset[] }> {
  return apiFetch('/api/v1/me/presets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(preset),
  });
}

export function deletePresetApi(id: string): Promise<{ presets: VisualPreset[] }> {
  return apiFetch(`/api/v1/me/presets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function createPlaylistApi(input: {
  id?: string;
  name: string;
  trackIds: string[];
  description?: string;
  createdAt?: number;
}): Promise<{ playlist: Playlist }> {
  return apiFetch('/api/v1/playlists', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function updatePlaylistApi(
  playlistId: string,
  patch: Partial<Pick<Playlist, 'name' | 'description' | 'artwork' | 'favorite'>> & { expectedUpdatedAt?: number },
): Promise<{ playlist: Playlist }> {
  return apiFetch(`/api/v1/playlists/${encodeURIComponent(playlistId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function deletePlaylistApi(playlistId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/v1/playlists/${encodeURIComponent(playlistId)}`, {
    method: 'DELETE',
  });
}

export function addPlaylistTracksApi(playlistId: string, trackIds: string[], expectedUpdatedAt?: number): Promise<{ playlist: Playlist }> {
  return apiFetch(`/api/v1/playlists/${encodeURIComponent(playlistId)}/tracks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trackIds, expectedUpdatedAt }),
  });
}

export function removePlaylistTracksApi(playlistId: string, trackIds: string[], expectedUpdatedAt?: number): Promise<{ playlist: Playlist }> {
  return apiFetch(`/api/v1/playlists/${encodeURIComponent(playlistId)}/tracks`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trackIds, expectedUpdatedAt }),
  });
}

export function reorderPlaylistTracksApi(
  playlistId: string,
  orderedTrackIds: string[],
  expectedUpdatedAt?: number,
): Promise<{ playlist: Playlist }> {
  return apiFetch(`/api/v1/playlists/${encodeURIComponent(playlistId)}/reorder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trackIds: orderedTrackIds, expectedUpdatedAt }),
  });
}

export async function uploadPrivateTrackApi(
  meta: {
    id?: string;
    title: string;
    artist: string;
    album?: string;
    year?: string;
    duration?: number;
    waveform?: number[];
    style?: Track['style'];
    favorite?: boolean;
    lyrics?: Track['lyrics'];
    lyricsText?: string;
    lyricsStatus?: Track['lyricsStatus'];
    lyricsMeta?: Track['lyricsMeta'];
    lyricsOffset?: number;
    createdAt?: number;
  },
  audioBlob: Blob,
  artworkDataUrl?: string,
  onProgress?: (progress: { pct: number; loaded: number; total: number; stage: 'uploading' | 'saving' }) => void,
): Promise<Track> {
  const metaJson = JSON.stringify(meta);
  const csrf = getCsrfToken();
  const totalBytes = audioBlob.size;

  const payload = await new Promise<{ track?: Track; error?: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl('/api/v1/uploads'), true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('Content-Type', audioBlob.type || 'application/octet-stream');
    xhr.setRequestHeader('X-Upload-Meta', encodeURIComponent(metaJson));
    if (csrf) xhr.setRequestHeader('X-CSRF-Token', csrf);

    xhr.upload.onprogress = (event) => {
      if (!onProgress) return;
      const total = event.lengthComputable && event.total > 0 ? event.total : totalBytes;
      const loaded = Math.min(total, event.loaded);
      const pct = total > 0 ? Math.min(96, Math.round((loaded / total) * 96)) : 50;
      onProgress({ pct, loaded, total, stage: loaded >= total ? 'saving' : 'uploading' });
    };
    xhr.upload.onload = () => {
      onProgress?.({ pct: 96, loaded: totalBytes, total: totalBytes, stage: 'saving' });
    };
    xhr.onload = () => {
      let body: { track?: Track; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText || '{}') as { track?: Track; error?: string };
      } catch {
        body = {};
      }
      if (xhr.status < 200 || xhr.status >= 300 || !body.track) {
        reject(new Error(body.error || `Upload failed (${xhr.status})`));
        return;
      }
      resolve(body);
    };
    xhr.onerror = () => reject(new Error('Network error while uploading track.'));
    xhr.ontimeout = () => reject(new Error('Upload timed out. Check your connection and try again.'));
    xhr.timeout = 120_000;
    xhr.send(audioBlob);
  });

  const uploadedTrack = payload.track!;
  if (artworkDataUrl?.startsWith('data:image/')) {
    try {
      await apiFetch(`/api/v1/uploads/${encodeURIComponent(uploadedTrack.id)}/artwork`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artworkDataUrl }),
      });
      onProgress?.({ pct: 100, loaded: totalBytes, total: totalBytes, stage: 'saving' });
      return normalizeTrackMedia({
        ...uploadedTrack,
        artwork: `/api/v1/uploads/${encodeURIComponent(uploadedTrack.id)}/artwork`,
      });
    } catch {
      // Optional artwork failure should not lose uploaded audio
    }
  }
  onProgress?.({ pct: 100, loaded: totalBytes, total: totalBytes, stage: 'saving' });
  return normalizeTrackMedia(uploadedTrack);
}

export async function updatePrivateTrackApi(trackId: string, patch: Partial<Track>): Promise<{ track: Track }> {
  const res = await apiFetch<{ track: Track }>(`/api/v1/uploads/${encodeURIComponent(trackId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return { ...res, track: normalizeTrackMedia(res.track) };
}

export function deletePrivateTrackApi(trackId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/v1/uploads/${encodeURIComponent(trackId)}`, {
    method: 'DELETE',
  });
}

export function savePrivateLyricsApi(
  trackId: string,
  payload: {
    source: 'lrc' | 'manual' | 'embedded';
    status: 'ready' | 'estimated' | 'unverified';
    language?: string | null;
    confidence?: number | null;
    lines: NonNullable<Track['lyrics']>;
  },
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/v1/lyrics/${encodeURIComponent(trackId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
