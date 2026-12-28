import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from '../config/env.ts';

export function isAllowedOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  if (config.frontendOrigins.includes(origin)) return origin;
  if (!config.isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return origin;
  }
  return null;
}

export function applyCorsHeaders(request: IncomingMessage, response: ServerResponse): void {
  const allowed = isAllowedOrigin(request.headers.origin);
  if (allowed) {
    response.setHeader('Access-Control-Allow-Origin', allowed);
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Accept, Content-Type, Range, X-CSRF-Token, X-Upload-Meta, X-User-Consent, X-Whisper-Model, X-Track-Title, X-Track-Artist, X-Track-Duration, X-Audio-Filename',
    );
    response.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
    response.setHeader('Access-Control-Max-Age', '600');
  }
}
