import { createHash, randomUUID } from 'node:crypto';
import { universalDb } from '../../database/universalDb.ts';
import { cleanSongMetadata } from '../../../../shared/utils/songIdentity.ts';
import type { LyricLine, ServerLyrics } from '../../../../shared/types/index.ts';

interface UniversalSongLyricsRow {
  id: string;
  track_id: string | null;
  audio_sha256: string | null;
  normalized_artist: string;
  normalized_title: string;
  duration_sec: number;
  source: ServerLyrics['source'];
  status: ServerLyrics['status'];
  granularity: ServerLyrics['granularity'];
  language: string | null;
  confidence: number | null;
  model: string | null;
  lines_json: string;
  plain_text: string | null;
  created_at: number;
  updated_at: number;
}

export interface UniversalSongLyricsMatch {
  trackId: string;
  source: ServerLyrics['source'];
  status: ServerLyrics['status'];
  granularity: ServerLyrics['granularity'];
  language: string | null;
  confidence: number | null;
  model: string | null;
  lines: LyricLine[];
  plainText: string | null;
  updatedAt: number;
}

export interface SaveUniversalSongLyricsInput {
  trackId?: string | null;
  audioSha256?: string | null;
  artist?: string | null;
  title?: string | null;
  durationSec?: number;
  source: ServerLyrics['source'];
  status: ServerLyrics['status'];
  granularity: ServerLyrics['granularity'];
  language?: string | null;
  confidence?: number | null;
  model?: string | null;
  lines: LyricLine[];
  plainText?: string | null;
  updatedAt?: number;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function durationCompatible(expectedSec: number, actualSec: number): boolean {
  if (!Number.isFinite(expectedSec) || expectedSec <= 0 || !Number.isFinite(actualSec) || actualSec <= 0) {
    return true;
  }
  const tolerance = Math.max(8, expectedSec * 0.04);
  return Math.abs(expectedSec - actualSec) <= tolerance;
}

function scoreRow(row: UniversalSongLyricsRow): number {
  const granularityScore = row.granularity === 'word' ? 30 : row.granularity === 'line' ? 20 : 5;
  const statusScore = row.status === 'ready' ? 12 : row.status === 'estimated' ? 9 : 3;
  const sourceScore = row.source === 'transcription' || row.source === 'lrc' ? 8 : 5;
  return granularityScore + statusScore + sourceScore;
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen < 4) return 0;
  // Fast Levenshtein distance for minor filename typos like "withoute me" vs "without me"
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
  return 1 - prev[b.length] / maxLen;
}

function parseRow(row: UniversalSongLyricsRow): UniversalSongLyricsMatch | null {
  try {
    const lines = JSON.parse(row.lines_json) as LyricLine[];
    if (!lines.length && !row.plain_text?.trim()) return null;
    return {
      trackId: row.track_id ?? '',
      source: row.source,
      status: row.status,
      granularity: row.granularity,
      language: row.language,
      confidence: row.confidence,
      model: row.model,
      lines,
      plainText: row.plain_text,
      updatedAt: row.updated_at,
    };
  } catch {
    return null;
  }
}

export function findUniversalSongLyrics(query: {
  trackId?: string | null;
  audioSha256?: string | null;
  artist?: string | null;
  title?: string | null;
  durationSec?: number;
}): UniversalSongLyricsMatch | null {
  const durationSec = Number.isFinite(query.durationSec) && (query.durationSec ?? 0) > 0
    ? Math.round(query.durationSec!)
    : 0;

  if (query.audioSha256) {
    const bySha = universalDb.prepare(`
      SELECT * FROM universal_song_lyrics WHERE audio_sha256 = ? LIMIT 1
    `).get(query.audioSha256) as unknown as UniversalSongLyricsRow | undefined;
    if (bySha) {
      const parsed = parseRow(bySha);
      if (parsed) return parsed;
    }
  }

  if (query.trackId && query.trackId.includes(':')) {
    const byTrack = universalDb.prepare(`
      SELECT * FROM universal_song_lyrics WHERE track_id = ? LIMIT 1
    `).get(query.trackId) as unknown as UniversalSongLyricsRow | undefined;
    if (byTrack) {
      const parsed = parseRow(byTrack);
      if (parsed) return parsed;
    }
    const legacy = universalDb.prepare(`
      SELECT track_id, source, status, granularity, language, confidence, lines_json, updated_at
      FROM lyrics WHERE track_id = ? LIMIT 1
    `).get(query.trackId) as unknown as {
      track_id: string;
      source: ServerLyrics['source'];
      status: ServerLyrics['status'];
      granularity: ServerLyrics['granularity'];
      language: string | null;
      confidence: number | null;
      lines_json: string;
      updated_at: number;
    } | undefined;
    if (legacy) {
      try {
        const lines = JSON.parse(legacy.lines_json) as LyricLine[];
        if (lines.length) {
          return {
            trackId: legacy.track_id,
            source: legacy.source,
            status: legacy.status,
            granularity: legacy.granularity,
            language: legacy.language,
            confidence: legacy.confidence,
            model: null,
            lines,
            plainText: null,
            updatedAt: legacy.updated_at,
          };
        }
      } catch {
        // Ignore malformed legacy JSON
      }
    }
  }

  const cleaned = cleanSongMetadata({ artist: query.artist, title: query.title });
  if (!cleaned.normalizedTitle) return null;

  const candidates: UniversalSongLyricsRow[] = [];
  if (cleaned.normalizedArtist) {
    const exactRows = universalDb.prepare(`
      SELECT * FROM universal_song_lyrics
      WHERE normalized_artist = ? AND normalized_title = ?
      ORDER BY updated_at DESC LIMIT 10
    `).all(cleaned.normalizedArtist, cleaned.normalizedTitle) as unknown as UniversalSongLyricsRow[];
    candidates.push(...exactRows);

    // Fallback: close title match by same artist (handles minor filename spelling diffs)
    if (!candidates.length) {
      const byArtist = universalDb.prepare(`
        SELECT * FROM universal_song_lyrics
        WHERE normalized_artist = ?
        ORDER BY updated_at DESC LIMIT 40
      `).all(cleaned.normalizedArtist) as unknown as UniversalSongLyricsRow[];
      for (const row of byArtist) {
        if (similarity(row.normalized_title, cleaned.normalizedTitle) >= 0.85) {
          candidates.push(row);
        }
      }
    }
  }

  // Fallback: strong title match when artist metadata is missing/unknown (or artist differs only by "feat.")
  if (!candidates.length && cleaned.normalizedTitle.length >= 6) {
    const byTitle = universalDb.prepare(`
      SELECT * FROM universal_song_lyrics
      WHERE normalized_title = ?
      ORDER BY updated_at DESC LIMIT 10
    `).all(cleaned.normalizedTitle) as unknown as UniversalSongLyricsRow[];
    for (const row of byTitle) {
      const compatibleArtist = !cleaned.normalizedArtist
        || !row.normalized_artist
        || row.normalized_artist === cleaned.normalizedArtist
        || row.normalized_artist.includes(cleaned.normalizedArtist)
        || cleaned.normalizedArtist.includes(row.normalized_artist);
      if (compatibleArtist) candidates.push(row);
    }
  }

  const eligible = candidates
    .filter((row) => durationCompatible(durationSec, row.duration_sec))
    .sort((a, b) => (scoreRow(b) - scoreRow(a)) || (b.updated_at - a.updated_at));

  for (const row of eligible) {
    const parsed = parseRow(row);
    if (parsed) return parsed;
  }
  return null;
}

export function saveUniversalSongLyrics(input: SaveUniversalSongLyricsInput): void {
  const hasContent = input.lines.length > 0 || !!input.plainText?.trim();
  if (!hasContent) return;

  const cleaned = cleanSongMetadata({ artist: input.artist, title: input.title });
  const durationSec = Number.isFinite(input.durationSec) && (input.durationSec ?? 0) > 0
    ? Math.round(input.durationSec!)
    : 0;
  const now = input.updatedAt ?? Date.now();
  const catalogTrackId = input.trackId && input.trackId.includes(':') ? input.trackId : null;

  if (catalogTrackId && input.lines.length) {
    universalDb.prepare(`
      INSERT INTO lyrics(track_id, source, status, granularity, language, confidence, lines_json, rights_status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'permitted', ?)
      ON CONFLICT(track_id) DO UPDATE SET
        source = excluded.source, status = excluded.status, granularity = excluded.granularity,
        language = excluded.language, confidence = excluded.confidence,
        lines_json = excluded.lines_json, updated_at = excluded.updated_at
    `).run(
      catalogTrackId,
      input.source,
      input.status,
      input.granularity,
      input.language ?? null,
      input.confidence ?? null,
      JSON.stringify(input.lines),
      now,
    );
  }

  if (!input.audioSha256 && !catalogTrackId && !cleaned.normalizedTitle) return;

  let existing: UniversalSongLyricsRow | undefined;
  if (input.audioSha256) {
    existing = universalDb.prepare('SELECT * FROM universal_song_lyrics WHERE audio_sha256 = ? LIMIT 1')
      .get(input.audioSha256) as unknown as UniversalSongLyricsRow | undefined;
  }
  if (!existing && catalogTrackId) {
    existing = universalDb.prepare('SELECT * FROM universal_song_lyrics WHERE track_id = ? LIMIT 1')
      .get(catalogTrackId) as unknown as UniversalSongLyricsRow | undefined;
  }
  if (!existing && cleaned.normalizedTitle) {
    const matches = universalDb.prepare(`
      SELECT * FROM universal_song_lyrics
      WHERE normalized_artist = ? AND normalized_title = ?
      ORDER BY updated_at DESC LIMIT 5
    `).all(cleaned.normalizedArtist, cleaned.normalizedTitle) as unknown as UniversalSongLyricsRow[];
    existing = matches.find((row) => durationCompatible(durationSec, row.duration_sec));
  }

  if (existing) {
    const incomingScore = (input.granularity === 'word' ? 30 : input.granularity === 'line' ? 20 : 5)
      + (input.status === 'ready' ? 12 : input.status === 'estimated' ? 9 : 3);
    const keepExistingLines = scoreRow(existing) > incomingScore;
    universalDb.prepare(`
      UPDATE universal_song_lyrics SET
        track_id = COALESCE(track_id, ?),
        audio_sha256 = COALESCE(audio_sha256, ?),
        normalized_artist = CASE WHEN normalized_artist = '' THEN ? ELSE normalized_artist END,
        normalized_title = CASE WHEN normalized_title = '' THEN ? ELSE normalized_title END,
        duration_sec = CASE WHEN duration_sec = 0 THEN ? ELSE duration_sec END,
        source = ?,
        status = ?,
        granularity = ?,
        language = COALESCE(?, language),
        confidence = COALESCE(?, confidence),
        model = COALESCE(?, model),
        lines_json = ?,
        plain_text = COALESCE(?, plain_text),
        updated_at = ?
      WHERE id = ?
    `).run(
      catalogTrackId,
      input.audioSha256 ?? null,
      cleaned.normalizedArtist,
      cleaned.normalizedTitle,
      durationSec,
      keepExistingLines ? existing.source : input.source,
      keepExistingLines ? existing.status : input.status,
      keepExistingLines ? existing.granularity : input.granularity,
      input.language ?? null,
      input.confidence ?? null,
      input.model ?? null,
      keepExistingLines ? existing.lines_json : JSON.stringify(input.lines),
      input.plainText ?? null,
      now,
      existing.id,
    );
    return;
  }

  universalDb.prepare(`
    INSERT INTO universal_song_lyrics(
      id, track_id, audio_sha256, normalized_artist, normalized_title, duration_sec,
      source, status, granularity, language, confidence, model, lines_json, plain_text,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    catalogTrackId,
    input.audioSha256 ?? null,
    cleaned.normalizedArtist,
    cleaned.normalizedTitle,
    durationSec,
    input.source,
    input.status,
    input.granularity,
    input.language ?? null,
    input.confidence ?? null,
    input.model ?? null,
    JSON.stringify(input.lines),
    input.plainText ?? null,
    now,
    now,
  );
}
