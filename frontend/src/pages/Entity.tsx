import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Disc3, Heart, ListPlus, Music2, Play, User } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { LiveEqualizer } from '../components/MotionEffects';
import { displayTrackTitle } from '../lib/trackTitle';
import { formatCatalogDuration, getCatalogEntity, getCatalogEntityTracks, toPlayerTrack, type CatalogEntity, type CatalogTrack } from '../lib/catalog';
import type { Track } from '../types';

const EMPTY_CATALOG_TRACKS: CatalogTrack[] = [];

function Row({
  t,
  onPlay,
  onPlayNext,
  onFavorite,
  playing,
  favorite,
  disabled = false,
}: {
  t: Track;
  onPlay: () => void;
  onPlayNext: () => void;
  onFavorite: () => void;
  playing: boolean;
  favorite: boolean;
  disabled?: boolean;
}) {
  const title = displayTrackTitle(t.title);
  return (
    <div className={`lib-card${playing ? ' is-playing' : ''}`}>
      <button className="lib-art" onClick={onPlay} disabled={disabled}>
        {t.artwork ? <img src={t.artwork} alt="" /> : <Music2 size={22} />}
        {playing && <span className="tc-playing-eq"><LiveEqualizer playing size="sm" /></span>}
        <span className="tc-play"><Play size={16} fill="currentColor" /></span>
      </button>
      <div className="lib-meta">
        <div className="catalog-search-title">
          <div className="lib-title" title={title}>{title}</div>
          <div className="catalog-row-actions">
            {!disabled && (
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
        <div className="lib-artist">{t.artist}{t.album ? ` · ${t.album}` : ''}{t.duration ? ` · ${formatCatalogDuration(t.duration)}` : ''}</div>
      </div>
    </div>
  );
}

export function ArtistPage() {
  const { name } = useParams();
  const { tracks, current, audio, playQueue, playNextTrack, toggleFavorite, isCatalogFavorite, toggleCatalogFavorite } = usePlayer();
  const routeValue = decodeParam(name ?? '');
  const remote = isCatalogId(routeValue);
  const [remoteState, setRemoteState] = useState<{
    id: string;
    entity: CatalogEntity;
    items: CatalogTrack[];
    error?: string;
  } | null>(null);
  const entity = remoteState?.id === routeValue ? remoteState.entity : null;
  const remoteItems = remoteState?.id === routeValue
    ? remoteState.items.filter((item) => !item.explicit)
    : EMPTY_CATALOG_TRACKS;
  const error = remoteState?.id === routeValue ? remoteState.error ?? '' : '';
  const loading = remote && remoteState?.id !== routeValue;
  const remoteTracks = useMemo(() => remoteItems.map(toPlayerTrack), [remoteItems]);
  useEffect(() => {
    if (!remote) return;
    const controller = new AbortController();
    Promise.all([
      getCatalogEntity('artists', routeValue, controller.signal),
      getCatalogEntityTracks('artists', routeValue, controller.signal),
    ]).then(([artistDetails, result]) => {
      setRemoteState({ id: routeValue, entity: artistDetails, items: result.items });
    }).catch((reason: unknown) => {
      if (reason instanceof Error && reason.name === 'AbortError') return;
      setRemoteState({
        id: routeValue,
        entity: { id: routeValue, provider: catalogProvider(routeValue), name: routeValue },
        items: [],
        error: reason instanceof Error ? reason.message : 'Unable to load artist.',
      });
    });
    return () => controller.abort();
  }, [remote, routeValue]);
  const artist = remote ? entity?.name ?? routeValue : routeValue;
  const list = remote ? remoteTracks : tracks.filter((t) => t.artist === artist);
  const countLabel = remote ? 'online catalog' : 'in your library';
  const albumGroups = [...new Set(list.map((track) => track.album).filter((album): album is string => !!album))];
  return (
    <div className="page">
      <Link to="/search" className="back-link"><ArrowLeft size={14} /> Search</Link>
      <div className="entity-head">
        <span className={`entity-icon${entity?.image ? ' artist-entity-icon' : ''}`}>
          {entity?.image ? <img src={entity.image} alt="" /> : <User size={30} strokeWidth={1.4} />}
        </span>
        <div>
          <h1 className="page-title">{artist}</h1>
          <p className="page-sub">{list.length} song{list.length === 1 ? '' : 's'} {countLabel}</p>
        </div>
        <button className="primary" disabled={!list.length || (remote && !remoteItems.some((item) => item.streamable && !item.explicit))} onClick={() => playQueue(remote ? remoteTracks.filter((_, index) => remoteItems[index]?.streamable && !remoteItems[index]?.explicit) : list)}>
          <Play size={14} fill="currentColor" /> Play all
        </button>
      </div>
      {loading && <p className="dim">Loading artist…</p>}
      {error && <p className="dim" role="status">Could not load online artist: {error}</p>}
      {list.length > 0 && <div className="section-head entity-section-head"><h2>Popular songs</h2></div>}
      <div className="lib-grid">
        {list.map((t, index) => (
          <Row
            key={t.id}
            t={t}
            playing={current?.id === t.id && audio.playing}
            favorite={remote ? isCatalogFavorite(t.id) : !!t.favorite}
            onFavorite={() => remote ? toggleCatalogFavorite(t.id) : toggleFavorite(t.id)}
            onPlayNext={() => playNextTrack(t)}
            disabled={remote && (!remoteItems[index]?.streamable || !!remoteItems[index]?.explicit)}
            onPlay={() => remote
              ? playQueue(remoteTracks.filter((_, i) => remoteItems[i]?.streamable && !remoteItems[i]?.explicit), remoteItems.slice(0, index).filter((item) => item.streamable && !item.explicit).length)
              : playQueue(list, index)}
          />
        ))}
      </div>
      {albumGroups.length > 0 && (
        <section className="entity-albums">
          <div className="section-head"><h2>Albums</h2></div>
          <div className="track-row">
            {albumGroups.map((album) => {
              const track = list.find((item) => item.album === album);
              return (
                <Link key={album} className="track-card entity-album-card" to={`/album/${encodeURIComponent(album)}`}>
                  <div className="tc-art">
                    {track?.artwork ? <img src={track.artwork} alt="" /> : <Disc3 size={22} />}
                  </div>
                  <div className="tc-title">{album}</div>
                  <div className="tc-artist">{artist}</div>
                </Link>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

export function AlbumPage() {
  const { name } = useParams();
  const { tracks, current, audio, playQueue, playNextTrack, toggleFavorite, isCatalogFavorite, toggleCatalogFavorite } = usePlayer();
  const routeValue = decodeParam(name ?? '');
  const remote = isCatalogId(routeValue);
  const [remoteState, setRemoteState] = useState<{
    id: string;
    entity: CatalogEntity;
    items: CatalogTrack[];
    error?: string;
  } | null>(null);
  const entity = remoteState?.id === routeValue ? remoteState.entity : null;
  const remoteItems = remoteState?.id === routeValue
    ? remoteState.items.filter((item) => !item.explicit)
    : EMPTY_CATALOG_TRACKS;
  const error = remoteState?.id === routeValue ? remoteState.error ?? '' : '';
  const loading = remote && remoteState?.id !== routeValue;
  const remoteTracks = useMemo(() => remoteItems.map(toPlayerTrack), [remoteItems]);
  useEffect(() => {
    if (!remote) return;
    const controller = new AbortController();
    Promise.all([
      getCatalogEntity('albums', routeValue, controller.signal),
      getCatalogEntityTracks('albums', routeValue, controller.signal),
    ]).then(([albumDetails, result]) => {
      setRemoteState({ id: routeValue, entity: albumDetails, items: result.items });
    }).catch((reason: unknown) => {
      if (reason instanceof Error && reason.name === 'AbortError') return;
      setRemoteState({
        id: routeValue,
        entity: { id: routeValue, provider: catalogProvider(routeValue), name: routeValue },
        items: [],
        error: reason instanceof Error ? reason.message : 'Unable to load album.',
      });
    });
    return () => controller.abort();
  }, [remote, routeValue]);
  const album = remote ? entity?.name ?? routeValue : routeValue;
  const list = remote ? remoteTracks : tracks.filter((t) => t.album === album);
  const artist = remote ? entity?.artist ?? remoteItems[0]?.artist ?? '' : list[0]?.artist ?? '';
  const totalDuration = list.reduce((sum, track) => sum + (track.duration ?? 0), 0);
  const albumArt = entity?.artwork ?? list.find((track) => track.artwork)?.artwork ?? null;
  return (
    <div className="page">
      <Link to="/search" className="back-link"><ArrowLeft size={14} /> Search</Link>
      <div className="entity-head">
        <span className="entity-icon album-entity-icon">
          {albumArt ? <img src={albumArt} alt="" /> : <Disc3 size={30} strokeWidth={1.4} />}
        </span>
        <div>
          <p className="eyebrow">Album</p>
          <h1 className="page-title">{album}</h1>
          {artist && <Link className="entity-artist-link" to={`/artist/${encodeURIComponent(artist)}`}>{artist}</Link>}
          <p className="page-sub">{list.length ? `${list.length} track${list.length === 1 ? '' : 's'}${totalDuration ? ` · ${formatCatalogDuration(totalDuration)}` : ''}${remote ? ' in online catalog' : ''}` : remote ? 'Online catalog' : 'In your library'}</p>
        </div>
        <button className="primary" disabled={!list.length || (remote && !remoteItems.some((item) => item.streamable && !item.explicit))} onClick={() => playQueue(remote ? remoteTracks.filter((_, index) => remoteItems[index]?.streamable && !remoteItems[index]?.explicit) : list)}>
          <Play size={14} fill="currentColor" /> Play all
        </button>
      </div>
      {loading && <p className="dim">Loading album…</p>}
      {error && <p className="dim" role="status">Could not load online album: {error}</p>}
      {list.length > 0 && <div className="section-head entity-section-head"><h2>Tracks</h2></div>}
      <div className="lib-grid">
        {list.map((t, index) => (
          <Row
            key={t.id}
            t={t}
            playing={current?.id === t.id && audio.playing}
            favorite={remote ? isCatalogFavorite(t.id) : !!t.favorite}
            onFavorite={() => remote ? toggleCatalogFavorite(t.id) : toggleFavorite(t.id)}
            onPlayNext={() => playNextTrack(t)}
            disabled={remote && (!remoteItems[index]?.streamable || !!remoteItems[index]?.explicit)}
            onPlay={() => remote
              ? playQueue(remoteTracks.filter((_, i) => remoteItems[i]?.streamable && !remoteItems[i]?.explicit), remoteItems.slice(0, index).filter((item) => item.streamable && !item.explicit).length)
              : playQueue(list, index)}
          />
        ))}
      </div>
    </div>
  );
}

function isCatalogId(value: string): boolean {
  return /^openverse:|^archive:|^audius:|^jamendo:/.test(value);
}

function catalogProvider(value: string): CatalogEntity['provider'] {
  if (value.startsWith('openverse:')) return 'openverse';
  if (value.startsWith('archive:')) return 'archive';
  if (value.startsWith('jamendo:')) return 'jamendo';
  return 'audius';
}

function decodeParam(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}
