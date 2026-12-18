import { cacheGet, cacheSet } from '../../database/universalDb.ts';
import type { CatalogTrack, ProviderAlbum, ProviderArtist } from '../../../../shared/types/index.ts';
import type { CatalogProvider } from '../catalog/catalog.types.ts';
import { asNumber, asString, asStringList, fetchJson, isPermissiveLicense, safeHttpsUrl } from './common.ts';

interface OpenverseAudio {
  id?: string;
  title?: string;
  creator?: string;
  creator_url?: string;
  url?: string;
  foreign_landing_url?: string;
  license?: string;
  license_version?: string;
  license_url?: string;
  category?: string;
  genres?: string[];
  tags?: Array<{ name?: string }>;
  duration?: number;
  thumbnail?: string;
  mature?: boolean;
  unstable__sensitivity?: string[];
  audio_set?: { title?: string; creator?: string; foreign_landing_url?: string };
  language?: string;
}

interface OpenverseResponse {
  results?: OpenverseAudio[];
}

export class OpenverseProvider implements CatalogProvider {
  readonly name = 'openverse' as const;
  readonly configured = true;
  private readonly base = 'https://api.openverse.org/v1/audio/';

  async searchTracks(query: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    const pageSize = Math.min(20, Math.max(1, limit));
    const page = Math.floor(offset / pageSize) + 1;
    const pageOffset = offset % pageSize;
    const params = new URLSearchParams({
      q: query || 'music',
      category: 'music',
      license: 'cc0,by,by-sa',
      mature: 'false',
      page: String(page),
      page_size: String(pageSize),
    });
    const response = await fetchJson<OpenverseResponse>(`${this.base}?${params}`, this.name);
    return (response.results ?? [])
      .map((row) => this.normalize(row))
      .filter((track): track is CatalogTrack => !!track)
      .slice(pageOffset, pageOffset + limit);
  }

  async trendingTracks(limit: number, offset: number): Promise<CatalogTrack[]> {
    return this.searchTracks('music', limit, offset);
  }

  async getTrack(id: string): Promise<CatalogTrack | null> {
    const cached = cacheGet<CatalogTrack>(`openverse:track:${id}`);
    if (cached) return cached;
    const response = await fetchJson<OpenverseAudio>(
      `${this.base}${encodeURIComponent(id)}/`,
      this.name,
    );
    const track = this.normalize(response);
    if (track) cacheSet(`openverse:track:${id}`, track, 24 * 60 * 60 * 1000);
    return track;
  }

  async getArtist(_id: string): Promise<ProviderArtist | null> { return null; }
  async getAlbum(_id: string): Promise<ProviderAlbum | null> { return null; }
  async getArtistTracks(_id: string, _limit: number, _offset: number): Promise<CatalogTrack[]> { return []; }
  async getAlbumTracks(_id: string, _limit: number, _offset: number): Promise<CatalogTrack[]> { return []; }

  async getStreamUrl(id: string): Promise<string | null> {
    const track = await this.getTrack(id);
    return track?.streamable ? safeHttpsUrl(track.audioUrl) : null;
  }

  private normalize(row: OpenverseAudio): CatalogTrack | null {
    const title = asString(row.title);
    const artist = asString(row.creator);
    const audioUrl = safeHttpsUrl(row.url);
    const license = asString(row.license)?.toLowerCase() ?? null;
    const licenseUrl = safeHttpsUrl(row.license_url);
    const text = `${title ?? ''} ${artist ?? ''} ${(row.tags ?? []).map((tag) => tag.name ?? '').join(' ')}`;
    const sensitive = row.mature === true
      || (row.unstable__sensitivity ?? []).some((value) => /explicit|mature/i.test(value));
    if (
      !row.id || !title || !artist || row.category !== 'music' || sensitive
      || /\b(?:fuck(?:ing|ed|er)?|shit|bitch(?:es)?|cunt|dickhead|motherfucker)\b/i.test(text)
      || /\b(?:podcast|interview|voicemail|sound effects?|ringtone|episode|speech)\b/i.test(title)
      || !audioUrl || !isPermissiveLicense(license, licenseUrl)
    ) return null;

    const durationValue = asNumber(row.duration);
    const duration = durationValue == null ? null : durationValue > 10_000 ? durationValue / 1000 : durationValue;
    const tags = (row.tags ?? []).map((tag) => asString(tag.name)).filter((tag): tag is string => !!tag);
    const audioSetTitle = asString(row.audio_set?.title);
    return {
      id: `openverse:${row.id}`,
      provider: this.name,
      providerTrackId: row.id,
      providerArtistId: null,
      providerAlbumId: null,
      title,
      artist,
      artistImage: null,
      album: audioSetTitle,
      artwork: safeHttpsUrl(row.thumbnail),
      duration,
      releaseDate: null,
      genres: asStringList(row.genres),
      moods: tags.filter((tag) => /chill|happy|sad|romantic|energetic|calm/i.test(tag)),
      tags,
      popularity: null,
      language: normalizeLanguage(row.language),
      sourceUrl: safeHttpsUrl(row.foreign_landing_url),
      license,
      licenseUrl,
      musicBrainzReleaseId: null,
      audioUrl,
      streamable: true,
      explicit: false,
      lyrics: null,
    };
  }
}

function normalizeLanguage(value: unknown): string | null {
  const language = asString(value)?.toLowerCase();
  return language === 'english' || language === 'en' || language === 'eng' ? 'en' : null;
}
