import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from '../../config/env.ts';
import { privateDb } from '../../database/privateDb.ts';
import { requireAuth, type AuthContext } from '../../middleware/auth.ts';
import { ApiError, decodeHeader, readBody, readJsonBody, sendJson } from '../../utils/http.ts';
import {
  createPrivateUpload,
  decodeSafeDataImage,
  deletePrivateTrack,
  getUserPrivateTrackRow,
  listUserPrivateTracks,
  servePrivateTrackArtwork,
  streamPrivateTrackAudio,
  updatePrivateTrack,
  type CreateUploadInput,
} from './uploads.service.ts';
import type { Track } from '../../../../shared/types/index.ts';
import { safeStoragePath } from '../../security/uploadValidation.ts';

export async function handleUploadRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  segments: string[],
  auth: AuthContext | null,
): Promise<boolean> {
  const ctx = requireAuth(request, auth);
  const method = (request.method ?? 'GET').toUpperCase();
  const trackId = segments[1];
  const sub = segments[2];

  // GET /api/v1/uploads
  if (method === 'GET' && !trackId) {
    sendJson(response, 200, { items: listUserPrivateTracks(ctx.user.id) });
    return true;
  }

  // POST /api/v1/uploads (binary audio body + JSON metadata header or x-track-* headers)
  if (method === 'POST' && !trackId) {
    const contentType = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('audio/') && contentType !== 'application/octet-stream') {
      throw new ApiError(415, 'Upload an audio file with Content-Type audio/*.', 'unsupported_media');
    }
    const audioBuffer = await readBody(request, config.maxUploadAudioBytes);
    const metaHeader = decodeHeader(request.headers['x-upload-meta']);
    let parsedMeta: Partial<CreateUploadInput> = {};
    if (metaHeader) {
      try {
        parsedMeta = JSON.parse(metaHeader) as Partial<CreateUploadInput>;
      } catch {
        throw new ApiError(400, 'Invalid upload metadata header.', 'invalid_meta');
      }
    }
    const durationNum = Number(request.headers['x-track-duration']);
    const input: CreateUploadInput = {
      id: parsedMeta.id,
      title: parsedMeta.title ?? decodeHeader(request.headers['x-track-title']) ?? 'Untitled',
      artist: parsedMeta.artist ?? decodeHeader(request.headers['x-track-artist']) ?? 'Unknown artist',
      album: parsedMeta.album,
      year: parsedMeta.year,
      duration: parsedMeta.duration ?? (Number.isFinite(durationNum) && durationNum > 0 ? durationNum : undefined),
      waveform: parsedMeta.waveform,
      style: parsedMeta.style,
      favorite: parsedMeta.favorite,
      artworkDataUrl: parsedMeta.artworkDataUrl,
      lyrics: parsedMeta.lyrics,
      lyricsText: parsedMeta.lyricsText,
      lyricsStatus: parsedMeta.lyricsStatus,
      lyricsMeta: parsedMeta.lyricsMeta,
      lyricsOffset: parsedMeta.lyricsOffset,
      createdAt: parsedMeta.createdAt,
    };
    const created = createPrivateUpload(ctx.user.id, input, audioBuffer);
    sendJson(response, 201, { track: created });
    return true;
  }

  if (!trackId) return false;

  // POST /api/v1/uploads/:id/artwork (optional separate artwork upload for large embedded art)
  if (method === 'POST' && sub === 'artwork') {
    const body = await readJsonBody<{ artworkDataUrl?: string }>(request, config.maxUploadArtworkBytes * 2);
    const row = getUserPrivateTrackRow(ctx.user.id, trackId);
    if (!row) throw new ApiError(404, 'Track not found.', 'not_found');
    if (typeof body.artworkDataUrl === 'string' && body.artworkDataUrl.trim()) {
      const decoded = decodeSafeDataImage(body.artworkDataUrl.trim(), config.maxUploadArtworkBytes);
      if (!decoded) {
        throw new ApiError(415, 'Artwork must be a valid PNG, JPEG, WebP, or GIF image under 5 MB.', 'invalid_image');
      }
      const key = `private/${ctx.user.id}/artwork/${trackId}${decoded.extension}`;
      const path = safeStoragePath(config.storageDir, 'private', ctx.user.id, 'artwork', `${trackId}${decoded.extension}`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, decoded.buffer);
      privateDb.prepare(`
        UPDATE private_tracks SET artwork_storage_key = ?, artwork_mime = ?, artwork_bytes = ?, updated_at = ?
        WHERE id = ? AND user_id = ?
      `).run(key, decoded.mime, decoded.buffer.length, Date.now(), trackId, ctx.user.id);
    }
    sendJson(response, 200, { ok: true });
    return true;
  }

  // GET /api/v1/uploads/:id/audio
  if (method === 'GET' && sub === 'audio') {
    streamPrivateTrackAudio(ctx.user.id, trackId, request.headers.range, response);
    return true;
  }

  // GET /api/v1/uploads/:id/artwork
  if (method === 'GET' && sub === 'artwork') {
    servePrivateTrackArtwork(ctx.user.id, trackId, response);
    return true;
  }

  // PATCH /api/v1/uploads/:id
  if (method === 'PATCH' && !sub) {
    const patch = await readJsonBody<Partial<Track>>(request, 512 * 1024);
    const updated = updatePrivateTrack(ctx.user.id, trackId, patch);
    sendJson(response, 200, { track: updated });
    return true;
  }

  // DELETE /api/v1/uploads/:id
  if (method === 'DELETE' && !sub) {
    const deleted = deletePrivateTrack(ctx.user.id, trackId);
    if (!deleted) throw new ApiError(404, 'Track not found.', 'not_found');
    sendJson(response, 200, { ok: true });
    return true;
  }

  return false;
}
