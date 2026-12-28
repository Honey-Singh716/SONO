import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft, Disc3, Loader2, ListMusic, ListPlus, X,
  Maximize, Minimize, ChevronLeft, ChevronRight, Play, Pause, Type,
  Music2, Waves, Heart, MoreHorizontal, Settings2, Sparkles,
} from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { STYLES } from '../visual/styles';
import { LYRIC_TEMPLATES } from '../lyric';
import { lyricsTrackPatch, requestTrackLyrics } from '../lyric/service';
import { displayTrackTitle } from '../lib/trackTitle';
import LyricsOverlay from '../components/LyricsOverlay';
import LyricsPanel from '../components/LyricsPanel';
import LyricsEditor from '../components/LyricsEditor';
import { AudioReactiveStage } from '../components/MotionEffects';
import VisualCanvas from '../visual/VisualCanvas';
import AmbientField from '../lyric/AmbientField';
import type { LyricTemplateId, StyleId } from '../types';

const STYLE_ORDER = Object.keys(STYLES) as StyleId[];

const ACCENTS = ['#e8c478', '#7fd4a8', '#e88ba8', '#8fb4e8', '#c9a2e8'];

/** fades page chrome after ~3s of pointer stillness while playing */
function useIdleChrome(playing: boolean) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!playing) { setIdle(false); return; }
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const listen = document.querySelector('.listen');
        if (!listen?.contains(document.activeElement)) setIdle(true);
      }, 3000);
    };
    const keepVisible = () => {
      setIdle(false);
      clearTimeout(timer);
    };
    wake();
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('focusin', keepVisible);
    window.addEventListener('focusout', wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('focusin', keepVisible);
      window.removeEventListener('focusout', wake);
    };
  }, [playing]);
  return idle;
}

export default function Listen() {
  const {
    current, queue, queueIndex, audio, settings, updateSettings, playQueue,
    toggleFavorite, updateTrack, next, prev, toggle,
    lyricsPreparation,
    presets, savePreset, applyPreset, deletePreset,
    playlists, addPlaylist, addToPlaylist,
  } = usePlayer();
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mode, setMode] = useState<'standard' | 'lyrics' | 'visual'>('standard');
  const [lyricsPanelOpen, setLyricsPanelOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [upNextOpen, setUpNextOpen] = useState(true);
  const [plOpen, setPlOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [autoShowcase, setAutoShowcase] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [newPlName, setNewPlName] = useState('');
  const idle = useIdleChrome(audio.playing);
  const wrapRef = useRef<HTMLDivElement>(null);

  const style = settings.visualStyle;
  useEffect(() => {
    if (!autoShowcase || mode !== 'visual') return;
    const timer = window.setInterval(() => {
      const idx = STYLE_ORDER.indexOf(settings.visualStyle);
      const nextStyle = STYLE_ORDER[(idx + 1) % STYLE_ORDER.length];
      updateSettings({ visualStyle: nextStyle });
    }, 6000);
    return () => window.clearInterval(timer);
  }, [autoShowcase, mode, settings.visualStyle, updateSettings]);
  const templateId: LyricTemplateId = settings.lyricTemplate;
  const Template = LYRIC_TEMPLATES.find((t) => t.id === templateId)?.Component;
  const hasLyrics = !!current?.lyrics?.length;
  const hasLyricsText = !!current?.lyricsText?.trim();
  const preparationPhase = lyricsPreparation.trackId === current?.id ? lyricsPreparation.phase : 'idle';
  const lyricSearchTokenRef = useRef(0);

  useEffect(() => {
    lyricSearchTokenRef.current += 1;
  }, [current?.id]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      setIsFullscreen(false);
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch((error: unknown) => {
          console.warn('Could not exit fullscreen:', error);
        });
      }
      return;
    }

    setMode('visual');
    setPanelOpen(false);
    setQueueOpen(false);
    const target = wrapRef.current;
    if (!target?.requestFullscreen) {
      setIsFullscreen(true);
      return;
    }
    try {
      void target.requestFullscreen().catch((error: unknown) => {
        console.warn('Could not enter fullscreen; using the in-app view:', error);
        setIsFullscreen(true);
      });
    } catch (error) {
      console.warn('Could not enter fullscreen; using the in-app view:', error);
      setIsFullscreen(true);
    }
  }, [isFullscreen]);

  const toggleQueuePanel = useCallback(() => {
    setPanelOpen(false);
    if (window.matchMedia('(max-width: 1050px)').matches) {
      setQueueOpen((open) => !open);
    } else {
      setQueueOpen(false);
      setUpNextOpen((open) => !open);
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      const target = event.target;
      const element = target instanceof HTMLElement ? target : null;
      const editing = !!element && (
        element.isContentEditable
        || element.matches('input, textarea, select')
      );

      if (key === 'escape') {
        if (editorOpen) setEditorOpen(false);
        else if (lyricsPanelOpen) setLyricsPanelOpen(false);
        else if (panelOpen) setPanelOpen(false);
        else if (queueOpen) setQueueOpen(false);
        else if (plOpen || moreOpen) {
          setPlOpen(false);
          setMoreOpen(false);
        } else if (upNextOpen) setUpNextOpen(false);
        else if (isFullscreen) toggleFullscreen();
        else return;
        event.preventDefault();
        return;
      }

      if (editing || (element && element.matches('button, a, [role="button"], [role="slider"]'))) return;
      if (key === 'f') {
        event.preventDefault();
        toggleFullscreen();
      } else if (key === 'v') {
        event.preventDefault();
        setMode('visual');
      } else if (key === 'l') {
        event.preventDefault();
        setMode('lyrics');
      } else if (key === 'q') {
        event.preventDefault();
        toggleQueuePanel();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editorOpen, isFullscreen, lyricsPanelOpen, moreOpen, panelOpen, plOpen, queueOpen, toggleFullscreen, toggleQueuePanel, upNextOpen]);

  if (!current) {
    return (
      <div className="listen-empty">
        <p>Nothing playing</p>
        <Link to="/library" className="btn">Open library</Link>
      </div>
    );
  }

  const upNext = queue.slice(queueIndex + 1);
  const displayTitle = displayTrackTitle(current.title);
  const activeLyricTemplate = LYRIC_TEMPLATES.find((template) => template.id === templateId);
  const opts = {
    intensity: settings.intensity,
    particleDensity: settings.particleDensity,
    effectsOn: settings.effectsOn,
    accent: settings.accent,
  };

  const retryLyrics = () => {
    const track = current;
    const token = ++lyricSearchTokenRef.current;
    updateTrack(track.id, { lyricsStatus: 'searching' });
    void requestTrackLyrics(track).then((result) => {
      if (lyricSearchTokenRef.current !== token) return;
      updateTrack(track.id, result ? lyricsTrackPatch(result) : { lyricsStatus: 'unavailable' });
    }).catch((error: unknown) => {
      if (lyricSearchTokenRef.current !== token) return;
      updateTrack(track.id, { lyricsStatus: 'failed' });
      console.error('Lyrics lookup failed:', error);
    });
  };

  return (
    <div ref={wrapRef} className={`listen listen-mode-${mode} ${isFullscreen ? 'fullscreen' : ''} ${idle && audio.playing ? 'idle' : ''}`}>
      <header className="listen-header">
        <Link to="/library" className="listen-back" aria-label="Back to library">
          <ArrowLeft size={17} /><span>Back</span>
        </Link>
        <div className="listen-heading">
          <span className="listen-overline">Now Playing</span>
          <h1 title={displayTitle}>{displayTitle}</h1>
          <Link to={`/artist/${encodeURIComponent(current.artist)}`}>{current.artist}</Link>
        </div>
        <div className="listen-header-actions">
          <div className="listen-mode-switch" role="group" aria-label="Listening mode">
            <button className={mode === 'standard' ? 'on' : ''} aria-pressed={mode === 'standard'} onClick={() => setMode('standard')}>
              {mode === 'standard' && <motion.span layoutId="listen-mode-pill" className="listen-mode-pill" transition={{ type: 'spring', stiffness: 420, damping: 32 }} />}
              <Music2 size={15} /><span>Standard</span>
            </button>
            <button className={mode === 'lyrics' ? 'on' : ''} aria-pressed={mode === 'lyrics'} onClick={() => setMode('lyrics')}>
              {mode === 'lyrics' && <motion.span layoutId="listen-mode-pill" className="listen-mode-pill" transition={{ type: 'spring', stiffness: 420, damping: 32 }} />}
              <Type size={15} /><span>Lyrics</span>
            </button>
            <button className={mode === 'visual' ? 'on' : ''} aria-pressed={mode === 'visual'} onClick={() => setMode('visual')}>
              {mode === 'visual' && <motion.span layoutId="listen-mode-pill" className="listen-mode-pill" transition={{ type: 'spring', stiffness: 420, damping: 32 }} />}
              <Waves size={15} /><span>Visual</span>
            </button>
          </div>
          <div className="listen-more-wrap">
            <button
              className="listen-icon-button"
              onClick={() => setMoreOpen((open) => !open)}
              aria-label="More options"
              aria-expanded={moreOpen}
              title="More options"
            ><MoreHorizontal size={19} /></button>
            <AnimatePresence>
              {moreOpen && (
                <motion.div className="listen-more-menu" initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }}>
                  <button onClick={() => { toggleFavorite(current.id); setMoreOpen(false); }}>
                    <Heart size={15} />{current.favorite ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
                  </button>
                  <button onClick={() => { setPlOpen(true); setMoreOpen(false); }}>
                    <ListPlus size={15} />Add to playlist
                  </button>
                  <Link to={`/artist/${encodeURIComponent(current.artist)}`} onClick={() => setMoreOpen(false)}>Go to artist</Link>
                  {current.album && <Link to={`/album/${encodeURIComponent(current.album)}`} onClick={() => setMoreOpen(false)}>Go to album</Link>}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {queueOpen && (
          <motion.div className="upnext" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
            <div className="upnext-head">
              <span>Up next</span>
              <button onClick={() => setQueueOpen(false)} aria-label="Close queue" title="Close queue"><X size={14} /></button>
            </div>
            {upNext.length === 0 && <div className="muted" style={{ padding: 12 }}>Nothing queued</div>}
            {upNext.map((t, i) => (
              <button
                key={t.id}
                className="upnext-row"
                onClick={() => { playQueue(queue, queueIndex + i + 1); setQueueOpen(false); }}
              >
                <img src={t.artwork || undefined} alt="" />
                <span className="upnext-copy">
                  <span className="t">{displayTrackTitle(t.title)}</span>
                  <span className="a">{t.artist}</span>
                </span>
                <span className="dim upnext-index">{queueIndex + 2 + i}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <div className={`listen-workspace ${panelOpen && mode === 'visual' ? 'settings-open' : ''}`}>
        <main className="listen-main">
          <AnimatePresence mode="wait">
          {mode === 'visual' && (
            <motion.section
              key="stage-visual"
              className="visual-stage"
              aria-label="Music visualization"
              initial={{ opacity: 0, scale: 0.985, filter: 'blur(6px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.99, filter: 'blur(6px)' }}
              transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="visual-stage-content">
                <VisualCanvas style={style} artworkUrl={current.artwork || null} title={displayTitle} opts={opts} />
                <AmbientField />
                {hasLyrics && (
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={templateId}
                      className="listen-lyrics-layer"
                      initial={{ opacity: 0, scale: 0.97, filter: 'blur(8px)' }}
                      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                      exit={{ opacity: 0, scale: 1.02, filter: 'blur(8px)' }}
                      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
                    >
                      {templateId === 'default' ? (
                        <LyricsOverlay lyrics={current.lyrics ?? []} time={audio.time} style={style} duration={audio.duration} />
                      ) : Template ? (
                        <Template lyrics={current.lyrics ?? []} playing={audio.playing} />
                      ) : null}
                    </motion.div>
                  </AnimatePresence>
                )}
                {!hasLyrics && hasLyricsText && (
                  <div className="listen-lyrics-layer">
                    {templateId !== 'default' && Template && (
                      <Template lyrics={[]} playing={audio.playing} />
                    )}
                    <div
                      className={`listen-untimed-lyrics template-${templateId}`}
                      role="region"
                      aria-label="Lyrics without timestamps"
                      tabIndex={0}
                    >
                      <span className="listen-untimed-label">Untimed lyrics · not synchronized</span>
                      {current.lyricsText?.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => (
                        <p key={`${index}-${line.slice(0, 24)}`}>{line}</p>
                      ))}
                    </div>
                  </div>
                )}
                {!hasLyrics && !hasLyricsText && (
                  <div className="visual-lyrics-status">
                    {['checking', 'fetching', 'preparing'].includes(preparationPhase) || current.lyricsStatus === 'searching'
                      ? <><Loader2 size={14} className="spin" /><span>{preparationPhase === 'unavailable' ? 'Finding lyrics…' : preparationLabel(preparationPhase)}</span></>
                      : preparationPhase === 'playing-without'
                        ? 'Playing without lyrics while search finishes.'
                        : <><span>No synced lyrics yet.</span><button onClick={() => setLyricsPanelOpen(true)}>Get lyrics</button></>}
                  </div>
                )}

                <div className="visual-stage-context">
                  <button onClick={() => setPanelOpen(true)} title="Change visual style">
                    <AnimatePresence mode="wait">
                      <motion.span
                        key={style}
                        initial={{ opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.22 }}
                      >
                        {STYLES[style].name}
                      </motion.span>
                    </AnimatePresence>
                  </button>
                  <button onClick={() => setPanelOpen(true)} title="Change lyric style">{activeLyricTemplate?.name ?? 'Classic'}</button>
                </div>
                <div className="visual-stage-controls">
                  <button onClick={() => setPanelOpen(true)} aria-label="Open visual settings" title="Visual settings">
                    <Settings2 size={16} />
                  </button>
                  <button onClick={toggleFullscreen} aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
                    {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
                  </button>
                </div>

                <div className="visual-effect-dock" role="toolbar" aria-label="Switch visual effects">
                  <button
                    type="button"
                    className={`ved-cycle ${autoShowcase ? 'on' : ''}`}
                    onClick={() => setAutoShowcase((v) => !v)}
                    aria-pressed={autoShowcase}
                    title={autoShowcase ? 'Pause automatic effect transitions' : 'Auto-transition through all visual effects'}
                  >
                    <Sparkles size={12} />
                    <span>{autoShowcase ? 'Cycling' : 'Showcase'}</span>
                  </button>
                  <div className="ved-pills">
                    {STYLE_ORDER.map((id) => {
                      const active = style === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`ved-pill ${active ? 'on' : ''}`}
                          onClick={() => {
                            setAutoShowcase(false);
                            updateSettings({ visualStyle: id });
                          }}
                          title={STYLES[id].blurb}
                        >
                          {active && (
                            <motion.span
                              layoutId="visual-effect-pill"
                              className="ved-pill-bg"
                              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                            />
                          )}
                          <span>{STYLES[id].name.replace(' Poster', '').replace(' Memories', '').replace(' Flow', '').replace(' Poetry', '')}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </motion.section>
          )}

          {mode === 'lyrics' && (
            <motion.section
              key="stage-lyrics"
              className="visual-stage lyrics-stage"
              aria-label="Synchronized lyrics"
              initial={{ opacity: 0, scale: 0.985, filter: 'blur(6px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.99, filter: 'blur(6px)' }}
              transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="visual-stage-content">
                {current.artwork && (
                  <div className="audio-stage-art-blur" style={{ backgroundImage: `url(${current.artwork})` }} aria-hidden="true" />
                )}
                {hasLyrics ? (
                  <LyricsOverlay lyrics={current.lyrics ?? []} time={audio.time} style={style} duration={audio.duration} />
                ) : hasLyricsText ? (
                  <div className="lyrics-plain-stage">
                    <span className="listen-overline">Lyrics without timestamps</span>
                    <pre>{current.lyricsText}</pre>
                  </div>
                ) : (
                  <div className="lyrics-empty-stage">
                    {['checking', 'fetching', 'preparing'].includes(preparationPhase) || current.lyricsStatus === 'searching'
                      ? <><Loader2 size={18} className="spin" /><span>{preparationPhase === 'unavailable' ? 'Finding lyrics…' : preparationLabel(preparationPhase)}</span></>
                      : preparationPhase === 'playing-without'
                        ? 'Playing without lyrics while search finishes.'
                        : <><span>No lyrics found for this song yet.</span><button onClick={retryLyrics}>Search online</button></>}
                    <button className="listen-lyrics-edit" onClick={() => setLyricsPanelOpen(true)}>Generate or add lyrics</button>
                  </div>
                )}
              </div>
            </motion.section>
          )}

          {mode === 'standard' && (
            <motion.section
              key="stage-standard"
              className="visual-stage standard-stage"
              aria-label="Album artwork"
              initial={{ opacity: 0, scale: 0.985, filter: 'blur(6px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.99, filter: 'blur(6px)' }}
              transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
            >
              <AudioReactiveStage artwork={current.artwork} playing={audio.playing}>
                <div className="standard-art-frame">
                  {current.artwork
                    ? <img src={current.artwork} alt={`${displayTitle} artwork`} />
                    : <Disc3 size={64} aria-hidden="true" />}
                </div>
              </AudioReactiveStage>
            </motion.section>
          )}
          </AnimatePresence>

          <section className="listen-track-info">
            {current.artwork
              ? <img className="listen-track-art" src={current.artwork} alt="" />
              : <span className="listen-track-art listen-track-art-empty"><Disc3 size={25} /></span>}
            <div className="listen-track-copy">
              <h2 title={displayTitle}>{displayTitle}</h2>
              <div className="listen-track-sub">
                <Link to={`/artist/${encodeURIComponent(current.artist)}`}>{current.artist}</Link>
                {current.album && <><span aria-hidden="true">·</span><Link to={`/album/${encodeURIComponent(current.album)}`}>{current.album}</Link></>}
              </div>
            </div>
            <div className="listen-track-actions">
              <button
                className={`listen-text-action ${current.favorite ? 'on' : ''}`}
                onClick={() => toggleFavorite(current.id)}
                aria-label={current.favorite ? 'Unlike song' : 'Like song'}
                aria-pressed={!!current.favorite}
                title={current.favorite ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
              ><Heart size={18} fill={current.favorite ? 'currentColor' : 'none'} /><span>{current.favorite ? 'Liked' : 'Like'}</span></button>
              <div className="listen-action-wrap">
                <button className="listen-text-action" onClick={() => setPlOpen((open) => !open)} aria-expanded={plOpen}>
                  <ListPlus size={18} /><span>Add to playlist</span>
                </button>
                <AnimatePresence>
                  {plOpen && (
                    <motion.div className="pl-pop listen-playlist-pop" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }}>
                      {playlists.length ? playlists.map((playlist) => (
                        <button key={playlist.id} onClick={() => { addToPlaylist(playlist.id, [current.id]); setPlOpen(false); }}>
                          {playlist.name}
                        </button>
                      )) : <span className="listen-menu-empty">No playlists yet</span>}
                      <div className="pl-new">
                        <input value={newPlName} onChange={(event) => setNewPlName(event.target.value)} placeholder="New playlist…" />
                        <button onClick={() => {
                          const name = newPlName.trim();
                          if (!name) return;
                          addPlaylist(name, [current.id]);
                          setNewPlName('');
                          setPlOpen(false);
                        }}>+</button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
              <button className="listen-text-action" onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen}>
                <MoreHorizontal size={18} /><span>More</span>
              </button>
            </div>
          </section>

          <nav className="listen-secondary-actions" aria-label="Now Playing actions">
            <button className={mode === 'lyrics' ? 'on' : ''} onClick={() => setMode('lyrics')}><Type size={16} /><span>Lyrics</span></button>
            <button className={mode === 'visual' ? 'on' : ''} onClick={() => setMode('visual')}><Waves size={16} /><span>Change Visual</span></button>
            <button onClick={() => { setMode('visual'); setPanelOpen(true); }}><Settings2 size={16} /><span>Visual Settings</span></button>
            <button onClick={toggleQueuePanel}><ListMusic size={16} /><span>Queue</span></button>
            <button onClick={toggleFullscreen}><Maximize size={16} /><span>Fullscreen</span></button>
          </nav>
        </main>

        <AnimatePresence mode="wait">
          {mode === 'visual' && panelOpen ? (
            <motion.aside
              key="settings"
              className="listen-settings"
              aria-label="Visual Settings"
              initial={{ opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 18 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
            <div className="listen-settings-head">
              <div><Settings2 size={17} /><h2>Visual Settings</h2></div>
              <button className="listen-icon-button" onClick={() => setPanelOpen(false)} aria-label="Close visual settings" title="Close visual settings">
                <X size={17} />
              </button>
            </div>
            <div className="listen-settings-scroll">
              <section className="listen-settings-section">
                <h3>Visual Style</h3>
                <div className="lp-chips">
                  {Object.values(STYLES).map((visual) => (
                    <button key={visual.id} className={style === visual.id ? 'chip on' : 'chip'} onClick={() => updateSettings({ visualStyle: visual.id })} title={visual.blurb} aria-pressed={style === visual.id}>
                      {visual.name}
                    </button>
                  ))}
                </div>
              </section>
              <section className="listen-settings-section">
                <h3>Lyric Style</h3>
                <div className="lp-chips">
                  {LYRIC_TEMPLATES.map((lyricTemplate) => (
                    <button key={lyricTemplate.id} className={templateId === lyricTemplate.id ? 'chip on' : 'chip'} onClick={() => updateSettings({ lyricTemplate: lyricTemplate.id })} title={lyricTemplate.blurb} aria-pressed={templateId === lyricTemplate.id}>
                      {lyricTemplate.name}
                    </button>
                  ))}
                </div>
              </section>
              <section className="listen-settings-section">
                <h3>Customize</h3>
                <label className="lp-row"><span>Intensity</span>
                  <input type="range" min={0} max={1.6} step={0.05} value={settings.intensity}
                    onChange={(event) => updateSettings({ intensity: parseFloat(event.target.value) })} /></label>
                <label className="lp-row"><span>Particles</span>
                  <input type="range" min={0} max={1.6} step={0.05} value={settings.particleDensity}
                    onChange={(event) => updateSettings({ particleDensity: parseFloat(event.target.value) })} /></label>
                <div className="listen-palette">
                  <span>Palette</span>
                  <div className="lp-swatches">
                    {ACCENTS.map((color) => (
                      <button
                        key={color}
                        className={settings.accent === color ? 'swatch on' : 'swatch'}
                        style={{ background: color }}
                        onClick={() => updateSettings({ accent: color })}
                        aria-label={`Set palette ${color}`}
                        aria-pressed={settings.accent === color}
                      />
                    ))}
                  </div>
                </div>
                <div className="listen-adaptation">
                  <span>Adaptation</span>
                  <div className="seg">
                    {(['auto', 'subtle', 'energetic', 'manual'] as const).map((adaptMode) => (
                      <button key={adaptMode} className={settings.adaptMode === adaptMode ? 'on' : ''}
                        onClick={() => updateSettings({ adaptMode })} aria-pressed={settings.adaptMode === adaptMode}>
                        {adaptMode}
                      </button>
                    ))}
                  </div>
                </div>
              </section>
              <section className="listen-settings-section">
                <h3>Presets</h3>
                <div className="listen-preset-row">
                  <input value={presetName} onChange={(event) => setPresetName(event.target.value)} placeholder="Preset name" aria-label="Preset name" />
                  <button className="primary" onClick={() => { savePreset(presetName); setPresetName(''); }}>Save</button>
                </div>
                {presets.map((preset) => (
                  <div key={preset.id} className="lp-preset">
                    <button className="chip" onClick={() => applyPreset(preset.id)}>{preset.name}</button>
                    <button className="lp-del" onClick={() => deletePreset(preset.id)} aria-label={`Delete ${preset.name}`} title="Delete preset">×</button>
                  </div>
                ))}
              </section>
            </div>
            </motion.aside>
          ) : upNextOpen && (
            <motion.aside
              key="upnext"
              className="listen-upnext"
              aria-label="Up next"
              initial={{ opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 18 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
            <div className="listen-upnext-head">
              <div>
                <span className="eyebrow">Queue</span>
                <h2>Up next</h2>
              </div>
              <div className="listen-upnext-head-actions">
                <span className="listen-upnext-count">{upNext.length}</span>
                <button className="listen-icon-button" onClick={() => setUpNextOpen(false)} aria-label="Close queue panel" title="Close queue panel"><X size={15} /></button>
              </div>
            </div>
            {upNext.length ? (
              <div className="listen-upnext-list">
                {upNext.map((track, index) => {
                  const title = displayTrackTitle(track.title);
                  return (
                    <button
                      key={track.id}
                      className="listen-upnext-row"
                      onClick={() => playQueue(queue, queueIndex + index + 1)}
                      aria-label={`Play next: ${title} by ${track.artist}`}
                    >
                      <span className="listen-upnext-index">{queueIndex + index + 2}</span>
                      {track.artwork
                        ? <img src={track.artwork} alt="" />
                        : <span className="listen-upnext-art-fallback"><Disc3 size={18} /></span>}
                      <span className="listen-upnext-copy">
                        <span className="listen-upnext-title">{title}</span>
                        <span className="listen-upnext-artist">{track.artist}</span>
                      </span>
                      <span className="listen-upnext-duration">{fmtTime(track.duration ?? 0)}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="listen-upnext-empty">Add songs to your queue to see what’s next.</p>
            )}
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {lyricsPanelOpen && (
          <LyricsPanel key="lyrics-panel" onClose={() => setLyricsPanelOpen(false)} onEdit={() => setEditorOpen(true)} />
        )}
      </AnimatePresence>
      {editorOpen && <LyricsEditor onClose={() => setEditorOpen(false)} />}

      {isFullscreen && (
        <div className="listen-mini-transport">
          <button onClick={prev} aria-label="Previous"><ChevronLeft size={18} /></button>
          <button className="mt-play" onClick={toggle} aria-label={audio.playing ? 'Pause' : 'Play'}>
            {audio.playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <button onClick={next} aria-label="Next"><ChevronRight size={18} /></button>
          <span className="mt-time">{fmtTime(audio.time)} / {fmtTime(audio.duration)}</span>
          <button onClick={toggleFullscreen} aria-label="Exit fullscreen" title="Exit fullscreen"><X size={18} /></button>
        </div>
      )}
    </div>
  );
}

function fmtTime(s: number) {
  if (!Number.isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function preparationLabel(phase: string) {
  switch (phase) {
    case 'checking': return 'Checking lyrics…';
    case 'fetching': return 'Fetching lyrics…';
    case 'preparing': return 'Preparing synchronization…';
    case 'ready': return 'Lyrics ready';
    case 'unavailable': return 'Lyrics unavailable';
    case 'playing-without': return 'Playing without lyrics';
    default: return 'No lyrics yet';
  }
}
