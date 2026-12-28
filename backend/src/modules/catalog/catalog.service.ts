import {
  cacheGet,
  cacheSet,
  getCatalogStats,
  getSavedAlbum,
  getSavedArtist,
  getSavedTrack,
  querySavedCatalogTracks,
  recordProviderHealth,
  saveAlbum,
  saveArtist,
  saveCatalogTracks,
} from '../../database/universalDb.ts';
import { AudiusProvider } from '../music-providers/audius.ts';
import { InternetArchiveProvider } from '../music-providers/archive.ts';
import { JamendoProvider } from '../music-providers/jamendo.ts';
import { OpenverseProvider } from '../music-providers/openverse.ts';
import { enrichWithMusicBrainz } from '../music-providers/musicbrainz.ts';
import { resolveAlbumArtwork, resolveArtistPhoto } from '../artwork/enrich.ts';
import { boundedInt, isPermissiveLicense, ProviderError } from '../music-providers/common.ts';
import { config } from '../../config/env.ts';
import { isLocalWhisperAvailable } from '../lyrics/local-whisper.ts';
import type { CatalogProvider } from './catalog.types.ts';
import type { CatalogResponse, CatalogTrack, ProviderAlbum, ProviderArtist, ProviderName } from '../../../../shared/types/index.ts';

const CACHE_TTL = 5 * 60 * 1000;
const STREAM_URL_TTL = 3 * 60 * 1000;

export class CatalogService {
  private readonly providers: Record<ProviderName, CatalogProvider>;
  private readonly inFlightCatalog = new Map<string, Promise<CatalogResponse>>();
  private readonly inFlightEntities = new Map<string, Promise<unknown>>();
  private readonly streamUrlCache = new Map<string, { url: string; expiresAt: number }>();

  constructor(providers?: Partial<Record<ProviderName, CatalogProvider>>) {
    this.providers = {
      openverse: providers?.openverse ?? new OpenverseProvider(),
      archive: providers?.archive ?? new InternetArchiveProvider(),
      audius: providers?.audius ?? new AudiusProvider(),
      jamendo: providers?.jamendo ?? new JamendoProvider(),
    };
  }

  getStats(): ReturnType<typeof getCatalogStats> {
    return getCatalogStats();
  }

  async search(query: string, offsetInput: number, limitInput: number): Promise<CatalogResponse> {
    const q = query.trim();
    if (q.length < 2) throw new RangeError('Search query must contain at least two characters.');
    if (q.length > 200) throw new RangeError('Search query must be 200 characters or fewer.');
    const { offset, limit } = page(offsetInput, limitInput);
    return this.fetchCatalog('search', q, offset, limit);
  }

  async trending(offsetInput: number, limitInput: number): Promise<CatalogResponse> {
    const { offset, limit } = page(offsetInput, limitInput);
    return this.fetchCatalog('trending', 'music', offset, limit);
  }

  private async fetchCatalog(
    kind: 'search' | 'trending',
    query: string,
    offset: number,
    limit: number,
  ): Promise<CatalogResponse> {
    const key = `catalog:v4:${this.providers.jamendo.configured ? 'jamendo-on' : 'jamendo-off'}:${kind}:${query.toLowerCase()}:${offset}:${limit}`;
    const cached = cacheGet<CatalogResponse>(key);
    if (cached) return cached;

    const pending = this.inFlightCatalog.get(key);
    if (pending) return pending;

    const work = this.executeFetchCatalog(key, kind, query, offset, limit).finally(() => {
      if (this.inFlightCatalog.get(key) === work) this.inFlightCatalog.delete(key);
    });
    this.inFlightCatalog.set(key, work);
    return work;
  }

  private async executeFetchCatalog(
    key: string,
    kind: 'search' | 'trending',
    query: string,
    offset: number,
    limit: number,
  ): Promise<CatalogResponse> {
    const providers = this.providerStates();
    const primary = [this.providers.openverse, this.providers.archive].filter((provider) => provider.configured);
    const primaryOffset = Math.floor(offset / Math.max(1, primary.length));
    const primaryRemainder = offset % Math.max(1, primary.length);
    const primaryLimit = Math.min(50, Math.ceil((primaryRemainder + limit) / Math.max(1, primary.length)) + 1);

    const primarySettled = await Promise.allSettled(primary.map(async (provider) => ({
      provider,
      tracks: await this.fetchFrom(provider, kind, query, primaryLimit, primaryOffset),
    })));
    const primaryTracks: CatalogTrack[][] = [];
    let hasMore = false;
    for (const result of primarySettled) {
      if (result.status === 'fulfilled') {
        providers[result.value.provider.name] = 'available';
        recordProviderHealth(result.value.provider.name, true);
        primaryTracks.push(result.value.tracks);
        hasMore ||= result.value.tracks.length >= primaryLimit;
      } else {
        this.markProviderError(providers, result.reason);
      }
    }

    const primaryCombined = roundRobin(primaryTracks);
    const primaryUnique = uniqueTracks(primaryCombined);
    console.info('[catalog] primary tracks', {
      candidates: primaryCombined.length,
      duplicateTracksRemoved: primaryCombined.length - primaryUnique.length,
    });
    const primaryMerged = primaryUnique.slice(primaryRemainder, primaryRemainder + limit);
    let items = primaryMerged.slice();
    const missing = limit - items.length;
    const jamendoConfigured = this.providers.jamendo.configured;
    const fallback = [this.providers.audius, this.providers.jamendo]
      .filter((provider) => missing > 0 || provider.name === 'jamendo')
      .filter((provider) => provider.configured);

    if ((missing > 0 || jamendoConfigured) && fallback.length) {
      const fallbackOffset = Math.max(0, offset - primaryMerged.length);
      const fallbackRemainder = fallbackOffset % fallback.length;
      const fallbackOffsetPerProvider = Math.floor(fallbackOffset / fallback.length);
      const fallbackLimit = Math.min(50, Math.ceil((fallbackRemainder + missing) / fallback.length) + 1);
      const fallbackSettled = await Promise.allSettled(fallback.map(async (provider) => ({
        provider,
        limit: provider.name === 'jamendo' ? 200 : fallbackLimit,
        tracks: await this.fetchFrom(
          provider,
          kind,
          query,
          provider.name === 'jamendo' ? 200 : fallbackLimit,
          provider.name === 'jamendo' ? offset : fallbackOffsetPerProvider,
        ),
      })));
      const fallbackTracks: CatalogTrack[][] = [];
      for (const result of fallbackSettled) {
        if (result.status === 'fulfilled') {
          providers[result.value.provider.name] = 'available';
          recordProviderHealth(result.value.provider.name, true);
          fallbackTracks.push(result.value.tracks);
          hasMore ||= result.value.tracks.length >= result.value.limit;
          if (result.value.provider.name === 'jamendo' && result.value.tracks.length) {
            saveCatalogTracks(result.value.tracks.map(markTranscriptionEligibility));
          }
        } else {
          this.markProviderError(providers, result.reason);
        }
      }
      const fallbackCombined = roundRobin(fallbackTracks);
      const fallbackUnique = uniqueTracks(fallbackCombined);
      const jamendoPage = fallbackUnique.filter((track) => track.provider === 'jamendo');
      console.info('[catalog] fallback tracks', {
        candidates: fallbackCombined.length,
        duplicateTracksRemoved: fallbackCombined.length - fallbackUnique.length,
        jamendoCandidates: jamendoPage.length,
      });
      if (missing > 0) {
        const fallbackPage = fallbackUnique.slice(fallbackRemainder, fallbackRemainder + missing);
        items = uniqueTracks([...items, ...fallbackPage]).slice(0, limit);
      } else if (jamendoPage.length) {
        const jamendoSlots = Math.min(limit, Math.max(1, Math.ceil(limit / 5)));
        items = uniqueTracks([
          ...primaryMerged.slice(0, limit - jamendoSlots),
          ...jamendoPage.slice(0, jamendoSlots),
        ]).slice(0, limit);
      }
    }

    const savedPage = querySavedCatalogTracks(kind, query, offset, limit);
    const savedMatches = savedPage.items.filter(isEligible);
    const beforeSavedDedup = [...items, ...savedMatches];
    const savedMergedUnique = uniqueTracks(beforeSavedDedup);
    items = savedMergedUnique.slice(0, limit);
    console.info('[catalog] local catalog merge', {
      savedMatches: savedMatches.length,
      duplicateTracksRemoved: beforeSavedDedup.length - savedMergedUnique.length,
    });
    hasMore ||= savedPage.totalMatches > offset + limit;
    if (Object.values(providers).every((state) => state !== 'available') && !items.length) {
      throw new ProviderError('All configured music catalog providers failed.', 'catalog', 503);
    }

    items = await Promise.all(items.map((track) => enrichWithMusicBrainz(track)));
    items = await this.fillProviderArtistImages(items);
    items = await enrichPageMedia(items);
    items = items.map(markTranscriptionEligibility);
    if (items.length) saveCatalogTracks(items);
    console.info('[catalog] page returned', {
      kind,
      tracksReturned: items.length,
      jamendoTracksReturned: items.filter((track) => track.provider === 'jamendo').length,
      providers,
    });
    const response = { items, offset, limit, hasMore, providers };
    cacheSet(key, response, CACHE_TTL);
    return response;
  }

  private async fillProviderArtistImages(items: CatalogTrack[]): Promise<CatalogTrack[]> {
    const jamendo = this.providers.jamendo;
    if (!(jamendo instanceof JamendoProvider)) return items;
    const ids = new Map<string, string>();
    for (const track of items) {
      if (track.provider === 'jamendo' && !track.artistImage && track.providerArtistId
        && ids.size < 8 && !ids.has(track.providerArtistId)) {
        ids.set(track.providerArtistId, track.artist);
      }
    }
    if (!ids.size) return items;
    const images = await mapLimit([...ids.keys()], 3, async (id) => {
      try {
        return (await jamendo.getArtist(id))?.image ?? null;
      } catch {
        return null;
      }
    });
    const byId = new Map([...ids.keys()].map((id, i) => [id, images[i]]));
    return items.map((track) => {
      if (track.artistImage || track.provider !== 'jamendo' || !track.providerArtistId) return track;
      const image = byId.get(track.providerArtistId);
      return image ? { ...track, artistImage: image } : track;
    });
  }

  private fetchFrom(
    provider: CatalogProvider,
    kind: 'search' | 'trending',
    query: string,
    limit: number,
    offset: number,
  ): Promise<CatalogTrack[]> {
    return kind === 'search'
      ? provider.searchTracks(query, limit, offset)
      : provider.trendingTracks(limit, offset);
  }

  async getTrack(id: string): Promise<CatalogTrack | null> {
    const saved = getSavedTrack(id);
    if (saved) return markTranscriptionEligibility(saved);
    const parsed = providerId(id);
    if (!parsed) return null;
    const provider = this.providers[parsed.provider];
    if (!provider.configured) return null;
    const track = await provider.getTrack(parsed.id);
    if (track) saveCatalogTracks([markTranscriptionEligibility(track)]);
    return track ? markTranscriptionEligibility(track) : null;
  }

  async lookupJamendoLyrics(input: {
    provider?: string;
    providerTrackId?: string;
    artist: string;
    title: string;
    duration: number;
  }): Promise<string | null> {
    const provider = this.providers.jamendo;
    if (!(provider instanceof JamendoProvider)) return null;
    if (!provider.configured) {
      throw new ProviderError('Jamendo is not configured on this server.', 'jamendo', 503);
    }
    return provider.lookupLyrics({
      ...input,
      providerTrackId: input.provider === 'jamendo' ? input.providerTrackId : undefined,
    });
  }

  async getArtist(id: string): Promise<ProviderArtist | null> {
    const saved = getSavedArtist(id);
    if (saved) return saved;
    const key = `artist:${id}`;
    const pending = this.inFlightEntities.get(key) as Promise<ProviderArtist | null> | undefined;
    if (pending) return pending;

    const work = (async () => {
      const parsed = providerId(id);
      if (!parsed || !this.providers[parsed.provider].configured) return null;
      let artist = await this.providers[parsed.provider].getArtist(parsed.id);
      if (artist && !artist.image) {
        const image = await resolveArtistPhoto(artist.name);
        if (image) artist = { ...artist, image };
      }
      if (artist) saveArtist(artist);
      return artist;
    })().finally(() => {
      if (this.inFlightEntities.get(key) === work) this.inFlightEntities.delete(key);
    });
    this.inFlightEntities.set(key, work);
    return work;
  }

  async getAlbum(id: string): Promise<ProviderAlbum | null> {
    const saved = getSavedAlbum(id);
    if (saved) return saved;
    const key = `album:${id}`;
    const pending = this.inFlightEntities.get(key) as Promise<ProviderAlbum | null> | undefined;
    if (pending) return pending;

    const work = (async () => {
      const parsed = providerId(id);
      if (!parsed || !this.providers[parsed.provider].configured) return null;
      let album = await this.providers[parsed.provider].getAlbum(parsed.id);
      if (album && !album.artwork) {
        const artwork = await resolveAlbumArtwork(album.name, album.artist);
        if (artwork) album = { ...album, artwork };
      }
      if (album) saveAlbum(album);
      return album;
    })().finally(() => {
      if (this.inFlightEntities.get(key) === work) this.inFlightEntities.delete(key);
    });
    this.inFlightEntities.set(key, work);
    return work;
  }

  async getArtistTracks(id: string, offsetInput: number, limitInput: number): Promise<CatalogResponse> {
    return this.entityTracks(id, offsetInput, limitInput, 'artist');
  }

  async getAlbumTracks(id: string, offsetInput: number, limitInput: number): Promise<CatalogResponse> {
    return this.entityTracks(id, offsetInput, limitInput, 'album');
  }

  async getStreamUrl(trackId: string): Promise<string | null> {
    const cached = this.streamUrlCache.get(trackId);
    if (cached && cached.expiresAt > Date.now()) return cached.url;

    const parsed = providerId(trackId);
    if (!parsed) return null;
    const provider = this.providers[parsed.provider];
    if (!provider.configured) return null;
    const track = await this.getTrack(trackId);
    if (!track?.streamable || track.explicit) return null;
    if (
      (track.provider === 'openverse' || track.provider === 'archive' || track.provider === 'jamendo')
      && !isPermittedTrack(track)
    ) return null;

    let streamUrl: string | null = null;
    try {
      streamUrl = await provider.getStreamUrl(parsed.id);
    } catch {
      streamUrl = null;
    }
    if (!streamUrl && track.audioUrl) {
      streamUrl = track.audioUrl;
    }
    if (streamUrl) {
      if (this.streamUrlCache.size >= 500) {
        const oldest = this.streamUrlCache.keys().next().value;
        if (oldest) this.streamUrlCache.delete(oldest);
      }
      this.streamUrlCache.set(trackId, { url: streamUrl, expiresAt: Date.now() + STREAM_URL_TTL });
    }
    return streamUrl;
  }

  async getLocalTranscriptionSource(trackId: string): Promise<{
    track: CatalogTrack;
    provider: ProviderName;
    audioUrl: string;
  } | null> {
    const parsed = providerId(trackId);
    if (!parsed) return null;
    const track = await this.getTrack(trackId);
    if (!track || !track.streamable || track.explicit) return null;
    if (!config.localWhisperAllowAllCatalog && !isCatalogTranscriptionPermitted(track)) return null;
    const audioUrl = await this.getStreamUrl(trackId);
    if (!audioUrl) return null;
    return { track, provider: parsed.provider, audioUrl };
  }

  async getLicensedTranscriptionSource(trackId: string): Promise<{
    track: CatalogTrack;
    provider: 'archive' | 'jamendo';
    audioUrl: string;
  } | null> {
    const parsed = providerId(trackId);
    if (!parsed || (parsed.provider !== 'archive' && parsed.provider !== 'jamendo')) return null;
    const track = await this.getTrack(trackId);
    if (
      !track || track.provider !== parsed.provider || track.providerTrackId !== parsed.id
      || !isCatalogTranscriptionPermitted(track)
      || !!track.lyrics?.trim()
      || !track.duration || !Number.isFinite(track.duration) || track.duration <= 0
    ) return null;
    const audioUrl = await this.getStreamUrl(trackId);
    if (!audioUrl) return null;
    return { track, provider: parsed.provider, audioUrl };
  }

  private providerStates(): CatalogResponse['providers'] {
    return {
      openverse: this.providers.openverse.configured ? 'skipped' : 'unavailable',
      archive: this.providers.archive.configured ? 'skipped' : 'unavailable',
      audius: this.providers.audius.configured ? 'skipped' : 'unavailable',
      jamendo: this.providers.jamendo.configured ? 'skipped' : 'unavailable',
    };
  }

  private markProviderError(
    providers: CatalogResponse['providers'],
    error: unknown,
  ): void {
    const name = this.findProviderForError(error);
    if (name) {
      providers[name] = 'error';
      recordProviderHealth(name, false, error instanceof Error ? error.message : 'error');
    }
  }

  private async entityTracks(
    id: string,
    offsetInput: number,
    limitInput: number,
    kind: 'artist' | 'album',
  ): Promise<CatalogResponse> {
    const { offset, limit } = page(offsetInput, limitInput);
    const parsed = providerId(id);
    const providers = this.providerStates();
    if (!parsed) return { items: [], offset, limit, hasMore: false, providers };
    const provider = this.providers[parsed.provider];
    if (!provider.configured) return { items: [], offset, limit, hasMore: false, providers };
    const tracks = kind === 'artist'
      ? await provider.getArtistTracks(parsed.id, limit + 1, offset)
      : await provider.getAlbumTracks(parsed.id, limit + 1, offset);
    providers[parsed.provider] = 'available';
    const items = uniqueTracks(tracks).slice(0, limit).map(markTranscriptionEligibility);
    if (items.length) saveCatalogTracks(items);
    return { items, offset, limit, hasMore: tracks.length > limit, providers };
  }

  private findProviderForError(error: unknown): ProviderName | null {
    if (!(error instanceof ProviderError)) return null;
    return error.provider === 'jamendo' || error.provider === 'audius'
      || error.provider === 'openverse' || error.provider === 'archive'
      ? error.provider
      : null;
  }
}

function providerId(value: string): { provider: ProviderName; id: string } | null {
  const split = value.indexOf(':');
  if (split < 0) return null;
  const name = value.slice(0, split);
  const id = value.slice(split + 1);
  if (!id) return null;
  if (name !== 'jamendo' && name !== 'audius' && name !== 'openverse' && name !== 'archive') return null;
  return { provider: name, id };
}

function page(offsetInput: number, limitInput: number): { offset: number; limit: number } {
  return {
    offset: boundedInt(offsetInput, 0, 100_000),
    limit: boundedInt(limitInput, 1, 200),
  };
}

function uniqueTracks(tracks: CatalogTrack[]): CatalogTrack[] {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    const duration = track.duration != null && Number.isFinite(track.duration)
      ? `d${Math.round(track.duration / 10)}`
      : '';
    const key = [
      track.title.trim().toLowerCase(),
      track.artist.trim().toLowerCase(),
      track.musicBrainzReleaseId ?? '',
      duration,
    ].join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const PAGE_ARTIST_LOOKUPS = 6;
const PAGE_ALBUM_LOOKUPS = 6;
const ENRICH_CONCURRENCY = 2;

async function enrichPageMedia(items: CatalogTrack[]): Promise<CatalogTrack[]> {
  if (!items.length) return items;
  const artistNames = new Map<string, string>();
  const albumKeys = new Map<string, { album: string; artist: string }>();
  for (const track of items) {
    if (!track.artistImage && track.artist.trim() && artistNames.size < PAGE_ARTIST_LOOKUPS) {
      const key = track.artist.trim().toLowerCase();
      if (!artistNames.has(key)) artistNames.set(key, track.artist.trim());
    }
    if (!track.artwork && track.album?.trim() && albumKeys.size < PAGE_ALBUM_LOOKUPS) {
      const key = `${track.album.trim().toLowerCase()}|${(track.artist ?? '').trim().toLowerCase()}`;
      if (!albumKeys.has(key)) albumKeys.set(key, { album: track.album.trim(), artist: track.artist ?? '' });
    }
  }
  const [artistPhotos, albumArt] = await Promise.all([
    mapLimit([...artistNames.values()], ENRICH_CONCURRENCY, (name) => withTimeout(resolveArtistPhoto(name), 6000)),
    mapLimit([...albumKeys.values()], ENRICH_CONCURRENCY, (a) => withTimeout(resolveAlbumArtwork(a.album, a.artist || null), 6000)),
  ]);
  if (!artistPhotos.some(Boolean) && !albumArt.some(Boolean)) return items;
  const photoByName = new Map([...artistNames.entries()].map(([k], i) => [k, artistPhotos[i]]));
  const artByKey = new Map([...albumKeys.keys()].map((k, i) => [k, albumArt[i]]));
  return items.map((track) => {
    let next = track;
    if (!next.artistImage) {
      const photo = photoByName.get(next.artist.trim().toLowerCase());
      if (photo) next = { ...next, artistImage: photo };
    }
    if (!next.artwork && next.album) {
      const art = artByKey.get(`${next.album.trim().toLowerCase()}|${(next.artist ?? '').trim().toLowerCase()}`);
      if (art) next = { ...next, artwork: art };
    }
    return next;
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }));
  return results;
}

function isPermittedTrack(track: CatalogTrack): boolean {
  return isPermissiveLicense(track.license, track.licenseUrl);
}

function markTranscriptionEligibility(track: CatalogTrack): CatalogTrack {
  const localAllowed = config.enableAiLyrics
    && config.transcriptionProvider !== 'groq'
    && isLocalWhisperAvailable()
    && config.localWhisperAllowAllCatalog
    && track.streamable
    && !track.explicit;
  return {
    ...track,
    transcriptionEligible: localAllowed || isCatalogTranscriptionPermitted(track),
  };
}

function isCatalogTranscriptionPermitted(track: CatalogTrack): boolean {
  const providerTermsEnabled = track.provider === 'jamendo'
    ? process.env.GROQ_ALLOW_JAMENDO_TRANSCRIPTION?.trim().toLowerCase() === 'true'
    : track.provider === 'archive'
      ? process.env.GROQ_ALLOW_ARCHIVE_TRANSCRIPTION?.trim().toLowerCase() === 'true'
      : false;
  return providerTermsEnabled
    && track.streamable && !track.explicit
    && track.duration != null && Number.isFinite(track.duration) && track.duration > 0
    && isPermittedTrack(track);
}

function isEligible(track: CatalogTrack): boolean {
  if (!track.streamable || track.explicit) return false;
  return track.provider === 'audius' || isPermittedTrack(track);
}

function roundRobin<T>(lists: T[][]): T[] {
  const result: T[] = [];
  const maxLength = Math.max(0, ...lists.map((list) => list.length));
  for (let index = 0; index < maxLength; index += 1) {
    for (const list of lists) {
      if (list[index] !== undefined) result.push(list[index]);
    }
  }
  return result;
}
