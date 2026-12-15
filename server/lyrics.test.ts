import assert from 'node:assert/strict';
import { rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { after } from 'node:test';

const audioDirectory = resolve(tmpdir(), `songwrap-lyrics-test-${process.pid}`);
process.env.SONGWRAP_DB_PATH = ':memory:';
process.env.SONGWRAP_AUDIO_DIR = audioDirectory;
const { submitUploadTranscription, validateTranscript } = await import('./lyrics.ts');

after(() => {
  try { rmdirSync(audioDirectory); } catch { /* the test directory is empty */ }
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

test('upload transcription requires explicit consent and rejects provider tracks', () => {
  assert.throws(
    () => submitUploadTranscription('local-track', {
      title: 'Test',
      artist: 'Artist',
      duration: 10,
      contentType: 'audio/mpeg',
      filename: 'test.mp3',
    }, Buffer.from([1]), false),
    (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
  );
  assert.throws(
    () => submitUploadTranscription('jamendo:track-1', {
      title: 'Test',
      artist: 'Artist',
      duration: 10,
      contentType: 'audio/mpeg',
      filename: 'test.mp3',
    }, Buffer.from([1]), true),
    (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
  );
});
