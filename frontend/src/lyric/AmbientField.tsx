import { useEffect, useRef } from 'react';
import { audioEngine } from '../audio/AudioEngine';

interface P {
  x: number; y: number;      // 0..1
  vx: number; vy: number;
  r: number;                 // radius px
  seed: number;
  tw: number;                // twinkle phase
}

/**
 * AmbientField — a living particle layer behind lyric content.
 * Reads the audio engine directly per frame (no React re-renders):
 * drift speed & density follow energy/treble, bass displaces the field,
 * quiet sections settle into a gentle float. Respects reduced-motion.
 */
export default function AmbientField({ count = 42, className = '' }: { count?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const countRef = useRef(count);
  countRef.current = count;

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0, H = 0, dpr = 1;
    const parts: P[] = [];

    const seed = () => {
      parts.length = 0;
      for (let i = 0; i < countRef.current; i++) {
        parts.push({
          x: Math.random(), y: Math.random(),
          vx: (Math.random() - 0.5) * 0.008,
          vy: (Math.random() - 0.5) * 0.008 - 0.002,
          r: 0.8 + Math.random() * 2.4,
          seed: Math.random() * 100,
          tw: Math.random() * Math.PI * 2,
        });
      }
    };

    const resize = () => {
      const rect = cv.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = rect.width; H = rect.height;
      cv.width = Math.max(1, W * dpr);
      cv.height = Math.max(1, H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    seed();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      const a = audioEngine.snapshot();
      const energy = a.energy;
      const speedMul = reduced ? 0.3 : 0.6 + a.motionSpeed * 0.7;

      ctx.clearRect(0, 0, W, H);

      for (const p of parts) {
        // layered-sine turbulence → organic, non-random drift
        const turb = 0.00022 * (0.4 + energy);
        p.x += (p.vx * speedMul * (0.5 + energy * 1.8) + Math.sin(t * 0.6 + p.seed) * turb) * dt * 60;
        p.y += (p.vy * speedMul * (0.5 + energy * 1.8) + Math.cos(t * 0.5 + p.seed * 1.3) * turb - a.treble * 0.0004 * speedMul) * dt * 60;
        // bass displacement: whole field breathes
        const bx = (p.x - 0.5) * a.bass * 0.006;
        const by = (p.y - 0.5) * a.bass * 0.006;
        p.x += bx * dt * 60; p.y += by * dt * 60;
        // wrap
        if (p.x < -0.05) p.x = 1.05; else if (p.x > 1.05) p.x = -0.05;
        if (p.y < -0.05) p.y = 1.05; else if (p.y > 1.05) p.y = -0.05;

        const twinkle = 0.5 + 0.5 * Math.sin(t * (1.2 + energy) + p.tw);
        const alpha = (0.05 + energy * 0.10 + a.treble * 0.08) * twinkle * (reduced ? 0.7 : 1);
        if (alpha < 0.01) continue;
        const x = p.x * W, y = p.y * H;
        const r = p.r * (0.8 + a.beat * 0.5 + energy * 0.4);
        const g = ctx.createRadialGradient(x, y, 0, x, y, r * 4);
        g.addColorStop(0, `rgba(255,255,255,${alpha})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r * 4, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);

  return <canvas ref={ref} className={`ambient-field ${className}`} aria-hidden />;
}
