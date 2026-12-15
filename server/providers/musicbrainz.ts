import { cacheGet, cacheSet } from '../db.ts';
import type { CatalogTrack } from '../types.ts';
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

const USER_AGENT = process.env.MUSICBRAINZ_USER_AGENT || 'Songwrap/0.1 (local music discovery)';
const CACHE_TTL = 30 * 24 * 60 * 60 * 1000;
let nextRequestAt = 0;

export async function enrichWithMusicBrainz(track: CatalogTrack): Promise<CatalogTrack> {
  const releaseId = track.musicBrainzReleaseId;
  if (!releaseId) return track;
  const cacheKey = `musicbrainz:release:${releaseId}`;
  const cachedRelease = cacheGet<{ value: MusicBrainzRelease | null }>(cacheKey);
  let release = cachedRelease?.value ?? null;
  if (!cachedRelease) {
    try {
      await respectRateLimit();
      release = await fetchJson<MusicBrainzRelease>(
        `https://musicbrainz.org/ws/2/release/${encodeURIComponent(releaseId)}?inc=artist-credits&fmt=json`,
        'musicbrainz',
        { 'User-Agent': USER_AGENT },
      );
      cacheSet(cacheKey, { value: release }, CACHE_TTL);
    } catch (error) {
      console.warn('MusicBrainz metadata enrichment failed:', error instanceof Error ? error.message : error);
      cacheSet(cacheKey, { value: null }, 5 * 60 * 1000);
      return track;
    }
  }
  if (!release || release.id?.toLowerCase() !== releaseId.toLowerCase()) return track;

  let artwork = track.artwork;
  if (!artwork) {
    const coverKey = `coverart:${releaseId}`;
    const cachedCover = cacheGet<{ value: string | null }>(coverKey);
    let cover = cachedCover?.value ?? null;
    if (!cachedCover) {
      try {
        const response = await fetchJson<CoverArtResponse>(
          `https://coverartarchive.org/release/${encodeURIComponent(releaseId)}`,
          'coverartarchive',
          { 'User-Agent': USER_AGENT },
        );
        const front = response.images?.find((image) => image.front)
          ?? response.images?.[0];
        const hasReusableRights = isPermissiveLicense(
          asString(front?.license),
          safeHttpsUrl(front?.license_url),
        );
        cover = hasReusableRights
          ? safeHttpsUrl(front?.thumbnails?.['500'] ?? front?.image)
          : null;
        cacheSet(coverKey, { value: cover }, CACHE_TTL);
      } catch (error) {
        console.warn('Cover Art Archive lookup failed:', error instanceof Error ? error.message : error);
        cover = null;
        cacheSet(coverKey, { value: null }, 5 * 60 * 1000);
      }
    }
    artwork = cover;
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

async function respectRateLimit(): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, nextRequestAt - now);
  nextRequestAt = Math.max(now, nextRequestAt) + 1100;
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
}
