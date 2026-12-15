import { useMemo } from 'react';
import { lineAtTime } from '../lib/lrc';
import { useAudioFrame } from './useAudioFrame';
import { useLineWords } from './words';
import AmbientField from './AmbientField';
import type { LyricLine } from '../types';

interface Props {
  lyrics: LyricLine[];
  playing: boolean;
}

const GOLDEN = 0.6180339887;

/**
 * ORBIT LETTERS — words travel elliptical orbits around a central point.
 * Orbital speed follows audio energy; bass hits cause a controlled radius
 * expansion. Direction is constant — never flips per beat.
 */
export default function OrbitLetters({ lyrics, playing }: Props) {
  const audio = useAudioFrame();
  const t = audio.time;

  const idx = lineAtTime(lyrics, t);
  const lines = useMemo(() => {
    if (idx < 0) return [] as { line: LyricLine; ghost: boolean }[];
    const out: { line: LyricLine; ghost: boolean }[] = [];
    if (idx > 0) out.push({ line: lyrics[idx - 1], ghost: true });
    out.push({ line: lyrics[idx], ghost: false });
    return out;
  }, [lyrics, idx]);

  // visual clock: when paused, drift very slowly so the composition stays alive
  const vt = playing ? t : t + performance.now() / 100000;
  const energy = audio.energy;
  // song-adaptive pace: fast songs orbit quicker, slow songs drift; section shading
  const pace = audio.section === 'chorus' ? 1.14 : audio.section === 'intro' || audio.section === 'outro' ? 0.72 : audio.section === 'bridge' ? 0.9 : 1;
  const speed = (0.12 + energy * 0.25) * audio.motionSpeed * pace;
  const bassPulse = audio.bass * 0.5 + audio.beat * 0.5;

  return (
    <div className="orbit-wrap">
      <div className="orbit-scrim" />
      <AmbientField />
      {lines.map(({ line, ghost }) => (
        <OrbitLine
          key={line.start}
          line={line}
          time={t}
          vt={vt}
          ghost={ghost}
          speed={speed}
          bassPulse={bassPulse}
          energy={energy}
        />
      ))}
      <OrbitParticles vt={vt} treble={audio.treble} energy={energy} />
    </div>
  );
}

function OrbitLine({
  line, time, vt, ghost, speed, bassPulse, energy,
}: {
  line: LyricLine;
  time: number;
  vt: number;
  ghost: boolean;
  speed: number;
  bassPulse: number;
  energy: number;
}) {
  const words = useLineWords(line);
  const dur = Number.isFinite(line.end) ? Math.max(0.5, line.end - line.start) : 4;
  const p = Math.min(1, Math.max(0, (time - line.start) / dur));
  const lineFadeIn = Math.min(1, (time - line.start) / 0.7);
  const ghostFade = ghost ? Math.max(0, 1 - (time - (line.end === Infinity ? line.start + dur : line.end)) / 3.5) : 1;

  return (
    <>
      {words.map((w, i) => {
        // per-word timing window for emphasis
        const wp = Math.min(1, Math.max(0, (time - w.start) / Math.max(0.3, w.end - w.start)));
        const emphasized = w.text.length >= 6 || i % 3 === 0;
        const slot = ((i * GOLDEN) % 1) * Math.PI * 2;
        const angle = slot + vt * speed * (0.7 + energy * 0.5) * (0.82 + ((i * 0.618) % 1) * 0.36);
        const baseR = ghost ? 0.42 : emphasized ? 0.30 : 0.38;
        const r = baseR * (1 + bassPulse * 0.12) * (ghost ? 1.25 : 1);
        const x = 50 + Math.cos(angle) * r * 46; // % of wrap
        const y = 50 + Math.sin(angle) * r * 34;
        const rot = Math.sin(angle * 2 + i) * (emphasized ? 7 : 4);
        const scale = (ghost ? 0.82 : emphasized ? 1.12 : 0.96) * (1 + wp * 0.06) * (1 + bassPulse * 0.04);
        const alpha = lineFadeIn * ghostFade * Math.min(1, wp * 2.2) * (ghost ? 0.4 : 0.95);
        // sung-word glow: ramps in as the word is being performed
        const sungGlow = ghost ? 0 : Math.max(0, Math.min(1, (wp - 0.35) / 0.5));
        return (
          <span
            key={i}
            className={`orbit-word ${emphasized ? 'em' : ''} ${ghost ? 'ghost' : ''}`}
            style={{
              left: `${x}%`,
              top: `${y}%`,
              transform: `translate(-50%,-50%) rotate(${rot}deg) scale(${scale})`,
              opacity: alpha,
              color: sungGlow > 0.4 ? 'var(--accent)' : undefined,
              textShadow: sungGlow > 0.05
                ? `0 0 ${10 + sungGlow * 14}px color-mix(in srgb, var(--accent, #d8a24a) ${30 + sungGlow * 45}%, transparent)`
                : undefined,
            }}
          >
            {w.text}
          </span>
        );
      })}
      <span className="sr-only">{p}</span>
    </>
  );
}

function OrbitParticles({ vt, treble, energy }: { vt: number; treble: number; energy: number }) {
  const dots = useMemo(() => Array.from({ length: 14 }, (_, i) => ({
    r: 0.34 + ((i * GOLDEN) % 1) * 0.3,
    off: (i * GOLDEN) % 1,
    s: 0.7 + ((i * 0.37) % 1) * 0.6,
  })), []);
  return (
    <>
      {dots.map((d, i) => {
        const a = d.off * Math.PI * 2 + vt * 0.16 * d.s;
        const x = 50 + Math.cos(a) * d.r * 46;
        const y = 50 + Math.sin(a) * d.r * 34;
        const alpha = (0.12 + treble * 0.5 + energy * 0.1) * (0.5 + 0.5 * Math.sin(vt * 2 + i));
        return (
          <span
            key={i}
            className="orbit-dot"
            style={{ left: `${x}%`, top: `${y}%`, opacity: Math.min(0.8, alpha), transform: `translate(-50%,-50%) scale(${0.7 + treble * 0.9})` }}
          />
        );
      })}
    </>
  );
}
