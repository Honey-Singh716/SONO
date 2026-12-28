import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertSafeExternalTarget } from '../security/ssrf.ts';
import { ProviderError } from '../modules/music-providers/common.ts';
import { sendJson } from './http.ts';

function inferAudioContentType(url: URL, fallbackType?: string): string {
  const path = url.pathname.toLowerCase();
  if (path.endsWith('.ogg') || path.endsWith('.oga')) return 'audio/ogg';
  if (path.endsWith('.opus')) return 'audio/opus';
  if (path.endsWith('.wav')) return 'audio/wav';
  if (path.endsWith('.flac')) return 'audio/flac';
  if (path.endsWith('.m4a') || path.endsWith('.mp4')) return 'audio/mp4';
  if (path.endsWith('.aac')) return 'audio/aac';
  if (path.endsWith('.webm')) return 'audio/webm';
  return fallbackType && fallbackType.startsWith('audio/') ? fallbackType : 'audio/mpeg';
}

function normalizeAudioContentType(rawType: string | null, targetUrl: URL, fallbackType?: string): string {
  const base = rawType?.split(';')[0].trim().toLowerCase() ?? '';
  if (base.startsWith('audio/') || base === 'application/ogg' || base.startsWith('video/')) {
    return rawType!.trim();
  }
  return inferAudioContentType(targetUrl, fallbackType);
}

/**
 * Forward an SSRF-validated HTTPS audio stream with Range and HEAD support.
 * Normalizes generic binary content types so X-Content-Type-Options: nosniff
 * never blocks browser <audio> playback.
 */
export async function proxySafeExternalStream(
  initialUrl: string,
  request: IncomingMessage,
  response: ServerResponse,
  options: { fallbackContentType?: string; cacheControl?: string } = {},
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

  const isHead = (request.method ?? 'GET').toUpperCase() === 'HEAD';
  const rawRange = typeof request.headers.range === 'string' ? request.headers.range.trim() : '';
  let rangeToSend = /^bytes=\d+-\d*$/i.test(rawRange) || /^bytes=-\d+$/i.test(rawRange) ? rawRange : undefined;

  let upstream: Response | null = null;
  for (let redirects = 0; redirects <= 4; redirects += 1) {
    try {
      const headers: Record<string, string> = { Accept: 'audio/*, */*' };
      if (rangeToSend) headers.Range = rangeToSend;
      const res = await fetch(currentUrl, {
        method: isHead ? 'HEAD' : 'GET',
        headers,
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
      if ((res.status === 400 || res.status === 501) && rangeToSend) {
        await res.body?.cancel();
        rangeToSend = undefined;
        continue;
      }
      upstream = res;
      break;
    } catch (error) {
      if (controller.signal.aborted) return;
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

  const headers: Record<string, string> = {
    'Cache-Control': options.cacheControl ?? 'no-store',
  };
  for (const header of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const value = upstream.headers.get(header);
    if (value) headers[header] = value;
  }
  if (!headers['accept-ranges']) headers['accept-ranges'] = 'bytes';
  if (upstream.status !== 416) {
    headers['content-type'] = normalizeAudioContentType(
      upstream.headers.get('content-type'),
      currentUrl,
      options.fallbackContentType,
    );
  }

  response.writeHead(upstream.status, headers);
  if (isHead || !upstream.body) {
    await upstream.body?.cancel().catch(() => {});
    response.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(upstream.body), response, { signal: controller.signal });
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (controller.signal.aborted || code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ABORT_ERR') {
      return;
    }
    if (!response.destroyed) {
      response.destroy(error instanceof Error ? error : undefined);
    }
  }
}
