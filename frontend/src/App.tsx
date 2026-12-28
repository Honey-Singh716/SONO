import { Component, useEffect, useRef, type ErrorInfo, type ReactNode } from 'react';
import { HashRouter, Routes, Route, useLocation, NavLink, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import { Home, Compass, Search, Library, AudioLines, Upload, Clapperboard, Settings as SettingsIcon } from 'lucide-react';
import { PlayerProvider, usePlayer } from './state/PlayerContext';
import AuthGate from './components/AuthGate';
import Sidebar from './components/Sidebar';
import PlayerBar from './components/PlayerBar';
import UploadStatusPill from './components/UploadStatusPill';
import HomePage from './pages/Home';
import Discover from './pages/Discover';
import Listen from './pages/Listen';
import Create from './pages/Create';
import LibraryPage from './pages/Library';
import SearchPage from './pages/Search';
import Templates from './pages/Templates';
import PlaylistPage from './pages/Playlist';
import { ArtistPage, AlbumPage } from './pages/Entity';
import Settings from './pages/Settings';

const MOBILE_NAV = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/discover', label: 'Discover', icon: Compass },
  { to: '/search', label: 'Search', icon: Search },
  { to: '/listen', label: 'Listen', icon: AudioLines },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/create', label: 'Create', icon: Upload },
  { to: '/templates', label: 'Styles', icon: Clapperboard },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];

function Shell() {
  const loc = useLocation();
  const navigate = useNavigate();
  const player = usePlayer();
  const playerRef = useRef(player);
  const immersive = loc.pathname === '/listen';

  useEffect(() => {
    playerRef.current = player;
  }, [player]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (
        target.isContentEditable
        || target.matches('input, textarea, select, button, a, [role="button"], [role="slider"], [role="dialog"]')
      )) return;

      const api = playerRef.current;
      const key = event.key.toLowerCase();
      if (key === '/') {
        event.preventDefault();
        navigate('/search');
      } else if (key === ' ' && api.current) {
        event.preventDefault();
        api.toggle();
      } else if (key === 'arrowleft' && api.current && api.audio.duration) {
        event.preventDefault();
        api.seek(Math.max(0, api.audio.time - 5));
      } else if (key === 'arrowright' && api.current && api.audio.duration) {
        event.preventDefault();
        api.seek(Math.min(api.audio.duration, api.audio.time + 5));
      } else if (key === 'arrowup') {
        event.preventDefault();
        api.updateSettings({ volume: Math.min(1, api.settings.volume + 0.05) });
      } else if (key === 'arrowdown') {
        event.preventDefault();
        api.updateSettings({ volume: Math.max(0, api.settings.volume - 0.05) });
      } else if (key === 'n' && api.current) {
        event.preventDefault();
        api.next();
      } else if (key === 'p' && api.current) {
        event.preventDefault();
        api.prev();
      } else if (key === 's') {
        event.preventDefault();
        api.updateSettings({ shuffle: !api.settings.shuffle });
      } else if (key === 'r') {
        event.preventDefault();
        api.updateSettings({
          repeat: api.settings.repeat === 'off' ? 'all' : api.settings.repeat === 'all' ? 'one' : 'off',
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);

  return (
    <div className="app">
      <Sidebar />
      <div className="app-main">
        <main className={immersive ? 'main-immersive' : 'main'}>
          <AnimatePresence mode="wait">
            <motion.div
              key={loc.pathname}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
            >
              <Routes location={loc}>
                <Route path="/" element={<HomePage />} />
                <Route path="/discover" element={<Discover />} />
                <Route path="/listen" element={<Listen />} />
                <Route path="/create" element={<Create />} />
                <Route path="/library" element={<LibraryPage />} />
                <Route path="/search" element={<SearchPage />} />
                <Route path="/templates" element={<Templates />} />
                <Route path="/artist/:name" element={<ArtistPage />} />
                <Route path="/album/:name" element={<AlbumPage />} />
                <Route path="/playlist/:id" element={<PlaylistPage />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<HomePage />} />
              </Routes>
            </motion.div>
          </AnimatePresence>
        </main>
        <UploadStatusPill />
        <PlayerBar />
      </div>
      <nav className="mobile-nav">
        {MOBILE_NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `mn-link ${isActive ? 'active' : ''}`}>
            <Icon size={19} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'Unexpected rendering error.' };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Songwrap UI error:', error, info.componentStack);
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="auth-screen">
          <div className="auth-card">
            <h2>Something went wrong</h2>
            <p className="auth-hint">{this.state.message}</p>
            <button type="button" className="auth-btn" onClick={() => this.setState({ hasError: false, message: '' })}>
              Reload view
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AuthGate>
        <PlayerProvider>
          <HashRouter>
            <MotionConfig reducedMotion="user">
              <Shell />
            </MotionConfig>
          </HashRouter>
        </PlayerProvider>
      </AuthGate>
    </AppErrorBoundary>
  );
}
