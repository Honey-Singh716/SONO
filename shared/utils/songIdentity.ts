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

const FEAT_CLAUSE = /\b(?:feat|ft|featuring|with)\.?\s+[^,;,)\]]+/gi;
/** Separators that end the primary credit ("A & B", "A, B", "A (DJ) Remix"). */
const CREDIT_SPLIT = /\s+(?:&|and|x|vs\.?)\s+|[,;()]|\[/i;

/**
 * Trailing version/edition qualifiers that do not change a song's lyrics
 * ("One Dance Radio Edit" == "One Dance"). Stripped only to build *additional*
 * match keys — the full normalized title is always included.
 */
const VERSION_TAIL_WORDS = new Set([
  'radio', 'edit', 'remix', 'mix', 'version', 'ver', 'single', 'album',
  'deluxe', 'edition', 'remaster', 'remastered', 'live', 'acoustic',
  'instrumental', 'clean', 'explicit', 'karaoke', 'reprise', 'interlude',
  'intro', 'outro', 'mono', 'stereo', 'anniversary', 'expanded', 'bonus',
  'flip', 'bootleg', 'mashup', 'vip', 'rework', 'radioedit', 'revisited',
]);

function stripFeatClauses(value: string): string {
  return value.replace(FEAT_CLAUSE, ' ');
}

function stripVersionTail(normalized: string): string {
  const tokens = normalized.split(' ').filter(Boolean);
  while (tokens.length > 1 && VERSION_TAIL_WORDS.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  return tokens.join(' ');
}

/**
 * Normalized match keys for a song title: the full title, the title without
 * parentheticals/featured-artist clauses, and the title with trailing version
 * qualifiers removed. Used only for *equality* comparisons — a hit on any key
 * means "same recording family", never a fuzzy/substring match.
 */
export function songTitleMatchKeys(title: string): string[] {
  const keys = new Set<string>();
  const add = (value: string) => {
    const normalized = normalizeSongToken(value);
    if (normalized) keys.add(normalized);
  };
  add(title);
  const noParens = title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  add(noParens);
  const noFeat = stripFeatClauses(noParens);
  add(noFeat);
  const base = stripVersionTail(normalizeSongToken(noFeat));
  if (base) keys.add(base);
  return [...keys];
}

/**
 * Normalized match keys for an artist/credit string: full credit plus the
 * credit with featured-artist clauses removed ("Drake feat. Wizkid" → "drake").
 */
export function songCreditMatchKeys(credit: string): string[] {
  const keys = new Set<string>();
  const add = (value: string) => {
    const normalized = normalizeSongToken(value);
    if (normalized) keys.add(normalized);
  };
  add(credit);
  add(stripFeatClauses(credit));
  // Primary credit only — everything before the first featured-artist clause
  // or credit separator ("Drake Feat. Wizkid & Kyla" → "drake").
  const primary = credit.split(FEAT_CLAUSE)[0].split(CREDIT_SPLIT)[0];
  add(primary);
  return [...keys];
}
