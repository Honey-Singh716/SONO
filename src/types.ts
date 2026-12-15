export type StyleId =
  | 'cinematic'
  | 'dreamscape'
  | 'typography'
  | 'analog'
  | 'neon'
  | 'minimal'
  | 'liquid'
  | 'parallax';

export type LyricTemplateId = 'default' | 'orbit' | 'chat' | 'symbolia' | 'wordfall' | 'lenswave';

export interface LyricWord {
  text: string;
  start: number; // seconds
  end: number;
}

export interface LyricLine {
  start: number;
  end: number;
  text: string;
  words?: LyricWord[];
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  year?: string;
  /** container format e.g. mp3, wav, flac */
  format?: string;
  src: string; // url or blob:
  artwork: string; // url or data:
  duration?: number;
  /** RMS peaks 0..1 for waveform rendering */
  waveform?: number[];
  /** Timed lyrics use only provider timestamps; untimed provider text stays separate. */
  lyrics?: LyricLine[];
  lyricsText?: string;
  provider?: 'openverse' | 'archive' | 'audius' | 'jamendo';
  providerTrackId?: string;
  sourceUrl?: string | null;
  license?: string | null;
  licenseUrl?: string | null;
  lyricsTranscriptionEligible?: boolean;
  language?: string | null;
  /** 'none' = no lyrics, 'lrc' = synced LRC, 'manual' = user-verified,
   *  'embedded'/'provider' = auto-found (usually estimated timing),
   *  'searching' = auto-detection in progress, 'unavailable'/'failed' = tried & failed */
  lyricsStatus?: 'none' | 'lrc' | 'manual' | 'embedded' | 'provider' | 'transcription' | 'searching' | 'unavailable' | 'failed';
  lyricsMeta?: {
    source: 'embedded' | 'provider' | 'transcription' | 'manual' | 'lrc';
    status: 'ready' | 'estimated' | 'unverified';
    language?: string;
    confidence?: number;
  };
  /** user-applied sync offset in seconds (positive = lyrics later) */
  lyricsOffset?: number;
  style?: StyleId;
  favorite?: boolean;
  source?: 'demo' | 'upload' | 'library';
  blobKey?: string; // IndexedDB key for uploaded audio
  artKey?: string; // IndexedDB key for artwork blob
  createdAt?: number;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
  description?: string;
  artwork?: string;
  favorite?: boolean;
}

export interface Settings {
  lyricsOn: boolean;
  effectsOn: boolean;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  volume: number;
  visualStyle: StyleId;
  intensity: number; // 0..1 animation intensity
  particleDensity: number; // 0..1
  accent: string;
  quality: 'auto' | 'high' | 'low';
  showUpNext: boolean;
  lyricTemplate: LyricTemplateId;
  /** animation adaptation mode */
  adaptMode: 'auto' | 'subtle' | 'energetic' | 'manual';
  /** max intensity cap in auto mode, 0..1 */
  adaptMax: number;
  /** manual mode speed factor */
  manualSpeed: number;
  /** manual mode intensity */
  manualIntensity: number;
  /** Maximum delay before playback starts while lyrics are prepared. */
  lyricsPrepareTimeoutMs: number;
}

export interface VisualPreset {
  id: string;
  name: string;
  visualStyle: StyleId;
  lyricTemplate: LyricTemplateId;
  intensity: number;
  particleDensity: number;
  accent: string;
  adaptMode: Settings['adaptMode'];
  adaptMax: number;
  createdAt: number;
}

export interface AudioState {
  playing: boolean;
  time: number;
  duration: number;
  volume: number;
  // analysed features, 0..1-ish
  bass: number;
  mid: number;
  treble: number;
  energy: number;
  beat: number; // 1 on beat frame, decays
  kick: number;
  snare: number;
  section: 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro' | 'unknown';
  bpm: number;
  levelHistory: number[]; // recent energy for beat detection
  /** smoothed animation speed factor ~0.6 (slow) .. ~1.6 (fast) */
  motionSpeed: number;
  /** smoothed animation intensity 0..1, song-adaptive */
  motionIntensity: number;
}

export interface SectionRange {
  name: 'intro' | 'verse' | 'chorus' | 'bridge' | 'outro';
  start: number;
  end: number;
}
