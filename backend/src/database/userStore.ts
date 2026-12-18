import { config } from '../config/env.ts';
import { ApiError } from '../utils/http.ts';
import { privateDb } from './privateDb.ts';
import { requireSupabase, supabaseEnabled } from './supabase.ts';
import type { Playlist, Track, VisualPreset } from '../../../shared/types/index.ts';

/**
 * User-data store abstraction.
 *
 * Two interchangeable backends behind one async API:
 *  - SQLite (privateDb) — default for local dev and tests.
 *  - Supabase Postgres   — when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set.
 *
 * The service-role key bypasses RLS, so every Supabase query below filters by
 * the server-verified userId explicitly. IDs stay TEXT (not uuid) because
 * client-supplied track/playlist IDs are validated hex strings, not UUIDs.
 * Timestamps are BIGINT epoch milliseconds everywhere.
 */

export interface TrackRow {
  id: string;
  user_id: string;
  title: string;
  artist: string;
  album: string | null;
  year: string | null;
  format: string | null;
  duration: number | null;
  waveform_json: string | null;
  audio_storage_key: string | null;
  audio_mime: string | null;
  audio_bytes: number;
  artwork_storage_key: string | null;
  artwork_mime: string | null;
  artwork_bytes: number;
  style: string;
  favorite: number | boolean;
  lyrics_status: string;