export class ProviderError extends Error {
  readonly provider: string;
  readonly status?: number;
  readonly responseBody?: string;

  constructor(
    message: string,
    provider: string,
    status?: number,
    responseBody?: string,
  ) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
    this.responseBody = responseBody;
  }
}

const requestDeadlines = new Map<string, number>();

export async function fetchJson<T>(url: string, provider: string, headers?: Record<string, string>): Promise<T> {
  const result = await fetchJsonWithStatus<T>(url, provider, headers);
  return result.body;
}

export async function fetchJsonWithStatus<T>(
  url: string,
  provider: string,
  headers?: Record<string, string>,
): Promise<{ body: T; status: number }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      await paceProvider(url, provider);
      const response = await fetch(url, {
        headers: { Accept: 'application/json', ...headers },
        signal: controller.signal,
      });
      if (!response.ok) {
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
          const retryAfter = response.headers.get('retry-after');
          await response.body?.cancel();
          await wait(retryDelay(retryAfter, attempt));
          continue;
        }
        const responseBody = await response.clone().text().catch(() => '');
        throw new ProviderError(
          `${provider} request failed (${response.status})`,
          provider,
          response.status,
          responseBody,
        );
      }
      return { body: await response.json() as T, status: response.status };
    } catch (error) {
      if (error instanceof ProviderError) {
        if ((error.status === 429 || (error.status != null && error.status >= 500)) && attempt < 2) {
          lastError = error;
          await wait(retryDelay(null, attempt));
          continue;
        }
        throw error;
      }
      lastError = error;
      if (attempt < 2) {
        await wait(retryDelay(null, attempt));
        continue;
      }
      throw new ProviderError(
        `${provider} request failed: ${error instanceof Error ? error.message : 'network error'}`,
        provider,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new ProviderError(`${provider} request failed`, provider);
}

function retryDelay(retryAfter: string | null, attempt: number): number {
  const parsed = retryAfter == null ? Number.NaN : Number(retryAfter);
  const dateDelay = retryAfter ? Date.parse(retryAfter) - Date.now() : Number.NaN;
  const delay = Number.isFinite(parsed) ? parsed * 1000
    : Number.isFinite(dateDelay) ? dateDelay
    : 250 * (attempt + 1);
  return Math.min(3000, Math.max(100, delay));
}

async function paceProvider(rawUrl: string, provider: string): Promise<void> {
  const hostname = new URL(rawUrl).hostname.toLowerCase();
  const key = provider === 'musicbrainz' ? 'musicbrainz'
    : hostname.includes('openverse') ? 'openverse'
    : hostname.includes('archive.org') ? 'archive'
    : hostname.includes('audius.co') ? 'audius'
    : hostname.includes('jamendo') ? 'jamendo'
    : hostname;
  const interval = key === 'musicbrainz' ? 1100
    : key === 'openverse' ? 650
    : key === 'archive' ? 200
    : key === 'jamendo' ? 300
    : 120;
  const now = Date.now();
  const deadline = Math.max(now, requestDeadlines.get(key) ?? 0);
  requestDeadlines.set(key, deadline + interval);
  if (deadline > now) await wait(deadline - now);
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function asNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asString).filter((item): item is string => !!item);
}

export function safeHttpsUrl(value: unknown): string | null {
  const raw = asString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
      || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
      || host === '[::1]' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')
    ) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function isPermissiveLicense(license: string | null, licenseUrl: string | null): boolean {
  const value = `${license ?? ''} ${licenseUrl ?? ''}`.toLowerCase();
  if (/\b(nc|nd|noncommercial|no.?derivatives)\b/.test(value)) return false;
  return /\b(cc0|pdm|public.?domain|by|by-sa)\b/.test(value)
    || /creativecommons\.org\/licenses\/(?:by|by-sa)\/|creativecommons\.org\/publicdomain\/(?:zero|mark)\//.test(value);
}

export function boundedInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}
