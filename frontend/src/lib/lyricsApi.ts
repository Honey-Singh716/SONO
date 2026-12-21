import type { LyricsJobStatus, ServerJobStatus, ServerLyrics, Track } from '../types.ts';
import { apiUrl, getCsrfToken } from '../services/apiClient.ts';

export type { LyricsJobStatus, ServerJobStatus, ServerLyrics };

/** HTTP-aware error so callers can distinguish 401/404/5xx/network failures. */
export class LyricsApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'LyricsApiError';
    this.status = status;
  }
}

export interface TranscriptionCapabilities {
  enabled: boolean;
  mode: 'local' | 'groq' | 'none';
  defaultModel: string;
  downloadedModels: string[];
  allowCustomModel: boolean;
  allowAllCatalogTracks: boolean;
}

export async function getTranscriptionCapabilities(signal?: AbortSignal): Promise<TranscriptionCapabilities> {
  try {
    const response = await fetch(apiUrl('/api/v1/lyrics/capabilities'), {
      headers: { Accept: 'application/json' },
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unavailable');
    return await response.json() as TranscriptionCapabilities;
  } catch {
    return {
      enabled: false,
      mode: 'none',
      defaultModel: 'small',
      downloadedModels: [],
      allowCustomModel: false,
      allowAllCatalogTracks: false,
    };
  }
}

export async function submitUploadTranscription(
  track: Track,
  audio: Blob | null,
  consent: boolean,
  model?: string,
): Promise<string> {
  const csrf = getCsrfToken();
  if (!audio) {
    const response = await fetch(apiUrl(`/api/v1/lyrics/${encodeURIComponent(track.id)}/process`), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-User-Consent': String(consent),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify({ source: 'upload', ...(model ? { model } : {}) }),
      credentials: 'include',
    });
    const payload = await readResponse<{ id: string; error?: string }>(response);
    if (!response.ok) throw new LyricsApiError(payload.error || `Transcription request failed (${response.status})`, response.status);
    return payload.id;
  }

  const response = await fetch(apiUrl(`/api/v1/lyrics/${encodeURIComponent(track.id)}/process`), {
    method: 'POST',
    headers: {
      'Content-Type': audio.type || contentTypeFor(track.format),
      'X-User-Consent': String(consent),
      'X-Track-Title': encodeURIComponent(track.title),
      'X-Track-Artist': encodeURIComponent(track.artist),
      'X-Track-Duration': String(track.duration ?? 0),
      'X-Audio-Filename': encodeURIComponent(`${track.title}.${track.format || 'audio'}`),
      ...(model ? { 'X-Whisper-Model': encodeURIComponent(model) } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: audio,
    credentials: 'include',
  });
  const payload = await readResponse<{ id: string; error?: string }>(response);
  if (!response.ok) throw new LyricsApiError(payload.error || `Transcription request failed (${response.status})`, response.status);
  return payload.id;
}

export async function submitCatalogTranscription(
  track: Track,
  consent: boolean,
  model?: string,
): Promise<string> {
  const csrf = getCsrfToken();
  const response = await fetch(apiUrl(`/api/v1/lyrics/${encodeURIComponent(track.id)}/process`), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Consent': String(consent),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: JSON.stringify({ source: 'catalog', ...(model ? { model } : {}) }),
    credentials: 'include',
  });
  const payload = await readResponse<{ id: string; error?: string }>(response);
  if (!response.ok) throw new LyricsApiError(payload.error || `Transcription request failed (${response.status})`, response.status);
  return payload.id;
}

export async function getLyricsStatus(trackId: string, signal?: AbortSignal): Promise<LyricsJobStatus> {
  const response = await fetch(apiUrl(`/api/v1/lyrics/${encodeURIComponent(trackId)}`), {
    headers: { Accept: 'application/json' },
    credentials: 'include',
    signal,
  });
  const payload = await readResponse<LyricsJobStatus & { error?: string }>(response);
  if (!response.ok) throw new LyricsApiError(payload.error || `Lyrics status request failed (${response.status})`, response.status);
  return payload;
}

export const getUploadLyricsStatus = getLyricsStatus;

async function readResponse<T>(response: Response): Promise<T> {
  try { return await response.json() as T; } catch { return {} as T; }
}

function contentTypeFor(format?: string): string {
  const types: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    webm: 'audio/webm',
    aac: 'audio/aac',
  };
  return types[format?.toLowerCase() ?? ''] || 'application/octet-stream';
}
