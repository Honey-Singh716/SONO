import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface AppConfig {
  nodeEnv: string;
  isProd: boolean;
  host: string;
  port: number;
  frontendOrigins: string[];
  universalDbPath: string;
  privateDbPath: string;
  legacyDbPath: string;
  storageDir: string;
  audioDir: string;
  sessionTtlMs: number;
  sessionCookieName: string;
  jamendoClientId: string;
  audiusApiKey: string;
  audiusBearerToken: string;
  audiusBaseUrl: string;
  musicBrainzUserAgent: string;
  groqApiKey: string;
  groqModel: string;
  transcriptionProvider: 'auto' | 'local' | 'groq';
  localWhisperPython: string;
  localWhisperModel: string;
  localWhisperDevice: string;
  localWhisperModelsDir: string;
  localWhisperMaxBytes: number;
  localWhisperAllowAllCatalog: boolean;
  enableAiLyrics: boolean;
  allowJamendoTranscription: boolean;
  allowArchiveTranscription: boolean;
  transcriptionMaxConcurrent: number;
  transcriptionMaxRetries: number;
  transcriptionMaxBytes: number;
  transcriptionMaxQueued: number;
  transcriptionHourlySeconds: number;
  transcriptionDailySeconds: number;
  maxUploadAudioBytes: number;
  maxUploadArtworkBytes: number;
  userQuotaBytes: number;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function serverPort(): number {
  // Render injects PORT; API_PORT remains the local-dev override.
  const raw = process.env.PORT?.trim() || process.env.API_PORT?.trim();
  if (!raw) return 4174;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(
      `Invalid ${process.env.PORT?.trim() ? 'PORT' : 'API_PORT'} value "${raw}" — `
      + 'must be an integer between 1 and 65535.',
    );
  }
  return parsed;
}

function boolFlag(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value.trim() === '') return fallback;
  return value.trim().toLowerCase() === 'true';
}

function resolveLocalWhisperPython(): string {
  const configured = process.env.LOCAL_WHISPER_PYTHON?.trim();
  if (configured) return resolve(configured);
  const candidates = [
    resolve(process.cwd(), 'transcribed', '.venv', 'Scripts', 'python.exe'),
    resolve(process.cwd(), '..', 'transcribed', '.venv', 'Scripts', 'python.exe'),
    resolve(process.cwd(), 'transcribed', '.venv', 'bin', 'python'),
    resolve(process.cwd(), '..', 'transcribed', '.venv', 'bin', 'python'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function resolveTranscriptionProvider(raw: string | undefined): 'auto' | 'local' | 'groq' {
  const val = raw?.trim().toLowerCase();
  if (val === 'local' || val === 'groq') return val;
  return 'auto';
}

function resolveDbPath(
  explicit: string | undefined,
  legacyEnv: string | undefined,
  defaultName: string,
  dataDir: string,
): string {
  if (explicit?.trim()) {
    return explicit.trim() === ':memory:' ? ':memory:' : resolve(explicit.trim());
  }
  if (legacyEnv?.trim() === ':memory:') return ':memory:';
  return resolve(dataDir, defaultName);
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV?.trim() || 'development';
  const isProd = nodeEnv === 'production';

  const originsRaw = process.env.FRONTEND_ORIGIN?.trim()
    || 'http://localhost:5173,http://127.0.0.1:5173';
  const frontendOrigins = originsRaw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const legacyDb = process.env.SONGWRAP_DB_PATH?.trim();
  // DATA_DIR is the single knob for persistent storage on hosts like Render:
  // point it at the mounted disk (e.g. /var/data) and databases, uploads and
  // transcription audio all land there unless overridden individually.
  const dataDir = process.env.DATA_DIR?.trim()
    ? resolve(process.env.DATA_DIR.trim())
    : resolve(process.cwd(), 'data');
  const universalDbPath = resolveDbPath(
    process.env.SONGWRAP_UNIVERSAL_DB_PATH,
    legacyDb,
    'universal-catalog.sqlite',
    dataDir,
  );
  const privateDbPath = resolveDbPath(
    process.env.SONGWRAP_PRIVATE_DB_PATH,
    legacyDb,
    'private-users.sqlite',
    dataDir,
  );

  const maxFileMbBytes = process.env.TRANSCRIPTION_MAX_FILE_MB
    ? positiveInt(process.env.TRANSCRIPTION_MAX_FILE_MB, 25) * 1024 * 1024
    : positiveInt(process.env.GROQ_MAX_UPLOAD_BYTES, 25 * 1024 * 1024);
  const transcriptionMaxBytes = Math.min(25 * 1024 * 1024, maxFileMbBytes);

  const groqModel = process.env.GROQ_TRANSCRIPTION_MODEL?.trim() || 'whisper-large-v3';
  const localWhisperMaxBytes = positiveInt(process.env.LOCAL_WHISPER_MAX_MB, 500) * 1024 * 1024;

  return {
    nodeEnv,
    isProd,
    host: process.env.API_HOST?.trim() || (isProd ? '0.0.0.0' : '127.0.0.1'),
    port: serverPort(),
    frontendOrigins,
    universalDbPath,
    privateDbPath,
    legacyDbPath: resolve(
      process.cwd(),
      legacyDb && legacyDb !== ':memory:' ? legacyDb : resolve(dataDir, 'songwrap.sqlite'),
    ),
    storageDir: resolve(
      process.cwd(),
      process.env.SONGWRAP_STORAGE_DIR?.trim() || resolve(dataDir, 'storage'),
    ),
    audioDir: resolve(
      process.cwd(),
      process.env.SONGWRAP_AUDIO_DIR?.trim() || resolve(dataDir, 'lyrics-audio'),
    ),
    sessionTtlMs: positiveInt(process.env.SESSION_TTL_DAYS, 30) * 24 * 60 * 60 * 1000,
    sessionCookieName: 'sw_session',
    jamendoClientId: process.env.JAMENDO_CLIENT_ID?.trim() || '',
    audiusApiKey: process.env.AUDIUS_API_KEY?.trim() || '',
    audiusBearerToken: process.env.AUDIUS_BEARER_TOKEN?.trim() || '',
    audiusBaseUrl: process.env.AUDIUS_API_BASE_URL?.trim() || 'https://api.audius.co/v1',
    musicBrainzUserAgent: process.env.MUSICBRAINZ_USER_AGENT?.trim() || 'Songwrap/0.1 (local music discovery)',
    groqApiKey: process.env.GROQ_API_KEY?.trim() || '',
    groqModel,
    transcriptionProvider: resolveTranscriptionProvider(process.env.TRANSCRIPTION_PROVIDER),
    localWhisperPython: resolveLocalWhisperPython(),
    localWhisperModel: process.env.LOCAL_WHISPER_MODEL?.trim() || 'small',
    localWhisperDevice: process.env.LOCAL_WHISPER_DEVICE?.trim() || 'auto',
    localWhisperModelsDir: process.env.LOCAL_WHISPER_MODELS_DIR?.trim() || '',
    localWhisperMaxBytes,
    localWhisperAllowAllCatalog: process.env.LOCAL_WHISPER_ALLOW_ALL_TRACKS?.trim().toLowerCase() !== 'false',
    enableAiLyrics: process.env.ENABLE_AI_LYRICS?.trim().toLowerCase() !== 'false'
      && process.env.ENABLE_AI_TRANSCRIPTION?.trim().toLowerCase() !== 'false',
    allowJamendoTranscription: boolFlag(process.env.GROQ_ALLOW_JAMENDO_TRANSCRIPTION, false),
    allowArchiveTranscription: boolFlag(process.env.GROQ_ALLOW_ARCHIVE_TRANSCRIPTION, false),
    transcriptionMaxConcurrent: Math.min(4, positiveInt(process.env.TRANSCRIPTION_MAX_CONCURRENT_JOBS, 1)),
    transcriptionMaxRetries: Math.min(5, positiveInt(process.env.TRANSCRIPTION_MAX_RETRIES ?? process.env.GROQ_MAX_RETRIES, 2)),
    transcriptionMaxBytes,
    transcriptionMaxQueued: Math.min(100, positiveInt(process.env.GROQ_MAX_QUEUED_JOBS, 10)),
    transcriptionHourlySeconds: positiveInt(
      process.env.TRANSCRIPTION_HOURLY_AUDIO_SECONDS ?? process.env.GROQ_HOURLY_AUDIO_SECONDS,
      1800,
    ),
    transcriptionDailySeconds: positiveInt(
      process.env.TRANSCRIPTION_DAILY_AUDIO_SECONDS ?? process.env.GROQ_DAILY_AUDIO_SECONDS,
      7200,
    ),
    maxUploadAudioBytes: positiveInt(process.env.MAX_UPLOAD_AUDIO_BYTES, 150 * 1024 * 1024),
    maxUploadArtworkBytes: positiveInt(process.env.MAX_UPLOAD_ARTWORK_BYTES, 5 * 1024 * 1024),
    userQuotaBytes: positiveInt(process.env.USER_STORAGE_QUOTA_BYTES, 1024 * 1024 * 1024),
  };
}

export const config = loadConfig();
