import { useEffect, useState } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import type { AudioState } from '../types';

/**
 * Subscribes to the audio engine at animation-frame rate and returns a fresh
 * snapshot each frame, so lyric templates animate smoothly off the real
 * playback clock (and keep working while seeking / paused).
 */
export function useAudioFrame(): AudioState {
  const [s, setS] = useState<AudioState>(() => ({ ...audioEngine.snapshot() }));
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      setS({ ...audioEngine.snapshot() });
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return s;
}
