import { useEffect, useMemo, useRef, useState } from 'react';
import { lineAtTime } from '../lib/lrc';
import { useAudioFrame } from './useAudioFrame';
import {
  makeBody, stepBody, repel, physicsForSong, dropVelocity, prand,
  type Body,
} from '../physics/motion';
import AmbientField from './AmbientField';
import type { LyricLine } from '../types';
import { scopedKey } from '../lib/storage';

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
  font: 'sans', baseSize: 22, spacing: 1, palette: 'lagoon',
  speed: 1, intensity: 0.7, highlight: 'box',
};

const PALETTES: Record<WfPrefs['palette'], { bg: string; a: string; b: string }> = {
  lagoon: { bg: 'linear-gradient(165deg,#0a1c26 0%,#0e2a30 45%,#3a2417 100%)', a: '#8fd8d0', b: '#e8a05c' },
  ember: { bg: 'linear-gradient(165deg,#1c0d14 0%,#33182a 50%,#57230f 100%)', a: '#f0a868', b: '#d87a9c' },
  mono: { bg: 'linear-gradient(165deg,#101014 0%,#181820 55%,#241d16 100%)', a: '#e8ddc8', b: '#b8a888' },
  meadow: { bg: 'linear-gradient(165deg,#0a1a12 0%,#123322 50%,#2a3a1c 100%)', a: '#a8d8a0', b: '#e8c86e' },
};
const FONTS: Record<WfPrefs['font'], string> = {
  sans: "'Inter',system-ui,sans-serif",
  serif: "'Fraunces',Georgia,serif",
  black: "'Archivo Black','Arial Black',sans-serif",
};

function loadPrefs(): WfPrefs {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(scopedKey(LS_KEY)) || '{}') }; }
  catch { return DEFAULTS; }
}

const HOLD = 5.5;
const GOLDEN = 2.399963;

interface WordItem {
  text: string;
  start: number;
  end: number;
  lineEnd: number;
  gi: number;
  emphasis: boolean;
  slotX: number; // 0..1
  slotY: number;
  sizeMul: number;
}

/**
 * WORDFALL — physics-driven kinetic typography. Words are rigid-ish bodies:
 * they drop under gravity, spring-land on their anchor, keep angular
 * momentum, repel neighbours and settle with weight. Song tempo/intensity
 * scale gravity, stiffness and turbulence via physicsForSong().
 */
export default function Wordfall({ lyrics }: Props) {
  const audio = useAudioFrame();
  const t = audio.time;
  const [prefs, setPrefs] = useState<WfPrefs>(loadPrefs);
  const [cfgOpen, setCfgOpen] = useState(false);
  const parRef = useRef<HTMLDivElement>(null);
  const mouse = useRef({ x: 0, y: 0 });
  const bodiesRef = useRef(new Map<number, Body>());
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
    window.addEventListener('mousemove', mv);
    return () => window.removeEventListener('mousemove', mv);
  }, []);

  const idx = lineAtTime(lyrics, t);

  // ---- word list + stable slots (same windowing as before) ----
  const words = useMemo(() => {
    if (idx < 0) return [] as WordItem[];
    const out: WordItem[] = [];
    let gi = 0;
    const spacingEff = prefs.spacing * Math.min(1.25, Math.max(0.7, 1.28 - audio.motionSpeed * 0.32));
    for (let li = Math.max(0, idx - 1); li <= Math.min(lyrics.length - 1, idx + 1); li++) {
      const line = lyrics[li];
      const ws = line.words?.length
        ? line.words
        : [{ text: line.text, start: line.start, end: line.end }];
      for (const w of ws) {
        gi++;
        const isCurrentZone = li === idx || (li === idx + 1 && w.start <= t + 0.4);
        const alive = w.start - 0.25 <= t && t < line.end + HOLD;
        if (!alive || !(isCurrentZone || li === idx - 1)) continue;
        const ang = gi * GOLDEN + prand(gi) * 0.6;
        const rad = 7 + (gi % 11) * 4.2 * spacingEff;
        out.push({
          text: w.text, start: w.start, end: w.end,
          lineEnd: Number.isFinite(line.end) ? line.end : line.start + 4,
          gi,
          emphasis: w.text.length >= 6 || /^[A-Z]/.test(w.text),
          slotX: 0.5 + Math.cos(ang) * rad * 1.35 / 100,
          slotY: 0.46 + Math.sin(ang) * rad * 0.62 / 100,
          sizeMul: 0.72 + prand(gi * 3.7) * 0.85 + (w.text.length >= 6 || /^[A-Z]/.test(w.text) ? 0.35 : 0),
        });
      }
    }
    return out.slice(-18);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lyrics, idx, Math.floor(t * 3), prefs.spacing, audio.motionSpeed]);

  // ---- physics step (runs inside render; cheap: <=18 bodies) ----
  const now = performance.now();
  const dt = lastNow.current ? Math.min(0.1, (now - lastNow.current) / 1000) : 1 / 60;
  lastNow.current = now;
  // seek / restart detection -> respawn everything
  if (lastT.current >= 0 && (t < lastT.current - 0.4 || t - lastT.current > 0.9)) {
    bodiesRef.current.clear();
  }
  lastT.current = t;

  const phys = physicsForSong(audio.motionSpeed * prefs.speed, audio.motionIntensity);
  if (reduced.current) {
    phys.gravity = 0; phys.stiffness = 400; phys.damping = 0.7;
  }

  const alive = new Set<number>();
  const bodies: Body[] = [];
  for (const w of words) {
    alive.add(w.gi);
    let b = bodiesRef.current.get(w.gi);
    if (!b) {
      // spawn above the slot with a drop velocity
      const spawnY = Math.max(0.02, w.slotY - 0.28 - prand(w.gi * 1.3) * 0.2);
      b = makeBody(w.slotX + (prand(w.gi) - 0.5) * 0.12, spawnY, 0.055 + prand(w.gi * 5) * 0.02);
      const dv = dropVelocity(w.gi, audio.motionIntensity);
      b.vel = dv;
      b.rot = (prand(w.gi * 9) - 0.5) * 0.9;
      b.vrot = (prand(w.gi * 4) - 0.5) * 2.4 * audio.motionIntensity;
      b.rotTarget = (prand(w.gi * 2) - 0.5) * 0.22;
      bodiesRef.current.set(w.gi, b);
    }
    // anchor follows the stable slot (slight breathing)
    b.anchor.x = w.slotX + Math.sin(t * 0.5 + w.gi) * 0.006 * audio.motionIntensity;
    b.anchor.y = w.slotY + Math.cos(t * 0.4 + w.gi * 1.7) * 0.005 * audio.motionIntensity;
    bodies.push(b);
  }
  // drop stale bodies
  for (const k of bodiesRef.current.keys()) if (!alive.has(k)) bodiesRef.current.delete(k);

  repel(bodies, phys);
  for (const b of bodies) stepBody(b, phys, dt);

  // parallax drift (ref-driven, no re-render cost)
  useEffect(() => {
    const el = parRef.current;
    if (!el) return;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const { x, y } = mouse.current;
      const k = 10 * prefs.intensity;
      el.style.transform = `translate(${x * -k}px, ${y * -k}px)`;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [prefs.intensity]);

  const pal = PALETTES[prefs.palette];
  const beat = audio.beat;
  const bodyByGi = new Map(bodies.map((b, i) => [words[i].gi, b]));

  return (
    <div className="wordfall-wrap" style={{ background: pal.bg }}>
      <div className="wf-grain" />
      <AmbientField count={36} />
      <div className="wf-drift" ref={parRef}>
        {words.map((w) => {
          const b = bodyByGi.get(w.gi);
          if (!b) return null;
          const x = b.pos.x * 100;
          const y = b.pos.y * 100;
          const fontSize = prefs.baseSize * w.sizeMul;
          const born = t - w.start;
          const landed = born > 0.2;
          const beatKick = landed && born < 0.9 ? beat * 0.09 : 0;
          const singing = t >= w.start && t < w.end;

          const ex = Math.min(1, Math.max(0, (t - (w.lineEnd + HOLD - 1.4)) / 1.4));
          const exE = ex * ex;
          const opacity = Math.min(1, Math.max(0, born + 0.3) * 2.4) * (1 - exE) * Math.min(1, b.settled * 2 + 0.4);

          const blur = Math.max(0, (1 - b.settled)) * 4;
          const scale = (0.86 + b.settled * 0.14) * (1 + beatKick);

          return (
            <span
              key={w.gi}
              className={`wf-word ${w.emphasis ? 'em' : ''} ${singing ? 'singing' : ''} ${prefs.highlight !== 'none' ? `hl-${prefs.highlight}` : ''}`}
              style={{
                left: `${x}%`, top: `${y}%`,
                fontSize,
                fontFamily: FONTS[prefs.font],
                opacity,
                transform: `translate(-50%,-50%) rotate(${b.rot}rad) scale(${scale})`,
                filter: `blur(${blur}px)`,
                color: w.emphasis ? pal.b : '#efe9db',
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
      <div className="wf-vignette" />
      <button className="wf-cfg" onClick={() => setCfgOpen((v) => !v)}>Aa</button>
      {cfgOpen && (
        <div className="wf-panel">
          <label>Font
            <select value={prefs.font} onChange={(e) => setPrefs({ ...prefs, font: e.target.value as WfPrefs['font'] })}>
              <option value="sans">Sans</option><option value="serif">Serif</option><option value="black">Display</option>
            </select>
          </label>
          <label>Size {prefs.baseSize}px
            <input type="range" min={14} max={34} value={prefs.baseSize} onChange={(e) => setPrefs({ ...prefs, baseSize: +e.target.value })} />
          </label>
          <label>Spacing {prefs.spacing.toFixed(1)}
            <input type="range" min={0.6} max={1.6} step={0.1} value={prefs.spacing} onChange={(e) => setPrefs({ ...prefs, spacing: +e.target.value })} />
          </label>
          <label>Palette
            <select value={prefs.palette} onChange={(e) => setPrefs({ ...prefs, palette: e.target.value as WfPrefs['palette'] })}>
              <option value="lagoon">Lagoon</option><option value="ember">Ember</option>
              <option value="mono">Mono</option><option value="meadow">Meadow</option>
            </select>
          </label>
          <label>Speed {prefs.speed.toFixed(1)}×
            <input type="range" min={0.5} max={1.8} step={0.1} value={prefs.speed} onChange={(e) => setPrefs({ ...prefs, speed: +e.target.value })} />
          </label>
          <label>Motion {Math.round(prefs.intensity * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={prefs.intensity} onChange={(e) => setPrefs({ ...prefs, intensity: +e.target.value })} />
          </label>
          <label>Highlight
            <select value={prefs.highlight} onChange={(e) => setPrefs({ ...prefs, highlight: e.target.value as WfPrefs['highlight'] })}>
              <option value="none">None</option><option value="box">Box</option><option value="underline">Underline</option>
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
