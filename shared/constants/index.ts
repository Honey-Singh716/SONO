export const SUPPORTED_PROVIDERS = ['openverse', 'archive', 'audius', 'jamendo'] as const;

export const MAX_UPLOAD_AUDIO_BYTES = 150 * 1024 * 1024;
export const MAX_UPLOAD_ARTWORK_BYTES = 5 * 1024 * 1024;
export const DEFAULT_USER_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GiB per user

export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.flac',
  '.m4a',
  '.ogg',
  '.aac',
  '.webm',
]);

export const DEFAULT_SETTINGS = {
  lyricsOn: true,
  effectsOn: true,
  shuffle: false,
  repeat: 'off' as const,
  volume: 0.8,
  visualStyle: 'cinematic' as const,
  intensity: 0.7,
  particleDensity: 0.6,
  accent: '#d8a24a',
  quality: 'auto' as const,
  showUpNext: true,
  lyricTemplate: 'wordfall' as const,
  adaptMode: 'auto' as const,
  adaptMax: 0.9,
  manualSpeed: 1,
  manualIntensity: 0.7,
  lyricsPrepareTimeoutMs: 1200,
};
