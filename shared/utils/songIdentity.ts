const NOISE_TAGS = /\s*[([]\s*(?:mp3\.pm|mp3juices?|spotidown|spotify[-_\s]?downloader|wapking|pagalworld|djpunjab|mr[-_\s]?jatt|official\s*(?:audio|video|music\s*video|lyric\s*video)?|lyrics?|hd|hq|320\s*kbps|256\s*kbps|192\s*kbps|128\s*kbps|kbps|explicit|clean|remaster(?:ed)?(?:\s*\d{4})?)\s*[)\]]/gi;
const AUDIO_EXT_SUFFIX = /\.(mp3|wav|flac|m4a|aac|ogg|opus|webm)$/i;
const UNKNOWN_ARTIST = /^(?:unknown|unknown\s+artist|various\s+artists?|none|n\/a)$/i;

export interface CleanSongMetadata {
  artist: string;
  title: string;
  normalizedArtist: string;
  normalizedTitle: string;
}

/**
 * Normalizes a song artist/title token for universal lyrics indexing and matching.
 */
export function normalizeSongToken(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Strips filename underscores, ripper tags (e.g. `(mp3.pm)`), and extracts `"Artist - Title"`
 * when artist metadata is missing or Unknown.
 */
export function cleanSongMetadata(input: { artist?: string | null; title?: string | null }): CleanSongMetadata {
  let rawTitle = (input.title ?? '').trim()
    .replace(AUDIO_EXT_SUFFIX, '')
    .replace(/_/g, ' ')
    .replace(NOISE_TAGS, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let rawArtist = (input.artist ?? '').trim()
    .replace(/_/g, ' ')
    .replace(NOISE_TAGS, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const dashMatch = rawTitle.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const right = dashMatch[2].trim();
    const leftNorm = normalizeSongToken(left);
    const artistNorm = normalizeSongToken(rawArtist);
    if (!rawArtist || UNKNOWN_ARTIST.test(rawArtist)) {
      rawArtist = left;
      rawTitle = right;
    } else if (artistNorm && (leftNorm === artistNorm || artistNorm.includes(leftNorm))) {
      rawTitle = right;
    }
  }

  if (UNKNOWN_ARTIST.test(rawArtist)) {
    rawArtist = '';
  }

  return {
    artist: rawArtist,
    title: rawTitle,
    normalizedArtist: normalizeSongToken(rawArtist),
    normalizedTitle: normalizeSongToken(rawTitle),
  };
}
