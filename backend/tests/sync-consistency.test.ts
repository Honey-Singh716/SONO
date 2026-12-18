import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { after } from 'node:test';

const testDir = resolve(tmpdir(), `songwrap-sync-test-${process.pid}`);
process.env.SONGWRAP_DB_PATH = ':memory:';
process.env.SONGWRAP_STORAGE_DIR = resolve(testDir, 'storage');
process.env.SONGWRAP_AUDIO_DIR = resolve(testDir, 'audio');
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const { createPrivateUpload, listUserPrivateTracks, getUserPrivateTrackRow, streamPrivateTrackAudio } =
  await import('../src/modules/uploads/uploads.service.ts');
const { createUserPlaylist, listUserPlaylists, reorderPlaylistByIds, updateUserPlaylist, addTracksToPlaylist } =
  await import('../src/modules/playlists/playlists.service.ts');
const { setTrackLiked, listLikedTrackIds } = await import('../src/modules/library/library.service.ts');
const { migrateLocalBrowserState, updateUserPreferences, getUserStateBundle } =
  await import('../src/modules/users/users.service.ts');
const { store } = await import('../src/database/userStore.ts');
const { privateDb } = await import('../src/database/privateDb.ts');
const { ApiError } = await import('../src/utils/http.ts');

after(() => {
  try { rmSync(testDir, { recursive: true, force: true }); } catch { /* cleanup */ }
});

const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
const userA = { id: 'sync-user-a', phone: '+19990000001', displayName: 'A', createdAt: 1 };
const userB = { id: 'sync-user-b', phone: '+19990000002', displayName: 'B', createdAt: 1 };

const seedUser = privateDb.prepare(`
  INSERT OR IGNORE INTO users(id, phone, phone_normalized, pin_hash, created_at, updated_at)
  VALUES (?, ?, ?, 'test-hash', 1, 1)
`);
seedUser.run(userA.id, userA.phone, userA.phone);
seedUser.run(userB.id, userB.phone, userB.phone);

const TRACK_A = 'dddd0001-0000-4000-8000-000000000001';
const TRACK_B = 'dddd0002-0000-4000-8000-000000000002';
const PLAYLIST = 'eeee0001-0000-4000-8000-000000000001';

test('account isolation: tracks, storage reads, playlists, and likes stay private', async () => {
  const uploaded = await createPrivateUpload(userA.id, {
    id: TRACK_A,
    title: 'Laptop Song',
    artist: 'A',
    genre: 'Ambient',
    duration: 42,
  }, MP3);
  assert.equal(uploaded.id, TRACK_A);
  assert.equal(uploaded.genre, 'Ambient');
  assert.equal(uploaded.source, 'upload');

  assert.equal((await listUserPrivateTracks(userB.id)).length, 0);
  assert.equal(await getUserPrivateTrackRow(userB.id, TRACK_A), null);
  await assert.rejects(
    () => streamPrivateTrackAudio(userB.id, TRACK_A, undefined, fakeResponse()),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );

  await setTrackLiked(userA.id, 'jamendo:catalog-1', true);
  await setTrackLiked(userA.id, TRACK_A, true);
  assert.deepEqual(await listLikedTrackIds(userB.id), []);
  await setTrackLiked(userB.id, 'jamendo:catalog-1', true);
  assert.equal((await listLikedTrackIds(userA.id)).includes('jamendo:catalog-1'), true);
  assert.equal((await listLikedTrackIds(userB.id)).includes(TRACK_A), false);

  const playlist = await createUserPlaylist(userA.id, {
    id: PLAYLIST,
    name: 'Night',
    trackIds: [TRACK_A, 'jamendo:catalog-1'],
  });
  assert.deepEqual(playlist.trackIds, [TRACK_A, 'jamendo:catalog-1']);
  assert.equal((await listUserPlaylists(userB.id)).length, 0);
  await assert.rejects(
    () => updateUserPlaylist(userB.id, PLAYLIST, { name: 'Stolen' }),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );
  await assert.rejects(
    () => addTracksToPlaylist(userB.id, PLAYLIST, ['jamendo:catalog-9']),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );
});

test('same account on a second read sees the upload, and a retry does not duplicate it', async () => {
  await createPrivateUpload(userA.id, { id: TRACK_B, title: 'Second', artist: 'A' }, MP3);
  const first = await getUserStateBundle(userA);
  const second = await getUserStateBundle(userA);
  assert.deepEqual(second.tracks.map((track) => track.id).sort(), first.tracks.map((track) => track.id).sort());

  const again = await createPrivateUpload(userA.id, { id: TRACK_A, title: 'Laptop Song', artist: 'A' }, MP3);
  assert.equal(again.id, TRACK_A);
  assert.equal((await listUserPrivateTracks(userA.id)).filter((track) => track.id === TRACK_A).length, 1);
});

test('interrupted upload can resume from the stored object without a second row', async () => {
  const row = await getUserPrivateTrackRow(userA.id, TRACK_A);
  assert.ok(row?.audio_storage_key);
  const audioPath = resolve(process.env.SONGWRAP_STORAGE_DIR!, ...row.audio_storage_key.split('/'));
  assert.equal(existsSync(audioPath), true);
  privateDb.prepare('DELETE FROM private_tracks WHERE id = ? AND user_id = ?').run(TRACK_A, userA.id);
  assert.equal(await getUserPrivateTrackRow(userA.id, TRACK_A), null);
  assert.equal(existsSync(audioPath), true);

  const resumed = await createPrivateUpload(userA.id, { id: TRACK_A, title: 'Laptop Song', artist: 'A' }, MP3);
  assert.equal(resumed.id, TRACK_A);
  assert.equal((await listUserPrivateTracks(userA.id)).filter((track) => track.id === TRACK_A).length, 1);
  assert.equal(existsSync(audioPath), true);
});

test('playlist order changed on one session is what the next read returns', async () => {
  const before = (await listUserPlaylists(userA.id)).find((playlist) => playlist.id === PLAYLIST)!;
  const reordered = await reorderPlaylistByIds(userA.id, PLAYLIST, [...before.trackIds].reverse(), before.updatedAt);
  const fetched = (await listUserPlaylists(userA.id)).find((playlist) => playlist.id === PLAYLIST)!;
  assert.deepEqual(fetched.trackIds, reordered.trackIds);
  assert.notDeepEqual(fetched.trackIds, before.trackIds);
  await assert.rejects(
    () => reorderPlaylistByIds(userA.id, PLAYLIST, before.trackIds, before.updatedAt),
    (error: unknown) => error instanceof ApiError && error.status === 409,
  );
});

test('repeating migration does not duplicate likes or overwrite newer preferences', async () => {
  await updateUserPreferences(userA.id, { settings: { volume: 0.2, shuffle: true } });
  await migrateLocalBrowserState(userA.id, {
    settings: { volume: 1, shuffle: false },
    likedTrackIds: ['jamendo:catalog-1', 'jamendo:catalog-1'],
    playlists: [{
      id: PLAYLIST,
      name: 'Night',
      trackIds: [TRACK_A, 'jamendo:catalog-1'],
      createdAt: 1,
    } as never],
  });
  await migrateLocalBrowserState(userA.id, {
    settings: { volume: 1, shuffle: false },
    likedTrackIds: ['jamendo:catalog-1'],
    playlists: [{
      id: PLAYLIST,
      name: 'Night',
      trackIds: [TRACK_A, 'jamendo:catalog-1', 'jamendo:catalog-2'],
      createdAt: 1,
    } as never],
  });
  const bundle = await getUserStateBundle(userA);
  assert.equal(bundle.settings.volume, 0.2);
  assert.equal(bundle.settings.shuffle, true);
  assert.equal(bundle.likedTrackIds.filter((id) => id === 'jamendo:catalog-1').length, 1);
  const playlist = bundle.playlists.find((item) => item.id === PLAYLIST)!;
  assert.equal(playlist.trackIds.filter((id) => id === TRACK_A).length, 1);
  assert.equal(playlist.trackIds.includes('jamendo:catalog-2'), true);
  assert.equal((await store.listPlaylists(userA.id)).filter((row) => row.id === PLAYLIST).length, 1);
});

function fakeResponse() {
  return {
    writeHead() { return this; },
    end() { return this; },
    headersSent: false,
    destroyed: false,
  } as never;
}
