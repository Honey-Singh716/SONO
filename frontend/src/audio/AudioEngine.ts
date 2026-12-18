import type { AudioState } from '../types';
import { analyzeAudio, type SongProfile } from './profile';

type Listener = (s: AudioState) => void;

const FFT_SIZE = 2048;

/**
 * AudioEngine owns a single HTMLAudioElement plus a WebAudio analysis chain
 * (MediaElementSource -> Analyser -> Gain -> destination).
 * It computes bass/mid/treble energy, spectral-flux onsets (kick/snare/beat)
 * and a heuristic song-section estimate, exposed via subscribe()/snapshot().
 */
class AudioEngine {
  private audio: HTMLAudioElement;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private gain: GainNode | null = null;
  private freq: Uint8Array<ArrayBuffer> | null = null;

  private listeners = new Set<Listener>();
  private raf = 0;
  private lastEmitAt = 0;
  private lastFlux = new Float32Array(FFT_SIZE / 2);
  private fluxHistory: number[] = [];
  private energyHistory: number[] = [];
  private beatTimes: number[] = [];
  private lastBeatAt = -1;
  private beatPulse = 0;
  private snap: AudioState = this.freshState();
  private profile: SongProfile | null = null;
  private profileUrl: string | null = null;
  private adapt: { mode: 'auto' | 'subtle' | 'energetic' | 'manual'; max: number; manualSpeed: number; manualIntensity: number } = { mode: 'auto', max: 0.9, manualSpeed: 1, manualIntensity: 0.7 };
  private motionSpeed = 1;
  private motionIntensity = 0.6;

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.audio.crossOrigin = 'anonymous';
    this.audio.addEventListener('ended', () => this.emit());
    this.audio.addEventListener('loadedmetadata', () => this.emit());
    this.audio.addEventListener('seeked', () => this.emit());
    this.audio.addEventListener('error', () => this.emit());
    if (import.meta.env.DEV) (window as unknown as { __swAudio?: AudioEngine }).__swAudio = this;
  }

  private freshState(): AudioState {
    return {
      playing: false,
      time: 0,
      duration: 0,
      volume: 1,
      bass: 0,
      mid: 0,
      treble: 0,
      energy: 0,
      beat: 0,
      kick: 0,
      snare: 0,
      section: 'unknown',
      bpm: 0,
      levelHistory: [],
      motionSpeed: 1,
      motionIntensity: 0.6,
    };
  }

  ensureGraph() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
      const src = this.ctx.createMediaElementSource(this.audio);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = FFT_SIZE;
      this.analyser.smoothingTimeConstant = 0.75;
      this.gain = this.ctx.createGain();
      src.connect(this.analyser);
      this.analyser.connect(this.gain);
      this.gain.connect(this.ctx.destination);
      this.freq = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    } catch {
      /* no webaudio */
    }
  }

  setSrc(url: string) {
    this.audio.crossOrigin = url.includes('/api/v1/uploads/') ? 'use-credentials' : 'anonymous';
    this.audio.src = url;
    this.audio.load();
    this.resetAnalysis();
    this.profile = null;
    this.profileUrl = null;
    this.emit();
    this.analyzeTrack(url);
  }

  reset() {
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.profile = null;
    this.profileUrl = null;
    this.resetAnalysis();
    this.snap = this.freshState();
    this.emit();
  }

  private analyzeTrack(url: string) {
    if (this.profileUrl === url) return;
    this.profileUrl = url;
    void analyzeAudio(url).then((p) => {
      // ignore stale results if the track changed mid-analysis
      if (this.profileUrl === url) {
        this.profile = p;
        if (import.meta.env.DEV) (window as unknown as { __swProfile?: SongProfile | null }).__swProfile = p;
      }
    });
  }

  setAdapt(a: { mode: 'auto' | 'subtle' | 'energetic' | 'manual'; max: number; manualSpeed: number; manualIntensity: number }) {
    this.adapt = a;
  }

  getProfile(): SongProfile | null {
    return this.profile;
  }

  play() {
    this.ensureGraph();
    void this.audio.play().catch(() => this.emit());
    this.startLoop();
    this.emit();
  }

  pause() {
    this.audio.pause();
    this.emit();
  }

  toggle() {
    if (this.audio.paused) this.play();
    else this.pause();
  }

  seek(t: number) {
    if (Number.isFinite(t)) {
      const clamped = Math.max(0, t);
      this.audio.currentTime = clamped;
      this.snap.time = clamped;
    }
    this.resetAnalysis();
    this.emit();
  }

  setVolume(v: number) {
    this.audio.volume = Math.min(1, Math.max(0, v));
    if (this.gain && this.ctx) {
      // keep analyser honest: volume lives on the element, gain stays unity
      this.gain.gain.value = 1;
    }
    this.emit();
  }

  get element() {
    return this.audio;
  }

  snapshot(): AudioState {
    return this.snap;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.snap);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    this.lastEmitAt = performance.now();
    this.snap = {
      ...this.snap,
      playing: !this.audio.paused && !this.audio.ended,
      time: Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : this.snap.time,
      duration: Number.isFinite(this.audio.duration) ? this.audio.duration : this.snap.duration,
      volume: this.audio.volume,
    };
    for (const l of this.listeners) l(this.snap);
  }

  private resetAnalysis() {
    this.fluxHistory = [];
    this.energyHistory = [];
    this.beatTimes = [];
    this.lastBeatAt = -1;
    this.beatPulse = 0;
  }

  private startLoop() {
    if (this.raf) return;
    const tick = () => {
      this.analyze();
      const s = this.snap;
      if (this.audio.paused && s.bass < 0.002 && s.energy < 0.002 && s.beat < 0.002) {
        this.raf = 0;
        this.emit();
        return;
      }
      this.raf = requestAnimationFrame(tick);
      if (performance.now() - this.lastEmitAt >= 80) this.emit();
    };
    this.raf = requestAnimationFrame(tick);
  }

  private bandAvg(data: Uint8Array, fromHz: number, toHz: number): number {
    if (!this.analyser || !this.ctx) return 0;
    const nyq = this.ctx.sampleRate / 2;
    const binHz = nyq / data.length;
    const i0 = Math.max(0, Math.floor(fromHz / binHz));
    const i1 = Math.min(data.length - 1, Math.ceil(toHz / binHz));
    let sum = 0;
    for (let i = i0; i <= i1; i++) sum += data[i];
    return i1 > i0 ? sum / ((i1 - i0 + 1) * 255) : 0;
  }

  private analyze() {
    const s = this.snap;
    s.time = this.audio.currentTime || 0;
    s.duration = this.audio.duration || 0;
    s.volume = this.audio.volume;

    if (!this.analyser || !this.freq || !this.ctx || this.audio.paused) {
      s.bass *= 0.9;
      s.mid *= 0.9;
      s.treble *= 0.9;
      s.energy *= 0.9;
      s.beat *= 0.85;
      s.kick *= 0.8;
      s.snare *= 0.8;
      return;
    }

    this.analyser.getByteFrequencyData(this.freq as Uint8Array<ArrayBuffer>);
    const bass = this.bandAvg(this.freq, 20, 160);
    const lowMid = this.bandAvg(this.freq, 160, 500);
    const mid = this.bandAvg(this.freq, 500, 2000);
    const treble = this.bandAvg(this.freq, 2000, 12000);
    const energy = bass * 0.45 + lowMid * 0.25 + mid * 0.2 + treble * 0.1;

    // spectral flux on the low band -> onsets
    const bins = Math.min(48, this.freq.length);
    let flux = 0;
    for (let i = 0; i < bins; i++) {
      const v = this.freq[i] / 255;
      const d = v - this.lastFlux[i];
      if (d > 0) flux += d;
      this.lastFlux[i] = v;
    }
    flux /= bins;
    this.fluxHistory.push(flux);
    if (this.fluxHistory.length > 90) this.fluxHistory.shift();
    const mean = this.fluxHistory.reduce((a, b) => a + b, 0) / Math.max(1, this.fluxHistory.length);
    const variance = this.fluxHistory.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, this.fluxHistory.length);
    const std = Math.sqrt(variance);
    const onset = flux > mean + 1.6 * std && flux > 0.015;

    if (onset) {
      const now = s.time;
      this.beatTimes.push(now);
      if (this.beatTimes.length > 40) this.beatTimes.shift();
      if (this.lastBeatAt < 0 || now - this.lastBeatAt > 0.18) {
        this.lastBeatAt = now;
        this.beatPulse = 1;
        // kick = very low band dominant onset; snare = mid-band flux
        const kickness = bass / Math.max(0.001, mid + treble);
        s.kick = Math.min(1, 0.4 + kickness * 0.8);
        s.snare = Math.min(1, Math.max(0, 1 - kickness) * (0.3 + mid * 2));
      }
    }

    // bpm estimate from median beat interval
    if (this.beatTimes.length > 6) {
      const iv: number[] = [];
      for (let i = 1; i < this.beatTimes.length; i++) {
        const d = this.beatTimes[i] - this.beatTimes[i - 1];
        if (d > 0.42 && d < 1.4) iv.push(d);
      }
      if (iv.length > 3) {
        iv.sort((a, b) => a - b);
        const med = iv[Math.floor(iv.length / 2)];
        s.bpm = Math.round(60 / med);
      }
    }

    // energy history for section heuristic + level display
    this.energyHistory.push(energy);
    if (this.energyHistory.length > 600) this.energyHistory.shift();
    s.levelHistory = this.energyHistory.slice(-48);

    // smooth
    const k = 0.35;
    s.bass += (bass - s.bass) * k;
    s.mid += (mid - s.mid) * k;
    s.treble += (treble - s.treble) * k;
    s.energy += (energy - s.energy) * k;
    this.beatPulse *= 0.82;
    s.beat = Math.max(s.beat * 0.8, this.beatPulse);
    s.kick *= 0.75;
    s.snare *= 0.75;

    s.section = sectionFromProfile(this.profile, s.time) ?? estimateSection(s.time, s.duration, s.energy, this.energyHistory);

    // ---- song-adaptive motion parameters (smoothed) ----
    const prof = this.profile;
    const tempoN = prof ? prof.tempoN : clamp01(((s.bpm || 100) - 55) / 110);
    let targetSpeed = 0.62 + tempoN * 0.95; // ~0.62 slow .. ~1.57 fast
    // intensity: live energy relative to recent peak + section shading
    let eMax = 0.05;
    for (const v of this.energyHistory) eMax = Math.max(eMax, v);
    let targetInt = clamp01(0.35 + (s.energy / eMax) * 0.65);
    if (s.section === 'chorus') targetInt = clamp01(targetInt + 0.16);
    else if (s.section === 'intro' || s.section === 'outro') targetInt = clamp01(targetInt - 0.28);
    else if (s.section === 'bridge') targetInt = clamp01(targetInt - 0.1);
    if (!prof) targetInt *= 0.85; // less confident without a profile

    const mode = this.adapt.mode;
    if (mode === 'subtle') { targetInt *= 0.5; targetSpeed *= 0.85; }
    else if (mode === 'energetic') { targetInt = Math.min(1, targetInt * 1.18); targetSpeed *= 1.08; }
    else if (mode === 'manual') { targetSpeed = this.adapt.manualSpeed; targetInt = this.adapt.manualIntensity; }
    else targetInt = Math.min(targetInt, this.adapt.max);

    this.motionSpeed += (targetSpeed - this.motionSpeed) * 0.045;
    this.motionIntensity += (targetInt - this.motionIntensity) * 0.05;
    s.motionSpeed = this.motionSpeed;
    s.motionIntensity = this.motionIntensity;
    void lowMid;
  }
}

function sectionFromProfile(prof: SongProfile | null, t: number): AudioState['section'] | null {
  if (!prof?.sections?.length) return null;
  for (const s of prof.sections) {
    if (t >= s.start && t < s.end) return s.name;
  }
  return prof.sections[prof.sections.length - 1]?.name ?? null;
}

function clamp01(v: number) {
  return Math.min(1, Math.max(0, v));
}

function estimateSection(
  t: number,
  dur: number,
  energy: number,
  hist: number[],
): AudioState['section'] {
  if (!dur || hist.length < 30) return 'unknown';
  if (t < dur * 0.08) return energy < 0.25 ? 'intro' : 'verse';
  if (t > dur * 0.92) return 'outro';
  if (hist.length < 10) return 'unknown';
  const sorted = [...hist].sort((a, b) => a - b);
  const p75 = sorted[Math.floor(sorted.length * 0.75)] || 1;
  const p40 = sorted[Math.floor(sorted.length * 0.4)] || 0.2;
  const rel = energy / Math.max(0.05, p75);
  if (rel > 0.8) return 'chorus';
  if (energy < p40 * 0.8) return t > dur * 0.7 ? 'outro' : 'verse';
  // crude bridge: quieter middle third after first high-energy region
  if (t > dur * 0.45 && t < dur * 0.75 && rel < 0.55 && energy > p40) return 'bridge';
  return 'verse';
}

export const audioEngine = new AudioEngine();
