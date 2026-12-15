import type { Track } from '../types';
import { parseLrc } from './lrc';
import { validateTimedLyrics } from '../lyric/service';

export type CatalogProviderName = 'openverse' | 'archive' | 'audius' | 'jamendo';
export type ProviderState = 'available' | 'unavailable' | 'error' | 'skipped';

export interface CatalogTrack {
  id: string;
  provider: CatalogProviderName;
  providerTrackId: string;
  providerArtistId: string | null;
  providerAlbumId: string | null;
  title: string;
  artist: string;
  artistImage: string | null;
  album: string | null;
  artwork: string | null;
  duration: number | null;
  releaseDate: string | null;
  genres: string[];
  moods: string[];
  tags: string[];
  popularity: number | null;
  language: string | null;
  sourceUrl: string | null;
  license: string | null;
  licenseUrl: string | null;
  musicBrainzReleaseId: string | null;
  audioUrl: string | null;
  streamable: boolean;
  explicit: boolean;
  transcriptionEligible?: boolean;
  lyrics: string | null;
}

export interface CatalogPage {
  items: CatalogTrack[];
  offset: number;
  limit: number;
  hasMore: boolean;
  providers: Record<CatalogProviderName, ProviderState>;
}

export interface CatalogStats {
  fetchedRecords: number;
  uniqueSongs: number;
  eligiblePlayable: number;
  withArtwork: number;
  confirmedEnglish: number;
  byProvider: Record<CatalogProviderName, number>;
}

export interface CatalogEntity {
  id: string;
  provider: CatalogProviderName;
  providerArtistId?: string;
  providerAlbumId?: string;
  name: string;
  artist?: string | null;
  image?: string | null;
  artwork?: string | null;
  url?: string | null;
  releaseDate?: string | null;
}

export async function searchCatalog(
  query: string,
  signal?: AbortSignal,
  offset = 0,
  limit = 20,
): Promise<CatalogPage> {
  const params = new URLSearchParams({ q: query, offset: String(offset), limit: String(limit) });
  return apiFetch(`/api/catalog/search?${params}`, signal);
}

export async function getTrendingCatalog(signal?: AbortSignal, offset = 0, limit = 20): Promise<CatalogPage> {
  const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  return apiFetch(`/api/catalog/trending?${params}`, signal);
}

export async function getCatalogStats(signal?: AbortSignal): Promise<CatalogStats> {
  return apiFetch('/api/catalog/stats', signal);
}

export async function getCatalogEntity(
  kind: 'artists' | 'albums',
  id: string,
  signal?: AbortSignal,
): Promise<CatalogEntity> {
  return apiFetch(`/api/catalog/${kind}/${encodeURIComponent(id)}`, signal);
}

export async function getCatalogEntityTracks(
  kind: 'artists' | 'albums',
  id: string,
  signal?: AbortSignal,
): Promise<CatalogPage> {
  return apiFetch(`/api/catalog/${kind}/${encodeURIComponent(id)}/tracks`, signal);
}

export function toPlayerTrack(track: CatalogTrack): Track {
  const rawLyrics = track.lyrics?.trim() || '';
  const lines = rawLyrics
    ? validateTimedLyrics(parseLrc(rawLyrics), track.duration ?? 0)
    : [];
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album ?? undefined,
    src: `/api/catalog/tracks/${encodeURIComponent(track.id)}/stream`,
    artwork: track.artwork ?? '',
    duration: track.duration ?? undefined,
    provider: track.provider,
    providerTrackId: track.providerTrackId,
    sourceUrl: track.sourceUrl,
    license: track.license,
    licenseUrl: track.licenseUrl,
    lyricsTranscriptionEligible: track.transcriptionEligible === true,
    language: track.language,
    ...(lines.length ? {
      lyrics: lines,
      lyricsStatus: 'provider' as const,
      lyricsMeta: { source: 'provider' as const, status: 'ready' as const },
    } : rawLyrics ? {
      lyricsText: rawLyrics,
      lyricsStatus: 'provider' as const,
      lyricsMeta: { source: 'provider' as const, status: 'unverified' as const },
    } : { lyricsStatus: 'none' as const }),
    source: 'library',
  };
}

export function formatCatalogDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

async function apiFetch<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: { Accept: 'application/json' }, signal });
  const body = await response.json() as { error?: string };
  if (!response.ok) {
    const message = body.error || `API request failed (${response.status})`;
    throw new Error(message);
  }
  return body as T;
}
