import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { LocateFixed } from 'lucide-react';
import type { CSSProperties } from 'react';
import { lineAtTime } from '../lib/lrc';
import { useAudioFrame } from './useAudioFrame';
import AmbientField from './AmbientField';
import type { LyricLine, LyricWord } from '../types';
import { scopedKey } from '../lib/storage';

interface Props {
  lyrics: LyricLine[];
  playing: boolean;
}

interface ChatPrefs {
  incoming: string;
  outgoing: string;
  maxWidth: number;
  retention: number;
  fontSize: number;
  spacing: number;
}

const LS_KEY = 'sw:lyricchat';
const DEFAULTS: ChatPrefs = {
  incoming: '#1b2740',
  outgoing: '#c89b48',
  maxWidth: 52,
  retention: 30,
  fontSize: 17,
  spacing: 12,
};

const INCOMING_PRESETS = ['#1b2740', '#141c2e', '#1d2b33', '#241f33'];
const OUTGOING_PRESETS = ['#c89b48', '#b78937', '#d6aa59', '#3b82f6', '#2563eb', '#0ea5e9', '#6366f1', '#22c55e'];
function loadPrefs(): ChatPrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(scopedKey(LS_KEY)) || '{}') };
  } catch {
    return DEFAULTS;
  }
}

// ---------- reveal engine ----------

interface CharTimeline { times: number[]; total: number }

/** Per-character reveal timestamps for a line, cached per lyric. */
function charTimeline(line: LyricLine): CharTimeline {
  const text = line.text;
  const n = text.length;
  const words: LyricWord[] = line.words ?? [];

  // token spans in the raw text (whitespace preserved for slicing)
  const tokens: { s: number; e: number }[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) tokens.push({ s: m.index, e: m.index + m[0].length });

  const times = new Array<number>(n).fill(line.start);
  // chars finish ~18% before the word/line ends — reveal feels quicker
  const PACE = 0.82;
  if (words.length === tokens.length && tokens.length) {
    tokens.forEach((tok, i) => {
      const w = words[i];
      const len = tok.e - tok.s;
      const dur = Math.max(0.05, w.end - w.start) * PACE;
      for (let j = 0; j < len; j++) {
        times[tok.s + j] = w.start + ((j + 1) / len) * dur;
      }
    });
    // whitespace reveals at the end of the preceding word
    for (let i = 0; i < n; i++) {
      if (/\s/.test(text[i])) {
        let wt = line.start;
        for (const tk of tokens) {
          if (tk.e <= i) wt = times[tk.e - 1];
          else break;
        }
        times[i] = wt;
      }
    }
  } else times.fill(line.start);
  return { times, total: n };
}

/** how many characters should be visible at time t (binary search — times sorted) */
function revealedCount(tl: CharTimeline, t: number): number {
  const ts = tl.times;
  let lo = 0, hi = ts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// ---------- component ----------

export default function LyricChat({ lyrics }: Props) {
  const audio = useAudioFrame();
  const [prefs, setPrefs] = useState<ChatPrefs>(loadPrefs);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [browse, setBrowse] = useState(0);
  const feedRef = useRef<HTMLDivElement>(null);
  const browseRef = useRef(0);
  browseRef.current = browse;
  const tlCache = useRef(new Map<string, CharTimeline>());

  useEffect(() => {
    try { localStorage.setItem(scopedKey(LS_KEY), JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  const t = audio.time;
  const idx = lineAtTime(lyrics, t);

  const timelineFor = (l: LyricLine): CharTimeline => {
    const key = `${l.start}|${l.text}`;
    let tl = tlCache.current.get(key);
    if (!tl) {
      tl = charTimeline(l);
      tlCache.current.set(key, tl);
      if (tlCache.current.size > 400) tlCache.current.clear();
    }
    return tl;
  };

  // recent window — every bubble pre-rendered, reveal is per-character
  const messages = useMemo(() => {
    if (idx < 0) return [] as { line: LyricLine; g: number }[];
    const out: { line: LyricLine; g: number }[] = [];
    for (let i = Math.max(0, idx - 10); i <= idx; i++) {
      out.push({ line: lyrics[i], g: i });
    }
    return out;
  }, [lyrics, idx]);

  // wheel browsing
  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setBrowse((b) => Math.max(0, Math.min(800, b + e.deltaY * 0.6)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const lastKey = messages[messages.length - 1]?.line.start;
  useEffect(() => {
    if (browseRef.current > 4) return;
    setBrowse(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastKey]);

  return (
    <div className="chat-wrap">
      <div className="chat-bg" />
      <AmbientField count={30} />

      <div className="chat-feed" ref={feedRef}>
        <div
          className="chat-flow"
          style={{
            transform: `translateY(${browse}px)`,
            gap: `clamp(18px, calc(2.5cqh + ${prefs.spacing}px), 24px)`,
            width: '100%',
            maxWidth: '75%',
          }}
        >
          {messages.map(({ line: l, g }, i) => {
            if (t < l.start) return null; // nothing on screen until the vocal starts
            const side = g % 2 === 0 ? 'left' : 'right';
            const isCurrent = i === messages.length - 1;
            const tl = timelineFor(l);
            const revealed = revealedCount(tl, t);
            const lineEnd = Number.isFinite(l.end) ? l.end : l.start + 3.5;
            const done = revealed >= tl.total || t >= lineEnd + 0.6;
            const text = done ? l.text : l.text.slice(0, revealed);
            // dim messages that finished a while ago
            const sinceEnd = t - lineEnd;
            const fade = Math.max(0.18, Math.min(1, 1 - Math.max(0, sinceEnd - prefs.retention * 0.5) / (prefs.retention * 0.5)));
            // glow front tracks the reveal position
            const frac = tl.total ? revealed / tl.total : 0;
            const sheenX = -120 + frac * 240;
            const sheenOpacity = !done && revealed > 0 ? 0.7 : 0;
            const lit = !done && revealed > 0 ? Math.min(1, frac * 3) : 0;
            const bubbleColor = side === 'right' ? prefs.outgoing : prefs.incoming;
            const bubbleStyle = {
              '--chat-glass-color': bubbleColor,
              background: `color-mix(in srgb, ${bubbleColor} 30%, transparent)`,
              color: side === 'right' ? '#ffffff' : '#e8edf7',
              fontSize: prefs.fontSize,
              maxWidth: `${Math.min(prefs.maxWidth, 54)}%`,
              minHeight: '1.2em',
            } as CSSProperties & { '--chat-glass-color': string };
            return (
              <motion.div
                key={l.start}
                layout
                className={`chat-msg ${side} ${isCurrent ? 'current' : ''}`}
                style={bubbleStyle}
                initial={{ opacity: 0, y: 12 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  scale: 1 + (isCurrent ? audio.beat * 0.014 : 0),
                  // subtle beat-synced vibration on the live bubble
                  rotate: isCurrent ? Math.sin(t * 34) * audio.beat * 0.7 : 0,
                }}
                transition={{ type: 'spring', stiffness: 300, damping: 17, mass: 0.85 }}
              >
                <div className="chat-inner" style={{ opacity: fade, filter: lit > 0.02 ? `brightness(${1 + lit * 0.18})` : undefined }}>
                  <span className="chat-text">{text}</span>
                  <span
                    className="chat-sheen"
                    style={{ transform: `translateX(${sheenX}%)`, opacity: sheenOpacity }}
                  />
                </div>
                <span className="chat-tail" />
              </motion.div>
            );
          })}
        </div>
      </div>

      {browse > 4 && (
        <button className="chat-live" onClick={() => setBrowse(0)}>
          <LocateFixed size={13} /> Live lyrics
        </button>
      )}

      <div className="chat-meta">
        <span className="chat-section">{audio.section !== 'unknown' ? audio.section : ''}</span>
        <button className="chat-cfg" onClick={() => setCfgOpen((v) => !v)}>Aa</button>
      </div>
      {cfgOpen && (
        <div className="chat-panel">
          <label>Incoming bubbles
            <div className="swatches">
              {INCOMING_PRESETS.map((c) => (
                <button key={c} className={`swatch ${prefs.incoming === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setPrefs({ ...prefs, incoming: c })} />
              ))}
            </div>
          </label>
          <label>Outgoing bubbles
            <div className="swatches">
              {OUTGOING_PRESETS.map((c) => (
                <button key={c} className={`swatch ${prefs.outgoing === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setPrefs({ ...prefs, outgoing: c })} />
              ))}
            </div>
          </label>
          <label>Max bubble width {prefs.maxWidth}%
            <input type="range" min={35} max={70} value={prefs.maxWidth}
              onChange={(e) => setPrefs({ ...prefs, maxWidth: +e.target.value })} />
          </label>
          <label>Retention {prefs.retention}s
            <input type="range" min={10} max={60} value={prefs.retention}
              onChange={(e) => setPrefs({ ...prefs, retention: +e.target.value })} />
          </label>
          <label>Text {prefs.fontSize}px
            <input type="range" min={13} max={26} value={prefs.fontSize}
              onChange={(e) => setPrefs({ ...prefs, fontSize: +e.target.value })} />
          </label>
          <label>Spacing {prefs.spacing}px
            <input type="range" min={6} max={26} value={prefs.spacing}
              onChange={(e) => setPrefs({ ...prefs, spacing: +e.target.value })} />
          </label>
        </div>
      )}
    </div>
  );
}
