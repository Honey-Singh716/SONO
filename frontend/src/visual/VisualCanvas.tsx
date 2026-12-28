import { useEffect, useRef } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import { STYLES, makeVisualState, rgba, type VisualOpts } from './styles';
import type { StyleId } from '../types';

interface Props {
  style: StyleId;
  artworkUrl: string | null;
  title: string;
  opts: VisualOpts;
}

const TRANSITION_MS = 950;

function easeInOutCubic(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export default function VisualCanvas({ style, artworkUrl, title, opts }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const artRef = useRef<HTMLImageElement | null>(null);
  const optsRef = useRef(opts);
  const titleRef = useRef(title);
  const styleRef = useRef<StyleId>(style);
  const stateRef = useRef(makeVisualState(style));
  const prevStyleRef = useRef<StyleId | null>(null);
  const prevStateRef = useRef(stateRef.current);
  const transitionStartRef = useRef(0);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const perfT = useRef(0);
  const reducedRef = useRef(false);

  useEffect(() => {
    optsRef.current = opts;
  }, [opts]);

  useEffect(() => {
    titleRef.current = title;
  }, [title]);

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
    img.onload = () => {
      artRef.current = img;
    };
    img.onerror = () => {
      artRef.current = null;
    };
  }, [artworkUrl]);

  // Smooth morph / crossfade transition when visual style switches (zero rAF restart, zero black cut)
  useEffect(() => {
    if (styleRef.current === style) return;
    prevStyleRef.current = styleRef.current;
    prevStateRef.current = stateRef.current;
    styleRef.current = style;
    stateRef.current = makeVisualState(style);
    transitionStartRef.current = performance.now();
  }, [style]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = { w: 0, h: 0, dpr: 1 };
    let raf = 0;
    let last = performance.now();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const rect = canvas.getBoundingClientRect();
      size.w = rect.width;
      size.h = rect.height;
      size.dpr = dpr;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (offscreenRef.current) {
        offscreenRef.current.width = canvas.width;
        offscreenRef.current.height = canvas.height;
        const octx = offscreenRef.current.getContext('2d');
        octx?.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      perfT.current += dt;

      const { w, h, dpr } = size;
      if (w < 2 || h < 2) return;

      const audio = audioEngine.snapshot();
      const t = perfT.current;

      const o = { ...optsRef.current };
      o.intensity = Math.min(1, o.intensity * (0.6 + audio.motionIntensity * 0.8));
      if (reducedRef.current) o.intensity *= 0.4;
      if (!o.effectsOn) {
        o.intensity = Math.min(o.intensity, 0.15);
        o.particleDensity = 0;
      }

      const activeStyle = styleRef.current;
      const prevStyle = prevStyleRef.current;
      const elapsedTransition = now - transitionStartRef.current;
      const transitionDuration = reducedRef.current ? 300 : TRANSITION_MS;
      const transitioning = !!prevStyle && elapsedTransition < transitionDuration;

      if (transitioning && prevStyle) {
        const rawProgress = Math.min(1, Math.max(0, elapsedTransition / transitionDuration));
        const p = easeInOutCubic(rawProgress);

        if (!offscreenRef.current) {
          offscreenRef.current = document.createElement('canvas');
          offscreenRef.current.width = canvas.width;
          offscreenRef.current.height = canvas.height;
        }
        const prevCanvas = offscreenRef.current;
        const pctx = prevCanvas.getContext('2d');
        if (pctx) {
          pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          STYLES[prevStyle].render({
            ctx: pctx,
            w,
            h,
            t,
            audio,
            art: artRef.current,
            title: titleRef.current,
            opts: o,
            particles: prevStateRef.current.particles,
            seed: prevStateRef.current.seed,
          });
        }

        // Render incoming world cleanly with subtle scale settle
        ctx.save();
        ctx.fillStyle = '#09090b';
        ctx.fillRect(0, 0, w, h);
        const inScale = 1.035 - p * 0.035;
        ctx.translate(w / 2, h / 2);
        ctx.scale(inScale, inScale);
        ctx.translate(-w / 2, -h / 2);
        STYLES[activeStyle].render({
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
        ctx.restore();

        // Crossfade outgoing world cleanly over top + subtle luminous iris veil
        if (pctx) {
          ctx.save();
          ctx.globalAlpha = 1 - p;
          const outScale = 1 + p * 0.035;
          ctx.translate(w / 2, h / 2);
          ctx.scale(outScale, outScale);
          ctx.translate(-w / 2, -h / 2);
          ctx.drawImage(prevCanvas, 0, 0, w, h);
          ctx.restore();
        }

        const sheen = Math.sin(p * Math.PI) * 0.14;
        if (sheen > 0.005) {
          const vg = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.65);
          vg.addColorStop(0, rgba(o.accent, sheen));
          vg.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = vg;
          ctx.fillRect(0, 0, w, h);
        }
      } else {
        if (prevStyleRef.current) prevStyleRef.current = null;
        STYLES[activeStyle].render({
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
      }
    };

    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="visual-canvas" aria-hidden="true" />;
}
