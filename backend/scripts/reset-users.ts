/**
 * SONO one-time administrative user reset.
 *
 * Deletes EVERY user account and all user-owned data:
 *   - SQLite private-users DB: users, sessions, preferences, presets,
 *     private tracks + lyrics, catalog-track refs, likes, playlists,
 *     playlist entries, listening history, lyrics jobs, quotas.
 *   - Supabase Postgres: sono_users + all cascading user tables.
 *   - Supabase Storage: objects under private/<userId>/ for deleted users.
 *
 * PRESERVED: universal catalog DB (shared music catalog), schema,
 * migrations, config, security_audit_log (system record, user_id kept as
 * historical reference), and all non-user data.
 *
 * Usage (from backend/ directory):
 *   Dry run (default — reports what WOULD be deleted):
 *     node --experimental-strip-types --env-file-if-exists=../.env scripts/reset-users.ts
 *   Execute:
 *     node --experimental-strip-types --env-file-if-exists=../.env scripts/reset-users.ts --confirm
 *
 * Optional: --db-only   skip Supabase entirely
 *           --sb-only    skip SQLite entirely
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../src/config/env.ts';
import { supabaseEnabled, getSupabase } from '../src/database/supabase.ts';
import { logError, logInfo } from '../src/utils/logger.ts';

const CONFIRM = process.argv.includes('--confirm');
const DB_ONLY = process.argv.includes('--db-only');
const SB_ONLY = process.argv.includes('--sb-only');

/* ------------------------------------------------------------------ */
/* SQLite                                                              */
/* ------------------------------------------------------------------ */

// Child tables first (explicit deletes — safe regardless of FK pragma),
// users last. security_audit_log is intentionally retained.
const SQLITE_TABLES = [
  'sessions',
  'user_preferences',
  'visual_presets',
  'private_lyrics',
  'private_lyrics_jobs',
  'private_tracks',
  'user_catalog_tracks',
  'liked_tracks',
  'playlist_tracks',
  'playlists',
  'listening_history',
  'storage_quotas',
  'users',
] as const;

function openPrivateDb(): DatabaseSync {
  if (config.privateDbPath !== ':memory:') {
    mkdirSync(dirname(config.privateDbPath), { recursive: true });
  }
  const db = new DatabaseSync(config.privateDbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  return db;
}

function sqliteCounts(db: DatabaseSync): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of SQLITE_TABLES) {
    try {
      const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number };
      counts[table] = row.c;
    } catch {
      counts[table] = -1; // table missing
    }
  }
  return counts;
}

function sqliteReset(db: DatabaseSync): Record<string, number> {
  const deleted: Record<string, number> = {};
  db.exec('BEGIN');
  try {
    for (const table of SQLITE_TABLES) {
      const res = db.prepare(`DELETE FROM ${table}`).run();
      deleted[table] = Number(res.changes);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return deleted;
}

/* ------------------------------------------------------------------ */
/* Supabase                                                             */
/* ------------------------------------------------------------------ */

const SB_TABLES = [
  'sono_users',
  'user_preferences',
  'visual_presets',
  'user_track_lyrics',
  'user_tracks',
  'user_catalog_tracks',
  'user_liked_tracks',
  'playlist_tracks',
  'user_playlists',
  'listening_history',
  'storage_quotas',
] as const;

interface SbSnapshot {
  userIds: string[];
  storageKeys: string[];
  counts: Record<string, number>;
}

async function sbSnapshot(): Promise<SbSnapshot> {
  const sb = getSupabase();
  const counts: Record<string, number> = {};
  for (const table of SB_TABLES) {
    const { count, error } = await sb.from(table).select('*', { count: 'exact', head: true });
    if (error) throw new Error(`count ${table}: ${error.message}`);
    counts[table] = count ?? 0;
  }
  const { data: users, error: uErr } = await sb.from('sono_users').select('id');
  if (uErr) throw new Error(`list sono_users: ${uErr.message}`);
  const userIds = (users ?? []).map((r) => String((r as { id: string }).id));

  // Collect verified storage keys BEFORE deleting rows.
  const storageKeys: string[] = [];
  const { data: tracks, error: tErr } = await sb.from('user_tracks')
    .select('audio_storage_key, artwork_storage_key');
  if (tErr) throw new Error(`list user_tracks keys: ${tErr.message}`);
  for (const t of tracks ?? []) {
    const row = t as { audio_storage_key: string | null; artwork_storage_key: string | null };
    if (row.audio_storage_key) storageKeys.push(row.audio_storage_key);
    if (row.artwork_storage_key) storageKeys.push(row.artwork_storage_key);
  }
  return { userIds, storageKeys, counts };
}

async function sbReset(snapshot: SbSnapshot): Promise<{ deleted: Record<string, number>; storageDeleted: number; storageOrphans: string[] }> {
  const sb = getSupabase();
  const deleted: Record<string, number> = {};
  const userIdSet = new Set(snapshot.userIds);

  // Delete sono_users — FK ON DELETE CASCADE removes all user-owned rows.
  // supabase-js requires a filter on DELETE, so delete by the snapshotted ids.
  let deletedCount = 0;
  if (snapshot.userIds.length) {
    const { error: delErr, count } = await sb.from('sono_users')
      .delete({ count: 'exact' })
      .in('id', snapshot.userIds);
    if (delErr) throw new Error(`delete sono_users: ${delErr.message}`);
    deletedCount = count ?? snapshot.userIds.length;
  }
  deleted.sono_users = deletedCount;

  // Verify cascade actually removed child rows; report residuals.
  for (const table of SB_TABLES) {
    if (table === 'sono_users') continue;
    const { count: remaining, error } = await sb.from(table).select('*', { count: 'exact', head: true });
    if (error) throw new Error(`verify ${table}: ${error.message}`);
    deleted[table] = (snapshot.counts[table] ?? 0) - (remaining ?? 0);
    if ((remaining ?? 0) > 0) {
      logError('reset', `WARNING: ${table} still has ${remaining} rows after cascade`);
    }
  }

  // Storage: only delete objects whose key is verified user-owned
  // (private/<deletedUserId>/...) — collected from user_tracks before delete.
  const verified = snapshot.storageKeys.filter((k) =>
    k.startsWith('private/') && userIdSet.has(k.split('/')[1] ?? ''));
  let storageDeleted = 0;
  const byBucket = new Map<string, string[]>();
  for (const key of verified) {
    const bucket = key.includes('/audio/') ? config.supabaseAudioBucket : config.supabaseArtworkBucket;
    const list = byBucket.get(bucket) ?? [];
    list.push(key);
    byBucket.set(bucket, list);
  }
  for (const [bucket, keys] of byBucket) {
    // remove() accepts up to 1000 keys per call
    for (let i = 0; i < keys.length; i += 1000) {
      const { error } = await sb.storage.from(bucket).remove(keys.slice(i, i + 1000));
      if (error) throw new Error(`storage delete ${bucket}: ${error.message}`);
      storageDeleted += Math.min(1000, keys.length - i);
    }
  }

  // Orphan scan: objects under private/<deletedUserId>/ that had no DB row.
  const storageOrphans: string[] = [];
  for (const uid of snapshot.userIds) {
    for (const [prefix, bucket] of [
      [`private/${uid}/audio/`, config.supabaseAudioBucket],
      [`private/${uid}/artwork/`, config.supabaseArtworkBucket],
    ] as const) {
      const folder = prefix.slice(0, prefix.lastIndexOf('/'));
      const { data } = await sb.storage.from(bucket).list(folder, { limit: 1000 });
      for (const obj of data ?? []) {
        const full = `${prefix}${obj.name}`;
        if (!verified.includes(full)) storageOrphans.push(`${bucket}/${full}`);
      }
    }
  }
  return { deleted, storageDeleted, storageOrphans };
}

/* ------------------------------------------------------------------ */
/* Main                                                                 */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  logInfo('reset', `Mode: ${CONFIRM ? 'EXECUTE (--confirm)' : 'DRY RUN (no changes)'}`);
  logInfo('reset', `Targets: sqlite=${!SB_ONLY} supabase=${supabaseEnabled && !DB_ONLY}`);
  if (supabaseEnabled && DB_ONLY) logInfo('reset', 'Supabase disabled via --db-only');
  if (!supabaseEnabled && !DB_ONLY) logInfo('reset', 'Supabase not configured — SQLite only');

  /* ---- SQLite ---- */
  let sqliteDeleted: Record<string, number> | null = null;
  let sqliteBefore: Record<string, number> | null = null;
  let auditRetained = 0;
  if (!SB_ONLY) {
    const db = openPrivateDb();
    try {
      sqliteBefore = sqliteCounts(db);
      try {
        auditRetained = (db.prepare('SELECT COUNT(*) AS c FROM security_audit_log').get() as { c: number }).c;
      } catch { /* table may not exist yet */ }
      if (CONFIRM) sqliteDeleted = sqliteReset(db);
    } finally {
      db.close();
    }
  }

  /* ---- Supabase ---- */
  let sbDeleted: Record<string, number> | null = null;
  let sbBefore: Record<string, number> | null = null;
  let storageDeleted = 0;
  let storageOrphans: string[] = [];
  let sbError: string | null = null;
  if (supabaseEnabled && !DB_ONLY) {
    try {
      const snapshot = await sbSnapshot();
      sbBefore = snapshot.counts;
      if (CONFIRM) {
        const res = await sbReset(snapshot);
        sbDeleted = res.deleted;
        storageDeleted = res.storageDeleted;
        storageOrphans = res.storageOrphans;
      }
    } catch (error) {
      sbError = error instanceof Error ? error.message : String(error);
      logError('reset', 'Supabase reset failed', error);
    }
  }

  /* ---- Report ---- */
  console.log('\n================ RESET REPORT ================');
  if (sqliteBefore) {
    console.log('\nSQLite (private-users DB):');
    for (const t of SQLITE_TABLES) {
      const before = sqliteBefore[t];
      const after = sqliteDeleted ? sqliteDeleted[t] : null;
      console.log(`  ${t.padEnd(24)} ${before >= 0 ? before : 'n/a'}${CONFIRM ? ` → deleted ${after}` : ' (would delete)'}`);
    }
    console.log(`  security_audit_log        retained (${auditRetained} rows kept)`);
    console.log('  universal catalog DB      untouched (shared catalog preserved)');
  }
  if (sbBefore) {
    console.log('\nSupabase Postgres:');
    for (const t of SB_TABLES) {
      const before = sbBefore[t];
      const after = sbDeleted ? sbDeleted[t] : null;
      console.log(`  ${t.padEnd(24)} ${before}${CONFIRM ? ` → deleted ${after}` : ' (would delete)'}`);
    }
    console.log(`  security/system tables   retained (catalog, audit unaffected)`);
  }
  if (sbBefore) {
    console.log('\nSupabase Storage:');
    console.log(`  verified user objects    ${CONFIRM ? `deleted ${storageDeleted}` : '(would delete — see user_tracks keys)'}`);
    if (storageOrphans.length) {
      console.log(`  orphaned objects found   ${storageOrphans.length}`);
      for (const o of storageOrphans.slice(0, 20)) console.log(`    - ${o}`);
      if (storageOrphans.length > 20) console.log(`    … and ${storageOrphans.length - 20} more`);
    } else {
      console.log('  orphaned objects found   0');
    }
  }
  if (sbError) {
    console.log(`\n!! Supabase step FAILED: ${sbError}`);
    console.log('   SQLite changes (if any) were already committed. Fix Supabase and re-run.');
  }
  if (!CONFIRM) {
    console.log('\nDRY RUN complete — no data was changed.');
    console.log('Re-run with --confirm to execute.');
  } else {
    console.log('\nReset complete. All users must register again.');
  }
  console.log('=============================================\n');
  if (sbError) process.exitCode = 1;
}

main().catch((error) => {
  logError('reset', 'Fatal error', error);
  process.exitCode = 1;
});
