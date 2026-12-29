import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config/env.ts';

/**
 * Backend-only Supabase client (service role).
 *
 * The service-role key bypasses Row Level Security, so EVERY query in this
 * codebase must filter by the server-verified user_id explicitly — never
 * trust a user_id from request input. RLS is still enabled on all tables as
 * defense-in-depth for any future direct client access.
 *
 * When SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured the app
 * falls back to the local SQLite + filesystem stores (development/tests).
 */
export const supabaseEnabled = Boolean(config.supabaseUrl && config.supabaseServiceRoleKey);

let client: SupabaseClient | null = null;

function isTransientHttpStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

async function resilientSupabaseFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const maxAttempts = 3;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const callerAborted = init?.signal?.aborted === true;
    if (callerAborted) return fetch(input, init);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)])
      : AbortSignal.timeout(15_000);
    try {
      const response = await fetch(input, { ...init, signal });
      if (isTransientHttpStatus(response.status) && attempt < maxAttempts - 1) {
        await response.body?.cancel().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      return response;
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      lastError = error;
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Supabase network request failed');
}

export function getSupabase(): SupabaseClient {
  if (!supabaseEnabled) {
    throw new Error('Supabase is not configured (missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY).');
  }
  if (!client) {
    client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: resilientSupabaseFetch },
    });
  }
  return client;
}

export function requireSupabase(): SupabaseClient {
  return getSupabase();
}
