import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, RotateCcw, Search, Type, X } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { lineAtTime, parseLrc } from '../lib/lrc';
import type { LyricLine, Track } from '../types';
import { idbGet } from '../lib/storage';
import { getLyricsStatus, submitCatalogTranscription, submitUploadTranscription } from '../lib/lyricsApi';
import type { ServerLyrics } from '../lib/lyricsApi';
import { lyricsTrackPatch, requestTrackLyrics, validateTimedLyrics } from '../lyric/service';

const SOURCE_LABEL: Record<string, string> = {
  lrc: 'Synced LRC',
  embedded: 'Embedded in file',
  provider: 'Lyrics provider',
  transcription: 'Transcription',
  manual: 'Manual entry',
};
const EMPTY_LYRIC_LINES: LyricLine[] = [];

const STATUS_LABEL: Record<string, string> = {
  ready: 'verified',
  estimated: 'timing estimated',
  unverified: 'unverified',
};

/**
 * Working lyrics panel: current line, upcoming lines, auto-scroll,
 * provenance/status, paste-LRC and manual-edit entry points.
 */
export default function LyricsPanel({ onClose, onEdit }: { onClose: () => void; onEdit: () => void }) {
  const { current, audio, updateTrack, lyricsPreparation } = usePlayer();
  const [paste, setPaste] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [retryingTrackId, setRetryingTrackId] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [transcriptionConsentTrackId, setTranscriptionConsentTrackId] = useState<string | null>(null);
  const [transcriptionProgress, setTranscriptionProgress] = useState('');
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const transcriptionAbort = useRef<AbortController | null>(null);
  const searchTokenRef = useRef(0);

  useEffect(() => () => transcriptionAbort.current?.abort(), []);

  const currentTrackId = current?.id;
  const currentSource = current?.source;
  const currentDuration = current?.duration;
  const transcriptionConsent = transcriptionConsentTrackId === currentTrackId;
  const currentHasLyrics = !!current?.lyrics?.length || !!current?.lyricsText?.trim();
  const retrying = retryingTrackId === currentTrackId;
  const preparationPhase = lyricsPreparation.trackId === currentTrackId ? lyricsPreparation.phase : 'idle';
  const displayedPhase = preparationPhase === 'idle' && current?.lyricsStatus === 'searching'
    ? 'fetching'
    : preparationPhase;
  const searching = displayedPhase === 'checking'
    || displayedPhase === 'fetching'
    || displayedPhase === 'preparing';
  const preparationLabel: Record<typeof displayedPhase, string> = {
    idle: 'No lyrics yet',
    checking: 'Checking lyrics…',
    fetching: 'Fetching lyrics…',
    preparing: 'Preparing synchronization…',
    ready: 'Lyrics ready',
    unavailable: 'Lyrics unavailable',
    'playing-without': 'Playing without lyrics',
  };

  useEffect(() => {
    searchTokenRef.current += 1;
    transcriptionAbort.current?.abort();
  }, [currentTrackId]);
  useEffect(() => {
    if (
      !currentTrackId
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
          timer = window.setTimeout(() => void refresh(), 1500);
        } else if ((jobStatus === 'failed' || jobStatus === 'unavailable') && !currentHasLyrics) {
          updateTrack(currentTrackId, { lyricsStatus: jobStatus });
        }
      } catch {
        if (!controller.signal.aborted) {
          setRetryError('Unable to check saved transcription status. Is the local API running?');
        }
      }
    };
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentTrackId, currentSource, current?.provider, currentDuration, currentHasLyrics, updateTrack]);

  const lines = current?.lyrics ?? EMPTY_LYRIC_LINES;
  const curIdx = useMemo(() => lineAtTime(lines, audio.time), [lines, audio.time]);

  // auto-scroll current line into view
  useEffect(() => {
    if (curIdx >= 0) {
      rowRefs.current[curIdx]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [curIdx]);

  if (!current) return null;

  const meta = current.lyricsMeta;

  const applyPaste = () => {
    const parsed = parseLrc(paste);
    if (!parsed.length) return;
    updateTrack(current.id, {
      lyrics: parsed,
      lyricsText: undefined,
      lyricsStatus: 'lrc',
      lyricsMeta: { source: 'lrc', status: 'ready' },
      lyricsOffset: 0,
    });
    setPaste('');
    setPasteOpen(false);
  };

  const markVerified = () => {
    updateTrack(current.id, {
      lyricsStatus: 'manual',
      lyricsMeta: { source: 'manual', status: 'ready' },
    });
  };

  /** shift every lyric timestamp by delta seconds (words included) */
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
    if (!current || retrying) return;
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
      } else if (
        (track.source === 'upload' || track.lyricsTranscriptionEligible)
        && transcriptionConsent
      ) {
        await runTranscription();
      } else {
        updateTrack(track.id, { lyricsStatus: 'unavailable' });
      }
    } catch (error) {
      if (searchTokenRef.current === token) {
        updateTrack(track.id, { lyricsStatus: 'failed' });
        setRetryError(error instanceof Error ? error.message : 'Lyrics lookup failed.');
      }
    } finally {
      if (searchTokenRef.current === token) setRetryingTrackId(null);
    }
  };

  /** Uploads local audio only after an explicit per-track consent. */
  const runTranscription = async () => {
    const catalogEligible = current?.source === 'library' && current.lyricsTranscriptionEligible === true;
    if (
      !current
      || (current.source !== 'upload' && !catalogEligible)
      || !transcriptionConsent
      || transcribing
    ) return;
    const controller = new AbortController();
    transcriptionAbort.current = controller;
    setTranscribing(true);
    setRetryError('');
    setTranscriptionProgress(current.source === 'upload'
      ? 'Sending the upload to the local API…'
      : 'Requesting licensed catalog audio processing…');
    updateTrack(current.id, { lyricsStatus: 'searching' });
    try {
      if (current.source === 'upload') {
        const audio = current.blobKey ? await idbGet(current.blobKey) : undefined;
        const source = audio ?? await fetch(current.src).then((response) => {
          if (!response.ok) throw new Error(`Could not read uploaded audio (${response.status}).`);
          return response.blob();
        });
        if (!source) throw new Error('The uploaded audio is not available in local storage.');
        if (controller.signal.aborted) return;
        await submitUploadTranscription(current, source, transcriptionConsent);
      } else {
        await submitCatalogTranscription(current, transcriptionConsent);
      }
      setTranscriptionProgress('Transcribing vocals…');
      while (!controller.signal.aborted) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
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
          setTranscriptionProgress('');
          return;
        }
        if (jobStatus === 'failed' || jobStatus === 'unavailable') {
          throw new Error(status.job?.error || 'No timed vocal segments were found.');
        }
        setTranscriptionProgress(jobStatus === 'aligning' || jobStatus === 'validating'
          ? 'Checking returned timestamps…'
          : 'Transcribing vocals…');
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        updateTrack(current.id, { lyricsStatus: 'unavailable' });
        setRetryError(error instanceof Error ? error.message : 'Transcription failed.');
      }
    } finally {
      if (transcriptionAbort.current === controller) {
        transcriptionAbort.current = null;
        setTranscribing(false);
        setTranscriptionProgress('');
      }
    }
  };

  return (
    <div className="lyrics-panel">
      <div className="lp-head">
        <div>
          <div className="lp-title">{current.title}</div>
          <div className="lp-sub">
            {lines.length
              ? `${SOURCE_LABEL[meta?.source ?? ''] ?? 'Lyrics'} · ${STATUS_LABEL[meta?.status ?? ''] ?? ''}`
              : current.lyricsText
                ? 'Lyrics available without timestamps'
                : preparationLabel[displayedPhase]}
            {meta?.confidence != null && ` · ${(meta.confidence * 100) | 0}% confidence`}
          </div>
        </div>
        <button onClick={onClose} aria-label="Close lyrics"><X size={16} /></button>
      </div>

      {searching && (
        <div className="lp-searching">
          <Search size={14} className="spin" /> {preparationLabel[displayedPhase]}
        </div>
      )}

      <div className="lp-lines">
        {lines.map((l, i) => {
          const d = i - curIdx;
          const cls = d === 0 ? 'cur' : d === 1 ? 'next' : d === -1 ? 'prev' : 'dim-line';
          return (
            <div
              key={i}
              ref={(el) => { rowRefs.current[i] = el; }}
              className={`lp-line ${cls} ${l.start > audio.time ? 'upcoming' : ''}`}
            >
              <span className="lp-time">{fmt(l.start)}</span>
              <span className="lp-text">{l.text}</span>
            </div>
          );
        })}
        {!lines.length && !searching && (
          <div className="lp-empty">
            {current.lyricsText ? (
              <pre className="lp-untimed">{current.lyricsText}</pre>
            ) : (
              <p className="dim">
                {current.lyricsStatus === 'unavailable' || current.lyricsStatus === 'failed'
                  ? 'Lyrics unavailable — no exact match found for this track.'
                  : preparationPhase === 'playing-without'
                    ? 'Playing without lyrics while the search continues.'
                    : 'No lyrics yet. Paste an LRC file or add lines manually.'}
              </p>
            )}
            {retryError && <p className="lp-err">{retryError}</p>}
            {transcriptionProgress && <p className="dim">{transcriptionProgress}</p>}
            <button className="ghost" onClick={retrySearch} disabled={retrying || transcribing}>
              <Search size={13} className={retrying ? 'spin' : ''} />
              {transcribing
                ? 'Transcribing…'
                : retrying
                  ? 'Searching…'
                  : current.source === 'upload' && transcriptionConsent
                    ? 'Search then transcribe'
                    : 'Search again'}
            </button>
            {current.source === 'upload' || current.lyricsTranscriptionEligible ? (
              <>
                <label className="dim lp-note">
                  <input
                    type="checkbox"
                    checked={transcriptionConsent}
                    onChange={(event) => setTranscriptionConsentTrackId(event.target.checked ? current.id : null)}
                    disabled={retrying || transcribing}
                  />
                  {current.source === 'upload'
                    ? 'I confirm I have permission to transcribe this upload and consent to send its audio to Groq.'
                    : 'I confirm this licensed recording may be processed by Groq and consent to send its audio.'}
                  {current.source !== 'upload' && current.licenseUrl && (
                    <> <a href={current.licenseUrl} target="_blank" rel="noreferrer">License terms</a></>
                  )}
                </label>
                <button className="ghost" onClick={runTranscription} disabled={retrying || transcribing || !transcriptionConsent}
                  title="Send this uploaded audio to the configured Groq service">
                <Type size={13} className={transcribing ? 'spin' : ''} />
                {transcribing ? 'Transcribing…' : 'Transcribe vocals'}
                </button>
              </>
            ) : (
              <span className="dim lp-note">
                {current.source === 'library'
                  ? 'This provider has no verified license for external transcription.'
                  : 'Transcription is available only for permitted audio.'}
              </span>
            )}
          </div>
        )}
      </div>

      {lines.length > 0 && (
        <div className="lp-sync">
          <span className="lp-sync-label">Sync</span>
          <button className="ghost" onClick={() => nudge(-1)} title="Lyrics 1s earlier">−1s</button>
          <button className="ghost" onClick={() => nudge(-0.25)} title="Lyrics 0.25s earlier">−0.25</button>
          <button className="ghost" onClick={() => nudge(0.25)} title="Lyrics 0.25s later">+0.25</button>
          <button className="ghost" onClick={() => nudge(1)} title="Lyrics 1s later">+1s</button>
          {(current.lyricsOffset ?? 0) !== 0 && (
            <button className="ghost" onClick={resetSync} title="Reset offset">
              <RotateCcw size={11} /> {current.lyricsOffset! > 0 ? '+' : ''}{current.lyricsOffset!.toFixed(2)}s
            </button>
          )}
        </div>
      )}

      <div className="lp-foot">
        {lines.length > 0 && meta?.status !== 'ready' && (
          <button className="ghost" onClick={markVerified} title="Confirm timings are correct">
            <Check size={13} /> Looks right
          </button>
        )}
        <button className="ghost" onClick={() => setPasteOpen((v) => !v)}>
          <Type size={13} /> Paste LRC
        </button>
        <button className="primary" onClick={onEdit}>
          <Pencil size={13} /> Edit lyrics
        </button>
      </div>

      {pasteOpen && (
        <div className="lp-paste">
          <textarea
            rows={4}
            placeholder={'[00:12.00]First line\n[00:18.50]Second line…'}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button className="primary" disabled={!paste.trim()} onClick={applyPaste}>Apply</button>
        </div>
      )}
    </div>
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

function fmt(t: number) {
  if (!Number.isFinite(t)) return '0:00';
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
