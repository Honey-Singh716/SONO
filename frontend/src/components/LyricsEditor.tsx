import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import type { LyricLine } from '../types';

function fmt(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

function parseTs(v: string): number {
  // accepts "83.5", "1:23.5", "01:23.50"
  const parts = v.trim().split(':');
  if (parts.length === 2) return parseFloat(parts[0]) * 60 + parseFloat(parts[1]);
  return parseFloat(v) || 0;
}

/** Manual lyric editor: per-line start/end/text, add-at-playhead, save as verified manual lyrics. */
export default function LyricsEditor({ onClose }: { onClose: () => void }) {
  const { current, audio, updateTrack } = usePlayer();
  const [lines, setLines] = useState<LyricLine[]>(() =>
    (current?.lyrics ?? []).map((l) => ({ ...l, words: undefined }))
  );
  const [saved, setSaved] = useState(false);

  if (!current) return null;

  const set = (i: number, patch: Partial<LyricLine>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const addAtPlayhead = () => {
    const t = audio.time;
    const last = lines[lines.length - 1];
    const start = last && last.end > t ? last.end : t;
    setLines((ls) => [...ls, { start, end: start + 3, text: '' }].sort((a, b) => a.start - b.start));
  };

  const save = () => {
    const clean = lines
      .filter((l) => l.text.trim())
      .map((l) => ({ start: l.start, end: Math.max(l.end, l.start + 0.4), text: l.text.trim() }))
      .sort((a, b) => a.start - b.start);
    updateTrack(current.id, {
      lyrics: clean,
      lyricsText: undefined,
      lyricsStatus: 'manual',
      lyricsMeta: { source: 'manual', status: 'ready' },
      lyricsOffset: 0,
    });
    setSaved(true);
    setTimeout(onClose, 500);
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal lyric-editor" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Edit lyrics — {current.title}</h3>
          <button onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <div className="le-list">
          {lines.map((l, i) => (
            <div className="le-row" key={`${i}-${l.start}-${l.end}`}>
              <input
                className="le-ts" defaultValue={fmt(l.start)} title="Start (m:ss.cc)"
                onBlur={(e) => { const n = parseTs(e.target.value); if (!Number.isNaN(n)) set(i, { start: n }); }}
              />
              <input
                className="le-ts" defaultValue={fmt(l.end)} title="End (m:ss.cc)"
                onBlur={(e) => { const n = parseTs(e.target.value); if (!Number.isNaN(n)) set(i, { end: n }); }}
              />
              <input
                className="le-text" value={l.text} placeholder="Lyric text…"
                onChange={(e) => set(i, { text: e.target.value })}
              />
              <button className="le-del" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label="Delete line">
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          {!lines.length && <p className="dim" style={{ padding: '12px 2px' }}>No lines yet — add one at the playhead or paste LRC in the panel.</p>}
        </div>

        <div className="le-foot">
          <button className="ghost" onClick={addAtPlayhead}>
            <Plus size={13} /> Add line at {fmt(audio.time)}
          </button>
          <div style={{ flex: 1 }} />
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={saved}>
            {saved ? 'Saved ✓' : 'Save lyrics'}
          </button>
        </div>
      </div>
    </div>
  );
}
