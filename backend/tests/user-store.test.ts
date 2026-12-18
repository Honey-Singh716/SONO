import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { after } from 'node:test';

const testDir = resolve(tmpdir(), `songwrap-store-test-${process.pid}`);
process.env.SONGWRAP_DB_PATH = ':memory:';
process.env.SONGWRAP_STORAGE_DIR = resolve(testDir, 'storage');
process.env.SONGWRAP_AUDIO_DIR = resolve(testDir, 'audio');

const { createPrivateUpload, listUserPrivateTracks, deletePrivateTrack, getUserPrivateTrackRow } =
  await import('../src/modules/uploads/uploads.service.ts');
const { createUserPlaylist, listUserPlaylists, addTracksToPlaylist } =
  await import('../src/modules/playlists/playlists.service.ts');
const { getUserStateBundle, migrateLocalBrowserState } =
  await import('../src/modules/users/users.service.ts');
const { store } = await import('../src/database/userStore.ts');
const { privateDb } = await import('../src/database/privateDb.ts');

after(() => {
  try { rmSync(testDir, { recursive: true, force: true }); } catch { /* cleanup */ }
});

const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
const userA = { id: 'user-a-uuid', phone: '+10000000001', displayName: 'A', createdAt: 1 };
const userB = { id: 'user-b-uuid', phone: '+10000000002', displayName: 'B', createdAt: 1 };

// FK targets: user-owned tables reference users(id).
const seedUser = privateDb.prepare(`
  INSERT OR IGNORE INTO users(id, phone, phone_normalized, pin_hash, created_at, updated_at)
  VALUES (?, ?, ?, 'test-hash', 1, 1)
`);
for (const [id, phone] of [['user-a-uuid', '+10000000001'], ['user-b-uuid', '+10000000002'], ['user-c-uuid', '+10000000003']]) {
  seedUser.run(id, phone, phone);
}

test('upload persists per-user and is visible to a second fetch of the same account', async () => {
  const track = await createPrivateUpload('user-a-uuid', {
    id: 'aaaa0001-0000-4000-8000-000000000001',
    title: 'Cross Device Song',
    artist: 'Artist A',
    duration: 123,
  }, MP3);

  assert.equal(track.id, 'aaaa0001-0000-4000-8000-000000000001');
  assert.equal(track.src, '/api/v1/uploads/aaaa0001-0000-4000-8000-000000000001/audio');

  // "Second device" = a fresh read of the same user's state.
  const items = await listUserPrivateTracks('user-a-uuid');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Cross Device Song');

  const bundle = await getUserStateBundle(userA);
  assert.equal(bundle.tracks.length, 1);
  assert.equal(bundle.tracks[0].id, 'aaaa0001-0000-4000-8000-000000000001');

  // User B sees nothing.
  assert.equal((await listUserPrivateTracks('user-b-uuid')).length, 0);
  assert.equal((await getUserStateBundle(userB)).tracks.length, 0);
});

test('playlists are owner-scoped and survive repeated migration without duplicates', async () => {
  await createPrivateUpload('user-a-uuid', { id: 'aaaa0002-0000-4000-8000-000000000002', title: 'Song 2', artist: 'A' }, MP3);

  const playlist = await createUserPlaylist('user-a-uuid', {
    id: 'bbbb0001-0000-4000-8000-000000000001',
    name: 'Roadtrip',
    trackIds: ['aaaa0001-0000-4000-8000-000000000001', 'aaaa0002-0000-4000-8000-000000000002'],
  });
  assert.deepEqual(playlist.trackIds, ['aaaa0001-0000-4000-8000-000000000001', 'aaaa0002-0000-4000-8000-000000000002']);

  // User B cannot see or modify it.
  assert.equal((await listUserPlaylists('user-b-uuid')).length, 0);
  await assert.rejects(addTracksToPlaylist('user-b-uuid', 'bbbb0001-0000-4000-8000-000000000001', ['aaaa0001-0000-4000-8000-000000000001']));

  // Re-running migration with the same playlist id is idempotent.
  await migrateLocalBrowserState('user-a-uuid', {
    playlists: [{
      id: 'bbbb0001-0000-4000-8000-000000000001',
      name: 'Roadtrip',
      trackIds: ['aaaa0001-0000-4000-8000-000000000001', 'aaaa0002-0000-4000-8000-000000000002'],
      createdAt: playlist.createdAt,
    } as never],
  });
  const after = await listUserPlaylists('user-a-uuid');
  assert.equal(after.filter((p) => p.id === 'bbbb0001-0000-4000-8000-000000000001').length, 1);
  assert.deepEqual(after.find((p) => p.id === 'bbbb0001-0000-4000-8000-000000000001')!.trackIds, ['aaaa0001-0000-4000-8000-000000000001', 'aaaa0002-0000-4000-8000-000000000002']);
});

test('delete removes metadata, storage object, and playlist references', async () => {
  const row = await getUserPrivateTrackRow('user-a-uuid', 'aaaa0001-0000-4000-8000-000000000001');
  assert.ok(row?.audio_storage_key);
  const audioPath = resolve(process.env.SONGWRAP_STORAGE_DIR!, ...row.audio_storage_key!.split('/'));
  assert.equal(existsSync(audioPath), true);

  assert.equal(await deletePrivateTrack('user-a-uuid', 'aaaa0001-0000-4000-8000-000000000001'), true);
  assert.equal(existsSync(audioPath), false);
  assert.equal(await getUserPrivateTrackRow('user-a-uuid', 'aaaa0001-0000-4000-8000-000000000001'), null);

  const pl = (await listUserPlaylists('user-a-uuid')).find((p) => p.id === 'bbbb0001-0000-4000-8000-000000000001')!;
  assert.deepEqual(pl.trackIds, ['aaaa0002-0000-4000-8000-000000000002']);
});

test('failed uploads leave no track row and no orphaned quota', async () => {
  const before = await store.getQuota('user-c-uuid');
  await assert.rejects(createPrivateUpload('user-c-uuid', {
    id: 'cccc0003-0000-4000-8000-000000000003',
    title: 'Bad',
    artist: 'C',
  }, Buffer.from('not audio at all')));
  assert.equal(await getUserPrivateTrackRow('user-c-uuid', 'cccc0003-0000-4000-8000-000000000003'), null);
  const after = await store.getQuota('user-c-uuid');
  assert.equal(after?.used_bytes ?? 0, before?.used_bytes ?? 0);
});
