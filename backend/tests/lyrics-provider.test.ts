import assert from 'node:assert/strict';
import test from 'node:test';

process.env.SONGWRAP_DB_PATH = ':memory:';
const { lookupAuthorizedLyrics } = await import('../src/modules/lyrics/lyrics-provider.ts');

function providerResponse(patch: Record<string, unknown> = {}) {
  return {
    trackName: 'Quiet Morning',
    artistName: 'Example Artist',
    albumName: 'Example Album',
    duration: 120,
    instrumental: false,
    plainLyrics: 'A quiet morning',
    syncedLyrics: '[00:00.00]A quiet morning',
    language: 'en',
    ...patch,
  };
}

test('exact lookup accepts unknown provider language and duration metadata', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(providerResponse({
    duration: 0,
    language: null,
  })), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Example Artist',
      title: 'Quiet Morning',
      duration: 0,
      language: 'en',
    }, async () => null);
    assert.equal(result?.syncedLrc, '[00:00.00]A quiet morning');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('noisy filename with insertion typo matches LRCLIB exact artist and duration', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('artist_name=Eminem')) {
      return Response.json([providerResponse({
        artistName: 'Eminem',
        trackName: 'Without Me',
        duration: 290,
        syncedLyrics: '[00:02.00]Two trailer park girls',
      })]);
    }
    return Response.json([]);
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Unknown artist',
      title: 'Eminem_-_Withoute_me_(mp3.pm)',
      duration: 291,
    }, async () => null);
    assert.equal(result?.syncedLrc, '[00:02.00]Two trailer park girls');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('exact title with a materially different duration is rejected', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const isSearch = String(input).includes('/search?');
    const body = isSearch ? [providerResponse({ duration: 134 })] : providerResponse({ duration: 134 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Example Artist',
      title: 'Quiet Morning',
      duration: 120,
    }, async () => null);
    assert.equal(result, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('noisy filename with insertion typo matches LRCLIB exact artist and duration', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('artist_name=Eminem')) {
      return Response.json([providerResponse({
        artistName: 'Eminem',
        trackName: 'Without Me',
        duration: 290,
        syncedLyrics: '[00:02.00]Two trailer park girls',
      })]);
    }
    return Response.json([]);
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Unknown artist',
      title: 'Eminem_-_Withoute_me_(mp3.pm)',
      duration: 291,
    }, async () => null);
    assert.equal(result?.syncedLrc, '[00:02.00]Two trailer park girls');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Jamendo-provided lyrics are preferred without an LRCLIB request', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('Unexpected LRCLIB request');
  };
  try {
    const result = await lookupAuthorizedLyrics({
      provider: 'jamendo',
      providerTrackId: 'jamendo-track-42',
      artist: 'Example Artist',
      title: 'Quiet Morning',
      duration: 120,
    }, async () => '[00:01.00]Jamendo lyric');
    assert.equal(result?.syncedLrc, '[00:01.00]Jamendo lyric');
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('noisy filename with insertion typo matches LRCLIB exact artist and duration', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('artist_name=Eminem')) {
      return Response.json([providerResponse({
        artistName: 'Eminem',
        trackName: 'Without Me',
        duration: 290,
        syncedLyrics: '[00:02.00]Two trailer park girls',
      })]);
    }
    return Response.json([]);
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Unknown artist',
      title: 'Eminem_-_Withoute_me_(mp3.pm)',
      duration: 291,
    }, async () => null);
    assert.equal(result?.syncedLrc, '[00:02.00]Two trailer park girls');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Jamendo is used as a fallback when LRCLIB has no exact match', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => String(input).includes('/get?')
    ? new Response(null, { status: 404 })
    : Response.json([]);
  try {
    const result = await lookupAuthorizedLyrics({
      provider: 'audius',
      artist: 'Jamendo Artist',
      title: 'Licensed Song',
      duration: 123,
    }, async () => '[00:02.00]Licensed line');
    assert.equal(result?.syncedLrc, '[00:02.00]Licensed line');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('noisy filename with insertion typo matches LRCLIB exact artist and duration', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('artist_name=Eminem')) {
      return Response.json([providerResponse({
        artistName: 'Eminem',
        trackName: 'Without Me',
        duration: 290,
        syncedLyrics: '[00:02.00]Two trailer park girls',
      })]);
    }
    return Response.json([]);
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Unknown artist',
      title: 'Eminem_-_Withoute_me_(mp3.pm)',
      duration: 291,
    }, async () => null);
    assert.equal(result?.syncedLrc, '[00:02.00]Two trailer park girls');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('radio edit with featured artists matches the canonical LRCLIB recording', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('/search?')) {
      return Response.json([providerResponse({
        artistName: 'Drake Feat. WizKid (4) & Kyla',
        trackName: 'One Dance (Radio Edit)',
        duration: 176,
        syncedLyrics: '[00:03.00]One dance',
      })]);
    }
    return Response.json([]);
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Drake feat. Wizkid Kyla',
      title: 'One Dance Radio Edit',
      duration: 176,
    }, async () => null);
    assert.equal(result?.syncedLrc, '[00:03.00]One dance');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('version-stripped title variant matches across different durations', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('/search?')) {
      return Response.json([providerResponse({
        artistName: 'Drake',
        trackName: 'One Dance (Radio Edit)',
        duration: 176,
        syncedLyrics: '[00:03.00]One dance',
      })]);
    }
    return Response.json([]);
  };
  try {
    // Album-length duration guess vs the shorter radio edit — same lyrics.
    const result = await lookupAuthorizedLyrics({
      artist: 'Drake',
      title: 'One Dance',
      duration: 250,
    }, async () => null);
    assert.equal(result?.syncedLrc, '[00:03.00]One dance');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an unrelated song with a different title is still rejected', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('/search?')) {
      return Response.json([providerResponse({
        artistName: 'Drake',
        trackName: 'Hotline Bling',
        duration: 208,
        syncedLyrics: '[00:03.00]You used to call me on my cell phone',
      })]);
    }
    return Response.json([]);
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Drake',
      title: 'One Dance Radio Edit',
      duration: 208,
    }, async () => null);
    assert.equal(result, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('total provider outage throws instead of reporting no lyrics', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('network down'); };
  try {
    await assert.rejects(
      lookupAuthorizedLyrics({
        artist: 'Example Artist',
        title: 'Provider Outage Song',
        duration: 100,
      }, async () => { throw new Error('jamendo down'); }),
      (error: unknown) => error instanceof Error && error.name === 'ProviderError',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('one clean miss plus one provider error still resolves as no-match', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('/get?')) return new Response(null, { status: 404 });
    if (url.includes('/search?')) return Response.json([]);
    return Response.json([]);
  };
  try {
    const result = await lookupAuthorizedLyrics({
      artist: 'Example Artist',
      title: 'Genuinely Missing Song',
      duration: 100,
    }, async () => { throw new Error('jamendo down'); });
    assert.equal(result, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
