import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Pencil, RotateCcw, Search, Sparkles, Type, X } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { lineAtTime, parseLrc } from '../lib/lrc';
import { displayTrackTitle } from '../lib/trackTitle';
import type { LyricLine, Track } from '../types';
import { idbGet } from '../lib/storage';
import { safeExternalHref } from '../services/apiClient';
import {
  getLyricsStatus,
  getTranscriptionCapabilities,
  LyricsApiError,
  submitCatalogTranscription,
  submitUploadTranscription,
  type ServerLyrics,
  type TranscriptionCapabilities,
} from '../lib/lyricsApi';
import {
  getLyricsLookupError,
  isLyricsLookupActive,
  lyricsTrackPatch,
  requestTrackLyrics,
  validateTimedLyrics,
} from '../lyric/service';
import { LiveEqualizer } from './MotionEffects';

const SOURCE_LABEL: Record<string, string> = {
  lrc: 'Synced lyrics',
  embedded: 'Embedded lyrics',
  provider: 'Online lyrics',
  transcription: 'Auto-synced lyrics',
  manual: 'Custom lyrics',
};
const EMPTY_LYRIC_LINES: LyricLine[] = [];

const STATUS_LABEL: Record<string, string> = {
  ready: 'verified',
  estimated: 'auto-timed',
  unverified: 'untimed',
};

function friendlyStageLabel(stage: string | undefined, pct: number): string {
  if (stage === 'loading_model' || pct < 12) return 'Preparing lyrics generator…';
  if (stage === 'preparing_audio') return 'Reading song audio…';
  if (stage === 'detecting_language') return 'Listening for language…';
  if (stage === 'aligning' || stage === 'validating' || pct >= 95) return 'Polishing word timing…';
  return 'Listening & syncing lyrics…';
}

/**
 * Clean, non-technical lyrics drawer: current/upcoming synced lines, tap-to-seek,
 * live lyrics lookup, and one-tap automatic lyric generation.
 */
export default function LyricsPanel({ onClose, onEdit }: { onClose: () => void; onEdit: () => void }) {
  const { current, audio, updateTrack, seek, lyricsPreparation } = usePlayer();
  const [paste, setPaste] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [retryingTrackId, setRetryingTrackId] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [transcriptionConsentTrackId, setTranscriptionConsentTrackId] = useState<string | null>(null);
  const [genPercent, setGenPercent] = useState(0);
  const [genStage, setGenStage] = useState('');
  const [quality, setQuality] = useState<'fast' | 'detailed'>('fast');
  const [caps, setCaps] = useState<TranscriptionCapabilities>({
    enabled: true,
    mode: 'local',
    defaultModel: 'small',
    downloadedModels: [],
    allowCustomModel: true,
    allowAllCatalogTracks: true,
  });
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const transcriptionAbort = useRef<AbortController | null>(null);
  const searchTokenRef = useRef(0);

  useEffect(() => () => transcriptionAbort.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    void getTranscriptionCapabilities(controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      setCaps(loaded);
    });
    return () => controller.abort();
  }, []);

  const currentTrackId = current?.id;
  const currentSource = current?.source;
  const currentDuration = current?.duration;
  const currentLyricsStatus = current?.lyricsStatus;
  const isLocalMode = caps.mode === 'local';
  const transcriptionConsent = isLocalMode || transcriptionConsentTrackId === currentTrackId;
  const currentHasLyrics = !!current?.lyrics?.length || !!current?.lyricsText?.trim();
  const retrying = retryingTrackId === currentTrackId;
  const preparationPhase = lyricsPreparation.trackId === currentTrackId ? lyricsPreparation.phase : 'idle';
  const displayedPhase = preparationPhase === 'idle' && current?.lyricsStatus === 'searching'
    ? 'fetching'
    : preparationPhase;
  const searching = !transcribing && (
    displayedPhase === 'checking'
    || displayedPhase === 'fetching'
    || displayedPhase === 'preparing'
  );
  const preparationLabel: Record<typeof displayedPhase, string> = {
    idle: 'No lyrics yet',
    checking: 'Checking saved lyrics…',
    fetching: 'Finding lyrics…',
    preparing: 'Preparing sync…',
    ready: 'Lyrics ready',
    unavailable: 'No match found yet',
    'playing-without': 'Playing without lyrics',
  };

  useEffect(() => {
    searchTokenRef.current += 1;
    transcriptionAbort.current?.abort();
  }, [currentTrackId]);

  useEffect(() => {
    if (
      transcribing
      || !currentTrackId
      || (currentSource !== 'upload' && !(currentSource === 'library' && current?.provider))
      || currentHasLyrics
    ) return;
    const controller = new AbortController();
    let timer = 0;
    const refresh = async () => {
      try {
        const status = await getLyricsStatus(currentTrackId, controller.signal);
        if (controller.signal.aborted) return;
        if (status.lyrics?.lines.length && !currentHasLyrics) {
          const timed = validateTimedLyrics(status.lyrics.lines, currentDuration ?? 0);
          updateTrack(currentTrackId, {
            lyrics: timed.length ? timed : undefined,
            lyricsText: timed.length ? undefined : status.lyrics.lines.map((line) => line.text).join('\n'),
            lyricsStatus: trackLyricsStatus(status.lyrics),
            lyricsMeta: trackLyricsMeta(status.lyrics, timed.length > 0),
            lyricsOffset: 0,
          });
          return;
        }
        const jobStatus = status.job?.status;
        if (['pending', 'preparing_audio', 'fetching_lyrics', 'transcribing', 'aligning', 'validating'].includes(jobStatus ?? '')) {
          if (!currentHasLyrics) updateTrack(currentTrackId, { lyricsStatus: 'searching' });
          if (typeof status.job?.progress === 'number') setGenPercent(status.job.progress);
          if (status.job?.stage) setGenStage(status.job.stage);
          timer = window.setTimeout(() => void refresh(), 900);
        } else if ((jobStatus === 'failed' || jobStatus === 'unavailable') && !currentHasLyrics) {
          updateTrack(currentTrackId, { lyricsStatus: jobStatus });
        } else if (currentLyricsStatus === 'searching' && !currentHasLyrics && !isLyricsLookupActive(currentTrackId)) {
          updateTrack(currentTrackId, { lyricsStatus: 'unavailable' });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setRetryError(describeStatusError(error));
        }
      }
    };
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [transcribing, currentTrackId, currentSource, current?.provider, currentDuration, currentHasLyrics, currentLyricsStatus, updateTrack]);

  const lines = current?.lyrics ?? EMPTY_LYRIC_LINES;
  const curIdx = useMemo(() => lineAtTime(lines, audio.time), [lines, audio.time]);

  useEffect(() => {
    if (curIdx >= 0) {
      rowRefs.current[curIdx]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [curIdx]);

  if (!current) return null;

  const cleanTitle = displayTrackTitle(current.title);
  const meta = current.lyricsMeta;
  const modelForQuality = isLocalMode
    ? (quality === 'detailed'
      ? 'medium'
      : (caps.defaultModel && caps.defaultModel !== 'medium' ? caps.defaultModel : 'small'))
    : (quality === 'detailed' ? 'whisper-large-v3' : 'whisper-large-v3-turbo');
  const catalogEligible = current.source === 'library'
    && (isLocalMode ? caps.allowAllCatalogTracks : current.lyricsTranscriptionEligible === true);
  const transcriptionCandidate = current.source === 'upload' || catalogEligible;
  const canTranscribe = caps.enabled && transcriptionCandidate;

  const applyPaste = () => {
    const parsed = parseLrc(paste);
    if (parsed.length) {
      updateTrack(current.id, {
        lyrics: parsed,
        lyricsText: undefined,
        lyricsStatus: 'lrc',
        lyricsMeta: { source: 'lrc', status: 'ready' },
        lyricsOffset: 0,
      });
    } else if (paste.trim()) {
      updateTrack(current.id, {
        lyrics: undefined,
        lyricsText: paste.trim(),
        lyricsStatus: 'manual',
        lyricsMeta: { source: 'manual', status: 'unverified' },
        lyricsOffset: 0,
      });
    }
    setPaste('');
    setPasteOpen(false);
  };

  const markVerified = () => {
    updateTrack(current.id, {
      lyricsStatus: 'manual',
      lyricsMeta: { source: 'manual', status: 'ready' },
    });
  };

  const nudge = (delta: number) => {
    if (!current?.lyrics?.length) return;
    const shift = (ls: LyricLine[]) =>
      ls.map((l) => ({
        ...l,
        start: l.start + delta,
        end: Number.isFinite(l.end) ? l.end + delta : l.end,
        words: l.words?.map((w) => ({
          ...w,
          start: w.start + delta,
          end: Number.isFinite(w.end) ? w.end + delta : w.end,
        })),
      }));
    updateTrack(current.id, {
      lyrics: shift(current.lyrics),
      lyricsOffset: (current.lyricsOffset ?? 0) + delta,
    });
  };

  const resetSync = () => {
    if (!current?.lyrics?.length || !current.lyricsOffset) return;
    nudge(-current.lyricsOffset);
  };

  const retrySearch = async () => {
    if (!current || retrying || transcribing) return;
    const track = current;
    const token = ++searchTokenRef.current;
    setRetryingTrackId(track.id);
    setRetryError('');
    updateTrack(track.id, { lyricsStatus: 'searching' });
    try {
      const result = await requestTrackLyrics(track);
      if (searchTokenRef.current !== token) return;
      if (result) {
        updateTrack(track.id, lyricsTrackPatch(result));
      } else {
        const lookupError = getLyricsLookupError(track);
        updateTrack(track.id, { lyricsStatus: lookupError ? 'failed' : 'unavailable' });
        if (lookupError) setRetryError(lookupError);
      }
    } catch (error) {
      if (searchTokenRef.current === token) {
        updateTrack(track.id, { lyricsStatus: 'failed' });
        setRetryError(error instanceof Error ? error.message : 'Could not search right now.');
      }
    } finally {
      if (searchTokenRef.current === token) setRetryingTrackId(null);
    }
  };

  const runTranscription = async () => {
    if (!current || !canTranscribe || !transcriptionConsent || transcribing) return;
    const controller = new AbortController();
    transcriptionAbort.current = controller;
    setTranscribing(true);
    setRetryError('');
    setGenPercent(4);
    setGenStage('loading_model');
    updateTrack(current.id, { lyricsStatus: 'searching' });
    try {
      const modelParam = modelForQuality;
      if (current.source === 'upload') {
        const audioBlob = current.blobKey ? await idbGet(current.blobKey) : undefined;
        let source: Blob | null = audioBlob ?? null;
        if (!source && current.src && !current.src.includes('/api/v1/uploads/')) {
          source = await fetch(current.src).then((response) => {
            if (!response.ok) throw new Error('Could not read audio file.');
            return response.blob();
          });
        }
        if (controller.signal.aborted) return;
        await submitUploadTranscription(current, source, transcriptionConsent, modelParam);
      } else {
        await submitCatalogTranscription(current, transcriptionConsent, modelParam);
      }
      let firstCheck = true;
      const deadline = Date.now() + 20 * 60_000;
      while (!controller.signal.aborted) {
        if (Date.now() > deadline) {
          throw new Error('Transcription is taking too long. Please try again.');
        }
        if (!firstCheck) {
          await new Promise((resolve) => window.setTimeout(resolve, 750));
        }
        firstCheck = false;
        const status = await getLyricsStatus(current.id, controller.signal);
        const jobStatus = status.job?.status;
        if ((jobStatus === 'completed' || jobStatus === 'partially_completed') && status.lyrics) {
          const timed = validateTimedLyrics(status.lyrics.lines, current.duration ?? 0);
          updateTrack(current.id, {
            lyrics: timed.length ? timed : undefined,
            lyricsText: timed.length ? undefined : status.lyrics.lines.map((line) => line.text).join('\n'),
            lyricsStatus: trackLyricsStatus(status.lyrics),
            lyricsMeta: trackLyricsMeta(status.lyrics, timed.length > 0),
            lyricsOffset: 0,
          });
          setGenPercent(100);
          return;
        }
        if (jobStatus === 'failed' || jobStatus === 'unavailable') {
          const failure = new Error(status.job?.error || 'Could not detect clear vocals in this track.') as Error & { jobStatus?: string };
          failure.jobStatus = jobStatus;
          throw failure;
        }
        if (typeof status.job?.progress === 'number' && status.job.progress > 0) {
          setGenPercent(status.job.progress);
        }
        if (status.job?.stage) {
          setGenStage(status.job.stage);
        }
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        const jobStatus = (error as { jobStatus?: string } | null)?.jobStatus;
        updateTrack(current.id, { lyricsStatus: jobStatus === 'unavailable' ? 'unavailable' : 'failed' });
        setRetryError(error instanceof Error ? error.message : 'Unable to generate lyrics right now.');
      }
    } finally {
      if (transcriptionAbort.current === controller) {
        transcriptionAbort.current = null;
        setTranscribing(false);
        setGenPercent(0);
        setGenStage('');
      }
    }
  };

  const progressText = !isLocalMode && genStage === 'loading_model'
    ? 'Sending audio for transcription…'
    : friendlyStageLabel(genStage, genPercent);

  return (
    <motion.div
      className="lyrics-panel"
      initial={{ opacity: 0, y: '-46%', scale: 0.97 }}
      animate={{ opacity: 1, y: '-50%', scale: 1 }}
      exit={{ opacity: 0, y: '-47%', scale: 0.97 }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
    >
      <div className="lp-head">
        <div className="lp-head-copy">
          <div className="lp-title" title={cleanTitle}>{cleanTitle}</div>
          <div className="lp-sub">
            {lines.length
              ? `${SOURCE_LABEL[meta?.source ?? ''] ?? 'Lyrics'} · ${STATUS_LABEL[meta?.status ?? ''] ?? 'synced'}`
              : transcribing
                ? progressText
                : current.lyricsText
                  ? 'Lyrics without timing'
                  : current.artist && current.artist !== 'Unknown artist'
                    ? current.artist
                    : preparationLabel[displayedPhase]}
          </div>
        </div>
        <button className="lp-close" onClick={onClose} aria-label="Close lyrics" title="Close">
          <X size={16} />
        </button>
      </div>

      {searching && (
        <div className="lp-searching">
          <Search size={14} className="spin" /> <span>{preparationLabel[displayedPhase]}</span>
        </div>
      )}

      <div className="lp-lines">
        {lines.map((l, i) => {
          const d = i - curIdx;
          const cls = d === 0 ? 'cur' : d === 1 ? 'next' : d === -1 ? 'prev' : 'dim-line';
          return (
            <button
              type="button"
              key={`${l.start}-${i}`}
              ref={(el) => { rowRefs.current[i] = el; }}
              className={`lp-line ${cls} ${l.start > audio.time ? 'upcoming' : ''}`}
              onClick={() => seek(Math.max(0, l.start))}
              title="Jump to this line"
            >
              <span className="lp-time">{fmt(l.start)}</span>
              <span className="lp-text">{l.text}</span>
            </button>
          );
        })}

        {!lines.length && (
          <div className="lp-empty">
            {current.lyricsText ? (
              <pre className="lp-untimed">{current.lyricsText}</pre>
            ) : transcribing ? (
              <div className="lp-gen-card">
                <div className="lp-gen-top">
                  <div className="lp-gen-title">
                    <LiveEqualizer playing size="sm" />
                    <span>Creating synced lyrics</span>
                  </div>
                  <span className="lp-gen-pct">{Math.max(4, genPercent)}%</span>
                </div>
                <div className="lp-progress-track">
                  <motion.div
                    className="lp-progress-fill"
                    animate={{ width: `${Math.max(4, genPercent)}%` }}
                    transition={{ duration: 0.45, ease: 'easeOut' }}
                  />
                </div>
                <p className="lp-gen-stage">{progressText}</p>
              </div>
            ) : (
              <div className="lp-empty-hero">
                <div className="lp-empty-badge"><Sparkles size={18} /></div>
                <h4>No lyrics found yet</h4>
                <p>Search online again or automatically sync the vocals to your music.</p>
              </div>
            )}

            {retryError && <p className="lp-err">{retryError}</p>}

            {!transcribing && (
              <div className="lp-actions-stack">
                {!caps.enabled && transcriptionCandidate && (
                  <p className="lp-note dim">
                    Auto-sync isn't configured on this server. It needs a transcription
                    provider (local Whisper or a Groq API key) enabled by the administrator.
                  </p>
                )}

                {canTranscribe && (
                  isLocalMode ? (
                    <div className="lp-gen-box">
                      <button
                        className="primary lp-gen-btn"
                        onClick={runTranscription}
                        disabled={retrying || transcribing}
                      >
                        <Sparkles size={15} />
                        <span>Generate synced lyrics</span>
                      </button>
                      <div className="lp-quality-row">
                        <span>Speed &amp; detail</span>
                        <div className="lp-quality-seg" role="group" aria-label="Sync quality">
                          <button
                            type="button"
                            className={quality === 'fast' ? 'on' : ''}
                            onClick={() => setQuality('fast')}
                          >Fast</button>
                          <button
                            type="button"
                            className={quality === 'detailed' ? 'on' : ''}
                            onClick={() => setQuality('detailed')}
                          >Detailed</button>
                        </div>
                      </div>
                      {quality === 'detailed' && !caps.downloadedModels.includes('medium') && (
                        <p className="lp-note dim">The Detailed model downloads once on first use (~1.5 GB).</p>
                      )}
                    </div>
                  ) : (
                    <div className="lp-gen-box">
                      <label className="dim lp-note">
                        <input
                          type="checkbox"
                          checked={transcriptionConsent}
                          onChange={(event) => setTranscriptionConsentTrackId(event.target.checked ? current.id : null)}
                          disabled={retrying || transcribing}
                        />
                        {current.source === 'upload'
                          ? 'Process this song to automatically sync vocals.'
                          : 'Allow automatic vocal sync for this licensed track.'}
                        {current.source !== 'upload' && safeExternalHref(current.licenseUrl) && (
                          <> <a href={safeExternalHref(current.licenseUrl)} target="_blank" rel="noopener noreferrer">License</a></>
                        )}
                      </label>
                      <button
                        className="primary lp-gen-btn"
                        onClick={runTranscription}
                        disabled={retrying || transcribing || !transcriptionConsent}
                      >
                        <Sparkles size={15} />
                        <span>Generate synced lyrics</span>
                      </button>
                      <div className="lp-quality-row">
                        <span>Speed &amp; detail</span>
                        <div className="lp-quality-seg" role="group" aria-label="Sync quality">
                          <button
                            type="button"
                            className={quality === 'fast' ? 'on' : ''}
                            onClick={() => setQuality('fast')}
                          >Fast</button>
                          <button
                            type="button"
                            className={quality === 'detailed' ? 'on' : ''}
                            onClick={() => setQuality('detailed')}
                          >Detailed</button>
                        </div>
                      </div>
                    </div>
                  )
                )}

                <button className="ghost lp-search-btn" onClick={retrySearch} disabled={retrying || transcribing}>
                  <Search size={13} className={retrying ? 'spin' : ''} />
                  {retrying ? 'Searching online…' : 'Search lyrics online'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {lines.length > 0 && (
        <div className="lp-sync">
          <span className="lp-sync-label">Timing</span>
          <button className="ghost" onClick={() => nudge(-1)} title="1s earlier">−1s</button>
          <button className="ghost" onClick={() => nudge(-0.25)} title="0.25s earlier">−0.25s</button>
          <button className="ghost" onClick={() => nudge(0.25)} title="0.25s later">+0.25s</button>
          <button className="ghost" onClick={() => nudge(1)} title="1s later">+1s</button>
          {(current.lyricsOffset ?? 0) !== 0 && (
            <button className="ghost" onClick={resetSync} title="Reset timing">
              <RotateCcw size={11} /> {current.lyricsOffset! > 0 ? '+' : ''}{current.lyricsOffset!.toFixed(2)}s
            </button>
          )}
        </div>
      )}

      <div className="lp-foot">
        {lines.length > 0 && meta?.status !== 'ready' && (
          <button className="ghost" onClick={markVerified} title="Confirm timing is accurate">
            <Check size={13} /> Looks right
          </button>
        )}
        <button className="ghost" onClick={() => setPasteOpen((v) => !v)}>
          <Type size={13} /> Paste lyrics
        </button>
        <button className="primary" onClick={onEdit}>
          <Pencil size={13} /> Edit lyrics
        </button>
      </div>

      {pasteOpen && (
        <div className="lp-paste">
          <textarea
            rows={4}
            placeholder={'Paste timed or plain lyrics here…\n[00:12.00]First line\n[00:18.50]Second line'}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button className="primary" disabled={!paste.trim()} onClick={applyPaste}>Save lyrics</button>
        </div>
      )}
    </motion.div>
  );
}

function trackLyricsMeta(lyrics: ServerLyrics, hasTimedLyrics: boolean): NonNullable<Track['lyricsMeta']> {
  const source: NonNullable<Track['lyricsMeta']>['source'] = lyrics.source === 'transcription'
    ? 'transcription'
    : lyrics.source === 'lrc'
      ? 'lrc'
      : lyrics.source === 'embedded' ? 'embedded' : 'provider';
  return {
    source,
    status: hasTimedLyrics ? lyrics.status : 'unverified',
    ...(lyrics.language ? { language: lyrics.language } : {}),
    ...(lyrics.confidence != null ? { confidence: lyrics.confidence } : {}),
  };
}

function trackLyricsStatus(lyrics: ServerLyrics): NonNullable<Track['lyricsStatus']> {
  return lyrics.source === 'transcription'
    ? 'transcription'
    : lyrics.source === 'lrc'
      ? 'lrc'
      : lyrics.source === 'embedded' ? 'embedded' : 'provider';
}

function describeStatusError(error: unknown): string {
  if (error instanceof LyricsApiError) {
    if (error.status === 401) return 'You need to sign in again to load saved lyrics.';
    if (error.status === 404) return 'Lyrics are not available for this track yet.';
    if (error.status === 429) return 'Too many requests — wait a moment and retry.';
    if (error.status >= 500) return 'The music server is unavailable right now. Try again in a moment.';
    return error.message;
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return 'The request timed out. Check your connection and retry.';
  }
  return 'Unable to reach the music server right now.';
}

function fmt(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
