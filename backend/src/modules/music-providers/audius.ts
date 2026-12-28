import type { CatalogTrack, ProviderAlbum, ProviderArtist } from '../../../../shared/types/index.ts';
import type { CatalogProvider } from '../catalog/catalog.types.ts';
import { asNumber, asString, asStringList, fetchJson, ProviderError, safeHttpsUrl } from './common.ts';

interface AudiusEnvelope {
  data?: unknown;
}

interface AudiusTrack {
  id?: string;
  title?: string;
  duration?: number;
  release_date?: string;
  genre?: string;
  mood?: string;
  tags?: string;
  play_count?: number;
  permalink?: string;
  is_streamable?: boolean;
  is_explicit?: boolean | null;
  explicit?: boolean;
  artwork?: string | Record<string, string>;
  user?: {
    id?: string;
    name?: string;
    profile_picture?: string | Record<string, string>;
  };
  album?: { id?: string; title?: string; artwork?: string | Record<string, string> };
  album_id?: string;
}

interface AudiusUser {
  id?: string;
  name?: string;
  profile_picture?: string | Record<string, string>;
  handle?: string;
}

interface AudiusAlbum {
  id?: string;
  title?: string;
  artwork?: string | Record<string, string>;
  user?: { id?: string; name?: string };
  release_date?: string;
}

export class AudiusProvider implements CatalogProvider {
  readonly name = 'audius' as const;
  readonly configured: boolean;
  private readonly apiKey: string;
  private readonly bearerToken: string;
  private readonly base = process.env.AUDIUS_API_BASE_URL || 'https://api.audius.co/v1';

  constructor(
    apiKey = process.env.AUDIUS_API_KEY ?? '',
    bearerToken = process.env.AUDIUS_BEARER_TOKEN ?? '',
  ) {
    this.apiKey = apiKey.trim();
    this.bearerToken = bearerToken.trim();
    this.configured = true;
  }

  async searchTracks(query: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    const data = await this.request<AudiusTrack[]>('/tracks/search', {
      query,
      limit: String(limit),
      offset: String(offset),
      sort_method: 'relevant',
    });
    return data.map((row) => this.normalizeTrack(row)).filter((row): row is CatalogTrack => !!row);
  }

  async trendingTracks(limit: number, offset: number): Promise<CatalogTrack[]> {
    const data = await this.request<AudiusTrack[]>('/tracks/trending', {
      time: 'week',
      limit: String(limit),
      offset: String(offset),
    });
    return data.map((row) => this.normalizeTrack(row)).filter((row): row is CatalogTrack => !!row);
  }

  async getTrack(id: string): Promise<CatalogTrack | null> {
    const data = await this.request<AudiusTrack>('/tracks/' + encodeURIComponent(id));
    const row = Array.isArray(data) ? data[0] : data;
    return row ? this.normalizeTrack(row) : null;
  }

  async getArtist(id: string): Promise<ProviderArtist | null> {
    const data = await this.request<AudiusUser>('/users/' + encodeURIComponent(id));
    const user = Array.isArray(data) ? data[0] : data;
    if (!user?.id || !user.name) return null;
    return {
      id: `audius:${user.id}`,
      provider: 'audius',
      providerArtistId: user.id,
      name: user.name,
      image: imageUrl(user.profile_picture),
      url: user.handle ? `https://audius.co/${encodeURIComponent(user.handle)}` : null,
    };
  }

  async getAlbum(id: string): Promise<ProviderAlbum | null> {
    const data = await this.request<AudiusAlbum>('/albums/' + encodeURIComponent(id));
    const album = Array.isArray(data) ? data[0] : data;
    if (!album?.id || !album.title) return null;
    return {
      id: `audius:${album.id}`,
      provider: 'audius',
      providerAlbumId: album.id,
      providerArtistId: asString(album.user?.id),
      name: album.title,
      artist: asString(album.user?.name),
      artwork: imageUrl(album.artwork),
      releaseDate: asString(album.release_date),
    };
  }

  async getArtistTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    const data = await this.request<AudiusTrack[]>(`/users/${encodeURIComponent(id)}/tracks`, {
      limit: String(limit),
      offset: String(offset),
    });
    const rows = Array.isArray(data) ? data : [data];
    return rows.map((row) => this.normalizeTrack(row)).filter((row): row is CatalogTrack => !!row);
  }

  async getAlbumTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    const data = await this.request<AudiusTrack[]>(`/albums/${encodeURIComponent(id)}/tracks`, {
      limit: String(limit),
      offset: String(offset),
    });
    const rows = Array.isArray(data) ? data : [data];
    return rows.map((row) => this.normalizeTrack(row)).filter((row): row is CatalogTrack => !!row);
  }

  async getStreamUrl(id: string): Promise<string | null> {
    if (!this.configured) throw new ProviderError('Audius is not configured', this.name);
    const url = new URL(`${this.base}/tracks/${encodeURIComponent(id)}/stream`);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: this.headers(),
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
      });
    } catch (error) {
      throw new ProviderError(
        `Audius stream resolution failed: ${error instanceof Error ? error.message : 'network error'}`,
        this.name,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) return null;
      try {
        return safeHttpsUrl(new URL(location, url).toString());
      } catch {
        return null;
      }
    }
    if (response.ok) {
      const ct = (response.headers.get('content-type') ?? '').toLowerCase();
      await response.body?.cancel();
      if (!ct || ct.startsWith('audio/') || ct === 'application/octet-stream') {
        return safeHttpsUrl(response.url || url.toString());
      }
      return null;
    }
    throw new ProviderError(`Audius stream resolution failed (${response.status})`, this.name, response.status);
  }

  private normalizeTrack(row: AudiusTrack): CatalogTrack | null {
    if (row.is_explicit === true || row.explicit === true) return null;
    const id = asString(row.id);
    const title = asString(row.title);
    const artist = asString(row.user?.name);
    if (!id || !title || !artist) return null;
    const tags = asStringList(typeof row.tags === 'string' ? row.tags.split(',') : row.tags);
    return {
      id: `audius:${id}`,
      provider: 'audius',
      providerTrackId: id,
      providerArtistId: asString(row.user?.id),
      providerAlbumId: asString(row.album?.id) ?? asString(row.album_id),
      title,
      artist,
      artistImage: imageUrl(row.user?.profile_picture),
      album: asString(row.album?.title),
      artwork: imageUrl(row.artwork) ?? imageUrl(row.album?.artwork),
      duration: asNumber(row.duration),
      releaseDate: asString(row.release_date),
      genres: row.genre ? [row.genre] : [],
      moods: row.mood ? [row.mood] : [],
      tags,
      popularity: asNumber(row.play_count),
      language: null,
      sourceUrl: safeHttpsUrl(row.permalink),
      license: null,
      licenseUrl: null,
      musicBrainzReleaseId: null,
      audioUrl: null,
      streamable: row.is_streamable === true,
      explicit: false,
      lyrics: null,
    };
  }

  private async request<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    if (!this.configured) throw new ProviderError('Audius is not configured', this.name);
    const url = new URL(`${this.base}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const envelope = await fetchJson<AudiusEnvelope>(
      url.toString(),
      this.name,
      this.headers(),
    );
    if (envelope.data == null) throw new ProviderError('Audius response omitted its data field', this.name);
    return envelope.data as T;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    if (this.bearerToken) headers.Authorization = `Bearer ${this.bearerToken}`;
    return headers;
  }
}

function imageUrl(value: string | Record<string, string> | undefined): string | null {
  if (typeof value === 'string') return safeHttpsUrl(value);
  if (!value) return null;
  const preferred = value['1000x1000'] ?? value['480x480'] ?? value['150x150'];
  return safeHttpsUrl(preferred);
}
