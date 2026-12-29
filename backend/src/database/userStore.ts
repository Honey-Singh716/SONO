import { config } from '../config/env.ts';
import { ApiError } from '../utils/http.ts';
import { logError } from '../utils/logger.ts';
import { privateDb } from './privateDb.ts';
import { requireSupabase, supabaseEnabled } from './supabase.ts';
import type { Playlist, Track, VisualPreset } from '../../../shared/types/index.ts';

/**
 * User-data store abstraction.
 *
 * Two interchangeable backends behind one async API:
 *  - SQLite (privateDb) — default for local dev and tests.
 *  - Supabase Postgres   — when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set.
 *
 * The service-role key bypasses RLS, so every Supabase query below filters by
 * the server-verified userId explicitly. IDs stay TEXT (not uuid) because
 * client-supplied track/playlist IDs are validated hex strings, not UUIDs.
 * Timestamps are BIGINT epoch milliseconds everywhere.
 */

export interface TrackRow {
  id: string;
  user_id: string;
  title: string;
  artist: string;
  album: string | null;
  year: string | null;
  format: string | null;
  duration: number | null;
  waveform_json: string | null;
  audio_storage_key: string | null;
  audio_mime: string | null;
  audio_bytes: number;
  artwork_storage_key: string | null;
  artwork_mime: string | null;
  artwork_bytes: number;
  style: string;
  favorite: number | boolean;
  lyrics_status: string;
  lyrics_meta_json: string | null;
  lyrics_text: string | null;
  lyrics_offset: number;
  genre: string | null;
  source_type: string;
  metadata_status: string;
  created_at: number;
  updated_at: number;
}

export interface TrackLyricsRow {
  user_id?: string;
  track_id: string;
  source: string;
  status: string;
  granularity: string;
  language: string | null;
  confidence: number | null;
  lines_json: string;
  updated_at: number;
}

export interface PrefRow {
  settings_json: string | null;
  queue_ids_json: string | null;
  queue_index: number | null;
  updated_at?: number;
}

export interface PresetRow {
  configuration_json: string;
}

export interface CatalogTrackRow {
  track_id: string;
  metadata_json: string;
}

export interface PlaylistRow {
  id: string;
  owner_id: string;
  name: string;
  description: string | null;
  artwork_data_url: string | null;
  artwork_storage_key?: string | null;
  favorite: number | boolean;
  visibility: string;
  created_at: number;
  updated_at: number;
}

export interface QuotaRow {
  used_bytes: number;
  quota_bytes: number;
}

/* ------------------------------------------------------------------ */
/* SQLite backend (existing privateDb tables)                          */
/* ------------------------------------------------------------------ */

const sqlite = {
  async ensureAccount(user: { id: string; phone: string; displayName: string | null; createdAt: number }): Promise<void> {
    void user; // account lives in SQLite `users` already — nothing extra needed
  },

  async getPreferences(userId: string): Promise<PrefRow | null> {
    const row = privateDb.prepare(
      'SELECT settings_json, queue_ids_json, queue_index, updated_at FROM user_preferences WHERE user_id = ?',
    ).get(userId) as PrefRow | undefined;
    return row ?? null;
  },

  async upsertPreferences(userId: string, settingsJson: string, queueIdsJson: string, queueIndex: number): Promise<void> {
    privateDb.prepare(`
      INSERT INTO user_preferences(user_id, settings_json, queue_ids_json, queue_index, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        settings_json = excluded.settings_json,
        queue_ids_json = excluded.queue_ids_json,
        queue_index = excluded.queue_index,
        updated_at = excluded.updated_at
    `).run(userId, settingsJson, queueIdsJson, queueIndex, Date.now());
  },

  async listPresets(userId: string): Promise<PresetRow[]> {
    return privateDb.prepare(
      'SELECT configuration_json FROM visual_presets WHERE user_id = ? ORDER BY created_at DESC',
    ).all(userId) as unknown as PresetRow[];
  },

  async savePreset(userId: string, preset: VisualPreset, now: number): Promise<void> {
    privateDb.exec('BEGIN');
    try {
      privateDb.prepare('DELETE FROM visual_presets WHERE user_id = ? AND lower(name) = lower(?)').run(userId, preset.name);
      privateDb.prepare(`
        INSERT INTO visual_presets(id, user_id, name, visual_style, template_id, configuration_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(preset.id, userId, preset.name, preset.visualStyle, preset.lyricTemplate, JSON.stringify(preset), preset.createdAt, now);
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  },

  async deletePreset(userId: string, presetId: string): Promise<void> {
    privateDb.prepare('DELETE FROM visual_presets WHERE id = ? AND user_id = ?').run(presetId, userId);
  },

  async listPrivateTracks(userId: string): Promise<TrackRow[]> {
    return privateDb.prepare(
      'SELECT * FROM private_tracks WHERE user_id = ? ORDER BY created_at DESC',
    ).all(userId) as unknown as TrackRow[];
  },

  async listPrivateLyricsForUser(userId: string): Promise<TrackLyricsRow[]> {
    return privateDb.prepare(`
      SELECT user_id, track_id, source, status, granularity, language, confidence, lines_json, updated_at
      FROM private_lyrics WHERE user_id = ?
    `).all(userId) as unknown as TrackLyricsRow[];
  },

  async getPrivateTrack(userId: string, trackId: string): Promise<TrackRow | null> {
    const row = privateDb.prepare(
      'SELECT * FROM private_tracks WHERE id = ? AND user_id = ?',
    ).get(trackId, userId) as TrackRow | undefined;
    return row ?? null;
  },

  async findTrackOwner(trackId: string): Promise<{ id: string; user_id: string } | null> {
    const row = privateDb.prepare('SELECT id, user_id FROM private_tracks WHERE id = ?').get(trackId) as
      | { id: string; user_id: string }
      | undefined;
    return row ?? null;
  },

  async getPrivateTrackMeta(userId: string, trackId: string): Promise<{ artist: string; title: string; duration: number | null } | null> {
    const row = privateDb.prepare(
      'SELECT artist, title, duration FROM private_tracks WHERE user_id = ? AND id = ? LIMIT 1',
    ).get(userId, trackId) as { artist: string; title: string; duration: number | null } | undefined;
    return row ?? null;
  },

  async insertPrivateTrack(row: TrackRow): Promise<void> {
    privateDb.prepare(`
      INSERT INTO private_tracks(
        id, user_id, title, artist, album, year, format, duration, waveform_json,
        audio_storage_key, audio_mime, audio_bytes,
        artwork_storage_key, artwork_mime, artwork_bytes,
        style, favorite, lyrics_status, lyrics_meta_json, lyrics_text, lyrics_offset,
        genre, source_type, metadata_status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id, row.user_id, row.title, row.artist, row.album, row.year, row.format,
      row.duration, row.waveform_json, row.audio_storage_key, row.audio_mime, row.audio_bytes,
      row.artwork_storage_key, row.artwork_mime, row.artwork_bytes,
      row.style, row.favorite ? 1 : 0, row.lyrics_status, row.lyrics_meta_json,
      row.lyrics_text, row.lyrics_offset, row.genre, row.source_type || 'upload', row.metadata_status || 'ready',
      row.created_at, row.updated_at,
    );
  },

  async updatePrivateTrackMeta(userId: string, trackId: string, fields: Record<string, unknown>, now: number): Promise<void> {
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [key, value] of Object.entries(fields)) {
      sets.push(`${key} = ?`);
      vals.push(value);
    }
    sets.push('updated_at = ?');
    vals.push(now, trackId, userId);
    privateDb.prepare(`UPDATE private_tracks SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...(vals as never[]));
  },

  async updateArtworkMeta(userId: string, trackId: string, key: string, mime: string, bytes: number, now: number): Promise<void> {
    privateDb.prepare(`
      UPDATE private_tracks SET artwork_storage_key = ?, artwork_mime = ?, artwork_bytes = ?, updated_at = ?
      WHERE id = ? AND user_id = ?
    `).run(key, mime, bytes, now, trackId, userId);
  },

  async upsertPrivateLyrics(userId: string, rec: {
    trackId: string; source: string; status: string; granularity: string;
    language: string | null; confidence: number | null; linesJson: string; updatedAt: number;
  }): Promise<void> {
    privateDb.prepare(`
      INSERT INTO private_lyrics(user_id, track_id, source, status, granularity, language, confidence, lines_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, track_id) DO UPDATE SET
        source = excluded.source, status = excluded.status, granularity = excluded.granularity,
        language = excluded.language, confidence = excluded.confidence,
        lines_json = excluded.lines_json, updated_at = excluded.updated_at
    `).run(userId, rec.trackId, rec.source, rec.status, rec.granularity, rec.language, rec.confidence, rec.linesJson, rec.updatedAt);
  },

  async getPrivateLyrics(userId: string, trackId: string): Promise<TrackLyricsRow | null> {
    const row = privateDb.prepare(`
      SELECT user_id, track_id, source, status, granularity, language, confidence, lines_json, updated_at
      FROM private_lyrics WHERE user_id = ? AND track_id = ?
    `).get(userId, trackId) as TrackLyricsRow | undefined;
    return row ?? null;
  },

  async deletePrivateLyrics(userId: string, trackId: string): Promise<void> {
    privateDb.prepare('DELETE FROM private_lyrics WHERE user_id = ? AND track_id = ?').run(userId, trackId);
  },

  async deletePrivateTrackCascade(userId: string, trackId: string): Promise<void> {
    privateDb.exec('BEGIN');
    try {
      privateDb.prepare('DELETE FROM private_tracks WHERE id = ? AND user_id = ?').run(trackId, userId);
      privateDb.prepare('DELETE FROM private_lyrics WHERE user_id = ? AND track_id = ?').run(userId, trackId);
      privateDb.prepare('DELETE FROM liked_tracks WHERE user_id = ? AND track_id = ?').run(userId, trackId);
      privateDb.prepare(`
        DELETE FROM playlist_tracks WHERE track_id = ? AND playlist_id IN (SELECT id FROM playlists WHERE owner_id = ?)
      `).run(trackId, userId);
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  },

  async deleteLiked(userId: string, trackId: string): Promise<void> {
    privateDb.prepare('DELETE FROM liked_tracks WHERE user_id = ? AND track_id = ?').run(userId, trackId);
  },

  async setTrackFavoriteFlag(userId: string, trackId: string, favorite: boolean, now: number): Promise<void> {
    privateDb.prepare(
      'UPDATE private_tracks SET favorite = ?, updated_at = ? WHERE id = ? AND user_id = ?',
    ).run(favorite ? 1 : 0, now, trackId, userId);
  },

  async listCatalogTracks(userId: string): Promise<CatalogTrackRow[]> {
    return privateDb.prepare(
      'SELECT track_id, metadata_json FROM user_catalog_tracks WHERE user_id = ? ORDER BY added_at DESC',
    ).all(userId) as unknown as CatalogTrackRow[];
  },

  async upsertCatalogTracks(userId: string, tracks: Track[]): Promise<void> {
    if (!tracks.length) return;
    const now = Date.now();
    const stmt = privateDb.prepare(`
      INSERT INTO user_catalog_tracks(user_id, track_id, metadata_json, added_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, track_id) DO UPDATE SET metadata_json = excluded.metadata_json
    `);
    privateDb.exec('BEGIN');
    try {
      for (const track of tracks) {
        if (!track?.id || track.id.length > 300) continue;
        stmt.run(userId, track.id, JSON.stringify(track), now);
      }
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  },

  async listLikedIds(userId: string): Promise<string[]> {
    const rows = privateDb.prepare(
      'SELECT track_id FROM liked_tracks WHERE user_id = ? ORDER BY liked_at DESC',
    ).all(userId) as Array<{ track_id: string }>;
    return rows.map((r) => r.track_id);
  },

  async addLiked(userId: string, trackId: string, now: number): Promise<void> {
    privateDb.prepare(
      'INSERT OR IGNORE INTO liked_tracks(user_id, track_id, liked_at) VALUES (?, ?, ?)',
    ).run(userId, trackId, now);
  },

  async listRecentIds(userId: string, limit: number): Promise<string[]> {
    const rows = privateDb.prepare(`
      SELECT track_id FROM (
        SELECT track_id, MAX(played_at) AS last_played
        FROM listening_history WHERE user_id = ? GROUP BY track_id
      ) ORDER BY last_played DESC LIMIT ?
    `).all(userId, limit) as Array<{ track_id: string }>;
    return rows.map((r) => r.track_id);
  },

  async hasRecentHistory(userId: string): Promise<boolean> {
    const row = privateDb.prepare(
      'SELECT 1 AS x FROM listening_history WHERE user_id = ? LIMIT 1',
    ).get(userId);
    return !!row;
  },

  async recordHistory(userId: string, id: string, trackId: string, playedAt: number, listenedMs: number): Promise<void> {
    privateDb.prepare(`
      INSERT INTO listening_history(id, user_id, track_id, played_at, listened_duration_ms)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, userId, trackId, playedAt, listenedMs);
  },

  async listPlaylists(userId: string): Promise<PlaylistRow[]> {
    return privateDb.prepare(`
      SELECT id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at
      FROM playlists WHERE owner_id = ? ORDER BY created_at DESC
    `).all(userId) as unknown as PlaylistRow[];
  },

  async listPlaylistTrackIds(playlistId: string): Promise<string[]> {
    const rows = privateDb.prepare(
      'SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, added_at ASC',
    ).all(playlistId) as Array<{ track_id: string }>;
    return rows.map((r) => r.track_id);
  },

  async getPlaylistRow(userId: string, playlistId: string): Promise<PlaylistRow | null> {
    const row = privateDb.prepare(`
      SELECT id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at
      FROM playlists WHERE id = ? AND owner_id = ?
    `).get(playlistId, userId) as PlaylistRow | undefined;
    return row ?? null;
  },

  async findPlaylistOwner(playlistId: string): Promise<{ owner_id: string } | null> {
    const row = privateDb.prepare('SELECT owner_id FROM playlists WHERE id = ?').get(playlistId) as
      | { owner_id: string }
      | undefined;
    return row ?? null;
  },

  async insertPlaylist(row: PlaylistRow, trackIds: string[], now: number): Promise<void> {
    privateDb.exec('BEGIN');
    try {
      privateDb.prepare(`
        INSERT INTO playlists(id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'private', ?, ?)
      `).run(row.id, row.owner_id, row.name, row.description, row.artwork_data_url, row.favorite ? 1 : 0, row.created_at, row.updated_at);
      const stmt = privateDb.prepare(`
        INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, added_at)
        VALUES (?, ?, ?, ?)
      `);
      trackIds.forEach((trackId, index) => stmt.run(row.id, trackId, index, now));
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  },

  async updatePlaylist(userId: string, playlistId: string, fields: { name: string; description: string | null; artwork_data_url: string | null; favorite: number }, now: number): Promise<void> {
    privateDb.prepare(`
      UPDATE playlists SET name = ?, description = ?, artwork_data_url = ?, favorite = ?, updated_at = ?
      WHERE id = ? AND owner_id = ?
    `).run(fields.name, fields.description, fields.artwork_data_url, fields.favorite, now, playlistId, userId);
  },

  async deletePlaylist(userId: string, playlistId: string): Promise<boolean> {
    const res = privateDb.prepare('DELETE FROM playlists WHERE id = ? AND owner_id = ?').run(playlistId, userId);
    return Number(res.changes) > 0;
  },

  async maxPlaylistPosition(playlistId: string): Promise<number> {
    const row = privateDb.prepare(
      'SELECT COALESCE(MAX(position), -1) AS maxPos FROM playlist_tracks WHERE playlist_id = ?',
    ).get(playlistId) as { maxPos: number };
    return row.maxPos;
  },

  async insertPlaylistTracks(playlistId: string, entries: Array<{ trackId: string; position: number }>, now: number): Promise<number> {
    const stmt = privateDb.prepare(`
      INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, added_at)
      VALUES (?, ?, ?, ?)
    `);
    let inserted = 0;
    privateDb.exec('BEGIN');
    try {
      for (const e of entries) {
        const res = stmt.run(playlistId, e.trackId, e.position, now);
        if (res.changes) inserted += 1;
      }
      privateDb.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, playlistId);
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
    return inserted;
  },

  async deletePlaylistTracks(playlistId: string, trackIds: string[], now: number): Promise<void> {
    privateDb.exec('BEGIN');
    try {
      const del = privateDb.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?');
      for (const id of trackIds) del.run(playlistId, id);
      const remaining = privateDb.prepare(
        'SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, added_at ASC',
      ).all(playlistId) as Array<{ track_id: string }>;
      const upd = privateDb.prepare('UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?');
      remaining.forEach((row, index) => upd.run(index, playlistId, row.track_id));
      privateDb.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, playlistId);
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  },

  async reorderPlaylistTracks(playlistId: string, orderedTrackIds: string[], now: number): Promise<void> {
    privateDb.exec('BEGIN');
    try {
      const upd = privateDb.prepare('UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?');
      orderedTrackIds.forEach((id, idx) => upd.run(idx, playlistId, id));
      privateDb.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, playlistId);
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  },

  async touchPlaylist(playlistId: string, now: number): Promise<void> {
    privateDb.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, playlistId);
  },

  async privateTrackExistsForUser(userId: string, trackId: string): Promise<boolean> {
    const row = privateDb.prepare('SELECT id FROM private_tracks WHERE id = ? AND user_id = ?').get(trackId, userId);
    return !!row;
  },

  async getQuota(userId: string): Promise<QuotaRow | null> {
    const row = privateDb.prepare('SELECT used_bytes, quota_bytes FROM storage_quotas WHERE user_id = ?').get(userId) as
      | QuotaRow
      | undefined;
    return row ?? null;
  },

  async ensureQuotaRow(userId: string, quotaBytes: number, now: number): Promise<void> {
    privateDb.prepare(`
      INSERT OR IGNORE INTO storage_quotas(user_id, used_bytes, quota_bytes, updated_at)
      VALUES (?, 0, ?, ?)
    `).run(userId, quotaBytes, now);
  },

  async addQuota(userId: string, bytes: number, now: number): Promise<void> {
    privateDb.prepare('UPDATE storage_quotas SET used_bytes = used_bytes + ?, updated_at = ? WHERE user_id = ?')
      .run(bytes, now, userId);
  },

  async releaseQuota(userId: string, bytes: number, now: number): Promise<void> {
    privateDb.prepare(
      'UPDATE storage_quotas SET used_bytes = MAX(0, used_bytes - ?), updated_at = ? WHERE user_id = ?',
    ).run(bytes, now, userId);
  },
};

/* ------------------------------------------------------------------ */
/* Supabase Postgres backend                                            */
/* ------------------------------------------------------------------ */

type SB = ReturnType<typeof requireSupabase>;

function sb(): SB {
  return requireSupabase();
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function normalizeTrackRow(row: Record<string, unknown>): TrackRow {
  return {
    ...(row as unknown as TrackRow),
    favorite: row.favorite === true ? 1 : row.favorite === false ? 0 : num(row.favorite),
    audio_bytes: num(row.audio_bytes),
    artwork_bytes: num(row.artwork_bytes),
    lyrics_offset: num(row.lyrics_offset),
    duration: row.duration == null ? null : num(row.duration),
    created_at: num(row.created_at),
    updated_at: num(row.updated_at),
  };
}

function normalizePlaylistRow(row: Record<string, unknown>): PlaylistRow {
  return {
    ...(row as unknown as PlaylistRow),
    favorite: row.favorite === true ? 1 : row.favorite === false ? 0 : num(row.favorite),
    created_at: num(row.created_at),
    updated_at: num(row.updated_at),
  };
}

function throwIfError(error: { message: string } | null, context: string): void {
  if (error) throw new Error(`Supabase ${context}: ${error.message}`);
}

const supabase = {
  async ensureAccount(user: { id: string; phone: string; displayName: string | null; createdAt: number }): Promise<void> {
    const now = Date.now();
    const { error } = await sb().from('sono_users').upsert({
      id: user.id,
      phone: user.phone,
      phone_normalized: user.phone.replace(/[\s\-()]/g, '').trim(),
      display_name: user.displayName,
      created_at: user.createdAt || now,
      updated_at: now,
    }, { onConflict: 'id' });
    if (error?.code === '23505' && error.message.includes('sono_users_phone_normalized_key')) {
      // A sono_users row already owns this phone under a DIFFERENT user id.
      // If that id is not a live SQLite user, the cloud row is an orphan left
      // behind by an account reset or an ephemeral-database wipe — remove it
      // (cascades its user data) and retry once. A live SQLite user with the
      // same phone is a genuine duplicate and stays a 409.
      const phoneNormalized = user.phone.replace(/[\s\-()]/g, '').trim();
      const { data: conflictRow } = await sb().from('sono_users')
        .select('id').eq('phone_normalized', phoneNormalized).maybeSingle();
      const staleId = (conflictRow as { id?: string } | null)?.id;
      const staleIsLive = !!staleId
        && !!privateDb.prepare('SELECT id FROM users WHERE id = ?').get(staleId);
      if (staleId && !staleIsLive) {
        const { error: delErr } = await sb().from('sono_users').delete().eq('id', staleId);
        throwIfError(delErr, 'ensureAccount orphan cleanup');
        const retry = await sb().from('sono_users').upsert({
          id: user.id,
          phone: user.phone,
          phone_normalized: phoneNormalized,
          display_name: user.displayName,
          created_at: user.createdAt || now,
          updated_at: Date.now(),
        }, { onConflict: 'id' });
        throwIfError(retry.error, 'ensureAccount retry');
        return;
      }
      throw new ApiError(
        409,
        'An account for this phone number already exists.',
        'account_exists',
      );
    }
    throwIfError(error, 'ensureAccount');
  },

  async getPreferences(userId: string): Promise<PrefRow | null> {
    const { data, error } = await sb().from('user_preferences')
      .select('settings_json, queue_ids_json, queue_index, updated_at')
      .eq('user_id', userId).maybeSingle();
    throwIfError(error, 'getPreferences');
    return (data as PrefRow | null) ?? null;
  },

  async upsertPreferences(userId: string, settingsJson: string, queueIdsJson: string, queueIndex: number): Promise<void> {
    const { error } = await sb().from('user_preferences').upsert({
      user_id: userId, settings_json: settingsJson, queue_ids_json: queueIdsJson,
      queue_index: queueIndex, updated_at: Date.now(),
    }, { onConflict: 'user_id' });
    throwIfError(error, 'upsertPreferences');
  },

  async listPresets(userId: string): Promise<PresetRow[]> {
    const { data, error } = await sb().from('visual_presets')
      .select('configuration_json').eq('user_id', userId).order('created_at', { ascending: false });
    throwIfError(error, 'listPresets');
    return (data ?? []) as PresetRow[];
  },

  async savePreset(userId: string, preset: VisualPreset, now: number): Promise<void> {
    // Replace any existing preset with the same name (case-insensitive),
    // mirroring the SQLite lower(name) = lower(?) dedupe.
    const { data: existing, error: selErr } = await sb().from('visual_presets')
      .select('id, name').eq('user_id', userId);
    throwIfError(selErr, 'savePreset lookup');
    const dupIds = ((existing ?? []) as Array<{ id: string; name: string }>)
      .filter((r) => r.name.toLowerCase() === preset.name.toLowerCase())
      .map((r) => r.id);
    if (dupIds.length) {
      const { error: delErr } = await sb().from('visual_presets').delete()
        .eq('user_id', userId).in('id', dupIds);
      throwIfError(delErr, 'savePreset dedupe');
    }
    const { error } = await sb().from('visual_presets').upsert({
      id: preset.id, user_id: userId, name: preset.name,
      visual_style: preset.visualStyle, template_id: preset.lyricTemplate,
      configuration_json: JSON.stringify(preset), created_at: preset.createdAt, updated_at: now,
    }, { onConflict: 'id' });
    throwIfError(error, 'savePreset');
  },

  async deletePreset(userId: string, presetId: string): Promise<void> {
    const { error } = await sb().from('visual_presets').delete().eq('id', presetId).eq('user_id', userId);
    throwIfError(error, 'deletePreset');
  },

  async listPrivateTracks(userId: string): Promise<TrackRow[]> {
    const { data, error } = await sb().from('user_tracks')
      .select('*').eq('user_id', userId).order('created_at', { ascending: false });
    throwIfError(error, 'listPrivateTracks');
    return (data ?? []).map((r) => normalizeTrackRow(r as Record<string, unknown>));
  },

  async listPrivateLyricsForUser(userId: string): Promise<TrackLyricsRow[]> {
    const { data, error } = await sb().from('user_track_lyrics')
      .select('user_id, track_id, source, status, granularity, language, confidence, lines_json, updated_at')
      .eq('user_id', userId);
    throwIfError(error, 'listPrivateLyricsForUser');
    return (data ?? []) as TrackLyricsRow[];
  },

  async getPrivateTrack(userId: string, trackId: string): Promise<TrackRow | null> {
    const { data, error } = await sb().from('user_tracks')
      .select('*').eq('id', trackId).eq('user_id', userId).maybeSingle();
    throwIfError(error, 'getPrivateTrack');
    return data ? normalizeTrackRow(data as Record<string, unknown>) : null;
  },

  async findTrackOwner(trackId: string): Promise<{ id: string; user_id: string } | null> {
    const { data, error } = await sb().from('user_tracks')
      .select('id, user_id').eq('id', trackId).maybeSingle();
    throwIfError(error, 'findTrackOwner');
    return (data as { id: string; user_id: string } | null) ?? null;
  },

  async getPrivateTrackMeta(userId: string, trackId: string): Promise<{ artist: string; title: string; duration: number | null } | null> {
    const { data, error } = await sb().from('user_tracks')
      .select('artist, title, duration').eq('user_id', userId).eq('id', trackId).maybeSingle();
    throwIfError(error, 'getPrivateTrackMeta');
    return (data as { artist: string; title: string; duration: number | null } | null) ?? null;
  },

  async insertPrivateTrack(row: TrackRow): Promise<void> {
    const payload: Record<string, unknown> = {
      ...row,
      favorite: Boolean(row.favorite),
      source_type: row.source_type || 'upload',
      metadata_status: row.metadata_status || 'ready',
    };
    if (!(await trackExtraColumns())) {
      delete payload.genre;
      delete payload.source_type;
      delete payload.metadata_status;
    }
    const { error } = await sb().from('user_tracks').insert(payload);
    if (error && /duplicate|unique|23505/i.test(error.message)) {
      const owner = await supabase.findTrackOwner(row.id);
      if (owner?.user_id === row.user_id) return;
      throw new Error('Supabase insertPrivateTrack: track id belongs to another account');
    }
    throwIfError(error, 'insertPrivateTrack');
  },

  async updatePrivateTrackMeta(userId: string, trackId: string, fields: Record<string, unknown>, now: number): Promise<void> {
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      clean[key] = key === 'favorite' ? Boolean(value) : value;
    }
    clean.updated_at = now;
    const { error } = await sb().from('user_tracks')
      .update(clean).eq('id', trackId).eq('user_id', userId);
    throwIfError(error, 'updatePrivateTrackMeta');
  },

  async updateArtworkMeta(userId: string, trackId: string, key: string, mime: string, bytes: number, now: number): Promise<void> {
    const { error } = await sb().from('user_tracks').update({
      artwork_storage_key: key, artwork_mime: mime, artwork_bytes: bytes, updated_at: now,
    }).eq('id', trackId).eq('user_id', userId);
    throwIfError(error, 'updateArtworkMeta');
  },

  async upsertPrivateLyrics(userId: string, rec: {
    trackId: string; source: string; status: string; granularity: string;
    language: string | null; confidence: number | null; linesJson: string; updatedAt: number;
  }): Promise<void> {
    const { error } = await sb().from('user_track_lyrics').upsert({
      user_id: userId, track_id: rec.trackId, source: rec.source, status: rec.status,
      granularity: rec.granularity, language: rec.language, confidence: rec.confidence,
      lines_json: rec.linesJson, updated_at: rec.updatedAt,
    }, { onConflict: 'user_id,track_id' });
    throwIfError(error, 'upsertPrivateLyrics');
  },

  async getPrivateLyrics(userId: string, trackId: string): Promise<TrackLyricsRow | null> {
    const { data, error } = await sb().from('user_track_lyrics')
      .select('user_id, track_id, source, status, granularity, language, confidence, lines_json, updated_at')
      .eq('user_id', userId).eq('track_id', trackId).maybeSingle();
    throwIfError(error, 'getPrivateLyrics');
    return (data as TrackLyricsRow | null) ?? null;
  },

  async deletePrivateLyrics(userId: string, trackId: string): Promise<void> {
    const { error } = await sb().from('user_track_lyrics').delete().eq('user_id', userId).eq('track_id', trackId);
    throwIfError(error, 'deletePrivateLyrics');
  },

  async deletePrivateTrackCascade(userId: string, trackId: string): Promise<void> {
    // user_track_lyrics.track_id has no FK (catalog ids allowed), so delete
    // the user's lyrics row explicitly; user_id FK cascades the rest.
    const { error: lyrErr } = await sb().from('user_track_lyrics')
      .delete().eq('user_id', userId).eq('track_id', trackId);
    throwIfError(lyrErr, 'deletePrivateTrackCascade lyrics');
    const { error } = await sb().from('user_tracks').delete().eq('id', trackId).eq('user_id', userId);
    throwIfError(error, 'deletePrivateTrackCascade');
  },

  async deleteLiked(userId: string, trackId: string): Promise<void> {
    const { error } = await sb().from('user_liked_tracks').delete().eq('user_id', userId).eq('track_id', trackId);
    throwIfError(error, 'deleteLiked');
  },

  async setTrackFavoriteFlag(userId: string, trackId: string, favorite: boolean, now: number): Promise<void> {
    const { error } = await sb().from('user_tracks')
      .update({ favorite, updated_at: now }).eq('id', trackId).eq('user_id', userId);
    throwIfError(error, 'setTrackFavoriteFlag');
  },

  async listCatalogTracks(userId: string): Promise<CatalogTrackRow[]> {
    const { data, error } = await sb().from('user_catalog_tracks')
      .select('track_id, metadata_json').eq('user_id', userId).order('added_at', { ascending: false });
    throwIfError(error, 'listCatalogTracks');
    return (data ?? []) as CatalogTrackRow[];
  },

  async upsertCatalogTracks(userId: string, tracks: Track[]): Promise<void> {
    const rows = tracks
      .filter((t) => t?.id && t.id.length <= 300)
      .map((t) => ({ user_id: userId, track_id: t.id, metadata_json: JSON.stringify(t), added_at: Date.now() }));
    if (!rows.length) return;
    const { error } = await sb().from('user_catalog_tracks')
      .upsert(rows, { onConflict: 'user_id,track_id' });
    throwIfError(error, 'upsertCatalogTracks');
  },

  async listLikedIds(userId: string): Promise<string[]> {
    const { data, error } = await sb().from('user_liked_tracks')
      .select('track_id').eq('user_id', userId).order('liked_at', { ascending: false });
    throwIfError(error, 'listLikedIds');
    return (data ?? []).map((r) => (r as { track_id: string }).track_id);
  },

  async addLiked(userId: string, trackId: string, now: number): Promise<void> {
    const { error } = await sb().from('user_liked_tracks')
      .upsert({ user_id: userId, track_id: trackId, liked_at: now }, { onConflict: 'user_id,track_id', ignoreDuplicates: true });
    throwIfError(error, 'addLiked');
  },

  async listRecentIds(userId: string, limit: number): Promise<string[]> {
    // Most-recent play per track, ordered by last played desc.
    const { data, error } = await sb().from('listening_history')
      .select('track_id, played_at').eq('user_id', userId)
      .order('played_at', { ascending: false }).limit(Math.min(2000, limit * 20));
    throwIfError(error, 'listRecentIds');
    const seen = new Set<string>();
    const out: string[] = [];
    for (const row of (data ?? []) as Array<{ track_id: string }>) {
      if (!seen.has(row.track_id)) {
        seen.add(row.track_id);
        out.push(row.track_id);
        if (out.length >= limit) break;
      }
    }
    return out;
  },

  async hasRecentHistory(userId: string): Promise<boolean> {
    const { data, error } = await sb().from('listening_history')
      .select('id').eq('user_id', userId).limit(1);
    throwIfError(error, 'hasRecentHistory');
    return (data?.length ?? 0) > 0;
  },

  async recordHistory(userId: string, id: string, trackId: string, playedAt: number, listenedMs: number): Promise<void> {
    const { error } = await sb().from('listening_history')
      .insert({ id, user_id: userId, track_id: trackId, played_at: playedAt, listened_duration_ms: listenedMs });
    throwIfError(error, 'recordHistory');
  },

  async listPlaylists(userId: string): Promise<PlaylistRow[]> {
    const { data, error } = await sb().from('user_playlists')
      .select('id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at')
      .eq('owner_id', userId).order('created_at', { ascending: false });
    throwIfError(error, 'listPlaylists');
    return ((data ?? []) as Record<string, unknown>[]).map(normalizePlaylistRow);
  },

  async listPlaylistTrackIds(playlistId: string): Promise<string[]> {
    const { data, error } = await sb().from('playlist_tracks')
      .select('track_id').eq('playlist_id', playlistId)
      .order('position', { ascending: true }).order('added_at', { ascending: true });
    throwIfError(error, 'listPlaylistTrackIds');
    return (data ?? []).map((r) => (r as { track_id: string }).track_id);
  },

  async getPlaylistRow(userId: string, playlistId: string): Promise<PlaylistRow | null> {
    const { data, error } = await sb().from('user_playlists')
      .select('id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at')
      .eq('id', playlistId).eq('owner_id', userId).maybeSingle();
    throwIfError(error, 'getPlaylistRow');
    return data ? normalizePlaylistRow(data as Record<string, unknown>) : null;
  },

  async findPlaylistOwner(playlistId: string): Promise<{ owner_id: string } | null> {
    const { data, error } = await sb().from('user_playlists')
      .select('owner_id').eq('id', playlistId).maybeSingle();
    throwIfError(error, 'findPlaylistOwner');
    return (data as { owner_id: string } | null) ?? null;
  },

  async insertPlaylist(row: PlaylistRow, trackIds: string[], now: number): Promise<void> {
    const { error } = await sb().from('user_playlists').insert({
      id: row.id, owner_id: row.owner_id, name: row.name, description: row.description,
      artwork_data_url: row.artwork_data_url, favorite: Boolean(row.favorite),
      visibility: 'private', created_at: row.created_at, updated_at: row.updated_at,
    });
    throwIfError(error, 'insertPlaylist');
    if (trackIds.length) {
      const { error: tErr } = await sb().from('playlist_tracks').upsert(
        trackIds.map((trackId, index) => ({ playlist_id: row.id, track_id: trackId, position: index, added_at: now })),
        { onConflict: 'playlist_id,track_id', ignoreDuplicates: true },
      );
      if (tErr) {
        await sb().from('user_playlists').delete().eq('id', row.id);
        throw new Error(`Supabase insertPlaylist tracks: ${tErr.message}`);
      }
    }
  },

  async updatePlaylist(userId: string, playlistId: string, fields: { name: string; description: string | null; artwork_data_url: string | null; favorite: number }, now: number): Promise<void> {
    const { error } = await sb().from('user_playlists').update({
      name: fields.name, description: fields.description,
      artwork_data_url: fields.artwork_data_url, favorite: Boolean(fields.favorite), updated_at: now,
    }).eq('id', playlistId).eq('owner_id', userId);
    throwIfError(error, 'updatePlaylist');
  },

  async deletePlaylist(userId: string, playlistId: string): Promise<boolean> {
    const { data, error } = await sb().from('user_playlists').delete()
      .eq('id', playlistId).eq('owner_id', userId).select('id');
    throwIfError(error, 'deletePlaylist');
    return (data?.length ?? 0) > 0;
  },

  async maxPlaylistPosition(playlistId: string): Promise<number> {
    const { data, error } = await sb().from('playlist_tracks')
      .select('position').eq('playlist_id', playlistId)
      .order('position', { ascending: false }).limit(1);
    throwIfError(error, 'maxPlaylistPosition');
    return data?.length ? num((data[0] as { position: number }).position) : -1;
  },

  async insertPlaylistTracks(playlistId: string, entries: Array<{ trackId: string; position: number }>, now: number): Promise<number> {
    if (!entries.length) return 0;
    const { data, error } = await sb().from('playlist_tracks').upsert(
      entries.map((e) => ({ playlist_id: playlistId, track_id: e.trackId, position: e.position, added_at: now })),
      { onConflict: 'playlist_id,track_id', ignoreDuplicates: true },
    ).select('track_id');
    throwIfError(error, 'insertPlaylistTracks');
    await supabase.touchPlaylist(playlistId, now);
    return data?.length ?? 0;
  },

  async deletePlaylistTracks(playlistId: string, trackIds: string[], now: number): Promise<void> {
    const { error } = await sb().from('playlist_tracks').delete()
      .eq('playlist_id', playlistId).in('track_id', trackIds);
    throwIfError(error, 'deletePlaylistTracks');
    // Re-pack positions to keep ordering dense.
    const remaining = await supabase.listPlaylistTrackIds(playlistId);
    for (let i = 0; i < remaining.length; i++) {
      await sb().from('playlist_tracks').update({ position: i })
        .eq('playlist_id', playlistId).eq('track_id', remaining[i]);
    }
    await supabase.touchPlaylist(playlistId, now);
  },

  async reorderPlaylistTracks(playlistId: string, orderedTrackIds: string[], now: number): Promise<void> {
    for (let i = 0; i < orderedTrackIds.length; i++) {
      const { error } = await sb().from('playlist_tracks').update({ position: i })
        .eq('playlist_id', playlistId).eq('track_id', orderedTrackIds[i]);
      throwIfError(error, 'reorderPlaylistTracks');
    }
    await supabase.touchPlaylist(playlistId, now);
  },

  async touchPlaylist(playlistId: string, now: number): Promise<void> {
    await sb().from('user_playlists').update({ updated_at: now }).eq('id', playlistId);
  },

  async privateTrackExistsForUser(userId: string, trackId: string): Promise<boolean> {
    const { data, error } = await sb().from('user_tracks')
      .select('id').eq('id', trackId).eq('user_id', userId).limit(1);
    throwIfError(error, 'privateTrackExistsForUser');
    return (data?.length ?? 0) > 0;
  },

  async getQuota(userId: string): Promise<QuotaRow | null> {
    const { data, error } = await sb().from('storage_quotas')
      .select('used_bytes, quota_bytes').eq('user_id', userId).maybeSingle();
    throwIfError(error, 'getQuota');
    return data ? { used_bytes: num(data.used_bytes), quota_bytes: num(data.quota_bytes) } : null;
  },

  async ensureQuotaRow(userId: string, quotaBytes: number, now: number): Promise<void> {
    const { error } = await sb().from('storage_quotas').upsert({
      user_id: userId, used_bytes: 0, quota_bytes: quotaBytes, updated_at: now,
    }, { onConflict: 'user_id', ignoreDuplicates: true });
    throwIfError(error, 'ensureQuotaRow');
  },

  async addQuota(userId: string, bytes: number, now: number): Promise<void> {
    await adjustQuota(userId, bytes, now);
  },

  async releaseQuota(userId: string, bytes: number, now: number): Promise<void> {
    await adjustQuota(userId, -bytes, now);
  },
};

let extraColumns: boolean | null = null;

/** True once migration 0002 columns exist. Cached so uploads stay compatible before it is applied. */
async function trackExtraColumns(): Promise<boolean> {
  if (extraColumns != null) return extraColumns;
  const { error } = await sb().from('user_tracks').select('genre').limit(1);
  extraColumns = !error;
  return extraColumns;
}

async function adjustQuota(userId: string, delta: number, now: number): Promise<void> {
  const { error } = await sb().rpc('adjust_storage_quota', {
    p_user_id: userId,
    p_delta: delta,
    p_now: now,
  });
  if (!error) return;
  const row = await supabase.getQuota(userId);
  if (!row) return;
  const { error: updateError } = await sb().from('storage_quotas')
    .update({ used_bytes: Math.max(0, row.used_bytes + delta), updated_at: now })
    .eq('user_id', userId);
  throwIfError(updateError, 'adjustQuota');
}

const mirroredAccounts = new Set<string>();

/**
 * Idempotently map the verified SQLite user UUID onto exactly one sono_users row.
 * Awaited before login returns and before every private library request, so a
 * library write cannot race ahead of account creation.
 */
export async function ensureCloudAccount(user: {
  id: string;
  phone: string;
  displayName: string | null;
  createdAt: number;
}): Promise<void> {
  if (!supabaseEnabled) return;
  const cacheKey = `${user.id}\0${user.phone}`;
  if (mirroredAccounts.has(cacheKey)) return;
  try {
    await supabase.ensureAccount(user);
    await supabase.ensureQuotaRow(user.id, config.userQuotaBytes, Date.now());
    mirroredAccounts.add(cacheKey);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    logError('supabase', `ensureCloudAccount failed for ${user.id}`, error);
    throw new ApiError(
      503,
      'Cloud library is temporarily unavailable. Please try again later.',
      'cloud_unavailable',
    );
  }
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export const store = supabaseEnabled ? supabase : sqlite;

export function isSupabaseBackend(): boolean {
  return supabaseEnabled;
}

/* Convenience re-exports used by services */
export function rowToPlaylist(row: PlaylistRow, trackIds: string[]): Playlist {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    artwork: row.artwork_data_url ?? undefined,
    favorite: Number(row.favorite) === 1 || row.favorite === true,
    visibility: (row.visibility as Playlist['visibility']) ?? 'private',
    trackIds,
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}
