import { useEffect, useMemo, useRef, useState } from 'react';
import { lineAtTime } from '../lib/lrc';
import { useAudioFrame } from './useAudioFrame';
import AmbientField from './AmbientField';
import type { LyricLine, LyricWord } from '../types';
import { scopedKey } from '../lib/storage';

interface Props {
  lyrics: LyricLine[];
  playing: boolean;
}

interface CodePrefs {
  fontSize: number;
  theme: 'crimson' | 'cyber' | 'amber';
  tilt: boolean;
  lowercase: boolean;
}

const LS_KEY = 'sw:codestyle';
const DEFAULTS: CodePrefs = {
  fontSize: 30,
  theme: 'crimson',
  tilt: true,
  lowercase: true,
};

const THEMES: Record<CodePrefs['theme'], {
  bg: string;
  glow: string;
  cursor: string;
  cursorShadow: string;
  kw: string;
  id: string;
  arg: string;
  punct: string;
}> = {
  crimson: {
    bg: 'radial-gradient(ellipse 85% 95% at 18% 45%, #152538 0%, #0d1624 46%, #070b12 100%)',
    glow: 'radial-gradient(ellipse 68% 76% at 86% 56%, rgba(222, 62, 44, 0.36) 0%, rgba(168, 38, 28, 0.16) 44%, transparent 74%)',
    cursor: '#ef3336',
    cursorShadow: '0 0 18px rgba(239, 51, 54, 0.72), 0 0 4px rgba(255, 110, 110, 0.85)',
    kw: '#7da2ff',
    id: '#e6eefb',
    arg: '#9fd3ff',
    punct: 'rgba(170, 194, 228, 0.56)',
  },
  cyber: {
    bg: 'radial-gradient(ellipse 85% 95% at 20% 45%, #0e2420 0%, #091618 48%, #050a0d 100%)',
    glow: 'radial-gradient(ellipse 65% 74% at 84% 55%, rgba(30, 215, 96, 0.25) 0%, rgba(20, 140, 82, 0.10) 45%, transparent 74%)',
    cursor: '#1ed760',
    cursorShadow: '0 0 18px rgba(30, 215, 96, 0.7)',
    kw: '#6ee7b7',
    id: '#e7f8ef',
    arg: '#93c5fd',
    punct: 'rgba(164, 212, 188, 0.55)',
  },
  amber: {
    bg: 'radial-gradient(ellipse 85% 95% at 18% 45%, #231914 0%, #151010 50%, #090708 100%)',
    glow: 'radial-gradient(ellipse 65% 74% at 84% 55%, rgba(236, 134, 52, 0.32) 0%, rgba(168, 72, 24, 0.14) 45%, transparent 74%)',
    cursor: '#f97316',
    cursorShadow: '0 0 18px rgba(249, 115, 22, 0.72)',
    kw: '#fbbf24',
    id: '#faf2e8',
    arg: '#fed7aa',
    punct: 'rgba(218, 192, 168, 0.56)',
  },
};

const KEYWORDS = new Set([
  'when', 'while', 'if', 'till', 'until', 'where', 'and', 'then', 'because',
  'for', 'let', 'so', 'but', 'or', 'oh', 'now', 'before', 'after', 'into', 'with',
]);

type TokenKind = 'kw' | 'id' | 'arg' | 'punct';

interface CodeToken {
  text: string;
  kind: TokenKind;
  start: number;
  end: number;
}

function loadPrefs(): CodePrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(scopedKey(LS_KEY)) || '{}') };
  } catch {
    return DEFAULTS;
  }
}

function timedWordsForLine(line: LyricLine): LyricWord[] {
  if (line.words?.length) return line.words;
  const parts = line.text.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  const lineEnd = Number.isFinite(line.end) && line.end > line.start
    ? line.end
    : line.start + Math.max(1.8, parts.length * 0.45);
  const span = Math.max(0.45, lineEnd - line.start);
  const weights = parts.map((p) => Math.max(2, p.length));
  const total = weights.reduce((a, b) => a + b, 0);
  let cursor = line.start;
  return parts.map((text, i) => {
    const share = (weights[i] / total) * span;
    const start = cursor;
    const end = i === parts.length - 1 ? lineEnd : start + share;
    cursor = end;
    return { text, start, end };
  });
}

function buildCodeTokens(line: LyricLine, lowercase: boolean): CodeToken[] {
  const words = timedWordsForLine(line);
  if (!words.length) return [];

  const tokens: CodeToken[] = [];
  const rawEndsSentence = /[.!?;,]$/.test(line.text.trim());

  words.forEach((word, index) => {
    const raw = word.text.trim();
    const cleaned = raw.replace(/^["']+|["']+$/g, '');
    const matchParen = cleaned.match(/^\(([^)]+)\)[.,;!?]*$/);
    const body = (matchParen ? matchParen[1] : cleaned).replace(/[.,;!?]+$/g, '');
    const formatted = lowercase ? body.toLowerCase() : body;
    if (!formatted) return;

    const wEnd = Number.isFinite(word.end) && word.end > word.start
      ? word.end
      : word.start + 0.35;

    if (matchParen) {
      tokens.push({ text: '(', kind: 'punct', start: word.start, end: word.start });
      tokens.push({ text: formatted, kind: 'arg', start: word.start, end: wEnd });
      tokens.push({ text: ')', kind: 'punct', start: wEnd, end: wEnd });
    } else {
      if (index > 0) {
        tokens.push({ text: '.', kind: 'punct', start: word.start, end: word.start });
      }
      const kind: TokenKind = KEYWORDS.has(formatted.toLowerCase()) ? 'kw' : 'id';
      tokens.push({ text: formatted, kind, start: word.start, end: wEnd });
    }
  });

  const last = tokens[tokens.length - 1];
  if (last && last.text !== ')' && (rawEndsSentence || words.length <= 4)) {
    tokens.push({ text: ';', kind: 'punct', start: last.end, end: last.end });
  }
  return tokens;
}

function sliceTokensAtTime(tokens: CodeToken[], t: number): {
  visible: { text: string; kind: TokenKind }[];
  isTyping: boolean;
} {
  if (!tokens.length) return { visible: [], isTyping: false };
  const visible: { text: string; kind: TokenKind }[] = [];
  let isTyping = false;

  for (const tok of tokens) {
    if (t < tok.start) break;
    if (tok.end <= tok.start || t >= tok.end) {
      visible.push({ text: tok.text, kind: tok.kind });
      continue;
    }
    const progress = Math.min(1, Math.max(0, (t - tok.start) / (tok.end - tok.start)));
    const chars = Math.max(1, Math.ceil(progress * tok.text.length));
    visible.push({ text: tok.text.slice(0, chars), kind: tok.kind });
    isTyping = true;
    break;
  }

  return { visible, isTyping };
}

/**
 * CODESTYLE — Lyrics formatted as dot-chained monospace code typed live under a glowing red block cursor.
 */
export default function CodeStyle({ lyrics }: Props) {
  const audio = useAudioFrame();
  const t = audio.time;
  const [prefs, setPrefs] = useState<CodePrefs>(loadPrefs);
  const [cfgOpen, setCfgOpen] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const mouseRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    try { localStorage.setItem(scopedKey(LS_KEY), JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  useEffect(() => {
    const mv = (e: MouseEvent) => {
      mouseRef.current = { x: e.clientX / window.innerWidth - 0.5, y: e.clientY / window.innerHeight - 0.5 };
    };
    window.addEventListener('mousemove', mv, { passive: true });
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const el = stageRef.current;
      if (!el) return;
      const { x, y } = mouseRef.current;
      const rx = prefs.tilt ? 6 + y * -2.2 : y * -1.4;
      const ry = prefs.tilt ? -4 + x * 2.4 : x * 1.4;
      const rz = prefs.tilt ? -1.4 : 0;
      el.style.transform = `perspective(1100px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) rotateZ(${rz}deg) translate3d(${(x * -8).toFixed(1)}px, ${(y * -8).toFixed(1)}px, 0)`;
    };
    raf = requestAnimationFrame(loop);
    return () => {
      window.removeEventListener('mousemove', mv);
      cancelAnimationFrame(raf);
    };
  }, [prefs.tilt]);

  const idx = lineAtTime(lyrics, t);
  const tokenizedLines = useMemo(
    () => lyrics.map((line) => buildCodeTokens(line, prefs.lowercase)),
    [lyrics, prefs.lowercase],
  );

  const visibleIndices = useMemo(() => {
    if (idx < 0) return [] as number[];
    const indices: number[] = [];
    if (idx >= 2) indices.push(idx - 2);
    if (idx >= 1) indices.push(idx - 1);
    indices.push(idx);
    return indices;
  }, [idx]);

  const theme = THEMES[prefs.theme];
  const colorFor = (kind: TokenKind) => theme[kind];

  return (
    <div className="codestyle-wrap" style={{ background: theme.bg }}>
      <div className="cs-ambient-glow" style={{ background: theme.glow }} />
      <div className="cs-grain" />
      <AmbientField count={20} />

      <div className="cs-stage" ref={stageRef}>
        <div
          className="cs-lines"
          style={{ fontSize: `clamp(19px, ${(prefs.fontSize * 0.1).toFixed(2)}vw, ${prefs.fontSize}px)` }}
        >
          {visibleIndices.length === 0 && (
            <div className="cs-line cs-depth-0">
              <span
                className="cs-cursor idle"
                style={{ background: theme.cursor, boxShadow: theme.cursorShadow }}
                aria-hidden="true"
              />
            </div>
          )}
          {visibleIndices.map((lineIndex) => {
            const tokens = tokenizedLines[lineIndex] ?? [];
            const depth = idx - lineIndex; // 0 = current, 1 = prev, 2 = older
            const isCurrent = depth === 0;
            const { visible, isTyping } = isCurrent
              ? sliceTokensAtTime(tokens, t)
              : { visible: tokens.map((tok) => ({ text: tok.text, kind: tok.kind })), isTyping: false };

            return (
              <div
                key={lineIndex}
                className={`cs-line cs-depth-${depth}`}
              >
                {visible.map((part, pi) => (
                  <span key={`${pi}-${part.kind}`} style={{ color: colorFor(part.kind) }}>
                    {part.text}
                  </span>
                ))}
                {isCurrent && (
                  <span
                    className={`cs-cursor ${isTyping ? 'typing' : 'idle'}`}
                    style={{ background: theme.cursor, boxShadow: theme.cursorShadow }}
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="cs-vignette" />
      <button className="wf-cfg" onClick={() => setCfgOpen((v) => !v)} title="CodeStyle appearance">Aa</button>
      {cfgOpen && (
        <div className="wf-panel">
          <label>Size {prefs.fontSize}px
            <input type="range" min={20} max={42} value={prefs.fontSize} onChange={(e) => setPrefs({ ...prefs, fontSize: +e.target.value })} />
          </label>
          <label>Palette
            <select value={prefs.theme} onChange={(e) => setPrefs({ ...prefs, theme: e.target.value as CodePrefs['theme'] })}>
              <option value="crimson">Crimson Slate</option>
              <option value="cyber">Cyber Emerald</option>
              <option value="amber">Amber Terminal</option>
            </select>
          </label>
          <label className="cs-check">
            <input type="checkbox" checked={prefs.tilt} onChange={(e) => setPrefs({ ...prefs, tilt: e.target.checked })} />
            <span>3D screen angle</span>
          </label>
          <label className="cs-check">
            <input type="checkbox" checked={prefs.lowercase} onChange={(e) => setPrefs({ ...prefs, lowercase: e.target.checked })} />
            <span>Lowercase identifiers</span>
          </label>
        </div>
      )}
    </div>
  );
}
