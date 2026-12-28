import { useNavigate } from 'react-router-dom';
import {
  Play, Sparkles, MessageSquare, Type, Orbit, Droplets, Waves, Code2,
  Film, MoonStar, Camera, Radio, Layers, CircleDot,
} from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { STYLES } from '../visual/styles';
import { LYRIC_TEMPLATES } from '../lyric';
import type { StyleId, LyricTemplateId } from '../types';

const VISUAL_ICONS: Record<StyleId, typeof Sparkles> = {
  cinematic: Film,
  dreamscape: MoonStar,
  typography: Type,
  analog: Camera,
  neon: Radio,
  minimal: CircleDot,
  liquid: Droplets,
  parallax: Layers,
};

const LYRIC_ICONS: Record<string, typeof Type> = {
  orbit: Orbit, chat: MessageSquare, symbolia: Sparkles, wordfall: Droplets, lenswave: Waves, codestyle: Code2, default: Type,
};

export default function Templates() {
  const { settings, updateSettings, current, tracks, playTrack } = usePlayer();
  const nav = useNavigate();

  const applyVisual = (id: StyleId) => {
    updateSettings({ visualStyle: id });
    if (!current && tracks[0]) playTrack(tracks[0]);
    nav('/listen');
  };
  const applyLyric = (id: LyricTemplateId) => {
    updateSettings({ lyricTemplate: id });
    if (!current && tracks[0]) playTrack(tracks[0]);
    nav('/listen');
  };

  return (
    <div className="page">
      <h1 className="page-title">Visual Templates</h1>
      <p className="page-sub">Pick an audio-reactive visual atmosphere and lyric motion style.</p>

      <div className="section-head"><h2>Visual styles</h2></div>
      <div className="tpl-grid">
        {(Object.keys(STYLES) as StyleId[]).map((id) => {
          const s = STYLES[id];
          const on = settings.visualStyle === id;
          const Icon = VISUAL_ICONS[id] ?? Sparkles;
          return (
            <button key={id} className={`tpl-card sc-${id} ${on ? 'on' : ''}`} onClick={() => applyVisual(id)}>
              <div className="tpl-art">
                <div className="sc-preview" aria-hidden="true" />
                <Icon size={22} />
                {on && <span className="tpl-badge">Active</span>}
              </div>
              <div className="tpl-name">{s.name}</div>
              <div className="tpl-blurb">{s.blurb}</div>
            </button>
          );
        })}
      </div>

      <div className="section-head" style={{ marginTop: 34 }}><h2>Lyric presentations</h2></div>
      <div className="tpl-grid">
        {LYRIC_TEMPLATES.map((t) => {
          const Icon = LYRIC_ICONS[t.id] ?? Type;
          const on = settings.lyricTemplate === t.id;
          return (
            <button key={t.id} className={`tpl-card tpl-lyric ${on ? 'on' : ''}`} onClick={() => applyLyric(t.id)}>
              <div className="tpl-art">
                <Icon size={22} />
                {on && <span className="tpl-badge">Active</span>}
              </div>
              <div className="tpl-name">{t.name}</div>
              <div className="tpl-blurb">{t.blurb}</div>
            </button>
          );
        })}
      </div>

      <div className="tpl-cta">
        <button className="primary" onClick={() => nav('/listen')}>
          <Play size={15} fill="currentColor" /> Open immersive player
        </button>
      </div>
    </div>
  );
}
