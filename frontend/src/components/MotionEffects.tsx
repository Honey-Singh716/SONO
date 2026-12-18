import { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { audioEngine } from '../audio/AudioEngine';

/**
 * Animated 4-bar equalizer synced at 60fps directly to live bass/mid/treble/energy.
 * Updates DOM transforms inside requestAnimationFrame so parent React trees never re-render.
 */
export function LiveEqualizer({
  playing,
  size = 'sm',
  color,
  className = '',
}: {
  playing: boolean;
  size?: 'sm' | 'md';
  color?: string;
  className?: string;
}) {
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const playingRef = useRef(playing);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    let raf = 0;
    const smooth = [0.22, 0.22, 0.22, 0.22];
    const loop = (now: number) => {
      const snap = audioEngine.snapshot();
      const active = playingRef.current || snap.playing;
      const t = now * 0.008;
      const targets = active
        ? [
            0.24 + Math.min(0.76, snap.bass * 0.72 + Math.abs(Math.sin(t * 1.1)) * 0.22),
            0.26 + Math.min(0.74, snap.energy * 0.68 + Math.abs(Math.cos(t * 1.45)) * 0.28),
            0.24 + Math.min(0.76, snap.mid * 0.74 + Math.abs(Math.sin(t * 1.7 + 1.2)) * 0.24),
            0.22 + Math.min(0.78, (snap.treble + snap.beat * 0.45) * 0.65 + Math.abs(Math.cos(t * 1.3 + 2.1)) * 0.2),
          ]
        : [0.22, 0.34, 0.26, 0.2];

      let moving = active;
      for (let i = 0; i < 4; i += 1) {
        smooth[i] += (targets[i] - smooth[i]) * (active ? 0.28 : 0.14);
        if (Math.abs(targets[i] - smooth[i]) > 0.004) moving = true;
        const el = barRefs.current[i];
        if (el) {
          el.style.transform = `scaleY(${smooth[i].toFixed(3)})`;
        }
      }
      if (moving) raf = requestAnimationFrame(loop);
      else raf = 0;
    };
    raf = requestAnimationFrame(loop);
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [playing]);

  return (
    <span className={`live-eq live-eq-${size} ${className}`} aria-hidden="true">
      {[0, 1, 2, 3].map((idx) => (
        <span
          key={idx}
          ref={(el) => {
            barRefs.current[idx] = el;
          }}
          style={color ? { background: color } : undefined}
        />
      ))}
    </span>
  );
}

/**
 * Audio-reactive ambient halo & beat-synced artwork frame pulse for Listen Standard/Lyrics stages.
 * Driven in its own rAF loop with zero React re-renders.
 */
export function AudioReactiveStage({
  artwork,
  playing,
  children,
}: {
  artwork?: string;
  playing: boolean;
  children: React.ReactNode;
}) {
  const haloRef = useRef<HTMLDivElement>(null);
  const pulseRef = useRef<HTMLDivElement>(null);
  const playingRef = useRef(playing);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    let raf = 0;
    let smoothKick = 0;
    let smoothEnergy = 0;

    const loop = () => {
      const snap = audioEngine.snapshot();
      const active = playingRef.current || snap.playing;
      const targetKick = active ? snap.kick * 0.65 + snap.beat * 0.35 : 0;
      const targetEnergy = active ? snap.energy : 0;
      smoothKick += (targetKick - smoothKick) * 0.22;
      smoothEnergy += (targetEnergy - smoothEnergy) * 0.14;

      if (haloRef.current) {
        const s = 1 + smoothEnergy * 0.12 + smoothKick * 0.08;
        const opacity = 0.24 + smoothEnergy * 0.42 + smoothKick * 0.18;
        haloRef.current.style.transform = `translate3d(-50%, -50%, 0) scale(${s.toFixed(4)})`;
        haloRef.current.style.opacity = Math.min(0.86, opacity).toFixed(3);
      }
      if (pulseRef.current) {
        const cardScale = 1 + smoothKick * 0.032 + smoothEnergy * 0.012;
        pulseRef.current.style.transform = `scale(${cardScale.toFixed(4)})`;
      }

      if (active || smoothKick > 0.004 || smoothEnergy > 0.004) {
        raf = requestAnimationFrame(loop);
      } else {
        raf = 0;
      }
    };

    raf = requestAnimationFrame(loop);
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [playing, artwork]);

  return (
    <div className="audio-stage-wrap">
      {artwork && (
        <div
          className="audio-stage-art-blur"
          style={{ backgroundImage: `url(${artwork})` }}
          aria-hidden="true"
        />
      )}
      <div ref={haloRef} className="audio-stage-halo" aria-hidden="true" />
      <motion.div
        ref={pulseRef}
        className="audio-stage-core"
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
      >
        {children}
      </motion.div>
    </div>
  );
}
