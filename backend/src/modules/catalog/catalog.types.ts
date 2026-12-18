import type { CatalogTrack, ProviderAlbum, ProviderArtist, ProviderName } from '../../../../shared/types/index.ts';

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
