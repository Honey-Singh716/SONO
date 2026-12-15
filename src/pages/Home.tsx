import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight, ChevronLeft, ChevronRight, Compass, Disc3, Heart,
  ListMusic, Music2, MoreHorizontal, Play, Search, UserRound,
} from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { CatalogSkeleton } from '../components/CatalogSkeleton';
import { displayTrackTitle } from '../lib/trackTitle';
import { getTrendingCatalog, toPlayerTrack, formatCatalogDuration, type CatalogPage, type CatalogTrack } from '../lib/catalog';
import type { Playlist, Track } from '../types';

type ArtworkSize = 'tile' | 'card' | 'artist';

export default function Home() {
  const {
    tracks, catalogTracks, current, audio, playQueue, recentIds, playlists, getTrack,
    toggleFavorite, isCatalogFavorite, toggleCatalogFavorite, addToPlaylist,
  } = usePlayer();
  const nav = useNavigate();
  const [catalog, setCatalog] = useState<CatalogPage | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogRequest, setCatalogRequest] = useState(0);
  const [search, setSearch] = useState('');
  const [hour] = useState(() => new Date().getHours());
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  const visibleItems = useMemo(
    () => (catalog?.items ?? []).filter((item) => !item.explicit),
    [catalog],
  );
  const playableItems = useMemo(
    () => visibleItems.filter((item) => item.streamable),
    [visibleItems],
  );
  const recent = useMemo(
    () => recentIds.map(getTrack).filter((track): track is Track => !!track).slice(0, 8),
    [getTrack, recentIds],
  );
  const favorites = useMemo(
    () => [
      ...tracks.filter((track) => track.favorite),
      ...catalogTracks.filter((track) => isCatalogFavorite(track.id)),
    ].filter((track, index, list) => list.findIndex((item) => item.id === track.id) === index),
    [catalogTracks, isCatalogFavorite, tracks],
  );
  const favoriteIds = useMemo(() => new Set(favorites.map((track) => track.id)), [favorites]);
  const uploads = useMemo(
    () => tracks.filter((track) => track.source === 'upload'),
    [tracks],
  );
  const savedAlbums = useMemo(() => {
    const albums = new Map<string, Track[]>();
    for (const track of tracks) {
      if (!track.album?.trim()) continue;
      const group = albums.get(track.album) ?? [];
      group.push(track);
      albums.set(track.album, group);
    }
    return [...albums.entries()].map(([name, albumTracks]) => ({ name, tracks: albumTracks }));
  }, [tracks]);
  const playlistCollections = useMemo(
    () => playlists.map((playlist) => ({
      playlist,
      tracks: playlist.trackIds.map(getTrack).filter((track): track is Track => !!track),
    })),
    [getTrack, playlists],
  );
  const personalizedTracks = useMemo(
    () => favorites.filter((track) => !recentIds.includes(track.id)).slice(0, 8),
    [favorites, recentIds],
  );
  const libraryTracks = useMemo(
    () => tracks
      .filter((track) => !recentIds.includes(track.id) && !favoriteIds.has(track.id))
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
      .slice(0, 8),
    [favoriteIds, recentIds, tracks],
  );
  const hiddenCatalogIds = useMemo(
    () => new Set([...recentIds, ...favoriteIds]),
    [favoriteIds, recentIds],
  );
  const trendingItems = useMemo(
    () => playableItems.filter((item) => !hiddenCatalogIds.has(item.id)).slice(0, 8),
    [hiddenCatalogIds, playableItems],
  );
  const artistCards = useMemo(() => {
    const artists = new Map<string, {
      name: string;
      image: string | null;
      provider: CatalogTrack['provider'];
      providerArtistId: string | null;
      count: number;
    }>();
    for (const item of visibleItems) {
      const name = item.artist.trim();
      if (!name || isMissingArtist(name)) continue;
      const key = `${item.provider}:${item.providerArtistId ?? name.toLowerCase()}`;
      const artist = artists.get(key) ?? {
        name,
        image: item.artistImage,
        provider: item.provider,
        providerArtistId: item.providerArtistId,
        count: 0,
      };
      artist.count += 1;
      if (!artist.image) artist.image = item.artistImage;
      artists.set(key, artist);
    }
    return [...artists.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  }, [visibleItems]);
  const albumCards = useMemo(() => {
    const albums = new Map<string, CatalogTrack>();
    for (const item of visibleItems) {
      if (!item.album?.trim()) continue;
      const key = `${item.provider}:${item.providerAlbumId ?? item.album.toLowerCase()}`;
      if (!albums.has(key)) albums.set(key, item);
    }
    return [...albums.values()].slice(0, 8);
  }, [visibleItems]);
  const trendingIds = useMemo(() => new Set(trendingItems.map((item) => item.id)), [trendingItems]);
  const recentReleases = useMemo(
    () => visibleItems
      .filter((item) => item.releaseDate
        && Number.isFinite(Date.parse(item.releaseDate))
        && !trendingIds.has(item.id)
        && !hiddenCatalogIds.has(item.id))
      .sort((a, b) => Date.parse(b.releaseDate ?? '') - Date.parse(a.releaseDate ?? ''))
      .slice(0, 8),
    [hiddenCatalogIds, trendingIds, visibleItems],
  );
  const genres = useMemo(
    () => [...new Set(visibleItems.flatMap((item) => item.genres).filter(Boolean))].slice(0, 10),
    [visibleItems],
  );
  const moods = useMemo(
    () => [...new Set(visibleItems.flatMap((item) => item.moods).filter(Boolean))].slice(0, 8),
    [visibleItems],
  );

  useEffect(() => {
    const controller = new AbortController();
    getTrendingCatalog(controller.signal)
      .then(setCatalog)
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') return;
        setCatalogError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogLoading(false);
      });
    return () => controller.abort();
  }, [catalogRequest]);

  const playCatalogTrack = (item: CatalogTrack) => {
    const queue = playableItems.map(toPlayerTrack);
    const index = playableItems.findIndex((track) => track.id === item.id);
    if (index >= 0) playQueue(queue, index);
  };
  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = search.trim();
    nav(query ? `/search?q=${encodeURIComponent(query)}` : '/search');
  };
  const quickItems = [
    ...(favorites.length ? [{
      title: 'Liked Songs',
      artwork: favorites.find((track) => track.artwork)?.artwork ?? '',
      playTracks: favorites,
      onOpen: () => nav('/library?view=liked'),
    }] : []),
    ...(recent.length ? [{
      title: 'Recently Played',
      artwork: recent.find((track) => track.artwork)?.artwork ?? '',
      playTracks: recent,
      onOpen: () => nav('/library?view=recent'),
    }] : []),
    ...(savedAlbums.length ? [{
      title: 'Saved Albums',
      artwork: savedAlbums[0].tracks.find((track) => track.artwork)?.artwork ?? '',
      playTracks: savedAlbums[0].tracks,
      onOpen: () => nav('/library?view=albums'),
    }] : []),
    ...(playlists.length ? [{
      title: 'Your Playlists',
      artwork: playlists[0].artwork || playlistCollections[0]?.tracks.find((track) => track.artwork)?.artwork || '',
      playTracks: playlistCollections[0]?.tracks ?? [],
      onOpen: () => nav('/library?view=playlists'),
    }] : []),
    ...(uploads.length ? [{
      title: 'Your Uploads',
      artwork: uploads.find((track) => track.artwork)?.artwork ?? '',
      playTracks: uploads,
      onOpen: () => nav('/library?view=uploads'),
    }] : []),
  ];

  return (
    <div className="page home">
      <header className="home-header">
        <div className="home-navigation" aria-label="Page navigation">
          <button type="button" className="home-nav-button" aria-label="Go back" onClick={() => nav(-1)}>
            <ChevronLeft size={19} />
          </button>
          <button type="button" className="home-nav-button" aria-label="Go forward" onClick={() => nav(1)}>
            <ChevronRight size={19} />
          </button>
        </div>
        <form className="home-search" role="search" onSubmit={submitSearch}>
          <Search size={17} aria-hidden="true" />
          <input
            aria-label="Search music"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="What do you want to play?"
          />
          <button type="submit" aria-label="Submit music search"><ArrowRight size={16} /></button>
        </form>
      </header>

      <header className="home-intro">
        <div>
          <p className="eyebrow">Your listening space</p>
          <h1 className="greeting">{greeting}</h1>
        </div>
        <div className="hero-cta">
          {current ? (
            <button className="primary home-continue" onClick={() => nav('/listen')}>
              <Play size={14} fill="currentColor" /> Continue listening
            </button>
          ) : (
            <Link to="/search" className="primary home-continue"><Search size={14} /> Find music</Link>
          )}
          <Link to="/discover" className="ghost"><Compass size={14} /> Discover</Link>
        </div>
      </header>

      {quickItems.length > 0 && (
        <div className="home-quick-row" aria-label="Quick access">
          {quickItems.map((item) => (
            <QuickAccessTile
              key={item.title}
              title={item.title}
              artwork={item.artwork}
              onOpen={item.onOpen}
              onPlay={item.playTracks.length ? () => playQueue(item.playTracks) : undefined}
            />
          ))}
        </div>
      )}

      {recent.length > 0 && (
        <section className="home-section">
          <SectionHeading title="Recently played" to="/library?view=recent" linkLabel="Show all" />
          <CollectionScroller label="Recently played music">
            {recent.map((track, index) => (
              <HomeMusicCard
                key={track.id}
                track={track}
                playlists={playlists}
                isPlaying={current?.id === track.id && audio.playing}
                favorite={track.source === 'library' ? isCatalogFavorite(track.id) : !!track.favorite}
                onFavorite={() => track.source === 'library' ? toggleCatalogFavorite(track.id) : toggleFavorite(track.id)}
                onAddToPlaylist={(playlistId) => addToPlaylist(playlistId, [track.id])}
                onPlay={() => playQueue(recent, index)}
                artistHref={track.artist && !isMissingArtist(track.artist) ? `/artist/${encodeURIComponent(track.artist)}` : undefined}
                albumHref={track.album ? `/album/${encodeURIComponent(track.album)}` : undefined}
                canPlay
              />
            ))}
          </CollectionScroller>
        </section>
      )}

      <section className="home-section">
        <SectionHeading title="Trending music" to="/discover" linkLabel="Discover" />
        {catalogLoading ? (
          <CatalogSkeleton />
        ) : catalogError ? (
          <div className="home-catalog-message" role="status">
            <span>Trending music is temporarily unavailable.</span>
            <button
              type="button"
              onClick={() => {
                setCatalogError(false);
                setCatalogLoading(true);
                setCatalog(null);
                setCatalogRequest((request) => request + 1);
              }}
            >
              Retry
            </button>
          </div>
        ) : trendingItems.length > 0 ? (
          <CollectionScroller label="Trending music">
            {trendingItems.map((item) => (
              <HomeMusicCard
                key={item.id}
                track={toPlayerTrack(item)}
                playlists={playlists}
                isPlaying={current?.id === item.id && audio.playing}
                favorite={isCatalogFavorite(item.id)}
                onFavorite={() => toggleCatalogFavorite(item.id)}
                onAddToPlaylist={(playlistId) => addToPlaylist(playlistId, [item.id])}
                onPlay={() => playCatalogTrack(item)}
                artistHref={catalogArtistPath(item)}
                albumHref={catalogAlbumPath(item)}
                facts={[formatCatalogDuration(item.duration), item.genres.slice(0, 1).join('')].filter(Boolean).join(' · ')}
                canPlay
              />
            ))}
          </CollectionScroller>
        ) : (
          <p className="home-empty-note">No new playable tracks are available right now.</p>
        )}
      </section>

      {personalizedTracks.length > 0 && (
        <section className="home-section">
          <SectionHeading title="Made for you" to="/library?view=liked" linkLabel="Liked songs" />
          <CollectionScroller label="Music selected from your liked songs">
            {personalizedTracks.map((track, index) => (
              <HomeMusicCard
                key={track.id}
                track={track}
                playlists={playlists}
                isPlaying={current?.id === track.id && audio.playing}
                favorite
                onFavorite={() => track.source === 'library' ? toggleCatalogFavorite(track.id) : toggleFavorite(track.id)}
                onAddToPlaylist={(playlistId) => addToPlaylist(playlistId, [track.id])}
                onPlay={() => playQueue(personalizedTracks, index)}
                artistHref={track.artist && !isMissingArtist(track.artist) ? `/artist/${encodeURIComponent(track.artist)}` : undefined}
                albumHref={track.album ? `/album/${encodeURIComponent(track.album)}` : undefined}
                canPlay
              />
            ))}
          </CollectionScroller>
        </section>
      )}

      {artistCards.length > 0 && (
        <section className="home-section">
          <SectionHeading title="Popular artists" />
          <CollectionScroller label="Popular artists" className="home-artist-collection">
            {artistCards.map((artist) => (
              <button
                key={`${artist.provider}-${artist.providerArtistId ?? artist.name}`}
                type="button"
                className="home-artist-card"
                onClick={() => nav(artist.providerArtistId
                  ? `/artist/${encodeURIComponent(`${artist.provider}:${artist.providerArtistId}`)}`
                  : `/search?q=${encodeURIComponent(artist.name)}`)}
              >
                <HomeArtwork src={artist.image ?? ''} size="artist" shape="circle" fallback="artist" />
                <span className="home-artist-name">{artist.name}</span>
                <span className="home-artist-count">{artist.count} tracks in picks</span>
              </button>
            ))}
          </CollectionScroller>
        </section>
      )}

      {albumCards.length > 0 && (
        <section className="home-section">
          <SectionHeading title="Popular albums" />
          <CollectionScroller label="Popular albums">
            {albumCards.map((item) => (
              <AlbumCard key={`${item.provider}-${item.providerAlbumId ?? item.album}`} item={item} />
            ))}
          </CollectionScroller>
        </section>
      )}

      {recentReleases.length > 0 && (
        <section className="home-section">
          <SectionHeading title="New releases" to="/discover" linkLabel="Discover" />
          <CollectionScroller label="New releases">
            {recentReleases.map((item) => (
              <HomeMusicCard
                key={item.id}
                track={toPlayerTrack(item)}
                playlists={playlists}
                isPlaying={current?.id === item.id && audio.playing}
                favorite={isCatalogFavorite(item.id)}
                onFavorite={() => toggleCatalogFavorite(item.id)}
                onAddToPlaylist={(playlistId) => addToPlaylist(playlistId, [item.id])}
                onPlay={() => playCatalogTrack(item)}
                artistHref={catalogArtistPath(item)}
                albumHref={catalogAlbumPath(item)}
                facts={item.releaseDate ? new Date(item.releaseDate).getFullYear().toString() : ''}
                canPlay={item.streamable}
              />
            ))}
          </CollectionScroller>
        </section>
      )}

      {(genres.length > 0 || moods.length > 0) && (
        <section className="home-section">
          <SectionHeading title="Explore by sound" />
          <div className="home-tag-row">
            {[...new Set([...genres, ...moods])].map((tag) => (
              <button key={tag} type="button" className="chip" onClick={() => nav(`/search?q=${encodeURIComponent(tag)}`)}>
                {tag}
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="home-section">
        <SectionHeading
          title="Your playlists"
          to="/library?view=playlists"
          linkLabel="Create playlist"
        />
        {playlistCollections.length > 0 ? (
          <CollectionScroller label="Your playlists" className="home-playlist-collection">
            {playlistCollections.map(({ playlist, tracks: playlistTracks }) => (
              <PlaylistCard
                key={playlist.id}
                playlist={playlist}
                tracks={playlistTracks}
                onPlay={() => playQueue(playlistTracks)}
              />
            ))}
          </CollectionScroller>
        ) : (
          <p className="home-empty-note">Create a playlist to keep your music together.</p>
        )}
      </section>

      {libraryTracks.length > 0 && (
        <section className="home-section">
          <SectionHeading title="In your library" to="/library" linkLabel="Open library" />
          <CollectionScroller label="Music in your library">
            {libraryTracks.map((track, index) => (
              <HomeMusicCard
                key={track.id}
                track={track}
                playlists={playlists}
                isPlaying={current?.id === track.id && audio.playing}
                favorite={track.source === 'library' ? isCatalogFavorite(track.id) : !!track.favorite}
                onFavorite={() => track.source === 'library' ? toggleCatalogFavorite(track.id) : toggleFavorite(track.id)}
                onAddToPlaylist={(playlistId) => addToPlaylist(playlistId, [track.id])}
                onPlay={() => playQueue(libraryTracks, index)}
                artistHref={track.artist && !isMissingArtist(track.artist) ? `/artist/${encodeURIComponent(track.artist)}` : undefined}
                albumHref={track.album ? `/album/${encodeURIComponent(track.album)}` : undefined}
                canPlay
              />
            ))}
          </CollectionScroller>
        </section>
      )}
    </div>
  );
}

function SectionHeading({
  title,
  to,
  linkLabel,
}: {
  title: string;
  to?: string;
  linkLabel?: string;
}) {
  return (
    <div className="home-section-heading">
      <h2>{title}</h2>
      {to && linkLabel && <Link to={to} className="home-section-link">{linkLabel}<ArrowRight size={14} /></Link>}
    </div>
  );
}

function CollectionScroller({
  label,
  children,
  className = '',
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const update = () => {
      setCanScrollLeft(element.scrollLeft > 8);
      setCanScrollRight(element.scrollLeft + element.clientWidth < element.scrollWidth - 8);
    };
    update();
    element.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(element);
    return () => {
      element.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [children]);

  const scroll = (direction: -1 | 1) => {
    const element = viewport.current;
    if (!element) return;
    element.scrollBy({ left: direction * Math.max(element.clientWidth * 0.8, 240), behavior: 'smooth' });
  };

  return (
    <div className={`home-collection-wrap ${className}`}>
      {canScrollLeft && (
        <button type="button" className="home-scroll-arrow left" aria-label={`Scroll ${label} left`} onClick={() => scroll(-1)}>
          <ChevronLeft size={19} />
        </button>
      )}
      <div ref={viewport} className="home-collection" role="region" aria-label={label} tabIndex={0}>
        {children}
      </div>
      {canScrollRight && (
        <button type="button" className="home-scroll-arrow right" aria-label={`Scroll ${label} right`} onClick={() => scroll(1)}>
          <ChevronRight size={19} />
        </button>
      )}
    </div>
  );
}

function HomeArtwork({
  src,
  size,
  shape = 'square',
  fallback = 'music',
}: {
  src: string;
  size: ArtworkSize;
  shape?: 'square' | 'circle';
  fallback?: 'music' | 'album' | 'artist';
}) {
  const [failedSrc, setFailedSrc] = useState('');
  const Icon = fallback === 'album' ? Disc3 : fallback === 'artist' ? UserRound : Music2;
  return (
    <span className={`home-art home-art-${size}${shape === 'circle' ? ' circle' : ''}`}>
      {src && failedSrc !== src
        ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailedSrc(src)} />
        : <span className="home-art-fallback"><Icon size={size === 'artist' ? 26 : 22} strokeWidth={1.6} /></span>}
    </span>
  );
}

function QuickAccessTile({
  title,
  artwork,
  onOpen,
  onPlay,
}: {
  title: string;
  artwork: string;
  onOpen: () => void;
  onPlay?: () => void;
}) {
  return (
    <div className="home-quick-tile">
      <button type="button" className="home-quick-open" onClick={onOpen}>
        <HomeArtwork src={artwork} size="tile" />
        <span className="home-quick-title">{title}</span>
      </button>
      {onPlay && (
        <button type="button" className="home-quick-play" aria-label={`Play ${title}`} onClick={onPlay}>
          <Play size={16} fill="currentColor" />
        </button>
      )}
    </div>
  );
}

function HomeMusicCard({
  track,
  playlists,
  isPlaying,
  favorite,
  onFavorite,
  onAddToPlaylist,
  onPlay,
  artistHref,
  albumHref,
  facts,
  canPlay,
}: {
  track: Track;
  playlists: Playlist[];
  isPlaying: boolean;
  favorite: boolean;
  onFavorite: () => void;
  onAddToPlaylist: (playlistId: string) => void;
  onPlay: () => void;
  artistHref?: string;
  albumHref?: string;
  facts?: string;
  canPlay: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const title = cleanHomeTitle(track.title);
  const artist = displayArtist(track.artist);
  return (
    <article className={`home-music-card${isPlaying ? ' is-playing' : ''}`}>
      <div className="home-card-visual">
        <button
          type="button"
          className="home-card-cover"
          disabled={!canPlay}
          aria-label={canPlay ? `Play ${title}` : `${title} is not playable`}
          onClick={onPlay}
        >
          <HomeArtwork src={track.artwork ?? ''} size="card" />
          {canPlay && <span className="home-card-play"><Play size={17} fill="currentColor" /></span>}
        </button>
        <div className="home-card-actions">
          <button
            type="button"
            className={`home-card-action${favorite ? ' on' : ''}`}
            aria-label={favorite ? `Remove ${title} from liked songs` : `Like ${title}`}
            aria-pressed={favorite}
            onClick={onFavorite}
          >
            <Heart size={16} fill={favorite ? 'currentColor' : 'none'} />
          </button>
          <button
            type="button"
            className="home-card-action"
            aria-label={`More options for ${title}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MoreHorizontal size={17} />
          </button>
        </div>
        {menuOpen && (
          <div
            className="home-card-menu"
            role="menu"
            aria-label={`Options for ${title}`}
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) setMenuOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setMenuOpen(false);
            }}
          >
            {playlists.length > 0 && (
              <>
                <span className="home-card-menu-label">Add to playlist</span>
                {playlists.map((playlist) => (
                  <button
                    key={playlist.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onAddToPlaylist(playlist.id);
                      setMenuOpen(false);
                    }}
                  >
                    <ListMusic size={14} /> {playlist.name}
                  </button>
                ))}
              </>
            )}
            {artistHref && <Link role="menuitem" to={artistHref} onClick={() => setMenuOpen(false)}>Artist details</Link>}
            {albumHref && <Link role="menuitem" to={albumHref} onClick={() => setMenuOpen(false)}>Album details</Link>}
          </div>
        )}
        {isPlaying && <span className="home-card-playing">Now playing</span>}
      </div>
      <div className="home-card-copy">
        <button type="button" className="home-card-title" title={title} disabled={!canPlay} onClick={onPlay}>{title}</button>
        {artistHref
          ? <Link className="home-card-artist" to={artistHref}>{artist}</Link>
          : <span className="home-card-artist">{artist}</span>}
        {facts && <span className="home-card-facts">{facts}</span>}
      </div>
    </article>
  );
}

function AlbumCard({ item }: { item: CatalogTrack }) {
  const href = catalogAlbumPath(item);
  const title = item.album?.trim() || 'Album';
  const releaseYear = item.releaseDate && Number.isFinite(Date.parse(item.releaseDate))
    ? new Date(item.releaseDate).getFullYear().toString()
    : '';
  return (
    <Link to={href} className="home-album-card">
      <HomeArtwork src={item.artwork ?? ''} size="card" fallback="album" />
      <span className="home-album-title" title={title}>{title}</span>
      <span className="home-album-artist">{displayArtist(item.artist)}</span>
      {releaseYear && <span className="home-album-year">{releaseYear}</span>}
    </Link>
  );
}

function PlaylistCard({
  playlist,
  tracks,
  onPlay,
}: {
  playlist: Playlist;
  tracks: Track[];
  onPlay: () => void;
}) {
  const artwork = playlist.artwork || tracks.find((track) => track.artwork)?.artwork || '';
  return (
    <article className="home-playlist-card">
      <Link to={`/playlist/${playlist.id}`} className="home-playlist-open">
        <HomeArtwork src={artwork} size="card" fallback="album" />
        <span className="home-playlist-title" title={playlist.name}>{playlist.name}</span>
        <span className="home-playlist-description">{playlist.description?.trim() || `${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'}`}</span>
      </Link>
      <button
        type="button"
        className="home-playlist-play"
        disabled={!tracks.length}
        aria-label={`Play ${playlist.name}`}
        onClick={onPlay}
      >
        <Play size={16} fill="currentColor" />
      </button>
    </article>
  );
}

function catalogArtistPath(item: CatalogTrack): string | undefined {
  const name = item.artist.trim();
  if (!name || isMissingArtist(name)) return undefined;
  return item.providerArtistId
    ? `/artist/${encodeURIComponent(`${item.provider}:${item.providerArtistId}`)}`
    : `/search?q=${encodeURIComponent(name)}`;
}

function catalogAlbumPath(item: CatalogTrack): string {
  if (item.providerAlbumId) {
    return `/album/${encodeURIComponent(`${item.provider}:${item.providerAlbumId}`)}`;
  }
  return item.album ? `/search?q=${encodeURIComponent(item.album)}` : '/discover';
}

function cleanHomeTitle(title: string): string {
  const cleanSuffix = title.replace(/\s*\((?:mp3|wav|ogg|m4a|flac|aac)(?:\.[a-z0-9_-]+)*\)\s*$/i, '');
  return displayTrackTitle(cleanSuffix);
}

function displayArtist(artist: string): string {
  return isMissingArtist(artist) ? 'Artist not available' : artist.trim();
}

function isMissingArtist(artist: string): boolean {
  return !artist.trim() || /^(?:unknown(?: artist)?|artist unknown|n\/a|not available)$/i.test(artist.trim());
}
