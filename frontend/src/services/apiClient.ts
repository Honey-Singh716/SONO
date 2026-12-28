let csrfToken: string | null = null;

export function getCsrfToken(): string | null {
  return csrfToken;
}

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function apiUrl(path: string): string {
  const base = (import.meta.env?.VITE_API_BASE_URL as string | undefined)?.trim().replace(/\/+$/, '') || '';
  if (!base) return path;
  // VITE_API_BASE_URL may be the bare API origin (https://api.example.com)
  // or a versioned root (https://api.example.com/api/v1). Strip the matching
  // prefix from the path so the final URL always has exactly one /api(/v1).
  if (/\/api\/v1$/.test(base)) {
    const rest = path.replace(/^\/api\/v1/, '') || '/';
    return `${base}${rest === '/' ? '' : rest}` || base;
  }
  if (/\/api$/.test(base)) {
    const rest = path.replace(/^\/api/, '') || '/';
    return `${base}${rest === '/' ? '' : rest}` || base;
  }
  return `${base}${path}`;
}

/** Resolve an app-relative `/api/...` media URL (uploads, catalog streams)
 *  against the configured API base. Identity when no base is set (dev proxy). */
export function resolveMediaUrl(url: string): string {
  return url.startsWith('/api/') ? apiUrl(url) : url;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  if (csrfToken && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    headers.set('X-CSRF-Token', csrfToken);
  }

  const response = await fetch(apiUrl(path), {
    ...init,
    headers,
    credentials: 'include',
  });

  let body: unknown = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }

  if (!response.ok) {
    // A 401 on a non-auth endpoint means the session cookie expired or was
    // revoked. Notify the auth gate so it can re-verify via /auth/me instead
    // of leaving the app in a broken half-authenticated state.
    if (response.status === 401 && typeof window !== 'undefined' && !path.includes('/auth/')) {
      window.dispatchEvent(new Event('sw:sessionexpired'));
    }
    const err = body as { error?: string };
    throw new Error(err.error || `API request failed (${response.status})`);
  }
  return body as T;
}

export function safeExternalHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}
