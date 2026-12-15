import { ProviderError } from './providers/common.ts';

export interface LyricsLookupInput {
  provider?: string;
  providerTrackId?: string;
  artist: string;
  title: string;
  album?: string;
  duration: number;
  language?: string;
}

export interface LyricsProviderHit {
  syncedLrc?: string;
  plainText?: string;
  language?: string;
}

interface LrcLibResponse {
  trackName: string;
  artistName: string;
  albumName?: string | null;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
  language?: string | null;
}

interface CachedResult {
  value: LyricsProviderHit | null;
  expiresAt: number;
}

const lookupCache = new Map<string, CachedResult>();
const inFlightLookups = new Map<string, Promise<LyricsProviderHit | null>>();
const CACHE_HIT_MS = 30 * 60 * 1000;
const CACHE_MISS_MS = 2 * 60 * 1000;
const LRCLIB_API = 'https://lrclib.net/api';

export function lookupAuthorizedLyrics(
  input: LyricsLookupInput,
  jamendoLookup: (input: LyricsLookupInput) => Promise<string | null>,
): Promise<LyricsProviderHit | null> {
  const key = [
    input.provider ?? '',
    input.providerTrackId ?? '',
    normalizeName(input.artist),
    normalizeName(input.title),
    Math.round(input.duration),
    normalizeLanguage(input.language ?? ''),
  ].join(':');
  const cached = lookupCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
  const pending = inFlightLookups.get(key);
  if (pending) return pending;

  const lookup = (async () => {
    const findJamendo = async (): Promise<LyricsProviderHit | null> => {
      try {
        const lyrics = await jamendoLookup(input);
        return lyrics?.trim() ? lyricsTextToHit(lyrics) : null;
      } catch {
        console.warn('[lyrics] Jamendo lookup failed.');
        return null;
      }
    };
    if (input.provider === 'jamendo') {
      const jamendoHit = await findJamendo();
      if (jamendoHit) return jamendoHit;
    }

    try {
      const lrclibHit = await lookupLrcLib(input);
      if (lrclibHit) return lrclibHit;
    } catch {
      console.warn('[lyrics] LRCLIB lookup failed.');
    }
    return input.provider === 'jamendo' ? null : findJamendo();
  })().then((value) => {
    lookupCache.set(key, {
      value,
      expiresAt: Date.now() + (value ? CACHE_HIT_MS : CACHE_MISS_MS),
    });
    return value;
  }).finally(() => {
    if (inFlightLookups.get(key) === lookup) inFlightLookups.delete(key);
  });
  inFlightLookups.set(key, lookup);
  return lookup;
}

function lyricsTextToHit(text: string): LyricsProviderHit {
  const hit: LyricsProviderHit = {};
  if (/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(text)) hit.syncedLrc = text;
  else hit.plainText = text;
  return hit;
}

async function lookupLrcLib(input: LyricsLookupInput): Promise<LyricsProviderHit | null> {
  const params = new URLSearchParams({
    artist_name: input.artist.trim(),
    track_name: input.title.trim(),
  });
  if (input.album?.trim()) params.set('album_name', input.album.trim());
  if (input.duration > 0) params.set('duration', String(Math.round(input.duration)));

  let exact: unknown = null;
  try {
    exact = await requestJson(`${LRCLIB_API}/get?${params}`);
  } catch (error) {
    if (!(error instanceof ProviderError && error.status === 404)) {
      console.warn('[lyrics] LRCLIB exact lookup failed; trying search.');
    }
  }
  if (isLrcLibResponse(exact) && isExactLyricsMatch(exact, input)) {
    return responseToHit(exact);
  }

  const query = new URLSearchParams({ q: `${input.artist} ${input.title}` });
  const results = await requestJson(`${LRCLIB_API}/search?${query}`);
  if (!Array.isArray(results)) return null;
  const match = results
    .filter((candidate): candidate is LrcLibResponse =>
      isLrcLibResponse(candidate)
      && !candidate.instrumental
      && !!(candidate.syncedLyrics?.trim() || candidate.plainLyrics?.trim())
      && isExactLyricsMatch(candidate, input),
    )
    .sort((a, b) => {
      const durationDifference = input.duration > 0
        ? Math.abs(a.duration - input.duration) - Math.abs(b.duration - input.duration)
        : 0;
      return durationDifference || Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics);
    })[0];
  return match ? responseToHit(match) : null;
}

async function requestJson(url: string): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (response.status === 404) return null;
      if (!response.ok) {
        if ((response.status === 429 || response.status >= 500) && attempt === 0) {
          const retryAfter = Number(response.headers.get('retry-after'));
          await response.body?.cancel();
          await delay(Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(1500, retryAfter * 1000)
            : 300);
          continue;
        }
        throw new ProviderError(`LRCLIB request failed (${response.status}).`, 'lrclib', response.status);
      }
      return await response.json() as unknown;
    } catch (error) {
      lastError = error;
      if (error instanceof ProviderError && error.status !== 429 && (error.status == null || error.status < 500)) {
        throw error;
      }
      if (attempt === 0) await delay(250);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new ProviderError(
    `LRCLIB request failed: ${lastError instanceof Error ? lastError.message : 'network error'}`,
    'lrclib',
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function responseToHit(response: LrcLibResponse): LyricsProviderHit | null {
  const hit: LyricsProviderHit = {};
  if (response.syncedLyrics?.trim()) hit.syncedLrc = response.syncedLyrics;
  if (response.plainLyrics?.trim()) hit.plainText = response.plainLyrics;
  if (response.language?.trim()) hit.language = response.language;
  return hit.syncedLrc || hit.plainText ? hit : null;
}

function isLrcLibResponse(value: unknown): value is LrcLibResponse {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<LrcLibResponse>;
  return typeof item.trackName === 'string'
    && typeof item.artistName === 'string'
    && typeof item.duration === 'number'
    && typeof item.instrumental === 'boolean'
    && (item.plainLyrics == null || typeof item.plainLyrics === 'string')
    && (item.syncedLyrics == null || typeof item.syncedLyrics === 'string');
}

function isExactLyricsMatch(candidate: LrcLibResponse, expected: LyricsLookupInput): boolean {
  if (
    normalizeName(candidate.artistName) !== normalizeName(expected.artist)
    || normalizeName(candidate.trackName) !== normalizeName(expected.title)
    || candidate.instrumental
  ) return false;
  if (
    expected.language
    && candidate.language
    && normalizeLanguage(expected.language) !== normalizeLanguage(candidate.language)
  ) return false;
  if (expected.duration <= 0 || candidate.duration <= 0) return true;
  return Math.abs(candidate.duration - expected.duration) <= Math.max(4, expected.duration * 0.02);
}

function normalizeName(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function normalizeLanguage(value: string): string {
  const language = value.trim().toLowerCase().split(/[-_]/, 1)[0];
  const aliases: Record<string, string> = {
    english: 'en',
    eng: 'en',
    spanish: 'es',
    french: 'fr',
    german: 'de',
    italian: 'it',
    portuguese: 'pt',
    hindi: 'hi',
  };
  return aliases[language] ?? language;
}
