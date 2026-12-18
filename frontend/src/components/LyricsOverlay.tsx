import { lineAtTime } from '../lib/lrc';
import AmbientField from '../lyric/AmbientField';
import type { LyricLine, StyleId } from '../types';

interface Props {
  lyrics: LyricLine[] | undefined;
  time: number;
  style: StyleId;
  duration: number;
}

function WordLine({ line, time }: { line: LyricLine; time: number }) {
  const words = line.words ?? [];
  if (!words.length) {
    return <span className="lyric-word sung">{line.text}</span>;
  }
  return (
    <>
      {words.map((w, i) => {
        const active = time >= w.start;
        const sung = time >= w.end;
        return (
          <span key={i} className={`lyric-word ${sung ? 'sung' : ''} ${active && !sung ? 'active' : ''}`}>
            {w.text}
            {i < words.length - 1 ? ' ' : ''}
          </span>
        );
      })}
    </>
  );
}

export default function LyricsOverlay({ lyrics, time, style, duration }: Props) {
  if (!lyrics?.length) return null;
  const idx = lineAtTime(lyrics, time);
  if (idx < 0) {
    // before first line: show first line faded if close
    return null;
  }
  const line = lyrics[idx];
  const prev = idx > 0 ? lyrics[idx - 1] : null;
  const next = idx + 1 < lyrics.length ? lyrics[idx + 1] : null;
  const progress = line.end === Infinity ? 0 : Math.min(1, Math.max(0, (time - line.start) / Math.max(0.001, line.end - line.start)));

  return (
    <div className={`lyrics-overlay style-${style}`}>
      <AmbientField count={30} />
      {prev && (
        <div className="lyric-line prev">
          <WordLine line={prev} time={time} />
        </div>
      )}
      <div key={line.start} className="lyric-line current" style={{ opacity: 0.35 + progress * 0.65 }}>
        <WordLine line={line} time={time} />
      </div>
      {next && (
        <div className="lyric-line next">
          <WordLine line={next} time={time} />
        </div>
      )}
      {/* subtle progress hairline under current line */}
      <div className="lyric-progress">
        <div style={{ width: `${progress * 100}%` }} />
      </div>
      <span className="sr-only">{duration}</span>
    </div>
  );
}
