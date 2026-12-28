import { useState, type MouseEvent } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Home, Compass, Search, AudioLines, Library, ListMusic, Clapperboard,
  Upload, Settings, Heart, PanelLeftClose, PanelLeftOpen, Plus, LogOut, User,
} from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { scopedKey } from '../lib/storage';
import { currentUser, signOut } from '../auth/profiles';
import { LiveEqualizer } from './MotionEffects';

const NAV = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/discover', label: 'Discover', icon: Compass },
  { to: '/search', label: 'Search', icon: Search },
  { to: '/listen', label: 'Listen', icon: AudioLines },
  { to: '/library', label: 'Your Library', icon: Library },
  { to: '/templates', label: 'Visual Templates', icon: Clapperboard },
  { to: '/create', label: 'Create / Upload', icon: Upload },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export default function Sidebar() {
  const { playlists, tracks, catalogFavoriteIds, audio, uploadTasks } = usePlayer();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(scopedKey('sw:sidebar')) === '1'; } catch { return false; }
  });
  const trackFavIds = new Set(tracks.filter((t) => t.favorite).map((t) => t.id));
  for (const id of catalogFavoriteIds) trackFavIds.add(id);
  const favCount = trackFavIds.size;
  const uploadingCount = uploadTasks.filter((t) => t.status === 'queued' || t.status === 'uploading' || t.status === 'saving').length;

  const setExpandedState = (nextCollapsed: boolean) => {
    setCollapsed(nextCollapsed);
    try { localStorage.setItem(scopedKey('sw:sidebar'), nextCollapsed ? '1' : '0'); } catch { /* ignore */ }
  };

  const toggle = () => {
    setExpandedState(!collapsed);
  };

  const handleSidebarTap = (event: MouseEvent<HTMLElement>) => {
    if (!collapsed) return;
    const target = event.target;
    if (target instanceof Element && target.closest('a, button')) return;
    setExpandedState(false);
  };

  return (
    <aside
      className={`sidebar ${collapsed ? 'collapsed' : ''}`}
      onClick={handleSidebarTap}
    >
      <div className="sb-brand">
        <button
          type="button"
          className="sb-brand-btn"
          onClick={collapsed ? () => setExpandedState(false) : undefined}
          aria-label={collapsed ? 'Open sidebar' : 'Songwrap'}
          title={collapsed ? 'Open sidebar' : 'Songwrap'}
          tabIndex={collapsed ? 0 : -1}
        >
          <AudioLines size={21} strokeWidth={1.8} />
          {!collapsed && <span>Songwrap</span>}
        </button>
        <button
          type="button"
          className="sb-collapse"
          onClick={toggle}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={15} />}
        </button>
      </div>

      <nav className="sb-nav">
        {NAV.map(({ to, label, icon: Icon, end }) => {
          const active = end ? location.pathname === to : location.pathname.startsWith(to);
          return (
            <NavLink key={to} to={to} end={end} title={label}
              className={({ isActive }) => `sb-link ${isActive ? 'active' : ''}`}>
              {active && (
                <motion.span
                  layoutId="sb-active-pill"
                  className="sb-active-bg"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                />
              )}
              <Icon size={17} strokeWidth={1.8} />
              {!collapsed && <span className="sb-link-text">{label}</span>}
              {!collapsed && to === '/listen' && audio.playing && (
                <LiveEqualizer playing size="sm" className="sb-live-eq" />
              )}
              {!collapsed && to === '/create' && uploadingCount > 0 && (
                <span className="sb-upload-badge" title={`${uploadingCount} uploading`}>{uploadingCount}</span>
              )}
            </NavLink>
          );
        })}
      </nav>

      {!collapsed && (
        <div className="sb-section">
          <div className="sb-label">Playlists</div>
          <NavLink to="/library?view=liked" className="sb-link">
            <Heart size={16} /> <span>Liked songs{favCount ? ` · ${favCount}` : ''}</span>
          </NavLink>
          {playlists.slice(0, 6).map((p) => (
            <NavLink key={p.id} to={`/playlist/${p.id}`} className="sb-link">
              <ListMusic size={16} /> <span className="sb-pl">{p.name}</span>
            </NavLink>
          ))}
          <NavLink to="/library?view=playlists" className="sb-link dim">
            <Plus size={16} /> <span>New playlist</span>
          </NavLink>
        </div>
      )}

      <div className="sb-profile">
        <User size={15} />
        {!collapsed && <span className="sb-phone">{currentUser() ?? ''}</span>}
        <button
          type="button"
          className="sb-signout"
          title="Switch profile"
          onClick={() => void signOut()}
        >
          <LogOut size={14} />
          {!collapsed && <span>Switch</span>}
        </button>
      </div>
    </aside>
  );
}
