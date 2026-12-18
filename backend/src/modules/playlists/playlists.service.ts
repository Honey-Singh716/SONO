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
  patch: Partial<Pick<Playlist, 'name' | 'description' | 'artwork' | 'favorite'>>,
): Promise<Playlist> {
  const row = await requireOwnedPlaylist(userId, playlistId);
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

export async function addTracksToPlaylist(userId: string, playlistId: string, trackIds: string[]): Promise<Playlist> {
  await requireOwnedPlaylist(userId, playlistId);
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

export async function removeTracksFromPlaylist(userId: string, playlistId: string, trackIds: string[]): Promise<Playlist> {
  await requireOwnedPlaylist(userId, playlistId);
  await store.deletePlaylistTracks(playlistId, trackIds, Date.now());
  const playlists = await listUserPlaylists(userId);
  return playlists.find((p) => p.id === playlistId)!;
}

export async function reorderPlaylistTracks(userId: string, playlistId: string, from: number, to: number): Promise<Playlist> {
  await requireOwnedPlaylist(userId, playlistId);
  const ids = await store.listPlaylistTrackIds(playlistId);
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) {
    const playlists = await listUserPlaylists(userId);
    return playlists.find((p) => p.id === playlistId)!;
  }
  const [moved] = ids.splice(from, 1);
  ids.splice(to, 0, moved);
  await store.reorderPlaylistTracks(playlistId, ids, Date.now());
  const playlists = await listUserPlaylists(userId);
  return playlists.find((p) => p.id === playlistId)!;
}

async function requireOwnedPlaylist(userId: string, playlistId: string): Promise<PlaylistRow> {
  const row = await store.getPlaylistRow(userId, playlistId);
  if (!row) throw new ApiError(404, 'Playlist not found.', 'not_found');
  return row;
}

async function filterAllowedTrackIds(userId: string, trackIds: string[]): Promise<string[]> {
  const unique = [...new Set(trackIds.filter((id) => typeof id === 'string' && id.trim().length > 0 && id.length <= 300))];
  const providerPrefixed = unique.filter((id) => /^(openverse|archive|audius|jamendo):/.test(id));
  const rest = unique.filter((id) => !/^(openverse|archive|audius|jamendo):/.test(id));
  const allowed: string[] = [...providerPrefixed];
  for (const id of rest) {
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
