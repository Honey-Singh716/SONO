import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config/env.ts';

if (config.privateDbPath !== ':memory:') {
  mkdirSync(dirname(config.privateDbPath), { recursive: true });
}

export const privateDb = new DatabaseSync(config.privateDbPath);
privateDb.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

privateDb.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    phone TEXT NOT NULL,
    phone_normalized TEXT NOT NULL UNIQUE,
    display_name TEXT,
    pin_hash TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    user_agent TEXT,
    ip_address TEXT,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    settings_json TEXT NOT NULL,
    queue_ids_json TEXT NOT NULL DEFAULT '[]',
    queue_index INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS visual_presets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    visual_style TEXT NOT NULL,
    template_id TEXT NOT NULL,
    configuration_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS visual_presets_user_idx ON visual_presets(user_id);

  CREATE TABLE IF NOT EXISTS private_tracks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT,
    year TEXT,
    format TEXT,
    duration REAL,
    waveform_json TEXT,
    audio_storage_key TEXT,
    audio_mime TEXT,
    audio_bytes INTEGER NOT NULL DEFAULT 0,
    artwork_storage_key TEXT,
    artwork_mime TEXT,
    artwork_bytes INTEGER NOT NULL DEFAULT 0,
    style TEXT NOT NULL DEFAULT 'cinematic',
    favorite INTEGER NOT NULL DEFAULT 0,
    lyrics_status TEXT NOT NULL DEFAULT 'none',
    lyrics_meta_json TEXT,
    lyrics_text TEXT,
    lyrics_offset REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS private_tracks_user_idx ON private_tracks(user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS user_catalog_tracks (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_id)
  );

  CREATE TABLE IF NOT EXISTS liked_tracks (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    liked_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_id)
  );
  CREATE INDEX IF NOT EXISTS liked_tracks_user_idx ON liked_tracks(user_id, liked_at DESC);

  CREATE TABLE IF NOT EXISTS playlists (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    artwork_storage_key TEXT,
    artwork_data_url TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    visibility TEXT NOT NULL DEFAULT 'private',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS playlists_owner_idx ON playlists(owner_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, track_id)
  );
  CREATE INDEX IF NOT EXISTS playlist_tracks_order_idx ON playlist_tracks(playlist_id, position);

  CREATE TABLE IF NOT EXISTS listening_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    played_at INTEGER NOT NULL,
    listened_duration_ms INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS listening_history_user_idx ON listening_history(user_id, played_at DESC);

  CREATE TABLE IF NOT EXISTS private_lyrics (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    granularity TEXT NOT NULL,
    language TEXT,
    confidence REAL,
    lines_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_id)
  );

  CREATE TABLE IF NOT EXISTS private_lyrics_jobs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
  CREATE INDEX IF NOT EXISTS private_lyrics_jobs_user_idx ON private_lyrics_jobs(user_id, track_id, created_at DESC);
  DROP INDEX IF EXISTS private_lyrics_jobs_active_idx;
  CREATE UNIQUE INDEX IF NOT EXISTS private_lyrics_jobs_active_idx
    ON private_lyrics_jobs(user_id, track_id)
    WHERE status IN ('pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating');

  CREATE TABLE IF NOT EXISTS storage_quotas (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    used_bytes INTEGER NOT NULL DEFAULT 0,
    quota_bytes INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS security_audit_log (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    user_id TEXT,
    ip_address TEXT,
    detail_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS security_audit_time_idx ON security_audit_log(created_at DESC);
`);

for (const statement of [
  'ALTER TABLE private_tracks ADD COLUMN genre TEXT',
  "ALTER TABLE private_tracks ADD COLUMN source_type TEXT NOT NULL DEFAULT 'upload'",
  "ALTER TABLE private_tracks ADD COLUMN metadata_status TEXT NOT NULL DEFAULT 'ready'",
]) {
  try { privateDb.exec(statement); } catch { /* column already present */ }
}

export function auditSecurityEvent(
  eventType: string,
  userId: string | null,
  ipAddress: string | null,
  detail: Record<string, unknown>,
): void {
  try {
    privateDb.prepare(`
      INSERT INTO security_audit_log(id, event_type, user_id, ip_address, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), eventType, userId, ipAddress, JSON.stringify(detail), Date.now());
  } catch {
    // Audit logging must not crash callers
  }
}

export function purgeExpiredSessions(): number {
  const res = privateDb.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  return Number(res.changes);
}
