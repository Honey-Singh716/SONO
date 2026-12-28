import type { AudioState, StyleId } from '../types';

export interface VisualOpts {
  intensity: number; // 0..1
  particleDensity: number; // 0..1
  effectsOn: boolean;
  accent: string;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  a: number;
  hue: number;
  seed: number;
}

export function mulberry(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeParticles(n: number, seed: number): Particle[] {
  const rnd = mulberry(seed);
  return Array.from({ length: n }, () => ({
    x: rnd(),
    y: rnd(),
    vx: (rnd() - 0.5) * 0.02,
    vy: (rnd() - 0.5) * 0.02 - 0.005,
    r: 0.6 + rnd() * 2.4,
    a: 0.25 + rnd() * 0.6,
    hue: rnd(),
    seed: rnd() * 1000,
  }));
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

export function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/* ---------- Offscreen Pre-Baked Caches (Eliminates 60fps Blur & Grain Lag) ---------- */

interface BlurMipmaps {
  soft: HTMLCanvasElement;
  medium: HTMLCanvasElement;
  deep: HTMLCanvasElement;
}

const blurCache = new WeakMap<HTMLImageElement, BlurMipmaps>();

function makeBlurredMipmap(img: HTMLImageElement, blurPx: number, maxDim = 320): HTMLCanvasElement {
  const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const w = aspect >= 1 ? maxDim : Math.max(32, Math.round(maxDim * aspect));
  const h = aspect >= 1 ? Math.max(32, Math.round(maxDim / aspect)) : maxDim;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const bctx = cv.getContext('2d');
  if (bctx) {
    // Expand edge pixels slightly so blur never pulls transparent borders inward
    bctx.filter = `blur(${blurPx}px)`;
    bctx.drawImage(img, -blurPx, -blurPx, w + blurPx * 2, h + blurPx * 2);
  }
  return cv;
}

function getBlurredImage(img: HTMLImageElement, blur: number): HTMLImageElement | HTMLCanvasElement {
  if (blur <= 0.5 || !img.complete || img.naturalWidth <= 0) return img;
  let maps = blurCache.get(img);
  if (!maps) {
    maps = {
      soft: makeBlurredMipmap(img, 5, 360),
      medium: makeBlurredMipmap(img, 12, 280),
      deep: makeBlurredMipmap(img, 24, 220),
    };
    blurCache.set(img, maps);
  }
  return blur >= 14 ? maps.deep : blur >= 5 ? maps.medium : maps.soft;
}

let grainTile: HTMLCanvasElement | null = null;
function getGrainTile(): HTMLCanvasElement {
  if (grainTile) return grainTile;
  const cv = document.createElement('canvas');
  cv.width = 160;
  cv.height = 160;
  const gctx = cv.getContext('2d');
  if (gctx) {
    const rnd = mulberry(991);
    for (let i = 0; i < 650; i++) {
      gctx.fillStyle = rnd() > 0.5 ? 'rgba(255,248,236,0.065)' : 'rgba(15,10,5,0.075)';
      gctx.fillRect(rnd() * 160, rnd() * 160, 1.5, 1.5);
    }
  }
  grainTile = cv;
  return cv;
}

const DREAM_STARS = (() => {
  const rnd = mulberry(7);
  return Array.from({ length: 110 }, (_, i) => ({
    x: rnd(),
    y: rnd(),
    speed: 0.5 + rnd() * 1.4,
    phase: i * 0.73,
    size: rnd() > 0.8 ? 2 : 1.3,
  }));
})();

export function drawArt(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  w: number,
  h: number,
  zoom = 1,
  blur = 0,
  alpha = 1,
  title = '',
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  if (img && img.complete && img.naturalWidth > 0) {
    const source = getBlurredImage(img, blur);
    const sw = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
    const sh = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
    const scale = Math.max(w / sw, h / sh) * zoom;
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#1c1813');
    g.addColorStop(1, '#09090b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(240,230,210,0.09)';
    ctx.font = `600 ${Math.min(w, h) * 0.2}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((title || '?').slice(0, 1).toUpperCase(), w / 2, h / 2);
  }
  ctx.restore();
}

export function vignette(ctx: CanvasRenderingContext2D, w: number, h: number, strength = 0.55) {
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.34, w / 2, h / 2, Math.max(w, h) * 0.78);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

export interface VisualRenderCtx {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  t: number; // visual clock
  audio: AudioState;
  art: HTMLImageElement | null;
  title: string;
  opts: VisualOpts;
  particles: Particle[];
  seed: number;
}

const I = (o: VisualOpts) => o.intensity;
const PD = (o: VisualOpts) => o.particleDensity;

// ---------- A. Cinematic Poster ----------
function cinematic(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  const pulse = audio.beat * I(opts);
  const zoom = 1.07 + Math.sin(t * 0.14) * 0.025 + pulse * 0.022 + audio.bass * 0.018;

  // Crisp base + softly breathing optical depth layer (pre-baked blur -> 60fps!)
  drawArt(ctx, art, w, h, zoom, 0, 0.88, title);
  const depthAlpha = Math.min(0.65, 0.18 + audio.bass * 0.35 + pulse * 0.18);
  drawArt(ctx, art, w, h, zoom * 1.04, 8, depthAlpha, title);

  // Subtle volumetric anamorphic sweep across center
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const beamX = w * (0.5 + Math.sin(t * 0.18) * 0.28);
  const glow = ctx.createRadialGradient(beamX, h * 0.96, 0, beamX, h * 0.88, Math.max(w, h) * 0.72);
  glow.addColorStop(0, rgba(opts.accent, 0.22 + audio.bass * 0.26 + pulse * 0.14));
  glow.addColorStop(0.5, rgba(opts.accent, 0.06 + audio.mid * 0.08));
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Horizontal anamorphic flare streak on beats
  if (pulse > 0.12) {
    const flare = ctx.createLinearGradient(0, h * 0.48, w, h * 0.48);
    flare.addColorStop(0, 'rgba(0,0,0,0)');
    flare.addColorStop(0.5, rgba(opts.accent, pulse * 0.16));
    flare.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = flare;
    ctx.fillRect(0, h * 0.42, w, h * 0.12);
  }
  ctx.restore();

  drawDust(c, Math.floor(65 * PD(opts) + 18), 0.55);
  vignette(ctx, w, h, 0.62);
}

// ---------- B. Dreamscape ----------
function dreamscape(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#091120');
  g.addColorStop(0.55, '#121829');
  g.addColorStop(1, '#080b12');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Soft aurora clouds
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const nebulaColors = ['#3b5485', '#7b4c6f', '#3c7a6e', '#5b4b8a'];
  for (let i = 0; i < 4; i++) {
    const bx = w * (0.5 + Math.sin(t * 0.09 + i * 1.7) * 0.34);
    const by = h * (0.34 + Math.cos(t * 0.07 + i * 2.1) * 0.25);
    const br = Math.min(w, h) * (0.34 + i * 0.05 + audio.mid * 0.11);
    const rg = ctx.createRadialGradient(bx, by, 0, bx, by, br);
    rg.addColorStop(0, rgba(nebulaColors[i], 0.16 + audio.mid * 0.12 + audio.beat * 0.05));
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();

  // Twinkling stars (precomputed, zero per-frame RNG)
  for (const s of DREAM_STARS) {
    const sx = ((s.x + t * 0.002) % 1) * w;
    const sy = s.y * h;
    const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * s.speed + s.phase));
    ctx.fillStyle = `rgba(232,240,255,${0.32 * tw * (0.45 + audio.treble)})`;
    ctx.fillRect(sx, sy, s.size, s.size);
  }

  // Luminous soft-bloom backdrop behind artwork (no heavy shadowBlur)
  const haloR = Math.min(w, h) * (0.46 + audio.bass * 0.16);
  const halo = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, haloR);
  halo.addColorStop(0, rgba(opts.accent, 0.28 + audio.bass * 0.26));
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  drawArt(ctx, art, w, h, 1.02 + Math.sin(t * 0.12) * 0.02, 5, 0.72, title);
  drawParticles(c, Math.floor(110 * PD(opts) + 20), 0.68);
  vignette(ctx, w, h, 0.5);
}

// ---------- C. Typography Flow ----------
function typography(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, opts } = c;
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, w, h);

  // Subtle radial core
  const core = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.6);
  core.addColorStop(0, rgba(opts.accent, 0.08 + audio.bass * 0.14));
  core.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, w, h);

  const words = ['SOUND', 'LIGHT', 'VERSE', 'CHORUS', 'ECHO', 'RHYTHM', 'PULSE'];
  const rnd = mulberry(42);
  for (let i = 0; i < 7; i++) {
    const speed = (0.45 + rnd() * 0.65) * (0.65 + audio.energy * I(opts));
    const y = ((rnd() * h + t * speed * 24) % (h + 200)) - 100;
    const x = w * (0.14 + rnd() * 0.72) + Math.sin(t * 0.35 + i) * 34 * I(opts);
    const size = 44 + rnd() * 88;
    const alpha = 0.055 + audio.energy * 0.075 + (i === Math.floor(t * 0.55) % 7 ? audio.beat * 0.14 : 0);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.sin(t * 0.22 + i * 2) * 0.14 * I(opts));
    ctx.font = `800 ${size}px 'Archivo Black', 'Arial Black', sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = i % 2 ? rgba(opts.accent, alpha) : `rgba(240,235,224,${alpha})`;
    ctx.fillText(words[i], 0, 0);
    ctx.restore();
  }

  // Concentric kinetic pulse rings on beat
  for (let ring = 0; ring < 2; ring++) {
    const pr = (0.18 + ((audio.beat + ring * 0.35) % 1) * 0.32) * Math.min(w, h) * I(opts);
    if (pr > 6) {
      ctx.strokeStyle = rgba(opts.accent, Math.max(0, audio.beat * (0.38 - ring * 0.16)));
      ctx.lineWidth = 1.6 - ring * 0.4;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, pr, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  vignette(ctx, w, h, 0.56);
}

// ---------- D. Analog Memories ----------
function analog(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  const flicker = 0.96 + Math.sin(t * 27) * 0.02 + Math.cos(t * 43) * 0.02;
  ctx.fillStyle = '#16120f';
  ctx.fillRect(0, 0, w, h);

  // Drifting amber projector light-leak
  const lx = w * (0.5 + Math.sin(t * 0.11) * 0.38);
  const leak = ctx.createRadialGradient(lx, h * 0.22, 0, lx, h * 0.22, w * 0.58);
  leak.addColorStop(0, `rgba(255,168,88,${(0.12 + audio.bass * 0.16) * flicker})`);
  leak.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = leak;
  ctx.fillRect(0, 0, w, h);

  // Polaroid print frame
  const s = Math.min(w, h) * 0.5;
  const cx = w / 2 + Math.sin(t * 0.12) * 14 * I(opts);
  const cy = h / 2 + Math.cos(t * 0.09) * 10 * I(opts);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.sin(t * 0.13) * 0.024 + audio.beat * 0.005 * I(opts));
  ctx.fillStyle = '#efe6d4';
  ctx.fillRect(-s / 2 - 18, -s / 2 - 14, s + 36, s + 70);
  ctx.fillStyle = '#d8cbb2';
  ctx.fillRect(-s / 2 - 18, s / 2 + 18, s + 36, 38);

  ctx.save();
  ctx.beginPath();
  ctx.rect(-s / 2, -s / 2, s, s);
  ctx.clip();
  drawArt(ctx, art, w, h, 1, 0, 0.95, title);
  ctx.fillStyle = 'rgba(120,80,30,0.16)';
  ctx.fillRect(-s / 2, -s / 2, s, s);
  ctx.restore();

  ctx.fillStyle = 'rgba(55,40,26,0.86)';
  ctx.font = `italic 22px 'Caveat', Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.fillText(title || 'untitled', 0, s / 2 + 46);
  ctx.restore();

  // Fast pre-baked tiled grain (zero 500-rect loop!)
  const tile = getGrainTile();
  const ox = -((Math.floor(t * 24) * 37) % tile.width);
  const oy = -((Math.floor(t * 19) * 53) % tile.height);
  ctx.save();
  ctx.globalAlpha = 0.85;
  for (let gx = ox; gx < w; gx += tile.width) {
    for (let gy = oy; gy < h; gy += tile.height) {
      ctx.drawImage(tile, gx, gy);
    }
  }
  ctx.restore();

  // Subtle vertical cinema hairs
  const rnd = mulberry(Math.floor(t * 16) + 99);
  ctx.strokeStyle = 'rgba(255,240,210,0.065)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 2; i++) {
    const sx = rnd() * w;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx + Math.sin(t + i) * 7, h);
    ctx.stroke();
  }
  vignette(ctx, w, h, 0.62);
}

// ---------- E. Neon Pulse ----------
function neon(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, opts } = c;
  ctx.fillStyle = '#05060b';
  ctx.fillRect(0, 0, w, h);
  const pulse = audio.beat * I(opts);
  const bassGlow = audio.bass * 0.55;
  const horizon = h * 0.6;

  // Horizon atmospheric glow
  const hGlow = ctx.createRadialGradient(w / 2, horizon, 0, w / 2, horizon, w * 0.55);
  hGlow.addColorStop(0, rgba(opts.accent, 0.16 + bassGlow * 0.2));
  hGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = hGlow;
  ctx.fillRect(0, 0, w, h);

  // Scrolling 3D grid floor
  ctx.strokeStyle = rgba(opts.accent, 0.14 + bassGlow * 0.14);
  ctx.lineWidth = 1;
  for (let i = -10; i <= 10; i++) {
    ctx.beginPath();
    ctx.moveTo(w / 2 + i * w * 0.04, horizon);
    ctx.lineTo(w / 2 + i * w * 0.17, h);
    ctx.stroke();
  }
  const scroll = (t * (0.45 + audio.motionSpeed * 0.45)) % 1;
  for (let i = 0; i < 9; i++) {
    const phase = (i + scroll) / 9;
    const y = horizon + Math.pow(phase, 1.9) * (h - horizon);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Audio-reactive prism rings
  const rings = 3;
  for (let i = 0; i < rings; i++) {
    const ph = (t * (0.35 + (audio.bpm || 100) / 260) + i / rings) % 1;
    const r = ph * Math.min(w, h) * (0.52 + audio.energy * 0.28);
    ctx.strokeStyle = rgba(opts.accent, (1 - ph) * (0.28 + pulse * 0.5));
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(w / 2, h * 0.42, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Equalizer spectrum with shared gradient (no per-bar gradient allocation)
  const bars = 48;
  const maxBh = h * 0.28;
  const eqGrad = ctx.createLinearGradient(0, h - maxBh, 0, h);
  eqGrad.addColorStop(0, rgba(opts.accent, 0.92));
  eqGrad.addColorStop(1, rgba(opts.accent, 0.06));
  ctx.fillStyle = eqGrad;
  for (let i = 0; i < bars; i++) {
    const v = audio.levelHistory.length
      ? audio.levelHistory[Math.floor((i / bars) * audio.levelHistory.length)] || 0
      : 0;
    const bh = Math.max(2, v * maxBh * I(opts) + audio.beat * 10 * (i % 4 === 0 ? 1 : 0.35));
    const x = (i / bars) * w;
    const bw = Math.max(1, w / bars - 2);
    ctx.fillRect(x, h - bh, bw, bh);
  }
  drawParticles(c, Math.floor(110 * PD(opts) + 16), 1.3);
  vignette(ctx, w, h, 0.5);
}

// ---------- F. Minimal Poetry ----------
function minimal(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, opts } = c;
  ctx.fillStyle = '#0e0f10';
  ctx.fillRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h * 0.43;
  const br = Math.min(w, h) * (0.34 + Math.sin(t * 0.2) * 0.025 + audio.bass * 0.07);
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, br);
  g.addColorStop(0, rgba(opts.accent, 0.16 + audio.bass * 0.22));
  g.addColorStop(0.6, rgba(opts.accent, 0.04 + audio.mid * 0.06));
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Harmonic floating silk strings
  ctx.strokeStyle = 'rgba(240,235,220,0.09)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 5; i++) {
    const baseY = h * (0.2 + i * 0.15);
    const amp = (6 + audio.mid * 18) * I(opts);
    ctx.beginPath();
    ctx.moveTo(w * 0.18, baseY);
    ctx.quadraticCurveTo(w * 0.5, baseY + Math.sin(t * 0.8 + i) * amp, w * 0.82, baseY);
    ctx.stroke();
  }

  if (audio.beat > 0.35) {
    ctx.fillStyle = rgba(opts.accent, Math.min(0.9, audio.beat * 0.85));
    ctx.beginPath();
    ctx.arc(w / 2 + Math.sin(t * 3) * 44, h * 0.32 + audio.treble * 50, 3 + audio.beat * 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
  drawDust(c, Math.floor(30 * PD(opts) + 8), 0.35);
  vignette(ctx, w, h, 0.48);
}

// ---------- G. Liquid Motion ----------
function liquid(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, opts } = c;
  const base = ctx.createLinearGradient(0, 0, 0, h);
  base.addColorStop(0, '#0c1425');
  base.addColorStop(0.55, '#090e1c');
  base.addColorStop(1, '#070a12');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const n = 6;
  for (let i = 0; i < n; i++) {
    const speed = 0.08 + i * 0.015;
    const x = w / 2 + Math.sin(t * speed + i * 1.3) * w * 0.35;
    const y = h / 2 + Math.cos(t * (speed * 0.82) + i * 0.9) * h * 0.34;
    const r = Math.min(w, h) * (0.26 + audio.bass * 0.14 + Math.sin(t + i) * 0.04);
    const col = mixHex(opts.accent, i % 2 ? '#7a5ad8' : '#3eb8ff', i / n);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(col, 0.28 + audio.energy * 0.2));
    g.addColorStop(0.6, rgba(col, 0.1 + audio.energy * 0.08));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();

  // Flowing smooth ribbons
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = rgba(opts.accent, 0.2 + audio.mid * 0.24);
    ctx.beginPath();
    for (let x = 0; x <= w; x += 28) {
      const y =
        h * (0.3 + i * 0.2) +
        Math.sin(x * 0.008 + t * (0.7 + audio.energy) + i * 2) * h * 0.11 * (0.5 + audio.mid) +
        audio.beat * Math.sin(x * 0.02) * 7 * I(opts);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  drawParticles(c, Math.floor(95 * PD(opts) + 15), 0.9);
  vignette(ctx, w, h, 0.34);
}

function mixHex(a: string, b: string, t: number): string {
  const pa = hexToRgb(a);
  const pb = hexToRgb(b);
  const r = Math.round(pa[0] + (pb[0] - pa[0]) * t);
  const g = Math.round(pa[1] + (pb[1] - pa[1]) * t);
  const bl = Math.round(pa[2] + (pb[2] - pa[2]) * t);
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

// ---------- H. 3D Parallax ----------
function parallax(c: VisualRenderCtx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  ctx.fillStyle = '#0c0b09';
  ctx.fillRect(0, 0, w, h);

  // Subtle perspective stage grid
  const horizon = h * 0.56;
  ctx.strokeStyle = rgba(opts.accent, 0.09);
  ctx.lineWidth = 1;
  for (let i = -8; i <= 8; i++) {
    ctx.beginPath();
    ctx.moveTo(w / 2 + i * 30, horizon);
    ctx.lineTo(w / 2 + i * w * 0.12, h);
    ctx.stroke();
  }
  for (let i = 0; i < 7; i++) {
    const y = horizon + Math.pow(i / 7, 2) * (h - horizon);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Three optical depth planes powered by pre-blurred artwork mipmaps (zero per-frame CSS blur!)
  const layers = [
    { z: 0.35, scale: 1.32, alpha: 0.28, blur: 16, rot: 0.02 },
    { z: 0.65, scale: 1.08, alpha: 0.58, blur: 5, rot: -0.015 },
    { z: 1.0, scale: 0.88, alpha: 1, blur: 0, rot: 0.01 },
  ];
  for (const L of layers) {
    const drift = audio.bass * 20 * L.z * I(opts);
    const px = Math.sin(t * 0.16 * L.z + L.z * 9) * (26 * L.z) * I(opts);
    const py = Math.cos(t * 0.13 * L.z) * (14 * L.z) * I(opts) - drift;
    ctx.save();
    ctx.translate(w / 2 + px, h * 0.46 + py);
    ctx.rotate(L.rot + Math.sin(t * 0.12) * 0.012 * I(opts));
    ctx.globalAlpha = L.alpha;
    const size = Math.min(w, h) * L.scale;
    if (art && art.complete && art.naturalWidth > 0) {
      const source = getBlurredImage(art, L.blur);
      const sw = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
      const sh = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
      const sc = Math.max(size / sw, size / sh);
      const dw = sw * sc;
      const dh = sh * sc;
      ctx.drawImage(source, -dw / 2, -dh / 2, dw, dh);
    } else {
      const g = ctx.createLinearGradient(-size / 2, -size / 2, size / 2, size / 2);
      g.addColorStop(0, '#241f18');
      g.addColorStop(1, '#0e0c09');
      ctx.fillStyle = g;
      ctx.fillRect(-size / 2, -size / 2, size, size);
      ctx.fillStyle = 'rgba(240,230,210,0.15)';
      ctx.font = `700 ${size * 0.3}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((title || '?').slice(0, 1).toUpperCase(), 0, 0);
    }
    ctx.restore();
  }
  drawParticles(c, Math.floor(60 * PD(opts) + 12), 0.72);
  vignette(ctx, w, h, 0.56);
}

// ---------- shared particle helpers ----------
function drawParticles(c: VisualRenderCtx, count: number, speedMul: number) {
  const { ctx, w, h, t, audio, opts } = c;
  const arr = c.particles.slice(0, Math.min(c.particles.length, Math.max(0, count)));
  for (const p of arr) {
    const turb = 0.00035 * (0.5 + audio.energy);
    p.x += p.vx * speedMul * (0.45 + audio.energy * 2) + Math.sin(t * 0.7 + p.seed * 3.1) * turb;
    p.y += p.vy * speedMul * (0.45 + audio.energy * 2) + Math.cos(t * 0.55 + p.seed * 1.7) * turb - audio.treble * 0.0006;
    const bx = (p.x - 0.5) * audio.bass * 0.012;
    const by = (p.y - 0.5) * audio.bass * 0.012;
    p.x += bx * 0.016;
    p.y += by * 0.016;
    if (p.y < -0.05) p.y = 1.05;
    if (p.x < -0.05) p.x = 1.05;
    if (p.x > 1.05) p.x = -0.05;
    const tw = 0.5 + 0.5 * Math.sin(t * 2 + p.seed);
    const alpha = p.a * (0.32 + audio.energy * 0.7) * tw * I(opts);
    if (alpha <= 0.015) continue;
    const col = p.hue > 0.7 ? opts.accent : '#e8ddc8';
    ctx.fillStyle = rgba(col, Math.min(1, alpha));
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, p.r * (0.75 + audio.treble * 0.8), 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawDust(c: VisualRenderCtx, count: number, speedMul: number) {
  drawParticles(c, count, speedMul * 0.42);
}

export const STYLES: Record<StyleId, { id: StyleId; name: string; blurb: string; render: (c: VisualRenderCtx) => void; seed: number }> = {
  cinematic: { id: 'cinematic', name: 'Cinematic Poster', blurb: 'Dramatic artwork, warm light, slow camera drift', render: cinematic, seed: 11 },
  dreamscape: { id: 'dreamscape', name: 'Dreamscape', blurb: 'Nebulae, stars and drifting particles', render: dreamscape, seed: 22 },
  typography: { id: 'typography', name: 'Typography Flow', blurb: 'Kinetic letterforms reacting to the music', render: typography, seed: 33 },
  analog: { id: 'analog', name: 'Analog Memories', blurb: 'Film grain, polaroids and light leaks', render: analog, seed: 44 },
  neon: { id: 'neon', name: 'Neon Pulse', blurb: 'Grid, bass rings and glowing equalizer', render: neon, seed: 55 },
  minimal: { id: 'minimal', name: 'Minimal Poetry', blurb: 'Breathing light and quiet composition', render: minimal, seed: 66 },
  liquid: { id: 'liquid', name: 'Liquid Motion', blurb: 'Fluid colour fields and flowing ribbons', render: liquid, seed: 77 },
  parallax: { id: 'parallax', name: '3D Parallax', blurb: 'Layered artwork with camera depth', render: parallax, seed: 88 },
};

export function makeVisualState(style: StyleId) {
  return { particles: makeParticles(180, STYLES[style].seed), seed: STYLES[style].seed };
}
