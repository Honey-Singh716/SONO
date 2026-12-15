import type { LyricLine } from '../types';

// Parse LRC: [mm:ss.xx]text  (also accepts [mm:ss])
// Enhanced LRC word timestamps: [mm:ss.xx]first <mm:ss.xx>word <mm:ss.xx>word
export function parseLrc(input: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const re = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)/g;
  const toSec = (a: string, b: string, c?: string) =>
    parseInt(a, 10) * 60 + parseInt(b, 10) + (c ? parseInt(c.padEnd(3, '0'), 10) / 1000 : 0);
  // enhanced-LRC inline word tags: <mm:ss.xx> precedes each word
  const wordRe = /<\s*(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    const start = toSec(m[1], m[2], m[3]);
    const raw = m[4];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    wordRe.lastIndex = 0;
    const tagHits: { t: number; idx: number; len: number }[] = [];
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(raw)) !== null) {
      tagHits.push({ t: toSec(wm[1], wm[2], wm[3]), idx: wm.index, len: wm[0].length });
    }

    let line: LyricLine;
    if (tagHits.length >= 2) {
      const words: NonNullable<LyricLine['words']> = [];
      for (let i = 0; i < tagHits.length; i++) {
        const segStart = tagHits[i].idx + tagHits[i].len;
        const segEnd = i + 1 < tagHits.length ? tagHits[i + 1].idx : raw.length;
        const text = raw.slice(segStart, segEnd).replace(wordRe, '').trim();
        if (text) {
          words.push({
            text,
            start: tagHits[i].t,
            end: i + 1 < tagHits.length ? tagHits[i + 1].t : Infinity,
          });
        }
      }
      line = {
        start,
        end: 0,
        text: words.map((w) => w.text).join(' ') || trimmed.replace(wordRe, '').trim(),
        words: words.length ? words : undefined,
      };
    } else {
      line = { start, end: 0, text: trimmed.replace(wordRe, '').trim() };
    }
    if (line.text) lines.push(line);
  }
  lines.sort((a, b) => a.start - b.start);
  for (let i = 0; i < lines.length; i++) {
    lines[i].end = i + 1 < lines.length ? lines[i + 1].start : Infinity;
  }
  return lines;
}

export function serializeLrc(lines: LyricLine[]): string {
  return lines
    .map((l) => {
      const t = l.start;
      const mm = Math.floor(t / 60);
      const ss = Math.floor(t % 60);
      const cs = Math.floor((t % 1) * 100);
      return `[${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(cs).padStart(2, '0')}]${l.text}`;
    })
    .join('\n');
}

export function lineAtTime(lines: LyricLine[] | undefined, t: number): number {
  if (!lines || lines.length === 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

