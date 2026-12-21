import type { LyricLine, Track } from '../types.ts';
import { cleanSongMetadata } from '../../../shared/utils/songIdentity.ts';
import { parseLrc } from '../lib/lrc.ts';
import { getLyricsStatus } from '../lib/lyricsApi.ts';
import { activeUserId, idbGet, idbPut } from '../lib/storage.ts';
import { apiUrl } from '../services/apiClient.ts';

/** Provenance + verification state for a track's lyrics. */
export interface LyricsMeta {
  source: 'embedded' | 'provider' | 'transcription' | 'manual' | 'lrc';
  /** 'ready' = real timestamps, 'estimated' = model-derived, 'unverified' = untimed or unchecked */
  status: 'ready' | 'estimated' | 'unverified';
  language?: string;
  /** 0..1, lower = less trustworthy */
  confidence?: number;
}

export interface LyricsResult {
  lines: LyricLine[];
  text?: string;
  meta: LyricsMeta;
}

export function lyricsTrackPatch(result: LyricsResult): Partial<Track> {
  return {
    lyrics: result.lines.length ? result.lines : undefined,
    lyricsText: result.text,
    lyricsStatus: result.meta.source,
    lyricsMeta: result.meta,
    lyricsOffset: 0,
  };
}

const PROVIDER_TIMEOUT = 4500;
const PROVIDER_LOOKUP_TIMEOUT = 7500;
const PERSISTENT_CACHE_PREFIX = 'lyrics-cache:';
const INFINITY_MARKER = '__songwrapPositiveInfinity__';
const lyricsInFlight = new Map<string, Promise<LyricsResult | null>>();
const lyricsCache = new Map<string, LyricsResult>();
const lookupErrors = new Map<string, string>();

/** Why the last online lyrics search failed, keyed by lyricsIdentity(track). */
export function getLyricsLookupError(track: Track): string | null {
  return lookupErrors.get(lyricsIdentity(track)) ?? null;
}

export class LyricsLookupError extends Error {
  readonly kind: 'timeout' | 'unavailable' | 'unauthorized' | 'unknown';
  constructor(message: string, kind: LyricsLookupError['kind'] = 'unknown') {
    super(message);
    this.name = 'LyricsLookupError';
    this.kind = kind;
  }
}

export function isLyricsLookupActive(trackId: string): boolean {
  for (const key of lyricsInFlight.keys()) {
    if (key.endsWith(`:${trackId}`) || key.includes(`:${trackId}`)) return true;
  }
  return false;
}

export function clearInMemoryLyricsCache(): void {
  lyricsCache.clear();
  lyricsInFlight.clear();
}

export function lyricsIdentity(track: Track): string {
  if (track.provider && track.providerTrackId) {
    return `${track.provider}:${track.providerTrackId}`;
  }
  const separator = track.id.indexOf(':');
  if (separator > 0) return track.id;
  return `${track.source ?? 'local'}:${track.id}`;
}

export function validateTimedLyrics(lines: LyricLine[], duration: number): LyricLine[] {
  if (!lines.length) return [];
  const valid = lines.filter((line) => {
    let previousWordStart = -Infinity;
    const validWords = !line.words?.length || line.words.every((word) => {
      const valid = Number.isFinite(word.start)
        && word.start >= line.start
        && word.start >= previousWordStart
        && (line.end === Infinity || word.start <= line.end)
        && (word.end === Infinity || (Number.isFinite(word.end) && word.end > word.start))
        && (!Number.isFinite(duration) || duration <= 0 || word.start <= duration + 5);
      previousWordStart = word.start;
      return valid;
    });
    return validWords
    && line.text.trim()
    && Number.isFinite(line.start)
    && line.start >= 0
    && (line.end === Infinity || (Number.isFinite(line.end) && line.end > line.start))
    && (!Number.isFinite(duration) || duration <= 0 || line.start <= duration + 5);
  });
  if (valid.length !== lines.length) return [];
  return valid;
}

export type LyricsWaitResult =
  | { kind: 'ready'; result: LyricsResult }
  | { kind: 'unavailable' }
  | { kind: 'timeout' };

export async function waitForLyrics(
  request: Promise<LyricsResult | null>,
  timeoutMs: number,
): Promise<LyricsWaitResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    request.then((value) => value
      ? { kind: 'ready' as const, result: value }
      : { kind: 'unavailable' as const }),
    new Promise<LyricsWaitResult>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'timeout' }), Math.max(0, timeoutMs));
    }),
  ]);
  if (timer) clearTimeout(timer);
  return result;
}

export function requestTrackLyrics(track: Track): Promise<LyricsResult | null> {
  const key = lyricsIdentity(track);
  const uid = activeUserId() ?? 'anon';
  const memKey = `${uid}:${key}`;
  const cached = lyricsCache.get(memKey);
  if (cached) return Promise.resolve(cached);
  const pending = lyricsInFlight.get(memKey);
  if (pending) return pending;

  const request = (async () => {
    const stored = await getPersistentLyrics(key, track.duration ?? 0);
    if (stored) return stored;
    if (track.source === 'upload' || track.provider) {
      const saved = await getCachedServerLyrics(track);
      if (saved) return saved;
    }
    return autoDetectLyrics({
      artist: track.artist,
      title: track.title,
      album: track.album,
      duration: track.duration ?? 0,
      language: track.language,
      provider: track.provider,
      providerTrackId: track.providerTrackId,
      embeddedLyrics: track.lyricsText,
    });
  })().catch((error: unknown) => {
    console.warn('Lyrics lookup failed:', error);
    lookupErrors.set(
      key,
      error instanceof LyricsLookupError
        ? error.message
        : 'The online lyrics search failed. Try again.',
    );
    return null;
  }).then(async (result) => {
    if (result) {
      lyricsCache.set(memKey, result);
      lookupErrors.delete(key);
      await savePersistentLyrics(key, result);
    }
    return result;
  }).finally(() => {
    if (lyricsInFlight.get(memKey) === request) lyricsInFlight.delete(memKey);
  });
  lyricsInFlight.set(memKey, request);
  return request;
}

async function getPersistentLyrics(key: string, duration: number): Promise<LyricsResult | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const blob = await idbGet(`${PERSISTENT_CACHE_PREFIX}${key}`);
    if (!blob) return null;
    const value = JSON.parse(await blob.text(), restoreInfinity) as unknown;
    if (!isLyricsResult(value)) {
      console.warn('Ignoring an invalid persistent lyrics cache entry.');
      return null;
    }
    if (value.lines.length) {
      const lines = validateTimedLyrics(value.lines, duration);
      return lines.length ? { ...value, lines } : null;
    }
    return value.text?.trim() ? value : null;
  } catch (error) {
    console.warn('Persistent lyrics cache read failed:', error);
    return null;
  }
}

async function savePersistentLyrics(key: string, result: LyricsResult): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const content = JSON.stringify(result, preserveInfinity);
    await idbPut(
      `${PERSISTENT_CACHE_PREFIX}${key}`,
      new Blob([content], { type: 'application/json' }),
    );
  } catch (error) {
    console.warn('Persistent lyrics cache write failed:', error);
  }
}

function preserveInfinity(_key: string, value: unknown): unknown {
  return value === Infinity ? { [INFINITY_MARKER]: true } : value;
}

function restoreInfinity(_key: string, value: unknown): unknown {
  if (
    typeof value === 'object'
    && value !== null
    && Object.keys(value).length === 1
    && Reflect.get(value, INFINITY_MARKER) === true
  ) return Infinity;
  return value;
}

function isLyricsResult(value: unknown): value is LyricsResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<LyricsResult>;
  if (
    !Array.isArray(result.lines)
    || !result.lines.every(isLyricLine)
    || (result.text !== undefined && typeof result.text !== 'string')
    || typeof result.meta !== 'object'
    || result.meta === null
  ) return false;
  const meta = result.meta as Partial<LyricsMeta>;
  return ['embedded', 'provider', 'transcription', 'manual', 'lrc'].includes(meta.source ?? '')
    && ['ready', 'estimated', 'unverified'].includes(meta.status ?? '')
    && (meta.language === undefined || typeof meta.language === 'string')
    && (meta.confidence === undefined || typeof meta.confidence === 'number');
}

function isLyricLine(value: unknown): value is LyricLine {
  if (typeof value !== 'object' || value === null) return false;
  const line = value as Partial<LyricLine>;
  return typeof line.start === 'number'
    && typeof line.end === 'number'
    && typeof line.text === 'string'
    && (line.words === undefined || Array.isArray(line.words) && line.words.every(isLyricWord));
}

function isLyricWord(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const word = value as Partial<NonNullable<LyricLine['words']>[number]>;
  return typeof word.text === 'string'
    && typeof word.start === 'number'
    && typeof word.end === 'number';
}

async function getCachedServerLyrics(track: Track): Promise<LyricsResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT);
  try {
    const saved = await getLyricsStatus(track.id, controller.signal);
    if (!saved.lyrics?.lines.length) return null;
    const lines = validateTimedLyrics(saved.lyrics.lines, track.duration ?? 0);
    if (!lines.length) return null;
    const source: LyricsMeta['source'] = saved.lyrics.source === 'transcription'
      ? 'transcription'
      : saved.lyrics.source === 'lrc'
        ? 'lrc'
        : saved.lyrics.source === 'embedded' ? 'embedded' : 'provider';
    return {
      lines,
      meta: {
        source,
        status: saved.lyrics.status,
        ...(saved.lyrics.language ? { language: saved.lyrics.language } : {}),
        ...(saved.lyrics.confidence != null ? { confidence: saved.lyrics.confidence } : {}),
      },
    };
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) {
      console.warn('Saved server lyrics lookup failed:', error);
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Probe duration of an audio File/URL without full decode. */
export function probeDuration(src: string | File): Promise<number> {
  return new Promise((resolve) => {
    try {
      const url = typeof src === 'string' ? src : URL.createObjectURL(src);
      const a = new Audio();
      a.preload = 'metadata';
      a.onloadedmetadata = () => {
        const d = a.duration;
        if (typeof src !== 'string') URL.revokeObjectURL(url);
        resolve(Number.isFinite(d) ? d : 0);
      };
      a.onerror = () => {
        if (typeof src !== 'string') URL.revokeObjectURL(url);
        resolve(0);
      };
      a.src = url;
    } catch {
      resolve(0);
    }
  });
}

export interface ProviderHit {
  /** LRC text with real timestamps, when the provider has synced lyrics */
  syncedLrc?: string;
  /** untimed lyrics text fallback */
  plainText?: string;
  language?: string;
  lines?: LyricLine[];
  source?: 'provider' | 'transcription' | 'lrc';
  status?: 'ready' | 'estimated' | 'unverified';
}

async function fetchLyricsFromServer(
  artist: string,
  title: string,
  album: string | undefined,
  duration: number,
  language?: string | null,
  provider?: string,
  providerTrackId?: string,
): Promise<ProviderHit | null> {
  const cleaned = cleanSongMetadata({ artist, title });
  const queryTitle = cleaned.title || title.trim();
  const queryArtist = cleaned.artist || (/^unknown/i.test(artist.trim()) ? '' : artist.trim());
  const params = new URLSearchParams({
    artist: queryArtist,
    title: queryTitle,
    duration: String(Math.max(0, duration)),
  });
  if (album?.trim()) params.set('album', album.trim());
  if (language?.trim()) params.set('language', language.trim());
  if (provider) params.set('provider', provider);
  if (providerTrackId) params.set('providerTrackId', providerTrackId);

  let response: Response;
  try {
    response = await fetch(apiUrl(`/api/v1/lyrics/lookup?${params}`), {
      headers: { Accept: 'application/json' },
      credentials: 'include',
      signal: AbortSignal.timeout(PROVIDER_LOOKUP_TIMEOUT),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new LyricsLookupError('The lyrics search timed out. Check your connection and retry.', 'timeout');
    }
    throw new LyricsLookupError('Unable to reach the music server right now.', 'unavailable');
  }
  if (response.status === 401) {
    throw new LyricsLookupError('You need to sign in again to search lyrics.', 'unauthorized');
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string };
    throw new LyricsLookupError(
      payload.error || 'The lyrics providers are unavailable right now.',
      response.status >= 500 ? 'unavailable' : 'unknown',
    );
  }
  const data = await response.json().catch(() => null) as { hit?: unknown } | null;
  const hit = data?.hit;
  if (typeof hit !== 'object' || hit === null) return null;
  const item = hit as Partial<ProviderHit>;
  const result: ProviderHit = {};
  if (typeof item.syncedLrc === 'string' && item.syncedLrc.trim()) result.syncedLrc = item.syncedLrc;
  if (typeof item.plainText === 'string' && item.plainText.trim()) result.plainText = item.plainText;
  if (typeof item.language === 'string' && item.language.trim()) result.language = item.language;
  if (Array.isArray(item.lines) && item.lines.every(isLyricLine)) result.lines = item.lines;
  if (item.source === 'provider' || item.source === 'transcription' || item.source === 'lrc') result.source = item.source;
  if (item.status === 'ready' || item.status === 'estimated' || item.status === 'unverified') result.status = item.status;
  return result.syncedLrc || result.plainText || result.lines?.length ? result : null;
}

/** Lookup provider lyrics on the server, where Jamendo and LRCLIB can be tried in order. */
export async function fetchProviderLyrics(opts: {
  artist: string;
  title: string;
  album?: string;
  duration: number;
  language?: string | null;
  provider?: string;
  providerTrackId?: string;
}): Promise<ProviderHit | null> {
  return fetchLyricsFromServer(
    opts.artist,
    opts.title,
    opts.album,
    opts.duration,
    opts.language,
    opts.provider,
    opts.providerTrackId,
  );
}

/** Full automatic pipeline for one track. Returns null when nothing found. */
export async function autoDetectLyrics(opts: {
  artist: string;
  title: string;
  album?: string;
  duration: number;
  language?: string | null;
  provider?: string;
  providerTrackId?: string;
  embeddedLyrics?: string;
}): Promise<LyricsResult | null> {
  // Embedded text is displayed as text unless it carries real LRC timestamps.
  if (opts.embeddedLyrics?.trim()) {
    const lines = validateTimedLyrics(parseLrc(opts.embeddedLyrics), opts.duration);
    if (lines.length) {
      return {
        lines,
        meta: { source: 'embedded', status: 'ready', confidence: 0.9 },
      };
    }
    const text = cleanPlainText(opts.embeddedLyrics);
    if (text) {
      return {
        lines: [],
        text,
        meta: { source: 'embedded', status: 'unverified', confidence: 0.6 },
      };
    }
  }

  // Universal DB / synced lyrics are preferred (preserving word timestamps when cached from Whisper).
  const hit = await fetchProviderLyrics(opts);
  if (hit?.lines?.length) {
    const lines = validateTimedLyrics(hit.lines, opts.duration);
    if (lines.length) {
      return {
        lines,
        meta: {
          source: hit.source ?? 'provider',
          status: hit.status ?? (hit.source === 'transcription' ? 'estimated' : 'ready'),
          confidence: hit.source === 'transcription' ? 0.85 : 0.9,
          ...(hit.language ? { language: hit.language } : {}),
        },
      };
    }
  }
  if (hit?.syncedLrc) {
    const lines = validateTimedLyrics(parseLrc(hit.syncedLrc), opts.duration);
    if (lines.length) {
      return {
        lines,
        meta: {
          source: 'provider',
          status: 'ready',
          confidence: 0.9,
          ...(hit.language ? { language: hit.language } : {}),
        },
      };
    }
  }
  if (hit?.plainText) {
    const text = cleanPlainText(hit.plainText);
    if (text) {
      return {
        lines: [],
        text,
        meta: {
          source: 'provider',
          status: 'unverified',
          confidence: 0.5,
          ...(hit.language ? { language: hit.language } : {}),
        },
      };
    }
  }
  // NO automatic transcription — it is slow and sends audio to a third
  // party, so it only runs when the user explicitly asks (Lyrics panel).
  return null;
}

function cleanPlainText(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, '')
    .replace(/<[^>]*>/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}
