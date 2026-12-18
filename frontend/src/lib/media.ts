// Client-side media utilities: tag metadata, embedded artwork and waveform peaks.
// jsmediatags has no bundled types.
// @ts-expect-error untyped module, browser build avoids Node readers
import jsmediatags from 'jsmediatags/dist/jsmediatags.min.js';

export interface AudioMeta {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  /** embedded (unsynchronized) lyrics, e.g. ID3 USLT */
  lyrics?: string;
  /** data URL of embedded artwork, if present */
  artwork?: string;
}

const MAX_ART_BYTES = 4 * 1024 * 1024;

/** Formats jsmediatags can actually parse (ID3 / MP4 atoms / FLAC comments). */
const TAGGABLE = /\.(mp3|m4a|mp4|flac)$/i;

/** Read ID3/metadata tags from an audio file. Never throws, never hangs. */
export async function readAudioMeta(file: File): Promise<AudioMeta> {
  // WAV/OGG/AAC carry no tags jsmediatags understands — skip instantly
  // instead of waiting out the timeout.
  if (!TAGGABLE.test(file.name)) return {};
  // jsmediatags never calls back on some files — cap the wait. Valid tags
  // resolve in <100ms (header-only read), so 2.5s is generous.
  return Promise.race([
    new Promise<AudioMeta>((resolve) => {
      try {
        jsmediatags.read(file, {
        onSuccess: (tag: { tags?: Record<string, unknown> }) => {
          const t = (tag.tags ?? {}) as Record<string, any>;
          const meta: AudioMeta = {};
          const pick = (...keys: string[]) => {
            for (const k of keys) {
              const v = t[k];
              if (typeof v === 'string' && v.trim()) return v.trim();
            }
            return undefined;
          };
          meta.title = pick('title');
          meta.artist = pick('artist', 'albumartist', 'albumArtist');
          meta.album = pick('album');
          meta.year = pick('year', 'date');
          // embedded lyrics tags (USLT / unsynchronised lyrics; SYLT if reader supports it)
          const lyr = pick('lyrics', 'unsynchronised_lyrics', 'unsynchronized_lyrics');
          if (lyr && lyr.length > 10) meta.lyrics = lyr;
          const pic = t.picture as { data?: number[] | Uint8Array; format?: string } | undefined;
          if (pic?.data?.length) {
            const bytes = pic.data instanceof Uint8Array ? pic.data : new Uint8Array(pic.data);
            if (bytes.length <= MAX_ART_BYTES) {
              let bin = '';
              const CHUNK = 0x8000;
              for (let i = 0; i < bytes.length; i += CHUNK) {
                bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
              }
              meta.artwork = `data:${pic.format || 'image/jpeg'};base64,${btoa(bin)}`;
            }
          }
          resolve(meta);
        },
        onError: () => resolve({}),
        },
      );
    } catch {
      resolve({});
    }
    }),
    // cap — untagged/corrupt files must not stall the pipeline
    new Promise<AudioMeta>((resolve) => setTimeout(() => resolve({}), 2500)),
  ]);
}

/** Decode audio and return RMS peaks (0..1) — used for waveform display. */
export async function waveformPeaks(file: File, buckets = 160): Promise<number[]> {
  try {
    const ab = await file.arrayBuffer();
    const AC: typeof AudioContext =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    let buf: AudioBuffer;
    try {
      buf = await ctx.decodeAudioData(ab);
    } finally {
      void ctx.close?.();
    }
    const ch = buf.getChannelData(0);
    const per = Math.max(1, Math.floor(buf.length / buckets));
    const out = new Array<number>(buckets).fill(0);
    for (let b = 0; b < buckets; b++) {
      let sum = 0;
      const start = b * per;
      const end = Math.min(buf.length, start + per);
      // sample stride for speed on long files
      const stride = Math.max(1, Math.floor(per / 512));
      let n = 0;
      for (let i = start; i < end; i += stride) {
        const v = ch[i];
        sum += v * v;
        n++;
      }
      out[b] = n ? Math.sqrt(sum / n) : 0;
    }
    let mx = 1e-6;
    for (const v of out) mx = Math.max(mx, v);
    return out.map((v) => v / mx);
  } catch {
    return [];
  }
}

