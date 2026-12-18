import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config/env.ts';
import type { CatalogTrack, ProviderAlbum, ProviderArtist, ProviderName } from '../../../shared/types/index.ts';

if (config.universalDbPath !== ':memory:') {
  mkdirSync(dirname(config.universalDbPath), { recursive: true });
}

export const universalDb = new DatabaseSync(config.universalDbPath);
universalDb.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

universalDb.exec(`
  CREATE TABLE IF NOT EXISTS artists (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_artist_id TEXT NOT NULL,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL DEFAULT '',
    image_url TEXT,
    profile_url TEXT,
    musicbrainz_id TEXT,
    wikidata_id TEXT,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider, provider_artist_id)
  );
  CREATE INDEX IF NOT EXISTS artists_norm_name_idx ON artists(normalized_name);

  CREATE TABLE IF NOT EXISTS albums (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_album_id TEXT NOT NULL,
    provider_artist_id TEXT,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL DEFAULT '',
    artist TEXT,
    artwork_url TEXT,
    release_date TEXT,
    release_mbid TEXT,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider, provider_album_id)
  );
  CREATE INDEX IF NOT EXISTS albums_norm_name_idx ON albums(normalized_name);

  CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_track_id TEXT NOT NULL,
    provider_artist_id TEXT,
    provider_album_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    normalized_title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    normalized_artist TEXT NOT NULL DEFAULT '',
    album TEXT,
    duration_ms INTEGER,
    language TEXT,
    searchable_text TEXT NOT NULL DEFAULT '',
    streamable INTEGER NOT NULL DEFAULT 1,
    explicit INTEGER NOT NULL DEFAULT 0,
    catalog_status TEXT NOT NULL DEFAULT 'active',
    metadata_json TEXT NOT NULL,
    last_verified_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider, provider_track_id)
  );
  CREATE INDEX IF NOT EXISTS tracks_artist_idx ON tracks(provider, provider_artist_id);
  CREATE INDEX IF NOT EXISTS tracks_album_idx ON tracks(provider, provider_album_id);
  CREATE INDEX IF NOT EXISTS tracks_norm_title_idx ON tracks(normalized_title);
  CREATE INDEX IF NOT EXISTS tracks_norm_artist_idx ON tracks(normalized_artist);
  CREATE INDEX IF NOT EXISTS tracks_updated_idx ON tracks(updated_at DESC);

  CREATE TABLE IF NOT EXISTS track_artists (
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
    artist_role TEXT NOT NULL DEFAULT 'primary',
    display_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (track_id, artist_id, artist_role)
  );

  CREATE TABLE IF NOT EXISTS album_tracks (
    album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    disc_number INTEGER NOT NULL DEFAULT 1,
    track_number INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (album_id, track_id)
  );

  CREATE TABLE IF NOT EXISTS track_sources (
    id TEXT PRIMARY KEY,
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_track_id TEXT NOT NULL,
    provider_item_id TEXT,
    source_url TEXT,
    audio_format TEXT,
    duration_ms INTEGER,
    license TEXT,
    license_url TEXT,
    stream_allowed INTEGER NOT NULL DEFAULT 1,
    download_allowed INTEGER NOT NULL DEFAULT 0,
    transcribe_allowed INTEGER NOT NULL DEFAULT 0,
    availability_status TEXT NOT NULL DEFAULT 'available',
    last_verified_at INTEGER NOT NULL,
    expires_at INTEGER,
    UNIQUE(provider, provider_track_id)
  );
  CREATE INDEX IF NOT EXISTS track_sources_track_idx ON track_sources(track_id);

  CREATE TABLE IF NOT EXISTS api_cache (
    cache_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS api_cache_expires_idx ON api_cache(expires_at);

  CREATE TABLE IF NOT EXISTS lyrics (
    track_id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    granularity TEXT NOT NULL,
    language TEXT,
    confidence REAL,
    lines_json TEXT NOT NULL,
    rights_status TEXT NOT NULL DEFAULT 'permitted',
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS universal_song_lyrics (
    id TEXT PRIMARY KEY,
    track_id TEXT,
    audio_sha256 TEXT,
    normalized_artist TEXT NOT NULL DEFAULT '',
    normalized_title TEXT NOT NULL DEFAULT '',
    duration_sec INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    granularity TEXT NOT NULL,
    language TEXT,
    confidence REAL,
    model TEXT,
    lines_json TEXT NOT NULL,
    plain_text TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS universal_song_lyrics_sha_idx
    ON universal_song_lyrics(audio_sha256)
    WHERE audio_sha256 IS NOT NULL AND audio_sha256 != '';
  CREATE INDEX IF NOT EXISTS universal_song_lyrics_song_idx
    ON universal_song_lyrics(normalized_artist, normalized_title);
  CREATE INDEX IF NOT EXISTS universal_song_lyrics_title_idx
    ON universal_song_lyrics(normalized_title);
  CREATE INDEX IF NOT EXISTS universal_song_lyrics_track_idx
    ON universal_song_lyrics(track_id)
    WHERE track_id IS NOT NULL AND track_id != '';

  CREATE TABLE IF NOT EXISTS lyrics_jobs (
    id TEXT PRIMARY KEY,
    track_id TEXT NOT NULL,
    requested_by_user_id TEXT,
    status TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    audio_path TEXT NOT NULL,
    consent_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lyrics_jobs_status_idx ON lyrics_jobs(status, created_at);
  DROP INDEX IF EXISTS lyrics_jobs_active_track_idx;
  CREATE UNIQUE INDEX IF NOT EXISTS lyrics_jobs_active_track_idx
    ON lyrics_jobs(track_id)
    WHERE status IN ('pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating');

  CREATE TABLE IF NOT EXISTS provider_health (
    provider TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    last_success_at INTEGER,
    last_error_at INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL
  );
`);

migrateLegacyCatalogIfNeeded();

function migrateLegacyCatalogIfNeeded(): void {
  if (config.universalDbPath === ':memory:') return;
  if (!existsSync(config.legacyDbPath) || config.legacyDbPath === config.universalDbPath) return;
  const countRow = universalDb.prepare('SELECT COUNT(*) AS count FROM tracks').get() as { count: number };
  if (countRow.count > 0) return;

  try {
    const legacy = new DatabaseSync(config.legacyDbPath, { readOnly: true });
    try {
      const legacyTracks = legacy.prepare('SELECT metadata_json FROM tracks').all() as Array<{ metadata_json: string }>;
      const parsed: CatalogTrack[] = [];
      for (const row of legacyTracks) {
        try {
          parsed.push(JSON.parse(row.metadata_json) as CatalogTrack);
        } catch {
          // Skip malformed legacy row
        }
      }
      if (parsed.length) saveCatalogTracks(parsed);

      const legacyLyrics = legacy.prepare(
        'SELECT track_id, source, status, granularity, language, confidence, lines_json, updated_at FROM lyrics',
      ).all() as Array<{
        track_id: string;
        source: string;
        status: string;
        granularity: string;
        language: string | null;
        confidence: number | null;
        lines_json: string;
        updated_at: number;
      }>;
      const insertLyrics = universalDb.prepare(`
        INSERT OR IGNORE INTO lyrics(track_id, source, status, granularity, language, confidence, lines_json, rights_status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'permitted', ?)
      `);
      for (const row of legacyLyrics) {
        if (row.track_id.includes(':')) {
          insertLyrics.run(
            row.track_id,
            row.source,
            row.status,
            row.granularity,
            row.language,
            row.confidence,
            row.lines_json,
            row.updated_at,
          );
        }
      }
    } finally {
      legacy.close();
    }
  } catch {
    // Non-fatal if legacy DB is absent or unreadable
  }
}

export function normalizeText(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function cacheGet<T>(key: string): T | null {
  const row = universalDb.prepare('SELECT value_json, expires_at FROM api_cache WHERE cache_key = ?').get(key) as
    | { value_json: string; expires_at: number }
    | undefined;
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    universalDb.prepare('DELETE FROM api_cache WHERE cache_key = ?').run(key);
    return null;
  }
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

export function cacheSet(key: string, value: unknown, ttlMs: number): void {
  universalDb.prepare(`
    INSERT INTO api_cache(cache_key, value_json, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET value_json = excluded.value_json, expires_at = excluded.expires_at
  `).run(key, JSON.stringify(value), Date.now() + ttlMs);
}

export function purgeExpiredCache(): number {
  const res = universalDb.prepare('DELETE FROM api_cache WHERE expires_at <= ?').run(Date.now());
  return Number(res.changes);
}

export function saveCatalogTracks(tracks: CatalogTrack[]): void {
  if (!tracks.length) return;
  const now = Date.now();
  const saveTrack = universalDb.prepare(`
    INSERT INTO tracks(
      id, provider, provider_track_id, provider_artist_id, provider_album_id,
      title, normalized_title, artist, normalized_artist, album, duration_ms,
      language, searchable_text, streamable, explicit, catalog_status, metadata_json,
      last_verified_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
    ON CONFLICT(provider, provider_track_id) DO UPDATE SET
      provider_artist_id = excluded.provider_artist_id,
      provider_album_id = excluded.provider_album_id,
      title = excluded.title,
      normalized_title = excluded.normalized_title,
      artist = excluded.artist,
      normalized_artist = excluded.normalized_artist,
      album = excluded.album,
      duration_ms = excluded.duration_ms,
      language = excluded.language,
      searchable_text = excluded.searchable_text,
      streamable = excluded.streamable,
      explicit = excluded.explicit,
      metadata_json = excluded.metadata_json,
      last_verified_at = excluded.last_verified_at,
      updated_at = excluded.updated_at
  `);
  const saveArtist = universalDb.prepare(`
    INSERT INTO artists(id, provider, provider_artist_id, name, normalized_name, image_url, profile_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_artist_id) DO UPDATE SET
      name = excluded.name,
      normalized_name = excluded.normalized_name,
      image_url = COALESCE(excluded.image_url, artists.image_url),
      profile_url = COALESCE(excluded.profile_url, artists.profile_url),
      updated_at = excluded.updated_at
  `);
  const saveAlbum = universalDb.prepare(`
    INSERT INTO albums(id, provider, provider_album_id, provider_artist_id, name, normalized_name, artist, artwork_url, release_date, release_mbid, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_album_id) DO UPDATE SET
      provider_artist_id = excluded.provider_artist_id,
      name = excluded.name,
      normalized_name = excluded.normalized_name,
      artist = excluded.artist,
      artwork_url = COALESCE(excluded.artwork_url, albums.artwork_url),
      release_date = COALESCE(excluded.release_date, albums.release_date),
      release_mbid = COALESCE(excluded.release_mbid, albums.release_mbid),
      updated_at = excluded.updated_at
  `);
  const saveTrackArtist = universalDb.prepare(`
    INSERT OR IGNORE INTO track_artists(track_id, artist_id, artist_role, display_order)
    VALUES (?, ?, 'primary', 0)
  `);
  const saveAlbumTrack = universalDb.prepare(`
    INSERT OR IGNORE INTO album_tracks(album_id, track_id, disc_number, track_number)
    VALUES (?, ?, 1, 1)
  `);
  const saveTrackSource = universalDb.prepare(`
    INSERT INTO track_sources(
      id, track_id, provider, provider_track_id, provider_item_id,
      source_url, duration_ms, license, license_url, stream_allowed,
      transcribe_allowed, availability_status, last_verified_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?)
    ON CONFLICT(provider, provider_track_id) DO UPDATE SET
      source_url = excluded.source_url,
      duration_ms = excluded.duration_ms,
      license = excluded.license,
      license_url = excluded.license_url,
      stream_allowed = excluded.stream_allowed,
      transcribe_allowed = excluded.transcribe_allowed,
      last_verified_at = excluded.last_verified_at
  `);

  universalDb.exec('BEGIN');
  try {
    for (const track of tracks) {
      const durationMs = track.duration != null && Number.isFinite(track.duration)
        ? Math.round(track.duration * 1000)
        : null;
      const searchStr = [
        track.title,
        track.artist,
        track.album ?? '',
        ...track.genres,
        ...track.moods,
        ...track.tags,
      ].join(' ').toLowerCase();

      saveTrack.run(
        track.id,
        track.provider,
        track.providerTrackId,
        track.providerArtistId,
        track.providerAlbumId,
        track.title,
        normalizeText(track.title),
        track.artist,
        normalizeText(track.artist),
        track.album,
        durationMs,
        track.language,
        searchStr,
        track.streamable ? 1 : 0,
        track.explicit ? 1 : 0,
        JSON.stringify(track),
        now,
        now,
      );

      saveTrackSource.run(
        track.id,
        track.id,
        track.provider,
        track.providerTrackId,
        track.provider === 'archive' ? track.providerTrackId.split('::')[0] ?? null : null,
        track.sourceUrl,
        durationMs,
        track.license,
        track.licenseUrl,
        track.streamable && !track.explicit ? 1 : 0,
        track.transcriptionEligible ? 1 : 0,
        now,
      );

      if (track.providerArtistId) {
        const artistId = `${track.provider}:${track.providerArtistId}`;
        saveArtist.run(
          artistId,
          track.provider,
          track.providerArtistId,
          track.artist,
          normalizeText(track.artist),
          track.artistImage,
          null,
          now,
        );
        saveTrackArtist.run(track.id, artistId);
      }

      if (track.providerAlbumId && track.album) {
        const albumId = `${track.provider}:${track.providerAlbumId}`;
        saveAlbum.run(
          albumId,
          track.provider,
          track.providerAlbumId,
          track.providerArtistId,
          track.album,
          normalizeText(track.album),
          track.artist,
          track.artwork,
          track.releaseDate,
          track.musicBrainzReleaseId,
          now,
        );
        saveAlbumTrack.run(albumId, track.id);
      }
    }
    universalDb.exec('COMMIT');
  } catch (error) {
    universalDb.exec('ROLLBACK');
    throw error;
  }
}

export function getSavedTrack(id: string): CatalogTrack | null {
  const row = universalDb.prepare('SELECT metadata_json FROM tracks WHERE id = ?').get(id) as
    | { metadata_json: string }
    | undefined;
  return row ? JSON.parse(row.metadata_json) as CatalogTrack : null;
}

export function querySavedCatalogTracks(
  kind: 'search' | 'trending',
  query: string,
  offset: number,
  limit: number,
): { items: CatalogTrack[]; totalMatches: number } {
  const cleanLimit = Math.min(200, Math.max(1, limit));
  const cleanOffset = Math.max(0, offset);
  if (kind === 'trending') {
    const countRow = universalDb.prepare(
      'SELECT COUNT(*) AS count FROM tracks WHERE streamable = 1 AND explicit = 0',
    ).get() as { count: number };
    const rows = universalDb.prepare(`
      SELECT metadata_json FROM tracks
      WHERE streamable = 1 AND explicit = 0
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?
    `).all(cleanLimit, cleanOffset) as Array<{ metadata_json: string }>;
    return {
      items: rows.map((row) => JSON.parse(row.metadata_json) as CatalogTrack),
      totalMatches: countRow.count,
    };
  }

  const pattern = `%${query.trim().toLowerCase().replace(/[%_\\]/g, '\\$&')}%`;
  const countRow = universalDb.prepare(`
    SELECT COUNT(*) AS count FROM tracks
    WHERE streamable = 1 AND explicit = 0 AND searchable_text LIKE ? ESCAPE '\\'
  `).get(pattern) as { count: number };
  const rows = universalDb.prepare(`
    SELECT metadata_json FROM tracks
    WHERE streamable = 1 AND explicit = 0 AND searchable_text LIKE ? ESCAPE '\\'
    ORDER BY updated_at DESC
    LIMIT ? OFFSET ?
  `).all(pattern, cleanLimit, cleanOffset) as Array<{ metadata_json: string }>;
  return {
    items: rows.map((row) => JSON.parse(row.metadata_json) as CatalogTrack),
    totalMatches: countRow.count,
  };
}

export function getCatalogStats(): {
  fetchedRecords: number;
  uniqueSongs: number;
  eligiblePlayable: number;
  withArtwork: number;
  confirmedEnglish: number;
  byProvider: Record<ProviderName, number>;
} {
  const byProvider: Record<ProviderName, number> = {
    openverse: 0,
    archive: 0,
    audius: 0,
    jamendo: 0,
  };
  const providerRows = universalDb.prepare(
    'SELECT provider, COUNT(*) AS count FROM tracks GROUP BY provider',
  ).all() as Array<{ provider: ProviderName; count: number }>;
  let fetchedRecords = 0;
  for (const row of providerRows) {
    if (row.provider in byProvider) byProvider[row.provider] = row.count;
    fetchedRecords += row.count;
  }

  const uniqueRow = universalDb.prepare(`
    SELECT
      COUNT(DISTINCT normalized_title || char(0) || normalized_artist) AS uniqueSongs,
      COUNT(DISTINCT CASE WHEN streamable = 1 AND explicit = 0 THEN normalized_title || char(0) || normalized_artist END) AS eligiblePlayable,
      COUNT(DISTINCT CASE WHEN language = 'en' THEN normalized_title || char(0) || normalized_artist END) AS confirmedEnglish
    FROM tracks
  `).get() as { uniqueSongs: number; eligiblePlayable: number; confirmedEnglish: number };

  const artRows = universalDb.prepare(`
    SELECT COUNT(*) AS withArtwork FROM (
      SELECT normalized_title, normalized_artist,
        MAX(CASE WHEN json_extract(metadata_json, '$.artwork') IS NOT NULL AND json_extract(metadata_json, '$.artwork') != '' THEN 1 ELSE 0 END) AS has_art
      FROM tracks
      GROUP BY normalized_title, normalized_artist
    ) WHERE has_art = 1
  `).get() as { withArtwork: number };

  return {
    fetchedRecords,
    uniqueSongs: uniqueRow.uniqueSongs ?? 0,
    eligiblePlayable: uniqueRow.eligiblePlayable ?? 0,
    withArtwork: artRows.withArtwork ?? 0,
    confirmedEnglish: uniqueRow.confirmedEnglish ?? 0,
    byProvider,
  };
}

export function saveArtist(artist: ProviderArtist): void {
  universalDb.prepare(`
    INSERT INTO artists(id, provider, provider_artist_id, name, normalized_name, image_url, profile_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_artist_id) DO UPDATE SET
      name = excluded.name,
      normalized_name = excluded.normalized_name,
      image_url = COALESCE(excluded.image_url, artists.image_url),
      profile_url = COALESCE(excluded.profile_url, artists.profile_url),
      updated_at = excluded.updated_at
  `).run(
    artist.id,
    artist.provider,
    artist.providerArtistId,
    artist.name,
    normalizeText(artist.name),
    artist.image,
    artist.url,
    Date.now(),
  );
}

export function saveAlbum(album: ProviderAlbum): void {
  universalDb.prepare(`
    INSERT INTO albums(id, provider, provider_album_id, provider_artist_id, name, normalized_name, artist, artwork_url, release_date, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_album_id) DO UPDATE SET
      provider_artist_id = excluded.provider_artist_id,
      name = excluded.name,
      normalized_name = excluded.normalized_name,
      artist = excluded.artist,
      artwork_url = COALESCE(excluded.artwork_url, albums.artwork_url),
      release_date = COALESCE(excluded.release_date, albums.release_date),
      updated_at = excluded.updated_at
  `).run(
    album.id,
    album.provider,
    album.providerAlbumId,
    album.providerArtistId,
    album.name,
    normalizeText(album.name),
    album.artist,
    album.artwork,
    album.releaseDate,
    Date.now(),
  );
}

export function getSavedArtist(id: string): ProviderArtist | null {
  const row = universalDb.prepare(`
    SELECT id, provider, provider_artist_id AS providerArtistId, name,
      image_url AS image, profile_url AS url FROM artists WHERE id = ?
  `).get(id) as ProviderArtist | undefined;
  return row ?? null;
}

export function getSavedAlbum(id: string): ProviderAlbum | null {
  const row = universalDb.prepare(`
    SELECT id, provider, provider_album_id AS providerAlbumId,
      provider_artist_id AS providerArtistId, name, artist,
      artwork_url AS artwork, release_date AS releaseDate
    FROM albums WHERE id = ?
  `).get(id) as ProviderAlbum | undefined;
  return row ?? null;
}

export function recordProviderHealth(provider: ProviderName, ok: boolean, error?: string): void {
  const now = Date.now();
  universalDb.prepare(`
    INSERT INTO provider_health(provider, status, last_success_at, last_error_at, last_error, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider) DO UPDATE SET
      status = excluded.status,
      last_success_at = COALESCE(excluded.last_success_at, provider_health.last_success_at),
      last_error_at = COALESCE(excluded.last_error_at, provider_health.last_error_at),
      last_error = excluded.last_error,
      updated_at = excluded.updated_at
  `).run(
    provider,
    ok ? 'healthy' : 'degraded',
    ok ? now : null,
    ok ? null : now,
    ok ? null : (error ?? 'Provider request failed').slice(0, 300),
    now,
  );
}
