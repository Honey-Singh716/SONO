/**
 * Live Supabase check. Skipped unless SONO_LIVE_SUPABASE=1 and both
 * SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set. Creates only
 * `live-sync-*` users and deletes those rows (and their objects) afterwards.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';

const enabled = process.env.SONO_LIVE_SUPABASE === '1'
  && !!process.env.SUPABASE_URL
  && !!process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!enabled) {
  test('live supabase sync', { skip: 'Set SONO_LIVE_SUPABASE=1 with Supabase env vars to run this check.' }, () => {});
} else {
  const { createPrivateUpload, getUserPrivateTrackRow, listUserPrivateTracks } =
    await import('../src/modules/uploads/uploads.service.ts');
  const { createUserPlaylist, listUserPlaylists, reorderPlaylistByIds } =
    await import('../src/modules/playlists/playlists.service.ts');
  const { setTrackLiked, listLikedTrackIds } = await import('../src/modules/library/library.service.ts');
  const { ensureCloudAccount } = await import('../src/database/userStore.ts');
  const { mediaSignedUrl, mediaDelete } = await import('../src/database/mediaStore.ts');
  const { requireSupabase } = await import('../src/database/supabase.ts');

  const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02]);
  const stamp = Date.now();
  const userA = { id: randomUUID(), phone: `+15551${String(stamp).slice(-7)}`, displayName: 'Live A', createdAt: stamp };
  const userB = { id: randomUUID(), phone: `+15552${String(stamp).slice(-7)}`, displayName: 'Live B', createdAt: stamp };
  const trackId = randomUUID();
  const playlistId = randomUUID();
  const createdKeys: string[] = [];

  after(async () => {
    const sb = requireSupabase();
    for (const key of createdKeys) {
      try { await mediaDelete(key); } catch { /* cleanup */ }
    }
    await sb.from('sono_users').delete().in('id', [userA.id, userB.id]);
  });

  test('live supabase: upload, second-device read, like, playlist order, and cross-account denial', async () => {
    await ensureCloudAccount(userA);
    await ensureCloudAccount(userB);
    await ensureCloudAccount(userA);

    const uploaded = await createPrivateUpload(userA.id, {
      id: trackId,
      title: 'Live Sync Song',
      artist: 'Isolation',
      genre: 'Test',
      duration: 3,
    }, MP3);
    assert.equal(uploaded.id, trackId);
    const row = await getUserPrivateTrackRow(userA.id, trackId);
    assert.ok(row?.audio_storage_key);
    createdKeys.push(row.audio_storage_key);

    const deviceB = await listUserPrivateTracks(userA.id);
    assert.equal(deviceB.find((track) => track.id === trackId)?.title, 'Live Sync Song');
    assert.equal(await getUserPrivateTrackRow(userB.id, trackId), null);

    const signed = await mediaSignedUrl(row.audio_storage_key, 60);
    assert.ok(signed);
    const ranged = await fetch(signed, { headers: { Range: 'bytes=0-3' } });
    assert.ok(ranged.status === 200 || ranged.status === 206);
    const bytes = Buffer.from(await ranged.arrayBuffer());
    assert.ok(bytes.length > 0);

    const publicUrl = `${process.env.SUPABASE_URL}/storage/v1/object/public/sono-audio/${row.audio_storage_key}`;
    const anonymous = await fetch(publicUrl);
    assert.ok(anonymous.status === 400 || anonymous.status === 403 || anonymous.status === 404);

    const again = await createPrivateUpload(userA.id, { id: trackId, title: 'Live Sync Song', artist: 'Isolation' }, MP3);
    assert.equal(again.id, trackId);
    assert.equal((await listUserPrivateTracks(userA.id)).filter((track) => track.id === trackId).length, 1);

    await setTrackLiked(userB.id, 'jamendo:live-sync-track', true);
    assert.equal((await listLikedTrackIds(userA.id)).includes('jamendo:live-sync-track'), false);
    assert.equal((await listLikedTrackIds(userB.id)).includes('jamendo:live-sync-track'), true);

    const playlist = await createUserPlaylist(userA.id, {
      id: playlistId,
      name: 'Live Night',
      trackIds: [trackId, 'jamendo:live-sync-track'],
    });
    assert.deepEqual(playlist.trackIds, [trackId, 'jamendo:live-sync-track']);
    const reordered = await reorderPlaylistByIds(userA.id, playlistId, [...playlist.trackIds].reverse(), playlist.updatedAt);
    const seen = (await listUserPlaylists(userA.id)).find((item) => item.id === playlistId);
    assert.deepEqual(seen?.trackIds, reordered.trackIds);
    assert.equal((await listUserPlaylists(userB.id)).some((item) => item.id === playlistId), false);
  });
}
