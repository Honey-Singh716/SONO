import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X, Play, ListMusic, Trash2, ArrowDown, ArrowUp } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import type { Track } from '../types';

/** Right-side queue drawer: now playing + up next, remove/clear, never interrupts audio. */
export default function QueueDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { queue, queueIndex, current, playTrack, removeFromQueue, reorderQueue, clearQueue, playNextTrack } = usePlayer();
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => closeRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus();
    };
  }, [open, onClose]);

  const upNext = queue.slice(queueIndex + 1);
  const totalSec = queue.reduce((a, t) => a + (t.duration || 0), 0);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="qd-back" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.aside
            ref={panelRef}
            className="queue-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="queue-title"
            initial={{ x: 340 }} animate={{ x: 0 }} exit={{ x: 340 }}
            transition={{ type: 'spring', stiffness: 320, damping: 32 }}
          >
            <div className="qd-head">
              <div>
                <div className="qd-title" id="queue-title"><ListMusic size={16} /> Queue</div>
                <div className="qd-sub">{upNext.length} up next · {fmtDur(totalSec)}</div>
              </div>
              <div className="qd-head-btns">
                <button className="ghost" onClick={clearQueue} disabled={!upNext.length} title="Clear queue">
                  <Trash2 size={14} />
                </button>
                <button ref={closeRef} onClick={onClose} aria-label="Close queue"><X size={16} /></button>
              </div>
            </div>

            {current && (
              <div className="qd-now">
                <div className="qd-label">Now playing</div>
                <QueueRow track={current} playing />
              </div>
            )}

            <div className="qd-label" style={{ marginTop: 14 }}>Up next</div>
            <div className="qd-list">
              {upNext.map((t, i) => {
                const gi = queueIndex + 1 + i;
                return (
                  <div key={`${t.id}-${gi}`} className="qd-row-wrap">
                    <QueueRow
                      track={t}
                      onPlay={() => playTrack(t, queue)}
                      onMenu={() => setMenuFor(menuFor === t.id ? null : t.id)}
                    />
                    {menuFor === t.id && (
                      <div className="qd-menu">
                        <button onClick={() => { playNextTrack(t); setMenuFor(null); }}>Play next</button>
                        <button disabled={gi === queueIndex + 1} onClick={() => { reorderQueue(gi, gi - 1); setMenuFor(null); }}><ArrowUp size={12} /> Move up</button>
                        <button disabled={gi === queue.length - 1} onClick={() => { reorderQueue(gi, gi + 1); setMenuFor(null); }}><ArrowDown size={12} /> Move down</button>
                        <button onClick={() => { removeFromQueue(gi); setMenuFor(null); }}>Remove</button>
                      </div>
                    )}
                  </div>
                );
              })}
              {!upNext.length && <div className="dim" style={{ padding: 14, fontSize: 12.5 }}>Nothing queued.</div>}
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

function QueueRow({ track, playing, onPlay, onMenu }: {
  track: Track; playing?: boolean; onPlay?: () => void; onMenu?: () => void;
}) {
  return (
    <div className={`qd-row ${playing ? 'playing' : ''}`}>
      <button className="qd-row-main" onClick={onPlay} disabled={!onPlay} aria-label={playing ? `${track.title} is now playing` : `Play ${track.title}`}>
        {track.artwork ? <img src={track.artwork} alt="" /> : <span className="qd-art-placeholder"><ListMusic size={17} /></span>}
        <span className="qd-meta">
          <span className="qd-t">{track.title}</span>
          <span className="qd-a">{track.artist}</span>
        </span>
        {playing ? (
          <span className="qd-eq" aria-hidden="true"><i /><i /><i /><i /></span>
        ) : <Play size={13} aria-hidden="true" />}
      </button>
      {onMenu && (
        <button className="qd-menu-trigger" onClick={onMenu} aria-label={`More options for ${track.title}`} title="More options">
          ⋯
        </button>
      )}
    </div>
  );
}

function fmtDur(s: number) {
  const m = Math.floor(s / 60);
  return `${m} min`;
}
