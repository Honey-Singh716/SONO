export type ProviderName = 'openverse' | 'archive' | 'audius' | 'jamendo';

export interface CatalogTrack {
  id: string;
  provider: ProviderName;
  providerTrackId: string;
  providerArtistId: string | null;
  providerAlbumId: string | null;
  title: string;
  artist: string;
  artistImage: string | null;
  album: string | null;
  artwork: string | null;
  duration: number | null;
  releaseDate: string | null;
  genres: string[];
  moods: string[];
  tags: string[];
  popularity: number | null;
  language: string | null;
  sourceUrl: string | null;
  license: string | null;
  licenseUrl: string | null;
  musicBrainzReleaseId: string | null;
  audioUrl: string | null;
  streamable: boolean;
  explicit: boolean;
  transcriptionEligible?: boolean;
  lyrics: string | null;
}

export interface ProviderArtist {
  id: string;
  provider: ProviderName;
  providerArtistId: string;
  name: string;
  image: string | null;
  url: string | null;
}

export interface ProviderAlbum {
  id: string;
  provider: ProviderName;
  providerAlbumId: string;
  providerArtistId: string | null;
  name: string;
  artist: string | null;
  artwork: string | null;
  releaseDate: string | null;
}

export interface CatalogProvider {
  readonly name: ProviderName;
  readonly configured: boolean;
  searchTracks(query: string, limit: number, offset: number): Promise<CatalogTrack[]>;
  trendingTracks(limit: number, offset: number): Promise<CatalogTrack[]>;
  getTrack(id: string): Promise<CatalogTrack | null>;
  getArtist(id: string): Promise<ProviderArtist | null>;
  getAlbum(id: string): Promise<ProviderAlbum | null>;
  getArtistTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]>;
  getAlbumTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]>;
  getStreamUrl(id: string): Promise<string | null>;
}

export interface CatalogResponse {
  items: CatalogTrack[];
  offset: number;
  limit: number;
  hasMore: boolean;
  providers: Record<ProviderName, 'available' | 'unavailable' | 'error' | 'skipped'>;
}
