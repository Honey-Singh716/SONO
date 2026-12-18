import { randomUUID } from 'node:crypto';
import { privateDb } from '../../database/privateDb.ts';
import type { Track } from '../../../../shared/types/index.ts';

export function listUserCatalogTracks(userId: string): Track[] {
  const rows = privateDb.prepare(`
    SELECT metadata_json FROM user_catalog_tracks WHERE user_id = ? ORDER BY added_at DESC
  `).all(userId) as Array<{ metadata_json: string }>;
  const out: Track[] = [];
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.metadata_json) as Track);
    } catch {
      // Skip malformed entry
    }
  }
  return out;
}

export function upsertUserCatalogTracks(userId: string, tracks: Track[]): void {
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
}

export function listLikedTrackIds(userId: string): string[] {
  const rows = privateDb.prepare(`
    SELECT track_id FROM liked_tracks WHERE user_id = ? ORDER BY liked_at DESC
  `).all(userId) as Array<{ track_id: string }>;
  return rows.map((r) => r.track_id);
}

export function setTrackLiked(userId: string, trackId: string, liked: boolean): string[] {
  const now = Date.now();
  privateDb.exec('BEGIN');
  try {
    if (liked) {
      privateDb.prepare(`
        INSERT OR IGNORE INTO liked_tracks(user_id, track_id, liked_at) VALUES (?, ?, ?)
      `).run(userId, trackId, now);
    } else {
      privateDb.prepare('DELETE FROM liked_tracks WHERE user_id = ? AND track_id = ?').run(userId, trackId);
    }
    privateDb.prepare(
      'UPDATE private_tracks SET favorite = ?, updated_at = ? WHERE id = ? AND user_id = ?',
    ).run(liked ? 1 : 0, now, trackId, userId);
    privateDb.exec('COMMIT');
  } catch (error) {
    privateDb.exec('ROLLBACK');
    throw error;
  }
  return listLikedTrackIds(userId);
}

export function listRecentHistoryIds(userId: string, limit = 30): string[] {
  const rows = privateDb.prepare(`
    SELECT track_id FROM (
      SELECT track_id, MAX(played_at) AS last_played
      FROM listening_history
      WHERE user_id = ?
      GROUP BY track_id
    )
    ORDER BY last_played DESC
    LIMIT ?
  `).all(userId, Math.min(100, Math.max(1, limit))) as Array<{ track_id: string }>;
  return rows.map((r) => r.track_id);
}

export function recordListeningHistory(userId: string, trackId: string, listenedMs = 0): string[] {
  if (!trackId || trackId.length > 300) return listRecentHistoryIds(userId);
  const now = Date.now();
  privateDb.prepare(`
    INSERT INTO listening_history(id, user_id, track_id, played_at, listened_duration_ms)
    VALUES (?, ?, ?, ?, ?)
  `).run(randomUUID(), userId, trackId, now, Math.max(0, Math.floor(listenedMs)));
  return listRecentHistoryIds(userId);
}
