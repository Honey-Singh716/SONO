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

export function getSupabase(): SupabaseClient {
  if (!supabaseEnabled) {
    throw new Error('Supabase is not configured (missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY).');
  }
  if (!client) {
    client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

export function requireSupabase(): SupabaseClient {
  return getSupabase();
}
