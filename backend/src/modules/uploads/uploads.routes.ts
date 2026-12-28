import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from '../../config/env.ts';
import { requireAuth, type AuthContext } from '../../middleware/auth.ts';
import { ApiError, decodeHeader, parseSafeJsonObject, readBody, readJsonBody, sendJson } from '../../utils/http.ts';
import {
  createPrivateUpload,
  decodeSafeDataImage,
  deletePrivateTrack,
  getPrivatePlaybackTarget,
  getUserPrivateTrackRow,
  listUserPrivateTracks,
  servePrivateTrackArtwork,
  setPrivateTrackArtwork,
  streamPrivateTrackAudio,
  updatePrivateTrack,
  type CreateUploadInput,
} from './uploads.service.ts';
import type { Track } from '../../../../shared/types/index.ts';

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
    sendJson(response, 200, { items: await listUserPrivateTracks(ctx.user.id) });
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
      if (Buffer.byteLength(metaHeader, 'utf8') > 16 * 1024) {
        throw new ApiError(400, 'Upload metadata header is too large.', 'invalid_meta');
      }
      try {
        parsedMeta = parseSafeJsonObject<Partial<CreateUploadInput>>(metaHeader, 16 * 1024, 12);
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
    const created = await createPrivateUpload(ctx.user.id, input, audioBuffer);
    sendJson(response, 201, { track: created });
    return true;
  }

  if (!trackId) return false;

  // POST /api/v1/uploads/:id/artwork (optional separate artwork upload for large embedded art)
  if (method === 'POST' && sub === 'artwork') {
    const body = await readJsonBody<{ artworkDataUrl?: string }>(request, config.maxUploadArtworkBytes * 2);
    if (typeof body.artworkDataUrl === 'string' && body.artworkDataUrl.trim()) {
      const decoded = decodeSafeDataImage(body.artworkDataUrl.trim(), config.maxUploadArtworkBytes);
      if (!decoded) {
        throw new ApiError(415, 'Artwork must be a valid PNG, JPEG, WebP, or GIF image under 5 MB.', 'invalid_image');
      }
      await setPrivateTrackArtwork(ctx.user.id, trackId, decoded);
    } else {
      const row = await getUserPrivateTrackRow(ctx.user.id, trackId);
      if (!row) throw new ApiError(404, 'Track not found.', 'not_found');
    }
    sendJson(response, 200, { ok: true });
    return true;
  }

  // GET /api/v1/uploads/:id/playback (resolves direct signed URL or streaming path)
  if (method === 'GET' && sub === 'playback') {
    const target = await getPrivatePlaybackTarget(ctx.user.id, trackId);
    sendJson(response, 200, target);
    return true;
  }

  // GET / HEAD /api/v1/uploads/:id/audio
  if ((method === 'GET' || method === 'HEAD') && sub === 'audio') {
    await streamPrivateTrackAudio(ctx.user.id, trackId, request, response);
    return true;
  }

  // GET /api/v1/uploads/:id/artwork
  if (method === 'GET' && sub === 'artwork') {
    await servePrivateTrackArtwork(ctx.user.id, trackId, response);
    return true;
  }

  // PATCH /api/v1/uploads/:id
  if (method === 'PATCH' && !sub) {
    const patch = await readJsonBody<Partial<Track>>(request, 512 * 1024);
    const updated = await updatePrivateTrack(ctx.user.id, trackId, patch);
    sendJson(response, 200, { track: updated });
    return true;
  }

  // DELETE /api/v1/uploads/:id
  if (method === 'DELETE' && !sub) {
    const deleted = await deletePrivateTrack(ctx.user.id, trackId);
    if (!deleted) throw new ApiError(404, 'Track not found.', 'not_found');
    sendJson(response, 200, { ok: true });
    return true;
  }

  return false;
}
