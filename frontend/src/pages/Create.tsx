import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Upload, Music2, ImagePlus, Play, Save, Loader2, Check,
  AlertTriangle, FileAudio, Trash2, Clock, Sparkles,
} from 'lucide-react';
import { usePlayer, type UploadItem } from '../state/PlayerContext';
import { compressArtworkDataUrl, readAudioMeta, waveformPeaks, type AudioMeta } from '../lib/media';
import { cleanSongMetadata } from '../../../shared/utils/songIdentity.ts';
import { probeDuration, validateTimedLyrics, type LyricsMeta } from '../lyric/service';
import { STYLES } from '../visual/styles';
import { parseLrc } from '../lib/lrc';
import type { LyricLine, StyleId } from '../types';

type FileStatus = 'meta' | 'ready' | 'uploading' | 'saving' | 'done' | 'error';
type LyricsState = 'idle' | 'embedded' | 'searching' | 'ready' | 'unavailable' | 'failed';

interface PendingFile {
  uid: string;
  fingerprint: string;
  file: File;
  status: FileStatus;
  progressPct: number;
  loadedBytes: number;
  meta: AudioMeta;
  title: string;
  artist: string;
  album: string;
  waveform: number[];
  duration: number;
  lyricsState: LyricsState;
  lyricsLines?: LyricLine[];
  lyricsText?: string;
  lyricsMeta?: LyricsMeta;
  error?: string;
}

const MAX_BYTES = 150 * 1024 * 1024;
const AUDIO_RE = /\.(mp3|wav|ogg|m4a|flac|aac|webm)$/i;

const LYRICS_LABEL: Record<LyricsState, string> = {
  idle: '',
  embedded: 'Lyrics found in file',
  searching: 'Finding lyrics…',
  ready: 'Synced lyrics ready',
  unavailable: 'No embedded lyrics — can add later',
  failed: 'Lyrics lookup skipped',
};

function fmtMb(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function fmtDur(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function Create() {
  const { startBackgroundUploads, playQueue, tracks, playlists, uploadTasks, retryFailedUploads } = usePlayer();
  const nav = useNavigate();
  const audioRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingFile[]>([]);
  const pendingRef = useRef<PendingFile[]>([]);
  const metaJobsRef = useRef(new Map<string, Promise<void>>());
  const waveChainRef = useRef<Promise<void>>(Promise.resolve());
  const [artOverride, setArtOverride] = useState<Record<string, string>>({});
  const [lrc, setLrc] = useState('');
  const [style, setStyle] = useState<StyleId>('cinematic');
  const [playlistId, setPlaylistId] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [saveError, setSaveError] = useState('');

  const updatePending = (updater: (prev: PendingFile[]) => PendingFile[]) => {
    setPending((prev) => {
      const next = updater(prev);
      pendingRef.current = next;
      return next;
    });
  };
  const patch = (uid: string, p: Partial<PendingFile>) =>
    updatePending((prev) => prev.map((f) => (f.uid === uid ? { ...f, ...p } : f)));

  const pickAudio = (fl: FileList | null) => {
    if (!fl || !fl.length) return;
    setSaveError('');
    const existingFingerprints = new Set(pendingRef.current.map((p) => p.fingerprint));
    const added: PendingFile[] = [];

    for (const f of Array.from(fl)) {
      const isAudio = /audio\//.test(f.type) || AUDIO_RE.test(f.name);
      if (!isAudio) continue;
      const fingerprint = `${f.name}:${f.size}:${f.lastModified}`;
      if (existingFingerprints.has(fingerprint)) continue;
      existingFingerprints.add(fingerprint);

      const uid = crypto.randomUUID();
      if (f.size === 0 || f.size > MAX_BYTES) {
        added.push({
          uid,
          fingerprint,
          file: f,
          status: 'error',
          progressPct: 0,
          loadedBytes: 0,
          meta: {},
          title: f.name,
          artist: '',
          album: '',
          waveform: [],
          duration: 0,
          lyricsState: 'idle',
          error: f.size > MAX_BYTES ? 'File exceeds the 150 MB limit' : 'Empty or unreadable audio file',
        });
        continue;
      }

      added.push({
        uid,
        fingerprint,
        file: f,
        status: 'meta',
        progressPct: 0,
        loadedBytes: 0,
        meta: {},
        title: f.name.replace(/\.[^.]+$/, ''),
        artist: '',
        album: '',
        waveform: [],
        duration: 0,
        lyricsState: 'idle',
      });
    }

    if (!added.length) return;
    updatePending((prev) => [...prev, ...added]);

    // Read lightweight tags + duration in parallel (~50–150ms) so songs become Ready fast.
    for (const p of added) {
      if (p.status === 'error') continue;
      const job = processFastMeta(p.uid);
      metaJobsRef.current.set(p.uid, job);
      // Compute decorative waveform lazily one-by-one without blocking Save & Play
      waveChainRef.current = waveChainRef.current.then(() => fillWaveformLater(p.uid));
    }
  };

  const processFastMeta = async (uid: string) => {
    const cur = pendingRef.current.find((f) => f.uid === uid);
    if (!cur || cur.status === 'error') return;
    try {
      const [meta, duration] = await Promise.all([
        readAudioMeta(cur.file),
        probeDuration(cur.file),
      ]);
      const compressedArt = meta.artwork
        ? await compressArtworkDataUrl(meta.artwork, 640, 0.84)
        : undefined;
      const finalMeta = compressedArt ? { ...meta, artwork: compressedArt } : meta;

      const latest = pendingRef.current.find((f) => f.uid === uid);
      if (!latest) return;
      const fallbackBase = latest.file.name.replace(/\.[^.]+$/, '');
      const cleaned = cleanSongMetadata({
        artist: finalMeta.artist || latest.artist,
        title: finalMeta.title || latest.title,
      });

      let lyricsLines: LyricLine[] | undefined;
      let lyricsText: string | undefined;
      let lyricsMeta: LyricsMeta | undefined;
      let lyricsState: LyricsState = 'idle';
      if (finalMeta.lyrics?.trim()) {
        lyricsLines = duration > 0 ? validateTimedLyrics(parseLrc(finalMeta.lyrics), duration) : [];
        if (lyricsLines.length) {
          lyricsMeta = { source: 'embedded', status: 'ready', confidence: 0.9 };
          lyricsState = 'embedded';
        } else {
          lyricsText = finalMeta.lyrics.trim();
          lyricsMeta = { source: 'embedded', status: 'unverified', confidence: 0.6 };
          lyricsState = 'embedded';
        }
      }

      patch(uid, {
        status: latest.status === 'meta' ? 'ready' : latest.status,
        meta: finalMeta,
        title: finalMeta.title
          ? finalMeta.title
          : latest.title === fallbackBase && cleaned.title ? cleaned.title : latest.title,
        artist: finalMeta.artist || latest.artist || cleaned.artist || '',
        album: latest.album || finalMeta.album || '',
        duration,
        lyricsLines,
        lyricsText,
        lyricsMeta,
        lyricsState,
      });
    } catch {
      patch(uid, { status: 'ready' });
    }
  };

  const fillWaveformLater = async (uid: string) => {
    const cur = pendingRef.current.find((f) => f.uid === uid);
    if (!cur || cur.status === 'done' || cur.status === 'uploading' || cur.status === 'saving' || cur.status === 'error') {
      return;
    }
    const waveform = await waveformPeaks(cur.file);
    if (waveform.length && pendingRef.current.some((f) => f.uid === uid)) {
      patch(uid, { waveform });
    }
  };

  const pickRowArtwork = async (uid: string, file: File | undefined) => {
    if (!file) return;
    const compressed = await compressArtworkDataUrl(file, 640, 0.84);
    setArtOverride((prev) => ({ ...prev, [uid]: compressed }));
  };

  const artFor = (uid: string, p: PendingFile) => artOverride[uid] ?? p.meta.artwork;

  const save = async (andPlay: boolean) => {
    const uids = pendingRef.current.filter((p) => p.status !== 'error' && p.status !== 'done').map((p) => p.uid);
    if (uids.length) {
      await Promise.all(uids.map((u) => metaJobsRef.current.get(u)).filter(Boolean));
    }

    const toUpload = pendingRef.current.filter((p) => !(p.status === 'error' && (p.file.size === 0 || p.file.size > MAX_BYTES)));
    if (!toUpload.length) return;

    setBusy(true);
    setSaveError('');
    try {
      const parsed = parseLrc(lrc);
      const lrcMeta: LyricsMeta = { source: 'lrc', status: 'ready' };

      const items: UploadItem[] = toUpload.map((p) => ({
        id: p.uid,
        file: p.file,
        title: p.title,
        artist: p.artist,
        album: p.album,
        style,
        artwork: artFor(p.uid, p),
        lyrics: parsed.length ? parsed : p.lyricsLines,
        lyricsText: parsed.length ? undefined : p.lyricsText,
        lyricsMeta: parsed.length ? lrcMeta : p.lyricsMeta,
        waveform: p.waveform,
        duration: p.duration || undefined,
      }));

      // Hand off to PlayerContext's background queue: creates immediately playable
      // tracks, persists to IndexedDB, uploads concurrently in the background, and
      // lets the user browse or listen immediately without waiting on network I/O.
      const localTracks = startBackgroundUploads(items, { playlistId: playlistId || undefined });
      updatePending(() => []);
      setArtOverride({});
      setLrc('');

      if (andPlay && localTracks.length) {
        playQueue(localTracks, 0);
        nav('/listen');
      } else {
        nav('/library');
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not start background upload.');
    } finally {
      setBusy(false);
    }
  };

  const uploadableCount = pending.filter((p) => !(p.status === 'error' && (p.file.size === 0 || p.file.size > MAX_BYTES))).length;
  const totalBytes = pending.reduce((sum, p) => sum + p.file.size, 0);
  const bgActive = uploadTasks.filter((t) => t.status === 'queued' || t.status === 'uploading' || t.status === 'saving');
  const bgFailed = uploadTasks.filter((t) => t.status === 'error');

  return (
    <div className="page create">
      <h1 className="page-title">Upload music</h1>
      <p className="page-sub">
        Add songs from your device to your private cloud library — synced across your sessions and ready for visuals and lyrics.
      </p>

      <div className="create-grid">
        <div className="create-card">
          <label
            className={`dropzone ${dragging ? 'dragging' : ''}`}
            onDragEnter={(e) => { e.preventDefault(); setDragging(true); }}
            onDragOver={(e) => { e.preventDefault(); if (!dragging) setDragging(true); }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pickAudio(e.dataTransfer.files);
            }}
          >
            <Upload size={26} strokeWidth={1.6} />
            <span>
              {dragging
                ? 'Release to add audio files'
                : pending.length
                  ? 'Add or drop more songs'
                  : 'Drop songs here or click to browse'}
            </span>
            <span className="dropzone-hint">MP3 · WAV · FLAC · M4A · AAC · OGG · WEBM — up to 150 MB per track</span>
            <input
              ref={audioRef}
              type="file"
              accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.aac,.webm"
              multiple
              hidden
              onChange={(e) => {
                pickAudio(e.target.files);
                e.target.value = '';
              }}
            />
          </label>

          {pending.length > 0 && (
            <div className="up-summary">
              <span>
                <strong>{pending.length}</strong> song{pending.length === 1 ? '' : 's'} · {fmtMb(totalBytes)}
              </span>
              {!busy && (
                <button
                  type="button"
                  className="ghost up-clear-btn"
                  onClick={() => {
                    updatePending(() => []);
                    setArtOverride({});
                    setSaveError('');
                  }}
                >
                  Clear list
                </button>
              )}
            </div>
          )}

          {pending.map((p) => {
            const art = artFor(p.uid, p);
            const activeUpload = p.status === 'uploading' || p.status === 'saving';
            const locked = activeUpload || p.status === 'done';
            const durText = fmtDur(p.duration);

            return (
              <div className={`up-row up-row-${p.status}`} key={p.uid}>
                <label className={`up-art ${locked ? 'locked' : 'editable'}`} title={locked ? undefined : art ? 'Change cover art' : 'Add cover art'}>
                  {art ? <img src={art} alt="" /> : <FileAudio size={18} />}
                  {!locked && (
                    <span className="up-art-overlay" aria-hidden="true">
                      <ImagePlus size={14} />
                    </span>
                  )}
                  {!locked && (
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      hidden
                      onChange={(e) => {
                        void pickRowArtwork(p.uid, e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  )}
                </label>

                <div className="up-meta">
                  <input
                    className="up-title"
                    value={p.title}
                    disabled={locked}
                    onChange={(e) => patch(p.uid, { title: e.target.value })}
                    placeholder="Song title"
                  />
                  <div className="up-sub">
                    <input
                      value={p.artist}
                      disabled={locked}
                      onChange={(e) => patch(p.uid, { artist: e.target.value })}
                      placeholder="Artist"
                    />
                    <input
                      value={p.album}
                      disabled={locked}
                      onChange={(e) => patch(p.uid, { album: e.target.value })}
                      placeholder="Album (optional)"
                    />
                  </div>

                  {p.waveform.length > 8 && (
                    <div className="up-wave" aria-hidden>
                      {p.waveform.filter((_, j) => j % 3 === 0).map((v, j) => (
                        <i key={j} style={{ height: `${Math.max(10, v * 100)}%` }} />
                      ))}
                    </div>
                  )}

                  {activeUpload && (
                    <div className="up-progress" role="progressbar" aria-valuenow={p.progressPct} aria-valuemin={0} aria-valuemax={100}>
                      <div className="up-progress-fill" style={{ width: `${Math.max(4, p.progressPct)}%` }} />
                    </div>
                  )}

                  <div className={`up-status ${p.status}`}>
                    {p.status === 'meta' || activeUpload
                      ? <Loader2 size={12} className="spin" />
                      : p.status === 'done'
                        ? <Check size={12} />
                        : p.status === 'error'
                          ? <AlertTriangle size={12} />
                          : <Music2 size={12} />}
                    <span>
                      {p.status === 'error'
                        ? p.error
                        : p.status === 'meta'
                          ? 'Reading song info…'
                          : p.status === 'uploading'
                            ? `Uploading ${p.progressPct}% (${fmtMb(p.loadedBytes)} / ${fmtMb(p.file.size)})`
                            : p.status === 'saving'
                              ? 'Saving to your library…'
                              : p.status === 'done'
                                ? 'Saved to library'
                                : 'Ready to upload'}
                    </span>
                    <span className="dim up-facts">
                      · {fmtMb(p.file.size)}
                      {durText ? <> · <Clock size={10} /> {durText}</> : null}
                      {' '}· {p.file.name.split('.').pop()?.toUpperCase()}
                    </span>
                  </div>

                  {p.lyricsState !== 'idle' && (
                    <div className={`up-lyrics ${p.lyricsState}`}>
                      {p.lyricsState === 'searching' && <Loader2 size={11} className="spin" />}
                      {LYRICS_LABEL[p.lyricsState]}
                    </div>
                  )}
                </div>

                <div className="up-actions">
                  {!locked && (
                    <label className="icon-btn" title={art ? 'Change cover art' : 'Add cover art'}>
                      <ImagePlus size={14} />
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        hidden
                        onChange={(e) => {
                          void pickRowArtwork(p.uid, e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  )}
                  {!activeUpload && (
                    <button
                      type="button"
                      className="icon-btn"
                      title="Remove song"
                      aria-label={`Remove ${p.title}`}
                      onClick={() => {
                        updatePending((prev) => prev.filter((f) => f.uid !== p.uid));
                        setArtOverride((prev) => {
                          const next = { ...prev };
                          delete next[p.uid];
                          return next;
                        });
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          <div className="lrc-box">
            <div className="lrc-head">
              <span>Lyrics (LRC, optional — applied to this batch)</span>
              <label className="lrc-upload">
                Import .lrc
                <input
                  type="file"
                  accept=".lrc,.txt"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setLrc(await f.text());
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            <textarea
              rows={4}
              placeholder={'[00:12.00]First line of lyrics\n[00:18.50]Second line…'}
              value={lrc}
              onChange={(e) => setLrc(e.target.value)}
            />
            <p className="dim lrc-note">
              Leave empty if you don&apos;t have a file — you can fetch or edit lyrics anytime in the player.
            </p>
          </div>

          {playlists.length > 0 && (
            <div className="style-pick">
              <span className="dim">Add to playlist</span>
              <select value={playlistId} onChange={(e) => setPlaylistId(e.target.value)}>
                <option value="">None</option>
                {playlists.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          )}

          <div className="style-pick">
            <span className="dim">Default visual style</span>
            <div className="style-chips">
              {(Object.keys(STYLES) as StyleId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={`style-chip ${style === id ? 'on' : ''}`}
                  onClick={() => setStyle(id)}
                >
                  {STYLES[id].name}
                </button>
              ))}
            </div>
          </div>

          {uploadTasks.length > 0 && (
            <div className="up-bg-list">
              <div className="up-bg-list-head">
                <span>
                  {bgActive.length
                    ? `Uploading ${bgActive.length} in background`
                    : bgFailed.length
                      ? `${bgFailed.length} paused`
                      : 'Recent background uploads'}
                </span>
                {bgFailed.length > 0 && (
                  <button type="button" className="ghost up-clear-btn" onClick={retryFailedUploads}>
                    Retry failed
                  </button>
                )}
              </div>
              {uploadTasks.map((t) => (
                <div key={t.id} className="up-bg-item">
                  <span className="up-bg-name">{t.title}</span>
                  <span className={`up-status ${t.status}`}>
                    {t.status === 'done' ? 'Saved' : t.status === 'error' ? (t.error || 'Failed') : `${t.pct}%`}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="create-actions">
            <button
              type="button"
              className="primary"
              disabled={!uploadableCount || busy}
              onClick={() => save(true)}
            >
              <Play size={14} fill="currentColor" />
              {`Upload & play${uploadableCount > 1 ? ` (${uploadableCount})` : ''}`}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={!uploadableCount || busy}
              onClick={() => save(false)}
            >
              <Save size={14} /> Upload in background
            </button>
          </div>
          {saveError && <p className="up-status error" role="alert" style={{ marginTop: 10 }}>{saveError}</p>}
        </div>

        <aside className="create-side">
          <h3><Sparkles size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />Fast background upload</h3>
          <ol>
            <li>Drop one or multiple songs — titles, artists, albums, and cover art are read automatically.</li>
            <li>Click Upload &amp; play or Upload in background to start listening and browsing right away.</li>
            <li>A subtle status bar tracks your upload progress across every page until everything is saved.</li>
            <li>Synced lyrics are fetched automatically as soon as each track finishes saving.</li>
          </ol>
          <h3>Your library</h3>
          <p className="dim">{tracks.length} uploaded song{tracks.length === 1 ? '' : 's'} saved in your account.</p>
          {playlists.length > 0 && (
            <>
              <h3>Playlists</h3>
              <p className="dim">{playlists.length} playlist{playlists.length === 1 ? '' : 's'} — add uploaded songs directly or manage them in Library.</p>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
