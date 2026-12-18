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
  if (blur > 0) ctx.filter = `blur(${blur}px)`;
  if (img && img.complete && img.naturalWidth > 0) {
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight) * zoom;
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#1a1712');
    g.addColorStop(1, '#0c0b09');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(240,230,210,0.10)';
    ctx.font = `600 ${Math.min(w, h) * 0.2}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((title || '?').slice(0, 1).toUpperCase(), w / 2, h / 2);
  }
  ctx.restore();
}

export function vignette(ctx: CanvasRenderingContext2D, w: number, h: number, strength = 0.55) {
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

interface Ctx {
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
function cinematic(c: Ctx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  const pulse = audio.beat * I(opts);
  // slow ken-burns zoom on artwork
  const zoom = 1.06 + Math.sin(t * 0.11) * 0.02 + pulse * 0.015 + audio.bass * 0.01;
  drawArt(ctx, art, w, h, zoom, 2 + audio.bass * 6, 0.9, title);
  // warm light bloom from bottom
  const glow = ctx.createRadialGradient(w / 2, h * 1.05, 0, w / 2, h * 1.05, h * 0.9);
  glow.addColorStop(0, rgba(opts.accent, 0.16 + audio.bass * 0.22 + pulse * 0.08));
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  // drifting dust
  drawDust(c, 40, 0.5);
  vignette(ctx, w, h, 0.6);
}

// ---------- B. Dreamscape ----------
function dreamscape(c: Ctx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#0d1420');
  g.addColorStop(0.55, '#141a26');
  g.addColorStop(1, '#0a0d14');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // nebula blobs
  for (let i = 0; i < 4; i++) {
    const bx = w * (0.5 + Math.sin(t * 0.05 + i * 1.7) * 0.35);
    const by = h * (0.3 + Math.cos(t * 0.04 + i * 2.1) * 0.25);
    const br = Math.min(w, h) * (0.28 + i * 0.05 + audio.mid * 0.08);
    const rg = ctx.createRadialGradient(bx, by, 0, bx, by, br);
    rg.addColorStop(0, rgba(['#3a4a6b', '#6b4a5a', '#4a6b5a', '#5a4a6b'][i], 0.10 + audio.mid * 0.08));
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, w, h);
  }
  // stars
  const rnd = mulberry(7);
  for (let i = 0; i < 130; i++) {
    const sx = rnd() * w;
    const sy = rnd() * h;
    const tw = 0.4 + 0.6 * Math.abs(Math.sin(t * (0.5 + rnd() * 1.5) + i));
    ctx.fillStyle = `rgba(230,238,255,${0.25 * tw * (0.5 + audio.treble)})`;
    ctx.fillRect(sx, sy, 1.4, 1.4);
  }
  // moon-like artwork, soft
  const R = Math.min(w, h) * 0.24;
  ctx.save();
  ctx.shadowColor = rgba(opts.accent, 0.5 + audio.bass * 0.4);
  ctx.shadowBlur = 60 + audio.bass * 60;
  drawArt(ctx, art, w, h, 1, 0, 0.85, title);
  ctx.restore();
  void R;
  drawParticles(c, Math.floor(90 * PD(opts)), 0.6);
  vignette(ctx, w, h, 0.5);
}

// ---------- C. Typography Flow ----------
function typography(c: Ctx) {
  const { ctx, w, h, t, audio, opts } = c;
  ctx.fillStyle = '#0b0a08';
  ctx.fillRect(0, 0, w, h);
  // kinetic letterforms drifting behind
  const words = ['SOUND', 'LIGHT', 'VERSE', 'CHORUS', 'ECHO', 'DRIFT', 'SIGNAL'];
  const rnd = mulberry(42);
  for (let i = 0; i < 7; i++) {
    const speed = (0.4 + rnd() * 0.6) * (0.6 + audio.energy * I(opts));
    const y = ((rnd() * h + t * speed * 22) % (h + 200)) - 100;
    const x = w * (0.12 + rnd() * 0.76) + Math.sin(t * 0.3 + i) * 30 * I(opts);
    const size = 42 + rnd() * 90;
    const alpha = 0.05 + audio.energy * 0.06 + (i === Math.floor(t * 0.5) % 7 ? audio.beat * 0.12 : 0);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.sin(t * 0.2 + i * 2) * 0.14 * I(opts));
    ctx.font = `800 ${size}px 'Archivo Black', 'Arial Black', sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = i % 2 ? rgba(opts.accent, alpha) : `rgba(238,232,220,${alpha})`;
    ctx.fillText(words[i], 0, 0);
    ctx.restore();
  }
  // central pulse ring on beat
  const pr = (0.2 + audio.beat * 0.35) * Math.min(w, h) * I(opts);
  if (pr > 4) {
    ctx.strokeStyle = rgba(opts.accent, audio.beat * 0.35);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, pr, 0, Math.PI * 2);
    ctx.stroke();
  }
  vignette(ctx, w, h, 0.55);
}

// ---------- D. Analog Memories ----------
function analog(c: Ctx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  // warm paper base
  ctx.fillStyle = '#171310';
  ctx.fillRect(0, 0, w, h);
  // light leak gradients drifting
  const lx = w * (0.5 + Math.sin(t * 0.07) * 0.4);
  const leak = ctx.createRadialGradient(lx, h * 0.2, 0, lx, h * 0.2, w * 0.55);
  leak.addColorStop(0, `rgba(255,170,90,${0.10 + audio.bass * 0.15})`);
  leak.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = leak;
  ctx.fillRect(0, 0, w, h);
  // polaroid stack: artwork in tilted frame
  const s = Math.min(w, h) * 0.5;
  const cx = w / 2 + Math.sin(t * 0.09) * 14 * I(opts);
  const cy = h / 2 + Math.cos(t * 0.07) * 10 * I(opts);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.sin(t * 0.11) * 0.02 + audio.beat * 0.004 * I(opts));
  ctx.fillStyle = '#efe6d4';
  ctx.fillRect(-s / 2 - 18, -s / 2 - 14, s + 36, s + 70);
  ctx.fillStyle = '#d8cbb2';
  ctx.fillRect(-s / 2 - 18, s / 2 + 18, s + 36, 38);
  // inner photo
  ctx.save();
  ctx.beginPath();
  ctx.rect(-s / 2, -s / 2, s, s);
  ctx.clip();
  drawArt(ctx, art, w, h, 1, 0.6, 0.95, title);
  // sepia grade
  ctx.fillStyle = 'rgba(120,80,30,0.18)';
  ctx.fillRect(-s / 2, -s / 2, s, s);
  ctx.restore();
  // handwritten caption
  ctx.fillStyle = 'rgba(60,45,30,0.85)';
  ctx.font = `italic 22px 'Caveat', cursive`;
  ctx.textAlign = 'center';
  ctx.fillText(title || 'untitled', 0, s / 2 + 46);
  ctx.restore();
  // film grain
  const rnd = mulberry(Math.floor(t * 24) + 99);
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let i = 0; i < 500; i++) {
    ctx.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
  }
  // scratches
  ctx.strokeStyle = 'rgba(255,240,210,0.08)';
  for (let i = 0; i < 3; i++) {
    const sx = rnd() * w;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx + Math.sin(t + i) * 8, h);
    ctx.stroke();
  }
  vignette(ctx, w, h, 0.6);
}

// ---------- E. Neon Pulse ----------
function neon(c: Ctx) {
  const { ctx, w, h, t, audio, opts } = c;
  ctx.fillStyle = '#05060a';
  ctx.fillRect(0, 0, w, h);
  const pulse = audio.beat * I(opts);
  const bassGlow = audio.bass * 0.5;
  // grid floor perspective
  ctx.strokeStyle = rgba(opts.accent, 0.10 + bassGlow * 0.12);
  ctx.lineWidth = 1;
  const horizon = h * 0.62;
  for (let i = -10; i <= 10; i++) {
    ctx.beginPath();
    ctx.moveTo(w / 2 + i * w * 0.04, horizon);
    ctx.lineTo(w / 2 + i * w * 0.16, h);
    ctx.stroke();
  }
  for (let i = 0; i < 8; i++) {
    const y = horizon + Math.pow(i / 8, 1.8) * (h - horizon);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  // audio-reactive ring bursts
  const rings = 3;
  for (let i = 0; i < rings; i++) {
    const ph = (t * (0.4 + audio.bpm / 240) + i / rings) % 1;
    const r = ph * Math.min(w, h) * (0.5 + audio.energy * 0.3);
    ctx.strokeStyle = rgba(opts.accent, (1 - ph) * (0.25 + pulse * 0.5));
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(w / 2, h * 0.42, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // bass bar equalizer bottom
  const bars = 48;
  for (let i = 0; i < bars; i++) {
    const v = audio.levelHistory.length
      ? audio.levelHistory[Math.floor((i / bars) * audio.levelHistory.length)] || 0
      : 0;
    const bh = v * h * 0.25 * I(opts) + audio.beat * 8 * (i % 4 === 0 ? 1 : 0.3);
    const x = (i / bars) * w;
    const bw = w / bars - 2;
    const grad = ctx.createLinearGradient(0, h - bh, 0, h);
    grad.addColorStop(0, rgba(opts.accent, 0.9));
    grad.addColorStop(1, rgba(opts.accent, 0.05));
    ctx.fillStyle = grad;
    ctx.fillRect(x, h - bh, bw, bh);
  }
  drawParticles(c, Math.floor(140 * PD(opts)), 1.4);
  vignette(ctx, w, h, 0.5);
}

// ---------- F. Minimal Poetry ----------
function minimal(c: Ctx) {
  const { ctx, w, h, t, audio, opts } = c;
  ctx.fillStyle = '#101010';
  ctx.fillRect(0, 0, w, h);
  // one slow breathing orb of accent light
  const cx = w / 2;
  const cy = h * 0.42;
  const br = Math.min(w, h) * (0.3 + Math.sin(t * 0.15) * 0.02 + audio.bass * 0.05);
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, br);
  g.addColorStop(0, rgba(opts.accent, 0.10 + audio.bass * 0.18));
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // hairline rules that drift
  ctx.strokeStyle = 'rgba(240,235,220,0.08)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 5; i++) {
    const y = h * (0.2 + i * 0.15) + Math.sin(t * 0.2 + i) * 6 * I(opts);
    ctx.beginPath();
    ctx.moveTo(w * 0.2, y);
    ctx.lineTo(w * 0.8, y);
    ctx.stroke();
  }
  // single shooting particle on beats
  if (audio.beat > 0.4) {
    ctx.fillStyle = rgba(opts.accent, audio.beat * 0.8);
    ctx.beginPath();
    ctx.arc(w / 2 + Math.sin(t * 3) * 40, h * 0.3 + audio.treble * 60, 3 + audio.beat * 4, 0, Math.PI * 2);
    ctx.fill();
  }
  vignette(ctx, w, h, 0.45);
}

// ---------- G. Liquid Motion ----------
function liquid(c: Ctx) {
  const { ctx, w, h, t, audio, opts } = c;
  // deep navy base instead of near-black so the scene never reads as a void
  const base = ctx.createLinearGradient(0, 0, 0, h);
  base.addColorStop(0, '#0d1526');
  base.addColorStop(0.55, '#0a0f1e');
  base.addColorStop(1, '#080b14');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  const n = 7;
  for (let i = 0; i < n; i++) {
    const speed = 0.05 + i * 0.013;
    const x = w / 2 + Math.sin(t * speed + i * 1.3) * w * 0.36;
    const y = h / 2 + Math.cos(t * (speed * 0.8) + i * 0.9) * h * 0.36;
    const r = Math.min(w, h) * (0.22 + audio.bass * 0.12 + Math.sin(t + i) * 0.04);
    const hueMix = i / n;
    const col = mixHex('#e8c478', '#7a5ad8', hueMix * 0.4);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(col, 0.26 + audio.energy * 0.2));
    g.addColorStop(0.6, rgba(col, 0.1 + audio.energy * 0.08));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  // flowing bezier ribbons
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = rgba(opts.accent, 0.16 + audio.mid * 0.2);
    ctx.beginPath();
    for (let x = 0; x <= w; x += 24) {
      const y =
        h * (0.3 + i * 0.2) +
        Math.sin(x * 0.008 + t * (0.6 + audio.energy) + i * 2) * h * 0.12 * (0.5 + audio.mid) +
        audio.beat * Math.sin(x * 0.02) * 6 * I(opts);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  drawParticles(c, Math.floor(110 * PD(opts)), 0.9);
  vignette(ctx, w, h, 0.32);
}

function mixHex(a: string, b: string, t: number): string {
  const pa = hexToRgb(a);
  const pb = hexToRgb(b);
  const r = Math.round(pa[0] + (pb[0] - pa[0]) * t);
  const g = Math.round(pa[1] + (pb[1] - pa[1]) * t);
  const bl = Math.round(pa[2] + (pb[2] - pa[2]) * t);
  return `rgb(${r},${g},${bl})`;
}

// ---------- H. 3D Parallax ----------
function parallax(c: Ctx) {
  const { ctx, w, h, t, audio, art, title, opts } = c;
  ctx.fillStyle = '#0d0c0a';
  ctx.fillRect(0, 0, w, h);
  // perspective floor grid
  const horizon = h * 0.55;
  ctx.strokeStyle = 'rgba(220,200,160,0.07)';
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
  // three depth layers of artwork
  const layers = [
    { z: 0.35, scale: 1.35, alpha: 0.25, blur: 14, rot: 0.02 },
    { z: 0.65, scale: 1.12, alpha: 0.55, blur: 4, rot: -0.015 },
    { z: 1.0, scale: 0.92, alpha: 1, blur: 0, rot: 0.01 },
  ];
  for (const L of layers) {
    const drift = audio.bass * 20 * L.z * I(opts);
    const px = Math.sin(t * 0.13 * L.z + L.z * 9) * (26 * L.z) * I(opts);
    const py = Math.cos(t * 0.11 * L.z) * (14 * L.z) * I(opts) - drift;
    ctx.save();
    ctx.translate(w / 2 + px, h * 0.46 + py);
    ctx.rotate(L.rot + Math.sin(t * 0.1) * 0.01 * I(opts));
    ctx.globalAlpha = L.alpha;
    if (L.blur) ctx.filter = `blur(${L.blur}px)`;
    const size = Math.min(w, h) * L.scale;
    // draw art centered at origin
    const imgW = art && art.complete ? art.naturalWidth : 1;
    const imgH = art && art.complete ? art.naturalHeight : 1;
    const sc = Math.max(size / imgW, size / imgH);
    const dw = imgW * sc;
    const dh = imgH * sc;
    if (art && art.complete && art.naturalWidth > 0) {
      ctx.drawImage(art, -dw / 2, -dh / 2, dw, dh);
    } else {
      const g = ctx.createLinearGradient(-dw / 2, -dh / 2, dw / 2, dh / 2);
      g.addColorStop(0, '#241f18');
      g.addColorStop(1, '#0e0c09');
      ctx.fillStyle = g;
      ctx.fillRect(-dw / 2, -dh / 2, dw, dh);
      ctx.fillStyle = 'rgba(240,230,210,0.15)';
      ctx.font = `700 ${size * 0.3}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((title || '?').slice(0, 1).toUpperCase(), 0, 0);
    }
    ctx.restore();
  }
  // floating dust motes
  drawParticles(c, Math.floor(60 * PD(opts)), 0.7);
  vignette(ctx, w, h, 0.55);
}

// ---------- shared particle helpers ----------
function drawParticles(c: Ctx, count: number, speedMul: number) {
  const { ctx, w, h, t, audio, opts } = c;
  const arr = c.particles.slice(0, Math.max(0, count));
  for (const p of arr) {
    // turbulent wander: layered sines give organic, non-random drift
    const turb = 0.00035 * (0.5 + audio.energy);
    p.x += p.vx * speedMul * (0.4 + audio.energy * 2) + Math.sin(t * 0.7 + p.seed * 3.1) * turb;
    p.y += p.vy * speedMul * (0.4 + audio.energy * 2) + Math.cos(t * 0.55 + p.seed * 1.7) * turb - audio.treble * 0.0006;
    // bass displacement: whole field breathes outward on low end
    const bx = (p.x - 0.5) * audio.bass * 0.012;
    const by = (p.y - 0.5) * audio.bass * 0.012;
    p.x += bx * 0.016; p.y += by * 0.016;
    if (p.y < -0.05) p.y = 1.05;
    if (p.x < -0.05) p.x = 1.05;
    if (p.x > 1.05) p.x = -0.05;
    const tw = 0.5 + 0.5 * Math.sin(t * 2 + p.seed);
    const alpha = p.a * (0.3 + audio.energy * 0.7) * tw * I(opts);
    if (alpha <= 0.01) continue;
    const col = p.hue > 0.75 ? opts.accent : '#e8ddc8';
    ctx.fillStyle = rgba(col, Math.min(1, alpha));
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, p.r * (0.7 + audio.treble * 0.8), 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawDust(c: Ctx, count: number, speedMul: number) {
  drawParticles(c, count, speedMul * 0.4);
}

export const STYLES: Record<StyleId, { id: StyleId; name: string; blurb: string; render: (c: Ctx) => void; seed: number }> = {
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
  return { particles: makeParticles(220, STYLES[style].seed), seed: STYLES[style].seed };
}
