import assert from 'node:assert/strict';
import test from 'node:test';
import type { CatalogProvider } from '../src/modules/catalog/catalog.types.ts';
import { ProviderError } from '../src/modules/music-providers/common.ts';
import type { CatalogTrack, ProviderAlbum, ProviderArtist, ProviderName } from '../../shared/types/index.ts';

process.env.SONGWRAP_DB_PATH = ':memory:';
const { CatalogService } = await import('../src/modules/catalog/catalog.service.ts');

class FixtureProvider implements CatalogProvider {
  readonly configured: boolean;
  readonly name: ProviderName;
  private readonly prefix: string;
  searchCalls = 0;

  constructor(
    name: ProviderName,
    prefix: string,
    configured = true,
    empty = false,
  ) {
    this.name = name;
    this.prefix = prefix;
    this.configured = configured;
    this.empty = empty;
  }

  private readonly empty: boolean;

  async searchTracks(_query: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    this.searchCalls += 1;
    if (this.empty) return [];
    return this.rows(limit, offset);
  }

  async trendingTracks(limit: number, offset: number): Promise<CatalogTrack[]> {
    if (this.empty) return [];
    return this.rows(limit, offset);
  }

  async getTrack(): Promise<CatalogTrack | null> { return null; }
  async getArtist(): Promise<ProviderArtist | null> { return null; }
  async getAlbum(): Promise<ProviderAlbum | null> { return null; }
  async getArtistTracks(): Promise<CatalogTrack[]> { return []; }
  async getAlbumTracks(): Promise<CatalogTrack[]> { return []; }
  async getStreamUrl(): Promise<string | null> { return null; }

  private rows(limit: number, offset: number): CatalogTrack[] {
    return Array.from({ length: limit }, (_, index) => {
      const number = offset + index;
      return {
        id: `${this.name}:${this.prefix}-${number}`,
        provider: this.name,
        providerTrackId: `${this.prefix}-${number}`,
        providerArtistId: null,
        providerAlbumId: null,
        title: `${this.prefix} ${number}`,
        artist: this.prefix,
        artistImage: null,
        album: null,
        artwork: null,
        duration: null,
        releaseDate: null,
        genres: [],
        moods: [],
        tags: [],
        popularity: null,
        language: null,
        sourceUrl: null,
        license: null,
        licenseUrl: null,
        musicBrainzReleaseId: null,
        audioUrl: null,
        streamable: true,
        explicit: false,
        lyrics: null,
      };
    });
  }
}

test('catalog search interleaves provider pages, applies global offset, and caches repeat queries', async () => {
  const openverse = new FixtureProvider('openverse', 'o');
  const service = new CatalogService({
    openverse,
    archive: new FixtureProvider('archive', 'ia'),
    audius: new FixtureProvider('audius', 'a'),
    jamendo: new FixtureProvider('jamendo', 'j'),
  });

  const first = await service.search('dream', 0, 4);
  const repeat = await service.search('dream', 0, 4);
  const next = await service.search('another query', 2, 4);

  assert.equal(openverse.searchCalls, 2);
  assert.deepEqual(first.items.map((t) => t.id), repeat.items.map((t) => t.id));
  assert.deepEqual(first.items.map((track) => track.provider), ['openverse', 'archive', 'openverse', 'jamendo']);
  assert.deepEqual(next.items.map((track) => track.providerTrackId), ['o-1', 'ia-1', 'o-2', 'j-2']);
});

test('concurrent identical searches coalesce into one external fetch', async () => {
  const openverse = new FixtureProvider('openverse', 'o');
  const service = new CatalogService({
    openverse,
    archive: new FixtureProvider('archive', 'ia'),
    audius: new FixtureProvider('audius', 'a'),
    jamendo: new FixtureProvider('jamendo', 'j'),
  });

  const [a, b, c] = await Promise.all([
    service.search('coalesced-query', 0, 4),
    service.search('coalesced-query', 0, 4),
    service.search('coalesced-query', 0, 4),
  ]);

  assert.equal(openverse.searchCalls, 1);
  assert.deepEqual(a.items.map((t) => t.id), b.items.map((t) => t.id));
  assert.deepEqual(b.items.map((t) => t.id), c.items.map((t) => t.id));
});

test('catalog reports a clear unavailable error when no provider is configured', async () => {
  const service = new CatalogService({
    openverse: new FixtureProvider('openverse', 'o', false),
    archive: new FixtureProvider('archive', 'ia', false),
    audius: new FixtureProvider('audius', 'a', false),
    jamendo: new FixtureProvider('jamendo', 'j', false),
  });
  await assert.rejects(
    service.search('never-seen-offline', 0, 20),
    (error: unknown) => error instanceof Error && error.message.includes('All configured music catalog providers failed'),
  );
});

test('catalog falls back to Audius when primary providers return no results', async () => {
  const service = new CatalogService({
    openverse: new FixtureProvider('openverse', 'o', true, true),
    archive: new FixtureProvider('archive', 'ia', true, true),
    audius: new FixtureProvider('audius', 'a'),
    jamendo: new FixtureProvider('jamendo', 'j', false),
  });
  const result = await service.search('jamendo-isolated-error', 0, 3);
  assert.deepEqual(result.items.map((track) => track.provider), ['audius', 'audius', 'audius']);
  assert.equal(result.providers.audius, 'available');
  assert.equal(result.providers.jamendo, 'unavailable');
});

test('catalog requests Jamendo in 200-track batches and caps public pages at 200', async () => {
  class PageSpyProvider extends FixtureProvider {
    lastLimit = 0;
    override async trendingTracks(limit: number, offset: number): Promise<CatalogTrack[]> {
      this.lastLimit = limit;
      return super.trendingTracks(limit, offset);
    }
  }
  const jamendo = new PageSpyProvider('jamendo', 'j');
  const service = new CatalogService({
    openverse: new FixtureProvider('openverse', 'o'),
    archive: new FixtureProvider('archive', 'ia'),
    audius: new FixtureProvider('audius', 'a'),
    jamendo,
  });

  const page = await service.trending(0, 250);
  assert.equal(page.limit, 200);
  assert.equal(page.items.length, 200);
  assert.equal(jamendo.lastLimit, 200);
});

test('a Jamendo failure does not prevent fallback tracks from other providers', async () => {
  class FailingJamendoProvider extends FixtureProvider {
    override async searchTracks(): Promise<CatalogTrack[]> {
      throw new ProviderError('Jamendo unavailable', 'jamendo');
    }
    override async trendingTracks(): Promise<CatalogTrack[]> {
      throw new ProviderError('Jamendo unavailable', 'jamendo');
    }
  }
  const service = new CatalogService({
    openverse: new FixtureProvider('openverse', 'o', true, true),
    archive: new FixtureProvider('archive', 'ia', true, true),
    audius: new FixtureProvider('audius', 'a'),
    jamendo: new FailingJamendoProvider('jamendo', 'j'),
  });

  const result = await service.search('fallback', 0, 3);
  assert.equal(result.providers.jamendo, 'error');
  assert.equal(result.providers.audius, 'available');
  assert.equal(result.items.length, 3);
});

test('only permission-cleared Jamendo or Archive tracks resolve for transcription', async () => {
  const permitted: CatalogTrack = {
    id: 'jamendo:licensed-1',
    provider: 'jamendo',
    providerTrackId: 'licensed-1',
    providerArtistId: null,
    providerAlbumId: null,
    title: 'Licensed song',
    artist: 'Licensed artist',
    artistImage: null,
    album: null,
    artwork: null,
    duration: 180,
    releaseDate: null,
    genres: [],
    moods: [],
    tags: [],
    popularity: null,
    language: 'en',
    sourceUrl: null,
    license: 'by-sa',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    musicBrainzReleaseId: null,
    audioUrl: 'https://storage.jamendo.com/audio.mp3',
    streamable: true,
    explicit: false,
    lyrics: null,
  };
  class LicensedProvider extends FixtureProvider {
    private readonly track: CatalogTrack;
    constructor(name: ProviderName, track: CatalogTrack) {
      super(name, 'licensed');
      this.track = track;
    }
    override async getTrack(): Promise<CatalogTrack | null> { return this.track; }
    override async getStreamUrl(): Promise<string | null> { return 'https://storage.jamendo.com/audio.mp3'; }
  }
  const service = new CatalogService({
    jamendo: new LicensedProvider('jamendo', permitted),
    archive: new FixtureProvider('archive', 'archive'),
    openverse: new FixtureProvider('openverse', 'openverse'),
    audius: new FixtureProvider('audius', 'audius'),
  });

  const previous = process.env.GROQ_ALLOW_JAMENDO_TRANSCRIPTION;
  process.env.GROQ_ALLOW_JAMENDO_TRANSCRIPTION = 'true';
  try {
    const result = await service.getLicensedTranscriptionSource(permitted.id);
    assert.equal(result?.provider, 'jamendo');
    assert.equal(result?.audioUrl, 'https://storage.jamendo.com/audio.mp3');
    assert.equal(await service.getLicensedTranscriptionSource('audius:unlicensed'), null);
    assert.equal(await service.getLicensedTranscriptionSource('openverse:unverified'), null);
  } finally {
    if (previous == null) delete process.env.GROQ_ALLOW_JAMENDO_TRANSCRIPTION;
    else process.env.GROQ_ALLOW_JAMENDO_TRANSCRIPTION = previous;
  }
});
