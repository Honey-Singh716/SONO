import { randomUUID } from 'node:crypto';
import { config } from '../../config/env.ts';
import { store, rowToPlaylist, type PlaylistRow } from '../../database/userStore.ts';
import { decodeSafeDataImage } from '../uploads/uploads.service.ts';
import { ApiError } from '../../utils/http.ts';
import type { Playlist } from '../../../../shared/types/index.ts';

export async function listUserPlaylists(userId: string): Promise<Playlist[]> {
  const rows = await store.listPlaylists(userId);
  const out: Playlist[] = [];
  for (const row of rows) {
    out.push(rowToPlaylist(row, await store.listPlaylistTrackIds(row.id)));
  }
  return out;
}

export async function createUserPlaylist(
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
): Promise<Playlist> {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new ApiError(400, 'Playlist name is required.', 'invalid_name');

  const id = input.id && /^[0-9a-f-]{8,64}$/i.test(input.id) ? input.id : randomUUID();
  const existing = await store.findPlaylistOwner(id);
  if (existing && existing.owner_id === userId) {
    const playlists = await listUserPlaylists(userId);
    const found = playlists.find((p) => p.id === id);
    if (found) return found;
  }
  const finalId = existing ? randomUUID() : id;

  const cleanArtwork = sanitizePlaylistArtwork(input.artwork);
  const now = Date.now();
  const createdAt = input.createdAt && Number.isFinite(input.createdAt) ? input.createdAt : now;
  const trackIds = await filterAllowedTrackIds(userId, input.trackIds ?? []);

  const row: PlaylistRow = {
    id: finalId,
    owner_id: userId,
    name,
    description: input.description?.trim().slice(0, 500) || null,
    artwork_data_url: cleanArtwork,
    favorite: input.favorite ? 1 : 0,
    visibility: 'private',
    created_at: createdAt,
    updated_at: now,
  };
  await store.insertPlaylist(row, trackIds, now);

  const playlists = await listUserPlaylists(userId);
  return playlists.find((p) => p.id === finalId)!;
}

export async function updateUserPlaylist(
  userId: string,
  playlistId: string,
  patch: Partial<Pick<Playlist, 'name' | 'description' | 'artwork' | 'favorite'>> & { expectedUpdatedAt?: number },
): Promise<Playlist> {
  const row = await requireOwnedPlaylist(userId, playlistId, patch.expectedUpdatedAt);
  const now = Date.now();
  const name = patch.name !== undefined ? patch.name.trim().slice(0, 120) : row.name;
  if (!name) throw new ApiError(400, 'Playlist name cannot be empty.', 'invalid_name');

  const description = patch.description !== undefined
    ? (patch.description.trim().slice(0, 500) || null)
    : row.description;
  const artwork = patch.artwork !== undefined
    ? sanitizePlaylistArtwork(patch.artwork)
    : row.artwork_data_url;
  const favorite = patch.favorite !== undefined ? (patch.favorite ? 1 : 0) : Number(row.favorite);

  await store.updatePlaylist(userId, playlistId, { name, description, artwork_data_url: artwork, favorite }, now);

  const playlists = await listUserPlaylists(userId);
  return playlists.find((p) => p.id === playlistId)!;
}

export async function deleteUserPlaylist(userId: string, playlistId: string): Promise<boolean> {
  return store.deletePlaylist(userId, playlistId);
}

export async function addTracksToPlaylist(userId: string, playlistId: string, trackIds: string[], expectedUpdatedAt?: number): Promise<Playlist> {
  await requireOwnedPlaylist(userId, playlistId, expectedUpdatedAt);
  const allowed = await filterAllowedTrackIds(userId, trackIds);
  if (allowed.length) {
    const maxPos = await store.maxPlaylistPosition(playlistId);
    const now = Date.now();
    // Assign tentative positions; duplicates are ignored by the store.
    const entries = allowed.map((trackId, i) => ({ trackId, position: maxPos + 1 + i }));
    await store.insertPlaylistTracks(playlistId, entries, now);
  }
  const playlists = await listUserPlaylists(userId);
  return playlists.find((p) => p.id === playlistId)!;
}

export async function removeTracksFromPlaylist(userId: string, playlistId: string, trackIds: string[], expectedUpdatedAt?: number): Promise<Playlist> {
  if (!Array.isArray(trackIds)) {
    throw new ApiError(400, 'trackIds must be an array.', 'invalid_track_ids');
  }
  const cleanIds = [...new Set(
    trackIds
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter((id) => id.length > 0 && id.length <= 200),
  )].slice(0, 500);
  await requireOwnedPlaylist(userId, playlistId, expectedUpdatedAt);
  await store.deletePlaylistTracks(playlistId, cleanIds, Date.now());
  const playlists = await listUserPlaylists(userId);
  return playlists.find((p) => p.id === playlistId)!;
}

export async function reorderPlaylistTracks(
  userId: string,
  playlistId: string,
  from: number,
  to: number,
  expectedUpdatedAt?: number,
): Promise<Playlist> {
  await requireOwnedPlaylist(userId, playlistId, expectedUpdatedAt);
  const ids = await store.listPlaylistTrackIds(playlistId);
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) {
    const playlists = await listUserPlaylists(userId);
    return playlists.find((p) => p.id === playlistId)!;
  }
  const [moved] = ids.splice(from, 1);
  ids.splice(to, 0, moved);
  return replacePlaylistOrder(userId, playlistId, ids);
}

/** Persist an explicit track-id order. The id set must match the playlist; order is the source of truth. */
export async function reorderPlaylistByIds(
  userId: string,
  playlistId: string,
  orderedTrackIds: string[],
  expectedUpdatedAt?: number,
): Promise<Playlist> {
  await requireOwnedPlaylist(userId, playlistId, expectedUpdatedAt);
  const current = await store.listPlaylistTrackIds(playlistId);
  const same = current.length === orderedTrackIds.length
    && current.every((id) => orderedTrackIds.includes(id))
    && new Set(orderedTrackIds).size === orderedTrackIds.length;
  if (!same) throw new ApiError(409, 'Playlist tracks changed on another device. Refresh and try again.', 'conflict');
  return replacePlaylistOrder(userId, playlistId, orderedTrackIds);
}

async function replacePlaylistOrder(userId: string, playlistId: string, orderedTrackIds: string[]): Promise<Playlist> {
  await store.reorderPlaylistTracks(playlistId, orderedTrackIds, Date.now());
  const playlists = await listUserPlaylists(userId);
  return playlists.find((p) => p.id === playlistId)!;
}

async function requireOwnedPlaylist(userId: string, playlistId: string, expectedUpdatedAt?: number): Promise<PlaylistRow> {
  const row = await store.getPlaylistRow(userId, playlistId);
  if (!row) throw new ApiError(404, 'Playlist not found.', 'not_found');
  if (typeof expectedUpdatedAt === 'number' && Number(row.updated_at) !== expectedUpdatedAt) {
    throw new ApiError(409, 'Playlist was updated on another device. Refresh and try again.', 'conflict');
  }
  return row;
}

async function filterAllowedTrackIds(userId: string, trackIds: string[]): Promise<string[]> {
  const unique = [...new Set(trackIds.filter((id) => typeof id === 'string' && id.trim().length > 0 && id.length <= 300))];
  const allowed: string[] = [];
  for (const id of unique) {
    if (/^(openverse|archive|audius|jamendo):/.test(id)) {
      allowed.push(id);
      continue;
    }
    if (await store.privateTrackExistsForUser(userId, id)) allowed.push(id);
  }
  return allowed;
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
