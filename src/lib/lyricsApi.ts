import type { LyricLine, Track } from '../types';

export type ServerJobStatus =
  | 'pending'
  | 'preparing_audio'
  | 'fetching_lyrics'
  | 'transcribing'
  | 'aligning'
  | 'validating'
  | 'completed'
  | 'partially_completed'
  | 'unavailable'
  | 'failed';

export interface ServerLyrics {
  trackId: string;
  source: 'jamendo' | 'embedded' | 'transcription' | 'lrc';
  status: 'ready' | 'estimated' | 'unverified';
  granularity: 'word' | 'line' | 'none';
  language: string | null;
  confidence: number | null;
  lines: LyricLine[];
  updatedAt: number;
}

export interface LyricsJobStatus {
  job: {
    id: string;
    status: ServerJobStatus;
    attempts: number;
    error: string | null;
    createdAt: number;
    updatedAt: number;
  } | null;
  lyrics: ServerLyrics | null;
}

export async function submitUploadTranscription(track: Track, audio: Blob, consent: boolean): Promise<string> {
  const response = await fetch(`/api/lyrics/${encodeURIComponent(track.id)}/process`, {
    method: 'POST',
    headers: {
      'Content-Type': audio.type || contentTypeFor(track.format),
      'X-User-Consent': String(consent),
      'X-Track-Title': encodeURIComponent(track.title),
      'X-Track-Artist': encodeURIComponent(track.artist),
      'X-Track-Duration': String(track.duration ?? 0),
      'X-Audio-Filename': encodeURIComponent(`${track.title}.${track.format || 'audio'}`),
    },
    body: audio,
  });
  const payload = await readResponse<{ id: string; error?: string }>(response);
  if (!response.ok) throw new Error(payload.error || `Transcription request failed (${response.status})`);
  return payload.id;
}

export async function submitCatalogTranscription(track: Track, consent: boolean): Promise<string> {
  const response = await fetch(`/api/lyrics/${encodeURIComponent(track.id)}/process`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Consent': String(consent),
    },
    body: JSON.stringify({ source: 'catalog' }),
  });
  const payload = await readResponse<{ id: string; error?: string }>(response);
  if (!response.ok) throw new Error(payload.error || `Transcription request failed (${response.status})`);
  return payload.id;
}

export async function getLyricsStatus(trackId: string, signal?: AbortSignal): Promise<LyricsJobStatus> {
  const response = await fetch(`/api/lyrics/${encodeURIComponent(trackId)}`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  const payload = await readResponse<LyricsJobStatus & { error?: string }>(response);
  if (!response.ok) throw new Error(payload.error || `Lyrics status request failed (${response.status})`);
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
