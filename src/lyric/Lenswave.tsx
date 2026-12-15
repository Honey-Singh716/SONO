import { useEffect, useMemo, useRef, useState } from 'react';
import { lineAtTime } from '../lib/lrc';
import { useAudioFrame } from './useAudioFrame';
import type { LyricLine } from '../types';

interface Props {
  lyrics: LyricLine[];
  playing: boolean;
}

interface LensPrefs {
  distortion: number; // 0..1
  magnification: number; // 0.5..1.8 extra center zoom
  textSize: number; // base px
  spacing: number; // line gap multiplier
  palette: 'violet' | 'ember' | 'ocean';
  grain: number; // 0..1
  speed: number;
}

const LS_KEY = 'sw:lenswave';
const DEFAULTS: LensPrefs = {
  distortion: 0.55, magnification: 1.0, textSize: 64, spacing: 1,
  palette: 'violet', grain: 0.5, speed: 1,
};

const PALETTES: Record<LensPrefs['palette'], string> = {
  violet: 'radial-gradient(ellipse 90% 70% at 50% 40%, #3d1a5e 0%, #241040 45%, #120a24 100%)',
  ember: 'radial-gradient(ellipse 90% 70% at 30% 40%, #4a1e3a 0%, #2a1030 50%, #140a1e 100%)',
  ocean: 'radial-gradient(ellipse 90% 70% at 70% 40%, #123a4e 0%, #0e1e38 50%, #080e20 100%)',
};
const ACCENTS: Record<LensPrefs['palette'], string> = {
  violet: '#e8b8ff', ember: '#ffb08a', ocean: '#8ad8e8',
};

function loadPrefs(): LensPrefs {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(scopedKey(LS_KEY)) || '{}') }; }
  catch { return DEFAULTS; }
}

interface Unit { text: string; start: number; end: number; emphasis: boolean }

function unitsFor(lines: LyricLine[]): Unit[] {
  const out: Unit[] = [];
  for (const line of lines) {
    if (!line.words?.length) {
      out.push({
        text: line.text,
        start: line.start,
        end: line.end,
        emphasis: line.text.length >= 6,
      });
      continue;
    }
    const ws = line.words;
    // group into phrases of <=3 words
    for (let i = 0; i < ws.length; i += 3) {
      const grp = ws.slice(i, i + 3);
      out.push({
        text: grp.map((g) => g.text).join(' '),
        start: grp[0].start,
        end: grp[grp.length - 1].end,
        emphasis: grp.some((g) => g.text.length >= 6),
      });
    }
  }
  return out;
}

/**
 * LENSWAVE — three-line lyric composition viewed through a convex fisheye
 * lens. Text is rasterised once per phrase, then barrel-warped on canvas
 * each frame (separable horizontal + vertical magnification), so the centre
 * genuinely bulges while edges compress. Bass/beat drive the warp subtly.
 */
export default function Lenswave({ lyrics, playing }: Props) {
  const audio = useAudioFrame();
  const t = audio.time;
  const [prefs, setPrefs] = useState<LensPrefs>(loadPrefs);
  const [cfgOpen, setCfgOpen] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textKeyRef = useRef('');

  useEffect(() => {
    try { localStorage.setItem(scopedKey(LS_KEY), JSON.stringify(prefs)); } catch { /* ignore */ }
  }, [prefs]);

  const idx = lineAtTime(lyrics, t);

  // build phrase units around the active line
  const units = useMemo(() => {
    if (idx < 0) return [] as Unit[];
    const slice = lyrics.slice(Math.max(0, idx - 1), Math.min(lyrics.length, idx + 2));
    return unitsFor(slice);
  }, [lyrics, idx]);

  const activeUi = useMemo(() => {
    if (!units.length) return -1;
    let best = 0;
    for (let i = 0; i < units.length; i++) {
      if (units[i].start <= t) best = i;
      else break;
    }
    return best;
  }, [units, t]);

  const trio = useMemo(() => {
    const get = (i: number) => (i >= 0 && i < units.length ? units[i] : null);
    return { prev: get(activeUi - 1), cur: get(activeUi), next: get(activeUi + 1) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [units, activeUi, Math.floor(t * 2)]);

  // ---- rasterise the three rows to an offscreen canvas when content changes ----
  useEffect(() => {
    const key = `${trio.prev?.text}|${trio.cur?.text}|${trio.next?.text}|${prefs.textSize}|${prefs.spacing}`;
    if (key === textKeyRef.current) return;
    textKeyRef.current = key;

    const W = 1000, H = 460;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const x = c.getContext('2d');
    if (!x) return;
    x.clearRect(0, 0, W, H);
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    const cx = W / 2;
    const gap = 150 * prefs.spacing;
    const cy = H / 2;
    const accent = ACCENTS[prefs.palette];
    const row = (u: Unit | null, dy: number, size: number, alpha: number, weight: number) => {
      if (!u) return;
      x.save();
      x.globalAlpha = alpha;
      x.font = `${weight} ${size}px 'Fraunces', Georgia, serif`;
      const y = cy + dy;
      if (u.emphasis) {
        const w = x.measureText(u.text).width;
        x.fillStyle = accent;
        x.globalAlpha = alpha * 0.9;
        x.beginPath();
        x.roundRect(cx - w / 2 - 18, y - size * 0.62, w + 36, size * 1.24, size * 0.3);
        x.fill();
        x.globalAlpha = alpha;
        x.fillStyle = '#14101c';
      } else {
        x.fillStyle = '#f2ecdf';
      }
      x.fillText(u.text, cx, y);
      x.restore();
    };
    row(trio.prev, -gap, prefs.textSize * 0.62, 0.4, 400);
    row(trio.next, gap, prefs.textSize * 0.62, 0.4, 400);
    row(trio.cur, 0, prefs.textSize, 1, 560);
    textCanvasRef.current = c;
  });

  // ---- per-frame fisheye warp ----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(2, Math.floor(r.width * dpr));
      canvas.height = Math.max(2, Math.floor(r.height * dpr));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    // scratch canvases: placed (unwarped) -> horizontal warp -> vertical warp -> display
    const placed = document.createElement('canvas');
    const mid = document.createElement('canvas');
    const pctx = placed.getContext('2d');
    const mctx = mid.getContext('2d');
    if (!pctx || !mctx) return;
    // spring-smoothed focal point — the lens drifts with weight, not jitter
    const focus = { x: 0.5, y: 0.5 };

    const warp = () => {
      raf = requestAnimationFrame(warp);
      const textC = textCanvasRef.current;
      const W = canvas.width, H = canvas.height;
      if (!textC || W < 4 || H < 4) {
        ctx.clearRect(0, 0, W, H);
        return;
      }
      const snap = audioEngine.snapshot();
      const tt = snap.time;
      const strength = Math.min(1, (prefs.distortion + snap.bass * 0.25) * (0.75 + snap.motionIntensity * 0.5)) * (playing ? 1 : 0.4);
      const mag = (1 + prefs.magnification * 0.55 + snap.beat * 0.06 * prefs.speed * snap.motionSpeed);
      // focal point drifts gently; drift rate follows song tempo
      const drift = 0.21 * snap.motionSpeed;
      const tfx = 0.5 + Math.sin(tt * drift) * 0.02;
      const tfy = 0.5 + Math.cos(tt * drift * 0.8) * 0.02;
      focus.x += (tfx - focus.x) * 0.05;
      focus.y += (tfy - focus.y) * 0.05;
      const fX = focus.x * W, fY = focus.y * H;

      // place text canvas centred, slightly oversized
      const scale = Math.min(W / textC.width, H / textC.height) * 1.15;
      const dw = textC.width * scale, dh = textC.height * scale;
      const ox = (W - dw) / 2, oy = (H - dh) / 2;
      placed.width = W; placed.height = H;
      pctx.clearRect(0, 0, W, H);
      pctx.drawImage(textC, ox, oy, dw, dh);

      // pass 1: horizontal barrel (magnify centre column)
      mid.width = W; mid.height = H;
      mctx.clearRect(0, 0, W, H);
      const strips = 110;
      const sw = W / strips;
      const KH = strength * 0.85 * mag;
      for (let i = 0; i < strips; i++) {
        const dx = i * sw;
        const dxc = dx + sw / 2;
        const u = (dxc - fX) / Math.max(1, fX);
        const m = 1 + KH * Math.max(0, 1 - u * u);
        const scx = fX + (dxc - fX) / m;
        const ssw = sw / m;
        mctx.drawImage(placed, scx - ssw / 2, 0, ssw + 0.5, H, dx, 0, sw + 0.5, H);
      }

      // pass 2: vertical barrel (magnify centre row)
      ctx.clearRect(0, 0, W, H);
      const rows = 70;
      const sh = H / rows;
      const KV = strength * 0.6 * mag;
      for (let j = 0; j < rows; j++) {
        const dy = j * sh;
        const dyc = dy + sh / 2;
        const v = (dyc - fY) / Math.max(1, fY);
        const m = 1 + KV * Math.max(0, 1 - v * v);
        const scy = fY + (dyc - fY) / m;
        const ssh = sh / m;
        ctx.drawImage(mid, 0, scy - ssh / 2, W, ssh + 0.5, 0, dy, W, sh + 0.5);
      }
    };
    raf = requestAnimationFrame(warp);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trio.cur?.text, trio.prev?.text, trio.next?.text, prefs.distortion, prefs.magnification, prefs.speed, playing]);

  const accent = ACCENTS[prefs.palette];

  return (
    <div className="lenswave-wrap" style={{ background: PALETTES[prefs.palette] }}>
      <canvas ref={canvasRef} className="lenswave-canvas" />
      <div className="lenswave-glow" style={{ background: `radial-gradient(circle at 50% 50%, ${accent}22, transparent 60%)` }} />
      <div className="lenswave-grain" style={{ opacity: prefs.grain * 0.5 }} />
      <div className="lenswave-vignette" />
      <button className="lenswave-cfg" onClick={() => setCfgOpen((v) => !v)}>Aa</button>
      {cfgOpen && (
        <div className="lenswave-panel">
          <label>Distortion {Math.round(prefs.distortion * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={prefs.distortion}
              onChange={(e) => setPrefs({ ...prefs, distortion: +e.target.value })} />
          </label>
          <label>Magnification {prefs.magnification.toFixed(1)}×
            <input type="range" min={0.4} max={1.8} step={0.1} value={prefs.magnification}
              onChange={(e) => setPrefs({ ...prefs, magnification: +e.target.value })} />
          </label>
          <label>Text {prefs.textSize}px
            <input type="range" min={34} max={96} value={prefs.textSize}
              onChange={(e) => setPrefs({ ...prefs, textSize: +e.target.value })} />
          </label>
          <label>Spacing {prefs.spacing.toFixed(1)}
            <input type="range" min={0.6} max={1.6} step={0.1} value={prefs.spacing}
              onChange={(e) => setPrefs({ ...prefs, spacing: +e.target.value })} />
          </label>
          <label>Palette
            <select value={prefs.palette} onChange={(e) => setPrefs({ ...prefs, palette: e.target.value as LensPrefs['palette'] })}>
              <option value="violet">Violet</option><option value="ember">Ember</option><option value="ocean">Ocean</option>
            </select>
          </label>
          <label>Grain {Math.round(prefs.grain * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={prefs.grain}
              onChange={(e) => setPrefs({ ...prefs, grain: +e.target.value })} />
          </label>
          <label>Speed {prefs.speed.toFixed(1)}×
            <input type="range" min={0.4} max={1.8} step={0.1} value={prefs.speed}
              onChange={(e) => setPrefs({ ...prefs, speed: +e.target.value })} />
          </label>
        </div>
      )}
    </div>
  );
}

import { audioEngine } from '../audio/AudioEngine';
import { scopedKey } from '../lib/storage';
