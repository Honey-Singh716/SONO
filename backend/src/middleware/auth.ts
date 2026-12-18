import type { IncomingMessage } from 'node:http';
import { config } from '../config/env.ts';
import { privateDb } from '../database/privateDb.ts';
import { safeTimingEqual, sha256Hex } from '../security/crypto.ts';
import { ApiError, parseCookies } from '../utils/http.ts';
import { isAllowedOrigin } from './cors.ts';
import type { AuthUser } from '../../../shared/types/index.ts';

export interface AuthContext {
  user: AuthUser;
  sessionId: string;
  csrfToken: string;
}

interface SessionUserRow {
  sessionId: string;
  csrfToken: string;
  expiresAt: number;
  id: string;
  phone: string;
  displayName: string | null;
  createdAt: number;
}

export function resolveAuthContext(request: IncomingMessage): AuthContext | null {
  const cookies = parseCookies(request.headers.cookie);
  const rawToken = cookies[config.sessionCookieName];
  if (!rawToken) return null;

  const tokenHash = sha256Hex(rawToken);
  const now = Date.now();
  const row = privateDb.prepare(`
    SELECT
      s.id AS sessionId,
      s.csrf_token AS csrfToken,
      s.expires_at AS expiresAt,
      u.id AS id,
      u.phone AS phone,
      u.display_name AS displayName,
      u.created_at AS createdAt
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(tokenHash) as SessionUserRow | undefined;

  if (!row) return null;
  if (row.expiresAt <= now) {
    privateDb.prepare('DELETE FROM sessions WHERE id = ?').run(row.sessionId);
    return null;
  }

  privateDb.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, row.sessionId);
  return {
    sessionId: row.sessionId,
    csrfToken: row.csrfToken,
    user: {
      id: row.id,
      phone: row.phone,
      displayName: row.displayName,
      createdAt: row.createdAt,
    },
  };
}

export function requireAuth(request: IncomingMessage, auth: AuthContext | null): AuthContext {
  if (!auth) {
    throw new ApiError(401, 'Authentication required. Please sign in.', 'unauthorized');
  }
  const method = (request.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    verifyMutationCsrf(request, auth);
  }
  return auth;
}

export function verifyOriginIfPresent(request: IncomingMessage): void {
  const origin = request.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    throw new ApiError(403, 'Cross-origin request blocked.', 'forbidden_origin');
  }
}

function verifyMutationCsrf(request: IncomingMessage, auth: AuthContext): void {
  verifyOriginIfPresent(request);
  const headerToken = request.headers['x-csrf-token'];
  const provided = Array.isArray(headerToken) ? headerToken[0] : headerToken;
  if (!provided || !safeTimingEqual(provided, auth.csrfToken)) {
    throw new ApiError(403, 'Missing or invalid CSRF token.', 'invalid_csrf');
  }
}
