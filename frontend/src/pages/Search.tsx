import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search as SearchIcon, Play, Music2, ListMusic, ListPlus, User, Disc3, Heart, X } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { CatalogSkeleton } from '../components/CatalogSkeleton';
import { LiveEqualizer } from '../components/MotionEffects';
import { displayTrackTitle } from '../lib/trackTitle';
import { formatCatalogDuration, searchCatalog, toPlayerTrack, type CatalogPage, type CatalogTrack } from '../lib/catalog';
import type { Track } from '../types';
import { safeExternalHref } from '../services/apiClient';
import { scopedKey } from '../lib/storage';

type SearchFilter = 'all' | 'songs' | 'artists' | 'albums' | 'playlists';
const SEARCH_FILTERS: SearchFilter[] = ['all', 'songs', 'artists', 'albums', 'playlists'];
const SEARCH_CATEGORIES = ['Pop', 'Rock', 'Hip-Hop', 'Indie', 'Electronic', 'Jazz', 'Chill', 'Workout'];

export default function Search() {
  const [searchParams] = useSearchParams();
  const initialQuery = searchParams.get('q') ?? '';
  return <SearchPage key={initialQuery} initialQuery={initialQuery} />;
}

function SearchPage({ initialQuery }: { initialQuery: string }) {
  const { tracks, playlists, current, audio, getTrack, playTrack, playQueue, playNextTrack, toggleFavorite, isCatalogFavorite, toggleCatalogFavorite } = usePlayer();
  const nav = useNavigate();
  const [q, setQ] = useState(initialQuery);
  const [filter, setFilter] = useState<SearchFilter>('all');
  const [recentSearches, setRecentSearches] = useState<string[]>(readRecentSearches);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState('');
  const [catalogState, setCatalogState] = useState<{
    query: string;
    result?: CatalogPage;
    error?: string;
    loading: boolean;
  }>({ query: '', loading: false });

  const query = q.trim().toLowerCase();
  const catalog = catalogState.query === query ? catalogState.result ?? null : null;
  const catalogError = catalogState.query === query ? catalogState.error ?? '' : '';
  const catalogLoading = query.length >= 2
    && (catalogState.query !== query || catalogState.loading);

  useEffect(() => {
    if (query.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setCatalogState({ query, loading: true });
      searchCatalog(query, controller.signal)
        .then((result) => setCatalogState({ query, result, loading: false }))
        .catch((error: unknown) => {
          if (error instanceof Error && error.name === 'AbortError') return;
          setCatalogState({
            query,
            error: error instanceof Error ? error.message : 'Catalog search failed.',
            loading: false,
          });
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const loadMore = async () => {
    if (!catalog || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError('');
    try {
      const next = await searchCatalog(query, undefined, catalog.items.length, catalog.limit);
      setCatalogState((previous) => {
        if (previous.query !== query || !previous.result) return previous;
        const seen = new Set(previous.result.items.map((item) => item.id));
        const appended = next.items.filter((item) => !seen.has(item.id));
        return {
          ...previous,
          result: {
            ...next,
            offset: previous.result.offset,
            items: [...previous.result.items, ...appended],
          },
        };
      });
    } catch (error) {
      setLoadMoreError(error instanceof Error ? error.message : 'Unable to load more music.');
    } finally {
      setLoadingMore(false);
    }
  };

  const artists = useMemo(
    () => [...new Set(tracks.map((t) => t.artist).filter(Boolean))].sort(),
    [tracks],
  );
  const albums = useMemo(
    () => [...new Set(tracks.map((t) => t.album).filter(Boolean) as string[])].sort(),
    [tracks],
  );

  const songHits = useMemo(() => {
    if (!query) return [];
    return tracks.filter((t) =>
      [t.title, t.artist, t.album ?? ''].some((s) => s.toLowerCase().includes(query)),
    );
  }, [tracks, query]);

  const artistHits = query ? artists.filter((a) => a.toLowerCase().includes(query)) : [];
  const albumHits = query ? albums.filter((a) => a.toLowerCase().includes(query)) : [];
  const playlistHits = query
    ? playlists.filter((p) => p.name.toLowerCase().includes(query))
    : [];
  const visibleCatalogItems = useMemo(() => (catalog?.items ?? [])
    .filter((item) => !item.explicit)
    .filter((item) => query !== 'english' || item.language === 'en'), [catalog, query]);
  const playableCatalogItems = useMemo(() => visibleCatalogItems.filter((item) => item.streamable), [visibleCatalogItems]);
  const catalogTracks = useMemo(() => playableCatalogItems.map(toPlayerTrack), [playableCatalogItems]);
  const catalogArtists = uniqueCatalogEntities(visibleCatalogItems, 'artist');
  const catalogAlbums = uniqueCatalogEntities(visibleCatalogItems, 'album');
  const suggestions = useMemo(() => {
    if (!query) return [];
    const values = [
      ...tracks.filter((track) => track.title.toLowerCase().includes(query)).slice(0, 3).map((track) => track.title),
      ...artists.filter((artist) => artist.toLowerCase().includes(query)).slice(0, 2),
      ...albums.filter((album) => album.toLowerCase().includes(query)).slice(0, 2),
      ...playlists.filter((playlist) => playlist.name.toLowerCase().includes(query)).slice(0, 2).map((playlist) => playlist.name),
    ];
    return [...new Set(values)].slice(0, 6);
  }, [albums, artists, playlists, query, tracks]);

  const pick = (kind: 'artist' | 'album', value: string) => {
    nav(`/${kind}/${encodeURIComponent(value)}`);
  };
  const saveSearch = (searchTerm = q) => {
    const value = searchTerm.trim();
    if (!value) return;
    const next = [value, ...recentSearches.filter((item) => item.toLowerCase() !== value.toLowerCase())].slice(0, 8);
    setRecentSearches(next);
    try { localStorage.setItem(scopedKey('sw:searches'), JSON.stringify(next)); } catch { /* storage is optional */ }
  };
  const hasResults = !!(
    (filter === 'all' || filter === 'songs') && (songHits.length || visibleCatalogItems.length)
    || (filter === 'all' || filter === 'artists') && (artistHits.length || catalogArtists.length)
    || (filter === 'all' || filter === 'albums') && (albumHits.length || catalogAlbums.length)
    || (filter === 'all' || filter === 'playlists') && playlistHits.length
  );

  const SongRow = ({ t }: { t: Track }) => {
    const playing = current?.id === t.id && audio.playing;
    const title = displayTrackTitle(t.title);
    return (
      <div className={`lib-card${playing ? ' is-playing' : ''}`}>
        <button className="lib-art" onClick={() => playTrack(t, songHits)}>
          {t.artwork ? <img src={t.artwork} alt="" /> : <Music2 size={22} />}
          {playing && <span className="tc-playing-eq"><LiveEqualizer playing size="sm" /></span>}
          <span className="tc-play"><Play size={16} fill="currentColor" /></span>
        </button>
        <div className="lib-meta">
          <div className="catalog-search-title">
            <div className="lib-title" title={title}>{title}</div>
            <div className="catalog-row-actions">
              <button
                className="catalog-favorite-inline"
                aria-label={`Play ${title} next`}
                title="Play next"
                onClick={() => playNextTrack(t)}
              >
                <ListPlus size={14} />
              </button>
              <button
                className={`catalog-favorite-inline${t.favorite ? ' on' : ''}`}
                aria-label={t.favorite ? `Remove ${title} from favorites` : `Add ${title} to favorites`}
                aria-pressed={!!t.favorite}
                onClick={() => toggleFavorite(t.id)}
              >
                <Heart size={15} fill={t.favorite ? 'currentColor' : 'none'} />
              </button>
            </div>
          </div>
          <div className="lib-artist">{t.artist}{t.album ? ` · ${t.album}` : ''}</div>
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <h1 className="page-title">Search</h1>
      <div className="search-box">
        <SearchIcon size={16} />
        <input
          autoFocus
          placeholder="Songs, artists, albums, playlists…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') saveSearch(); }}
        />
        {q && (
          <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQ('')}>
            <X size={15} />
          </button>
        )}
      </div>

      {!query && (
        <>
          {recentSearches.length > 0 && (
            <section className="srch-sec">
              <h3>Recent searches</h3>
              <div className="catalog-chip-row">
                {recentSearches.map((item) => (
                  <button key={item} className="chip" onClick={() => setQ(item)}>{item}</button>
                ))}
              </div>
            </section>
          )}
          <section className="srch-sec">
            <h3>Browse music</h3>
            <div className="catalog-chip-row">
              {SEARCH_CATEGORIES.map((item) => (
                <button key={item} className="chip" onClick={() => setQ(item)}>{item}</button>
              ))}
            </div>
          </section>
        </>
      )}

      {query && (
        <div className="tabs search-filters" role="tablist" aria-label="Search result type">
          {SEARCH_FILTERS.map((item) => (
            <button
              key={item}
              role="tab"
              aria-selected={filter === item}
              className={filter === item ? 'on' : ''}
              onClick={() => setFilter(item)}
            >
              {item === 'all' ? 'All' : item[0].toUpperCase() + item.slice(1)}
            </button>
          ))}
        </div>
      )}

      {query && suggestions.length > 0 && (
        <section className="srch-sec search-suggestions">
          <h3>Suggestions</h3>
          <div className="catalog-chip-row">
            {suggestions.map((item) => (
              <button key={item} className="chip" onClick={() => { setQ(item); saveSearch(item); }}>{item}</button>
            ))}
          </div>
        </section>
      )}

      {(filter === 'all' || filter === 'artists') && artistHits.length > 0 && (
        <section className="srch-sec">
          <h3>Artists</h3>
          <div className="chip-row">
            {artistHits.map((a) => (
              <button key={a} className="chip" onClick={() => pick('artist', a)}>
                <User size={12} /> {a}
              </button>
            ))}
          </div>
        </section>
      )}
      {(filter === 'all' || filter === 'artists') && catalogArtists.length > 0 && (
        <section className="srch-sec">
          <h3>More artists</h3>
          <div className="chip-row">
            {catalogArtists.map((artist) => (
              <button key={artist.id} className="chip" onClick={() => pick('artist', artist.id)}>
                <User size={12} /> {artist.name}
              </button>
            ))}
          </div>
        </section>
      )}

      {(filter === 'all' || filter === 'albums') && albumHits.length > 0 && (
        <section className="srch-sec">
          <h3>Albums</h3>
          <div className="chip-row">
            {albumHits.map((a) => (
              <button key={a} className="chip" onClick={() => pick('album', a)}>
                <Disc3 size={12} /> {a}
              </button>
            ))}
          </div>
        </section>
      )}
      {(filter === 'all' || filter === 'albums') && catalogAlbums.length > 0 && (
        <section className="srch-sec">
          <h3>More albums</h3>
          <div className="chip-row">
            {catalogAlbums.map((album) => (
              <button key={album.id} className="chip" onClick={() => pick('album', album.id)}>
                <Disc3 size={12} /> {album.name}
              </button>
            ))}
          </div>
        </section>
      )}

      {(filter === 'all' || filter === 'playlists') && playlistHits.length > 0 && (
        <section className="srch-sec">
          <h3>Playlists</h3>
          <div className="pl-wrap">
            {playlistHits.map((p) => {
              const pts = p.trackIds.map(getTrack).filter(Boolean) as Track[];
              return (
                <div className="pl-card" key={p.id}>
                  <ListMusic size={20} />
                  <div className="pl-info">
                    <div className="lib-title">{p.name}</div>
                    <div className="lib-artist">{pts.length} {pts.length === 1 ? 'song' : 'songs'}</div>
                  </div>
                  <button className="ghost" disabled={!pts.length} onClick={() => playQueue(pts)}>
                    <Play size={14} fill="currentColor" /> Play
                  </button>
                  <button className="ghost" onClick={() => nav(`/playlist/${p.id}`)}>Open</button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {(filter === 'all' || filter === 'songs') && songHits.length > 0 && (
        <section className="srch-sec">
          <h3>Songs</h3>
          <div className="lib-grid">
            {songHits.map((t) => <SongRow key={t.id} t={t} />)}
          </div>
        </section>
      )}

      {catalogLoading && <CatalogSkeleton count={4} />}
      {catalogError && <p className="dim" role="status">Online search is temporarily unavailable. Showing matching music from your library.</p>}
      {(filter === 'all' || filter === 'songs') && visibleCatalogItems.length ? (
        <section className="srch-sec">
          <h3>Online catalog</h3>
          <div className="lib-grid">
            {visibleCatalogItems.map((item) => (
              <CatalogSongRow
                key={item.id}
                item={item}
                playing={current?.id === item.id && audio.playing}
                favorite={isCatalogFavorite(item.id)}
                onFavorite={() => toggleCatalogFavorite(item.id)}
                onPlayNext={() => playNextTrack(toPlayerTrack(item))}
                onPlay={() => {
                  const playableIndex = playableCatalogItems.findIndex((track) => track.id === item.id);
                  if (playableIndex >= 0) playQueue(catalogTracks, playableIndex);
                }}
              />
            ))}
          </div>
          {catalog?.hasMore && (
            <button className="ghost catalog-load-more" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? 'Loading more…' : 'Load more songs'}
            </button>
          )}
        </section>
      ) : null}
      {loadMoreError && <p className="dim" role="status">{loadMoreError}</p>}
      {catalog && Object.values(catalog.providers).every((state) => state === 'unavailable') && (
        <p className="dim">No online music providers are configured on the local API.</p>
      )}

      {query && !hasResults && !catalogLoading && !catalogError && (
        <p className="dim">No results for “{q}”.</p>
      )}
    </div>
  );
}

function CatalogSongRow({
  item,
  playing,
  favorite,
  onFavorite,
  onPlayNext,
  onPlay,
}: {
  item: CatalogTrack;
  playing: boolean;
  favorite: boolean;
  onFavorite: () => void;
  onPlayNext: () => void;
  onPlay: () => void;
}) {
  const canPlay = item.streamable && !item.explicit;
  const title = displayTrackTitle(item.title);
  const facts = [formatCatalogDuration(item.duration), ...item.genres.slice(0, 2)].filter(Boolean);
  return (
    <div className={`lib-card${playing ? ' is-playing' : ''}`}>
      <button className="lib-art" onClick={onPlay} disabled={!canPlay} title={canPlay ? 'Play' : 'Not streamable'}>
        {item.artwork ? <img src={item.artwork} alt="" /> : <Music2 size={22} />}
        {playing && <span className="tc-playing-eq"><LiveEqualizer playing size="sm" /></span>}
        {canPlay && <span className="tc-play"><Play size={16} fill="currentColor" /></span>}
      </button>
      <div className="lib-meta">
        <div className="catalog-search-title">
          <div className="lib-title" title={title}>{title}</div>
          <div className="catalog-row-actions">
            {canPlay && (
              <button
                className="catalog-favorite-inline"
                aria-label={`Play ${title} next`}
                title="Play next"
                onClick={onPlayNext}
              >
                <ListPlus size={14} />
              </button>
            )}
            <button
              className={`catalog-favorite-inline${favorite ? ' on' : ''}`}
              aria-label={favorite ? `Remove ${title} from favorites` : `Add ${title} to favorites`}
              aria-pressed={favorite}
              onClick={onFavorite}
            >
              <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
            </button>
          </div>
        </div>
        <div className="catalog-search-artist">
          {item.artistImage && <img src={item.artistImage} alt="" loading="lazy" />}
          <span className="lib-artist">{item.artist}</span>
        </div>
        <div className="lib-artist">{[item.album, item.provider, ...facts, item.language ? 'English' : 'Language unverified'].filter(Boolean).join(' · ')}</div>
        {!canPlay && <div className="catalog-card-status">Not streamable</div>}
        {safeExternalHref(item.sourceUrl) && <a className="dim" href={safeExternalHref(item.sourceUrl)} target="_blank" rel="noopener noreferrer">Source</a>}
        {safeExternalHref(item.licenseUrl) && (
          <a className="dim" href={safeExternalHref(item.licenseUrl)} target="_blank" rel="noopener noreferrer">License terms</a>
        )}
      </div>
    </div>
  );
}

function uniqueCatalogEntities(items: CatalogTrack[], kind: 'artist' | 'album') {
  const found = new Map<string, { id: string; name: string }>();
  for (const item of items) {
    const providerId = kind === 'artist' ? item.providerArtistId : item.providerAlbumId;
    const name = kind === 'artist' ? item.artist : item.album;
    if (!providerId || !name) continue;
    const id = `${item.provider}:${providerId}`;
    if (!found.has(id)) found.set(id, { id, name });
  }

  return [...found.values()];
}

function readRecentSearches(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(scopedKey('sw:searches')) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}
