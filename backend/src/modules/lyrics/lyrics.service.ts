import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../../config/env.ts';
import { privateDb } from '../../database/privateDb.ts';
import { store } from '../../database/userStore.ts';
import { universalDb } from '../../database/universalDb.ts';
import { safeStoragePath } from '../../security/uploadValidation.ts';
import {
  downloadLicensedAudio,
  downloadLocalTranscriptionAudio,
  inspectAudio,
  type LicensedAudioProvider,
} from './audio-preparation.ts';
import {
  isLocalWhisperAvailable,
  listDownloadedWhisperModels,
  runLocalWhisper,
  sanitizeLocalModelName,
} from './local-whisper.ts';
import { findUniversalSongLyrics, saveUniversalSongLyrics, sha256Hex } from './universal-lyrics.ts';
import type { LyricLine, LyricsJobStatus, ProviderName, ServerJobStatus, ServerLyrics } from '../../../../shared/types/index.ts';

export type TranscriptionMode = 'local' | 'groq' | 'none';

interface JobRow {
  id: string;
  track_id: string;
  user_id?: string;
  status: ServerJobStatus;
  metadata_json: string;
  audio_path: string;
  attempts: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

interface UploadMetadata {
  title: string;
  artist: string;
  duration: number;
  contentType: string;
  filename: string;
  source?: 'upload' | 'catalog';
  provider?: ProviderName;
  audioUrl?: string;
  language?: string | null;
  model?: string;
  mode?: 'local' | 'groq';
  audioSha256?: string;
}

interface GroqSegment {
  start: number;
  end: number;
  text: string;
}

interface GroqWord {
  word: string;
  start: number;
  end: number;
}

interface GroqResponse {
  language?: string;
  segments?: GroqSegment[];
  words?: GroqWord[];
}

let workerRunning = false;
let activeJobs = 0;
const liveJobProgress = new Map<string, { progress: number; stage?: string }>();

mkdirSync(config.audioDir, { recursive: true });

export function getTranscriptionMode(): TranscriptionMode {
  if (!config.enableAiLyrics) return 'none';
  if (config.transcriptionProvider === 'local') {
    return isLocalWhisperAvailable() ? 'local' : 'none';
  }
  if (config.transcriptionProvider === 'groq') {
    return config.groqApiKey ? 'groq' : 'none';
  }
  if (isLocalWhisperAvailable()) return 'local';
  if (config.groqApiKey) return 'groq';
  return 'none';
}

export function getTranscriptionCapabilities() {
  const mode = getTranscriptionMode();
  return {
    enabled: mode !== 'none',
    mode,
    defaultModel: mode === 'local' ? config.localWhisperModel : config.groqModel,
    downloadedModels: mode === 'local' ? listDownloadedWhisperModels() : [],
    allowCustomModel: mode === 'local',
    allowAllCatalogTracks: mode === 'local' ? config.localWhisperAllowAllCatalog : false,
  };
}

export function isCatalogTrackId(trackId: string): boolean {
  return trackId.includes(':');
}

export function getSharedLyrics(trackId: string): ServerLyrics | null {
  const row = universalDb.prepare(`
    SELECT track_id AS trackId, source, status, granularity,
      language, confidence, lines_json, updated_at AS updatedAt
    FROM lyrics WHERE track_id = ?
  `).get(trackId) as (Omit<ServerLyrics, 'lines'> & { lines_json: string }) | undefined;
  if (!row) return null;
  const { lines_json, ...record } = row;
  return { ...record, lines: JSON.parse(lines_json) as LyricLine[] };
}

export async function getPrivateLyrics(userId: string, trackId: string): Promise<ServerLyrics | null> {
  const row = await store.getPrivateLyrics(userId, trackId);
  if (!row) return null;
  return {
    trackId: row.track_id,
    source: row.source as ServerLyrics['source'],
    status: row.status as ServerLyrics['status'],
    granularity: row.granularity as ServerLyrics['granularity'],
    language: row.language,
    confidence: row.confidence,
    lines: JSON.parse(row.lines_json) as LyricLine[],
    updatedAt: row.updated_at,
  };
}

export async function savePrivateLyrics(userId: string, record: ServerLyrics): Promise<void> {
  await store.upsertPrivateLyrics(userId, {
    trackId: record.trackId,
    source: record.source,
    status: record.status,
    granularity: record.granularity,
    language: record.language ?? null,
    confidence: record.confidence ?? null,
    linesJson: JSON.stringify(record.lines),
    updatedAt: record.updatedAt,
  });
}

export async function getLyricsStatus(trackId: string, userId?: string): Promise<LyricsJobStatus> {
  if (isCatalogTrackId(trackId)) {
    const privateOverride = userId ? await getPrivateLyrics(userId, trackId) : null;
    let sharedLyrics = getSharedLyrics(trackId);
    if (!sharedLyrics && !privateOverride) {
      const catalogTrack = universalDb.prepare(
        'SELECT artist, title, duration_ms FROM tracks WHERE id = ? LIMIT 1',
      ).get(trackId) as { artist: string; title: string; duration_ms: number | null } | undefined;
      if (catalogTrack) {
        const hit = findUniversalSongLyrics({
          trackId,
          artist: catalogTrack.artist,
          title: catalogTrack.title,
          durationSec: catalogTrack.duration_ms ? catalogTrack.duration_ms / 1000 : 0,
        });
        if (hit?.lines.length) {
          sharedLyrics = {
            trackId,
            source: hit.source,
            status: hit.status,
            granularity: hit.granularity,
            language: hit.language,
            confidence: hit.confidence,
            lines: hit.lines,
            updatedAt: hit.updatedAt,
          };
        }
      }
    }
    const job = universalDb.prepare(`
      SELECT id, status, attempts, error, created_at AS createdAt, updated_at AS updatedAt
      FROM lyrics_jobs WHERE track_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(trackId) as LyricsJobStatus['job'];
    const live = job ? liveJobProgress.get(job.id) : undefined;
    const withProgress = job && live
      ? { ...job, progress: live.progress, stage: live.stage }
      : job;
    return { job: withProgress ?? null, lyrics: privateOverride ?? sharedLyrics };
  }

  if (!userId) {
    throw new LyricsError(401, 'Authentication is required to access private track lyrics.');
  }
  const job = privateDb.prepare(`
    SELECT id, status, attempts, error, created_at AS createdAt, updated_at AS updatedAt
    FROM private_lyrics_jobs WHERE user_id = ? AND track_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(userId, trackId) as LyricsJobStatus['job'];
  let lyrics = await getPrivateLyrics(userId, trackId);
  if (!lyrics) {
    const privTrack = await store.getPrivateTrackMeta(userId, trackId);
    if (privTrack) {
      const universalHit = findUniversalSongLyrics({
        artist: privTrack.artist,
        title: privTrack.title,
        durationSec: privTrack.duration ?? 0,
      });
      if (universalHit?.lines.length) {
        lyrics = {
          trackId,
          source: universalHit.source,
          status: universalHit.status,
          granularity: universalHit.granularity,
          language: universalHit.language,
          confidence: universalHit.confidence,
          lines: universalHit.lines,
          updatedAt: universalHit.updatedAt,
        };
      }
    }
  }
  const live = job ? liveJobProgress.get(job.id) : undefined;
  return {
    job: job && live
      ? { ...job, progress: live.progress, stage: live.stage }
      : (job ?? null),
    lyrics,
  };
}

export function isTranscriptionConfigured(): boolean {
  return getTranscriptionMode() !== 'none';
}

export function maxAllowedTranscriptionBytes(mode = getTranscriptionMode()): number {
  return mode === 'local' ? config.localWhisperMaxBytes : config.transcriptionMaxBytes;
}

export async function submitUploadTranscription(
  trackId: string,
  metadata: UploadMetadata,
  audio: Buffer,
  consent: boolean,
  userId = 'local-test',
) {
  if (!trackId || trackId.length > 200 || trackId.includes(':')) {
    throw new LyricsError(400, 'Only local uploaded tracks can be transcribed.');
  }
  const mode = assertTranscriptionConfigured();
  if (!consent) {
    throw new LyricsError(400, 'Explicit audio-processing consent is required.');
  }

  const ownerRow = await store.findTrackOwner(trackId);
  if (ownerRow && ownerRow.user_id !== userId) {
    throw new LyricsError(403, 'You do not have permission to transcribe this private track.');
  }

  const maxBytes = maxAllowedTranscriptionBytes(mode);
  if (!audio.length || audio.length > maxBytes) {
    throw new LyricsError(413, `Audio size must be between 1 byte and ${maxBytes} bytes.`);
  }
  if (!metadata.title.trim() || !metadata.artist.trim()) {
    throw new LyricsError(400, 'Track title and artist are required.');
  }
  if (mode === 'groq' && (!Number.isFinite(metadata.duration) || metadata.duration <= 0 || metadata.duration > 24 * 60 * 60)) {
    throw new LyricsError(400, 'A valid upload duration is required for transcription.');
  }
  const format = inspectAudio(audio);
  if (!format) throw new LyricsError(415, 'The upload is not a supported audio file.');

  const audioSha256 = sha256Hex(audio);
  const existingPrivate = await getPrivateLyrics(userId, trackId);
  if (existingPrivate?.lines.length) {
    return { id: '', status: 'completed' as const, duplicate: true, cached: true };
  }
  const universalHit = findUniversalSongLyrics({
    audioSha256,
    artist: metadata.artist,
    title: metadata.title,
    durationSec: metadata.duration,
  });
  if (universalHit?.lines.length) {
    await savePrivateLyrics(userId, {
      trackId,
      source: universalHit.source,
      status: universalHit.status,
      granularity: universalHit.granularity,
      language: universalHit.language,
      confidence: universalHit.confidence,
      lines: universalHit.lines,
      updatedAt: Date.now(),
    });
    return { id: '', status: 'completed' as const, duplicate: true, cached: true };
  }

  const model = resolveJobModel(mode, metadata.model);
  return enqueuePrivateTranscription(userId, trackId, {
    ...metadata,
    source: 'upload',
    contentType: format.contentType,
    mode,
    audioSha256,
    ...(model ? { model } : {}),
  }, audio);
}

export function submitCatalogTranscription(
  trackId: string,
  metadata: UploadMetadata & { provider: ProviderName; audioUrl: string },
  consent: boolean,
  userId = 'system',
) {
  if (!trackId || trackId.length > 300 || !trackId.includes(':')) {
    throw new LyricsError(400, 'A provider track ID is required.');
  }
  const mode = assertTranscriptionConfigured();
  if (!consent) {
    throw new LyricsError(400, 'Explicit audio-processing consent is required.');
  }
  if (!metadata.title.trim() || !metadata.artist.trim()) {
    throw new LyricsError(400, 'A catalog track must include a title and artist.');
  }
  if (mode === 'groq' && (!Number.isFinite(metadata.duration) || metadata.duration <= 0)) {
    throw new LyricsError(400, 'A catalog track must include a valid duration.');
  }
  if (!metadata.audioUrl || !metadata.provider) {
    throw new LyricsError(400, 'The catalog audio source is unavailable.');
  }
  if (getSharedLyrics(trackId)) return { id: '', status: 'completed' as const, duplicate: true, cached: true };
  const universalHit = findUniversalSongLyrics({
    trackId,
    artist: metadata.artist,
    title: metadata.title,
    durationSec: metadata.duration,
  });
  if (universalHit?.lines.length) {
    saveUniversalSongLyrics({
      trackId,
      artist: metadata.artist,
      title: metadata.title,
      durationSec: metadata.duration,
      source: universalHit.source,
      status: universalHit.status,
      granularity: universalHit.granularity,
      language: universalHit.language,
      confidence: universalHit.confidence,
      model: universalHit.model,
      lines: universalHit.lines,
      plainText: universalHit.plainText,
      updatedAt: Date.now(),
    });
    return { id: '', status: 'completed' as const, duplicate: true, cached: true };
  }
  const model = resolveJobModel(mode, metadata.model);
  return enqueueSharedTranscription(userId, trackId, {
    ...metadata,
    source: 'catalog',
    contentType: 'application/octet-stream',
    filename: `${metadata.title}.audio`,
    mode,
    ...(model ? { model } : {}),
  });
}

const GROQ_WHISPER_MODELS = new Set(['whisper-large-v3', 'whisper-large-v3-turbo']);

function validateLocalModelOrThrow(model: string | undefined): string {
  try {
    return sanitizeLocalModelName(model);
  } catch (error) {
    throw new LyricsError(400, error instanceof Error ? error.message : 'Invalid Whisper model name.');
  }
}

function validateGroqModelOrThrow(model: string | undefined): string | undefined {
  if (model == null || !model.trim()) return undefined;
  const name = model.trim();
  if (!GROQ_WHISPER_MODELS.has(name)) {
    throw new LyricsError(400, 'Groq transcription model must be whisper-large-v3 or whisper-large-v3-turbo.');
  }
  return name;
}

function resolveJobModel(mode: 'local' | 'groq', model: string | undefined): string | undefined {
  return mode === 'local' ? validateLocalModelOrThrow(model) : validateGroqModelOrThrow(model);
}

function enqueuePrivateTranscription(userId: string, trackId: string, metadata: UploadMetadata, audio: Buffer) {
  const active = privateDb.prepare(`
    SELECT id, status FROM private_lyrics_jobs WHERE user_id = ? AND track_id = ?
      AND status IN ('pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')
  `).get(userId, trackId) as { id: string; status: ServerJobStatus } | undefined;
  if (active) return { id: active.id, status: active.status, duplicate: true };

  assertGlobalQueueAndQuota(metadata.duration, metadata.mode ?? getTranscriptionMode());

  const id = randomUUID();
  const safeExt = extensionFor(metadata.contentType, metadata.filename);
  const audioPath = safeStoragePath(config.audioDir, `${id}${safeExt}`);
  const now = Date.now();
  try {
    writeFileSync(audioPath, audio, { flag: 'wx' });
    privateDb.prepare(`
      INSERT INTO private_lyrics_jobs(id, user_id, track_id, status, metadata_json, audio_path, consent_at, created_at, updated_at)
      VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)
    `).run(id, userId, trackId, JSON.stringify(metadata), audioPath, now, now, now);
  } catch (error) {
    if (existsSync(audioPath)) unlinkSync(audioPath);
    throw error;
  }
  setImmediate(() => void drainQueue());
  return { id, status: 'pending' as const, duplicate: false };
}

function enqueueSharedTranscription(userId: string, trackId: string, metadata: UploadMetadata) {
  const active = universalDb.prepare(`
    SELECT id, status FROM lyrics_jobs WHERE track_id = ?
      AND status IN ('pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')
  `).get(trackId) as { id: string; status: ServerJobStatus } | undefined;
  if (active) return { id: active.id, status: active.status, duplicate: true };

  assertGlobalQueueAndQuota(metadata.duration, metadata.mode ?? getTranscriptionMode());

  const id = randomUUID();
  const now = Date.now();
  universalDb.prepare(`
    INSERT INTO lyrics_jobs(id, track_id, requested_by_user_id, status, metadata_json, audio_path, consent_at, created_at, updated_at)
    VALUES (?, ?, ?, 'pending', ?, '', ?, ?, ?)
  `).run(id, trackId, userId, JSON.stringify(metadata), now, now, now);
  setImmediate(() => void drainQueue());
  return { id, status: 'pending' as const, duplicate: false };
}

export function recoverLyricsJobs(): void {
  const now = Date.now();
  universalDb.prepare(`
    UPDATE lyrics_jobs SET status = 'pending', error = NULL, updated_at = ?
    WHERE status IN ('preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')
  `).run(now);
  privateDb.prepare(`
    UPDATE private_lyrics_jobs SET status = 'pending', error = NULL, updated_at = ?
    WHERE status IN ('preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')
  `).run(now);

  const pendingPrivate = privateDb.prepare("SELECT id, audio_path FROM private_lyrics_jobs WHERE status = 'pending'").all() as
    { id: string; audio_path: string }[];
  for (const job of pendingPrivate) {
    if (!job.audio_path || !existsSync(job.audio_path)) {
      privateDb.prepare(`
        UPDATE private_lyrics_jobs SET status = 'failed', error = 'Audio upload missing after server restart', updated_at = ?
        WHERE id = ?
      `).run(now, job.id);
    }
  }
  setImmediate(() => void drainQueue());
}

function drainQueue(): void {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (activeJobs < config.transcriptionMaxConcurrent) {
      const privJob = privateDb.prepare("SELECT * FROM private_lyrics_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 1").get() as
        | JobRow
        | undefined;
      const sharedJob = !privJob
        ? universalDb.prepare("SELECT * FROM lyrics_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 1").get() as JobRow | undefined
        : undefined;

      const job = privJob ?? sharedJob;
      if (!job) break;
      const isPrivate = !!privJob;
      const targetDb = isPrivate ? privateDb : universalDb;
      const table = isPrivate ? 'private_lyrics_jobs' : 'lyrics_jobs';
      const status: ServerJobStatus = isPrivate ? 'transcribing' : 'preparing_audio';

      const claimed = targetDb.prepare(`UPDATE ${table} SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'`)
        .run(status, Date.now(), job.id);
      if (!claimed.changes) continue;

      activeJobs += 1;
      void processJob({ ...job, status }, isPrivate).finally(() => {
        activeJobs -= 1;
        setImmediate(() => drainQueue());
      });
    }
  } finally {
    workerRunning = false;
  }
}

async function processJob(job: JobRow, isPrivate: boolean): Promise<void> {
  const targetDb = isPrivate ? privateDb : universalDb;
  const table = isPrivate ? 'private_lyrics_jobs' : 'lyrics_jobs';
  let metadata = JSON.parse(job.metadata_json) as UploadMetadata;
  let audioPath = job.audio_path;
  let finalStatus: ServerJobStatus = 'failed';
  let message: string | null = null;
  const maxAttempts = config.transcriptionMaxRetries + 1;
  const mode = metadata.mode ?? getTranscriptionMode();

  try {
    if (!audioPath && !isPrivate && metadata.source === 'catalog' && metadata.provider && metadata.audioUrl) {
      targetDb.prepare(`UPDATE ${table} SET status = 'preparing_audio', updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
      const limit = maxAllowedTranscriptionBytes(mode);
      const prepared = mode === 'local'
        ? await downloadLocalTranscriptionAudio(metadata.audioUrl, limit, metadata.title)
        : await downloadLicensedAudio(metadata.provider as LicensedAudioProvider, metadata.audioUrl, limit, metadata.title);
      audioPath = safeStoragePath(config.audioDir, `${job.id}${extensionFor(prepared.contentType, prepared.filename)}`);
      writeFileSync(audioPath, prepared.audio, { flag: 'wx' });
      metadata = {
        ...metadata,
        contentType: prepared.contentType,
        filename: prepared.filename,
        audioSha256: metadata.audioSha256 ?? sha256Hex(prepared.audio),
      };
      targetDb.prepare(`UPDATE ${table} SET audio_path = ?, metadata_json = ?, updated_at = ? WHERE id = ?`)
        .run(audioPath, JSON.stringify(metadata), Date.now(), job.id);
    }

    if (!audioPath) throw new LyricsError(400, 'The transcription audio is unavailable.');
    if (!metadata.audioSha256) {
      metadata = { ...metadata, audioSha256: sha256Hex(await readFile(audioPath)) };
    }

    const existingUniversal = findUniversalSongLyrics({
      trackId: job.track_id,
      audioSha256: metadata.audioSha256,
      artist: metadata.artist,
      title: metadata.title,
      durationSec: metadata.duration,
    });
    if (existingUniversal?.lines.length) {
      const reused: ServerLyrics = {
        trackId: job.track_id,
        source: existingUniversal.source,
        status: existingUniversal.status,
        granularity: existingUniversal.granularity,
        language: existingUniversal.language,
        confidence: existingUniversal.confidence,
        lines: existingUniversal.lines,
        updatedAt: Date.now(),
      };
      if (isPrivate && job.user_id) {
        await savePrivateLyrics(job.user_id, reused);
      } else {
        universalDb.prepare(`
          INSERT INTO lyrics(track_id, source, status, granularity, language, confidence, lines_json, rights_status, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'permitted', ?)
          ON CONFLICT(track_id) DO UPDATE SET
            source = excluded.source, status = excluded.status, granularity = excluded.granularity,
            language = excluded.language, confidence = excluded.confidence,
            lines_json = excluded.lines_json, updated_at = excluded.updated_at
        `).run(
          reused.trackId, reused.source, reused.status, reused.granularity, reused.language,
          reused.confidence, JSON.stringify(reused.lines), reused.updatedAt,
        );
      }
      finalStatus = existingUniversal.granularity === 'word' ? 'completed' : 'partially_completed';
    } else {
      targetDb.prepare(`UPDATE ${table} SET status = 'transcribing', attempts = attempts + 1, updated_at = ? WHERE id = ?`)
        .run(Date.now(), job.id);

      const result = mode === 'local'
        ? await runLocalWhisper(audioPath, {
            model: metadata.model,
            language: metadata.language,
            onProgress: (progress, stage) => { liveJobProgress.set(job.id, { progress, stage }); },
          })
        : await transcribeWithGroq(await readFile(audioPath), metadata);

      targetDb.prepare(`UPDATE ${table} SET status = 'aligning', updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
      const { lines, granularity } = validateTranscript(result, metadata.duration);
      targetDb.prepare(`UPDATE ${table} SET status = 'validating', updated_at = ? WHERE id = ?`).run(Date.now(), job.id);

      if (!lines.length) {
        finalStatus = 'unavailable';
        message = 'No valid timed vocal segments were returned.';
      } else {
        const record: ServerLyrics = {
          trackId: job.track_id,
          source: 'transcription',
          status: 'estimated',
          granularity,
          language: result.language ?? null,
          confidence: null,
          lines,
          updatedAt: Date.now(),
        };
        if (isPrivate && job.user_id) {
          await savePrivateLyrics(job.user_id, record);
        }
        // Always persist transcriptions to the universal catalog so anyone can reuse them immediately.
        saveUniversalSongLyrics({
          trackId: !isPrivate ? job.track_id : null,
          audioSha256: metadata.audioSha256,
          artist: metadata.artist,
          title: metadata.title,
          durationSec: metadata.duration,
          source: 'transcription',
          status: 'estimated',
          granularity,
          language: result.language ?? null,
          confidence: null,
          model: metadata.model ?? (mode === 'local' ? config.localWhisperModel : config.groqModel),
          lines,
          updatedAt: record.updatedAt,
        });
        finalStatus = granularity === 'word' ? 'completed' : 'partially_completed';
      }
    }
  } catch (error) {
    const attempts = job.attempts + 1;
    message = error instanceof Error ? error.message : 'Transcription failed.';
    if (attempts < maxAttempts && isRetryable(error)) {
      targetDb.prepare(`UPDATE ${table} SET status = 'pending', error = ?, updated_at = ? WHERE id = ?`)
        .run(message, Date.now(), job.id);
      await delay(Math.min(8_000, 500 * 2 ** attempts));
      return;
    }
  } finally {
    liveJobProgress.delete(job.id);
    if (finalStatus !== 'failed' || !message) removeAudio(audioPath);
  }
  targetDb.prepare(`UPDATE ${table} SET status = ?, error = ?, updated_at = ? WHERE id = ?`)
    .run(finalStatus, message, Date.now(), job.id);
  if (finalStatus === 'failed' || finalStatus === 'unavailable') removeAudio(audioPath);
}

async function transcribeWithGroq(audio: Buffer, metadata: UploadMetadata): Promise<GroqResponse> {
  if (!config.groqApiKey) {
    throw new LyricsError(503, 'Groq transcription is not configured.');
  }
  const form = new FormData();
  // Groq rejects files without a recognized audio extension, so derive the
  // name from the probed container type rather than trusting the client name.
  const probed = inspectAudio(audio);
  const contentType = probed?.contentType ?? metadata.contentType;
  const ext = probed?.extension
    ?? extensionFor(contentType, metadata.filename);
  const safeExt = ext === '.audio' ? '.mp3' : ext;
  const base = safeFilename(metadata.filename).replace(/\.[^.]+$/, '') || 'upload';
  const file = new File([new Uint8Array(audio)], `${base}${safeExt}`, { type: contentType });
  form.append('file', file);
  form.append('model', groqModelFor(metadata));
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  form.append('timestamp_granularities[]', 'word');
  form.append('temperature', '0');
  if (metadata.language && /^[a-z]{2,3}$/i.test(metadata.language)) {
    form.append('language', metadata.language.toLowerCase());
  }
  const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.groqApiKey}` },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Groq transcription failed (${response.status}).`);
  }
  return await response.json() as GroqResponse;
}

export function validateTranscript(result: GroqResponse, trackDuration: number): { lines: LyricLine[]; granularity: 'word' | 'line' } {
  const duration = Number.isFinite(trackDuration) && trackDuration > 0
    ? trackDuration + 2
    : Number.POSITIVE_INFINITY;
  const words = (result.words ?? [])
    .map((word) => ({
      text: word.word?.trim() ?? '',
      start: Number(word.start),
      end: Number(word.end),
    }))
    .filter((word) => word.text && validRange(word.start, word.end, duration))
    .sort((a, b) => a.start - b.start);
  const segments = (result.segments ?? [])
    .map((segment) => ({
      start: Number(segment.start),
      end: Number(segment.end),
      text: segment.text?.trim() ?? '',
    }))
    .filter((line) => line.text && validRange(line.start, line.end, duration))
    .sort((a, b) => a.start - b.start);

  if (!segments.length) return { lines: [], granularity: 'line' };
  const lines = segments.map((segment) => {
    const lineWords = words
      .filter((word) => word.start < segment.end && word.end > segment.start)
      .map((word) => ({
        text: word.text,
        start: Math.max(segment.start, word.start),
        end: Math.min(segment.end, word.end),
      }));
    return {
      ...segment,
      ...(lineWords.length ? { words: lineWords } : {}),
    };
  });
  const hasWordTiming = lines.every((line) => line.words?.length);
  return { lines, granularity: hasWordTiming ? 'word' : 'line' };
}

function validRange(start: number, end: number, duration: number): boolean {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && end <= duration;
}

function extensionFor(contentType: string, filename: string): string {
  const ext = extname(filename).toLowerCase();
  if (['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.mp4', '.webm'].includes(ext)) return ext;
  const mapping: Record<string, string> = {
    'audio/mpeg': '.mp3',
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/flac': '.flac',
    'audio/mp4': '.m4a',
    'audio/ogg': '.ogg',
    'audio/webm': '.webm',
  };
  return mapping[contentType] ?? '.audio';
}

function safeFilename(filename: string): string {
  const name = basename(filename).replace(/[^\w.-]/g, '_').slice(0, 100);
  return name || 'upload.audio';
}

function removeAudio(path: string): void {
  if (!path) return;
  try { unlinkSync(path); } catch { /* cleanup is best-effort */ }
}

function assertTranscriptionConfigured(): 'local' | 'groq' {
  if (!config.enableAiLyrics) throw new LyricsError(503, 'AI lyrics transcription is disabled by the server configuration.');
  const mode = getTranscriptionMode();
  if (mode === 'none') {
    throw new LyricsError(503, 'Transcription is not configured. Enable local Whisper venv or set GROQ_API_KEY.');
  }
  return mode;
}

function groqModelFor(metadata: UploadMetadata): string {
  return validateGroqModelOrThrow(metadata.model) ?? transcriptionModel();
}

function transcriptionModel(): string {
  const model = config.groqModel;
  if (model !== 'whisper-large-v3' && model !== 'whisper-large-v3-turbo') {
    throw new LyricsError(500, 'GROQ_TRANSCRIPTION_MODEL must be whisper-large-v3 or whisper-large-v3-turbo.');
  }
  return model;
}

function assertGlobalQueueAndQuota(duration: number, mode: TranscriptionMode): void {
  const activeStatuses = "('pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')";
  const sharedQueued = (universalDb.prepare(`SELECT COUNT(*) AS count FROM lyrics_jobs WHERE status IN ${activeStatuses}`).get() as { count: number }).count;
  const privQueued = (privateDb.prepare(`SELECT COUNT(*) AS count FROM private_lyrics_jobs WHERE status IN ${activeStatuses}`).get() as { count: number }).count;
  if (sharedQueued + privQueued >= config.transcriptionMaxQueued) {
    throw new LyricsError(429, 'The transcription queue is full. Try again after a job finishes.');
  }

  // Local on-device Whisper has no Groq API audio-seconds quota restriction.
  if (mode === 'local') return;

  const now = Date.now();
  const hourStart = now - 60 * 60 * 1000;
  const dayStart = now - 24 * 60 * 60 * 1000;
  const sharedJobs = universalDb.prepare('SELECT metadata_json, attempts, created_at FROM lyrics_jobs WHERE created_at >= ?').all(dayStart) as Array<{ metadata_json: string; attempts: number; created_at: number }>;
  const privJobs = privateDb.prepare('SELECT metadata_json, attempts, created_at FROM private_lyrics_jobs WHERE created_at >= ?').all(dayStart) as Array<{ metadata_json: string; attempts: number; created_at: number }>;
  const requestedSeconds = Number.isFinite(duration) && duration > 0 ? duration : config.transcriptionHourlySeconds;
  let hourlySeconds = 0;
  let dailySeconds = 0;
  for (const job of [...sharedJobs, ...privJobs]) {
    let jobDuration = 0;
    try {
      const metadata = JSON.parse(job.metadata_json) as UploadMetadata;
      jobDuration = Number.isFinite(metadata.duration) && metadata.duration > 0
        ? metadata.duration
        : config.transcriptionHourlySeconds;
    } catch {
      jobDuration = config.transcriptionHourlySeconds;
    }
    const accounted = jobDuration * Math.max(1, job.attempts);
    dailySeconds += accounted;
    if (job.created_at >= hourStart) hourlySeconds += accounted;
  }
  if (hourlySeconds + requestedSeconds > config.transcriptionHourlySeconds) {
    throw new LyricsError(429, 'The hourly transcription audio limit has been reached. Try again later.');
  }
  if (dailySeconds + requestedSeconds > config.transcriptionDailySeconds) {
    throw new LyricsError(429, 'The daily transcription audio limit has been reached. Try again tomorrow.');
  }
}

function isRetryable(error: unknown): boolean {
  if (error instanceof LyricsError) return error.status >= 500;
  if (!(error instanceof Error)) return true;
  // Deterministic data/constraint failures will never succeed on retry.
  if (/foreign key|not-null|unique|check constraint|violates/i.test(error.message)) return false;
  const status = error.message.match(/failed \((\d{3})\)/)?.[1];
  return !status || status === '429' || Number(status) >= 500;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class LyricsError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'LyricsError';
    this.status = status;
  }
}
