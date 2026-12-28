import type { IncomingMessage, ServerResponse } from 'node:http';
import { parsePageValue, sendJson } from '../../utils/http.ts';
import { proxySafeExternalStream } from '../../utils/streamProxy.ts';
import type { CatalogService } from './catalog.service.ts';

export async function handleCatalogRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  segments: string[],
  catalog: CatalogService,
): Promise<boolean> {
  const method = (request.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;

  // Strip prefix: either /api/catalog/... or /api/v1/catalog/... or /api/v1/{search,tracks,artists,albums}
  const rest = segments[0] === 'catalog' ? segments.slice(1) : segments;
  const resource = rest[0];
  const id = rest[1];
  const sub = rest[2];

  if (resource === 'tracks' && id && (sub === 'stream' || sub === 'playback')) {
    const streamUrl = await catalog.getStreamUrl(id);
    if (!streamUrl) {
      sendJson(response, 404, { error: 'A stream is not available for this track.' });
      return true;
    }
    await proxySafeExternalStream(streamUrl, request, response);
    return true;
  }

  if (method !== 'GET') return false;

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

  return false;
}
