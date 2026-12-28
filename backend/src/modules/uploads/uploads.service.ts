import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { config } from '../../config/env.ts';
import { store, type TrackRow, type TrackLyricsRow } from '../../database/userStore.ts';
import {
  mediaDelete,
  mediaGet,
  mediaLocalFile,
  mediaLocalStream,
  mediaPut,
  mediaSignedUrl,
} from '../../database/mediaStore.ts';
import { inspectAudio, inspectRasterImage } from '../../security/uploadValidation.ts';
import { ApiError } from '../../utils/http.ts';
import { proxySafeExternalStream } from '../../utils/streamProxy.ts';
import type { LyricLine, LyricsMeta, StyleId, Track } from '../../../../shared/types/index.ts';

export interface CreateUploadInput {
  id?: string;
  title: string;
  artist: string;
  album?: string;
  year?: string;
  genre?: string;
  duration?: number;
  waveform?: number[];
  style?: StyleId;
  favorite?: boolean;
  artworkDataUrl?: string;
  lyrics?: LyricLine[];
  lyricsText?: string;
  lyricsStatus?: Track['lyricsStatus'];
  lyricsMeta?: LyricsMeta;
  lyricsOffset?: number;
  createdAt?: number;
}

export async function listUserPrivateTracks(userId: string): Promise<Track[]> {
  const rows = await store.listPrivateTracks(userId);
  const lyricsRows = await store.listPrivateLyricsForUser(userId);
  const lyricsByTrack = new Map(lyricsRows.map((row) => [row.track_id, row]));
  return rows.map((row) => rowToTrack(row, lyricsByTrack.get(row.id)));
}

export async function getUserPrivateTrackRow(userId: string, trackId: string): Promise<TrackRow | null> {
  return store.getPrivateTrack(userId, trackId);
}

export async function createPrivateUpload(
  userId: string,
  meta: CreateUploadInput,
  audioBuffer: Buffer,
): Promise<Track> {
  if (!audioBuffer.length || audioBuffer.length > config.maxUploadAudioBytes) {
    throw new ApiError(413, `Audio file size must be between 1 byte and ${config.maxUploadAudioBytes} bytes.`, 'invalid_size');
  }
  const audioFormat = inspectAudio(audioBuffer);
  if (!audioFormat) {
    throw new ApiError(415, 'Unsupported or invalid audio file signature.', 'unsupported_audio');
  }

  let artworkBuffer: Buffer | null = null;
  let artworkMime: string | null = null;
  let artworkExt = '';
  if (meta.artworkDataUrl?.trim()) {
    const decoded = decodeSafeDataImage(meta.artworkDataUrl.trim(), config.maxUploadArtworkBytes);
    if (decoded) {
      artworkBuffer = decoded.buffer;
      artworkMime = decoded.mime;
      artworkExt = decoded.extension;
    }
  }

  const totalNewBytes = audioBuffer.length + (artworkBuffer?.length ?? 0);
  const trackId = meta.id && /^[0-9a-f-]{8,64}$/i.test(meta.id) ? meta.id : randomUUID();
  const [, existing] = await Promise.all([
    checkAndReserveQuota(userId, totalNewBytes),
    store.findTrackOwner(trackId),
  ]);
  const finalId = existing && existing.user_id !== userId ? randomUUID() : trackId;
  if (existing && existing.user_id === userId) {
    await releaseQuota(userId, totalNewBytes);
    const tracks = await listUserPrivateTracks(userId);
    const found = tracks.find((t) => t.id === finalId);
    if (found) return found;
  }

  const audioStorageKey = `private/${userId}/audio/${finalId}${audioFormat.extension}`;
  let artworkStorageKey: string | null = null;
  if (artworkBuffer && artworkExt) {
    artworkStorageKey = `private/${userId}/artwork/${finalId}${artworkExt}`;
  }

  const now = Date.now();
  const cleanTitle = (meta.title || 'Untitled').trim().slice(0, 200) || 'Untitled';
  const cleanArtist = (meta.artist || 'Unknown artist').trim().slice(0, 200) || 'Unknown artist';
  const cleanAlbum = meta.album?.trim().slice(0, 200) || null;
  const cleanYear = meta.year?.trim().slice(0, 20) || null;
  const waveform = Array.isArray(meta.waveform)
    ? meta.waveform.filter((n) => typeof n === 'number' && Number.isFinite(n)).slice(0, 512)
    : [];
  const duration = meta.duration != null && Number.isFinite(meta.duration) && meta.duration > 0 ? meta.duration : null;
  const createdAt = meta.createdAt && Number.isFinite(meta.createdAt) ? meta.createdAt : now;

  const storedKeys: string[] = [];
  const lyricsGranularity = meta.lyrics?.some((l) => l.words?.length) ? 'word' : 'line';
  const lyricsLinesJson = meta.lyrics?.length ? JSON.stringify(meta.lyrics) : null;
  const row: TrackRow = {
    id: finalId,
    user_id: userId,
    title: cleanTitle,
    artist: cleanArtist,
    album: cleanAlbum,
    year: cleanYear,
    format: audioFormat.extension.slice(1),
    duration,
    waveform_json: waveform.length ? JSON.stringify(waveform) : null,
    audio_storage_key: audioStorageKey,
    audio_mime: audioFormat.contentType,
    audio_bytes: audioBuffer.length,
    artwork_storage_key: artworkStorageKey,
    artwork_mime: artworkMime,
    artwork_bytes: artworkBuffer?.length ?? 0,
    style: meta.style ?? 'cinematic',
    favorite: meta.favorite ? 1 : 0,
    lyrics_status: meta.lyricsStatus ?? (meta.lyrics?.length ? 'lrc' : meta.lyricsText ? 'embedded' : 'none'),
    lyrics_meta_json: meta.lyricsMeta ? JSON.stringify(meta.lyricsMeta) : null,
    lyrics_text: meta.lyricsText?.slice(0, 100_000) ?? null,
    lyrics_offset: Number.isFinite(meta.lyricsOffset) ? meta.lyricsOffset! : 0,
    genre: meta.genre?.trim().slice(0, 80) || null,
    source_type: 'upload',
    metadata_status: meta.lyricsStatus ?? (meta.lyrics?.length ? 'ready' : 'pending'),
    created_at: createdAt,
    updated_at: now,
  };
  try {
    const uploads: Promise<void>[] = [
      mediaPut(audioStorageKey, audioBuffer, audioFormat.contentType).then(() => {
        storedKeys.push(audioStorageKey);
      }),
    ];
    if (artworkBuffer && artworkStorageKey && artworkMime) {
      uploads.push(
        mediaPut(artworkStorageKey, artworkBuffer, artworkMime).then(() => {
          storedKeys.push(artworkStorageKey);
        }),
      );
    }
    await Promise.all(uploads);

    await store.insertPrivateTrack(row);

    if (lyricsLinesJson) {
      await store.upsertPrivateLyrics(userId, {
        trackId: finalId,
        source: meta.lyricsMeta?.source ?? 'lrc',
        status: meta.lyricsMeta?.status ?? 'ready',
        granularity: lyricsGranularity,
        language: meta.lyricsMeta?.language ?? null,
        confidence: meta.lyricsMeta?.confidence ?? null,
        linesJson: lyricsLinesJson,
        updatedAt: now,
      });
    }
  } catch (error) {
    await releaseQuota(userId, totalNewBytes);
    for (const key of storedKeys) {
      try { await mediaDelete(key); } catch { /* ignore */ }
    }
    throw error;
  }

  const lyricsRow: TrackLyricsRow | undefined = lyricsLinesJson
    ? {
        track_id: finalId,
        source: meta.lyricsMeta?.source ?? 'lrc',
        status: meta.lyricsMeta?.status ?? 'ready',
        granularity: lyricsGranularity,
        language: meta.lyricsMeta?.language ?? null,
        confidence: meta.lyricsMeta?.confidence ?? null,
        lines_json: lyricsLinesJson,
        updated_at: now,
      }
    : undefined;
  return rowToTrack(row, lyricsRow);
}

export async function updatePrivateTrack(userId: string, trackId: string, patch: Partial<Track>): Promise<Track> {
  const existing = await getUserPrivateTrackRow(userId, trackId);
  if (!existing) throw new ApiError(404, 'Track not found.', 'not_found');

  const now = Date.now();
  const fields: Record<string, unknown> = {};
  if (typeof patch.title === 'string' && patch.title.trim()) fields.title = patch.title.trim().slice(0, 200);
  if (typeof patch.artist === 'string' && patch.artist.trim()) fields.artist = patch.artist.trim().slice(0, 200);
  if (patch.album !== undefined) fields.album = patch.album?.trim().slice(0, 200) || null;
  if (typeof patch.style === 'string') fields.style = patch.style;
  if (typeof patch.favorite === 'boolean') fields.favorite = patch.favorite ? 1 : 0;
  if (typeof patch.lyricsStatus === 'string') fields.lyrics_status = patch.lyricsStatus;
  if (patch.lyricsMeta !== undefined) fields.lyrics_meta_json = patch.lyricsMeta ? JSON.stringify(patch.lyricsMeta) : null;
  if (patch.lyricsText !== undefined) fields.lyrics_text = patch.lyricsText?.slice(0, 100_000) ?? null;
  if (typeof patch.lyricsOffset === 'number' && Number.isFinite(patch.lyricsOffset)) fields.lyrics_offset = patch.lyricsOffset;

  await store.updatePrivateTrackMeta(userId, trackId, fields, now);

  if (Array.isArray(patch.lyrics)) {
    if (patch.lyrics.length) {
      await store.upsertPrivateLyrics(userId, {
        trackId,
        source: patch.lyricsMeta?.source ?? 'manual',
        status: patch.lyricsMeta?.status ?? 'ready',
        granularity: patch.lyrics.some((l) => l.words?.length) ? 'word' : 'line',
        language: patch.lyricsMeta?.language ?? null,
        confidence: patch.lyricsMeta?.confidence ?? null,
        linesJson: JSON.stringify(patch.lyrics),
        updatedAt: now,
      });
    } else {
      await store.deletePrivateLyrics(userId, trackId);
    }
  }

  const updated = (await getUserPrivateTrackRow(userId, trackId))!;
  const lyricsRow = await store.getPrivateLyrics(userId, trackId);
  return rowToTrack(updated, lyricsRow ?? undefined);
}

export async function deletePrivateTrack(userId: string, trackId: string): Promise<boolean> {
  const row = await getUserPrivateTrackRow(userId, trackId);
  if (!row) return false;

  await store.deletePrivateTrackCascade(userId, trackId);

  const freed = (row.audio_bytes ?? 0) + (row.artwork_bytes ?? 0);
  if (freed > 0) await releaseQuota(userId, freed);

  if (row.audio_storage_key) {
    try { await mediaDelete(row.audio_storage_key); } catch { /* ignore */ }
  }
  if (row.artwork_storage_key) {
    try { await mediaDelete(row.artwork_storage_key); } catch { /* ignore */ }
  }
  return true;
}

export async function getPrivatePlaybackTarget(
  userId: string,
  trackId: string,
): Promise<{ url: string; direct: boolean }> {
  const row = await getUserPrivateTrackRow(userId, trackId);
  if (!row || !row.audio_storage_key) {
    throw new ApiError(404, 'Private audio track not found.', 'not_found');
  }
  const signed = await mediaSignedUrl(row.audio_storage_key, 3600);
  if (signed) {
    return { url: signed, direct: true };
  }
  const local = mediaLocalFile(row.audio_storage_key);
  if (!local) {
    throw new ApiError(404, 'Audio file is missing from storage.', 'missing_file');
  }
  return { url: `/api/v1/uploads/${encodeURIComponent(trackId)}/audio`, direct: false };
}

export async function streamPrivateTrackAudio(
  userId: string,
  trackId: string,
  rangeOrRequest: string | IncomingMessage | undefined,
  response: ServerResponse,
): Promise<void> {
  const row = await getUserPrivateTrackRow(userId, trackId);
  if (!row || !row.audio_storage_key) {
    throw new ApiError(404, 'Private audio track not found.', 'not_found');
  }

  const req = typeof rangeOrRequest === 'object' && rangeOrRequest !== null ? rangeOrRequest : undefined;
  const rangeHeader = typeof rangeOrRequest === 'string' ? rangeOrRequest : req?.headers.range;
  const isHead = req ? (req.method ?? 'GET').toUpperCase() === 'HEAD' : false;

  const signed = await mediaSignedUrl(row.audio_storage_key, 3600);
  if (signed) {
    // Browser <audio crossOrigin="use-credentials"> cannot follow a 302 redirect
    // to Supabase's `Access-Control-Allow-Origin: *` CDN, so proxy when an
    // Origin header or ?proxy=1 is present while keeping 302 for direct links.
    const url = req ? new URL(req.url || '/', 'http://localhost') : null;
    const forceProxy = url?.searchParams.get('proxy') === '1';
    const hasOrigin = !!req?.headers.origin;
    if (req && (forceProxy || hasOrigin)) {
      await proxySafeExternalStream(signed, req, response, {
        fallbackContentType: row.audio_mime || 'audio/mpeg',
        cacheControl: 'private, no-store',
      });
      return;
    }
    response.writeHead(302, { Location: signed, 'Cache-Control': 'private, no-store' }).end();
    return;
  }

  const local = mediaLocalFile(row.audio_storage_key);
  if (!local) {
    throw new ApiError(404, 'Audio file is missing from storage.', 'missing_file');
  }
  const size = local.size;
  const contentType = row.audio_mime || 'audio/mpeg';

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size) {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    response.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
    });
    if (isHead) {
      response.end();
      return;
    }
    const ranged = mediaLocalStream(row.audio_storage_key, { start, end });
    if (!ranged) throw new ApiError(404, 'Audio file is missing from storage.', 'missing_file');
    ranged.stream.pipe(response);
    return;
  }

  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(size),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
  });
  if (isHead) {
    response.end();
    return;
  }
  const stream = mediaLocalStream(row.audio_storage_key);
  if (!stream) throw new ApiError(404, 'Audio file is missing from storage.', 'missing_file');
  stream.stream.pipe(response);
}

export async function servePrivateTrackArtwork(userId: string, trackId: string, response: ServerResponse): Promise<void> {
  const row = await getUserPrivateTrackRow(userId, trackId);
  if (!row || !row.artwork_storage_key) {
    throw new ApiError(404, 'Artwork not found.', 'not_found');
  }
  const signed = await mediaSignedUrl(row.artwork_storage_key, 3600);
  if (signed) {
    response.writeHead(302, { Location: signed, 'Cache-Control': 'private, max-age=300' }).end();
    return;
  }
  const local = mediaLocalFile(row.artwork_storage_key);
  if (!local) {
    throw new ApiError(404, 'Artwork file not found.', 'not_found');
  }
  response.writeHead(200, {
    'Content-Type': row.artwork_mime || 'image/jpeg',
    'Content-Length': String(local.size),
    'Cache-Control': 'private, max-age=3600',
  });
  mediaLocalStream(row.artwork_storage_key)!.stream.pipe(response);
}

export async function readPrivateAudioBytes(userId: string, trackId: string): Promise<{ buffer: Buffer; contentType: string; filename: string; row: TrackRow }> {
  const row = await getUserPrivateTrackRow(userId, trackId);
  if (!row || !row.audio_storage_key) {
    throw new ApiError(404, 'Private audio track not found.', 'not_found');
  }
  const obj = await mediaGet(row.audio_storage_key);
  if (!obj) {
    throw new ApiError(404, 'Audio file is missing from storage.', 'missing_file');
  }
  return {
    buffer: obj.buffer,
    contentType: row.audio_mime || obj.contentType || 'audio/mpeg',
    filename: `${row.title}.${row.format || 'mp3'}`,
    row,
  };
}

/** Update artwork for an existing track (separate artwork upload endpoint). */
export async function setPrivateTrackArtwork(
  userId: string,
  trackId: string,
  decoded: { buffer: Buffer; mime: string; extension: string },
): Promise<void> {
  const row = await getUserPrivateTrackRow(userId, trackId);
  if (!row) throw new ApiError(404, 'Track not found.', 'not_found');
  const key = `private/${userId}/artwork/${trackId}${decoded.extension}`;
  await mediaPut(key, decoded.buffer, decoded.mime);
  if (row.artwork_storage_key && row.artwork_storage_key !== key) {
    try { await mediaDelete(row.artwork_storage_key); } catch { /* ignore */ }
  }
  await store.updateArtworkMeta(userId, trackId, key, decoded.mime, decoded.buffer.length, Date.now());
  await releaseQuota(userId, -(decoded.buffer.length - (row.artwork_bytes ?? 0)));
}

export function decodeSafeDataImage(
  dataUrl: string,
  maxBytes: number,
): { buffer: Buffer; mime: string; extension: string } | null {
  const match = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!match) return null;
  const buffer = Buffer.from(match[1], 'base64');
  if (!buffer.length || buffer.length > maxBytes) return null;
  const inspected = inspectRasterImage(buffer);
  if (!inspected) return null;
  return { buffer, mime: inspected.contentType, extension: inspected.extension };
}

async function checkAndReserveQuota(userId: string, bytes: number): Promise<void> {
  const now = Date.now();
  let row = await store.getQuota(userId);
  if (!row) {
    await store.ensureQuotaRow(userId, config.userQuotaBytes, now);
    row = await store.getQuota(userId);
  }
  const used = row?.used_bytes ?? 0;
  const quota = row?.quota_bytes ?? config.userQuotaBytes;
  if (used + bytes > quota) {
    throw new ApiError(413, 'Your private storage quota has been reached.', 'quota_exceeded');
  }
  await store.addQuota(userId, bytes, now);
}

async function releaseQuota(userId: string, bytes: number): Promise<void> {
  if (bytes === 0) return;
  await store.releaseQuota(userId, bytes, Date.now());
}

function rowToTrack(row: TrackRow, lyricsRow?: TrackLyricsRow): Track {
  let waveform: number[] | undefined;
  if (row.waveform_json) {
    try { waveform = JSON.parse(row.waveform_json) as number[]; } catch { /* ignore */ }
  }
  let lyricsMeta: LyricsMeta | undefined;
  if (row.lyrics_meta_json) {
    try { lyricsMeta = JSON.parse(row.lyrics_meta_json) as LyricsMeta; } catch { /* ignore */ }
  }
  let lyrics: LyricLine[] | undefined;
  if (lyricsRow?.lines_json) {
    try { lyrics = JSON.parse(lyricsRow.lines_json) as LyricLine[]; } catch { /* ignore */ }
  }
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album ?? undefined,
    year: row.year ?? undefined,
    format: row.format ?? undefined,
    src: `/api/v1/uploads/${encodeURIComponent(row.id)}/audio`,
    artwork: row.artwork_storage_key ? `/api/v1/uploads/${encodeURIComponent(row.id)}/artwork` : '',
    duration: row.duration ?? undefined,
    waveform,
    lyrics,
    lyricsText: row.lyrics_text ?? undefined,
    lyricsStatus: (row.lyrics_status as Track['lyricsStatus']) ?? 'none',
    lyricsMeta,
    lyricsOffset: row.lyrics_offset ?? 0,
    style: (row.style as StyleId) || 'cinematic',
    favorite: Number(row.favorite) === 1 || row.favorite === true,
    source: 'upload',
    genre: row.genre ?? undefined,
    createdAt: row.created_at,
  };
}
