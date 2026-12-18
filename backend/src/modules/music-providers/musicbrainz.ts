import { cacheGet, cacheSet } from '../../database/universalDb.ts';
import { config } from '../../config/env.ts';
import type { CatalogTrack } from '../../../../shared/types/index.ts';
import { asString, fetchJson, isPermissiveLicense, safeHttpsUrl } from './common.ts';

interface MusicBrainzRelease {
  id?: string;
  title?: string;
  date?: string;
  'artist-credit'?: Array<{ name?: string; artist?: { name?: string } }>;
}

interface CoverArtResponse {
  images?: Array<{
    front?: boolean;
    image?: string;
    thumbnails?: Record<string, string>;
    license?: string;
    license_url?: string;
  }>;
}

const CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
const inFlightReleases = new Map<string, Promise<MusicBrainzRelease | null>>();
const inFlightCovers = new Map<string, Promise<string | null>>();

export async function enrichWithMusicBrainz(track: CatalogTrack): Promise<CatalogTrack> {
  const releaseId = track.musicBrainzReleaseId;
  if (!releaseId) return track;

  const release = await getRelease(releaseId);
  if (!release || release.id?.toLowerCase() !== releaseId.toLowerCase()) return track;

  let artwork = track.artwork;
  if (!artwork) {
    artwork = await getCoverArt(releaseId);
  }

  const creditedArtist = release['artist-credit']
    ?.map((credit) => asString(credit.name) ?? asString(credit.artist?.name))
    .filter((name): name is string => !!name)
    .join('');

  return {
    ...track,
    album: track.album ?? asString(release.title),
    releaseDate: track.releaseDate ?? asString(release.date),
    artwork: artwork ?? null,
    artist: track.artist || creditedArtist || track.artist,
  };
}

async function getRelease(releaseId: string): Promise<MusicBrainzRelease | null> {
  const cacheKey = `musicbrainz:release:${releaseId}`;
  const cached = cacheGet<{ value: MusicBrainzRelease | null }>(cacheKey);
  if (cached) return cached.value;

  const pending = inFlightReleases.get(releaseId);
  if (pending) return pending;

  const work = (async () => {
    try {
      const release = await fetchJson<MusicBrainzRelease>(
        `https://musicbrainz.org/ws/2/release/${encodeURIComponent(releaseId)}?inc=artist-credits&fmt=json`,
        'musicbrainz',
        { 'User-Agent': config.musicBrainzUserAgent },
      );
      cacheSet(cacheKey, { value: release }, CACHE_TTL);
      return release;
    } catch (error) {
      console.warn('MusicBrainz metadata enrichment failed:', error instanceof Error ? error.message : error);
      cacheSet(cacheKey, { value: null }, 5 * 60 * 1000);
      return null;
    } finally {
      inFlightReleases.delete(releaseId);
    }
  })();

  inFlightReleases.set(releaseId, work);
  return work;
}

async function getCoverArt(releaseId: string): Promise<string | null> {
  const coverKey = `coverart:${releaseId}`;
  const cached = cacheGet<{ value: string | null }>(coverKey);
  if (cached) return cached.value;

  const pending = inFlightCovers.get(releaseId);
  if (pending) return pending;

  const work = (async () => {
    try {
      const response = await fetchJson<CoverArtResponse>(
        `https://coverartarchive.org/release/${encodeURIComponent(releaseId)}`,
        'coverartarchive',
        { 'User-Agent': config.musicBrainzUserAgent },
      );
      const front = response.images?.find((image) => image.front) ?? response.images?.[0];
      const hasReusableRights = isPermissiveLicense(
        asString(front?.license),
        safeHttpsUrl(front?.license_url),
      );
      const cover = hasReusableRights
        ? safeHttpsUrl(front?.thumbnails?.['500'] ?? front?.image)
        : null;
      cacheSet(coverKey, { value: cover }, CACHE_TTL);
      return cover;
    } catch (error) {
      console.warn('Cover Art Archive lookup failed:', error instanceof Error ? error.message : error);
      cacheSet(coverKey, { value: null }, 5 * 60 * 1000);
      return null;
    } finally {
      inFlightCovers.delete(releaseId);
    }
  })();

  inFlightCovers.set(releaseId, work);
  return work;
}
