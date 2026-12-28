import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after } from 'node:test';

const audioDirectory = resolve(tmpdir(), `songwrap-lyrics-test-${process.pid}`);
process.env.SONGWRAP_DB_PATH = ':memory:';
process.env.SONGWRAP_AUDIO_DIR = audioDirectory;
const { submitUploadTranscription, validateTranscript, getTranscriptionCapabilities } = await import('../src/modules/lyrics/lyrics.service.ts');
const { privateDb } = await import('../src/database/privateDb.ts');
const { findUniversalSongLyrics, saveUniversalSongLyrics, sha256Hex } = await import('../src/modules/lyrics/universal-lyrics.ts');
const { lookupAuthorizedLyrics } = await import('../src/modules/lyrics/lyrics-provider.ts');
const { sanitizeLocalModelName, listDownloadedWhisperModels } = await import('../src/modules/lyrics/local-whisper.ts');

after(() => {
  try { rmSync(audioDirectory, { recursive: true, force: true }); } catch { /* cleanup */ }
});

test('transcript validation keeps provider timestamps and rejects invalid segments', () => {
  const result = validateTranscript({
    language: 'en',
    segments: [
      { start: 1.25, end: 2.5, text: 'Keep these timings' },
      { start: -1, end: 0.5, text: 'Reject negative time' },
      { start: 8, end: 13, text: 'Reject beyond track duration' },
    ],
    words: [
      { word: ' Keep', start: 1.3, end: 1.6 },
      { word: ' these', start: 1.7, end: 2 },
      { word: ' timings', start: 2.1, end: 2.4 },
    ],
  }, 10);

  assert.equal(result.granularity, 'word');
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].start, 1.25);
  assert.equal(result.lines[0].end, 2.5);
  assert.deepEqual(result.lines[0].words?.map((word) => word.start), [1.3, 1.7, 2.1]);
});

test('upload transcription requires explicit consent and rejects provider tracks', async () => {
  await assert.rejects(
    submitUploadTranscription('local-track', {
      title: 'Test',
      artist: 'Artist',
      duration: 10,
      contentType: 'audio/mpeg',
      filename: 'test.mp3',
    }, Buffer.from([1]), false),
    (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
  );
  await assert.rejects(
    submitUploadTranscription('jamendo:track-1', {
      title: 'Test',
      artist: 'Artist',
      duration: 10,
      contentType: 'audio/mpeg',
      filename: 'test.mp3',
    }, Buffer.from([1]), true),
    (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
  );
});

test('local whisper accepts safe models, confines custom paths, and blocks injection', () => {
  assert.equal(sanitizeLocalModelName('small'), 'small');
  assert.equal(sanitizeLocalModelName('large-v3'), 'large-v3');
  // Arbitrary paths outside the Whisper model dirs are rejected (torch.load risk).
  assert.throws(() => sanitizeLocalModelName('C:\\models\\custom.pt'));
  assert.throws(() => sanitizeLocalModelName('..\\..\\Windows\\system32\\x.pt'));
  // A .pt inside the Whisper cache dir is allowed.
  const inside = join(homedir(), '.cache', 'whisper', 'custom-finetune.pt');
  assert.equal(sanitizeLocalModelName(inside), inside);
  assert.throws(() => sanitizeLocalModelName('--help'));
  assert.throws(() => sanitizeLocalModelName('not a model'));
  const caps = getTranscriptionCapabilities();
  assert.equal(typeof caps.mode, 'string');
  assert.ok(Array.isArray(listDownloadedWhisperModels()));
});

test('universal lyrics DB stores transcripts once and serves any user with zero repeat queries', async () => {
  const sampleAudio = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x99]);
  const audioSha256 = sha256Hex(sampleAudio);

  saveUniversalSongLyrics({
    audioSha256,
    artist: 'Eminem',
    title: 'Without Me',
    durationSec: 290,
    source: 'transcription',
    status: 'estimated',
    granularity: 'word',
    language: 'en',
    model: 'small',
    lines: [
      {
        start: 1.5,
        end: 3.8,
        text: 'Two trailer park girls go round the outside',
        words: [
          { text: 'Two', start: 1.5, end: 1.8 },
          { text: 'trailer', start: 1.8, end: 2.3 },
        ],
      },
    ],
  });

  // Any other user uploading a noisy filename or renamed copy gets an instant hit without Whisper or external APIs.
  const hitByMeta = findUniversalSongLyrics({
    artist: 'Unknown artist',
    title: 'Eminem_-_Withoute_me_(mp3.pm)',
    durationSec: 291,
  });
  assert.ok(hitByMeta);
  assert.equal(hitByMeta.source, 'transcription');
  assert.equal(hitByMeta.granularity, 'word');
  assert.equal(hitByMeta.lines[0]?.words?.length, 2);

  // Lookup endpoint resolves from universal DB without making any external network fetch.
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('Unexpected external provider call');
  };
  try {
    const lookupHit = await lookupAuthorizedLyrics({
      artist: 'Unknown artist',
      title: 'Eminem_-_Withoute_me_(mp3.pm)',
      duration: 291,
    }, async () => null);
    assert.equal(fetchCalls, 0);
    assert.equal(lookupHit?.source, 'transcription');
    assert.equal(lookupHit?.lines?.[0]?.text, 'Two trailer park girls go round the outside');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Submitting upload transcription for another user with the same audio reuses cached universal lyrics immediately.
  if (getTranscriptionCapabilities().enabled) {
    privateDb.prepare(`
      INSERT OR IGNORE INTO users(id, phone, phone_normalized, pin_hash, created_at, updated_at)
      VALUES ('user-b', '+15550009999', '+15550009999', 'test-hash', 1, 1)
    `).run();
    const cachedJob = await submitUploadTranscription('user-b-copy', {
      title: 'Renamed Track',
      artist: 'Someone Else',
      duration: 290,
      contentType: 'audio/mpeg',
      filename: 'renamed.mp3',
    }, sampleAudio, true, 'user-b');
    assert.equal('cached' in cachedJob && cachedJob.cached, true);
  }
});
