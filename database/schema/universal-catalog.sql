-- Universal Music Catalog Database Schema
-- Domain: Shared, license-verified public music catalog, normalized artists/albums/sources,
-- shared artwork/enrichment cache, and shared permitted lyrics.
-- Strictly isolated from Private User Database (private-user.sql).

PRAGMA foreign_keys = ON;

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
