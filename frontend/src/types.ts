export type {
  StyleId,
  LyricTemplateId,
  ProviderName,
  ProviderState,
  LyricWord,
  LyricLine,
  LyricsMeta,
  Track,
  Playlist,
  Settings,
  VisualPreset,
  CatalogTrack,
  ProviderArtist,
  ProviderAlbum,
  CatalogResponse,
  ServerJobStatus,
  ServerLyrics,
  LyricsJobStatus,
  AuthUser,
  UserStateBundle,
} from '../../shared/types/index.ts';

export interface AudioState {
  playing: boolean;
  time: number;
  duration: number;
  volume: number;
  bass: number;
  mid: number;
  treble: number;
  energy: number;
  beat: number;
  kick: number;
  snare: number;
  section: 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro' | 'unknown';
  bpm: number;
  levelHistory: number[];
  motionSpeed: number;
  motionIntensity: number;
  error?: string | null;
}

export interface SectionRange {
  name: 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro';
  start: number;
  end: number;
}
