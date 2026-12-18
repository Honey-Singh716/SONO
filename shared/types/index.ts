export type StyleId =
  | 'cinematic'
  | 'dreamscape'
  | 'typography'
  | 'analog'
  | 'neon'
  | 'minimal'
  | 'liquid'
  | 'parallax';

export type LyricTemplateId = 'default' | 'orbit' | 'chat' | 'symbolia' | 'wordfall' | 'lenswave' | 'codestyle';

export type ProviderName = 'openverse' | 'archive' | 'audius' | 'jamendo';
export type ProviderState = 'available' | 'unavailable' | 'error' | 'skipped';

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

export interface LyricsMeta {
  source: 'embedded' | 'provider' | 'transcription' | 'manual' | 'lrc';
  status: 'ready' | 'estimated' | 'unverified';
  language?: string;
  confidence?: number;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  year?: string;
  genre?: string;
  format?: string;
  src: string;
  artwork: string;
  duration?: number;
  waveform?: number[];
  lyrics?: LyricLine[];
  lyricsText?: string;
  provider?: ProviderName;
  providerTrackId?: string;
  providerArtistId?: string | null;
  providerAlbumId?: string | null;
  sourceUrl?: string | null;
  license?: string | null;
  licenseUrl?: string | null;
  lyricsTranscriptionEligible?: boolean;
  language?: string | null;
  lyricsStatus?: 'none' | 'lrc' | 'manual' | 'embedded' | 'provider' | 'transcription' | 'searching' | 'unavailable' | 'failed';
  lyricsMeta?: LyricsMeta;
  lyricsOffset?: number;
  style?: StyleId;
  favorite?: boolean;
  source?: 'demo' | 'upload' | 'library';
  /** Local copy kept until the server confirms the upload. */
  pendingUpload?: boolean;
  blobKey?: string;
  artKey?: string;
  createdAt?: number;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
  updatedAt?: number;
  description?: string;
  artwork?: string;
  favorite?: boolean;
  visibility?: 'private' | 'shared';
}

export interface Settings {
  lyricsOn: boolean;
  effectsOn: boolean;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  volume: number;
  visualStyle: StyleId;
  intensity: number;
  particleDensity: number;
  accent: string;
  quality: 'auto' | 'high' | 'low';
  showUpNext: boolean;
  lyricTemplate: LyricTemplateId;
  adaptMode: 'auto' | 'subtle' | 'energetic' | 'manual';
  adaptMax: number;
  manualSpeed: number;
  manualIntensity: number;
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
  updatedAt?: number;
}

export interface CatalogTrack {
  id: string;
  provider: ProviderName;
  providerTrackId: string;
  providerArtistId: string | null;
  providerAlbumId: string | null;
  title: string;
  artist: string;
  artistImage: string | null;
  album: string | null;
  artwork: string | null;
  duration: number | null;
  releaseDate: string | null;
  genres: string[];
  moods: string[];
  tags: string[];
  popularity: number | null;
  language: string | null;
  sourceUrl: string | null;
  license: string | null;
  licenseUrl: string | null;
  musicBrainzReleaseId: string | null;
  audioUrl: string | null;
  streamable: boolean;
  explicit: boolean;
  transcriptionEligible?: boolean;
  lyrics: string | null;
}

export interface ProviderArtist {
  id: string;
  provider: ProviderName;
  providerArtistId: string;
  name: string;
  image: string | null;
  url: string | null;
}

export interface ProviderAlbum {
  id: string;
  provider: ProviderName;
  providerAlbumId: string;
  providerArtistId: string | null;
  name: string;
  artist: string | null;
  artwork: string | null;
  releaseDate: string | null;
}

export interface CatalogResponse {
  items: CatalogTrack[];
  offset: number;
  limit: number;
  hasMore: boolean;
  providers: Record<ProviderName, ProviderState>;
}

export type ServerJobStatus =
  | 'pending'
  | 'preparing_audio'
  | 'fetching_lyrics'
  | 'transcribing'
  | 'aligning'
  | 'validating'
  | 'completed'
  | 'partially_completed'
  | 'unavailable'
  | 'failed';

export interface ServerLyrics {
  trackId: string;
  source: 'jamendo' | 'provider' | 'embedded' | 'transcription' | 'lrc' | 'manual';
  status: 'ready' | 'estimated' | 'unverified';
  granularity: 'word' | 'line' | 'none';
  language: string | null;
  confidence: number | null;
  lines: LyricLine[];
  updatedAt: number;
}

export interface LyricsJobStatus {
  job: {
    id: string;
    status: ServerJobStatus;
    attempts: number;
    error: string | null;
    progress?: number;
    stage?: string;
    createdAt: number;
    updatedAt: number;
  } | null;
  lyrics: ServerLyrics | null;
}

export interface AuthUser {
  id: string;
  phone: string;
  displayName: string | null;
  createdAt: number;
}

export interface UserStateBundle {
  user: AuthUser;
  settings: Partial<Settings>;
  tracks: Track[];
  catalogTracks: Track[];
  playlists: Playlist[];
  likedTrackIds: string[];
  recentIds: string[];
  presets: VisualPreset[];
  queueIds: string[];
  queueIndex: number;
}
