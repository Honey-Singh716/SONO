import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Pause, Play, SkipBack, SkipForward, Volume2, VolumeX, Heart,
  Repeat, Repeat1, Shuffle, ListMusic, Type, Maximize2, Settings2,
} from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { audioEngine } from '../audio/AudioEngine';
import QueueDrawer from './QueueDrawer';
import { LiveEqualizer } from './MotionEffects';
import { displayTrackTitle } from '../lib/trackTitle';

function fmt(t: number) {
  if (!Number.isFinite(t)) return '0:00';
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function PlayerBar() {
  const {
    current, audio, toggle, next, prev, seek, settings, updateSettings,
    toggleFavorite, queue,
  } = usePlayer();
  const location = useLocation();
  const [queueOpen, setQueueOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const dotRef = useRef<HTMLDivElement>(null);
  const dragPctRef = useRef<number | null>(null);
  const lastDragSeekAtRef = useRef(0);
  const closeQueue = useCallback(() => setQueueOpen(false), []);

  const shown = audio.time;
  const pct = audio.duration ? Math.min(100, Math.max(0, (shown / audio.duration) * 100)) : 0;
  const displayTitle = current ? displayTrackTitle(current.title) : '';

  useEffect(() => setQueueOpen(false), [location.pathname]);

  useEffect(() => {
    let raf = 0;
    const syncBar = () => {
      raf = requestAnimationFrame(syncBar);
      if (dragPctRef.current !== null) return;
      const snap = audioEngine.snapshot();
      const nextPct = snap.duration ? Math.min(100, Math.max(0, (snap.time / snap.duration) * 100)) : 0;
      if (fillRef.current) fillRef.current.style.width = `${nextPct.toFixed(3)}%`;
      if (dotRef.current) dotRef.current.style.left = `${nextPct.toFixed(3)}%`;
    };
    raf = requestAnimationFrame(syncBar);
    return () => cancelAnimationFrame(raf);
  }, []);

  const fracFromEvent = (clientX: number) => {
    const el = barRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0;
  };

  const paintBarPct = (nextPct: number) => {
    if (fillRef.current) fillRef.current.style.width = `${nextPct.toFixed(3)}%`;
    if (dotRef.current) dotRef.current.style.left = `${nextPct.toFixed(3)}%`;
  };

  const seekFromEvent = (clientX: number, commit: boolean) => {
    if (!audio.duration) return;
    const f = fracFromEvent(clientX);
    const nextPct = f * 100;
    paintBarPct(nextPct);
    const now = performance.now();
    if (commit || now - lastDragSeekAtRef.current >= 90) {
      lastDragSeekAtRef.current = now;
      seek(f * audio.duration);
    }
  };

  const cycleRepeat = () =>
    updateSettings({ repeat: settings.repeat === 'off' ? 'all' : settings.repeat === 'all' ? 'one' : 'off' });

  if (!current) return null;

  return (
    <>
      <div className="playerbar">
        {/* left: artwork + meta + like */}
        <div className="pb-left">
          <Link to="/listen" className="pb-track">
            <span className="pb-art-wrap">
              {current.artwork
                ? <img src={current.artwork} alt="" className="pb-art" />
                : <span className="pb-art pb-art-placeholder"><ListMusic size={19} aria-hidden="true" /></span>}
              {audio.playing && (
                <span className="pb-art-eq">
                  <LiveEqualizer playing={audio.playing} size="sm" />
                </span>
              )}
            </span>
            <div className="pb-meta">
              <div className="pb-title" title={displayTitle}>{displayTitle}</div>
              <div className="pb-artist" role={audio.error ? 'status' : undefined}>
                {audio.error ? audio.error : current.artist}
              </div>
            </div>
          </Link>
          <motion.button
            className={`pb-icon fav ${current.favorite ? 'on' : ''}`}
            onClick={() => toggleFavorite(current.id)}
            whileTap={{ scale: 0.84 }}
            animate={current.favorite ? { scale: [1, 1.28, 1] } : { scale: 1 }}
            transition={{ duration: 0.28 }}
            aria-label={current.favorite ? `Unlike ${current.title}` : `Like ${current.title}`}
            aria-pressed={!!current.favorite}
          >
            <Heart size={15} fill={current.favorite ? 'currentColor' : 'none'} />
          </motion.button>
        </div>

        {/* centre: transport + seek */}
        <div className="pb-center">
          <div className="pb-controls">
            <button
              className={settings.shuffle ? 'on' : ''}
              onClick={() => updateSettings({ shuffle: !settings.shuffle })}
              aria-label="Shuffle"
            ><Shuffle size={15} /></button>
            <motion.button whileTap={{ scale: 0.88 }} onClick={prev} aria-label="Previous"><SkipBack size={17} fill="currentColor" /></motion.button>
            <motion.button className="pb-play" whileHover={{ scale: 1.07 }} whileTap={{ scale: 0.91 }} onClick={toggle} aria-label={audio.playing ? 'Pause' : 'Play'}>
              {audio.playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
            </motion.button>
            <motion.button whileTap={{ scale: 0.88 }} onClick={next} aria-label="Next"><SkipForward size={17} fill="currentColor" /></motion.button>
            <button
              className={settings.repeat !== 'off' ? 'on' : ''}
              onClick={cycleRepeat}
              aria-label={`Repeat ${settings.repeat}`}
              aria-pressed={settings.repeat !== 'off'}
              title={`Repeat ${settings.repeat}`}
            >
              {settings.repeat === 'one' ? <Repeat1 size={15} /> : <Repeat size={15} />}
            </button>
            <button
              className={`pb-icon ${queueOpen ? 'on' : ''}`}
              onClick={() => setQueueOpen((v) => !v)}
              title="Queue"
              aria-label="Queue"
              aria-pressed={queueOpen}
            >
              <ListMusic size={15} />
              {queue.length > 1 && <span className="pb-badge">{queue.length - 1}</span>}
            </button>
          </div>
          <div className="pb-seekrow">
            <span className="pb-time">{fmt(audio.time)}</span>
            <div
              ref={barRef}
              className="pb-seek"
              role="slider"
              aria-label="Playback position"
              aria-valuemin={0}
              aria-valuemax={audio.duration || 0}
              aria-valuenow={Math.min(audio.time, audio.duration || 0)}
              aria-valuetext={`${fmt(audio.time)} of ${fmt(audio.duration)}`}
              aria-disabled={!audio.duration}
              tabIndex={audio.duration ? 0 : -1}
              onClick={(e) => seekFromEvent(e.clientX, true)}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                dragPctRef.current = fracFromEvent(e.clientX) * 100;
                seekFromEvent(e.clientX, true);
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) {
                  dragPctRef.current = fracFromEvent(e.clientX) * 100;
                  seekFromEvent(e.clientX, false);
                }
              }}
              onPointerUp={(e) => {
                if (dragPctRef.current !== null) {
                  dragPctRef.current = null;
                  seekFromEvent(e.clientX, true);
                }
              }}
              onPointerCancel={() => { dragPctRef.current = null; }}
              onKeyDown={(e) => {
                if (!audio.duration) return;
                const step = e.shiftKey ? 15 : 5;
                if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') seek(Math.max(0, audio.time - step));
                else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') seek(Math.min(audio.duration, audio.time + step));
                else if (e.key === 'Home') seek(0);
                else if (e.key === 'End') seek(audio.duration);
                else return;
                e.preventDefault();
              }}
            >
              <div ref={fillRef} className="pb-seek-fill" style={{ width: `${pct}%` }} />
              <div ref={dotRef} className="pb-seek-dot" style={{ left: `${pct}%` }} />
            </div>
            <span className="pb-time">{fmt(audio.duration)}</span>
          </div>
        </div>

        {/* right: lyrics / queue / volume / immersive / customize */}
        <div className="pb-right">
          <Link to="/listen" className="pb-icon" title="Lyrics & visuals" aria-label="Lyrics">
            <Type size={15} />
          </Link>
          <div className="pb-volume">
            <button
              className="pb-icon"
              onClick={() => updateSettings({ volume: settings.volume === 0 ? 0.8 : 0 })}
              aria-label={settings.volume === 0 ? 'Unmute' : 'Mute'}
              title={settings.volume === 0 ? 'Unmute' : 'Mute'}
            >
              {settings.volume === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            <input
              type="range"
              min={0} max={1} step={0.01}
              value={settings.volume}
              aria-label="Volume"
              onChange={(e) => updateSettings({ volume: parseFloat(e.target.value) })}
            />
          </div>
          <Link to="/listen" className="pb-icon" title="Customize visuals" aria-label="Customize">
            <Settings2 size={15} />
          </Link>
          <Link to="/listen" className="pb-icon" title="Immersive mode" aria-label="Immersive">
            <Maximize2 size={15} />
          </Link>
        </div>
      </div>
      <QueueDrawer open={queueOpen} onClose={closeQueue} />
    </>
  );
}
