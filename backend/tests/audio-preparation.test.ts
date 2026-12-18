import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadLicensedAudio, inspectAudio } from '../src/modules/lyrics/audio-preparation.ts';
import { inspectRasterImage, safeStoragePath } from '../src/security/uploadValidation.ts';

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

test('raster image validation accepts PNG/JPEG and rejects SVG scripts', () => {
  assert.deepEqual(
    inspectRasterImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])),
    { contentType: 'image/png', extension: '.png' },
  );
  assert.equal(inspectRasterImage(Buffer.from('<svg onload="alert(1)"></svg>')), null);
});

test('safeStoragePath blocks directory traversal', () => {
  assert.throws(() => safeStoragePath('/tmp/storage', '..', 'etc', 'passwd'));
  assert.throws(() => safeStoragePath('/tmp/storage', 'private', '..'));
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
    await assert.rejects(
      downloadLicensedAudio('jamendo', 'https://127.0.0.1/track.mp3', 1024, 'Track'),
      /blocked local or private host/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
