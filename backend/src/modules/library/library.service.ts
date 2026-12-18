import { randomUUID } from 'node:crypto';
import { store } from '../../database/userStore.ts';
import type { Track } from '../../../../shared/types/index.ts';

export async function listUserCatalogTracks(userId: string): Promise<Track[]> {
  const rows = await store.listCatalogTracks(userId);
  const out: Track[] = [];
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.metadata_json) as Track);
    } catch {
      // Skip malformed entry
    }
  }
  return out;
}

export async function upsertUserCatalogTracks(userId: string, tracks: Track[]): Promise<void> {
  await store.upsertCatalogTracks(userId, tracks);
}

export async function listLikedTrackIds(userId: string): Promise<string[]> {
  return store.listLikedIds(userId);
}

export async function setTrackLiked(userId: string, trackId: string, liked: boolean): Promise<string[]> {
  const now = Date.now();
  if (liked) {
    await store.addLiked(userId, trackId, now);
  } else {
    await store.deleteLiked(userId, trackId);
  }
  await store.setTrackFavoriteFlag(userId, trackId, liked, now);
  return store.listLikedIds(userId);
}

export async function listRecentHistoryIds(userId: string, limit = 30): Promise<string[]> {
  return store.listRecentIds(userId, Math.min(100, Math.max(1, limit)));
}

export async function recordListeningHistory(userId: string, trackId: string, listenedMs = 0): Promise<string[]> {
  if (!trackId || trackId.length > 300) return store.listRecentIds(userId, 30);
  const now = Date.now();
  await store.recordHistory(userId, randomUUID(), trackId, now, Math.max(0, Math.floor(listenedMs)));
  return store.listRecentIds(userId, 30);
}
