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

interface OrbitPrefs {
  fontSize: number;
  speed: number;
  palette: 'celestial' | 'starlight' | 'aurora';
}

const GOLDEN = 0.6180339887;
const MAX_RING_WORDS = 8;
const LS_KEY = 'sw:orbit';

const DEFAULTS: OrbitPrefs = {
  fontSize: 24,
  speed: 1,
  palette: 'celestial',
};

const PALETTES: Record<OrbitPrefs['palette'], {
  bg: string;
  core: string;
  ring: string;
  text: string;
  active: string;
  activeBg: string;
  dot: string;
}> = {
  celestial: {
    bg: 'radial-gradient(ellipse 80% 75% at 50% 48%, rgba(46, 36, 20, 0.72) 0%, rgba(16, 14, 11, 0.92) 55%, #070605 100%)',
    core: 'radial-gradient(circle, rgba(232, 196, 120, 0.22) 0%, rgba(216, 162, 74, 0.06) 45%, transparent 72%)',
    ring: 'rgba(232, 196, 120, 0.14)',
    text: '#efe7d6',
    active: '#fff9ec',
    activeBg: 'rgba(232, 196, 120, 0.18)',
    dot: '#e8c478',
  },
  starlight: {
    bg: 'radial-gradient(ellipse 80% 75% at 50% 48%, rgba(20, 38, 62, 0.78) 0%, rgba(10, 16, 28, 0.94) 55%, #050810 100%)',
    core: 'radial-gradient(circle, rgba(143, 180, 232, 0.24) 0%, rgba(102, 154, 230, 0.07) 45%, transparent 72%)',
    ring: 'rgba(159, 211, 255, 0.15)',
    text: '#e4eef9',
    active: '#ffffff',
    activeBg: 'rgba(143, 196, 255, 0.2)',
    dot: '#9fd3ff',
  },
  aurora: {
    bg: 'radial-gradient(ellipse 80% 75% at 50% 48%, rgba(16, 48, 32, 0.76) 0%, rgba(9, 19, 14, 0.94) 55%, #050907 100%)',
    core: 'radial-gradient(circle, rgba(30, 215, 96, 0.2) 0%, rgba(127, 212, 168, 0.06) 45%, transparent 72%)',
    ring: 'rgba(127, 212, 168, 0.14)',
    text: '#e6f5ec',
    active: '#ffffff',
    activeBg: 'rgba(30, 215, 96, 0.2)',
    dot: '#7fd4a8',
  },
};

function loadPrefs(): OrbitPrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(scopedKey(LS_KEY)) || '{}') };
  } catch {
    return DEFAULTS;
  }
}

function visualWords(line: LyricLine): LyricWord[] {
  if (line.words?.length) return line.words;
  const parts = line.text.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return [];
  const lineEnd = Number.isFinite(line.end) && line.end > line.start
    ? line.end
    : line.start + Math.max(2, parts.length * 0.45);
  const span = Math.max(0.5, lineEnd - line.start);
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

function activeOrbitChunk(line: LyricLine, t: number): { words: LyricWord[]; chunkIndex: number } {
  const words = visualWords(line);
  if (words.length <= MAX_RING_WORDS) return { words, chunkIndex: 0 };
  const chunks: LyricWord[][] = [];
  for (let i = 0; i < words.length; i += MAX_RING_WORDS) {
    chunks.push(words.slice(i, i + MAX_RING_WORDS));
  }
  const idx = chunks.findIndex((c) => t <= c[c.length - 1].end + 0.05);
  const chosen = idx >= 0 ? idx : chunks.length - 1;
  return { words: chunks[chosen] ?? [], chunkIndex: chosen };
}

/**
 * ORBIT LETTERS — clean astronomical word constellations revolving evenly along
 * collision-free elliptical orbits, breathing smoothly with bass and vocal cues.
 */
export default function OrbitLetters({ lyrics, playing }: Props) {
  const audio = useAudioFrame();
  const t = audio.time;
  const [prefs, setPrefs] = useState<OrbitPrefs>(loadPrefs);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [pausedDrift, setPausedDrift] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    try { localStorage.setItem(scopedKey(LS_KEY), JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  useEffect(() => {
    if (playing) return;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      if (last) {
        const dt = Math.min(0.05, (now - last) / 1000);
        setPausedDrift((prev) => prev + dt * 0.25);
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setBox((prev) => Math.abs(prev.w - r.width) < 1 && Math.abs(prev.h - r.height) < 1
          ? prev
          : { w: r.width, h: r.height });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const idx = lineAtTime(lyrics, t);
  const lines = useMemo(() => {
    if (idx < 0) return [] as { line: LyricLine; lineIdx: number; past: boolean }[];
    const out: { line: LyricLine; lineIdx: number; past: boolean }[] = [];
    if (idx > 0) out.push({ line: lyrics[idx - 1], lineIdx: idx - 1, past: true });
    out.push({ line: lyrics[idx], lineIdx: idx, past: false });
    return out;
  }, [lyrics, idx]);

  const vt = t + pausedDrift;
  const energy = audio.energy;
  const pace = audio.section === 'chorus' ? 1.12 : audio.section === 'intro' || audio.section === 'outro' ? 0.78 : 1;
  const speed = 0.14 * prefs.speed * Math.min(1.25, Math.max(0.7, audio.motionSpeed)) * pace;
  const bassPulse = audio.bass * 0.45 + audio.beat * 0.45;
  const pal = PALETTES[prefs.palette];

  const innerScale = 1 + bassPulse * 0.045;
  const outerScale = 1 + energy * 0.03;

  return (
    <div className="orbit-wrap" ref={stageRef} style={{ background: pal.bg }}>
      <div className="orbit-core-glow" style={{ background: pal.core }} />
      <div
        className="orbit-ring orbit-ring-outer"
        style={{ borderColor: pal.ring, transform: `translate(-50%, -50%) scale(${outerScale.toFixed(4)})` }}
      />
      <div
        className="orbit-ring orbit-ring-inner"
        style={{ borderColor: pal.ring, transform: `translate(-50%, -50%) scale(${innerScale.toFixed(4)})` }}
      />
      <AmbientField count={26} />

      {lines.map(({ line, lineIdx, past }) => (
        <OrbitConstellation
          key={lineIdx}
          line={line}
          lineIdx={lineIdx}
          time={t}
          vt={vt}
          past={past}
          speed={speed}
          bassPulse={bassPulse}
          fontSize={prefs.fontSize}
          pal={pal}
          box={box}
        />
      ))}

      <OrbitParticles vt={vt} treble={audio.treble} energy={energy} dotColor={pal.dot} />

      <button className="wf-cfg" onClick={() => setCfgOpen((v) => !v)} title="Orbit appearance">Aa</button>
      {cfgOpen && (
        <div className="wf-panel">
          <label>Size {prefs.fontSize}px
            <input type="range" min={18} max={34} value={prefs.fontSize} onChange={(e) => setPrefs({ ...prefs, fontSize: +e.target.value })} />
          </label>
          <label>Orbit Speed {prefs.speed.toFixed(1)}×
            <input type="range" min={0.4} max={1.8} step={0.1} value={prefs.speed} onChange={(e) => setPrefs({ ...prefs, speed: +e.target.value })} />
          </label>
          <label>Palette
            <select value={prefs.palette} onChange={(e) => setPrefs({ ...prefs, palette: e.target.value as OrbitPrefs['palette'] })}>
              <option value="celestial">Celestial Gold</option>
              <option value="starlight">Starlight Blue</option>
              <option value="aurora">Emerald Aurora</option>
            </select>
          </label>
        </div>
      )}
    </div>
  );
}

function OrbitConstellation({
  line, lineIdx, time, vt, past, speed, bassPulse, fontSize, pal, box,
}: {
  line: LyricLine;
  lineIdx: number;
  time: number;
  vt: number;
  past: boolean;
  speed: number;
  bassPulse: number;
  fontSize: number;
  pal: (typeof PALETTES)[OrbitPrefs['palette']];
  box: { w: number; h: number };
}) {
  const { words, chunkIndex } = activeOrbitChunk(line, time);
  const count = words.length;
  if (!count) return null;

  const lineEnd = Number.isFinite(line.end) ? line.end : (words[count - 1]?.end ?? line.start + 4);
  const lineFadeIn = Math.min(1, Math.max(0.25, (time - line.start) / 0.45));
  const pastFade = past ? Math.max(0, 1 - (time - lineEnd) / 1.9) : 1;
  if (pastFade <= 0.01) return null;

  // Identify at most ONE active sung word so highlights stay crisp and focused
  let singingIdx = -1;
  if (!past) {
    for (let i = 0; i < count; i += 1) {
      if (time >= words[i].start - 0.04) singingIdx = i;
    }
  }

  // Unified constellation phase: all words share the same angular velocity -> ZERO collisions!
  const baseAngle = -Math.PI * 0.65 + (lineIdx % 3) * 0.28 + chunkIndex * 0.4;
  const phase = baseAngle + vt * speed * (past ? 0.55 : 1);
  const rx = (past ? 0.39 : count <= 3 ? 0.24 : 0.32) * (1 + bassPulse * 0.045);
  const ry = (past ? 0.33 : count <= 3 ? 0.20 : 0.27) * (1 + bassPulse * 0.045);

  return (
    <>
      {words.map((w, i) => {
        const angle = count === 1 ? 0 : phase + (i / count) * Math.PI * 2;
        const nx = count === 1 ? 0.5 : 0.5 + Math.cos(angle) * rx;
        const ny = count === 1 ? 0.5 : 0.5 + Math.sin(angle) * ry;

        const isSinging = i === singingIdx;
        const isSpoken = !past && singingIdx > i;
        const isHero = w.text.length >= 6 || i === 0;
        const tilt = Math.sin(angle) * 2.4; // subtle tangent-like tilt (-2.4deg..+2.4deg)
        const scale = (past ? 0.84 : isSinging ? 1.12 : isHero ? 1.03 : 0.96) * (1 + (isSinging ? bassPulse * 0.035 : 0));
        const wordCueAlpha = past ? 1 : time >= w.start - 0.08 ? 1 : 0.48;
        const alpha = lineFadeIn * pastFade * (past ? 0.28 : wordCueAlpha * (isSinging ? 1 : isSpoken ? 0.86 : 0.52));

        const posStyle = box.w > 0 && box.h > 0
          ? {
              left: 0,
              top: 0,
              transform: `translate3d(${(nx * box.w).toFixed(2)}px, ${(ny * box.h).toFixed(2)}px, 0) translate(-50%,-50%) rotate(${tilt.toFixed(2)}deg) scale(${scale.toFixed(4)})`,
            }
          : {
              left: `${(nx * 100).toFixed(2)}%`,
              top: `${(ny * 100).toFixed(2)}%`,
              transform: `translate3d(-50%,-50%,0) rotate(${tilt.toFixed(2)}deg) scale(${scale.toFixed(4)})`,
            };

        return (
          <span
            key={`${lineIdx}-${chunkIndex}-${i}`}
            className={`orbit-word ${isSinging ? 'orbit-singing' : ''} ${isHero ? 'em' : ''} ${past ? 'orbit-past' : ''}`}
            style={{
              ...posStyle,
              fontSize: `clamp(17px, ${(fontSize * (isHero ? 0.115 : 0.1)).toFixed(2)}vw, ${Math.round(fontSize * (isHero ? 1.12 : 1))}px)`,
              opacity: Math.max(0, Math.min(1, alpha)),
              color: isSinging ? pal.active : pal.text,
              backgroundColor: isSinging ? pal.activeBg : 'transparent',
              textShadow: isSinging
                ? `0 0 18px ${pal.dot}, 0 2px 14px rgba(0,0,0,0.65)`
                : undefined,
            }}
          >
            {w.text}
          </span>
        );
      })}
    </>
  );
}

function OrbitParticles({ vt, treble, energy, dotColor }: { vt: number; treble: number; energy: number; dotColor: string }) {
  const dots = useMemo(() => Array.from({ length: 16 }, (_, i) => ({
    r: 0.24 + ((i * GOLDEN) % 1) * 0.24,
    off: (i * GOLDEN) % 1,
    s: 0.6 + ((i * 0.37) % 1) * 0.55,
  })), []);
  return (
    <>
      {dots.map((d, i) => {
        const a = d.off * Math.PI * 2 + vt * 0.14 * d.s;
        const x = 50 + Math.cos(a) * d.r * 92;
        const y = 50 + Math.sin(a) * d.r * 74;
        const alpha = (0.14 + treble * 0.45 + energy * 0.12) * (0.5 + 0.5 * Math.sin(vt * 1.8 + i));
        return (
          <span
            key={i}
            className="orbit-dot"
            style={{
              left: `${x}%`,
              top: `${y}%`,
              opacity: Math.min(0.78, alpha),
              background: dotColor,
              boxShadow: `0 0 8px ${dotColor}`,
              transform: `translate(-50%,-50%) scale(${0.65 + treble * 0.75})`,
            }}
          />
        );
      })}
    </>
  );
}
