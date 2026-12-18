import { useEffect, useRef } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import { STYLES, makeVisualState, type VisualOpts } from './styles';
import type { StyleId } from '../types';

interface Props {
  style: StyleId;
  artworkUrl: string | null;
  title: string;
  opts: VisualOpts;
}

export default function VisualCanvas({ style, artworkUrl, title, opts }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const artRef = useRef<HTMLImageElement | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const titleRef = useRef(title);
  titleRef.current = title;
  const stateRef = useRef(makeVisualState(style));
  const perfT = useRef(0);
  const styleChangeT = useRef(0);
  const reducedRef = useRef(false);
  useEffect(() => {
    reducedRef.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);

  // reload artwork when url changes
  useEffect(() => {
    if (!artworkUrl) {
      artRef.current = null;
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = artworkUrl;
    img.onload = () => (artRef.current = img);
    img.onerror = () => (artRef.current = null);
    artRef.current = null;
  }, [artworkUrl]);

  // rebuild particles when style changes + mark transition start
  useEffect(() => {
    stateRef.current = makeVisualState(style);
    styleChangeT.current = performance.now();
  }, [style]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let last = performance.now();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, optsRef.current && 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      perfT.current += dt;

      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (w < 2 || h < 2) return;

      const audio = audioEngine.snapshot();
      // visual clock: always real elapsed time — smooth motion while playing,
      // paused, seeking; audio features (beat/bass/energy) drive the reactive layer
      const t = perfT.current;

      const o = { ...optsRef.current };
      // song-adaptive intensity from the analysis engine (+ reduced-motion respect)
      o.intensity = Math.min(1, o.intensity * (0.6 + audio.motionIntensity * 0.8));
      if (reducedRef.current) o.intensity *= 0.4;
      if (!o.effectsOn) {
        o.intensity = Math.min(o.intensity, 0.15);
        o.particleDensity = 0;
      }

      STYLES[style].render({
        ctx,
        w,
        h,
        t,
        audio,
        art: artRef.current,
        title: titleRef.current,
        opts: o,
        particles: stateRef.current.particles,
        seed: stateRef.current.seed,
      });

      // style-switch transition: quick cinematic dip instead of a hard cut
      const sinceChange = now - styleChangeT.current;
      if (sinceChange < 550) {
        ctx.fillStyle = `rgba(0,0,0,${(1 - sinceChange / 550) * 0.85})`;
        ctx.fillRect(0, 0, w, h);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [style]);

  return <canvas ref={canvasRef} className="visual-canvas" aria-hidden="true" />;
}
