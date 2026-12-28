import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { after } from 'node:test';
import type { CatalogProvider } from '../src/modules/catalog/catalog.types.ts';
import type { CatalogTrack, ProviderAlbum, ProviderArtist, ProviderName } from '../../shared/types/index.ts';

const testDir = resolve(tmpdir(), `songwrap-sec-test-${process.pid}`);
process.env.SONGWRAP_DB_PATH = ':memory:';
process.env.SONGWRAP_STORAGE_DIR = resolve(testDir, 'storage');
process.env.SONGWRAP_AUDIO_DIR = resolve(testDir, 'audio');

const { createAppHandler } = await import('../src/app.ts');
const { CatalogService } = await import('../src/modules/catalog/catalog.service.ts');
const { resetRateLimitsForTest } = await import('../src/middleware/rateLimit.ts');
const { assertSafeExternalTarget, isPrivateIpAddress } = await import('../src/security/ssrf.ts');

class StubCatalogProvider implements CatalogProvider {
  readonly configured = true;
  readonly name: ProviderName;
  searchCalls = 0;

  constructor(name: ProviderName) {
    this.name = name;
  }

  async searchTracks(query: string): Promise<CatalogTrack[]> {
    this.searchCalls += 1;
    if (this.name !== 'openverse') return [];
    return [{
      id: 'openverse:shared-track-1',
      provider: 'openverse',
      providerTrackId: 'shared-track-1',
      providerArtistId: 'artist-1',
      providerAlbumId: 'album-1',
      title: `Shared ${query}`,
      artist: 'Universal Artist',
      artistImage: null,
      album: 'Universal Album',
      artwork: null,
      duration: 180,
      releaseDate: null,
      genres: ['Electronic'],
      moods: [],
      tags: [],
      popularity: null,
      language: 'en',
      sourceUrl: 'https://openverse.org/audio/shared-track-1',
      license: 'cc0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      musicBrainzReleaseId: null,
      audioUrl: 'https://cdn.example.org/shared.mp3',
      streamable: true,
      explicit: false,
      lyrics: null,
    }];
  }

  async trendingTracks(): Promise<CatalogTrack[]> { return []; }
  async getTrack(): Promise<CatalogTrack | null> { return null; }
  async getArtist(): Promise<ProviderArtist | null> { return null; }
  async getAlbum(): Promise<ProviderAlbum | null> { return null; }
  async getArtistTracks(): Promise<CatalogTrack[]> { return []; }
  async getAlbumTracks(): Promise<CatalogTrack[]> { return []; }
  async getStreamUrl(): Promise<string | null> { return null; }
}

const openverseStub = new StubCatalogProvider('openverse');
const catalog = new CatalogService({
  openverse: openverseStub,
  archive: new StubCatalogProvider('archive'),
  audius: new StubCatalogProvider('audius'),
  jamendo: new StubCatalogProvider('jamendo'),
});

const server = createServer((req, res) => void createAppHandler(catalog)(req, res));
await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
const baseUrl = `http://127.0.0.1:${address.port}`;

after(() => {
  server.close();
  try { rmSync(testDir, { recursive: true, force: true }); } catch { /* cleanup */ }
});

interface ClientSession {
  cookie: string;
  csrf: string;
  userId: string;
}

async function registerClient(phone: string, pin: string): Promise<ClientSession> {
  const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, pin }),
  });
  assert.equal(res.status, 201);
  const setCookie = res.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const cookie = setCookie.split(';')[0];
  const body = await res.json() as { authenticated: boolean; csrfToken: string; user: { id: string } };
  assert.equal(body.authenticated, true);
  assert.ok(body.csrfToken);
  return { cookie, csrf: body.csrfToken, userId: body.user.id };
}

test('SSRF guards block private IPs, metadata endpoints, and non-HTTPS URLs', async () => {
  assert.equal(isPrivateIpAddress('127.0.0.1'), true);
  assert.equal(isPrivateIpAddress('10.0.0.5'), true);
  assert.equal(isPrivateIpAddress('169.254.169.254'), true);
  assert.equal(isPrivateIpAddress('192.168.1.1'), true);
  assert.equal(isPrivateIpAddress('::1'), true);
  assert.equal(isPrivateIpAddress('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateIpAddress('8.8.8.8'), false);

  await assert.rejects(assertSafeExternalTarget('http://archive.org/song.mp3', ['archive.org']));
  await assert.rejects(assertSafeExternalTarget('https://user:pass@archive.org/song.mp3', ['archive.org']));
  await assert.rejects(assertSafeExternalTarget('https://169.254.169.254/latest/meta-data'));
  await assert.rejects(assertSafeExternalTarget('https://localhost/song.mp3'));
});

test('unauthenticated private access, CSRF bypass, and brute-force PIN attempts are blocked', async () => {
  resetRateLimitsForTest();

  // Unauthenticated private access fails with 401
  const unauthState = await fetch(`${baseUrl}/api/v1/me/state`);
  assert.equal(unauthState.status, 401);

  const user = await registerClient('+15550001111', '1234');

  // Mutation without CSRF token is rejected with 403
  const noCsrf = await fetch(`${baseUrl}/api/v1/playlists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie },
    body: JSON.stringify({ name: 'Hijacked' }),
  });
  assert.equal(noCsrf.status, 403);

  // Brute force lockout after 5 wrong PINs
  for (let i = 0; i < 5; i += 1) {
    const attempt = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+15550001111', pin: '9999' }),
    });
    assert.equal(attempt.status, i < 4 ? 401 : 429);
  }

  // Even the valid PIN is locked out temporarily
  const locked = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+15550001111', pin: '1234' }),
  });
  assert.equal(locked.status, 429);
});

test('universal catalog fetch-once and strict private database isolation between User A and User B', async () => {
  resetRateLimitsForTest();
  const userA = await registerClient('+15550002222', '2468');
  const userB = await registerClient('+15550003333', '1357');

  // 1. User A discovers a previously unknown song -> fetched once and stored in universal DB
  const searchA = await fetch(`${baseUrl}/api/v1/catalog/search?q=horizon`, {
    headers: { Cookie: userA.cookie },
  });
  assert.equal(searchA.status, 200);
  const pageA = await searchA.json() as { items: CatalogTrack[] };
  assert.equal(pageA.items.length, 1);
  assert.equal(openverseStub.searchCalls, 1);

  // 2. User B searches the same song -> served from universal DB cache with zero extra provider calls
  const searchB = await fetch(`${baseUrl}/api/v1/catalog/search?q=horizon`, {
    headers: { Cookie: userB.cookie },
  });
  assert.equal(searchB.status, 200);
  const pageB = await searchB.json() as { items: CatalogTrack[] };
  assert.equal(pageB.items[0].id, 'openverse:shared-track-1');
  assert.equal(openverseStub.searchCalls, 1);

  // 3. User A likes the shared song -> User B's liked tracks remain unaffected
  const likeA = await fetch(`${baseUrl}/api/v1/me/liked-tracks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userA.cookie, 'X-CSRF-Token': userA.csrf },
    body: JSON.stringify({ trackId: 'openverse:shared-track-1', liked: true }),
  });
  assert.equal(likeA.status, 200);
  const likedB = await (await fetch(`${baseUrl}/api/v1/me/liked-tracks`, {
    headers: { Cookie: userB.cookie },
  })).json() as { trackIds: string[] };
  assert.deepEqual(likedB.trackIds, []);

  // 4. Malicious non-audio upload is rejected
  const badUpload = await fetch(`${baseUrl}/api/v1/uploads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/mpeg',
      'X-CSRF-Token': userA.csrf,
      'X-Upload-Meta': encodeURIComponent(JSON.stringify({ title: 'Evil', artist: 'Mal' })),
      Cookie: userA.cookie,
    },
    body: Buffer.from('<script>alert(1)</script>'),
  });
  assert.equal(badUpload.status, 415);

  // 5. User A uploads a valid private MP3 -> User B cannot access, modify, delete, or add it to playlists
  const validMp3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
  const uploadA = await fetch(`${baseUrl}/api/v1/uploads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/mpeg',
      'X-CSRF-Token': userA.csrf,
      'X-Upload-Meta': encodeURIComponent(JSON.stringify({ title: 'Private Demo', artist: 'User A' })),
      Cookie: userA.cookie,
    },
    body: validMp3,
  });
  assert.equal(uploadA.status, 201);
  const { track: privateTrack } = await uploadA.json() as { track: { id: string } };

  // User A can stream their own upload
  const streamA = await fetch(`${baseUrl}/api/v1/uploads/${privateTrack.id}/audio`, {
    headers: { Cookie: userA.cookie },
  });
  assert.equal(streamA.status, 200);

  // User B is blocked from User A's upload stream, update, and delete
  const streamB = await fetch(`${baseUrl}/api/v1/uploads/${privateTrack.id}/audio`, {
    headers: { Cookie: userB.cookie },
  });
  assert.equal(streamB.status, 404);

  const patchB = await fetch(`${baseUrl}/api/v1/uploads/${privateTrack.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: userB.cookie, 'X-CSRF-Token': userB.csrf },
    body: JSON.stringify({ title: 'Stolen' }),
  });
  assert.equal(patchB.status, 404);

  // User B cannot attach User A's private track ID into User B's playlist
  const playlistBRes = await fetch(`${baseUrl}/api/v1/playlists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userB.cookie, 'X-CSRF-Token': userB.csrf },
    body: JSON.stringify({ name: 'B Mix', trackIds: ['openverse:shared-track-1', privateTrack.id] }),
  });
  assert.equal(playlistBRes.status, 201);
  const { playlist: playlistB } = await playlistBRes.json() as { playlist: { id: string; trackIds: string[] } };
  assert.deepEqual(playlistB.trackIds, ['openverse:shared-track-1']);

  // User A cannot delete User B's playlist
  const delBByA = await fetch(`${baseUrl}/api/v1/playlists/${playlistB.id}`, {
    method: 'DELETE',
    headers: { Cookie: userA.cookie, 'X-CSRF-Token': userA.csrf },
  });
  assert.equal(delBByA.status, 404);
});

test('Hardening: JSON depth/prototype guards, lyrics validation, security headers, and check-phone rate limit', async () => {
  resetRateLimitsForTest();

  // 1. Baseline security headers on health endpoint
  const health = await fetch(`${baseUrl}/api/v1/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  assert.equal(health.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");

  // Register & sign in a user
  const user = await registerClient('+14155550199', '2580');

  // 2. Deeply nested JSON (exceeds MAX_JSON_NESTING_DEPTH = 32) is rejected before V8 JSON.parse unwind
  const deepJson = `${'{"a":'.repeat(45)}1${'}'.repeat(45)}`;
  const deepRes = await fetch(`${baseUrl}/api/v1/playlists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrf },
    body: deepJson,
  });
  assert.equal(deepRes.status, 400);

  // 3. Prototype-pollution keys (__proto__) are rejected in JSON body and X-Upload-Meta
  const protoBodyRes = await fetch(`${baseUrl}/api/v1/playlists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrf },
    body: '{"name":"Test","__proto__":{"polluted":true}}',
  });
  assert.equal(protoBodyRes.status, 400);

  const validMp3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
  const protoMetaRes = await fetch(`${baseUrl}/api/v1/uploads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/mpeg',
      Cookie: user.cookie,
      'X-CSRF-Token': user.csrf,
      'X-Upload-Meta': encodeURIComponent('{"title":"Track","__proto__":{"admin":true}}'),
    },
    body: validMp3,
  });
  assert.equal(protoMetaRes.status, 400);

  // 4. Lyrics PUT input validation rejects malformed timestamps/lines and accepts valid ones
  const badLyricsRes = await fetch(`${baseUrl}/api/v1/lyrics/openverse:shared-track-1`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrf },
    body: JSON.stringify({
      source: 'manual',
      lines: [{ start: 10, end: 2, text: 'inverted times' }],
    }),
  });
  assert.equal(badLyricsRes.status, 400);

  const goodLyricsRes = await fetch(`${baseUrl}/api/v1/lyrics/openverse:shared-track-1`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrf },
    body: JSON.stringify({
      source: 'manual',
      status: 'ready',
      lines: [{ start: 1, end: 3.5, text: 'Verified lyric line' }],
    }),
  });
  assert.equal(goodLyricsRes.status, 200);

  // 5. /auth/check-phone enforces strict 15/min auth rate limit bucket (1 registration + 14 check-phone = 15 allowed, 15th check-phone -> 429)
  let limitedStatus = 0;
  for (let i = 0; i < 16; i += 1) {
    const checkRes = await fetch(`${baseUrl}/api/v1/auth/check-phone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+14155550199' }),
    });
    if (checkRes.status === 429) {
      limitedStatus = 429;
      break;
    }
  }
  assert.equal(limitedStatus, 429);
  resetRateLimitsForTest();
});

test('Playback: CORP cross-origin, upload playback resolver, HEAD and Range streaming work reliably', async () => {
  resetRateLimitsForTest();
  const owner = await registerClient('+14155550177', '1357');
  const other = await registerClient('+14155550178', '2468');

  const sampleMp3 = Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]),
    Buffer.alloc(256, 0xaa),
  ]);
  const uploadRes = await fetch(`${baseUrl}/api/v1/uploads`, {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/mpeg',
      Cookie: owner.cookie,
      'X-CSRF-Token': owner.csrf,
      'X-Upload-Meta': encodeURIComponent(JSON.stringify({ title: 'Playable Track', artist: 'Artist' })),
    },
    body: sampleMp3,
  });
  assert.equal(uploadRes.status, 201);
  const { track } = await uploadRes.json() as { track: { id: string } };

  // 1. Cross-Origin-Resource-Policy allows cross-site media playback (Vercel -> Render)
  assert.equal(uploadRes.headers.get('cross-origin-resource-policy'), 'cross-origin');

  // 2. Owner can resolve playback target and another user is blocked with 404
  const playbackOwner = await fetch(`${baseUrl}/api/v1/uploads/${track.id}/playback`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(playbackOwner.status, 200);
  const playbackBody = await playbackOwner.json() as { url: string; direct: boolean };
  assert.equal(playbackBody.direct, false);
  assert.equal(playbackBody.url, `/api/v1/uploads/${track.id}/audio`);

  const playbackOther = await fetch(`${baseUrl}/api/v1/uploads/${track.id}/playback`, {
    headers: { Cookie: other.cookie },
  });
  assert.equal(playbackOther.status, 404);

  // 3. HEAD and Range byte requests return valid headers and slice
  const headRes = await fetch(`${baseUrl}/api/v1/uploads/${track.id}/audio`, {
    method: 'HEAD',
    headers: { Cookie: owner.cookie },
  });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(headRes.headers.get('content-type'), 'audio/mpeg');
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  const rangeRes = await fetch(`${baseUrl}/api/v1/uploads/${track.id}/audio`, {
    headers: { Cookie: owner.cookie, Range: 'bytes=0-63' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-range'), `bytes 0-63/${sampleMp3.length}`);
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 64);
});
