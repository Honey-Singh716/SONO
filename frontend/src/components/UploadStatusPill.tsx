import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, AlertTriangle, Loader2, RotateCcw, X, UploadCloud } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayer } from '../state/PlayerContext';

export default function UploadStatusPill() {
  const { uploadTasks, retryFailedUploads, dismissUploadTasks, current } = usePlayer();

  const active = uploadTasks.filter((t) => t.status === 'queued' || t.status === 'uploading' || t.status === 'saving');
  const failed = uploadTasks.filter((t) => t.status === 'error');
  const done = uploadTasks.filter((t) => t.status === 'done');

  const isUploading = active.length > 0;
  const hasErrors = failed.length > 0;
  const allComplete = uploadTasks.length > 0 && !isUploading && !hasErrors;

  useEffect(() => {
    if (!allComplete) return;
    const timer = window.setTimeout(() => {
      dismissUploadTasks();
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [allComplete, dismissUploadTasks]);

  if (!uploadTasks.length) return null;

  const totalPct = Math.round(
    uploadTasks.reduce((sum, t) => sum + (t.status === 'done' ? 100 : t.pct), 0) / uploadTasks.length,
  );
  const currentActive = active.find((t) => t.status === 'uploading' || t.status === 'saving') ?? active[0];
  const hasPlayerBar = !!current;

  return (
    <AnimatePresence>
      <motion.aside
        className={`bg-upload-pill ${hasPlayerBar ? 'with-player' : ''} ${hasErrors ? 'has-error' : allComplete ? 'is-done' : ''}`}
        role="status"
        aria-live="polite"
        initial={{ opacity: 0, y: 16, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 16, scale: 0.96 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="bg-upload-head">
          <div className="bg-upload-icon">
            {isUploading ? (
              <Loader2 size={16} className="spin" />
            ) : hasErrors ? (
              <AlertTriangle size={16} />
            ) : (
              <CheckCircle2 size={16} />
            )}
          </div>
          <div className="bg-upload-copy">
            <div className="bg-upload-title">
              {isUploading
                ? `Uploading ${active.length} song${active.length === 1 ? '' : 's'} · ${totalPct}%`
                : hasErrors
                  ? `${failed.length} upload${failed.length === 1 ? '' : 's'} paused (playable locally)`
                  : `Uploaded ${done.length} song${done.length === 1 ? '' : 's'} to library`}
            </div>
            <div className="bg-upload-sub">
              {isUploading && currentActive
                ? `${currentActive.title} — you can keep browsing & listening`
                : hasErrors
                  ? failed[0]?.error || 'Check connection and retry'
                  : 'Saved safely across all your devices'}
            </div>
          </div>
          <div className="bg-upload-actions">
            {hasErrors && (
              <button type="button" className="bg-upload-btn" onClick={retryFailedUploads} title="Retry failed uploads">
                <RotateCcw size={13} />
                <span>Retry</span>
              </button>
            )}
            <Link to="/create" className="bg-upload-link" title="Open upload queue">
              <UploadCloud size={14} />
            </Link>
            {!isUploading && (
              <button type="button" className="bg-upload-close" onClick={dismissUploadTasks} aria-label="Dismiss upload notice">
                <X size={14} />
              </button>
            )}
          </div>
        </div>
        {isUploading && (
          <div className="bg-upload-bar">
            <div className="bg-upload-bar-fill" style={{ width: `${Math.max(5, totalPct)}%` }} />
          </div>
        )}
      </motion.aside>
    </AnimatePresence>
  );
}
