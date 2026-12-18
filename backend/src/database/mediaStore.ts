import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { config } from '../config/env.ts';
import { requireSupabase, supabaseEnabled } from './supabase.ts';
import { safeStoragePath } from '../security/uploadValidation.ts';
import { logError } from '../utils/logger.ts';

/**
 * Object storage for user audio + artwork.
 *
 * Storage keys keep the legacy layout `private/<userId>/<audio|artwork>/<file>`
 * so existing local files and database rows remain valid. The bucket is
 * derived from the key: `.../audio/...` → audio bucket, otherwise artwork.
 *
 * - Supabase configured → private Supabase Storage buckets (cross-device).
 * - Otherwise → local filesystem under config.storageDir (dev/tests).
 */

export type MediaKind = 'audio' | 'artwork';

export function mediaKindForKey(storageKey: string): MediaKind {
  return storageKey.includes('/audio/') ? 'audio' : 'artwork';
}

function bucketForKey(storageKey: string): string {
  return mediaKindForKey(storageKey) === 'audio' ? config.supabaseAudioBucket : config.supabaseArtworkBucket;
}

function localPathForKey(storageKey: string): string {
  return safeStoragePath(config.storageDir, ...storageKey.split('/'));
}

export interface MediaObject {
  buffer: Buffer;
  contentType: string;
  size: number;
}

/** Store an object; returns nothing (key is caller-chosen). Throws on failure. */
export async function mediaPut(storageKey: string, data: Buffer, contentType: string): Promise<void> {
  if (supabaseEnabled) {
    const sb = requireSupabase();
    const { error } = await sb.storage
      .from(bucketForKey(storageKey))
      .upload(storageKey, data, { contentType, upsert: false });
    if (error) throw new Error(`Storage upload failed: ${error.message}`);
    return;
  }
  const filePath = localPathForKey(storageKey);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, data, { flag: 'wx' });
}

/** Fetch a whole object into memory (transcription, artwork reads). */
export async function mediaGet(storageKey: string): Promise<MediaObject | null> {
  if (supabaseEnabled) {
    const sb = requireSupabase();
    const { data, error } = await sb.storage.from(bucketForKey(storageKey)).download(storageKey);
    if (error || !data) return null;
    const buffer = Buffer.from(await data.arrayBuffer());
    return { buffer, contentType: data.type || 'application/octet-stream', size: buffer.length };
  }
  const filePath = localPathForKey(storageKey);
  if (!existsSync(filePath)) return null;
  const buffer = readFileSync(filePath);
  return { buffer, contentType: 'application/octet-stream', size: buffer.length };
}

export async function mediaDelete(storageKey: string): Promise<void> {
  if (supabaseEnabled) {
    try {
      const sb = requireSupabase();
      await sb.storage.from(bucketForKey(storageKey)).remove([storageKey]);
    } catch (error) {
      logError('media', `Failed to delete storage object ${storageKey}`, error);
    }
    return;
  }
  try {
    const filePath = localPathForKey(storageKey);
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch { /* ignore */ }
}

/**
 * Short-lived signed URL for direct browser playback (Supabase only).
 * The backend mints a fresh URL per request so clients never see an expired
 * link; local dev returns null and callers stream from disk instead.
 */
export async function mediaSignedUrl(storageKey: string, expiresInSeconds = 3600): Promise<string | null> {
  if (!supabaseEnabled) return null;
  const sb = requireSupabase();
  const { data, error } = await sb.storage
    .from(bucketForKey(storageKey))
    .createSignedUrl(storageKey, expiresInSeconds);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

/** Local file path + size for range streaming (local backend only). */
export function mediaLocalFile(storageKey: string): { filePath: string; size: number } | null {
  if (supabaseEnabled) return null;
  const filePath = localPathForKey(storageKey);
  if (!existsSync(filePath)) return null;
  return { filePath, size: statSync(filePath).size };
}

export function mediaLocalStream(storageKey: string, opts: { start?: number; end?: number } = {}) {
  const local = mediaLocalFile(storageKey);
  if (!local) return null;
  return { stream: createReadStream(local.filePath, opts), size: local.size };
}

/** Resolve a storage key to an absolute local path, guarding traversal. */
export function mediaLocalPath(storageKey: string): string | null {
  if (supabaseEnabled) return null;
  try {
    const p = localPathForKey(storageKey);
    const root = resolve(config.storageDir);
    if (!p.startsWith(root + sep) && p !== root) return null;
    return p;
  } catch {
    return null;
  }
}
