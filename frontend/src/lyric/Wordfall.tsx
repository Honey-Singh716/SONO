import { useEffect, useMemo, useRef, useState } from 'react';
import { lineAtTime } from '../lib/lrc';
import { useAudioFrame } from './useAudioFrame';
import { prand } from '../physics/motion';
import AmbientField from './AmbientField';
import type { LyricLine, LyricWord } from '../types';
import { scopedKey } from '../lib/storage';

interface WordMotionState {
  x: number;
  y: number;
  rot: number;
}

interface Props {
  lyrics: LyricLine[];
}

interface WfPrefs {
  font: 'sans' | 'serif' | 'black';
  baseSize: number;
  spacing: number;
  palette: 'lagoon' | 'ember' | 'mono' | 'meadow';
  speed: number;
  intensity: number;
  highlight: 'none' | 'box' | 'underline';
}

const LS_KEY = 'sw:wordfall';
const DEFAULTS: WfPrefs = {
  font: 'sans',
  baseSize: 31,
  spacing: 1,
  palette: 'lagoon',
  speed: 1,
  intensity: 0.7,
  highlight: 'box',
};

const PALETTES: Record<WfPrefs['palette'], { bg: string; shine: string; a: string; b: string }> = {
  lagoon: {
    bg: 'radial-gradient(ellipse 85% 75% at 44% 46%, rgba(36, 108, 138, 0.55) 0%, transparent 65%), radial-gradient(ellipse 55% 65% at 92% 62%, rgba(168, 106, 62, 0.42) 0%, transparent 62%), linear-gradient(150deg, #061822 0%, #0d364a 42%, #13445a 68%, #2e241d 100%)',
    shine: 'radial-gradient(ellipse 64% 52% at 52% 45%, rgba(145, 224, 248, 0.2), rgba(255, 198, 138, 0.1) 48%, transparent 74%)',
    a: '#dff2fa',
    b: '#ffffff',
  },
  ember: {
    bg: 'radial-gradient(ellipse 80% 70% at 45% 45%, rgba(122, 48, 86, 0.48) 0%, transparent 65%), linear-gradient(155deg, #160a10 0%, #2e1526 50%, #522312 100%)',
    shine: 'radial-gradient(ellipse 62% 50% at 50% 45%, rgba(255, 180, 140, 0.18), transparent 72%)',
    a: '#f7dfd4',
    b: '#ffffff',
  },
  mono: {
    bg: 'radial-gradient(ellipse 80% 70% at 48% 45%, rgba(86, 94, 112, 0.32) 0%, transparent 68%), linear-gradient(155deg, #0d0e12 0%, #171920 55%, #23201b 100%)',
    shine: 'radial-gradient(ellipse 62% 50% at 50% 45%, rgba(235, 240, 250, 0.14), transparent 72%)',
    a: '#ece8df',
    b: '#ffffff',
  },
  meadow: {
    bg: 'radial-gradient(ellipse 80% 70% at 46% 45%, rgba(44, 114, 78, 0.45) 0%, transparent 65%), linear-gradient(155deg, #081810 0%, #123624 50%, #2a3a1e 100%)',
    shine: 'radial-gradient(ellipse 62% 50% at 50% 45%, rgba(178, 238, 190, 0.18), transparent 72%)',
    a: '#e2f4e4',
    b: '#ffffff',
  },
};

const FONTS: Record<WfPrefs['font'], string> = {
  sans: "'Inter',system-ui,sans-serif",
  serif: "'Fraunces',Georgia,serif",
  black: "'Archivo Black','Arial Black',sans-serif",
};

function loadPrefs(): WfPrefs {
  try {
    const parsed = JSON.parse(localStorage.getItem(scopedKey(LS_KEY)) || '{}') as Partial<WfPrefs>;
    const clampedSize = typeof parsed.baseSize === 'number'
      ? Math.min(42, Math.max(22, parsed.baseSize))
      : DEFAULTS.baseSize;
    return { ...DEFAULTS, ...parsed, baseSize: clampedSize };
  } catch {
    return DEFAULTS;
  }
}

const MAX_PHRASE_WORDS = 6;
const LINE_EXIT_FADE = 0.36;

interface WordItem {
  key: string;
  text: string;
  start: number;
  end: number;
  phraseEnd: number;
  gi: number;
  emphasis: boolean;
  slotX: number; // 0..1
  slotY: number; // 0..1
  sizeMul: number;
  tiltTarget: number;
  exiting: boolean;
}

/** Visual-only phrase word splitting when an LRC line has no inline word tags. */
function visualWordsForLine(line: LyricLine): LyricWord[] {
  if (line.words?.length) return line.words;
  const tokens = line.text.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const lineEnd = Number.isFinite(line.end) && line.end > line.start
    ? line.end
    : line.start + Math.max(2.2, tokens.length * 0.48);
  const totalSpan = Math.max(0.6, lineEnd - line.start);
  const weights = tokens.map((tok) => Math.max(2, tok.length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  let cursor = line.start;
  return tokens.map((text, i) => {
    const share = (weights[i] / totalWeight) * totalSpan;
    const start = cursor;
    const end = i === tokens.length - 1 ? lineEnd : start + share;
    cursor = end;
    return { text, start, end };
  });
}

function splitIntoPhrases(words: LyricWord[]): LyricWord[][] {
  if (words.length <= MAX_PHRASE_WORDS) return words.length ? [words] : [];
  const chunks: LyricWord[][] = [];
  for (let i = 0; i < words.length; i += MAX_PHRASE_WORDS) {
    chunks.push(words.slice(i, i + MAX_PHRASE_WORDS));
  }
  return chunks;
}

/**
 * WORDFALL — smooth crystal-backdrop kinetic typography matching a natural
 * staggered lyric cascade with balanced word sizing and frosted active-word highlight.
 */
export default function Wordfall({ lyrics }: Props) {
  const audio = useAudioFrame();
  const t = audio.time;
  const [prefs, setPrefs] = useState<WfPrefs>(loadPrefs);
  const [cfgOpen, setCfgOpen] = useState(false);
  const parRef = useRef<HTMLDivElement>(null);
  const [boxSize, setBoxSize] = useState({ w: 0, h: 0 });
  const mouse = useRef({ x: 0, y: 0 });
  const bodiesRef = useRef(new Map<string, WordMotionState>());
  const lastT = useRef(-1);
  const lastNow = useRef(0);
  const reduced = useRef(false);

  useEffect(() => {
    try { localStorage.setItem(scopedKey(LS_KEY), JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  useEffect(() => {
    reduced.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mv = (e: MouseEvent) => {
      mouse.current = { x: e.clientX / window.innerWidth - 0.5, y: e.clientY / window.innerHeight - 0.5 };
    };
    window.addEventListener('mousemove', mv, { passive: true });
    const el = parRef.current;
    let ro: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      const updateSize = () => {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          setBoxSize((prev) =>
            Math.abs(prev.w - rect.width) < 1 && Math.abs(prev.h - rect.height) < 1
              ? prev
              : { w: rect.width, h: rect.height });
        }
      };
      updateSize();
      ro = new ResizeObserver(updateSize);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener('mousemove', mv);
      ro?.disconnect();
    };
  }, []);

  const idx = lineAtTime(lyrics, t);

  const words = useMemo(() => {
    if (idx < 0) return [] as WordItem[];
    const out: WordItem[] = [];

    const buildPhrase = (
      phraseWords: LyricWord[],
      lineIndex: number,
      chunkIndex: number,
      phraseEnd: number,
      exiting: boolean,
    ) => {
      const count = phraseWords.length;
      if (!count) return;
      const rowStep = Math.min(0.105, 0.42 / Math.max(1, count - 1)) * Math.min(1.2, Math.max(0.85, prefs.spacing));
      const startY = count === 1 ? 0.48 : 0.48 - ((count - 1) * rowStep) / 2;
      const dir = (lineIndex + chunkIndex) % 2 === 0 ? 1 : -1;

      phraseWords.forEach((w, wi) => {
        const gi = lineIndex * 100 + chunkIndex * 20 + wi + 1;
        // Clean, non-colliding staggered staircase matching calm editorial lyric cards
        const laneWave = count <= 2
          ? (wi === 0 ? -0.035 : 0.035) * dir
          : Math.sin((wi / Math.max(1, count - 1)) * Math.PI * 1.35 + (dir > 0 ? 0.35 : -0.35)) * 0.085
            + ((wi % 2 === 0 ? -1 : 1) * 0.032 * dir);
        const slotX = Math.min(0.64, Math.max(0.36, 0.5 + laneWave));
        const slotY = Math.min(0.74, Math.max(0.24, startY + wi * rowStep));

        // Balanced word scale: never too small, never too large
        const isShortConnector = w.text.length <= 3 && !/^[A-Z]/.test(w.text);
        const isHero = wi === 0 || w.text.length >= 7;
        const sizeMul = isHero
          ? 1.07 + prand(gi * 2.3) * 0.06
          : isShortConnector
            ? 0.91 + prand(gi * 2.7) * 0.05
            : 0.98 + prand(gi * 3.1) * 0.06;

        // Gentle cohesive upward-right editorial slant (~ -3.5deg ± 1deg)
        const tiltTarget = -0.055 + (prand(gi * 5.3) - 0.5) * 0.04;

        out.push({
          key: `${lineIndex}:${chunkIndex}:${wi}:${w.text}`,
          text: w.text,
          start: w.start,
          end: Number.isFinite(w.end) ? w.end : phraseEnd,
          phraseEnd,
          gi,
          emphasis: w.text.length >= 6 || /^[A-Z]/.test(w.text),
          slotX,
          slotY,
          sizeMul,
          tiltTarget,
          exiting,
        });
      });
    };

    const currentLine = lyrics[idx];
    const currentChunks = splitIntoPhrases(visualWordsForLine(currentLine));
    let activeChunkIdx = Math.max(
      0,
      currentChunks.findIndex((chunk) => t <= chunk[chunk.length - 1].end + 0.05),
    );
    if (activeChunkIdx < 0) activeChunkIdx = Math.max(0, currentChunks.length - 1);

    const activeChunk = currentChunks[activeChunkIdx] ?? [];
    const currentLineEnd = Number.isFinite(currentLine.end)
      ? currentLine.end
      : (activeChunk[activeChunk.length - 1]?.end ?? currentLine.start + 4);

    // Brief dissolve of the previous chunk/line for smooth natural transitions
    if (activeChunkIdx > 0) {
      const prevChunk = currentChunks[activeChunkIdx - 1];
      const prevEnd = prevChunk[prevChunk.length - 1].end;
      if (t - prevEnd <= LINE_EXIT_FADE) {
        buildPhrase(prevChunk, idx, activeChunkIdx - 1, prevEnd, true);
      }
    } else if (idx > 0) {
      const prevLine = lyrics[idx - 1];
      const prevChunks = splitIntoPhrases(visualWordsForLine(prevLine));
      const lastPrevChunk = prevChunks[prevChunks.length - 1];
      if (lastPrevChunk && t - currentLine.start <= LINE_EXIT_FADE) {
        buildPhrase(lastPrevChunk, idx - 1, prevChunks.length - 1, currentLine.start, true);
      }
    }

    if (activeChunk.length) {
      const chunkEnd = activeChunk[activeChunk.length - 1].end || currentLineEnd;
      buildPhrase(activeChunk, idx, activeChunkIdx, chunkEnd, false);
    }

    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lyrics, idx, Math.floor(t * 6), prefs.spacing]);

  // ---- calm critically-damped motion synced to vocals (never scatters/repels) ----
  const now = performance.now();
  const dt = lastNow.current ? Math.min(0.035, Math.max(0.004, (now - lastNow.current) / 1000)) : 1 / 60;
  lastNow.current = now;
  if (lastT.current >= 0 && (t < lastT.current - 0.4 || t - lastT.current > 1.2)) {
    bodiesRef.current.clear();
  }
  lastT.current = t;

  // Reveal words strictly on their vocal cue so fast/sped-up tracks never rush or clutter
  const visibleWords = words.filter(
    (w) => t >= w.start - 0.045 && (!w.exiting || t - w.phraseEnd <= LINE_EXIT_FADE),
  );

  // Pick at most ONE actively sung word per frame (latest matching cue) so highlights never overlap
  let singingKey: string | null = null;
  for (const w of visibleWords) {
    if (w.exiting) continue;
    if (t >= w.start - 0.045) singingKey = w.key;
  }

  const calmSpeed = Math.min(1.15, Math.max(0.6, prefs.speed));
  const posAlpha = reduced.current ? 1 : 1 - Math.exp(-8.5 * calmSpeed * dt);
  const rotAlpha = reduced.current ? 1 : 1 - Math.exp(-6.5 * calmSpeed * dt);
  const floatSpeed = 0.42 * calmSpeed;

  const alive = new Set<string>();
  const motionByKey = new Map<string, WordMotionState>();
  for (const w of visibleWords) {
    alive.add(w.key);
    let state = bodiesRef.current.get(w.key);
    if (!state) {
      // Soft, short entrance drop right above the resting slot (zero snap/fly-in)
      state = {
        x: w.slotX,
        y: Math.max(0.16, w.slotY - 0.018),
        rot: w.tiltTarget + (prand(w.gi * 9) - 0.5) * 0.02,
      };
      bodiesRef.current.set(w.key, state);
    }
    const targetX = w.slotX + Math.sin(t * floatSpeed + w.gi * 0.9) * 0.0028 * prefs.intensity;
    const exitDrift = w.exiting ? -0.022 : 0;
    const targetY = w.slotY + exitDrift + Math.cos(t * floatSpeed * 0.8 + w.gi * 1.3) * 0.0024 * prefs.intensity;

    state.x += (targetX - state.x) * posAlpha;
    state.y += (targetY - state.y) * posAlpha;
    state.rot += (w.tiltTarget - state.rot) * rotAlpha;
    motionByKey.set(w.key, state);
  }
  for (const k of bodiesRef.current.keys()) if (!alive.has(k)) bodiesRef.current.delete(k);

  useEffect(() => {
    const el = parRef.current;
    if (!el) return;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const { x, y } = mouse.current;
      const k = 9 * prefs.intensity;
      el.style.transform = `perspective(960px) rotateY(${x * 1.6 * prefs.intensity}deg) rotateX(${y * -1.6 * prefs.intensity}deg) translate3d(${x * -k}px, ${y * -k}px, 0)`;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [prefs.intensity]);

  const pal = PALETTES[prefs.palette];
  const beat = audio.beat;

  return (
    <div className="wordfall-wrap" style={{ background: pal.bg }}>
      <div className="wf-crystal-shine" style={{ background: pal.shine }} />
      <div className="wf-grain" />
      <AmbientField count={24} />
      <div className="wf-drift" ref={parRef}>
        {visibleWords.map((w) => {
          const b = motionByKey.get(w.key);
          if (!b) return null;
          const x = b.x * 100;
          const y = b.y * 100;
          const fontSize = `clamp(22px, ${(prefs.baseSize * w.sizeMul * 0.11).toFixed(2)}vw, ${Math.round(prefs.baseSize * w.sizeMul)}px)`;
          const born = t - (w.start - 0.045);
          const singing = w.key === singingKey;
          const spoken = !w.exiting && !singing && t > w.end;

          const rawEnter = Math.min(1, Math.max(0, born / 0.30));
          const enterProgress = 1 - Math.pow(1 - rawEnter, 3);
          const exitFade = w.exiting
            ? Math.max(0, 1 - (t - w.phraseEnd) / LINE_EXIT_FADE)
            : 1;
          const baseVisibility = w.exiting
            ? exitFade
            : enterProgress * (singing ? 1 : spoken ? 0.92 : 0.85);

          const beatPulse = singing ? beat * 0.02 * prefs.intensity : 0;
          const scale = (w.exiting ? 0.97 : 0.94 + enterProgress * 0.06) * (singing ? 1.025 + beatPulse : 1);
          const posStyle = boxSize.w > 0 && boxSize.h > 0
            ? {
                left: 0,
                top: 0,
                transform: `translate3d(${(b.x * boxSize.w).toFixed(2)}px, ${(b.y * boxSize.h).toFixed(2)}px, 0) translate(-50%,-50%) rotate(${b.rot.toFixed(4)}rad) scale(${scale.toFixed(4)})`,
              }
            : {
                left: `${x}%`,
                top: `${y}%`,
                transform: `translate3d(-50%,-50%,0) rotate(${b.rot.toFixed(4)}rad) scale(${scale.toFixed(4)})`,
              };

          return (
            <span
              key={w.key}
              className={`wf-word ${w.emphasis ? 'em' : ''} ${singing ? 'singing' : ''} ${spoken ? 'spoken' : ''} ${prefs.highlight !== 'none' ? `hl-${prefs.highlight}` : ''}`}
              style={{
                ...posStyle,
                fontSize,
                fontFamily: FONTS[prefs.font],
                opacity: Math.max(0, Math.min(1, baseVisibility)),
                color: singing && prefs.highlight === 'box' ? '#0d1921' : pal.a,
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
      <div className="wf-vignette" />
      <button className="wf-cfg" onClick={() => setCfgOpen((v) => !v)} title="Wordfall appearance">Aa</button>
      {cfgOpen && (
        <div className="wf-panel">
          <label>Font
            <select value={prefs.font} onChange={(e) => setPrefs({ ...prefs, font: e.target.value as WfPrefs['font'] })}>
              <option value="sans">Sans</option><option value="serif">Serif</option><option value="black">Display</option>
            </select>
          </label>
          <label>Size {prefs.baseSize}px
            <input type="range" min={22} max={42} value={prefs.baseSize} onChange={(e) => setPrefs({ ...prefs, baseSize: +e.target.value })} />
          </label>
          <label>Spacing {prefs.spacing.toFixed(1)}
            <input type="range" min={0.7} max={1.4} step={0.1} value={prefs.spacing} onChange={(e) => setPrefs({ ...prefs, spacing: +e.target.value })} />
          </label>
          <label>Palette
            <select value={prefs.palette} onChange={(e) => setPrefs({ ...prefs, palette: e.target.value as WfPrefs['palette'] })}>
              <option value="lagoon">Crystal Lagoon</option><option value="ember">Ember</option>
              <option value="mono">Mono</option><option value="meadow">Meadow</option>
            </select>
          </label>
          <label>Speed {prefs.speed.toFixed(1)}×
            <input type="range" min={0.6} max={1.6} step={0.1} value={prefs.speed} onChange={(e) => setPrefs({ ...prefs, speed: +e.target.value })} />
          </label>
          <label>Motion {Math.round(prefs.intensity * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={prefs.intensity} onChange={(e) => setPrefs({ ...prefs, intensity: +e.target.value })} />
          </label>
          <label>Highlight
            <select value={prefs.highlight} onChange={(e) => setPrefs({ ...prefs, highlight: e.target.value as WfPrefs['highlight'] })}>
              <option value="none">None</option><option value="box">Crystal Box</option><option value="underline">Underline</option>
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
