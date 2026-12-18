import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from '../../config/env.ts';
import { requireAuth, verifyOriginIfPresent, type AuthContext } from '../../middleware/auth.ts';
import { clientIp, readJsonBody, sendJson } from '../../utils/http.ts';
import {
  buildSessionCookie,
  checkPhoneExists,
  loginUser,
  logoutSession,
  registerUser,
} from './auth.service.ts';

export async function handleAuthRoutes(
  request: IncomingMessage,
  response: ServerResponse,
  action: string,
  auth: AuthContext | null,
): Promise<boolean> {
  const method = (request.method ?? 'GET').toUpperCase();

  if (method === 'GET' && action === 'me') {
    if (!auth) {
      sendJson(response, 200, { authenticated: false, user: null, csrfToken: null });
      return true;
    }
    response.setHeader('Cache-Control', 'no-store');
    sendJson(response, 200, {
      authenticated: true,
      user: auth.user,
      csrfToken: auth.csrfToken,
    });
    return true;
  }

  if (method === 'POST' && action === 'check-phone') {
    verifyOriginIfPresent(request);
    const body = await readJsonBody<{ phone?: string }>(request, 4096);
    const exists = checkPhoneExists(String(body.phone ?? ''));
    sendJson(response, 200, { exists });
    return true;
  }

  if (method === 'POST' && action === 'register') {
    verifyOriginIfPresent(request);
    const body = await readJsonBody<{ phone?: string; pin?: string; displayName?: string }>(request, 8192);
    const result = await registerUser(
      String(body.phone ?? ''),
      String(body.pin ?? ''),
      typeof body.displayName === 'string' ? body.displayName : undefined,
      { ip: clientIp(request), userAgent: request.headers['user-agent'] },
    );
    response.setHeader('Set-Cookie', buildSessionCookie(result.sessionToken, config.sessionTtlMs / 1000));
    response.setHeader('Cache-Control', 'no-store');
    sendJson(response, 201, {
      authenticated: true,
      user: result.user,
      csrfToken: result.csrfToken,
    });
    return true;
  }

  if (method === 'POST' && action === 'login') {
    verifyOriginIfPresent(request);
    const body = await readJsonBody<{ phone?: string; pin?: string }>(request, 8192);
    const result = await loginUser(
      String(body.phone ?? ''),
      String(body.pin ?? ''),
      { ip: clientIp(request), userAgent: request.headers['user-agent'] },
    );
    response.setHeader('Set-Cookie', buildSessionCookie(result.sessionToken, config.sessionTtlMs / 1000));
    response.setHeader('Cache-Control', 'no-store');
    sendJson(response, 200, {
      authenticated: true,
      user: result.user,
      csrfToken: result.csrfToken,
    });
    return true;
  }

  if (method === 'POST' && action === 'logout') {
    if (auth) {
      const ctx = requireAuth(request, auth);
      logoutSession(ctx.sessionId, ctx.user.id, clientIp(request));
    }
    response.setHeader('Set-Cookie', buildSessionCookie('', 0));
    sendJson(response, 200, { ok: true });
    return true;
  }

  return false;
}
