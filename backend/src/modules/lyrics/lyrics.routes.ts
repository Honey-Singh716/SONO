import type { IncomingMessage, ServerResponse } from 'node:http';
import { requireAuth, type AuthContext } from '../../middleware/auth.ts';
import { ApiError, decodeHeader, readBody, readJsonBody, sendJson } from '../../utils/http.ts';
import type { CatalogService } from '../catalog/catalog.service.ts';
import { readPrivateAudioBytes } from '../uploads/uploads.service.ts';
import { lookupAuthorizedLyrics, type LyricsLookupInput } from './lyrics-provider.ts';
import {
  getLyricsStatus,
  getTranscriptionCapabilities,
  getTranscriptionMode,
  isCatalogTrackId,
  isTranscriptionConfigured,
  LyricsError,
  maxAllowedTranscriptionBytes,
  savePrivateLyrics,
  submitCatalogTranscription,
  submitUploadTranscription,
} from './lyrics.service.ts';
import { cleanSongMetadata } from '../../../../shared/utils/songIdentity.ts';
import type { LyricLine, LyricWord } from '../../../../shared/types/index.ts';

function sanitizeLyricLinesInput(raw: unknown): LyricLine[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new ApiError(400, 'Lyrics lines must be an array.', 'invalid_lyrics');
  }
  if (raw.length > 2000) {
    throw new ApiError(400, 'Lyrics payload exceeds the 2000-line limit.', 'invalid_lyrics');
  }
  const out: LyricLine[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new ApiError(400, 'Each lyric line must be an object.', 'invalid_lyrics');
    }
    const candidate = item as Record<string, unknown>;
    const start = Number(candidate.start);
    const end = Number(candidate.end);
    if (!Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end < start || end > 86_400) {
      throw new ApiError(400, 'Lyric line timestamps must be valid non-negative numbers.', 'invalid_lyrics');
    }
    if (typeof candidate.text !== 'string') {
      throw new ApiError(400, 'Lyric line text must be a string.', 'invalid_lyrics');
    }
    const text = candidate.text.slice(0, 1000);
    let words: LyricWord[] | undefined;
    if (candidate.words !== undefined) {
      if (!Array.isArray(candidate.words) || candidate.words.length > 200) {
        throw new ApiError(400, 'Lyric words must be an array of at most 200 items.', 'invalid_lyrics');
      }
      words = candidate.words.map((w) => {
        if (typeof w !== 'object' || w === null || Array.isArray(w)) {
          throw new ApiError(400, 'Each lyric word must be an object.', 'invalid_lyrics');
        }
        const wc = w as Record<string, unknown>;
        const ws = Number(wc.start);
        const we = Number(wc.end);
        if (!Number.isFinite(ws) || ws < 0 || !Number.isFinite(we) || we < ws || we > 86_400 || typeof wc.text !== 'string') {
          throw new ApiError(400, 'Lyric word entries must have valid timestamps and text.', 'invalid_lyrics');
        }
        return { text: wc.text.slice(0, 200), start: ws, end: we };
      });
    }
    out.push(words ? { start, end, text, words } : { start, end, text });
  }
  return out;
}

export async function handleLyricsRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  segments: string[],
  auth: AuthContext | null,
  catalog: CatalogService,
): Promise<boolean> {
  const method = (request.method ?? 'GET').toUpperCase();
  const trackId = segments[1];
  const action = segments[2];

  if (method === 'GET' && trackId === 'capabilities' && !action) {
    sendJson(response, 200, getTranscriptionCapabilities());
    return true;
  }

  // GET /api/v1/lyrics/lookup or /api/lyrics/lookup
  if (method === 'GET' && trackId === 'lookup' && !action) {
    const input = parseLyricsLookup(url);
    const hit = await lookupAuthorizedLyrics(input, (lookup) => catalog.lookupJamendoLyrics(lookup));
    sendJson(response, 200, { hit });
    return true;
  }

  if (!trackId) return false;

  // GET /api/v1/lyrics/:trackId
  if (method === 'GET' && !action) {
    if (!isCatalogTrackId(trackId)) {
      const ctx = requireAuth(request, auth);
      response.setHeader('Cache-Control', 'no-store');
      sendJson(response, 200, await getLyricsStatus(trackId, ctx.user.id));
      return true;
    }
    response.setHeader('Cache-Control', 'no-store');
    sendJson(response, 200, await getLyricsStatus(trackId, auth?.user.id));
    return true;
  }

  // PUT /api/v1/lyrics/:trackId (save private manual/LRC lyrics for current user)
  if (method === 'PUT' && !action) {
    if (trackId.length > 200) {
      throw new ApiError(400, 'Track identifier is too long.', 'invalid_track_id');
    }
    const ctx = requireAuth(request, auth);
    const body = await readJsonBody<{
      source?: 'lrc' | 'manual' | 'embedded';
      status?: 'ready' | 'estimated' | 'unverified';
      language?: string | null;
      confidence?: number | null;
      lines?: unknown;
    }>(request, 512 * 1024);
    const allowedSources = new Set(['lrc', 'manual', 'embedded']);
    const allowedStatuses = new Set(['ready', 'estimated', 'unverified']);
    const source = body.source ?? 'manual';
    if (!allowedSources.has(source)) {
      throw new ApiError(400, 'Unsupported lyrics source.', 'invalid_lyrics');
    }
    const status = body.status ?? 'ready';
    if (!allowedStatuses.has(status)) {
      throw new ApiError(400, 'Unsupported lyrics status.', 'invalid_lyrics');
    }
    const language = body.language == null
      ? null
      : typeof body.language === 'string' && body.language.trim().length <= 24
        ? body.language.trim() || null
        : (() => { throw new ApiError(400, 'Invalid lyrics language.', 'invalid_lyrics'); })();
    const confidence = body.confidence == null
      ? null
      : typeof body.confidence === 'number' && Number.isFinite(body.confidence) && body.confidence >= 0 && body.confidence <= 1
        ? body.confidence
        : (() => { throw new ApiError(400, 'Lyrics confidence must be between 0 and 1.', 'invalid_lyrics'); })();
    const lines = sanitizeLyricLinesInput(body.lines);
    await savePrivateLyrics(ctx.user.id, {
      trackId,
      source,
      status,
      granularity: lines.some((l) => l.words?.length) ? 'word' : lines.length ? 'line' : 'none',
      language,
      confidence,
      lines,
      updatedAt: Date.now(),
    });
    sendJson(response, 200, { ok: true });
    return true;
  }

  // POST /api/v1/lyrics/:trackId/process
  if (method === 'POST' && action === 'process') {
    const ctx = requireAuth(request, auth);
    if (!isTranscriptionConfigured()) {
      sendJson(response, 503, { error: 'Server transcription is not configured. Enable local Whisper venv or set GROQ_API_KEY.' });
      return true;
    }
    const mode = getTranscriptionMode();
    const consent = request.headers['x-user-consent'] === 'true';
    if (!consent) {
      sendJson(response, 400, { error: 'Explicit audio-processing consent is required.' });
      return true;
    }
    const requestedModel = decodeHeader(request.headers['x-whisper-model']).trim() || undefined;
    const type = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type === 'application/json') {
      const payload = await readJsonBody<{ source?: string; model?: string }>(request, 4096);
      const model = payload.model?.trim() || requestedModel;
      if (payload.source === 'upload') {
        const stored = await readPrivateAudioBytes(ctx.user.id, trackId);
        const job = await submitUploadTranscription(trackId, {
          title: stored.row.title,
          artist: stored.row.artist,
          duration: stored.row.duration ?? 0,
          contentType: stored.contentType,
          filename: stored.filename,
          model,
        }, stored.buffer, consent, ctx.user.id);
        sendJson(response, ('cached' in job && job.cached) || job.duplicate ? 200 : 202, job);
        return true;
      }
      if (payload.source !== 'catalog') {
        throw new LyricsError(400, 'A valid catalog or upload transcription source is required.');
      }
      const source = mode === 'local'
        ? await catalog.getLocalTranscriptionSource(trackId)
        : await catalog.getLicensedTranscriptionSource(trackId);
      if (!source) {
        throw new LyricsError(403, mode === 'local'
          ? 'This catalog track is not streamable or unavailable for local transcription.'
          : 'This catalog track does not have a supported license for external transcription.');
      }
      const job = await submitCatalogTranscription(trackId, {
        title: source.track.title,
        artist: source.track.artist,
        duration: source.track.duration ?? 0,
        contentType: 'application/octet-stream',
        filename: `${source.track.title}.audio`,
        provider: source.provider,
        audioUrl: source.audioUrl,
        language: source.track.language,
        model,
      }, consent, ctx.user.id);
      sendJson(response, ('cached' in job && job.cached) || job.duplicate ? 200 : 202, job);
      return true;
    }

    if (!type.startsWith('audio/')) {
      sendJson(response, 415, { error: 'Upload an audio file to request transcription.' });
      return true;
    }
    const audio = await readBody(request, maxAllowedTranscriptionBytes(mode));
    const duration = Number(request.headers['x-track-duration']);
    const job = await submitUploadTranscription(trackId, {
      title: decodeHeader(request.headers['x-track-title']),
      artist: decodeHeader(request.headers['x-track-artist']),
      duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
      contentType: type,
      filename: decodeHeader(request.headers['x-audio-filename']) || 'upload.audio',
      model: requestedModel,
    }, audio, consent, ctx.user.id);
    sendJson(response, ('cached' in job && job.cached) || job.duplicate ? 200 : 202, job);
    return true;
  }

  return false;
}

function parseLyricsLookup(url: URL): LyricsLookupInput {
  const rawArtist = (url.searchParams.get('artist') ?? '').trim();
  const rawTitle = (url.searchParams.get('title') ?? '').trim();
  const cleaned = cleanSongMetadata({ artist: rawArtist, title: rawTitle });
  const artist = cleaned.artist || (rawArtist && !/^unknown/i.test(rawArtist) ? rawArtist : '');
  const title = cleaned.title || rawTitle;
  const durationText = url.searchParams.get('duration');
  const duration = durationText == null ? 0 : Number(durationText);
  const providerTrackId = (url.searchParams.get('providerTrackId') ?? '').trim();
  const provider = (url.searchParams.get('provider') ?? '').trim();
  const album = (url.searchParams.get('album') ?? '').trim();
  const language = (url.searchParams.get('language') ?? '').trim();
  if (!title || title.length > 200 || artist.length > 200) {
    throw new RangeError('Lyrics lookup requires a title and optional artist of at most 200 characters.');
  }
  if (!Number.isFinite(duration) || duration < 0 || duration > 24 * 60 * 60) {
    throw new RangeError('Lyrics lookup duration must be between 0 and 86400 seconds.');
  }
  if (providerTrackId.length > 200) throw new RangeError('Provider track ID is too long.');
  if (provider && !['archive', 'audius', 'jamendo', 'openverse'].includes(provider)) {
    throw new RangeError('Unsupported lyrics provider.');
  }
  if (album.length > 200 || language.length > 20) {
    throw new RangeError('Lyrics album or language metadata is too long.');
  }
  return {
    ...(provider ? { provider } : {}),
    ...(providerTrackId ? { providerTrackId } : {}),
    artist,
    title,
    ...(album ? { album } : {}),
    duration,
    ...(language ? { language } : {}),
  };
}
