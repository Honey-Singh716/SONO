import { cacheGet, cacheSet } from '../../database/universalDb.ts';
import { cleanSongMetadata, normalizeSongToken, songCreditMatchKeys, songTitleMatchKeys } from '../../../../shared/utils/songIdentity.ts';
import type { LyricLine } from '../../../../shared/types/index.ts';
import { ProviderError } from '../music-providers/common.ts';
import { findUniversalSongLyrics, saveUniversalSongLyrics, type UniversalSongLyricsMatch } from './universal-lyrics.ts';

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
  lines?: LyricLine[];
  source?: 'provider' | 'transcription' | 'lrc';
  status?: 'ready' | 'estimated' | 'unverified';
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

const inFlightLookups = new Map<string, Promise<LyricsProviderHit | null>>();
const CACHE_HIT_MS = 30 * 60 * 1000;
const CACHE_MISS_MS = 3 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 3500;
const LRCLIB_API = 'https://lrclib.net/api';

export function lookupAuthorizedLyrics(
  input: LyricsLookupInput,
  jamendoLookup: (input: LyricsLookupInput) => Promise<string | null>,
): Promise<LyricsProviderHit | null> {
  const cleaned = cleanSongMetadata({ artist: input.artist, title: input.title });
  const normalizedInput: LyricsLookupInput = {
    ...input,
    artist: cleaned.artist || input.artist.trim(),
    title: cleaned.title || input.title.trim(),
  };
  const trackId = normalizedInput.provider && normalizedInput.providerTrackId
    ? `${normalizedInput.provider}:${normalizedInput.providerTrackId}`
    : null;
  const key = [
    'lyrics-lookup-v3',
    normalizedInput.provider ?? '',
    normalizedInput.providerTrackId ?? '',
    normalizeName(normalizedInput.artist),
    normalizeName(normalizedInput.title),
    Math.round(normalizedInput.duration),
    normalizeLanguage(normalizedInput.language ?? ''),
  ].join(':');

  const pending = inFlightLookups.get(key);
  if (pending) return pending;

  const lookup = (async (): Promise<LyricsProviderHit | null> => {
    // 1. Check the permanent Universal Song Lyrics database first (shared across all users).
    const universalHit = findUniversalSongLyrics({
      trackId,
      artist: normalizedInput.artist,
      title: normalizedInput.title,
      durationSec: normalizedInput.duration,
    });
    if (universalHit) {
      const exactTrack = !!(trackId && universalHit.trackId === trackId);
      const trustworthyProvider = universalHit.source === 'transcription'
        || exactTrack
        || normalizedInput.duration <= 0
        || (universalHit.lines.length > 0 && universalHit.updatedAt > 0 && hasDurationStored(universalHit, normalizedInput.duration));
      if (trustworthyProvider) {
        return universalMatchToHit(universalHit);
      }
    }

    // 2. Avoid repeated external hits for recent misses / identical queries.
    const cached = cacheGet<{ hit: LyricsProviderHit | null }>(key);
    if (cached) return cached.hit;

    // Track each provider's outcome so a total provider outage surfaces as an
    // error instead of a misleading "no lyrics found".
    const outcomes: Array<'hit' | 'miss' | 'error' | 'skipped'> = [];
    const findJamendo = async (): Promise<LyricsProviderHit | null> => {
      try {
        const lyrics = await jamendoLookup(normalizedInput);
        outcomes.push(lyrics?.trim() ? 'hit' : 'miss');
        return lyrics?.trim() ? lyricsTextToHit(lyrics) : null;
      } catch (error) {
        outcomes.push('error');
        console.warn('[lyrics] Jamendo lookup failed.');
        return null;
      }
    };

    let resolved: LyricsProviderHit | null = null;
    if (normalizedInput.provider === 'jamendo') {
      resolved = await findJamendo();
    }

    if (!resolved && normalizedInput.title) {
      try {
        resolved = await lookupLrcLib(normalizedInput);
        outcomes.push(resolved ? 'hit' : 'miss');
      } catch (error) {
        outcomes.push('error');
        console.warn('[lyrics] LRCLIB lookup failed.');
      }
    }

    if (!resolved && normalizedInput.provider !== 'jamendo') {
      resolved = await findJamendo();
    }

    if (resolved) {
      persistHitToUniversal(normalizedInput, trackId, resolved);
      cacheSet(key, { hit: resolved }, CACHE_HIT_MS);
      return resolved;
    }

    // Every provider that actually ran failed → report unavailability instead
    // of caching a miss. A clean "no match" still caches briefly.
    const attempted = outcomes.filter((o) => o === 'hit' || o === 'miss' || o === 'error');
    if (attempted.length > 0 && attempted.every((o) => o === 'error')) {
      throw new ProviderError('Lyrics providers are unreachable right now. Try again later.', 'lyrics', 503);
    }
    cacheSet(key, { hit: null }, CACHE_MISS_MS);
    return null;
  })().finally(() => {
    if (inFlightLookups.get(key) === lookup) inFlightLookups.delete(key);
  });

  inFlightLookups.set(key, lookup);
  return lookup;
}

function hasDurationStored(match: UniversalSongLyricsMatch, expectedSec: number): boolean {
  const lastEnd = match.lines.length ? match.lines[match.lines.length - 1].end : 0;
  const approxDuration = Number.isFinite(lastEnd) ? lastEnd : 0;
  return approxDuration > 0 && Math.abs(approxDuration - expectedSec) <= Math.max(12, expectedSec * 0.2);
}

function universalMatchToHit(match: UniversalSongLyricsMatch): LyricsProviderHit {
  const syncedLrc = match.lines.length ? serializeSimpleLrc(match.lines) : undefined;
  return {
    ...(syncedLrc ? { syncedLrc } : {}),
    ...(match.plainText ? { plainText: match.plainText } : {}),
    ...(match.language ? { language: match.language } : {}),
    ...(match.lines.length ? { lines: match.lines } : {}),
    source: match.source === 'transcription'
      ? 'transcription'
      : match.source === 'lrc' ? 'lrc' : 'provider',
    status: match.status,
  };
}

function persistHitToUniversal(input: LyricsLookupInput, trackId: string | null, hit: LyricsProviderHit): void {
  const lines = hit.lines?.length
    ? hit.lines
    : hit.syncedLrc ? parseSimpleSyncedLrc(hit.syncedLrc) : [];
  if (!lines.length && !hit.plainText?.trim()) return;
  saveUniversalSongLyrics({
    trackId,
    artist: input.artist,
    title: input.title,
    durationSec: input.duration,
    source: input.provider === 'jamendo' ? 'jamendo' : 'provider',
    status: lines.length ? 'ready' : 'unverified',
    granularity: lines.some((l) => l.words?.length) ? 'word' : lines.length ? 'line' : 'none',
    language: hit.language ?? null,
    confidence: lines.length ? 0.9 : 0.5,
    lines,
    plainText: hit.plainText ?? null,
  });
}

function parseSimpleSyncedLrc(raw: string): LyricLine[] {
  const TIME_RE = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const parsed: { start: number; text: string }[] = [];
  for (const row of raw.split(/\r?\n/)) {
    TIME_RE.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = TIME_RE.exec(row))) {
      const m = Number(match[1]);
      const s = Number(match[2]);
      const frac = match[3] ? Number(match[3].padEnd(3, '0')) : 0;
      times.push(m * 60 + s + frac / 1000);
    }
    if (!times.length) continue;
    const text = row.replace(TIME_RE, '').replace(/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
    if (!text) continue;
    for (const start of times) parsed.push({ start, text });
  }
  parsed.sort((a, b) => a.start - b.start);
  return parsed.map((line, i) => ({
    start: line.start,
    end: i + 1 < parsed.length ? parsed[i + 1].start : Number.POSITIVE_INFINITY,
    text: line.text,
  }));
}

function serializeSimpleLrc(lines: LyricLine[]): string {
  return lines.map((line) => {
    const mins = Math.floor(line.start / 60);
    const secs = line.start - mins * 60;
    return `[${String(mins).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}]${line.text}`;
  }).join('\n');
}

function lyricsTextToHit(text: string): LyricsProviderHit {
  const hit: LyricsProviderHit = {};
  if (/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(text)) hit.syncedLrc = text;
  else hit.plainText = text;
  return hit;
}

async function lookupLrcLib(input: LyricsLookupInput): Promise<LyricsProviderHit | null> {
  if (input.artist.trim()) {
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
  }

  const query = new URLSearchParams({
    q: [input.artist, input.title].filter(Boolean).join(' ').trim(),
  });
  let results = await requestJson(`${LRCLIB_API}/search?${query}`);
  const matchFrom = (rows: unknown): LyricsProviderHit | null => {
    if (!Array.isArray(rows)) return null;
    const match = rows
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
  };
  const directMatch = matchFrom(results);
  if (directMatch) return directMatch;

  // Fallback when a minor filename typo ("Withoute me") causes exact query to return empty.
  if (input.artist.trim() && input.title.trim().length >= 5) {
    const artistQuery = new URLSearchParams({
      artist_name: input.artist.trim(),
      q: input.artist.trim(),
    });
    results = await requestJson(`${LRCLIB_API}/search?${artistQuery}`);
    const fallbackMatch = matchFrom(results);
    if (fallbackMatch) return fallbackMatch;
  }
  return null;
}

async function requestJson(url: string): Promise<unknown> {
  let lastError: unknown;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new ProviderError(`LRCLIB request failed (${response.status}).`, 'lrclib', response.status);
    }
    return await response.json() as unknown;
  } catch (error) {
    lastError = error;
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(
      `LRCLIB request failed: ${lastError instanceof Error ? lastError.message : 'network error'}`,
      'lrclib',
    );
  } finally {
    clearTimeout(timer);
  }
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
  if (candidate.instrumental) return false;
  const expArtist = normalizeName(expected.artist);
  const candArtist = normalizeName(candidate.artistName);
  const expTitle = normalizeName(expected.title);
  const candTitle = normalizeName(candidate.trackName);

  // Artist: exact, containment, or featured-artist-stripped equality
  // ("Drake feat. Wizkid" matches "Drake").
  const artistKeysMatch = expArtist
    && songCreditMatchKeys(expected.artist).some((key) =>
      songCreditMatchKeys(candidate.artistName).includes(key));
  const artistOk = !expArtist
    ? true
    : candArtist === expArtist
      || candArtist.includes(expArtist)
      || expArtist.includes(candArtist)
      || !!artistKeysMatch;
  if (!artistOk) return false;

  // Title: exact normalized equality, an edit-distance typo fix, or equality
  // on a version-stripped match key ("One Dance Radio Edit" == "One Dance").
  // Variant matches skip the strict duration gate because radio edits and
  // album versions legitimately differ in length while sharing lyrics.
  let titleVariantOnly = false;
  if (candTitle !== expTitle) {
    const variantMatch = songTitleMatchKeys(expected.title)
      .some((key) => songTitleMatchKeys(candidate.trackName).includes(key));
    if (variantMatch) {
      titleVariantOnly = true;
    } else {
      // Allow minor filename spelling typos (edit distance <= 2) when artist and duration both match closely.
      if (!expArtist || candArtist !== expArtist || expected.duration <= 0 || candidate.duration <= 0) {
        return false;
      }
      const maxLen = Math.max(candTitle.length, expTitle.length);
      if (maxLen < 6 || Math.abs(candTitle.length - expTitle.length) > 2) return false;
      if (editDistance(candTitle, expTitle) > 2) return false;
    }
  }

  if (
    expected.language
    && candidate.language
    && normalizeLanguage(expected.language) !== normalizeLanguage(candidate.language)
  ) return false;
  if (titleVariantOnly) return true;
  if (expected.duration <= 0 || candidate.duration <= 0) return true;
  return Math.abs(candidate.duration - expected.duration) <= Math.max(4, expected.duration * 0.02);
}

function normalizeName(value: string): string {
  return normalizeSongToken(value);
}

function editDistance(a: string, b: string): number {
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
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
