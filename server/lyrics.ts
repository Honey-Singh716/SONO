import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { db } from './db.ts';
import { downloadLicensedAudio, inspectAudio, type LicensedAudioProvider } from './audio-preparation.ts';
import type { LyricLine } from '../src/types.ts';

export type LyricsJobStatus =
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

export interface LyricsRecord {
  trackId: string;
  source: 'jamendo' | 'embedded' | 'transcription' | 'lrc';
  status: 'ready' | 'estimated' | 'unverified';
  granularity: 'word' | 'line' | 'none';
  language: string | null;
  confidence: number | null;
  lines: LyricLine[];
  updatedAt: number;
}

interface JobRow {
  id: string;
  track_id: string;
  status: LyricsJobStatus;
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
  provider?: LicensedAudioProvider;
  audioUrl?: string;
  language?: string | null;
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

const audioRoot = resolve(process.env.SONGWRAP_AUDIO_DIR || 'data/lyrics-audio');
const configuredMaxBytes = process.env.TRANSCRIPTION_MAX_FILE_MB
  ? positiveInt(process.env.TRANSCRIPTION_MAX_FILE_MB, 25) * 1024 * 1024
  : positiveInt(process.env.GROQ_MAX_UPLOAD_BYTES, 25 * 1024 * 1024);
const maxBytes = Math.min(25 * 1024 * 1024, configuredMaxBytes);
const maxQueuedJobs = Math.min(100, positiveInt(process.env.GROQ_MAX_QUEUED_JOBS, 10));
const maxHourlyAudioSeconds = positiveInt(
  process.env.TRANSCRIPTION_HOURLY_AUDIO_SECONDS ?? process.env.GROQ_HOURLY_AUDIO_SECONDS,
  1800,
);
const maxDailyAudioSeconds = positiveInt(
  process.env.TRANSCRIPTION_DAILY_AUDIO_SECONDS ?? process.env.GROQ_DAILY_AUDIO_SECONDS,
  7200,
);
const maxConcurrentJobs = Math.min(4, positiveInt(process.env.TRANSCRIPTION_MAX_CONCURRENT_JOBS, 1));
const apiKey = process.env.GROQ_API_KEY?.trim() ?? '';
const featureEnabled = process.env.ENABLE_AI_LYRICS?.trim().toLowerCase() !== 'false';
const maxAttempts = Math.min(6, positiveInt(
  process.env.TRANSCRIPTION_MAX_RETRIES ?? process.env.GROQ_MAX_RETRIES,
  2,
) + 1);
let workerRunning = false;
let activeJobs = 0;

mkdirSync(audioRoot, { recursive: true });

export function getLyrics(trackId: string): LyricsRecord | null {
  const row = db.prepare(`
    SELECT track_id AS trackId, source, status, granularity,
      language, confidence, lines_json, updated_at AS updatedAt
    FROM lyrics WHERE track_id = ?
  `).get(trackId) as
    | Omit<LyricsRecord, 'lines'> & { lines_json: string }
    | undefined;
  if (!row) return null;
  const { lines_json, ...record } = row;
  return { ...record, lines: JSON.parse(lines_json) as LyricLine[] };
}

export function getLyricsStatus(trackId: string) {
  const row = db.prepare(`
    SELECT id, status, attempts, error, created_at AS createdAt, updated_at AS updatedAt
    FROM lyrics_jobs WHERE track_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(trackId) as
    | { id: string; status: LyricsJobStatus; attempts: number; error: string | null; createdAt: number; updatedAt: number }
    | undefined;
  const lyrics = getLyrics(trackId);
  return { job: row ?? null, lyrics };
}

export function isTranscriptionConfigured(): boolean {
  return featureEnabled && !!apiKey;
}

export function submitUploadTranscription(trackId: string, metadata: UploadMetadata, audio: Buffer, consent: boolean) {
  if (!trackId || trackId.length > 200 || trackId.includes(':')) {
    throw new LyricsError(400, 'Only local uploaded tracks can be transcribed.');
  }
  if (!consent) throw new LyricsError(400, 'Explicit audio-processing consent is required.');
  assertTranscriptionConfigured();
  if (!audio.length || audio.length > maxBytes) {
    throw new LyricsError(413, `Audio size must be between 1 byte and ${maxBytes} bytes.`);
  }
  if (!metadata.title.trim() || !metadata.artist.trim()) {
    throw new LyricsError(400, 'Track title and artist are required.');
  }
  if (!Number.isFinite(metadata.duration) || metadata.duration <= 0 || metadata.duration > 24 * 60 * 60) {
    throw new LyricsError(400, 'A valid upload duration is required for transcription.');
  }
  const format = inspectAudio(audio);
  if (!format) throw new LyricsError(415, 'The upload is not a supported audio file.');
  return enqueueTranscription(trackId, {
    ...metadata,
    source: 'upload',
    contentType: format.contentType,
  }, audio);
}

export function submitCatalogTranscription(
  trackId: string,
  metadata: UploadMetadata & { provider: LicensedAudioProvider; audioUrl: string },
  consent: boolean,
) {
  if (!trackId || trackId.length > 300 || !trackId.includes(':')) {
    throw new LyricsError(400, 'A provider track ID is required.');
  }
  if (!consent) throw new LyricsError(400, 'Explicit audio-processing consent is required.');
  assertTranscriptionConfigured();
  if (!metadata.title.trim() || !metadata.artist.trim() || !Number.isFinite(metadata.duration) || metadata.duration <= 0) {
    throw new LyricsError(400, 'A catalog track must include a title, artist, and duration.');
  }
  if (!metadata.audioUrl || !metadata.provider) {
    throw new LyricsError(400, 'The catalog audio source is unavailable.');
  }
  if (getLyrics(trackId)) return { id: '', status: 'completed' as const, duplicate: true, cached: true };
  return enqueueTranscription(trackId, {
    ...metadata,
    source: 'catalog',
    contentType: 'application/octet-stream',
    filename: `${metadata.title}.audio`,
  });
}

function enqueueTranscription(trackId: string, metadata: UploadMetadata, audio?: Buffer) {
  const active = db.prepare(`
    SELECT id, status FROM lyrics_jobs WHERE track_id = ?
      AND status IN ('pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')
  `).get(trackId) as { id: string; status: LyricsJobStatus } | undefined;
  if (active) return { id: active.id, status: active.status, duplicate: true };
  const queued = db.prepare(`
    SELECT COUNT(*) AS count FROM lyrics_jobs
    WHERE status IN ('pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')
  `).get() as { count: number };
  if (queued.count >= maxQueuedJobs) {
    throw new LyricsError(429, 'The transcription queue is full. Try again after a job finishes.');
  }
  assertAudioQuota(metadata.duration);

  const id = randomUUID();
  const safeExt = audio ? extensionFor(metadata.contentType, metadata.filename) : '';
  const audioPath = audio ? resolve(audioRoot, `${id}${safeExt}`) : '';
  const now = Date.now();
  try {
    if (audio && audioPath) writeFileSync(audioPath, audio, { flag: 'wx' });
    db.prepare(`
      INSERT INTO lyrics_jobs(id, track_id, status, metadata_json, audio_path, consent_at, created_at, updated_at)
      VALUES (?, ?, 'pending', ?, ?, ?, ?, ?)
    `).run(id, trackId, JSON.stringify(metadata), audioPath, now, now, now);
  } catch (error) {
    if (audioPath && existsSync(audioPath)) unlinkSync(audioPath);
    throw error;
  }
  setImmediate(() => void drainQueue());
  return { id, status: 'pending' as const, duplicate: false };
}

export function recoverLyricsJobs(): void {
  db.prepare(`
    UPDATE lyrics_jobs SET status = 'pending', error = NULL, updated_at = ?
    WHERE status IN ('preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating')
  `).run(Date.now());
  const pending = db.prepare("SELECT id, audio_path, metadata_json FROM lyrics_jobs WHERE status = 'pending'").all() as
    { id: string; audio_path: string; metadata_json: string }[];
  for (const job of pending) {
    const metadata = JSON.parse(job.metadata_json) as UploadMetadata;
    if (job.audio_path && !existsSync(job.audio_path)) {
      db.prepare(`
        UPDATE lyrics_jobs SET status = 'failed', error = 'Audio upload missing after server restart', updated_at = ?
        WHERE id = ?
      `).run(Date.now(), job.id);
    } else if (!job.audio_path && metadata.source !== 'catalog') {
      db.prepare(`
        UPDATE lyrics_jobs SET status = 'failed', error = 'Audio upload missing after server restart', updated_at = ?
        WHERE id = ?
      `).run(Date.now(), job.id);
    }
  }
  setImmediate(() => void drainQueue());
}

function drainQueue(): void {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (activeJobs < maxConcurrentJobs) {
      const job = db.prepare("SELECT * FROM lyrics_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 1").get() as
        | JobRow
        | undefined;
      if (!job) break;
      const status = (JSON.parse(job.metadata_json) as UploadMetadata).source === 'catalog'
        ? 'preparing_audio'
        : 'transcribing';
      const claimed = db.prepare("UPDATE lyrics_jobs SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
        .run(status, Date.now(), job.id);
      if (!claimed.changes) continue;
      activeJobs += 1;
      void processJob({ ...job, status }).finally(() => {
        activeJobs -= 1;
        setImmediate(() => drainQueue());
      });
    }
  } finally {
    workerRunning = false;
  }
}

async function processJob(job: JobRow): Promise<void> {
  let metadata = JSON.parse(job.metadata_json) as UploadMetadata;
  let audioPath = job.audio_path;
  let finalStatus: LyricsJobStatus = 'failed';
  let message: string | null = null;
  try {
    if (!audioPath && metadata.source === 'catalog' && metadata.provider && metadata.audioUrl) {
      db.prepare("UPDATE lyrics_jobs SET status = 'preparing_audio', updated_at = ? WHERE id = ?").run(Date.now(), job.id);
      const prepared = await downloadLicensedAudio(metadata.provider, metadata.audioUrl, maxBytes, metadata.title);
      audioPath = resolve(audioRoot, `${job.id}${extensionFor(prepared.contentType, prepared.filename)}`);
      writeFileSync(audioPath, prepared.audio, { flag: 'wx' });
      metadata = { ...metadata, contentType: prepared.contentType, filename: prepared.filename };
      db.prepare('UPDATE lyrics_jobs SET audio_path = ?, metadata_json = ?, updated_at = ? WHERE id = ?')
        .run(audioPath, JSON.stringify(metadata), Date.now(), job.id);
    }
    if (!audioPath) throw new LyricsError(400, 'The transcription audio is unavailable.');
    db.prepare("UPDATE lyrics_jobs SET status = 'transcribing', attempts = attempts + 1, updated_at = ? WHERE id = ?")
      .run(Date.now(), job.id);
    const audio = await readFile(audioPath);
    const result = await transcribe(audio, metadata);
    db.prepare("UPDATE lyrics_jobs SET status = 'aligning', updated_at = ? WHERE id = ?").run(Date.now(), job.id);
    const { lines, granularity } = validateTranscript(result, metadata.duration);
    db.prepare("UPDATE lyrics_jobs SET status = 'validating', updated_at = ? WHERE id = ?").run(Date.now(), job.id);
    if (!lines.length) {
      finalStatus = 'unavailable';
      message = 'No valid timed vocal segments were returned.';
    } else if (getLyrics(job.track_id)) {
      finalStatus = 'completed';
    } else {
      const record: LyricsRecord = {
        trackId: job.track_id,
        source: 'transcription',
        status: 'estimated',
        granularity,
        language: result.language ?? null,
        confidence: null,
        lines,
        updatedAt: Date.now(),
      };
      db.prepare(`
        INSERT INTO lyrics(track_id, source, status, granularity, language, confidence, lines_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET
          source = excluded.source, status = excluded.status, granularity = excluded.granularity,
          language = excluded.language, confidence = excluded.confidence,
          lines_json = excluded.lines_json, updated_at = excluded.updated_at
      `).run(
        record.trackId, record.source, record.status, record.granularity, record.language,
        record.confidence, JSON.stringify(record.lines), record.updatedAt,
      );
      finalStatus = granularity === 'word' ? 'completed' : 'partially_completed';
    }
  } catch (error) {
    const attempts = job.attempts + 1;
    message = error instanceof Error ? error.message : 'Transcription failed.';
    if (attempts < maxAttempts && isRetryable(error)) {
      db.prepare(`
        UPDATE lyrics_jobs SET status = 'pending', error = ?, updated_at = ? WHERE id = ?
      `).run(message, Date.now(), job.id);
      await delay(Math.min(8_000, 500 * 2 ** attempts));
      return;
    }
  } finally {
    if (finalStatus !== 'failed' || !message) removeAudio(audioPath);
  }
  db.prepare("UPDATE lyrics_jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?")
    .run(finalStatus, message, Date.now(), job.id);
  if (finalStatus === 'failed' || finalStatus === 'unavailable') removeAudio(audioPath);
}

async function transcribe(audio: Buffer, metadata: UploadMetadata): Promise<GroqResponse> {
  assertTranscriptionConfigured();
  const form = new FormData();
  const file = new File([new Uint8Array(audio)], safeFilename(metadata.filename), { type: metadata.contentType });
  form.append('file', file);
  form.append('model', transcriptionModel());
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  form.append('timestamp_granularities[]', 'word');
  form.append('temperature', '0');
  if (metadata.language && /^[a-z]{2,3}$/i.test(metadata.language)) {
    form.append('language', metadata.language.toLowerCase());
  }
  const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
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
  try { unlinkSync(path); } catch { /* cleanup is best-effort */ }
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function assertTranscriptionConfigured(): void {
  if (!featureEnabled) throw new LyricsError(503, 'AI lyrics transcription is disabled by the server configuration.');
  if (!apiKey) throw new LyricsError(503, 'Server transcription is not configured. Set GROQ_API_KEY in the server environment.');
}

function transcriptionModel(): string {
  const model = process.env.GROQ_TRANSCRIPTION_MODEL?.trim() || 'whisper-large-v3';
  if (model !== 'whisper-large-v3' && model !== 'whisper-large-v3-turbo') {
    throw new LyricsError(500, 'GROQ_TRANSCRIPTION_MODEL must be whisper-large-v3 or whisper-large-v3-turbo.');
  }
  return model;
}

function assertAudioQuota(duration: number): void {
  const now = Date.now();
  const hourStart = now - 60 * 60 * 1000;
  const dayStart = now - 24 * 60 * 60 * 1000;
  const jobs = db.prepare(`
    SELECT metadata_json, attempts, created_at FROM lyrics_jobs
    WHERE created_at >= ?
  `).all(dayStart) as Array<{ metadata_json: string; attempts: number; created_at: number }>;
  const requestedSeconds = Number.isFinite(duration) && duration > 0 ? duration : maxHourlyAudioSeconds;
  let hourlySeconds = 0;
  let dailySeconds = 0;
  for (const job of jobs) {
    let jobDuration = 0;
    try {
      const metadata = JSON.parse(job.metadata_json) as UploadMetadata;
      jobDuration = Number.isFinite(metadata.duration) && metadata.duration > 0
        ? metadata.duration
        : maxHourlyAudioSeconds;
    } catch {
      jobDuration = maxHourlyAudioSeconds;
    }
    const accounted = jobDuration * Math.max(1, job.attempts);
    dailySeconds += accounted;
    if (job.created_at >= hourStart) hourlySeconds += accounted;
  }
  if (hourlySeconds + requestedSeconds > maxHourlyAudioSeconds) {
    throw new LyricsError(429, 'The hourly transcription audio limit has been reached. Try again later.');
  }
  if (dailySeconds + requestedSeconds > maxDailyAudioSeconds) {
    throw new LyricsError(429, 'The daily transcription audio limit has been reached. Try again tomorrow.');
  }
}

function isRetryable(error: unknown): boolean {
  if (error instanceof LyricsError) return error.status >= 500;
  if (!(error instanceof Error)) return true;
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

