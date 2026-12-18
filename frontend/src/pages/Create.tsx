import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Upload, Music2, ImagePlus, Play, Save, Loader2, Check, AlertTriangle, FileAudio } from 'lucide-react';
import { usePlayer, type UploadItem } from '../state/PlayerContext';
import { readAudioMeta, waveformPeaks, type AudioMeta } from '../lib/media';
import { cleanSongMetadata } from '../../../shared/utils/songIdentity.ts';
import { lyricsTrackPatch, probeDuration, requestTrackLyrics, validateTimedLyrics, type LyricsMeta } from '../lyric/service';
import { STYLES } from '../visual/styles';
import { parseLrc } from '../lib/lrc';
import type { LyricLine, StyleId } from '../types';

type FileStatus = 'queued' | 'meta' | 'wave' | 'lyrics' | 'saving' | 'done' | 'error';
type LyricsState = 'idle' | 'embedded' | 'searching' | 'ready' | 'unavailable' | 'failed';

interface PendingFile {
  uid: string;
  file: File;
  status: FileStatus;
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
const AUDIO_RE = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;
const STATUS_LABEL: Record<FileStatus, string> = {
  queued: 'Queued',
  meta: 'Reading tags…',
  wave: 'Analysing audio…',
  lyrics: 'Checking lyrics…',
  saving: 'Saving…',
  done: 'Ready',
  error: 'Failed',
};

const LYRICS_LABEL: Record<LyricsState, string> = {
  idle: '',
  embedded: 'Lyrics found in file tags',
  searching: 'Searching lyrics sources…',
  ready: 'Lyrics ready',
  unavailable: 'No lyrics found — add manually',
  failed: 'Lyrics lookup failed',
};

export default function Create() {
  const { addUploadedTracks, playTrack, tracks, updateTrack, playlists, addToPlaylist } = usePlayer();
  const nav = useNavigate();
  const audioRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingFile[]>([]);
  const pendingRef = useRef<PendingFile[]>([]);
  const jobsRef = useRef(new Map<string, Promise<void>>());
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const [artOverride, setArtOverride] = useState<Record<string, string>>({});
  const [lrc, setLrc] = useState('');
  const [style, setStyle] = useState<StyleId>('cinematic');
  const [playlistId, setPlaylistId] = useState('');
  const [busy, setBusy] = useState(false);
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
    if (!fl) return;
    const added: PendingFile[] = [];
    for (const f of Array.from(fl)) {
      const isAudio = /audio\//.test(f.type) || AUDIO_RE.test(f.name);
      if (!isAudio) continue;
      const uid = crypto.randomUUID();
      if (f.size === 0 || f.size > MAX_BYTES) {
        added.push({
          uid, file: f, status: 'error', meta: {},
          title: f.name, artist: '', album: '', waveform: [], duration: 0,
          lyricsState: 'idle', error: f.size > MAX_BYTES ? 'Over 150 MB limit' : 'Empty or unreadable file',
        });
        continue;
      }
      added.push({
        uid, file: f, status: 'meta', meta: {},
        title: f.name.replace(/\.[^.]+$/, ''), artist: '', album: '', waveform: [], duration: 0,
        lyricsState: 'idle',
      });
    }
    updatePending((prev) => [...prev, ...added]);
    // process strictly one file at a time — parallel decodeAudioData calls
    // spike memory and freeze the UI on large files
    for (const p of added) {
      const job = chainRef.current.then(() => processFile(p.uid));
      chainRef.current = job;
      jobsRef.current.set(p.uid, job);
    }
  };

  const processFile = async (uid: string) => {
    const cur = pendingRef.current.find((f) => f.uid === uid);
    if (!cur || cur.status === 'error') return;
    try {
      const meta = await readAudioMeta(cur.file);
      const fallbackBase = cur.file.name.replace(/\.[^.]+$/, '');
      const cleaned = cleanSongMetadata({
        artist: meta.artist || cur.artist,
        title: meta.title || cur.title,
      });
      patch(uid, {
        status: 'wave', meta,
        title: meta.title
          ? meta.title
          : cur.title === fallbackBase && cleaned.title ? cleaned.title : cur.title,
        artist: meta.artist || cur.artist || cleaned.artist || '',
        album: cur.album || meta.album || '',
      });
      const waveform = await waveformPeaks(cur.file);
      const duration = await probeDuration(cur.file);
      // embedded lyrics?
      let lyricsLines: LyricLine[] | undefined;
      let lyricsText: string | undefined;
      let lyricsMeta: LyricsMeta | undefined;
      let lyricsState: LyricsState = 'idle';
      if (meta.lyrics?.trim() && duration > 0) {
        lyricsLines = validateTimedLyrics(parseLrc(meta.lyrics), duration);
        if (lyricsLines.length) {
          lyricsMeta = { source: 'embedded', status: 'ready', confidence: 0.9 };
          lyricsState = 'embedded';
        } else {
          lyricsText = meta.lyrics.trim();
          lyricsMeta = { source: 'embedded', status: 'unverified', confidence: 0.6 };
          lyricsState = 'embedded';
        }
      }
      patch(uid, { waveform, duration, lyricsLines, lyricsText, lyricsMeta, lyricsState, status: 'queued' });
    } catch {
      patch(uid, { status: 'error', error: 'Could not decode audio' });
    }
  };

  const artFor = (uid: string, p: PendingFile) =>
    artOverride[uid] ?? p.meta.artwork;

  const save = async (andPlay: boolean) => {
    // wait for any in-flight processing so metadata/waveform/lyrics are complete
    const uids = pending.filter((p) => p.status !== 'error').map((p) => p.uid);
    await Promise.all(uids.map((u) => jobsRef.current.get(u)).filter(Boolean));
    const ready = pendingRef.current.filter((p) => p.status !== 'error');
    if (!ready.length) return;
    setBusy(true);
    setSaveError('');
    try {
      const parsed = parseLrc(lrc);
      const entries = pendingRef.current.filter((p) => p.status !== 'error');
      const lrcMeta: LyricsMeta = { source: 'lrc', status: 'ready' };
      const items: UploadItem[] = entries.map((p) => ({
        file: p.file,
        title: p.title,
        artist: p.artist,
        album: p.album,
        artwork: artFor(p.uid, p),
        lyrics: parsed.length ? parsed : p.lyricsLines,
        lyricsText: parsed.length ? undefined : p.lyricsText,
        lyricsMeta: parsed.length ? lrcMeta : p.lyricsMeta,
        waveform: p.waveform,
        duration: p.duration || undefined,
      }));
      // statuses
      updatePending((prev) => prev.map((p) => (p.status === 'error' ? p : { ...p, status: 'saving' })));
      const created = await addUploadedTracks(items);
      for (const t of created) {
        updateTrack(t.id, {
          style,
          ...(parsed.length ? { lyrics: parsed, lyricsStatus: 'lrc' as const, lyricsMeta: lrcMeta } : {}),
        });
      }
      if (playlistId && created.length) {
        addToPlaylist(playlistId, created.map((t) => t.id));
      }
      // automatic lyrics pipeline for anything still without lyrics —
      // provider lookup now, honest 'unavailable' state if nothing found.
      // Runs in background; never blocks playback.
      for (const t of created) {
        const fresh = {
          ...t,
          lyrics: parsed.length ? parsed : t.lyrics,
          lyricsText: parsed.length ? undefined : t.lyricsText,
        };
        if (fresh.lyrics?.length || fresh.lyricsText?.trim()) continue;
        void (async () => {
          const res = await requestTrackLyrics(fresh);
          updateTrack(fresh.id, res ? lyricsTrackPatch(res) : { lyricsStatus: 'unavailable' });
        })();
      }
      const first = created[0]
        ? { ...created[0], style, lyrics: parsed.length ? parsed : undefined }
        : null;
      if (andPlay && first) {
        playTrack(first);
        nav('/listen');
      } else {
        nav('/library');
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Upload did not reach your account library.');
    } finally {
      setBusy(false);
    }
  };

  const readyCount = pending.filter((p) => p.status !== 'error').length;

  return (
    <div className="page create">
      <h1 className="page-title">Upload</h1>
      <p className="page-sub">
        Add audio from your device. Songwrap reads available tags and saves the song to your account library.
      </p>

      <div className="create-grid">
        <div className="create-card">
          <label className="dropzone" onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); pickAudio(e.dataTransfer.files); }}>
            <Upload size={26} strokeWidth={1.4} />
            <span>{pending.length ? 'Drop more files' : 'Drop audio files or click to browse'}</span>
            <span className="dropzone-hint">MP3 · WAV · FLAC · M4A · AAC · OGG — up to 150 MB each</span>
            <input ref={audioRef} type="file"
              accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.aac" multiple hidden
              onChange={(e) => pickAudio(e.target.files)} />
          </label>

          {pending.map((p) => (
            <div className="up-row" key={p.uid}>
              <div className="up-art">
                {artFor(p.uid, p) ? <img src={artFor(p.uid, p)} alt="" /> : <FileAudio size={18} />}
              </div>
              <div className="up-meta">
                <input
                  className="up-title"
                  value={p.title}
                  disabled={p.status === 'saving' || p.status === 'done'}
                  onChange={(e) => patch(p.uid, { title: e.target.value })}
                  placeholder="Title"
                />
                <div className="up-sub">
                  <input
                    value={p.artist}
                    disabled={p.status === 'saving' || p.status === 'done'}
                    onChange={(e) => patch(p.uid, { artist: e.target.value })}
                    placeholder="Artist"
                  />
                  <input
                    value={p.album}
                    disabled={p.status === 'saving' || p.status === 'done'}
                    onChange={(e) => patch(p.uid, { album: e.target.value })}
                    placeholder="Album"
                  />
                </div>
                {p.waveform.length > 8 && (
                  <div className="up-wave" aria-hidden>
                    {p.waveform.filter((_, j) => j % 4 === 0).map((v, j) => (
                      <i key={j} style={{ height: `${Math.max(8, v * 100)}%` }} />
                    ))}
                  </div>
                )}
                <div className={`up-status ${p.status}`}>
                  {p.status === 'meta' || p.status === 'wave' || p.status === 'saving'
                    ? <Loader2 size={11} className="spin" />
                    : p.status === 'done' ? <Check size={11} />
                    : p.status === 'error' ? <AlertTriangle size={11} />
                    : <Music2 size={11} />}
                  {p.status === 'error' ? p.error : STATUS_LABEL[p.status]}
                  <span className="dim"> · {(p.file.size / 1048576).toFixed(1)} MB · {p.file.name.split('.').pop()?.toUpperCase()}</span>
                </div>
                {p.lyricsState !== 'idle' && (
                  <div className={`up-lyrics ${p.lyricsState}`}>
                    {p.lyricsState === 'searching' && <Loader2 size={11} className="spin" />}
                    {LYRICS_LABEL[p.lyricsState]}
                    {p.lyricsMeta?.status === 'estimated' && p.lyricsState === 'embedded' && (
                      <span className="dim"> (timing estimated — fix in player)</span>
                    )}
                  </div>
                )}
              </div>
              <div className="up-actions">
                {artFor(p.uid, p) && (
                  <label className="icon-btn" title="Replace artwork">
                    <ImagePlus size={14} />
                    <input type="file" accept="image/*" hidden onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const url = await new Promise<string>((res) => {
                        const r = new FileReader();
                        r.onload = () => res(String(r.result));
                        r.readAsDataURL(f);
                      });
                      setArtOverride((prev) => ({ ...prev, [p.uid]: url }));
                    }} />
                  </label>
                )}
                <button className="icon-btn" title="Remove"
                  onClick={() => updatePending((prev) => prev.filter((f) => f.uid !== p.uid))}>✕</button>
              </div>
            </div>
          ))}

          <div className="lrc-box">
            <div className="lrc-head">
              <span>Lyrics (LRC, optional — applied to all files)</span>
              <label className="lrc-upload">
                Import .lrc
                <input type="file" accept=".lrc,.txt" hidden onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setLrc(await f.text());
                }} />
              </label>
            </div>
            <textarea rows={6} placeholder={'[00:12.00]First line of lyrics\n[00:18.50]Second line…'}
              value={lrc} onChange={(e) => setLrc(e.target.value)} />
            <p className="dim lrc-note">
              No lyrics? Tracks play fine without them — add or correct timing later from the player.
              Auto-transcription requires a licensed service and is not fabricated.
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
                <button key={id} className={`style-chip ${style === id ? 'on' : ''}`}
                  onClick={() => setStyle(id)}>{STYLES[id].name}</button>
              ))}
            </div>
          </div>

          <div className="create-actions">
            <button className="primary" disabled={!readyCount || busy} onClick={() => save(true)}>
              <Play size={14} fill="currentColor" /> {busy ? 'Saving…' : `Save & play${readyCount > 1 ? ` (${readyCount})` : ''}`}
            </button>
            <button className="ghost" disabled={!readyCount || busy} onClick={() => save(false)}>
              <Save size={14} /> Save to library
            </button>
          </div>
          {saveError && <p className="up-status error" role="alert">{saveError}</p>}
        </div>

        <aside className="create-side">
          <h3>Automatic processing</h3>
          <ol>
            <li>Validates format and size (MP3, WAV, FLAC, M4A, AAC, OGG).</li>
            <li>Reads embedded tags: title, artist, album, year and cover art.</li>
            <li>Generates a waveform and stores audio securely in your browser.</li>
            <li>Artwork is kept when embedded or provided; otherwise a neutral placeholder is used.</li>
            <li>On first play, the engine analyses BPM, beats, sections and energy — cached per song.</li>
          </ol>
          <h3>Your music</h3>
          <p className="dim">{tracks.length} song(s) are saved in your browser library.</p>
          {playlists.length > 0 && (
            <>
              <h3>Playlists</h3>
              <p className="dim">{playlists.length} playlist(s) — manage them from the Library.</p>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
