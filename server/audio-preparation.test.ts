import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadLicensedAudio, inspectAudio } from './audio-preparation.ts';

test('audio inspection recognizes supported containers from their signatures', () => {
  assert.deepEqual(inspectAudio(Buffer.from('ID3\x04\x00\x00\x00\x00')), {
    contentType: 'audio/mpeg',
    extension: '.mp3',
  });
  assert.deepEqual(inspectAudio(Buffer.from('fLaC0000')), {
    contentType: 'audio/flac',
    extension: '.flac',
  });
  assert.equal(inspectAudio(Buffer.from('not audio')), null);
});

test('catalog audio download is restricted to the verified provider domain and audio content', async () => {
  const originalFetch = globalThis.fetch;
  const payload = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);
  globalThis.fetch = async (_input, init) => {
    assert.equal(init?.redirect, 'manual');
    return new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } });
  };
  try {
    const prepared = await downloadLicensedAudio(
      'jamendo',
      'https://storage.jamendo.com/track.mp3',
      1024,
      'Permitted track',
    );
    assert.equal(prepared.contentType, 'audio/mpeg');
    assert.equal(prepared.filename, 'Permitted_track.mp3');
    assert.deepEqual(prepared.audio, Buffer.from(payload));
    await assert.rejects(
      downloadLicensedAudio('jamendo', 'https://example.com/track.mp3', 1024, 'Track'),
      /outside the approved provider domain/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
