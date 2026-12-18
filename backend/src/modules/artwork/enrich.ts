import { cacheGet, cacheSet } from '../../database/universalDb.ts';
import { config } from '../../config/env.ts';
import { asString, fetchJson, isPermissiveLicense, safeHttpsUrl } from '../music-providers/common.ts';

const HIT_TTL = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL = 5 * 60 * 1000;

interface CacheWrap<T> { value: T | null }

const artistInFlight = new Map<string, Promise<string | null>>();
const albumInFlight = new Map<string, Promise<string | null>>();

export async function resolveArtistPhoto(artistName: string): Promise<string | null> {
  const name = artistName.trim();
  if (!name) return null;
  const key = `enrich:artist:${slug(name)}`;
  const cached = cacheGet<CacheWrap<string>>(key);
  if (cached) return cached.value;

  const pending = artistInFlight.get(key);
  if (pending) return pending;

  const work = (async () => {
    try {
      let image = await wikidataArtistImage(name);
      if (!image) image = await itunesArtistImage(name);
      cacheSet(key, { value: image }, image ? HIT_TTL : MISS_TTL);
      return image;
    } finally {
      artistInFlight.delete(key);
    }
  })();

  artistInFlight.set(key, work);
  return work;
}

export async function resolveAlbumArtwork(album: string, artist: string | null): Promise<string | null> {
  const name = album.trim();
  if (!name) return null;
  const key = `enrich:album:${slug(`${name}|${artist ?? ''}`)}`;
  const cached = cacheGet<CacheWrap<string>>(key);
  if (cached) return cached.value;

  const pending = albumInFlight.get(key);
  if (pending) return pending;

  const work = (async () => {
    try {
      let image = await itunesAlbumArtwork(name, artist);
      if (!image) image = await musicBrainzAlbumArtwork(name, artist);
      cacheSet(key, { value: image }, image ? HIT_TTL : MISS_TTL);
      return image;
    } finally {
      albumInFlight.delete(key);
    }
  })();

  albumInFlight.set(key, work);
  return work;
}

interface ItunesResult {
  artworkUrl100?: string;
  artistName?: string;
  collectionName?: string;
  trackName?: string;
}

async function itunesSearch(term: string, entity: string, limit = 3): Promise<ItunesResult[]> {
  try {
    const params = new URLSearchParams({ term, entity, limit: String(limit) });
    const res = await fetchJson<{ results?: ItunesResult[] }>(
      `https://itunes.apple.com/search?${params}`,
      'itunes',
    );
    return res.results ?? [];
  } catch {
    return [];
  }
}

function itunesArt(url: string | undefined, size = 600): string | null {
  if (!url) return null;
  return safeHttpsUrl(url.replace(/\/\d+x\d+bb\.(jpg|png)/, `/${size}x${size}bb.$1`));
}

async function itunesArtistImage(name: string): Promise<string | null> {
  const results = await itunesSearch(name, 'musicArtist');
  const best = results.find((r) => r.artistName && nameMatch(r.artistName, name)) ?? results[0];
  return itunesArt(best?.artworkUrl100);
}

async function itunesAlbumArtwork(album: string, artist: string | null): Promise<string | null> {
  const term = artist ? `${album} ${artist}` : album;
  const results = await itunesSearch(term, 'album');
  const best = results.find((r) =>
    r.collectionName && nameMatch(r.collectionName, album)
    && (!artist || (r.artistName && nameMatch(r.artistName, artist))),
  ) ?? results[0];
  return itunesArt(best?.artworkUrl100);
}

interface MbArtist { id?: string }
interface MbArtistSearch { artists?: MbArtist[] }
interface MbRelations { relations?: Array<{ type?: string; url?: { resource?: string } }> }
interface MbReleaseSearch { releases?: Array<{ id?: string }> }
interface WikidataEntity {
  entities?: Record<string, {
    claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>>;
  }>;
}

async function mbFetch<T>(path: string): Promise<T | null> {
  try {
    return await fetchJson<T>(`https://musicbrainz.org/ws/2/${path}`, 'musicbrainz', {
      'User-Agent': config.musicBrainzUserAgent,
    });
  } catch {
    return null;
  }
}

async function wikidataArtistImage(name: string): Promise<string | null> {
  let qid: string | null = null;
  const search = await mbFetch<MbArtistSearch>(
    `artist/?query=${encodeURIComponent(`artist:"${name}"`)}&fmt=json&limit=3`,
  );
  const mbid = search?.artists?.[0]?.id;
  if (mbid) {
    const detail = await mbFetch<MbRelations>(`artist/${encodeURIComponent(mbid)}?inc=url-rels&fmt=json`);
    const rel = detail?.relations?.find((r) => r.type === 'wikidata');
    const resource = rel?.url?.resource ?? '';
    const m = resource.match(/wikidata\.org\/(?:wiki|entity)\/(Q\d+)/i);
    if (m) qid = m[1];
  }
  if (!qid) {
    try {
      const found = await fetchJson<{ search?: Array<{ id?: string; label?: string }> }>(
        `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&format=json&limit=5`,
        'wikidata',
      );
      qid = found.search?.find((e) => e.id?.startsWith('Q'))?.id ?? null;
    } catch {
      return null;
    }
  }
  if (!qid) return null;

  let file: string | null = null;
  try {
    const entity = await fetchJson<WikidataEntity>(
      `https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`,
      'wikidata',
    );
    const p18 = entity.entities?.[qid]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
    file = asString(p18);
  } catch {
    return null;
  }
  if (!file) return null;
  return commonsThumb(file);
}

async function commonsThumb(fileName: string): Promise<string | null> {
  try {
    const params = new URLSearchParams({
      action: 'query',
      titles: `File:${fileName}`,
      prop: 'imageinfo',
      iiprop: 'url|extmetadata',
      iiurlwidth: '500',
      format: 'json',
    });
    const res = await fetchJson<{ query?: { pages?: Record<string, { imageinfo?: Array<{ thumburl?: string; url?: string; extmetadata?: Record<string, { value?: string }> }> }> } }>(
      `https://commons.wikimedia.org/w/api.php?${params}`,
      'commons',
    );
    const info = Object.values(res.query?.pages ?? {})[0]?.imageinfo?.[0];
    if (!info) return null;
    const license = info.extmetadata?.LicenseShortName?.value ?? '';
    if (!isPermissiveLicense(license, info.extmetadata?.LicenseUrl?.value ?? null)) return null;
    return safeHttpsUrl(info.thumburl ?? info.url);
  } catch {
    return null;
  }
}

async function musicBrainzAlbumArtwork(album: string, artist: string | null): Promise<string | null> {
  const query = artist ? `release:"${album}" AND artist:"${artist}"` : `release:"${album}"`;
  const search = await mbFetch<MbReleaseSearch>(
    `release/?query=${encodeURIComponent(query)}&fmt=json&limit=3`,
  );
  const releaseId = search?.releases?.find((r) => r.id)?.id;
  if (!releaseId) return null;
  try {
    const res = await fetchJson<{ images?: Array<{ front?: boolean; image?: string; thumbnails?: Record<string, string>; license?: string; license_url?: string }> }>(
      `https://coverartarchive.org/release/${encodeURIComponent(releaseId)}`,
      'coverartarchive',
      { 'User-Agent': config.musicBrainzUserAgent },
    );
    const front = res.images?.find((i) => i.front) ?? res.images?.[0];
    const rights = isPermissiveLicense(asString(front?.license), safeHttpsUrl(front?.license_url));
    return rights ? safeHttpsUrl(front?.thumbnails?.['500'] ?? front?.image) : null;
  } catch {
    return null;
  }
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
}

function nameMatch(candidate: string, query: string): boolean {
  const a = candidate.toLowerCase();
  const b = query.toLowerCase();
  return a === b || a.includes(b) || b.includes(a);
}
