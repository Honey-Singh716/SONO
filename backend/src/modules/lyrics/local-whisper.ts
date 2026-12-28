import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../config/env.ts';

const SCRIPT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'local_whisper.py');

export interface LocalWhisperResult {
  language?: string;
  segments?: Array<{ start: number; end: number; text: string }>;
  words?: Array<{ word: string; start: number; end: number }>;
}

let cachedAvailability: { python: string; ok: boolean } | null = null;

export function isLocalWhisperAvailable(): boolean {
  const python = config.localWhisperPython;
  if (!python || !existsSync(python) || !existsSync(SCRIPT_PATH)) {
    return false;
  }
  if (cachedAvailability?.ok && cachedAvailability.python === python) {
    return true;
  }
  try {
    execFileSync(python, ['-c', "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('whisper') else 1)"], {
      stdio: 'ignore',
      timeout: 10_000,
      windowsHide: true,
    });
    cachedAvailability = { python, ok: true };
    return true;
  } catch {
    return false;
  }
}

export function listDownloadedWhisperModels(): string[] {
  const dirs = [
    config.localWhisperModelsDir,
    resolve(homedir(), '.cache', 'whisper'),
  ].filter(Boolean);

  const models = new Set<string>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith('.pt')) {
          models.add(entry.slice(0, -3));
        }
      }
    } catch {
      // Ignore unreadable cache dirs
    }
  }
  return [...models].sort();
}

const SAFE_MODEL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

function whisperModelRoots(): string[] {
  return [
    config.localWhisperModelsDir,
    resolve(homedir(), '.cache', 'whisper'),
  ].filter(Boolean).map((dir) => resolve(dir));
}

export function sanitizeLocalModelName(rawModel: string | undefined): string {
  const model = (rawModel ?? '').trim() || config.localWhisperModel || 'small';
  if (model.startsWith('-') || model.length > 200 || /[\r\n\0]/.test(model)) {
    throw new Error('Invalid local Whisper model specification.');
  }
  // Bare model names ("small", "large-v3") are safe — whisper resolves them
  // against its own registry/cache. Anything path-like is only allowed when
  // it resolves inside a Whisper model directory, because load_model() will
  // torch.load() arbitrary paths (pickle deserialization risk).
  if (SAFE_MODEL_NAME.test(model)) return model;
  const resolved = resolve(model);
  const inside = whisperModelRoots().some(
    (root) => resolved === root || resolved.startsWith(root + sep),
  );
  if (inside && resolved.toLowerCase().endsWith('.pt')) return resolved;
  throw new Error('Invalid local Whisper model specification.');
}

export function runLocalWhisper(
  audioPath: string,
  options: { model?: string; language?: string | null; onProgress?: (percent: number, stage?: string) => void },
): Promise<LocalWhisperResult> {
  if (!isLocalWhisperAvailable()) {
    throw new Error('Local Whisper environment is not available.');
  }
  const model = sanitizeLocalModelName(options.model);
  const language = options.language && /^[a-z]{2,3}$/i.test(options.language)
    ? options.language.toLowerCase()
    : '';
  return runOnPersistentWorker({
    audioPath,
    model,
    language,
    device: config.localWhisperDevice,
    modelsDir: config.localWhisperModelsDir || '',
  }, options.onProgress);
}

interface PendingWorkerJob {
  id: string;
  resolve: (res: LocalWhisperResult) => void;
  reject: (err: Error) => void;
  onProgress?: (percent: number, stage?: string) => void;
  timeout: ReturnType<typeof setTimeout>;
}

let workerProcess: ChildProcessWithoutNullStreams | null = null;
let workerQueue: Promise<unknown> = Promise.resolve();
let activeWorkerJob: PendingWorkerJob | null = null;
let workerStdoutBuf = '';
let workerStderrBuf = '';
let workerIdleTimer: ReturnType<typeof setTimeout> | null = null;

function shutdownIdleWorker(): void {
  if (workerIdleTimer) {
    clearTimeout(workerIdleTimer);
    workerIdleTimer = null;
  }
  if (workerProcess && !activeWorkerJob) {
    try { workerProcess.stdin.end(); } catch { /* ignore */ }
    try { workerProcess.kill(); } catch { /* ignore */ }
    workerProcess = null;
  }
}

function bumpIdleTimer(): void {
  if (workerIdleTimer) clearTimeout(workerIdleTimer);
  workerIdleTimer = setTimeout(shutdownIdleWorker, 10 * 60 * 1000);
  workerIdleTimer.unref?.();
}

function ensureWorkerProcess(): ChildProcessWithoutNullStreams {
  if (workerProcess && !workerProcess.killed && workerProcess.exitCode === null) {
    return workerProcess;
  }
  workerStdoutBuf = '';
  workerStderrBuf = '';
  const child = spawn(config.localWhisperPython, [SCRIPT_PATH, '--worker'], {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.unref();

  child.stdout.on('data', (chunk: Buffer) => {
    workerStdoutBuf += chunk.toString('utf8');
    let nl: number;
    while ((nl = workerStdoutBuf.indexOf('\n')) >= 0) {
      const line = workerStdoutBuf.slice(0, nl).trim();
      workerStdoutBuf = workerStdoutBuf.slice(nl + 1);
      if (!line || !activeWorkerJob) continue;
      try {
        const msg = JSON.parse(line) as { id?: string; ok?: boolean; result?: LocalWhisperResult; error?: string };
        if (msg.id && msg.id !== activeWorkerJob.id) continue;
        const job = activeWorkerJob;
        activeWorkerJob = null;
        clearTimeout(job.timeout);
        bumpIdleTimer();
        if (msg.ok && msg.result) job.resolve(msg.result);
        else job.reject(new Error(msg.error || 'Local Whisper transcription failed.'));
      } catch {
        // Ignore non-JSON stdout noise
      }
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    workerStderrBuf += chunk.toString('utf8');
    let nl: number;
    while ((nl = workerStderrBuf.indexOf('\n')) >= 0) {
      const line = workerStderrBuf.slice(0, nl).trim();
      workerStderrBuf = workerStderrBuf.slice(nl + 1);
      if (!line || !activeWorkerJob) continue;
      try {
        const msg = JSON.parse(line) as { type?: string; percent?: number; stage?: string; error?: string };
        if (msg.type === 'progress' && typeof msg.percent === 'number') {
          activeWorkerJob.onProgress?.(msg.percent, msg.stage);
        }
      } catch {
        // Ignore tqdm/stderr text lines
      }
    }
  });

  child.on('close', (code) => {
    if (workerProcess === child) workerProcess = null;
    if (activeWorkerJob) {
      const job = activeWorkerJob;
      activeWorkerJob = null;
      clearTimeout(job.timeout);
      job.reject(new Error(`Local Whisper worker exited unexpectedly (code ${code ?? 'null'}).`));
    }
  });

  child.on('error', (error) => {
    if (workerProcess === child) workerProcess = null;
    if (activeWorkerJob) {
      const job = activeWorkerJob;
      activeWorkerJob = null;
      clearTimeout(job.timeout);
      job.reject(new Error(`Failed to start local Whisper: ${error.message}`));
    }
  });

  workerProcess = child;
  return child;
}

function runOnPersistentWorker(
  payload: { audioPath: string; model: string; language: string; device: string; modelsDir: string },
  onProgress?: (percent: number, stage?: string) => void,
): Promise<LocalWhisperResult> {
  const run = workerQueue.then(() => new Promise<LocalWhisperResult>((resolvePromise, rejectPromise) => {
    if (workerIdleTimer) {
      clearTimeout(workerIdleTimer);
      workerIdleTimer = null;
    }
    const id = randomUUID();
    const child = ensureWorkerProcess();
    const timeout = setTimeout(() => {
      if (activeWorkerJob?.id === id) {
        activeWorkerJob = null;
      }
      try { child.kill(); } catch { /* ignore */ }
      if (workerProcess === child) workerProcess = null;
      rejectPromise(new Error('Local Whisper transcription timed out.'));
    }, 10 * 60 * 1000);

    activeWorkerJob = { id, resolve: resolvePromise, reject: rejectPromise, onProgress, timeout };
    try {
      child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    } catch (error) {
      activeWorkerJob = null;
      clearTimeout(timeout);
      rejectPromise(error instanceof Error ? error : new Error('Failed to write to Whisper worker.'));
    }
  }));
  workerQueue = run.catch(() => { /* continue queue after failure */ });
  return run;
}
