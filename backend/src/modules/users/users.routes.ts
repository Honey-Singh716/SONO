import type { IncomingMessage, ServerResponse } from 'node:http';
import { requireAuth, type AuthContext } from '../../middleware/auth.ts';
import { ApiError, readJsonBody, sendJson } from '../../utils/http.ts';
import type { Playlist, Settings, Track, VisualPreset } from '../../../../shared/types/index.ts';
import {
  listLikedTrackIds,
  listRecentHistoryIds,
  recordListeningHistory,
  setTrackLiked,
  upsertUserCatalogTracks,
} from '../library/library.service.ts';
import {
  deleteUserPreset,
  getUserStateBundle,
  migrateLocalBrowserState,
  saveUserPreset,
  updateUserPreferences,
} from './users.service.ts';

export async function handleMeRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  segments: string[],
  auth: AuthContext | null,
): Promise<boolean> {
  const ctx = requireAuth(request, auth);
  const method = (request.method ?? 'GET').toUpperCase();
  const sub = segments[1];
  const subId = segments[2];

  // GET /api/v1/me/state
  if (method === 'GET' && sub === 'state') {
    response.setHeader('Cache-Control', 'no-store');
    sendJson(response, 200, await getUserStateBundle(ctx.user));
    return true;
  }

  // POST /api/v1/me/migrate
  if (method === 'POST' && sub === 'migrate') {
    const body = await readJsonBody<{
      settings?: Partial<Settings>;
      playlists?: Playlist[];
      catalogTracks?: Track[];
      likedTrackIds?: string[];
      recentIds?: string[];
      presets?: VisualPreset[];
      queueIds?: string[];
      queueIndex?: number;
    }>(request, 2 * 1024 * 1024);
    await migrateLocalBrowserState(ctx.user.id, body);
    sendJson(response, 200, await getUserStateBundle(ctx.user));
    return true;
  }

  // PUT/PATCH /api/v1/me/preferences
  if ((method === 'PUT' || method === 'PATCH') && sub === 'preferences') {
    const body = await readJsonBody<{
      settings?: Partial<Settings>;
      queueIds?: string[];
      queueIndex?: number;
    }>(request);
    await updateUserPreferences(ctx.user.id, body);
    sendJson(response, 200, { ok: true });
    return true;
  }

  // POST /api/v1/me/catalog-tracks
  if (method === 'POST' && sub === 'catalog-tracks') {
    const body = await readJsonBody<{ tracks?: Track[] }>(request, 1024 * 1024);
    if (!Array.isArray(body.tracks)) throw new ApiError(400, 'tracks array is required.', 'invalid_payload');
    await upsertUserCatalogTracks(ctx.user.id, body.tracks);
    sendJson(response, 200, { ok: true });
    return true;
  }

  // GET/POST /api/v1/me/liked-tracks
  if (sub === 'liked-tracks') {
    if (method === 'GET') {
      sendJson(response, 200, { trackIds: await listLikedTrackIds(ctx.user.id) });
      return true;
    }
    if (method === 'POST') {
      const body = await readJsonBody<{ trackId?: string; liked?: boolean }>(request);
      const trackId = String(body.trackId ?? '').trim();
      if (!trackId) throw new ApiError(400, 'trackId is required.', 'invalid_track');
      const current = await listLikedTrackIds(ctx.user.id);
      const nextLiked = typeof body.liked === 'boolean' ? body.liked : !current.includes(trackId);
      const trackIds = await setTrackLiked(ctx.user.id, trackId, nextLiked);
      sendJson(response, 200, { trackIds, liked: nextLiked });
      return true;
    }
  }

  // GET/POST /api/v1/me/history
  if (sub === 'history') {
    if (method === 'GET') {
      sendJson(response, 200, { trackIds: await listRecentHistoryIds(ctx.user.id) });
      return true;
    }
    if (method === 'POST') {
      const body = await readJsonBody<{ trackId?: string; listenedMs?: number }>(request);
      const trackId = String(body.trackId ?? '').trim();
      if (!trackId) throw new ApiError(400, 'trackId is required.', 'invalid_track');
      const trackIds = await recordListeningHistory(ctx.user.id, trackId, body.listenedMs);
      sendJson(response, 200, { trackIds });
      return true;
    }
  }

  // POST /api/v1/me/presets, DELETE /api/v1/me/presets/:id
  if (sub === 'presets') {
    if (method === 'POST') {
      const body = await readJsonBody<Omit<VisualPreset, 'id' | 'createdAt'> & { id?: string; createdAt?: number }>(request);
      if (!body.name?.trim()) throw new ApiError(400, 'Preset name is required.', 'invalid_preset');
      const presets = await saveUserPreset(ctx.user.id, body);
      sendJson(response, 201, { presets });
      return true;
    }
    if (method === 'DELETE' && subId) {
      const presets = await deleteUserPreset(ctx.user.id, subId);
      sendJson(response, 200, { presets });
      return true;
    }
  }

  return false;
}
