import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CatalogTrack, ProviderAlbum, ProviderArtist, ProviderName } from './types.ts';

const configuredPath = process.env.SONGWRAP_DB_PATH;
const databasePath = configuredPath
  ? configuredPath === ':memory:' ? ':memory:' : resolve(configuredPath)
  : resolve(process.cwd(), 'data', 'songwrap.sqlite');

if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

export const db = new DatabaseSync(databasePath);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS artists (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_artist_id TEXT NOT NULL,
    name TEXT NOT NULL,
    image_url TEXT,
    profile_url TEXT,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider, provider_artist_id)
  );
  CREATE TABLE IF NOT EXISTS albums (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_album_id TEXT NOT NULL,
    provider_artist_id TEXT,
    name TEXT NOT NULL,
    artist TEXT,
    artwork_url TEXT,
    release_date TEXT,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider, provider_album_id)
  );
  CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_track_id TEXT NOT NULL,
    provider_artist_id TEXT,
    provider_album_id TEXT,
    metadata_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider, provider_track_id)
  );
  CREATE INDEX IF NOT EXISTS tracks_artist_idx ON tracks(provider, provider_artist_id);
  CREATE INDEX IF NOT EXISTS tracks_album_idx ON tracks(provider, provider_album_id);
  CREATE TABLE IF NOT EXISTS api_cache (
    cache_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lyrics (
    track_id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    granularity TEXT NOT NULL,
    language TEXT,
    confidence REAL,
    lines_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lyrics_jobs (
    id TEXT PRIMARY KEY,
    track_id TEXT NOT NULL,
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
`);

export function cacheGet<T>(key: string): T | null {
  const row = db.prepare('SELECT value_json, expires_at FROM api_cache WHERE cache_key = ?').get(key) as
    | { value_json: string; expires_at: number }
    | undefined;
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    db.prepare('DELETE FROM api_cache WHERE cache_key = ?').run(key);
    return null;
  }
  return JSON.parse(row.value_json) as T;
}

export function cacheSet(key: string, value: unknown, ttlMs: number): void {
  db.prepare(`
    INSERT INTO api_cache(cache_key, value_json, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET value_json = excluded.value_json, expires_at = excluded.expires_at
  `).run(key, JSON.stringify(value), Date.now() + ttlMs);
}

export function saveCatalogTracks(tracks: CatalogTrack[]): void {
  const now = Date.now();
  const saveTrack = db.prepare(`
    INSERT INTO tracks(id, provider, provider_track_id, provider_artist_id, provider_album_id, metadata_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_track_id) DO UPDATE SET
      provider_artist_id = excluded.provider_artist_id,
      provider_album_id = excluded.provider_album_id,
      metadata_json = excluded.metadata_json,
      updated_at = excluded.updated_at
  `);
  const saveArtist = db.prepare(`
    INSERT INTO artists(id, provider, provider_artist_id, name, image_url, profile_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_artist_id) DO UPDATE SET
      name = excluded.name, image_url = excluded.image_url, profile_url = excluded.profile_url, updated_at = excluded.updated_at
  `);
  const saveAlbum = db.prepare(`
    INSERT INTO albums(id, provider, provider_album_id, provider_artist_id, name, artist, artwork_url, release_date, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_album_id) DO UPDATE SET
      provider_artist_id = excluded.provider_artist_id, name = excluded.name, artist = excluded.artist,
      artwork_url = excluded.artwork_url, release_date = excluded.release_date, updated_at = excluded.updated_at
  `);
  db.exec('BEGIN');
  try {
    for (const track of tracks) {
      saveTrack.run(
        track.id, track.provider, track.providerTrackId, track.providerArtistId,
        track.providerAlbumId, JSON.stringify(track), now,
      );
      if (track.providerArtistId) {
        saveArtist.run(
          `${track.provider}:${track.providerArtistId}`, track.provider, track.providerArtistId,
          track.artist, track.artistImage, null, now,
        );
      }
      if (track.providerAlbumId && track.album) {
        saveAlbum.run(
          `${track.provider}:${track.providerAlbumId}`, track.provider, track.providerAlbumId,
          track.providerArtistId, track.album, track.artist, track.artwork, track.releaseDate, now,
        );
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function getSavedTrack(id: string): CatalogTrack | null {
  const row = db.prepare('SELECT metadata_json FROM tracks WHERE id = ?').get(id) as
    | { metadata_json: string }
    | undefined;
  return row ? JSON.parse(row.metadata_json) as CatalogTrack : null;
}

export function getSavedCatalogTracks(limit = 10_000): CatalogTrack[] {
  const rows = db.prepare(
    'SELECT metadata_json FROM tracks ORDER BY updated_at DESC LIMIT ?',
  ).all(Math.min(10_000, Math.max(1, limit))) as Array<{ metadata_json: string }>;
  return rows.map((row) => JSON.parse(row.metadata_json) as CatalogTrack);
}

export function getCatalogStats(): {
  fetchedRecords: number;
  uniqueSongs: number;
  eligiblePlayable: number;
  withArtwork: number;
  confirmedEnglish: number;
  byProvider: Record<ProviderName, number>;
} {
  const tracks = getSavedCatalogTracks();
  const unique = new Map<string, CatalogTrack>();
  const byProvider: Record<ProviderName, number> = {
    openverse: 0,
    archive: 0,
    audius: 0,
    jamendo: 0,
  };
  for (const track of tracks) {
    byProvider[track.provider] += 1;
    const key = `${track.title.trim().toLowerCase()}\u0000${track.artist.trim().toLowerCase()}`;
    if (!unique.has(key)) unique.set(key, track);
  }
  const songs = [...unique.values()];
  const permitted = songs.filter((track) => {
    if (!track.streamable || track.explicit) return false;
    if (track.provider === 'audius') return true;
    const license = `${track.license ?? ''} ${track.licenseUrl ?? ''}`.toLowerCase();
    return !/\b(nc|nd|noncommercial|no.?derivatives)\b/.test(license)
      && /\b(cc0|pdm|public.?domain|by|by-sa)\b/.test(license);
  });
  return {
    fetchedRecords: tracks.length,
    uniqueSongs: songs.length,
    eligiblePlayable: permitted.length,
    withArtwork: songs.filter((track) => !!track.artwork).length,
    confirmedEnglish: songs.filter((track) => track.language === 'en').length,
    byProvider,
  };
}

export function saveArtist(artist: ProviderArtist): void {
  db.prepare(`
    INSERT INTO artists(id, provider, provider_artist_id, name, image_url, profile_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_artist_id) DO UPDATE SET
      name = excluded.name, image_url = excluded.image_url, profile_url = excluded.profile_url, updated_at = excluded.updated_at
  `).run(
    artist.id, artist.provider, artist.providerArtistId, artist.name, artist.image, artist.url, Date.now(),
  );
}

export function saveAlbum(album: ProviderAlbum): void {
  db.prepare(`
    INSERT INTO albums(id, provider, provider_album_id, provider_artist_id, name, artist, artwork_url, release_date, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_album_id) DO UPDATE SET
      provider_artist_id = excluded.provider_artist_id, name = excluded.name, artist = excluded.artist,
      artwork_url = excluded.artwork_url, release_date = excluded.release_date, updated_at = excluded.updated_at
  `).run(
    album.id, album.provider, album.providerAlbumId, album.providerArtistId,
    album.name, album.artist, album.artwork, album.releaseDate, Date.now(),
  );
}

export function getSavedArtist(id: string): ProviderArtist | null {
  const row = db.prepare(`
    SELECT id, provider, provider_artist_id AS providerArtistId, name,
      image_url AS image, profile_url AS url FROM artists WHERE id = ?
  `).get(id) as ProviderArtist | undefined;
  return row ?? null;
}

export function getSavedAlbum(id: string): ProviderAlbum | null {
  const row = db.prepare(`
    SELECT id, provider, provider_album_id AS providerAlbumId,
      provider_artist_id AS providerArtistId, name, artist,
      artwork_url AS artwork, release_date AS releaseDate
    FROM albums WHERE id = ?
  `).get(id) as ProviderAlbum | undefined;
  return row ?? null;
}
