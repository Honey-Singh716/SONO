import { randomUUID } from 'node:crypto';
import { privateDb } from '../../database/privateDb.ts';
import { config } from '../../config/env.ts';
import { decodeSafeDataImage } from '../uploads/uploads.service.ts';
import { ApiError } from '../../utils/http.ts';
import type { Playlist } from '../../../../shared/types/index.ts';

interface PlaylistRow {
  id: string;
  owner_id: string;
  name: string;
  description: string | null;
  artwork_data_url: string | null;
  favorite: number;
  visibility: 'private' | 'shared';
  created_at: number;
  updated_at: number;
}

export function listUserPlaylists(userId: string): Playlist[] {
  const rows = privateDb.prepare(`
    SELECT id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at
    FROM playlists WHERE owner_id = ? ORDER BY created_at DESC
  `).all(userId) as unknown as PlaylistRow[];

  const trackStmt = privateDb.prepare(`
    SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, added_at ASC
  `);

  return rows.map((row) => {
    const tracks = trackStmt.all(row.id) as Array<{ track_id: string }>;
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      artwork: row.artwork_data_url ?? undefined,
      favorite: row.favorite === 1,
      visibility: row.visibility,
      trackIds: tracks.map((t) => t.track_id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export function createUserPlaylist(
  userId: string,
  input: {
    id?: string;
    name: string;
    description?: string;
    trackIds?: string[];
    artwork?: string;
    favorite?: boolean;
    createdAt?: number;
  },
): Playlist {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new ApiError(400, 'Playlist name is required.', 'invalid_name');

  const id = input.id && /^[0-9a-f-]{8,64}$/i.test(input.id) ? input.id : randomUUID();
  const existing = privateDb.prepare('SELECT owner_id FROM playlists WHERE id = ?').get(id) as
    | { owner_id: string }
    | undefined;
  if (existing && existing.owner_id === userId) {
    return listUserPlaylists(userId).find((p) => p.id === id)!;
  }
  const finalId = existing ? randomUUID() : id;

  const cleanArtwork = sanitizePlaylistArtwork(input.artwork);
  const now = Date.now();
  const createdAt = input.createdAt && Number.isFinite(input.createdAt) ? input.createdAt : now;
  const trackIds = filterAllowedTrackIds(userId, input.trackIds ?? []);

  privateDb.exec('BEGIN');
  try {
    privateDb.prepare(`
      INSERT INTO playlists(id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'private', ?, ?)
    `).run(
      finalId,
      userId,
      name,
      input.description?.trim().slice(0, 500) || null,
      cleanArtwork,
      input.favorite ? 1 : 0,
      createdAt,
      now,
    );

    const insertTrack = privateDb.prepare(`
      INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, added_at)
      VALUES (?, ?, ?, ?)
    `);
    trackIds.forEach((trackId, index) => {
      insertTrack.run(finalId, trackId, index, now);
    });
    privateDb.exec('COMMIT');
  } catch (error) {
    privateDb.exec('ROLLBACK');
    throw error;
  }

  return listUserPlaylists(userId).find((p) => p.id === finalId)!;
}

export function updateUserPlaylist(
  userId: string,
  playlistId: string,
  patch: Partial<Pick<Playlist, 'name' | 'description' | 'artwork' | 'favorite'>>,
): Playlist {
  const row = requireOwnedPlaylist(userId, playlistId);
  const now = Date.now();
  const name = patch.name !== undefined ? patch.name.trim().slice(0, 120) : row.name;
  if (!name) throw new ApiError(400, 'Playlist name cannot be empty.', 'invalid_name');

  const description = patch.description !== undefined
    ? (patch.description.trim().slice(0, 500) || null)
    : row.description;
  const artwork = patch.artwork !== undefined
    ? sanitizePlaylistArtwork(patch.artwork)
    : row.artwork_data_url;
  const favorite = patch.favorite !== undefined ? (patch.favorite ? 1 : 0) : row.favorite;

  privateDb.prepare(`
    UPDATE playlists SET name = ?, description = ?, artwork_data_url = ?, favorite = ?, updated_at = ?
    WHERE id = ? AND owner_id = ?
  `).run(name, description, artwork, favorite, now, playlistId, userId);

  return listUserPlaylists(userId).find((p) => p.id === playlistId)!;
}

export function deleteUserPlaylist(userId: string, playlistId: string): boolean {
  const res = privateDb.prepare('DELETE FROM playlists WHERE id = ? AND owner_id = ?').run(playlistId, userId);
  return Number(res.changes) > 0;
}

export function addTracksToPlaylist(userId: string, playlistId: string, trackIds: string[]): Playlist {
  requireOwnedPlaylist(userId, playlistId);
  const allowed = filterAllowedTrackIds(userId, trackIds);
  if (allowed.length) {
    const maxRow = privateDb.prepare(
      'SELECT COALESCE(MAX(position), -1) AS maxPos FROM playlist_tracks WHERE playlist_id = ?',
    ).get(playlistId) as { maxPos: number };
    let pos = maxRow.maxPos + 1;
    const now = Date.now();
    const stmt = privateDb.prepare(`
      INSERT OR IGNORE INTO playlist_tracks(playlist_id, track_id, position, added_at)
      VALUES (?, ?, ?, ?)
    `);
    privateDb.exec('BEGIN');
    try {
      for (const trackId of allowed) {
        const res = stmt.run(playlistId, trackId, pos, now);
        if (res.changes) pos += 1;
      }
      privateDb.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, playlistId);
      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  }
  return listUserPlaylists(userId).find((p) => p.id === playlistId)!;
}

export function removeTracksFromPlaylist(userId: string, playlistId: string, trackIds: string[]): Playlist {
  requireOwnedPlaylist(userId, playlistId);
  const now = Date.now();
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
  return listUserPlaylists(userId).find((p) => p.id === playlistId)!;
}

export function reorderPlaylistTracks(userId: string, playlistId: string, from: number, to: number): Playlist {
  requireOwnedPlaylist(userId, playlistId);
  const rows = privateDb.prepare(
    'SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC, added_at ASC',
  ).all(playlistId) as Array<{ track_id: string }>;
  const ids = rows.map((r) => r.track_id);
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) {
    return listUserPlaylists(userId).find((p) => p.id === playlistId)!;
  }
  const [moved] = ids.splice(from, 1);
  ids.splice(to, 0, moved);
  const now = Date.now();
  privateDb.exec('BEGIN');
  try {
    const upd = privateDb.prepare('UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?');
    ids.forEach((id, idx) => upd.run(idx, playlistId, id));
    privateDb.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, playlistId);
    privateDb.exec('COMMIT');
  } catch (error) {
    privateDb.exec('ROLLBACK');
    throw error;
  }
  return listUserPlaylists(userId).find((p) => p.id === playlistId)!;
}

function requireOwnedPlaylist(userId: string, playlistId: string): PlaylistRow {
  const row = privateDb.prepare(`
    SELECT id, owner_id, name, description, artwork_data_url, favorite, visibility, created_at, updated_at
    FROM playlists WHERE id = ? AND owner_id = ?
  `).get(playlistId, userId) as PlaylistRow | undefined;
  if (!row) throw new ApiError(404, 'Playlist not found.', 'not_found');
  return row;
}

function filterAllowedTrackIds(userId: string, trackIds: string[]): string[] {
  const unique = [...new Set(trackIds.filter((id) => typeof id === 'string' && id.trim().length > 0 && id.length <= 300))];
  const checkPrivate = privateDb.prepare('SELECT id FROM private_tracks WHERE id = ? AND user_id = ?');
  return unique.filter((id) => {
    if (/^(openverse|archive|audius|jamendo):/.test(id)) return true;
    return !!checkPrivate.get(id, userId);
  });
}

function sanitizePlaylistArtwork(artwork: string | undefined): string | null {
  if (!artwork?.trim()) return null;
  const trimmed = artwork.trim();
  if (trimmed.startsWith('data:')) {
    const decoded = decodeSafeDataImage(trimmed, config.maxUploadArtworkBytes);
    if (!decoded) {
      throw new ApiError(415, 'Playlist artwork must be a valid raster image (PNG, JPEG, WebP, or GIF).', 'invalid_image');
    }
    return trimmed;
  }
  return null;
}
