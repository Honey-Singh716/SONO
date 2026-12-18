import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { config } from '../../config/env.ts';
import { privateDb } from '../../database/privateDb.ts';
import { inspectAudio, inspectRasterImage, safeStoragePath } from '../../security/uploadValidation.ts';
import { ApiError } from '../../utils/http.ts';
import type { LyricLine, LyricsMeta, StyleId, Track } from '../../../../shared/types/index.ts';

interface PrivateTrackRow {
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
  favorite: number;
  lyrics_status: string;
  lyrics_meta_json: string | null;
  lyrics_text: string | null;
  lyrics_offset: number;
  created_at: number;
  updated_at: number;
}

interface PrivateLyricsRow {
  track_id: string;
  source: string;
  status: string;
  granularity: string;
  language: string | null;
  confidence: number | null;
  lines_json: string;
  updated_at: number;
}

export interface CreateUploadInput {
  id?: string;
  title: string;
  artist: string;
  album?: string;
  year?: string;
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

export function listUserPrivateTracks(userId: string): Track[] {
  const rows = privateDb.prepare(`
    SELECT * FROM private_tracks WHERE user_id = ? ORDER BY created_at DESC
  `).all(userId) as unknown as PrivateTrackRow[];

  const lyricsRows = privateDb.prepare(`
    SELECT track_id, source, status, granularity, language, confidence, lines_json, updated_at
    FROM private_lyrics WHERE user_id = ?
  `).all(userId) as unknown as PrivateLyricsRow[];
  const lyricsByTrack = new Map(lyricsRows.map((row) => [row.track_id, row]));

  return rows.map((row) => rowToTrack(row, lyricsByTrack.get(row.id)));
}

export function getUserPrivateTrackRow(userId: string, trackId: string): PrivateTrackRow | null {
  const row = privateDb.prepare(`
    SELECT * FROM private_tracks WHERE id = ? AND user_id = ?
  `).get(trackId, userId) as PrivateTrackRow | undefined;
  return row ?? null;
}

export function createPrivateUpload(
  userId: string,
  meta: CreateUploadInput,
  audioBuffer: Buffer,
): Track {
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
  checkAndReserveQuota(userId, totalNewBytes);

  const trackId = meta.id && /^[0-9a-f-]{8,64}$/i.test(meta.id) ? meta.id : randomUUID();
  const existing = privateDb.prepare('SELECT id, user_id FROM private_tracks WHERE id = ?').get(trackId) as
    | { id: string; user_id: string }
    | undefined;
  const finalId = existing && existing.user_id !== userId ? randomUUID() : trackId;
  if (existing && existing.user_id === userId) {
    releaseQuota(userId, totalNewBytes);
    return listUserPrivateTracks(userId).find((t) => t.id === finalId)!;
  }

  const audioStorageKey = `private/${userId}/audio/${finalId}${audioFormat.extension}`;
  const audioFilePath = safeStoragePath(config.storageDir, 'private', userId, 'audio', `${finalId}${audioFormat.extension}`);
  let artworkStorageKey: string | null = null;
  let artworkFilePath: string | null = null;
  if (artworkBuffer && artworkExt) {
    artworkStorageKey = `private/${userId}/artwork/${finalId}${artworkExt}`;
    artworkFilePath = safeStoragePath(config.storageDir, 'private', userId, 'artwork', `${finalId}${artworkExt}`);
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

  try {
    mkdirSync(dirname(audioFilePath), { recursive: true });
    writeFileSync(audioFilePath, audioBuffer, { flag: 'wx' });
    if (artworkBuffer && artworkFilePath) {
      mkdirSync(dirname(artworkFilePath), { recursive: true });
      writeFileSync(artworkFilePath, artworkBuffer, { flag: 'wx' });
    }

    privateDb.exec('BEGIN');
    try {
      privateDb.prepare(`
        INSERT INTO private_tracks(
          id, user_id, title, artist, album, year, format, duration, waveform_json,
          audio_storage_key, audio_mime, audio_bytes,
          artwork_storage_key, artwork_mime, artwork_bytes,
          style, favorite, lyrics_status, lyrics_meta_json, lyrics_text, lyrics_offset,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        finalId,
        userId,
        cleanTitle,
        cleanArtist,
        cleanAlbum,
        cleanYear,
        audioFormat.extension.slice(1),
        duration,
        waveform.length ? JSON.stringify(waveform) : null,
        audioStorageKey,
        audioFormat.contentType,
        audioBuffer.length,
        artworkStorageKey,
        artworkMime,
        artworkBuffer?.length ?? 0,
        meta.style ?? 'cinematic',
        meta.favorite ? 1 : 0,
        meta.lyricsStatus ?? (meta.lyrics?.length ? 'lrc' : meta.lyricsText ? 'embedded' : 'none'),
        meta.lyricsMeta ? JSON.stringify(meta.lyricsMeta) : null,
        meta.lyricsText?.slice(0, 100_000) ?? null,
        Number.isFinite(meta.lyricsOffset) ? meta.lyricsOffset! : 0,
        meta.createdAt && Number.isFinite(meta.createdAt) ? meta.createdAt : now,
        now,
      );

      if (meta.lyrics?.length) {
        privateDb.prepare(`
          INSERT INTO private_lyrics(user_id, track_id, source, status, granularity, language, confidence, lines_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, track_id) DO UPDATE SET
            source = excluded.source, status = excluded.status, granularity = excluded.granularity,
            language = excluded.language, confidence = excluded.confidence,
            lines_json = excluded.lines_json, updated_at = excluded.updated_at
        `).run(
          userId,
          finalId,
          meta.lyricsMeta?.source ?? 'lrc',
          meta.lyricsMeta?.status ?? 'ready',
          meta.lyrics.some((l) => l.words?.length) ? 'word' : 'line',
          meta.lyricsMeta?.language ?? null,
          meta.lyricsMeta?.confidence ?? null,
          JSON.stringify(meta.lyrics),
          now,
        );
      }

      privateDb.exec('COMMIT');
    } catch (error) {
      privateDb.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    releaseQuota(userId, totalNewBytes);
    try { if (existsSync(audioFilePath)) unlinkSync(audioFilePath); } catch { /* ignore */ }
    try { if (artworkFilePath && existsSync(artworkFilePath)) unlinkSync(artworkFilePath); } catch { /* ignore */ }
    throw error;
  }

  const row = getUserPrivateTrackRow(userId, finalId)!;
  const lyricsRow = privateDb.prepare(
    'SELECT track_id, source, status, granularity, language, confidence, lines_json, updated_at FROM private_lyrics WHERE user_id = ? AND track_id = ?',
  ).get(userId, finalId) as PrivateLyricsRow | undefined;
  return rowToTrack(row, lyricsRow);
}

export function updatePrivateTrack(userId: string, trackId: string, patch: Partial<Track>): Track {
  const existing = getUserPrivateTrackRow(userId, trackId);
  if (!existing) throw new ApiError(404, 'Track not found.', 'not_found');

  const now = Date.now();
  const nextTitle = typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 200) : existing.title;
  const nextArtist = typeof patch.artist === 'string' && patch.artist.trim() ? patch.artist.trim().slice(0, 200) : existing.artist;
  const nextAlbum = patch.album !== undefined ? (patch.album?.trim().slice(0, 200) || null) : existing.album;
  const nextStyle = typeof patch.style === 'string' ? patch.style : existing.style;
  const nextFav = typeof patch.favorite === 'boolean' ? (patch.favorite ? 1 : 0) : existing.favorite;
  const nextLyricsStatus = typeof patch.lyricsStatus === 'string' ? patch.lyricsStatus : existing.lyrics_status;
  const nextLyricsMeta = patch.lyricsMeta !== undefined
    ? (patch.lyricsMeta ? JSON.stringify(patch.lyricsMeta) : null)
    : existing.lyrics_meta_json;
  const nextLyricsText = patch.lyricsText !== undefined
    ? (patch.lyricsText?.slice(0, 100_000) ?? null)
    : existing.lyrics_text;
  const nextOffset = typeof patch.lyricsOffset === 'number' && Number.isFinite(patch.lyricsOffset)
    ? patch.lyricsOffset
    : existing.lyrics_offset;

  privateDb.exec('BEGIN');
  try {
    privateDb.prepare(`
      UPDATE private_tracks SET
        title = ?, artist = ?, album = ?, style = ?, favorite = ?,
        lyrics_status = ?, lyrics_meta_json = ?, lyrics_text = ?, lyrics_offset = ?, updated_at = ?
      WHERE id = ? AND user_id = ?
    `).run(
      nextTitle,
      nextArtist,
      nextAlbum,
      nextStyle,
      nextFav,
      nextLyricsStatus,
      nextLyricsMeta,
      nextLyricsText,
      nextOffset,
      now,
      trackId,
      userId,
    );

    if (Array.isArray(patch.lyrics)) {
      if (patch.lyrics.length) {
        const source = patch.lyricsMeta?.source ?? 'manual';
        const status = patch.lyricsMeta?.status ?? 'ready';
        privateDb.prepare(`
          INSERT INTO private_lyrics(user_id, track_id, source, status, granularity, language, confidence, lines_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, track_id) DO UPDATE SET
            source = excluded.source, status = excluded.status, granularity = excluded.granularity,
            language = excluded.language, confidence = excluded.confidence,
            lines_json = excluded.lines_json, updated_at = excluded.updated_at
        `).run(
          userId,
          trackId,
          source,
          status,
          patch.lyrics.some((l) => l.words?.length) ? 'word' : 'line',
          patch.lyricsMeta?.language ?? null,
          patch.lyricsMeta?.confidence ?? null,
          JSON.stringify(patch.lyrics),
          now,
        );
      } else {
        privateDb.prepare('DELETE FROM private_lyrics WHERE user_id = ? AND track_id = ?').run(userId, trackId);
      }
    }
    privateDb.exec('COMMIT');
  } catch (error) {
    privateDb.exec('ROLLBACK');
    throw error;
  }

  const updated = getUserPrivateTrackRow(userId, trackId)!;
  const lyricsRow = privateDb.prepare(
    'SELECT track_id, source, status, granularity, language, confidence, lines_json, updated_at FROM private_lyrics WHERE user_id = ? AND track_id = ?',
  ).get(userId, trackId) as PrivateLyricsRow | undefined;
  return rowToTrack(updated, lyricsRow);
}

export function deletePrivateTrack(userId: string, trackId: string): boolean {
  const row = getUserPrivateTrackRow(userId, trackId);
  if (!row) return false;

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

  const freed = (row.audio_bytes ?? 0) + (row.artwork_bytes ?? 0);
  if (freed > 0) releaseQuota(userId, freed);

  if (row.audio_storage_key) {
    try {
      const p = safeStoragePath(config.storageDir, ...row.audio_storage_key.split('/'));
      if (existsSync(p)) unlinkSync(p);
    } catch { /* ignore */ }
  }
  if (row.artwork_storage_key) {
    try {
      const p = safeStoragePath(config.storageDir, ...row.artwork_storage_key.split('/'));
      if (existsSync(p)) unlinkSync(p);
    } catch { /* ignore */ }
  }
  return true;
}

export function streamPrivateTrackAudio(
  userId: string,
  trackId: string,
  rangeHeader: string | undefined,
  response: ServerResponse,
): void {
  const row = getUserPrivateTrackRow(userId, trackId);
  if (!row || !row.audio_storage_key) {
    throw new ApiError(404, 'Private audio track not found.', 'not_found');
  }
  const filePath = safeStoragePath(config.storageDir, ...row.audio_storage_key.split('/'));
  if (!existsSync(filePath)) {
    throw new ApiError(404, 'Audio file is missing from storage.', 'missing_file');
  }

  const size = statSync(filePath).size;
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
    createReadStream(filePath, { start, end }).pipe(response);
    return;
  }

  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(size),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
  });
  createReadStream(filePath).pipe(response);
}

export function servePrivateTrackArtwork(userId: string, trackId: string, response: ServerResponse): void {
  const row = getUserPrivateTrackRow(userId, trackId);
  if (!row || !row.artwork_storage_key) {
    throw new ApiError(404, 'Artwork not found.', 'not_found');
  }
  const filePath = safeStoragePath(config.storageDir, ...row.artwork_storage_key.split('/'));
  if (!existsSync(filePath)) {
    throw new ApiError(404, 'Artwork file not found.', 'not_found');
  }
  const size = statSync(filePath).size;
  response.writeHead(200, {
    'Content-Type': row.artwork_mime || 'image/jpeg',
    'Content-Length': String(size),
    'Cache-Control': 'private, max-age=3600',
  });
  createReadStream(filePath).pipe(response);
}

export function readPrivateAudioBytes(userId: string, trackId: string): { buffer: Buffer; contentType: string; filename: string; row: PrivateTrackRow } {
  const row = getUserPrivateTrackRow(userId, trackId);
  if (!row || !row.audio_storage_key) {
    throw new ApiError(404, 'Private audio track not found.', 'not_found');
  }
  const filePath = safeStoragePath(config.storageDir, ...row.audio_storage_key.split('/'));
  if (!existsSync(filePath)) {
    throw new ApiError(404, 'Audio file is missing from storage.', 'missing_file');
  }
  return {
    buffer: readFileSync(filePath),
    contentType: row.audio_mime || 'audio/mpeg',
    filename: `${row.title}.${row.format || 'mp3'}`,
    row,
  };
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

function checkAndReserveQuota(userId: string, bytes: number): void {
  const now = Date.now();
  privateDb.prepare(`
    INSERT OR IGNORE INTO storage_quotas(user_id, used_bytes, quota_bytes, updated_at)
    VALUES (?, 0, ?, ?)
  `).run(userId, config.userQuotaBytes, now);

  const row = privateDb.prepare('SELECT used_bytes, quota_bytes FROM storage_quotas WHERE user_id = ?').get(userId) as
    | { used_bytes: number; quota_bytes: number }
    | undefined;
  const used = row?.used_bytes ?? 0;
  const quota = row?.quota_bytes ?? config.userQuotaBytes;
  if (used + bytes > quota) {
    throw new ApiError(413, 'Your private storage quota has been reached.', 'quota_exceeded');
  }
  privateDb.prepare('UPDATE storage_quotas SET used_bytes = used_bytes + ?, updated_at = ? WHERE user_id = ?').run(bytes, now, userId);
}

function releaseQuota(userId: string, bytes: number): void {
  privateDb.prepare(`
    UPDATE storage_quotas SET used_bytes = MAX(0, used_bytes - ?), updated_at = ? WHERE user_id = ?
  `).run(bytes, Date.now(), userId);
}

function rowToTrack(row: PrivateTrackRow, lyricsRow?: PrivateLyricsRow): Track {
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
    favorite: row.favorite === 1,
    source: 'upload',
    createdAt: row.created_at,
  };
}
