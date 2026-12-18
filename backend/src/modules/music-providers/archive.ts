import { cacheGet, cacheSet } from '../../database/universalDb.ts';
import type { CatalogTrack, ProviderAlbum, ProviderArtist } from '../../../../shared/types/index.ts';
import type { CatalogProvider } from '../catalog/catalog.types.ts';
import { asNumber, asString, asStringList, fetchJson, isPermissiveLicense, safeHttpsUrl } from './common.ts';

interface ArchiveSearchResponse {
  response?: { docs?: ArchiveSearchDoc[] };
}

interface ArchiveSearchDoc {
  identifier?: string;
  title?: string;
  creator?: string | string[];
  language?: string;
  licenseurl?: string;
  year?: string | number;
  subject?: string | string[];
  downloads?: number;
}

interface ArchiveFile {
  name?: string;
  format?: string;
  size?: string | number;
  length?: string | number;
  private?: string | boolean | number;
  source?: string;
}

interface ArchiveMetadata {
  metadata?: Record<string, unknown>;
  files?: ArchiveFile[];
}

interface ArchiveCandidate {
  track: CatalogTrack;
  audioUrl: string;
}

const AUDIO_FORMATS = /^(mp3|mpeg|ogg vorbis|ogg|flac|wave|wav|m4a|aac|vbr mp3|opus)$/i;
const SKIP_TERMS = /\b(interview|podcast|lecture|audiobook|speech|sound effect|field recording|radio program|episode|season|s\d{1,2}\s*e\d{1,2})\b/i;
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class InternetArchiveProvider implements CatalogProvider {
  readonly name = 'archive' as const;
  readonly configured = true;
  private readonly base = 'https://archive.org';

  async searchTracks(query: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    const rows = 20;
    const page = Math.floor(offset / rows) + 1;
    const pageOffset = offset % rows;
    const q = archiveQuery(query);
    const params = new URLSearchParams({
      q,
      rows: String(rows),
      page: String(page),
      output: 'json',
    });
    for (const field of ['identifier', 'title', 'creator', 'language', 'licenseurl', 'year', 'subject', 'downloads']) {
      params.append('fl[]', field);
    }
    const response = await fetchJson<ArchiveSearchResponse>(
      `${this.base}/advancedsearch.php?${params}`,
      this.name,
    );
    const docs = (response.response?.docs ?? []).slice(pageOffset);
    const candidates = await mapConcurrent(docs, 3, async (doc) => {
      try {
        return await this.readItem(doc);
      } catch (error) {
        console.warn('Internet Archive item lookup failed:', error instanceof Error ? error.message : error);
        return [];
      }
    });
    return candidates.flat().map((candidate) => candidate.track).slice(0, limit);
  }

  async trendingTracks(limit: number, offset: number): Promise<CatalogTrack[]> {
    return this.searchTracks('music', limit, offset);
  }

  async getTrack(id: string): Promise<CatalogTrack | null> {
    const cached = cacheGet<CatalogTrack>(`archive:track:${id}`);
    if (cached) return cached;
    const [identifier, filename] = splitArchiveId(id);
    if (!identifier || !filename) return null;
    const candidates = await this.readItem({ identifier });
    return candidates.find((candidate) => candidate.track.providerTrackId === id)?.track ?? null;
  }

  async getArtist(_id: string): Promise<ProviderArtist | null> { return null; }
  async getAlbum(_id: string): Promise<ProviderAlbum | null> { return null; }

  async getArtistTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    return this.searchTracks(id, limit, offset);
  }

  async getAlbumTracks(id: string, limit: number, offset: number): Promise<CatalogTrack[]> {
    const candidates = await this.readItem({ identifier: id });
    return candidates.slice(offset, offset + limit).map((candidate) => candidate.track);
  }

  async getStreamUrl(id: string): Promise<string | null> {
    const track = await this.getTrack(id);
    if (!track?.streamable) return null;
    const [identifier, filename] = splitArchiveId(id);
    if (!identifier || !filename) return null;
    return safeHttpsUrl(`${this.base}/download/${encodeURIComponent(identifier)}/${encodeURIComponent(filename)}`);
  }

  private async readItem(doc: ArchiveSearchDoc): Promise<ArchiveCandidate[]> {
    const identifier = asString(doc.identifier);
    if (!identifier) return [];
    const key = `archive:item:${identifier}`;
    let response = cacheGet<ArchiveMetadata>(key);
    if (!response) {
      response = await fetchJson<ArchiveMetadata>(
        `${this.base}/metadata/${encodeURIComponent(identifier)}`,
        this.name,
      );
      cacheSet(key, response, 7 * 24 * 60 * 60 * 1000);
    }
    const metadata = response.metadata ?? {};
    const language = normalizeEnglish(doc.language ?? metadata.language);
    const creator = firstText(doc.creator ?? metadata.creator);
    const title = asString(doc.title ?? metadata.title);
    const licenseUrl = safeHttpsUrl(asString(doc.licenseurl ?? metadata.licenseurl ?? metadata.license_url));
    const license = asString(metadata.license ?? metadata.rights);
    const subjects = textList(doc.subject ?? metadata.subject);
    const fullTitle = [title, creator, ...subjects].join(' ');
    const isMusic = subjects.some((subject) => /music/i.test(subject))
      || /audio_music|netlabels/i.test(textList(metadata.collection).join(' '));
    if (
      language !== 'en' || !creator || !title || !isMusic || SKIP_TERMS.test(fullTitle)
      || !isPermissiveLicense(license, licenseUrl)
      || metadata.explicit === true || metadata.explicit === 'true'
    ) return [];

    const releaseId = findMusicBrainzReleaseId(metadata);
    const cover = findCoverFile(response.files ?? [], identifier);
    const audioFiles = (response.files ?? []).filter(isPlayableAudioFile);
    return audioFiles.map((file) => {
      const filename = asString(file.name);
      if (!filename) return null;
      const trackTitle = audioFiles.length === 1 ? title : filename.replace(/\.[^.]+$/, '').replace(/^\d+[\s._-]+/, '');
      const providerTrackId = `${identifier}::${filename}`;
      const audioUrl = `${this.base}/download/${encodeURIComponent(identifier)}/${encodeURIComponent(filename)}`;
      const track: CatalogTrack = {
        id: `archive:${providerTrackId}`,
        provider: this.name,
        providerTrackId,
        providerArtistId: null,
        providerAlbumId: identifier,
        title: trackTitle || title,
        artist: creator,
        artistImage: null,
        album: title,
        artwork: cover,
        duration: parseDuration(file.length ?? metadata.runtime),
        releaseDate: asString(doc.year ?? metadata.date),
        genres: subjects.filter((subject) => !/music/i.test(subject)).slice(0, 5),
        moods: [],
        tags: subjects,
        popularity: asNumber(doc.downloads),
        language,
        sourceUrl: `${this.base}/details/${encodeURIComponent(identifier)}`,
        license,
        licenseUrl,
        musicBrainzReleaseId: releaseId,
        audioUrl,
        streamable: true,
        explicit: false,
        lyrics: null,
      };
      cacheSet(`archive:track:${providerTrackId}`, track, 7 * 24 * 60 * 60 * 1000);
      return { track, audioUrl };
    }).filter((candidate): candidate is ArchiveCandidate => !!candidate);
  }
}

function archiveQuery(query: string): string {
  const base = 'mediatype:audio AND language:English AND subject:Music';
  const clean = query.trim().replace(/[\\"]/g, '');
  if (!clean || clean.toLowerCase() === 'music') return base;
  return `${base} AND (title:"${clean}" OR creator:"${clean}" OR subject:"${clean}")`;
}

function splitArchiveId(value: string): [string, string] {
  const separator = value.indexOf('::');
  if (separator < 1) return ['', ''];
  return [value.slice(0, separator), value.slice(separator + 2)];
}

function firstText(value: unknown): string | null {
  if (typeof value === 'string') return asString(value);
  return asStringList(value).join(', ') || null;
}

function textList(value: unknown): string[] {
  if (typeof value === 'string') return value.split(/[;,]/).map((part) => part.trim()).filter(Boolean);
  return asStringList(value);
}

function normalizeEnglish(value: unknown): string | null {
  const language = asString(value)?.trim().toLowerCase();
  return language === 'english' || language === 'en' || language === 'eng' ? 'en' : null;
}

function isPlayableAudioFile(file: ArchiveFile): boolean {
  const name = asString(file.name);
  if (!name || file.private === true || file.private === 'true' || file.private === 1 || file.private === '1') return false;
  const format = asString(file.format) ?? name.split('.').pop() ?? '';
  return AUDIO_FORMATS.test(format) && !/\.(xml|json|txt|torrent|m3u|jpg|png)$/i.test(name);
}

function findCoverFile(files: ArchiveFile[], identifier: string): string | null {
  const cover = files.find((file) => {
    const name = asString(file.name) ?? '';
    return /\.(jpg|jpeg|png|webp)$/i.test(name) && /cover|front|album|artwork/i.test(name);
  });
  const filename = asString(cover?.name);
  return filename
    ? safeHttpsUrl(`https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(filename)}`)
    : null;
}

function parseDuration(value: unknown): number | null {
  if (typeof value === 'string' && value.includes(':')) {
    const pieces = value.split(':').map(Number);
    if (pieces.every(Number.isFinite)) return pieces.reduce((total, part) => total * 60 + part, 0);
  }
  return asNumber(value);
}

function findMusicBrainzReleaseId(metadata: Record<string, unknown>): string | null {
  for (const key of ['musicbrainz_releaseid', 'musicbrainz_release_id', 'musicbrainz_albumid']) {
    const value = asString(metadata[key]);
    if (value && MBID.test(value)) return value;
  }
  return null;
}

async function mapConcurrent<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}
