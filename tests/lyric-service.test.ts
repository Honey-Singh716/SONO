import assert from 'node:assert/strict';
import test from 'node:test';
import type { LyricLine, Track } from '../src/types.ts';
import {
  lyricsIdentity,
  requestTrackLyrics,
  validateTimedLyrics,
  waitForLyrics,
} from '../src/lyric/service.ts';

function track(providerTrackId: string, patch: Partial<Track> = {}): Track {
  return {
    id: `jamendo:${providerTrackId}`,
    title: 'Quiet Morning',
    artist: 'Example Artist',
    src: 'https://audio.example/track.mp3',
    artwork: '',
    duration: 120,
    provider: 'jamendo',
    providerTrackId,
    source: 'library',
    ...patch,
  };
}

test('lyrics identity uses provider and provider track ID', () => {
  const first = track('track-1', { id: 'temporary-1' });
  const second = track('track-1', { id: 'temporary-2' });
  assert.equal(lyricsIdentity(first), 'jamendo:track-1');
  assert.equal(lyricsIdentity(first), lyricsIdentity(second));
});

test('timed lyric validation rejects invalid line and word timestamps', () => {
  const good: LyricLine = {
    start: 1,
    end: 3,
    text: 'Timed words',
    words: [
      { text: 'Timed', start: 1, end: 2 },
      { text: ' words', start: 2, end: 3 },
    ],
  };
  const invalidWord: LyricLine = {
    ...good,
    words: [{ text: 'Wrong', start: 4, end: 5 }],
  };
  assert.deepEqual(validateTimedLyrics([good], 10), [good]);
  assert.deepEqual(validateTimedLyrics([invalidWord], 10), []);
  assert.deepEqual(validateTimedLyrics([{ ...good, start: -1 }], 10), []);
});

test('concurrent exact-track lookups share a request and return real timestamps', async () => {
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async (input) => {
    if (String(input).startsWith('/api/lyrics/') && !String(input).startsWith('/api/lyrics/lookup')) {
      return new Response(JSON.stringify({ job: null, lyrics: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    providerCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return new Response(JSON.stringify({
      hit: {
        plainText: 'A quiet morning',
        syncedLrc: '[00:00.00]A quiet morning',
        language: 'en',
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const selected = track('deduplicated-1');
    const [first, second] = await Promise.all([
      requestTrackLyrics(selected),
      requestTrackLyrics(selected),
    ]);
    assert.equal(providerCalls, 1);
    assert.equal(first?.meta.status, 'ready');
    assert.equal(first?.lines[0].start, 0);
    assert.deepEqual(first, second);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('provider tracks load their persisted server transcript before another provider lookup', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      job: null,
      lyrics: {
        trackId: 'jamendo:cached-transcript-1',
        source: 'transcription',
        status: 'estimated',
        granularity: 'word',
        language: 'en',
        confidence: null,
        lines: [{ start: 5, end: 7, text: 'Cached words' }],
        updatedAt: Date.now(),
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const result = await requestTrackLyrics(track('cached-transcript-1'));
    assert.equal(calls, 1);
    assert.equal(result?.meta.source, 'transcription');
    assert.equal(result?.lines[0].start, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('lyrics lookup returns unavailable when the provider finds no exact match', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    return new Response(JSON.stringify({ hit: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const result = await requestTrackLyrics(track('wrong-version-1'));
    assert.equal(result, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('lyrics preparation wait returns timeout without cancelling lookup', async () => {
  const request = new Promise<null>((resolve) => setTimeout(() => resolve(null), 20));
  assert.deepEqual(await waitForLyrics(request, 1), { kind: 'timeout' });
  assert.deepEqual(await waitForLyrics(Promise.resolve(null), 100), { kind: 'unavailable' });
});
