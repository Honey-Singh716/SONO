import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from './config/env.ts';
import { resolveAuthContext } from './middleware/auth.ts';
import { applyCorsHeaders } from './middleware/cors.ts';
import { checkRateLimit } from './middleware/rateLimit.ts';
import { applySecurityHeaders } from './middleware/securityHeaders.ts';
import { handleAuthRoutes } from './modules/auth/auth.routes.ts';
import { handleCatalogRoutes } from './modules/catalog/catalog.routes.ts';
import { CatalogService } from './modules/catalog/catalog.service.ts';
import { handleLyricsRoutes } from './modules/lyrics/lyrics.routes.ts';
import { getTranscriptionCapabilities, isTranscriptionConfigured, LyricsError } from './modules/lyrics/lyrics.service.ts';
import { ProviderError } from './modules/music-providers/common.ts';
import { handlePlaylistRoutes } from './modules/playlists/playlists.routes.ts';
import { handleUploadRoutes } from './modules/uploads/uploads.routes.ts';
import { handleMeRoutes } from './modules/users/users.routes.ts';
import { ApiError, decodeSegment, sendJson } from './utils/http.ts';
import { ensureCloudAccount, isSupabaseBackend } from './database/userStore.ts';
import { logError } from './utils/logger.ts';

export function createAppHandler(catalog = new CatalogService()) {
  return async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const requestId = randomUUID();
    applySecurityHeaders(response, requestId);
    applyCorsHeaders(request, response);

    if (request.method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }
    if (!checkRateLimit(request, response)) return;

    try {
      const url = new URL(request.url || '/', `http://${config.host}:${config.port}`);

      // Minimal liveness probe for platform health checks (Render etc.).
      if (request.method === 'GET' && url.pathname === '/health') {
        sendJson(response, 200, { ok: true });
        return;
      }

      const rawSegments = url.pathname.split('/').filter(Boolean);
      const segments = rawSegments.map(decodeSegment);

      if (segments[0] !== 'api') {
        sendJson(response, 404, { error: 'Route not found' });
        return;
      }

      // Support both versioned /api/v1/* and legacy /api/* routes
      const apiSegments = segments[1] === 'v1' ? segments.slice(2) : segments.slice(1);
      const resource = apiSegments[0];

      if (request.method === 'GET' && resource === 'health' && apiSegments.length === 1) {
        sendJson(response, 200, {
          ok: true,
          version: 'v1',
          aiLyricsEnabled: isTranscriptionConfigured(),
          transcription: getTranscriptionCapabilities(),
          databases: {
            universal: 'connected',
            private: 'connected',
            supabase: isSupabaseBackend() ? 'postgres+storage' : 'disabled (sqlite fallback)',
          },
          providers: {
            openverse: true,
            archive: true,
            audius: true,
            jamendo: !!config.jamendoClientId,
            musicbrainz: true,
            coverArtArchive: true,
          },
        });
        return;
      }

      const auth = resolveAuthContext(request);

      if (auth && (resource === 'me' || resource === 'playlists' || resource === 'uploads')) {
        await ensureCloudAccount(auth.user);
      }

      if (resource === 'auth' && apiSegments[1]) {
        if (await handleAuthRoutes(request, response, apiSegments[1], auth)) return;
      }

      if (resource === 'me') {
        if (await handleMeRoutes(request, response, apiSegments, auth)) return;
      }

      if (resource === 'playlists') {
        if (await handlePlaylistRoutes(request, response, apiSegments, auth)) return;
      }

      if (resource === 'uploads') {
        if (await handleUploadRoutes(request, response, apiSegments, auth)) return;
      }

      if (resource === 'lyrics') {
        if (await handleLyricsRoutes(request, response, url, apiSegments, auth, catalog)) return;
      }

      if (
        resource === 'catalog'
        || resource === 'search'
        || resource === 'trending'
        || resource === 'tracks'
        || resource === 'artists'
        || resource === 'albums'
      ) {
        if (await handleCatalogRoutes(request, response, url, apiSegments, catalog)) return;
      }

      sendJson(response, 404, { error: 'Route not found' });
    } catch (error) {
      if (error instanceof RangeError) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      if (error instanceof ApiError || error instanceof LyricsError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      if (error instanceof ProviderError) {
        const status = error.status === 429 ? 503 : error.status === 503 ? 503 : 502;
        sendJson(response, status, { error: error.message, provider: error.provider });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (/^Supabase |^Storage upload failed|^Cloud library/i.test(message)) {
        logError('api', `Cloud store unavailable on ${request.method ?? 'GET'} ${request.url ?? '/'}`, error);
        sendJson(response, 503, { error: 'Cloud library is temporarily unavailable. Nothing was saved locally as a substitute.' });
        return;
      }
      logError('api', `Unhandled error on ${request.method ?? 'GET'} ${request.url ?? '/'}`, error);
      sendJson(response, 500, { error: 'Internal server error' });
    }
  };
}
