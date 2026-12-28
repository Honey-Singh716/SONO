import type { AudioState } from '../types';
import { analyzeAudio, type SongProfile } from './profile';

type Listener = (s: AudioState) => void;

interface UploadPlaybackEntry {
  url: string;
  direct: boolean;
  expiresAt: number;
}

const FFT_SIZE = 2048;
const UPLOAD_AUDIO_RE = /\/api(?:\/v1)?\/uploads\/([^/]+)\/audio(?:\?|$)/;

function normalizeHref(url: string): string {
  if (!url) return '';
  try {
    return typeof window !== 'undefined' ? new URL(url, window.location.href).href : url;
  } catch {
    return url;
  }
}

function appendProxyQuery(url: string): string {
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.href : 'http://localhost');
    parsed.searchParams.set('proxy', '1');
    return parsed.toString();
  } catch {
    return url.includes('?') ? `${url}&proxy=1` : `${url}?proxy=1`;
  }
}

function playbackResolverUrl(uploadAudioUrl: string): string | null {
  if (!UPLOAD_AUDIO_RE.test(uploadAudioUrl)) return null;
  const idx = uploadAudioUrl.indexOf('/audio');
  return idx >= 0 ? `${uploadAudioUrl.slice(0, idx)}/playback` : null;
}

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

  private logicalUrl = '';
  private resolvedUrl = '';
  private resolvedDirect = false;
  private loadGeneration = 0;
  private wantPlaying = false;
  private retriedCurrent = false;
  private playbackError: string | null = null;
  private analyzeTimer = 0;
  private uploadCache = new Map<string, UploadPlaybackEntry>();
  private pendingUploadLookups = new Map<string, Promise<UploadPlaybackEntry | null>>();

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.audio.crossOrigin = 'anonymous';
    this.audio.addEventListener('ended', () => {
      this.wantPlaying = false;
      this.emit();
    });
    this.audio.addEventListener('loadedmetadata', () => {
      this.playbackError = null;
      this.emit();
    });
    this.audio.addEventListener('canplay', () => {
      this.playbackError = null;
      this.emit();
    });
    this.audio.addEventListener('playing', () => {
      this.playbackError = null;
      this.scheduleAnalyze();
      this.emit();
    });
    this.audio.addEventListener('seeked', () => this.emit());
    this.audio.addEventListener('error', () => {
      void this.handleMediaError();
    });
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
      error: null,
    };
  }

  /** Must be called synchronously inside a user gesture to satisfy browser autoplay rules. */
  unlock() {
    this.ensureGraph();
  }

  ensureGraph() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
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

  isCurrentSrc(url: string): boolean {
    if (!url || !url.trim()) return false;
    if (this.audio.error) return false;
    if (!this.logicalUrl) return false;
    return normalizeHref(this.logicalUrl) === normalizeHref(url);
  }

  warmSrc(url: string) {
    if (!url || !UPLOAD_AUDIO_RE.test(url)) return;
    void this.resolveUploadTarget(url);
  }

  /** Swap the logical URL after a background upload completes without interrupting active playback. */
  promoteSrc(fromLocalUrl: string, toCloudUrl: string) {
    if (!fromLocalUrl || !toCloudUrl) return;
    if (this.isCurrentSrc(fromLocalUrl)) {
      this.logicalUrl = toCloudUrl;
      this.warmSrc(toCloudUrl);
    }
  }

  setSrc(url: string) {
    const gen = ++this.loadGeneration;
    this.logicalUrl = url;
    this.retriedCurrent = false;
    this.playbackError = null;
    if (this.analyzeTimer) {
      clearTimeout(this.analyzeTimer);
      this.analyzeTimer = 0;
    }
    this.resetAnalysis();
    this.profile = null;
    this.profileUrl = null;

    if (!url || !url.trim()) {
      this.resolvedUrl = '';
      this.resolvedDirect = false;
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.emit();
      return;
    }

    const cached = UPLOAD_AUDIO_RE.test(url) ? this.getCachedUploadTarget(url) : null;
    if (cached) {
      this.applyAudioElementSource(cached.url, cached.direct ? 'anonymous' : 'use-credentials', cached.direct);
      return;
    }

    const initialCors: 'anonymous' | 'use-credentials' | null = UPLOAD_AUDIO_RE.test(url)
      ? 'use-credentials'
      : url.startsWith('blob:') || url.startsWith('data:')
        ? null
        : 'anonymous';
    this.applyAudioElementSource(url, initialCors, false);

    if (UPLOAD_AUDIO_RE.test(url)) {
      void this.resolveUploadTarget(url).then((target) => {
        if (!target || gen !== this.loadGeneration || this.logicalUrl !== url) return;
        if (target.direct && this.resolvedUrl !== target.url) {
          const shouldResume = this.wantPlaying && (this.audio.paused || this.audio.currentTime === 0);
          if (this.audio.paused || this.audio.error) {
            this.applyAudioElementSource(target.url, 'anonymous', true);
            if (shouldResume) void this.attemptAudioPlay(gen);
          }
        }
      });
    }
  }

  private applyAudioElementSource(url: string, cors: 'anonymous' | 'use-credentials' | null, direct: boolean) {
    this.resolvedUrl = url;
    this.resolvedDirect = direct;
    if (cors) this.audio.crossOrigin = cors;
    else this.audio.removeAttribute('crossorigin');
    this.audio.src = url;
    this.audio.load();
    this.emit();
  }

  private getCachedUploadTarget(logicalUrl: string): UploadPlaybackEntry | null {
    const entry = this.uploadCache.get(logicalUrl);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.uploadCache.delete(logicalUrl);
      return null;
    }
    return entry;
  }

  private async resolveUploadTarget(logicalUrl: string, forceRefresh = false): Promise<UploadPlaybackEntry | null> {
    if (!forceRefresh) {
      const cached = this.getCachedUploadTarget(logicalUrl);
      if (cached) return cached;
      const inflight = this.pendingUploadLookups.get(logicalUrl);
      if (inflight) return inflight;
    }
    const resolverUrl = playbackResolverUrl(logicalUrl);
    if (!resolverUrl) return null;

    const work = (async (): Promise<UploadPlaybackEntry | null> => {
      try {
        const res = await fetch(resolverUrl, {
          headers: { Accept: 'application/json' },
          credentials: 'include',
        });
        if (!res.ok) return null;
        const payload = await res.json() as { url?: string; direct?: boolean };
        if (typeof payload.url !== 'string' || !payload.url) return null;
        const entry: UploadPlaybackEntry = {
          url: payload.url,
          direct: payload.direct === true,
          expiresAt: Date.now() + 45 * 60 * 1000,
        };
        this.uploadCache.set(logicalUrl, entry);
        return entry;
      } catch {
        return null;
      } finally {
        this.pendingUploadLookups.delete(logicalUrl);
      }
    })();
    this.pendingUploadLookups.set(logicalUrl, work);
    return work;
  }

  private async handleMediaError() {
    const gen = this.loadGeneration;
    const logical = this.logicalUrl;
    if (!logical) {
      this.emit();
      return;
    }
    if (!this.retriedCurrent) {
      this.retriedCurrent = true;
      if (UPLOAD_AUDIO_RE.test(logical)) {
        this.uploadCache.delete(logical);
        const fresh = await this.resolveUploadTarget(logical, true);
        if (gen !== this.loadGeneration) return;
        if (fresh && fresh.direct && this.resolvedUrl !== fresh.url) {
          this.applyAudioElementSource(fresh.url, 'anonymous', true);
          if (this.wantPlaying) await this.attemptAudioPlay(gen);
          return;
        }
        const proxyUrl = appendProxyQuery(logical);
        if (this.resolvedUrl !== proxyUrl) {
          this.applyAudioElementSource(proxyUrl, 'use-credentials', false);
          if (this.wantPlaying) await this.attemptAudioPlay(gen);
          return;
        }
      } else {
        // Retry external / catalog stream once in case of transient upstream hiccup
        const cors: 'anonymous' | null = logical.startsWith('blob:') || logical.startsWith('data:') ? null : 'anonymous';
        this.applyAudioElementSource(logical, cors, false);
        if (this.wantPlaying) await this.attemptAudioPlay(gen);
        return;
      }
    }
    this.wantPlaying = false;
    this.playbackError = 'Unable to play this track right now.';
    this.emit();
  }

  reset() {
    this.loadGeneration += 1;
    this.wantPlaying = false;
    this.logicalUrl = '';
    this.resolvedUrl = '';
    this.resolvedDirect = false;
    this.playbackError = null;
    if (this.analyzeTimer) {
      clearTimeout(this.analyzeTimer);
      this.analyzeTimer = 0;
    }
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

  private scheduleAnalyze() {
    const targetUrl = this.resolvedUrl || this.logicalUrl;
    if (!targetUrl || this.profileUrl === targetUrl) return;
    if (this.analyzeTimer) clearTimeout(this.analyzeTimer);
    const gen = this.loadGeneration;
    const withCreds = !this.resolvedDirect && UPLOAD_AUDIO_RE.test(targetUrl);
    this.analyzeTimer = window.setTimeout(() => {
      this.analyzeTimer = 0;
      if (gen !== this.loadGeneration || this.audio.paused) return;
      this.analyzeTrack(targetUrl, withCreds);
    }, 1500);
  }

  private analyzeTrack(url: string, withCredentials: boolean) {
    if (this.profileUrl === url) return;
    this.profileUrl = url;
    void analyzeAudio(url, undefined, withCredentials).then((p) => {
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

  private async attemptAudioPlay(gen: number) {
    try {
      await this.audio.play();
      if (gen === this.loadGeneration) {
        this.playbackError = null;
        this.emit();
      }
    } catch (error) {
      if (gen !== this.loadGeneration) return;
      const name = error instanceof Error ? error.name : '';
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError') {
        this.wantPlaying = false;
        this.playbackError = 'Tap Play to start audio.';
        this.emit();
        return;
      }
      if (this.audio.error) {
        await this.handleMediaError();
      } else {
        this.emit();
      }
    }
  }

  play() {
    this.wantPlaying = true;
    this.playbackError = null;
    this.ensureGraph();
    void this.attemptAudioPlay(this.loadGeneration);
    this.startLoop();
    this.emit();
  }

  pause() {
    this.wantPlaying = false;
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
      error: this.playbackError,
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
