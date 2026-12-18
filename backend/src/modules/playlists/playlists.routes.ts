import type { IncomingMessage, ServerResponse } from 'node:http';
import { requireAuth, type AuthContext } from '../../middleware/auth.ts';
import { ApiError, readJsonBody, sendJson } from '../../utils/http.ts';
import {
  addTracksToPlaylist,
  createUserPlaylist,
  deleteUserPlaylist,
  listUserPlaylists,
  removeTracksFromPlaylist,
  reorderPlaylistByIds,
  reorderPlaylistTracks,
  updateUserPlaylist,
} from './playlists.service.ts';
import { config } from '../../config/env.ts';

export async function handlePlaylistRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  segments: string[],
  auth: AuthContext | null,
): Promise<boolean> {
  const ctx = requireAuth(request, auth);
  const method = (request.method ?? 'GET').toUpperCase();
  const playlistId = segments[1];
  const sub = segments[2];

  if (method === 'GET' && !playlistId) {
    sendJson(response, 200, { items: await listUserPlaylists(ctx.user.id) });
    return true;
  }

  if (method === 'POST' && !playlistId) {
    const body = await readJsonBody<{
      id?: string;
      name?: string;
      description?: string;
      trackIds?: string[];
      artwork?: string;
      favorite?: boolean;
      createdAt?: number;
    }>(request, config.maxUploadArtworkBytes * 2);
    const playlist = await createUserPlaylist(ctx.user.id, {
      id: body.id,
      name: String(body.name ?? ''),
      description: body.description,
      trackIds: body.trackIds,
      artwork: body.artwork,
      favorite: body.favorite,
      createdAt: body.createdAt,
    });
    sendJson(response, 201, { playlist });
    return true;
  }

  if (!playlistId) return false;

  if (method === 'PATCH' && !sub) {
    const body = await readJsonBody<{
      name?: string;
      description?: string;
      artwork?: string;
      favorite?: boolean;
      expectedUpdatedAt?: number;
    }>(request, config.maxUploadArtworkBytes * 2);
    const playlist = await updateUserPlaylist(ctx.user.id, playlistId, body);
    sendJson(response, 200, { playlist });
    return true;
  }

  if (method === 'DELETE' && !sub) {
    const deleted = await deleteUserPlaylist(ctx.user.id, playlistId);
    if (!deleted) throw new ApiError(404, 'Playlist not found.', 'not_found');
    sendJson(response, 200, { ok: true });
    return true;
  }

  if (sub === 'tracks') {
    if (method === 'POST') {
      const body = await readJsonBody<{ trackIds?: string[]; expectedUpdatedAt?: number }>(request);
      const trackIds = Array.isArray(body.trackIds) ? body.trackIds : [];
      const playlist = await addTracksToPlaylist(ctx.user.id, playlistId, trackIds, body.expectedUpdatedAt);
      sendJson(response, 200, { playlist });
      return true;
    }
    if (method === 'DELETE') {
      const body = await readJsonBody<{ trackIds?: string[]; expectedUpdatedAt?: number }>(request);
      const trackIds = Array.isArray(body.trackIds) ? body.trackIds : [];
      const playlist = await removeTracksFromPlaylist(ctx.user.id, playlistId, trackIds, body.expectedUpdatedAt);
      sendJson(response, 200, { playlist });
      return true;
    }
  }

  if (sub === 'reorder' && method === 'POST') {
    const body = await readJsonBody<{ from?: number; to?: number; trackIds?: string[]; expectedUpdatedAt?: number }>(request);
    const playlist = Array.isArray(body.trackIds)
      ? await reorderPlaylistByIds(ctx.user.id, playlistId, body.trackIds, body.expectedUpdatedAt)
      : await (async () => {
        if (!Number.isInteger(body.from) || !Number.isInteger(body.to)) {
          throw new ApiError(400, 'Reorder indices must be integers.', 'invalid_reorder');
        }
        return reorderPlaylistTracks(ctx.user.id, playlistId, body.from!, body.to!, body.expectedUpdatedAt);
      })();
    sendJson(response, 200, { playlist });
    return true;
  }

  return false;
}
