import { randomUUID } from 'node:crypto';
import { privateDb } from '../../database/privateDb.ts';
import { DEFAULT_SETTINGS } from '../../../../shared/constants/index.ts';
import type { AuthUser, Playlist, Settings, Track, UserStateBundle, VisualPreset } from '../../../../shared/types/index.ts';
import { listLikedTrackIds, listRecentHistoryIds, listUserCatalogTracks, upsertUserCatalogTracks } from '../library/library.service.ts';
import { createUserPlaylist, listUserPlaylists } from '../playlists/playlists.service.ts';
import { listUserPrivateTracks } from '../uploads/uploads.service.ts';

export function getUserStateBundle(user: AuthUser): UserStateBundle {
  const prefRow = privateDb.prepare(`
    SELECT settings_json, queue_ids_json, queue_index FROM user_preferences WHERE user_id = ?
  `).get(user.id) as { settings_json: string; queue_ids_json: string; queue_index: number } | undefined;

  let settings: Partial<Settings> = { ...DEFAULT_SETTINGS };
  if (prefRow?.settings_json) {
    try {
      settings = { ...DEFAULT_SETTINGS, ...(JSON.parse(prefRow.settings_json) as Partial<Settings>) };
    } catch { /* use default */ }
  }
  let queueIds: string[] = [];
  if (prefRow?.queue_ids_json) {
    try {
      const parsed = JSON.parse(prefRow.queue_ids_json) as unknown;
      if (Array.isArray(parsed)) queueIds = parsed.filter((id): id is string => typeof id === 'string');
    } catch { /* empty */ }
  }

  const presetRows = privateDb.prepare(`
    SELECT configuration_json FROM visual_presets WHERE user_id = ? ORDER BY created_at DESC
  `).all(user.id) as Array<{ configuration_json: string }>;
  const presets: VisualPreset[] = [];
  for (const row of presetRows) {
    try {
      presets.push(JSON.parse(row.configuration_json) as VisualPreset);
    } catch { /* skip */ }
  }

  return {
    user,
    settings,
    tracks: listUserPrivateTracks(user.id),
    catalogTracks: listUserCatalogTracks(user.id),
    playlists: listUserPlaylists(user.id),
    likedTrackIds: listLikedTrackIds(user.id),
    recentIds: listRecentHistoryIds(user.id),
    presets,
    queueIds,
    queueIndex: prefRow?.queue_index ?? 0,
  };
}

export function updateUserPreferences(
  userId: string,
  input: { settings?: Partial<Settings>; queueIds?: string[]; queueIndex?: number },
): void {
  const now = Date.now();
  const row = privateDb.prepare(
    'SELECT settings_json, queue_ids_json, queue_index FROM user_preferences WHERE user_id = ?',
  ).get(userId) as { settings_json: string; queue_ids_json: string; queue_index: number } | undefined;

  let currentSettings: Partial<Settings> = { ...DEFAULT_SETTINGS };
  if (row?.settings_json) {
    try {
      currentSettings = { ...DEFAULT_SETTINGS, ...(JSON.parse(row.settings_json) as Partial<Settings>) };
    } catch { /* fallback */ }
  }

  const nextSettings = input.settings
    ? { ...currentSettings, ...sanitizeSettingsPatch(input.settings) }
    : currentSettings;
  const nextQueueIds = Array.isArray(input.queueIds)
    ? input.queueIds.filter((id) => typeof id === 'string' && id.length <= 300).slice(0, 500)
    : (() => {
        try { return JSON.parse(row?.queue_ids_json ?? '[]') as string[]; } catch { return []; }
      })();
  const nextQueueIndex = typeof input.queueIndex === 'number' && Number.isInteger(input.queueIndex) && input.queueIndex >= 0
    ? Math.min(input.queueIndex, Math.max(0, nextQueueIds.length - 1))
    : (row?.queue_index ?? 0);

  privateDb.prepare(`
    INSERT INTO user_preferences(user_id, settings_json, queue_ids_json, queue_index, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      settings_json = excluded.settings_json,
      queue_ids_json = excluded.queue_ids_json,
      queue_index = excluded.queue_index,
      updated_at = excluded.updated_at
  `).run(userId, JSON.stringify(nextSettings), JSON.stringify(nextQueueIds), nextQueueIndex, now);
}

export function saveUserPreset(userId: string, preset: Omit<VisualPreset, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): VisualPreset[] {
  const name = preset.name.trim().slice(0, 80);
  if (!name) return listUserPresets(userId);
  const now = Date.now();
  const full: VisualPreset = {
    id: preset.id && /^[0-9a-f-]{8,64}$/i.test(preset.id) ? preset.id : randomUUID(),
    name,
    visualStyle: preset.visualStyle,
    lyricTemplate: preset.lyricTemplate,
    intensity: Number.isFinite(preset.intensity) ? preset.intensity : 0.7,
    particleDensity: Number.isFinite(preset.particleDensity) ? preset.particleDensity : 0.6,
    accent: typeof preset.accent === 'string' ? preset.accent.slice(0, 24) : '#d8a24a',
    adaptMode: preset.adaptMode,
    adaptMax: Number.isFinite(preset.adaptMax) ? preset.adaptMax : 0.9,
    createdAt: preset.createdAt ?? now,
    updatedAt: now,
  };

  privateDb.exec('BEGIN');
  try {
    privateDb.prepare('DELETE FROM visual_presets WHERE user_id = ? AND lower(name) = lower(?)').run(userId, name);
    privateDb.prepare(`
      INSERT INTO visual_presets(id, user_id, name, visual_style, template_id, configuration_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(full.id, userId, full.name, full.visualStyle, full.lyricTemplate, JSON.stringify(full), full.createdAt, now);
    privateDb.exec('COMMIT');
  } catch (error) {
    privateDb.exec('ROLLBACK');
    throw error;
  }
  return listUserPresets(userId);
}

export function deleteUserPreset(userId: string, presetId: string): VisualPreset[] {
  privateDb.prepare('DELETE FROM visual_presets WHERE id = ? AND user_id = ?').run(presetId, userId);
  return listUserPresets(userId);
}

export function listUserPresets(userId: string): VisualPreset[] {
  const rows = privateDb.prepare(
    'SELECT configuration_json FROM visual_presets WHERE user_id = ? ORDER BY created_at DESC',
  ).all(userId) as Array<{ configuration_json: string }>;
  return rows.map((r) => JSON.parse(r.configuration_json) as VisualPreset);
}

export function migrateLocalBrowserState(
  userId: string,
  payload: {
    settings?: Partial<Settings>;
    playlists?: Playlist[];
    catalogTracks?: Track[];
    likedTrackIds?: string[];
    recentIds?: string[];
    presets?: VisualPreset[];
    queueIds?: string[];
    queueIndex?: number;
  },
): void {
  if (payload.settings || payload.queueIds) {
    updateUserPreferences(userId, {
      settings: payload.settings,
      queueIds: payload.queueIds,
      queueIndex: payload.queueIndex,
    });
  }
  if (Array.isArray(payload.catalogTracks) && payload.catalogTracks.length) {
    upsertUserCatalogTracks(userId, payload.catalogTracks.slice(0, 200));
  }
  if (Array.isArray(payload.playlists)) {
    for (const pl of payload.playlists.slice(0, 100)) {
      if (!pl?.name) continue;
      try {
        createUserPlaylist(userId, {
          id: pl.id,
          name: pl.name,
          description: pl.description,
          trackIds: pl.trackIds,
          artwork: pl.artwork,
          favorite: pl.favorite,
          createdAt: pl.createdAt,
        });
      } catch { /* skip invalid playlist */ }
    }
  }
  if (Array.isArray(payload.likedTrackIds)) {
    const now = Date.now();
    const stmt = privateDb.prepare('INSERT OR IGNORE INTO liked_tracks(user_id, track_id, liked_at) VALUES (?, ?, ?)');
    for (const id of payload.likedTrackIds.slice(0, 500)) {
      if (typeof id === 'string' && id.trim()) stmt.run(userId, id, now);
    }
  }
  if (Array.isArray(payload.recentIds)) {
    const base = Date.now();
    const stmt = privateDb.prepare(`
      INSERT INTO listening_history(id, user_id, track_id, played_at, listened_duration_ms)
      VALUES (?, ?, ?, ?, 0)
    `);
    const existing = listRecentHistoryIds(userId, 50);
    if (!existing.length) {
      payload.recentIds.slice(0, 30).forEach((id, index) => {
        if (typeof id === 'string' && id.trim()) {
          stmt.run(randomUUID(), userId, id, base - index * 1000);
        }
      });
    }
  }
  if (Array.isArray(payload.presets)) {
    for (const preset of payload.presets.slice(0, 50)) {
      if (preset?.name) saveUserPreset(userId, preset);
    }
  }
}

function sanitizeSettingsPatch(patch: Partial<Settings>): Partial<Settings> {
  const clean: Partial<Settings> = {};
  if (typeof patch.lyricsOn === 'boolean') clean.lyricsOn = patch.lyricsOn;
  if (typeof patch.effectsOn === 'boolean') clean.effectsOn = patch.effectsOn;
  if (typeof patch.shuffle === 'boolean') clean.shuffle = patch.shuffle;
  if (patch.repeat === 'off' || patch.repeat === 'all' || patch.repeat === 'one') clean.repeat = patch.repeat;
  if (typeof patch.volume === 'number' && Number.isFinite(patch.volume)) clean.volume = Math.min(1, Math.max(0, patch.volume));
  if (typeof patch.visualStyle === 'string') clean.visualStyle = patch.visualStyle;
  if (typeof patch.intensity === 'number' && Number.isFinite(patch.intensity)) clean.intensity = Math.min(2, Math.max(0, patch.intensity));
  if (typeof patch.particleDensity === 'number' && Number.isFinite(patch.particleDensity)) clean.particleDensity = Math.min(2, Math.max(0, patch.particleDensity));
  if (typeof patch.accent === 'string') clean.accent = patch.accent.slice(0, 24);
  if (patch.quality === 'auto' || patch.quality === 'high' || patch.quality === 'low') clean.quality = patch.quality;
  if (typeof patch.showUpNext === 'boolean') clean.showUpNext = patch.showUpNext;
  if (typeof patch.lyricTemplate === 'string') clean.lyricTemplate = patch.lyricTemplate;
  if (patch.adaptMode === 'auto' || patch.adaptMode === 'subtle' || patch.adaptMode === 'energetic' || patch.adaptMode === 'manual') clean.adaptMode = patch.adaptMode;
  if (typeof patch.adaptMax === 'number' && Number.isFinite(patch.adaptMax)) clean.adaptMax = Math.min(1, Math.max(0.1, patch.adaptMax));
  if (typeof patch.manualSpeed === 'number' && Number.isFinite(patch.manualSpeed)) clean.manualSpeed = Math.min(3, Math.max(0.2, patch.manualSpeed));
  if (typeof patch.manualIntensity === 'number' && Number.isFinite(patch.manualIntensity)) clean.manualIntensity = Math.min(2, Math.max(0, patch.manualIntensity));
  if (typeof patch.lyricsPrepareTimeoutMs === 'number' && Number.isFinite(patch.lyricsPrepareTimeoutMs)) clean.lyricsPrepareTimeoutMs = Math.min(10_000, Math.max(0, patch.lyricsPrepareTimeoutMs));
  return clean;
}
