import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import {
  Home, Compass, Search, AudioLines, Library, ListMusic, Clapperboard,
  Upload, Settings, Heart, PanelLeftClose, PanelLeftOpen, Plus, LogOut, User,
} from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { scopedKey } from '../lib/storage';
import { currentUser, signOut } from '../auth/profiles';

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
  const { playlists, tracks } = usePlayer();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(scopedKey('sw:sidebar')) === '1'; } catch { return false; }
  });
  const favCount = tracks.filter((t) => t.favorite).length;

  const toggle = () => {
    setCollapsed((c) => {
      try { localStorage.setItem(scopedKey('sw:sidebar'), c ? '0' : '1'); } catch { /* ignore */ }
      return !c;
    });
  };

  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sb-brand">
        <AudioLines size={21} strokeWidth={1.8} />
        {!collapsed && <span>Songwrap</span>}
        <button className="sb-collapse" onClick={toggle} title={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </button>
      </div>

      <nav className="sb-nav">
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} title={label}
            className={({ isActive }) => `sb-link ${isActive ? 'active' : ''}`}>
            <Icon size={17} strokeWidth={1.8} />
            {!collapsed && <span>{label}</span>}
          </NavLink>
        ))}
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
          className="sb-signout"
          title="Switch profile"
          onClick={() => signOut()}
        >
          <LogOut size={14} />
          {!collapsed && <span>Switch</span>}
        </button>
      </div>
    </aside>
  );
}
