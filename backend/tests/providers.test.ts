import assert from 'node:assert/strict';
import test from 'node:test';
process.env.SONGWRAP_DB_PATH = ':memory:';
const { AudiusProvider } = await import('../src/modules/music-providers/audius.ts');
const { JamendoProvider } = await import('../src/modules/music-providers/jamendo.ts');
const { InternetArchiveProvider } = await import('../src/modules/music-providers/archive.ts');
const { OpenverseProvider } = await import('../src/modules/music-providers/openverse.ts');

const originalFetch = globalThis.fetch;

test('Jamendo normalization preserves provider identifiers and license metadata', async () => {
  let requested: URL | undefined;
  globalThis.fetch = async (input) => {
    requested = new URL(String(input));
    return Response.json({
      headers: { status: 'success', code: 0, results_count: 1 },
      results: [{
        id: 'song-1',
        name: 'Quiet Lights',
        artist_id: 'artist-1',
        artist_name: 'Example Artist',
        album_id: 'album-1',
        album_name: 'Night Drive',
        album_image: 'https://cdn.jamendo.com/album.jpg',
        image: 'https://cdn.jamendo.com/track.jpg',
        duration: 123,
        releasedate: '2024-06-01',
        audio: 'https://cdn.jamendo.com/song.mp3',
        license_ccurl: 'https://creativecommons.org/licenses/by/4.0/',
        musicinfo: { tags: { genres: ['Electronic'], vartags: ['ambient'] } },
      }],
    });
  };
  try {
    const [track] = await new JamendoProvider('test-client').searchTracks('quiet', 5, 0);
    assert.equal(requested?.searchParams.get('client_id'), 'test-client');
    assert.equal(track.id, 'jamendo:song-1');
    assert.equal(track.title, 'Quiet Lights');
    assert.equal(track.artist, 'Example Artist');
    assert.equal(track.artwork, 'https://cdn.jamendo.com/album.jpg');
    assert.equal(track.album, 'Night Drive');
    assert.equal(track.audioUrl, 'https://cdn.jamendo.com/song.mp3');
    assert.equal(track.duration, 123);
    assert.equal(track.releaseDate, '2024-06-01');
    assert.equal(track.license, 'https://creativecommons.org/licenses/by/4.0/');
    assert.equal(track.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
    assert.deepEqual(track.genres, ['Electronic']);
    assert.equal(track.streamable, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Jamendo lyrics lookup resolves lyrics by the exact provider track ID', async () => {
  let requested: URL | undefined;
  globalThis.fetch = async (input) => {
    requested = new URL(String(input));
    return Response.json({
      headers: { status: 'success', results_count: 1 },
      results: [{
        id: 'song-lyrics-1',
        name: 'Quiet Morning',
        artist_name: 'Example Artist',
        duration: 120,
        audio: 'https://cdn.jamendo.com/song.mp3',
        license_ccurl: 'https://creativecommons.org/licenses/by/4.0/',
        lyrics: '[00:01.00]First line',
      }],
    });
  };
  try {
    const lyrics = await new JamendoProvider('test-client').lookupLyrics({
      providerTrackId: 'song-lyrics-1',
      artist: 'Example Artist',
      title: 'Quiet Morning',
      duration: 120,
    });
    assert.equal(requested?.searchParams.get('id'), 'song-lyrics-1');
    assert.equal(lyrics, '[00:01.00]First line');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Jamendo reads results, fetches 200-row pages, and reuses them for offset pagination', async () => {
  const requested: URL[] = [];
  const diagnostics: unknown[][] = [];
  const originalInfo = console.info;
  console.info = (...values: unknown[]) => diagnostics.push(values);
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requested.push(url);
    const offset = Number(url.searchParams.get('offset'));
    return Response.json({
      headers: { status: 'success', code: 0, error_message: '', results_count: 400 },
      results: Array.from({ length: 200 }, (_, index) => {
        const id = `page-track-${offset + index}`;
        return {
          id,
          name: `Song ${id}`,
          artist_name: 'Page Artist',
          audio: `https://cdn.jamendo.com/${id}.mp3`,
          license_ccurl: 'https://creativecommons.org/licenses/by/4.0/',
        };
      }),
    });
  };
  try {
    const provider = new JamendoProvider('test-client-secret');
    const first = await provider.trendingTracks(100, 0);
    const next = await provider.trendingTracks(100, 100);
    assert.equal(first.length, 100);
    assert.equal(next.length, 100);
    assert.equal(first[0].providerTrackId, 'page-track-0');
    assert.equal(next[0].providerTrackId, 'page-track-100');
    assert.equal(requested.length, 1);
    assert.equal(requested[0].searchParams.get('limit'), '200');
    assert.equal(requested[0].searchParams.get('offset'), '0');
    const diagnosticsText = JSON.stringify(diagnostics);
    assert.equal(diagnosticsText.includes('test-client-secret'), false);
    assert.match(diagnosticsText, /"httpStatus":200/);
    assert.match(diagnosticsText, /"resultsCount":400/);
  } finally {
    console.info = originalInfo;
    globalThis.fetch = originalFetch;
  }
});

test('Jamendo errors include API diagnostics without leaking client IDs', async () => {
  const diagnostics: unknown[][] = [];
  const originalInfo = console.info;
  console.info = (...values: unknown[]) => diagnostics.push(values);
  globalThis.fetch = async () => Response.json({
    headers: {
      status: 'failed',
      code: 401,
      error_message: 'Invalid client ID: test-client-secret',
      results_count: 0,
    },
    results: [],
  });
  try {
    await assert.rejects(
      new JamendoProvider('test-client-secret').trendingTracks(10, 0),
      (error: unknown) => error instanceof Error
        && error.message.includes('[redacted]')
        && !error.message.includes('test-client-secret'),
    );
    const diagnosticsText = JSON.stringify(diagnostics);
    assert.match(diagnosticsText, /"apiCode":401/);
    assert.match(diagnosticsText, /"resultsCount":0/);
    assert.equal(diagnosticsText.includes('test-client-secret'), false);
  } finally {
    console.info = originalInfo;
    globalThis.fetch = originalFetch;
  }
});

test('Jamendo trending discovery requests English-language tracks', async () => {
  let requested: URL | undefined;
  globalThis.fetch = async (input) => {
    requested = new URL(String(input));
    return Response.json({ headers: { status: 'success' }, results: [] });
  };
  try {
    await new JamendoProvider('test-client').trendingTracks(5, 0);
    assert.equal(requested?.searchParams.get('lang'), 'en');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Audius normalizes searchable track metadata and resolves only HTTPS redirects', async () => {
  let callCount = 0;
  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return Response.json({
        data: [{
          id: 'audio-7',
          title: 'Afterglow',
          duration: 140,
          is_streamable: true,
          play_count: 81,
          artwork: {
            '480x480': 'https://cdn.audius.co/art-small.jpg',
            '1000x1000': 'https://cdn.audius.co/art-large.jpg',
          },
          user: {
            id: 'user-2',
            name: 'Test Artist',
            profile_picture: { '480x480': 'https://cdn.audius.co/user-small.jpg', '1000x1000': 'https://cdn.audius.co/user-large.jpg' },
          },
        }],
      });
    }
    return new Response(null, {
      status: 302,
      headers: { Location: 'https://cdn.audius.co/audio.mp3' },
    });
  };
  try {
    const provider = new AudiusProvider('test-key');
    const [track] = await provider.searchTracks('afterglow', 5, 0);
    const stream = await provider.getStreamUrl('audio-7');
    assert.equal(track.id, 'audius:audio-7');
    assert.equal(track.artist, 'Test Artist');
    assert.equal(track.duration, 140);
    assert.equal(track.streamable, true);
    assert.equal(track.artwork, 'https://cdn.audius.co/art-large.jpg');
    assert.equal(track.artistImage, 'https://cdn.audius.co/user-large.jpg');
    assert.equal(stream, 'https://cdn.audius.co/audio.mp3');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Audius public catalog works without auth headers and filters explicit tracks', async () => {
  let requestUrl: URL | undefined;
  let headers: Record<string, string> | undefined;
  globalThis.fetch = async (input, init) => {
    requestUrl = new URL(String(input));
    headers = Object.fromEntries(new Headers(init?.headers).entries());
    return Response.json({
      data: [
        { id: 'clean', title: 'Clean song', duration: 60, is_streamable: true, is_explicit: false, user: { id: 'user', name: 'Artist' } },
        { id: 'explicit', title: 'Explicit song', duration: 60, is_streamable: true, is_explicit: true, user: { id: 'user', name: 'Artist' } },
      ],
    });
  };
  try {
    const provider = new AudiusProvider();
    const tracks = await provider.searchTracks('clean song', 10, 0);
    assert.equal(provider.configured, true);
    assert.equal(requestUrl?.pathname, '/v1/tracks/search');
    assert.equal(requestUrl?.searchParams.get('query'), 'clean song');
    assert.deepEqual(headers, { accept: 'application/json' });
    assert.deepEqual(tracks.map((track) => track.providerTrackId), ['clean']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Openverse accepts licensed music, preserves unknown language, and filters restricted results', async () => {
  let requested: URL | undefined;
  globalThis.fetch = async (input) => {
    requested = new URL(String(input));
    return Response.json({
      results: [
        {
          id: 'licensed-audio',
          title: 'Evening Song',
          creator: 'Sample Artist',
          url: 'https://media.example.org/evening.mp3',
          foreign_landing_url: 'https://archive.example.org/evening',
          category: 'music',
          license: 'by',
          license_url: 'https://creativecommons.org/licenses/by/4.0/',
          duration: 182000,
          thumbnail: 'https://media.example.org/cover.jpg',
          mature: false,
        },
        {
          id: 'noncommercial',
          title: 'Restricted Song',
          creator: 'Other Artist',
          url: 'https://media.example.org/restricted.mp3',
          category: 'music',
          license: 'by-nc-sa',
          license_url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
        },
        {
          id: 'mature',
          title: 'Mature Song',
          creator: 'Other Artist',
          url: 'https://media.example.org/mature.mp3',
          category: 'music',
          license: 'cc0',
          license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
          mature: true,
        },
        {
          id: 'profanity-title',
          title: 'Shit in title',
          creator: 'Other Artist',
          url: 'https://media.example.org/profanity.mp3',
          category: 'music',
          license: 'cc0',
          license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
          mature: false,
        },
      ],
    });
  };
  try {
    const [track] = await new OpenverseProvider().searchTracks('pop', 10, 0);
    assert.equal(requested?.searchParams.get('category'), 'music');
    assert.equal(requested?.searchParams.get('license'), 'cc0,by,by-sa');
    assert.equal(track.title, 'Evening Song');
    assert.equal(track.duration, 182);
    assert.equal(track.language, null);
    assert.equal(track.audioUrl, 'https://media.example.org/evening.mp3');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Internet Archive requires English music and a permissive license', async () => {
  let requestCount = 0;
  globalThis.fetch = async (input) => {
    requestCount += 1;
    const url = new URL(String(input));
    if (url.pathname === '/advancedsearch.php') {
      return Response.json({
        response: {
          docs: [{
            identifier: 'sample-album',
            title: 'Blue Evening',
            creator: 'Archive Artist',
            language: 'English',
            licenseurl: 'https://creativecommons.org/licenses/by/4.0/',
            subject: ['Music', 'Jazz'],
          }],
        },
      });
    }
    return Response.json({
      metadata: {
        language: 'English',
        title: 'Blue Evening',
        creator: 'Archive Artist',
        licenseurl: 'https://creativecommons.org/licenses/by/4.0/',
        subject: ['Music', 'Jazz'],
      },
      files: [
        { name: '01 - Blue Evening.mp3', format: 'VBR MP3', length: '180.2' },
        { name: 'front-cover.jpg', format: 'JPEG' },
      ],
    });
  };
  try {
    const [track] = await new InternetArchiveProvider().searchTracks('jazz', 5, 0);
    assert.equal(requestCount, 2);
    assert.equal(track.id, 'archive:sample-album::01 - Blue Evening.mp3');
    assert.equal(track.language, 'en');
    assert.equal(track.duration, 180.2);
    assert.equal(track.artwork, 'https://archive.org/download/sample-album/front-cover.jpg');
    assert.equal(track.streamable, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
