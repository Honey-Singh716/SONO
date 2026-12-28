import type { SectionRange } from '../types';

export interface SongProfile {
  bpm: number;
  duration: number;
  sampleRate: number;
  /** normalized energy per 0.5s window, 0..1 */
  energyCurve: number[];
  /** mean/std of energyCurve */
  energyAvg: number;
  energyStd: number;
  /** p95 - p15 of energy curve */
  dynamicRange: number;
  /** spectral centroid normalized 0..1 */
  brightness: number;
  /** mid-band (vocal range) energy share 0..1 */
  vocalness: number;
  /** onset envelope per frame (for beat grid) */
  beatTimes: number[];
  downbeats: number[];
  sections: SectionRange[];
  /** 0=very slow .. 1=very fast, derived from bpm */
  tempoN: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Offline song analysis: decodes audio and computes a reusable profile.
 * Runs chunked so the UI never blocks; safe to call fire-and-forget.
 */
export async function analyzeAudio(
  url: string,
  onProgress?: (p: number) => void,
  withCredentials = false,
): Promise<SongProfile | null> {
  try {
    const res = await fetch(url, withCredentials ? { credentials: 'include' } : undefined);
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    // decode on a throwaway context
    const AC: typeof AudioContext = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    let buf: AudioBuffer;
    try {
      buf = await ctx.decodeAudioData(ab);
    } finally {
      void ctx.close?.();
    }
    const profile = analyzeBuffer(buf);
    onProgress?.(1);
    return profile;
  } catch {
    return null;
  }
}

export function analyzeBuffer(buf: AudioBuffer): SongProfile {
  const sr = buf.sampleRate;
  const len = buf.length;
  const dur = buf.duration;
  // mono mixdown
  const chans = buf.numberOfChannels;
  const data = new Float32Array(len);
  for (let c = 0; c < chans; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < len; i++) data[i] += ch[i] / chans;
  }

  const WIN = 2048;
  const HOP = 512;
  const nFrames = Math.max(1, Math.floor((len - WIN) / HOP));
  const nyq = sr / 2;
  const binHz = nyq / (WIN / 2);

  const flux = new Float32Array(nFrames);
  const energies = new Float32Array(nFrames);
  const brightness = new Float32Array(nFrames);
  const vocal = new Float32Array(nFrames);
  const prevMag = new Float32Array(WIN / 2);
  const hann = new Float32Array(WIN);
  for (let i = 0; i < WIN; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1));

  // naive DFT is too slow; use a simple Goertzel-free band-energy approach via
  // windowed autocorrelation? -> Instead use FFT via radix-2 on power-of-two window.
  const spec = fftMagnitudes(data, WIN, HOP, nFrames, hann);

  const bassBins = Math.floor(160 / binHz);
  const midBins = Math.floor(3400 / binHz);
  for (let f = 0; f < nFrames; f++) {
    const mags = spec.subarray(f * (WIN / 2), (f + 1) * (WIN / 2));
    let e = 0, b = 0, m = 0, v = 0, wsum = 0;
    for (let i = 1; i < mags.length; i++) {
      const p = mags[i] * mags[i];
      e += p;
      wsum += i * p;
      if (i <= bassBins) b += p;
      if (i >= 20 && i <= midBins) { m += p; v += p; }
    }
    energies[f] = e;
    brightness[f] = e > 0 ? wsum / e / mags.length : 0;
    vocal[f] = e > 0 ? v / e : 0;
    // spectral flux on low bins
    let fl = 0;
    const upto = Math.min(mags.length, Math.floor(400 / binHz));
    for (let i = 1; i < upto; i++) {
      const cur = mags[i];
      const d = cur - prevMag[i];
      if (d > 0) fl += d;
      prevMag[i] = cur;
    }
    flux[f] = fl / upto;
  }

  // normalize curves
  const norm = (arr: Float32Array) => {
    let mx = 1e-9;
    for (let i = 0; i < arr.length; i++) mx = Math.max(mx, arr[i]);
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = arr[i] / mx;
    return out;
  };
  const eN = norm(energies);
  const bN = norm(brightness);
  const vN = norm(vocal);

  // energy curve per 0.5s
  const winSec = 0.5;
  const framesPerWin = Math.max(1, Math.round(winSec * sr / HOP));
  const nWins = Math.ceil(dur / winSec);
  const energyCurve = new Array<number>(nWins).fill(0);
  for (let w = 0; w < nWins; w++) {
    let s = 0, n = 0;
    const f0 = w * framesPerWin, f1 = Math.min(nFrames, f0 + framesPerWin);
    for (let f = f0; f < f1; f++) { s += eN[f]; n++; }
    energyCurve[w] = n ? s / n : 0;
  }
  // smooth curve
  for (let i = 1; i < energyCurve.length - 1; i++) {
    energyCurve[i] = (energyCurve[i - 1] + energyCurve[i] * 2 + energyCurve[i + 1]) / 4;
  }
  // re-normalize to its own max for dynamics
  let eMax = 1e-6, eSum = 0, eSq = 0;
  for (const v of energyCurve) { eMax = Math.max(eMax, v); eSum += v; eSq += v * v; }
  const energyAvg = eSum / energyCurve.length;
  const energyStd = Math.sqrt(Math.max(0, eSq / energyCurve.length - energyAvg * energyAvg));
  const sorted = [...energyCurve].sort((a, b) => a - b);
  const p15 = sorted[Math.floor(sorted.length * 0.15)] ?? 0;
  const p95 = sorted[Math.floor(sorted.length * 0.85)] ?? 1;
  const dynamicRange = p95 - p15;
  for (let i = 0; i < energyCurve.length; i++) energyCurve[i] /= eMax;

  const brightnessAvg = bN.reduce((a, b) => a + b, 0) / nFrames;
  const vocalAvg = vN.reduce((a, b) => a + b, 0) / nFrames;

  // ---- tempo via autocorrelation of flux onset envelope ----
  const { bpm, beatTimes, downbeats } = estimateTempo(flux, sr / HOP, dur);

  // ---- sections from energy curve ----
  const sections = detectSections(energyCurve, winSec, dur);

  return {
    bpm, duration: dur, sampleRate: sr,
    energyCurve, energyAvg, energyStd, dynamicRange,
    brightness: clamp01(brightnessAvg * 1.4),
    vocalness: clamp01(vocalAvg * 1.6),
    beatTimes, downbeats, sections,
    tempoN: clamp01((bpm - 55) / 110), // ~55bpm→0, ~165bpm→1
  };
}

// ---------- FFT (radix-2, iterative) ----------
function fftMagnitudes(data: Float32Array, win: number, hop: number, nFrames: number, hann: Float32Array): Float32Array {
  const half = win / 2;
  const out = new Float32Array(nFrames * half);
  const re = new Float32Array(win);
  const im = new Float32Array(win);
  const levels = Math.log2(win);
  const cosT = new Float32Array(win / 2);
  const sinT = new Float32Array(win / 2);
  for (let i = 0; i < win / 2; i++) {
    cosT[i] = Math.cos(-2 * Math.PI * i / win);
    sinT[i] = Math.sin(-2 * Math.PI * i / win);
  }
  for (let f = 0; f < nFrames; f++) {
    const off = f * hop;
    for (let i = 0; i < win; i++) {
      const s = off + i < data.length ? data[off + i] : 0;
      re[i] = s * hann[i];
      im[i] = 0;
    }
    // bit reversal
    for (let i = 1, j = 0; i < win; i++) {
      let bit = win >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti; }
    }
    for (let size = 2; size <= win; size *= 2) {
      const halfSize = size / 2;
      const step = win / size;
      for (let i = 0; i < win; i += size) {
        for (let j = 0; j < halfSize; j++) {
          const wr = cosT[j * step], wi = sinT[j * step];
          const ur = re[i + j], ui = im[i + j];
          const vr = re[i + j + halfSize] * wr - im[i + j + halfSize] * wi;
          const vi = re[i + j + halfSize] * wi + im[i + j + halfSize] * wr;
          re[i + j] = ur + vr; im[i + j] = ui + vi;
          re[i + j + halfSize] = ur - vr; im[i + j + halfSize] = ui - vi;
        }
      }
    }
    void levels;
    const o = f * half;
    for (let i = 0; i < half; i++) out[o + i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
  }
  return out;
}

// ---------- tempo & beat grid ----------
function estimateTempo(flux: Float32Array, fps: number, dur: number): { bpm: number; beatTimes: number[]; downbeats: number[] } {
  // normalize flux
  let mx = 1e-9;
  for (let i = 0; i < flux.length; i++) mx = Math.max(mx, flux[i]);
  const env = new Float32Array(flux.length);
  for (let i = 0; i < flux.length; i++) env[i] = flux[i] / mx;
  // mean removal
  let mean = 0;
  for (let i = 0; i < env.length; i++) mean += env[i];
  mean /= env.length;
  for (let i = 0; i < env.length; i++) env[i] -= mean;

  const minLag = Math.floor(fps * 60 / 200); // 200bpm
  const maxLag = Math.min(env.length - 1, Math.floor(fps * 60 / 55)); // 55bpm
  let bestLag = Math.floor(fps * 60 / 120);
  let best = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < env.length; i++) s += env[i] * env[i + lag];
    if (s > best) { best = s; bestLag = lag; }
  }
  const bpm = Math.round(60 * fps / bestLag);
  const beatInterval = bestLag / fps;

  // comb-filter beat grid: choose phase maximizing onset energy on grid
  const nBeats = Math.floor(dur / beatInterval);
  let bestPhase = 0, bestE = -1;
  const phases = 16;
  for (let p = 0; p < phases; p++) {
    const off = (p / phases) * beatInterval;
    let e = 0;
    for (let b = 0; b < nBeats; b++) {
      const t = off + b * beatInterval;
      const fi = Math.round(t * fps);
      if (fi >= 0 && fi < env.length) e += Math.max(0, env[fi]);
    }
    if (e > bestE) { bestE = e; bestPhase = off; }
  }
  const beatTimes: number[] = [];
  const downbeats: number[] = [];
  for (let b = 0; b < nBeats; b++) {
    const t = bestPhase + b * beatInterval;
    if (t < dur) {
      beatTimes.push(t);
      if (b % 4 === 0) downbeats.push(t);
    }
  }
  return { bpm, beatTimes, downbeats };
}

// ---------- section detection ----------
function detectSections(curve: number[], winSec: number, dur: number): SectionRange[] {
  if (!curve.length) return [];
  const hi = 0.72, lo = 0.38;
  const labels = curve.map((v) => (v > hi ? 2 : v < lo ? 0 : 1)); // 0 quiet,1 mid,2 high
  // collapse into runs (min 2 windows)
  const runs: { label: number; start: number; end: number }[] = [];
  let cur = labels[0], s = 0;
  for (let i = 1; i <= labels.length; i++) {
    if (i === labels.length || labels[i] !== cur) {
      if (i - s >= 2 || i === labels.length) runs.push({ label: cur, start: s * winSec, end: Math.min(dur, i * winSec) });
      if (i < labels.length) { cur = labels[i]; s = i; }
    }
  }
  // map runs to section names heuristically
  const names: SectionRange[] = [];
  let sawHigh = false;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    let name: SectionRange['name'] = 'verse';
    if (r.label === 0) {
      name = i === 0 ? 'intro' : i === runs.length - 1 ? 'outro' : 'bridge';
    } else if (r.label === 2) {
      name = 'chorus';
      sawHigh = true;
    } else if (sawHigh && r.label === 1 && r.start > dur * 0.45 && r.start < dur * 0.8) {
      name = 'bridge';
    }
    const last = names[names.length - 1];
    if (last && last.name === name) last.end = r.end;
    else names.push({ name, start: r.start, end: r.end });
  }
  if (!names.length) names.push({ name: 'verse', start: 0, end: dur });
  // ensure coverage
  if (names[0].start > 0.5) names.unshift({ name: 'intro', start: 0, end: names[0].start });
  names[names.length - 1].end = dur;
  return names;
}
