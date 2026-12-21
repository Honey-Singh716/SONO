import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertSafeExternalTarget } from '../../security/ssrf.ts';
import { ProviderError } from '../music-providers/common.ts';
import { parsePageValue, sendJson } from '../../utils/http.ts';
import type { CatalogService } from './catalog.service.ts';

export async function handleCatalogRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  segments: string[],
  catalog: CatalogService,
): Promise<boolean> {
  if (request.method !== 'GET') return false;

  // Strip prefix: either /api/catalog/... or /api/v1/catalog/... or /api/v1/{search,tracks,artists,albums}
  const rest = segments[0] === 'catalog' ? segments.slice(1) : segments;
  const resource = rest[0];
  const id = rest[1];
  const sub = rest[2];

  if (resource === 'stats' && !id) {
    sendJson(response, 200, catalog.getStats());
    return true;
  }

  if (resource === 'search' && !id) {
    const query = url.searchParams.get('q') ?? '';
    const offset = parsePageValue(url.searchParams.get('offset'), 0);
    const limit = parsePageValue(url.searchParams.get('limit'), 20);
    sendJson(response, 200, await catalog.search(query, offset, limit));
    return true;
  }

  if (resource === 'trending' && !id) {
    const offset = parsePageValue(url.searchParams.get('offset'), 0);
    const limit = parsePageValue(url.searchParams.get('limit'), 20);
    sendJson(response, 200, await catalog.trending(offset, limit));
    return true;
  }

  if (resource === 'tracks' && id && (sub === 'stream' || sub === 'playback')) {
    const streamUrl = await catalog.getStreamUrl(id);
    if (!streamUrl) {
      sendJson(response, 404, { error: 'A stream is not available for this track.' });
      return true;
    }
    await proxySafeExternalStream(streamUrl, request, response);
    return true;
  }

  if (resource === 'tracks' && id && !sub) {
    const track = await catalog.getTrack(id);
    sendJson(response, track ? 200 : 404, track ?? { error: 'Track not found' });
    return true;
  }

  if (resource === 'artists' && id) {
    if (sub === 'tracks') {
      const offset = parsePageValue(url.searchParams.get('offset'), 0);
      const limit = parsePageValue(url.searchParams.get('limit'), 20);
      sendJson(response, 200, await catalog.getArtistTracks(id, offset, limit));
      return true;
    }
    if (!sub) {
      const artist = await catalog.getArtist(id);
      sendJson(response, artist ? 200 : 404, artist ?? { error: 'Artist not found' });
      return true;
    }
  }

  if (resource === 'albums' && id) {
    if (sub === 'tracks') {
      const offset = parsePageValue(url.searchParams.get('offset'), 0);
      const limit = parsePageValue(url.searchParams.get('limit'), 20);
      sendJson(response, 200, await catalog.getAlbumTracks(id, offset, limit));
      return true;
    }
    if (!sub) {
      const album = await catalog.getAlbum(id);
      sendJson(response, album ? 200 : 404, album ?? { error: 'Album not found' });
      return true;
    }
  }

  return false;
}

async function proxySafeExternalStream(
  initialUrl: string,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const controller = new AbortController();
  response.on('close', () => {
    if (!response.writableFinished) controller.abort();
  });

  let currentUrl: URL;
  try {
    currentUrl = await assertSafeExternalTarget(initialUrl);
  } catch (error) {
    throw new ProviderError(error instanceof Error ? error.message : 'Blocked stream target.', 'catalog', 502);
  }

  let upstream: Response | null = null;
  for (let redirects = 0; redirects <= 4; redirects += 1) {
    try {
      const rawRange = typeof request.headers.range === 'string' ? request.headers.range.trim() : '';
      const safeRange = /^bytes=\d+-\d*$/i.test(rawRange) || /^bytes=-\d+$/i.test(rawRange) ? rawRange : undefined;
      const res = await fetch(currentUrl, {
        headers: safeRange ? { Range: safeRange } : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        await res.body?.cancel();
        if (!location || redirects === 4) {
          sendJson(response, 502, { error: 'Music provider stream redirected too many times.' });
          return;
        }
        try {
          currentUrl = await assertSafeExternalTarget(new URL(location, currentUrl).toString());
        } catch {
          sendJson(response, 502, { error: 'Blocked unsafe stream redirect target.' });
          return;
        }
        continue;
      }
      upstream = res;
      break;
    } catch (error) {
      throw new ProviderError(
        `Provider stream request failed: ${error instanceof Error ? error.message : 'network error'}`,
        'catalog',
      );
    }
  }

  if (!upstream) {
    sendJson(response, 502, { error: 'Music provider stream could not be resolved.' });
    return;
  }
  if (!upstream.ok && upstream.status !== 206 && upstream.status !== 416) {
    await upstream.body?.cancel();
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
}
