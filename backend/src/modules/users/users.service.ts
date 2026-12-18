import { randomUUID } from 'node:crypto';
import { store } from '../../database/userStore.ts';
import { DEFAULT_SETTINGS } from '../../../../shared/constants/index.ts';
import type { AuthUser, Playlist, Settings, Track, UserStateBundle, VisualPreset } from '../../../../shared/types/index.ts';
import { listLikedTrackIds, listRecentHistoryIds, listUserCatalogTracks, upsertUserCatalogTracks } from '../library/library.service.ts';
import { addTracksToPlaylist, createUserPlaylist, listUserPlaylists } from '../playlists/playlists.service.ts';
import { listUserPrivateTracks } from '../uploads/uploads.service.ts';

export async function getUserStateBundle(user: AuthUser): Promise<UserStateBundle> {
  const prefRow = await store.getPreferences(user.id);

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

  const presetRows = await store.listPresets(user.id);
  const presets: VisualPreset[] = [];
  for (const row of presetRows) {
    try {
      presets.push(JSON.parse(row.configuration_json) as VisualPreset);
    } catch { /* skip */ }
  }

  const [tracks, catalogTracks, playlists, likedTrackIds, recentIds] = await Promise.all([
    listUserPrivateTracks(user.id),
    listUserCatalogTracks(user.id),
    listUserPlaylists(user.id),
    listLikedTrackIds(user.id),
    listRecentHistoryIds(user.id),
  ]);

  return {
    user,
    settings,
    tracks,
    catalogTracks,
    playlists,
    likedTrackIds,
    recentIds,
    presets,
    queueIds,
    queueIndex: prefRow?.queue_index ?? 0,
  };
}

export async function updateUserPreferences(
  userId: string,
  input: { settings?: Partial<Settings>; queueIds?: string[]; queueIndex?: number },
): Promise<void> {
  const prefRow = await store.getPreferences(userId);

  let currentSettings: Partial<Settings> = { ...DEFAULT_SETTINGS };
  if (prefRow?.settings_json) {
    try {
      currentSettings = { ...DEFAULT_SETTINGS, ...(JSON.parse(prefRow.settings_json) as Partial<Settings>) };
    } catch { /* fallback */ }
  }

  const nextSettings = input.settings
    ? { ...currentSettings, ...sanitizeSettingsPatch(input.settings) }
    : currentSettings;
  const nextQueueIds = Array.isArray(input.queueIds)
    ? input.queueIds.filter((id) => typeof id === 'string' && id.length <= 300).slice(0, 500)
    : (() => {
        try { return JSON.parse(prefRow?.queue_ids_json ?? '[]') as string[]; } catch { return []; }
      })();
  const nextQueueIndex = typeof input.queueIndex === 'number' && Number.isInteger(input.queueIndex) && input.queueIndex >= 0
    ? Math.min(input.queueIndex, Math.max(0, nextQueueIds.length - 1))
    : (prefRow?.queue_index ?? 0);

  await store.upsertPreferences(userId, JSON.stringify(nextSettings), JSON.stringify(nextQueueIds), nextQueueIndex);
}

export async function saveUserPreset(userId: string, preset: Omit<VisualPreset, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): Promise<VisualPreset[]> {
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

  await store.savePreset(userId, full, now);
  return listUserPresets(userId);
}

export async function deleteUserPreset(userId: string, presetId: string): Promise<VisualPreset[]> {
  await store.deletePreset(userId, presetId);
  return listUserPresets(userId);
}

export async function listUserPresets(userId: string): Promise<VisualPreset[]> {
  const rows = await store.listPresets(userId);
  return rows.map((r) => JSON.parse(r.configuration_json) as VisualPreset);
}

export async function migrateLocalBrowserState(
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
): Promise<void> {
  if ((payload.settings || payload.queueIds) && await preferencesUntouched(userId)) {
    await updateUserPreferences(userId, {
      settings: payload.settings,
      queueIds: payload.queueIds,
      queueIndex: payload.queueIndex,
    });
  }
  if (Array.isArray(payload.catalogTracks) && payload.catalogTracks.length) {
    await upsertUserCatalogTracks(userId, payload.catalogTracks.slice(0, 200));
  }
  if (Array.isArray(payload.playlists)) {
    for (const pl of payload.playlists.slice(0, 100)) {
      if (!pl?.name) continue;
      try {
        const existing = (await listUserPlaylists(userId)).find((item) => item.id === pl.id);
        if (existing) {
          const missing = (pl.trackIds ?? []).filter((id) => !existing.trackIds.includes(id));
          if (missing.length) await addTracksToPlaylist(userId, existing.id, missing);
          continue;
        }
        await createUserPlaylist(userId, {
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
    for (const id of payload.likedTrackIds.slice(0, 500)) {
      if (typeof id === 'string' && id.trim()) await store.addLiked(userId, id, now);
    }
  }
  if (Array.isArray(payload.recentIds)) {
    const base = Date.now();
    if (!(await store.hasRecentHistory(userId))) {
      for (const [index, id] of payload.recentIds.slice(0, 30).entries()) {
        if (typeof id === 'string' && id.trim()) {
          await store.recordHistory(userId, randomUUID(), id, base - index * 1000, 0);
        }
      }
    }
  }
  if (Array.isArray(payload.presets)) {
    const existingIds = new Set((await listUserPresets(userId)).map((preset) => preset.id));
    for (const preset of payload.presets.slice(0, 50)) {
      if (!preset?.name || (preset.id && existingIds.has(preset.id))) continue;
      await saveUserPreset(userId, preset);
    }
  }
}

async function preferencesUntouched(userId: string): Promise<boolean> {
  const pref = await store.getPreferences(userId);
  if (!pref?.settings_json) return true;
  let settings: Partial<Settings> = {};
  let queue: unknown = [];
  try { settings = JSON.parse(pref.settings_json) as Partial<Settings>; } catch { return false; }
  try { queue = JSON.parse(pref.queue_ids_json ?? '[]'); } catch { return false; }
  if (Array.isArray(queue) && queue.length > 0) return false;
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  return (Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>)
    .every((key) => merged[key] === DEFAULT_SETTINGS[key]);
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
