import type { CatalogTrack, ProviderAlbum, ProviderArtist } from '../../../../shared/types/index.ts';
import { normalizeSongToken, songCreditMatchKeys, songTitleMatchKeys } from '../../../../shared/utils/songIdentity.ts';
import type { CatalogProvider } from '../catalog/catalog.types.ts';
import { asNumber, asString, asStringList, fetchJsonWithStatus, isPermissiveLicense, ProviderError, safeHttpOrHttpsUrl, safeHttpsUrl } from './common.ts';

interface JamendoTrack {
  id?: string;
  name?: string;
  artist_id?: string;
  artist_name?: string;
  album_id?: string;
  album_name?: string;
  album_image?: string;
  image?: string;
  duration?: number;
  releasedate?: string;
  audio?: string;
  shareurl?: string;
  audiodownload_allowed?: boolean;
  license_ccurl?: string;
  lyrics?: string;
  explicit?: boolean;
  stats?: { popularity_total?: number; listens_total?: number };
  musicinfo?: {
    tags?: { genres?: unknown; vartags?: unknown; instruments?: unknown };
  };
}

interface JamendoResponse<T> {
  headers?: { status?: string; code?: string | number; error_message?: string; results_count?: number };
  results?: T[];
}

type RejectedTrackReason = 'explicit' | 'missing_metadata' | 'invalid_audio' | 'unlicensed';
type JamendoTrackBatch = {
  tracks: CatalogTrack[];
  rawResults: number;
  resultsCount: number | null;
};
type CachedJamendoTrackBatch = JamendoTrackBatch & { expiresAt: number };

interface JamendoArtist {
  id?: string;
  name?: string;
  image?: string;
  shareurl?: string;
}

interface JamendoAlbum {
  id?: string;
  name?: string;
  artist_id?: string;
  artist_name?: string;
  image?: string;
  releasedate?: string;
}

export class JamendoProvider implements CatalogProvider {
  readonly name = 'jamendo' as const;
  readonly configured: boolean;
  private readonly clientId: string;
  private readonly base = 'https://api.jamendo.com/v3.0';
  private readonly trackPageCache = new Map<string, CachedJamendoTrackBatch>();

  constructor(clientId = process.env.JAMENDO_CLIENT_ID ?? '') {
    this.clientId = clientId.trim();
    this.configured = !!this.clientId;
  }

  async searchTracks(query: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    return this.fetchTracks({
      search: query,
      lang: 'en',
      order: 'relevance',
      limit: String(limit),
      offset: String(offset),
    });
  }

  async trendingTracks(limit: number, offset: number): Promise<CatalogTrack[]> {
    return this.fetchTracks({
      lang: 'en',
      order: 'popularity_total',
      limit: String(limit),
      offset: String(offset),
    });
  }

  async getTrack(id: string): Promise<CatalogTrack | null> {
    const results = await this.fetchTracks({ id, limit: '1' });
    return results[0] ?? null;
  }

  async lookupLyrics(input: {
    providerTrackId?: string;
    artist: string;
    title: string;
    duration: number;
  }): Promise<string | null> {
    if (!this.configured) return null;
    const candidates = input.providerTrackId
      ? await this.fetchTracks({ id: input.providerTrackId, limit: '1' })
      : input.duration > 0
        ? await this.fetchTracks({
          search: `${input.artist} ${input.title}`,
          lang: 'en',
          order: 'relevance',
          limit: '50',
          offset: '0',
        })
        : [];
    const expectedTitle = normalizeSongToken(input.title);
    const expectedTitleKeys = new Set(songTitleMatchKeys(input.title));
    const expectedArtistKeys = new Set(songCreditMatchKeys(input.artist));
    const match = candidates.find((candidate) => {
      if (!candidate.lyrics?.trim()) return false;
      const candidateTitleKeys = songTitleMatchKeys(candidate.title);
      if (!candidateTitleKeys.some((key) => expectedTitleKeys.has(key))) return false;
      if (!songCreditMatchKeys(candidate.artist).some((key) => expectedArtistKeys.has(key))) return false;
      if (input.providerTrackId) return true;
      if (candidate.duration == null) return false;
      // Exact title matches keep the tight 3s gate; version-stripped matches
      // (radio edit vs album version) allow a wider duration difference.
      const exactTitle = normalizeSongToken(candidate.title) === expectedTitle;
      const tolerance = exactTitle ? 3 : Math.max(10, input.duration * 0.25);
      return Math.abs(candidate.duration - input.duration) <= tolerance;
    });
    return match?.lyrics?.trim() || null;
  }

  async getArtist(id: string): Promise<ProviderArtist | null> {
    const row = (await this.request<JamendoArtist>('artists', { id, limit: '1' }))[0];
    if (!row?.id || !row.name) return null;
    return {
      id: `jamendo:${row.id}`,
      provider: 'jamendo',
      providerArtistId: row.id,
      name: row.name,
      image: safeHttpsUrl(row.image),
      url: safeHttpsUrl(row.shareurl),
    };
  }

  async getAlbum(id: string): Promise<ProviderAlbum | null> {
    const row = (await this.request<JamendoAlbum>('albums', { id, limit: '1', imagesize: '600' }))[0];
    if (!row?.id || !row.name) return null;
    return {
      id: `jamendo:${row.id}`,
      provider: 'jamendo',
      providerAlbumId: row.id,
      providerArtistId: asString(row.artist_id),
      name: row.name,
      artist: asString(row.artist_name),
      artwork: safeHttpsUrl(row.image),
      releaseDate: asString(row.releasedate),
    };
  }

  async getArtistTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    return this.fetchTracks({ artist_id: id, limit: String(limit), offset: String(offset) });
  }

  async getAlbumTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    return this.fetchTracks({ album_id: id, limit: String(limit), offset: String(offset) });
  }

  async getStreamUrl(id: string): Promise<string | null> {
    const row = (await this.request<JamendoTrack>('tracks', {
      id,
      limit: '1',
      audioformat: 'mp32',
      imagesize: '600',
      include: 'licenses+musicinfo+stats+lyrics',
      type: 'single albumtrack',
    }))[0];
    return safeHttpsUrl(row?.audio);
  }

  private async fetchTracks(params: Record<string, string>): Promise<CatalogTrack[]> {
    const requestedLimit = Math.min(200, Math.max(1, Number(params.limit) || 20));
    const requestedOffset = Math.max(0, Number(params.offset) || 0);
    const isCatalogPage = !params.id && !params.artist_id && !params.album_id;
    if (!isCatalogPage) return this.fetchAndNormalizeTracks(params);

    const requestKey = JSON.stringify({
      search: params.search ?? '',
      language: params.lang ?? '',
      order: params.order ?? '',
    });
    const tracks: CatalogTrack[] = [];
    let cursor = requestedOffset;
    let cacheHit = true;
    while (tracks.length < requestedLimit) {
      const pageOffset = Math.floor(cursor / 200) * 200;
      const pageKey = `${requestKey}:${pageOffset}`;
      const cached = this.trackPageCache.get(pageKey);
      let batch: CachedJamendoTrackBatch;
      if (cached && cached.expiresAt > Date.now()) {
        batch = cached;
      } else {
        cacheHit = false;
        const fetched = await this.fetchAndNormalizeBatch({
          ...params,
          limit: '200',
          offset: String(pageOffset),
        });
        if (this.trackPageCache.size >= 50) {
          const oldest = this.trackPageCache.keys().next().value;
          if (oldest) this.trackPageCache.delete(oldest);
        }
        batch = { ...fetched, expiresAt: Date.now() + 5 * 60 * 1000 };
        this.trackPageCache.set(pageKey, batch);
      }

      const start = cursor - pageOffset;
      const page = batch.tracks.slice(start, start + requestedLimit - tracks.length);
      tracks.push(...page);
      if (tracks.length >= requestedLimit) break;
      const hasMore = batch.resultsCount == null
        ? batch.rawResults >= 200
        : pageOffset + batch.rawResults < batch.resultsCount;
      if (!hasMore || batch.rawResults === 0) break;
      cursor = pageOffset + 200;
    }
    console.info('[catalog:jamendo] page returned', { tracksReturnedToCatalog: tracks.length, cacheHit });
    return tracks;
  }

  private async fetchAndNormalizeTracks(params: Record<string, string>): Promise<CatalogTrack[]> {
    const batch = await this.fetchAndNormalizeBatch(params);
    return batch.tracks;
  }

  private async fetchAndNormalizeBatch(params: Record<string, string>): Promise<JamendoTrackBatch> {
    const result = await this.requestEnvelope<JamendoTrack>('tracks', {
      ...params,
      type: 'single albumtrack',
      audioformat: 'mp32',
      imagesize: '600',
      include: 'licenses+musicinfo+stats+lyrics',
    });
    const rows = result.results ?? [];
    const rejected: Record<RejectedTrackReason, number> = {
      explicit: 0,
      missing_metadata: 0,
      invalid_audio: 0,
      unlicensed: 0,
    };
    const normalized: CatalogTrack[] = [];
    for (const row of rows) {
      const outcome = this.normalizeTrack(row);
      if (outcome.track) normalized.push(outcome.track);
      else if (outcome.reason) rejected[outcome.reason] += 1;
    }

    const seenIds = new Set<string>();
    let duplicateTrackIdsRemoved = 0;
    const eligible = normalized.filter((track) => {
      if (seenIds.has(track.providerTrackId)) {
        duplicateTrackIdsRemoved += 1;
        return false;
      }
      seenIds.add(track.providerTrackId);
      return track.streamable && !track.explicit && isPermissiveLicense(track.license, track.licenseUrl);
    });
    console.info('[catalog:jamendo] track counts', {
      rawApiResults: rows.length,
      normalizedTracks: normalized.length,
      rejected,
      duplicateTrackIdsRemoved,
      eligiblePlayableTracks: eligible.length,
    });
    return {
      tracks: eligible,
      rawResults: rows.length,
      resultsCount: asNumber(result.headers?.results_count),
    };
  }

  private normalizeTrack(row: JamendoTrack): { track: CatalogTrack | null; reason?: RejectedTrackReason } {
    if (row.explicit === true) return { track: null, reason: 'explicit' };
    const trackId = asString(row.id);
    const title = asString(row.name);
    const artist = asString(row.artist_name);
    const audioUrl = safeHttpsUrl(row.audio);
    const licenseUrl = safeHttpOrHttpsUrl(row.license_ccurl);
    if (!trackId || !title || !artist) return { track: null, reason: 'missing_metadata' };
    if (!audioUrl) return { track: null, reason: 'invalid_audio' };
    if (!isPermissiveLicense(null, licenseUrl)) return { track: null, reason: 'unlicensed' };
    const tags = row.musicinfo?.tags ?? {};
    return {
      track: {
        id: `jamendo:${trackId}`,
        provider: 'jamendo',
        providerTrackId: trackId,
        providerArtistId: asString(row.artist_id),
        providerAlbumId: asString(row.album_id),
        title,
        artist,
        artistImage: null,
        album: asString(row.album_name),
        artwork: safeHttpsUrl(row.album_image) ?? safeHttpsUrl(row.image),
        duration: asNumber(row.duration),
        releaseDate: asString(row.releasedate),
        genres: asStringList(tags.genres),
        moods: [],
        tags: [...asStringList(tags.vartags), ...asStringList(tags.instruments)],
        popularity: asNumber(row.stats?.popularity_total) ?? asNumber(row.stats?.listens_total),
        language: 'en',
        sourceUrl: safeHttpsUrl(row.shareurl),
        license: licenseUrl,
        licenseUrl,
        musicBrainzReleaseId: null,
        audioUrl,
        streamable: true,
        explicit: false,
        lyrics: asString(row.lyrics),
      },
    };
  }

  private async request<T>(entity: string, params: Record<string, string>): Promise<T[]> {
    const result = await this.requestEnvelope<T>(entity, params);
    return result.results ?? [];
  }

  private async requestEnvelope<T>(
    entity: string,
    params: Record<string, string>,
  ): Promise<JamendoResponse<T>> {
    if (!this.configured) throw new ProviderError('Jamendo is not configured', this.name);
    const query = new URLSearchParams({ client_id: this.clientId, format: 'json', ...params });
    let response: { body: JamendoResponse<T>; status: number };
    try {
      response = await fetchJsonWithStatus<JamendoResponse<T>>(
        `${this.base}/${entity}/?${query}`,
        this.name,
      );
    } catch (error) {
      if (error instanceof ProviderError) {
        this.logFailedResponse(entity, error);
        throw new ProviderError(
          redactClientId(error.message, this.clientId) ?? 'Jamendo request failed',
          this.name,
          error.status,
        );
      }
      throw error;
    }
    const { body, status: httpStatus } = response;
    const rows = body.results ?? [];
    const errorMessage = redactClientId(asString(body.headers?.error_message), this.clientId);
    console.info('[catalog:jamendo] response', {
      entity,
      httpStatus,
      apiStatus: body.headers?.status ?? null,
      apiCode: body.headers?.code ?? null,
      errorMessage,
      resultsCount: asNumber(body.headers?.results_count),
      rawApiResults: rows.length,
    });
    if (body.headers?.status && body.headers.status.toLowerCase() !== 'success') {
      throw new ProviderError(errorMessage || 'Jamendo returned an API error', this.name);
    }
    return body;
  }

  private logFailedResponse(entity: string, error: ProviderError): void {
    let response: JamendoResponse<unknown> = {};
    try {
      response = JSON.parse(error.responseBody ?? '') as JamendoResponse<unknown>;
    } catch {
      // Non-JSON proxy error
    }
    console.info('[catalog:jamendo] response', {
      entity,
      httpStatus: error.status ?? null,
      apiStatus: response.headers?.status ?? null,
      apiCode: response.headers?.code ?? null,
      errorMessage: redactClientId(asString(response.headers?.error_message), this.clientId),
      resultsCount: asNumber(response.headers?.results_count),
      rawApiResults: Array.isArray(response.results) ? response.results.length : 0,
      requestError: redactClientId(error.message, this.clientId),
    });
  }
}

function redactClientId(message: string | null, clientId: string): string | null {
  return message && clientId ? message.split(clientId).join('[redacted]') : message;
}
