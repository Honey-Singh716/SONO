import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Heart, ListPlus, Music2, Play } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { CatalogSkeleton } from '../components/CatalogSkeleton';
import { LiveEqualizer } from '../components/MotionEffects';
import { displayTrackTitle } from '../lib/trackTitle';
import {
  formatCatalogDuration,
  getTrendingCatalog,
  toPlayerTrack,
  type CatalogPage,
  type CatalogTrack,
} from '../lib/catalog';

export default function Discover() {
  const { current, audio, playQueue, playNextTrack, isCatalogFavorite, toggleCatalogFavorite } = usePlayer();
  const navigate = useNavigate();
  const [catalog, setCatalog] = useState<CatalogPage | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const items = useMemo(() => (catalog?.items ?? []).filter((item) => !item.explicit), [catalog]);
  const playable = useMemo(() => items.filter((item) => item.streamable), [items]);
  const playerTracks = useMemo(() => playable.map(toPlayerTrack), [playable]);
  const genres = useMemo(
    () => [...new Set(items.flatMap((item) => item.genres))],
    [items],
  );
  const moods = useMemo(
    () => [...new Set(items.flatMap((item) => item.moods))],
    [items],
  );
  const artists = useMemo(() => {
    const found = new Map<string, CatalogTrack>();
    for (const item of items) {
      const key = `${item.provider}:${item.providerArtistId ?? item.artist.toLowerCase()}`;
      if (!found.has(key)) found.set(key, item);
    }
    return [...found.values()].slice(0, 8);
  }, [items]);
  const albums = useMemo(() => {
    const found = new Map<string, CatalogTrack>();
    for (const item of items) {
      if (!item.album) continue;
      const key = `${item.provider}:${item.providerAlbumId ?? item.album.toLowerCase()}`;
      if (!found.has(key)) found.set(key, item);
    }
    return [...found.values()].slice(0, 8);
  }, [items]);

  useEffect(() => {
    const controller = new AbortController();
    getTrendingCatalog(controller.signal)
      .then(setCatalog)
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') return;
        setCatalogError(error instanceof Error ? error.message : 'Unable to load online music.');
      });
    return () => controller.abort();
  }, []);

  const play = (item: CatalogTrack) => {
    const index = playable.findIndex((track) => track.id === item.id);
    if (index >= 0) playQueue(playerTracks, index);
  };
  const playNextItem = (item: CatalogTrack) => {
    if (!item.streamable || item.explicit) return;
    playNextTrack(toPlayerTrack(item));
  };
  const openArtist = (item: CatalogTrack) => {
    if (item.providerArtistId) {
      navigate(`/artist/${encodeURIComponent(`${item.provider}:${item.providerArtistId}`)}`);
    } else {
      navigate(`/search?q=${encodeURIComponent(item.artist)}`);
    }
  };
  const openAlbum = (item: CatalogTrack) => {
    if (item.providerAlbumId) {
      navigate(`/album/${encodeURIComponent(`${item.provider}:${item.providerAlbumId}`)}`);
    } else {
      navigate(`/search?q=${encodeURIComponent(item.album ?? item.artist)}`);
    }
  };
  const loadMore = async () => {
    if (!catalog || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await getTrendingCatalog(undefined, catalog.items.length, catalog.limit);
      setCatalog((previous) => {
        if (!previous) return previous;
        const seen = new Set(previous.items.map((item) => item.id));
        const appended = next.items.filter((item) => !seen.has(item.id));
        return { ...next, offset: previous.offset, items: [...previous.items, ...appended] };
      });
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : 'Unable to load more music.');
    } finally {
      setLoadingMore(false);
    }
  };

  const featured = items.slice(0, 4);
  const featuredIds = new Set(featured.map((item) => item.id));
  const trending = items.filter((item) => !featuredIds.has(item.id)).slice(0, 8);
  const usedIds = new Set([...featured, ...trending].map((item) => item.id));
  const newReleases = items
    .filter((item) => !usedIds.has(item.id) && item.releaseDate && Number.isFinite(Date.parse(item.releaseDate)))
    .sort((a, b) => Date.parse(b.releaseDate ?? '') - Date.parse(a.releaseDate ?? ''))
    .slice(0, 8);

  return (
    <div className="page">
      <h1 className="page-title">Discover music</h1>
      <p className="page-sub">Explore tracks from the available music catalog.</p>

      {catalog === null && !catalogError && <CatalogSkeleton />}
      {catalogError && <p className="dim" role="status">Online catalog unavailable. Your uploaded music remains in Library.</p>}

      {featured.length > 0 && (
        <section className="srch-sec">
          <div className="section-head"><h2>Featured music</h2></div>
          <div className="track-row">
            {featured.map((item) => (
              <DiscoverTrack
                key={item.id}
                item={item}
                playing={current?.id === item.id && audio.playing}
                favorite={isCatalogFavorite(item.id)}
                onPlay={() => play(item)}
                onPlayNext={() => playNextItem(item)}
                onFavorite={() => toggleCatalogFavorite(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {trending.length > 0 && (
        <section className="srch-sec">
          <div className="section-head"><h2>Trending now</h2></div>
          <div className="track-row">
            {trending.map((item) => (
              <DiscoverTrack
                key={item.id}
                item={item}
                playing={current?.id === item.id && audio.playing}
                favorite={isCatalogFavorite(item.id)}
                onPlay={() => play(item)}
                onPlayNext={() => playNextItem(item)}
                onFavorite={() => toggleCatalogFavorite(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {newReleases.length > 0 && (
        <section className="srch-sec">
          <div className="section-head"><h2>New releases</h2></div>
          <div className="track-row">
            {newReleases.map((item) => (
              <DiscoverTrack
                key={item.id}
                item={item}
                playing={current?.id === item.id && audio.playing}
                favorite={isCatalogFavorite(item.id)}
                onPlay={() => play(item)}
                onPlayNext={() => playNextItem(item)}
                onFavorite={() => toggleCatalogFavorite(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {artists.length > 0 && (
        <section className="srch-sec">
          <div className="section-head"><h2>Artists to explore</h2></div>
          <div className="catalog-artist-row">
            {artists.map((item) => (
              <button key={`${item.provider}-${item.id}`} className="catalog-artist-card" onClick={() => openArtist(item)}>
                {item.artistImage
                  ? <img src={item.artistImage} alt="" loading="lazy" />
                  : <span className="catalog-artist-placeholder"><Music2 size={20} /></span>}
                <span>{item.artist}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {albums.length > 0 && (
        <section className="srch-sec">
          <div className="section-head"><h2>Albums in the catalog</h2></div>
          <div className="track-row">
            {albums.map((item) => (
              <button key={`${item.provider}-${item.providerAlbumId ?? item.album}`} className="track-card" onClick={() => openAlbum(item)}>
                <div className="tc-art">
                  {item.artwork ? <img src={item.artwork} alt="" loading="lazy" /> : <Music2 size={22} />}
                </div>
                <div className="tc-title">{item.album}</div>
                <div className="tc-artist">{item.artist}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="srch-sec">
        <div className="section-head"><h2>Browse by genre</h2></div>
        <div className="catalog-chip-row">
          {[...new Set([...GENRE_SEARCHES, ...genres])].map((genre) => (
            <button key={genre} className="chip" onClick={() => navigate(`/search?q=${encodeURIComponent(genre)}`)}>{genre}</button>
          ))}
        </div>
      </section>

      <section className="srch-sec">
        <div className="section-head"><h2>Browse by mood</h2></div>
        <div className="catalog-chip-row">
          {[...new Set([...MOOD_SEARCHES, ...moods])].map((mood) => (
            <button key={mood} className="chip" onClick={() => navigate(`/search?q=${encodeURIComponent(mood)}`)}>{mood}</button>
          ))}
        </div>
      </section>

      {items.length > 0 && items.some((item) => item.language === 'en') && (
        <section className="srch-sec">
          <div className="section-head"><h2>Browse by language</h2></div>
          <div className="catalog-chip-row">
            <button className="chip" onClick={() => navigate('/search?q=English')}>English · verified</button>
          </div>
        </section>
      )}

      {catalog?.hasMore && (
        <button className="ghost catalog-load-more" onClick={() => void loadMore()} disabled={loadingMore}>
          {loadingMore ? 'Loading more…' : 'Load more songs'}
        </button>
      )}
      {catalog && !items.length && !catalogError && <p className="dim">No eligible music was returned. Try Search or play music from your library.</p>}
    </div>
  );
}

function DiscoverTrack({
  item,
  playing,
  favorite,
  onPlay,
  onPlayNext,
  onFavorite,
}: {
  item: CatalogTrack;
  playing: boolean;
  favorite: boolean;
  onPlay: () => void;
  onPlayNext: () => void;
  onFavorite: () => void;
}) {
  const canPlay = item.streamable && !item.explicit;
  const title = displayTrackTitle(item.title);
  return (
    <div className={`catalog-home-card${playing ? ' is-playing' : ''}`}>
      <button className="track-card" disabled={!canPlay} title={canPlay ? `Play ${title}` : 'Not streamable'} onClick={onPlay}>
        <div className="tc-art">
          {item.artwork ? <img src={item.artwork} alt="" loading="lazy" /> : <Music2 size={22} />}
          {playing && (
            <span className="tc-playing-eq"><LiveEqualizer playing size="sm" /></span>
          )}
          {canPlay && <span className="tc-play"><Play size={16} fill="currentColor" /></span>}
        </div>
        <div className="tc-title" title={title}>{title}</div>
        <div className="tc-artist">{item.artist}</div>
        <div className="catalog-card-facts">{[formatCatalogDuration(item.duration), ...item.genres.slice(0, 2)].filter(Boolean).join(' · ')}</div>
      </button>
      {canPlay && (
        <button
          className="catalog-playnext"
          aria-label={`Play ${title} next`}
          title="Play next"
          onClick={onPlayNext}
        >
          <ListPlus size={14} />
        </button>
      )}
      <button
        className={`catalog-favorite${favorite ? ' on' : ''}`}
        aria-label={favorite ? `Remove ${title} from favorites` : `Add ${title} to favorites`}
        aria-pressed={favorite}
        onClick={onFavorite}
      >
        <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
}

const GENRE_SEARCHES = ['Pop', 'Rock', 'Hip-Hop', 'Indie', 'Classical', 'Electronic', 'Bollywood', 'Punjabi', 'Lo-fi'];
const MOOD_SEARCHES = ['Happy', 'Chill', 'Sad', 'Focus', 'Workout', 'Party', 'Late Night', 'Road Trip', 'Nostalgia'];
