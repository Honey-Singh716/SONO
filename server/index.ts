import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { db } from './db.ts';
import { CatalogService } from './catalog.ts';
import { getLyricsStatus, isTranscriptionConfigured, LyricsError, recoverLyricsJobs, submitCatalogTranscription, submitUploadTranscription } from './lyrics.ts';
import { ProviderError } from './providers/common.ts';
import { lookupAuthorizedLyrics, type LyricsLookupInput } from './lyrics-provider.ts';

const catalog = new CatalogService();
const host = process.env.API_HOST || '127.0.0.1';
const port = positiveInt(process.env.API_PORT, 4174);
const maxAudioBytes = positiveInt(process.env.GROQ_MAX_UPLOAD_BYTES, 25 * 1024 * 1024);
const server = createServer((request, response) => void handle(request, response));
const rateCounts = new Map<string, { count: number; resetAt: number }>();

server.requestTimeout = 30_000;
server.headersTimeout = 35_000;
recoverLyricsJobs();
server.listen(port, host, () => {
  console.log(`Songwrap API listening on http://${host}:${port}`);
});

server.on('error', (error) => {
  console.error('Songwrap API server error:', error);
  process.exitCode = 1;
});

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  applyHeaders(request, response);
  if (request.method === 'OPTIONS') {
    response.writeHead(204).end();
    return;
  }
  if (!allowRate(request, response)) return;

  const url = new URL(request.url || '/', `http://${host}:${port}`);
  const segments = url.pathname.split('/').filter(Boolean).map(decodeSegment);
  if (segments[0] !== 'api') {
    sendJson(response, 404, { error: 'Route not found' });
    return;
  }
  try {
    if (request.method === 'GET' && url.pathname === '/api/health') {
      sendJson(response, 200, {
        ok: true,
        aiLyricsEnabled: isTranscriptionConfigured(),
        providers: {
          openverse: true,
          archive: true,
          audius: true,
          jamendo: !!process.env.JAMENDO_CLIENT_ID?.trim(),
          musicbrainz: true,
          coverArtArchive: true,
        },
      });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/catalog/stats') {
      sendJson(response, 200, catalog.getStats());
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/catalog/search') {
      const query = url.searchParams.get('q') ?? '';
      const offset = parsePageValue(url.searchParams.get('offset'), 0);
      const limit = parsePageValue(url.searchParams.get('limit'), 20);
      sendJson(response, 200, await catalog.search(query, offset, limit));
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/catalog/trending') {
      const offset = parsePageValue(url.searchParams.get('offset'), 0);
      const limit = parsePageValue(url.searchParams.get('limit'), 20);
      sendJson(response, 200, await catalog.trending(offset, limit));
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/lyrics/lookup') {
      const input = parseLyricsLookup(url);
      const hit = await lookupAuthorizedLyrics(input, (lookup) => catalog.lookupJamendoLyrics(lookup));
      sendJson(response, 200, { hit });
      return;
    }

    if (segments[1] === 'lyrics' && request.method === 'GET' && segments[2] && segments.length === 3) {
      response.setHeader('Cache-Control', 'no-store');
      sendJson(response, 200, getLyricsStatus(segments[2]));
      return;
    }
    if (segments[1] === 'lyrics' && request.method === 'POST' && segments[2] && segments[3] === 'process') {
      if (request.headers['x-user-consent'] !== 'true') {
        sendJson(response, 400, { error: 'Explicit audio-processing consent is required.' });
        return;
      }
      if (!isTranscriptionConfigured()) {
        sendJson(response, 503, { error: 'Server transcription is not configured. Set GROQ_API_KEY in the server environment.' });
        return;
      }
      const type = (request.headers['content-type'] ?? '').split(';')[0].trim();
      if (type === 'application/json') {
        const body = await readBody(request, 2048);
        let payload: { source?: string };
        try {
          payload = JSON.parse(body.toString('utf8')) as { source?: string };
        } catch {
          throw new LyricsError(400, 'The transcription request body is invalid.');
        }
        if (payload.source !== 'catalog') {
          throw new LyricsError(400, 'A valid catalog transcription source is required.');
        }
        const source = await catalog.getLicensedTranscriptionSource(segments[2]);
        if (!source) {
          throw new LyricsError(403, 'This catalog track does not have a supported license for external transcription.');
        }
        const job = submitCatalogTranscription(segments[2], {
          title: source.track.title,
          artist: source.track.artist,
          duration: source.track.duration ?? 0,
          contentType: 'application/octet-stream',
          filename: `${source.track.title}.audio`,
          provider: source.provider,
          audioUrl: source.audioUrl,
          language: source.track.language,
        }, true);
        sendJson(response, ('cached' in job && job.cached) || job.duplicate ? 200 : 202, job);
        return;
      }
      if (!type.startsWith('audio/')) {
        sendJson(response, 415, { error: 'Upload an audio file to request transcription.' });
        return;
      }
      const audio = await readBody(request, maxAudioBytes);
      const duration = Number(request.headers['x-track-duration']);
      const job = submitUploadTranscription(segments[2], {
        title: decodeHeader(request.headers['x-track-title']),
        artist: decodeHeader(request.headers['x-track-artist']),
        duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
        contentType: type,
        filename: decodeHeader(request.headers['x-audio-filename']) || 'upload.audio',
      }, audio, true);
      sendJson(response, job.duplicate ? 200 : 202, job);
      return;
    }

    const resource = segments[2];
    const id = segments[3];
    if (request.method === 'GET' && resource === 'tracks' && id && segments[4] === 'stream') {
      const streamUrl = await catalog.getStreamUrl(id);
      if (!streamUrl) {
        sendJson(response, 404, { error: 'A stream is not available for this track.' });
        return;
      }
      const controller = new AbortController();
      response.on('close', () => {
        if (!response.writableFinished) controller.abort();
      });
      let upstream: Response;
      try {
        upstream = await fetch(streamUrl, {
          headers: request.headers.range ? { Range: request.headers.range } : undefined,
          signal: controller.signal,
        });
      } catch (error) {
        throw new ProviderError(
          `Provider stream request failed: ${error instanceof Error ? error.message : 'network error'}`,
          'catalog',
        );
      }
      if (!upstream.ok && upstream.status !== 206 && upstream.status !== 416) {
        sendJson(response, 502, { error: `Music provider stream failed (${upstream.status}).` });
        return;
      }
      const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
      for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const value = upstream.headers.get(header);
        if (value) headers[header] = value;
      }
      response.writeHead(upstream.status, headers);
      if (!upstream.body) {
        response.end();
        return;
      }
      void pipeline(Readable.fromWeb(upstream.body), response).catch((error: unknown) => {
        if (!response.destroyed) {
          console.error('Provider stream forwarding failed:', error);
          response.destroy(error instanceof Error ? error : undefined);
        }
      });
      return;
    }
    if (request.method === 'GET' && resource === 'tracks' && id) {
      const track = await catalog.getTrack(id);
      sendJson(response, track ? 200 : 404, track ?? { error: 'Track not found' });
      return;
    }
    if (request.method === 'GET' && resource === 'artists' && id) {
      if (segments[4] === 'tracks') {
        const offset = parsePageValue(url.searchParams.get('offset'), 0);
        const limit = parsePageValue(url.searchParams.get('limit'), 20);
        sendJson(response, 200, await catalog.getArtistTracks(id, offset, limit));
        return;
      }
      const artist = await catalog.getArtist(id);
      sendJson(response, artist ? 200 : 404, artist ?? { error: 'Artist not found' });
      return;
    }
    if (request.method === 'GET' && resource === 'albums' && id) {
      if (segments[4] === 'tracks') {
        const offset = parsePageValue(url.searchParams.get('offset'), 0);
        const limit = parsePageValue(url.searchParams.get('limit'), 20);
        sendJson(response, 200, await catalog.getAlbumTracks(id, offset, limit));
        return;
      }
      const album = await catalog.getAlbum(id);
      sendJson(response, album ? 200 : 404, album ?? { error: 'Album not found' });
      return;
    }

    sendJson(response, 404, { error: 'Route not found' });
  } catch (error) {
    if (error instanceof RangeError) {
      sendJson(response, 400, { error: error.message });
      return;
    }
    if (error instanceof LyricsError) {
      sendJson(response, error.status, { error: error.message });
      return;
    }
    if (error instanceof ProviderError) {
      const status = error.status === 429 ? 503 : error.status === 503 ? 503 : 502;
      sendJson(response, status, { error: error.message, provider: error.provider });
      return;
    }
    console.error('Songwrap API request failed:', error);
    sendJson(response, 500, { error: 'Internal server error' });
  }
}

function applyHeaders(request: IncomingMessage, response: ServerResponse): void {
  const origin = request.headers.origin;
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1):5173$/.test(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, X-User-Consent, X-Track-Title, X-Track-Artist, X-Track-Duration, X-Audio-Filename',
    );
  }
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
}

function allowRate(request: IncomingMessage, response: ServerResponse): boolean {
  const address = request.socket.remoteAddress ?? 'unknown';
  const now = Date.now();
  const key = `${address}:${request.url?.includes('/process') ? 'upload' : 'api'}`;
  const max = key.endsWith(':upload') ? 3 : 120;
  const current = rateCounts.get(key);
  if (!current || current.resetAt <= now) {
    rateCounts.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  current.count += 1;
  if (current.count <= max) return true;
  response.setHeader('Retry-After', Math.max(1, Math.ceil((current.resetAt - now) / 1000)));
  sendJson(response, 429, { error: 'Too many requests. Try again shortly.' });
  return false;
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const contentLength = Number(request.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > limit) {
    throw new LyricsError(413, `Audio size exceeds the ${limit}-byte server limit.`);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) throw new LyricsError(413, `Audio size exceeds the ${limit}-byte server limit.`);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}

function parsePageValue(value: string | null, fallback: number): number {
  if (value == null) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new RangeError('Pagination values must be non-negative integers.');
  return parsed;
}

function decodeSegment(value: string): string {
  try { return decodeURIComponent(value); } catch { return ''; }
}

function decodeHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] ?? '' : value ?? '';
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseLyricsLookup(url: URL): LyricsLookupInput {
  const artist = (url.searchParams.get('artist') ?? '').trim();
  const title = (url.searchParams.get('title') ?? '').trim();
  const durationText = url.searchParams.get('duration');
  const duration = durationText == null ? 0 : Number(durationText);
  const providerTrackId = (url.searchParams.get('providerTrackId') ?? '').trim();
  const provider = (url.searchParams.get('provider') ?? '').trim();
  const album = (url.searchParams.get('album') ?? '').trim();
  const language = (url.searchParams.get('language') ?? '').trim();
  if (!artist || artist.length > 200 || !title || title.length > 200) {
    throw new RangeError('Lyrics lookup requires an artist and title of at most 200 characters.');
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

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

process.on('SIGINT', () => server.close(() => db.close()));
process.on('SIGTERM', () => server.close(() => db.close()));
