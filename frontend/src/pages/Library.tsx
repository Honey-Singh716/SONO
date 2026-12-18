import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Grid2X2, Heart, ListMusic, Music2, Play, Plus, Search, Trash2, List, User, Disc3 } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import type { Track } from '../types';

type LibraryView = 'all' | 'songs' | 'playlists' | 'albums' | 'artists' | 'liked' | 'recent' | 'uploads';
const LIBRARY_VIEWS: LibraryView[] = ['all', 'songs', 'playlists', 'albums', 'artists', 'liked', 'recent', 'uploads'];

export default function Library() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const {
    tracks, catalogTracks, playlists, recentIds, getTrack, playTrack, playQueue,
    toggleFavorite, toggleCatalogFavorite, isCatalogFavorite, removeTrack,
    addPlaylist, addToPlaylist, deletePlaylist, togglePlaylistFavorite,
  } = usePlayer();
  const initialView = LIBRARY_VIEWS.includes(params.get('view') as LibraryView) ? params.get('view') as LibraryView : 'all';
  const view = initialView;
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'title' | 'artist' | 'recent'>('recent');
  const [listMode, setListMode] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const setLibraryView = (next: LibraryView) => {
    setParams(next === 'all' ? {} : { view: next }, { replace: true });
  };
  const liked = useMemo(() => [
    ...tracks.filter((track) => track.favorite),
    ...catalogTracks.filter((track) => isCatalogFavorite(track.id)),
  ], [catalogTracks, isCatalogFavorite, tracks]);
  const recent = recentIds.map(getTrack).filter((track): track is Track => !!track);
  const uploads = tracks.filter((track) => track.source === 'upload');
  const sourceTracks = view === 'liked' ? liked
    : view === 'recent' ? recent
    : view === 'uploads' ? uploads
    : tracks;
  const filteredTracks = sourceTracks
    .filter((track) => [track.title, track.artist, track.album ?? ''].some((value) => value.toLowerCase().includes(search.trim().toLowerCase())))
    .sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title)
      : sort === 'artist' ? a.artist.localeCompare(b.artist)
      : (b.createdAt ?? 0) - (a.createdAt ?? 0));
  const albums = [...new Set(tracks.map((track) => track.album).filter((album): album is string => !!album))].sort();
  const artists = [...new Set(tracks.map((track) => track.artist).filter(Boolean))].sort();

  const create = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const id = addPlaylist(trimmed, [], description.trim());
    setName('');
    setDescription('');
    setCreateOpen(false);
    navigate(`/playlist/${id}`);
  };

  return (
    <div className="page">
      <header className="library-heading">
        <div>
          <p className="eyebrow">Your collection</p>
          <h1 className="page-title">Your Library</h1>
          <p className="page-sub">{tracks.length} songs · {playlists.length} playlists</p>
        </div>
        <button className="primary" onClick={() => setCreateOpen(true)}><Plus size={14} /> New playlist</button>
      </header>

      <div className="library-toolbar">
        <label className="playlist-search">
          <Search size={14} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search your library" />
        </label>
        <label className="library-sort">
          Sort
          <select value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
            <option value="recent">Recently added</option>
            <option value="title">Title</option>
            <option value="artist">Artist</option>
          </select>
        </label>
        <button className={`library-view-toggle${listMode ? ' on' : ''}`} onClick={() => setListMode((value) => !value)} aria-label={listMode ? 'Grid view' : 'List view'}>
          {listMode ? <Grid2X2 size={16} /> : <List size={16} />}
        </button>
      </div>

      <div className="tabs library-tabs" role="tablist" aria-label="Library filters">
        {LIBRARY_VIEWS.map((item) => (
          <button key={item} role="tab" aria-selected={view === item} className={view === item ? 'on' : ''} onClick={() => setLibraryView(item)}>
            {item === 'liked' ? 'Liked Songs' : item === 'recent' ? 'Recently Played' : item[0].toUpperCase() + item.slice(1)}
          </button>
        ))}
      </div>

      {createOpen && (
        <div className="playlist-create-panel">
          <h2>New playlist</h2>
          <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Playlist name" aria-label="Playlist name" />
          <textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Description (optional)" aria-label="Playlist description" rows={2} />
          <div className="playlist-edit-actions">
            <button className="primary" disabled={!name.trim()} onClick={create}>Create playlist</button>
            <button className="ghost" onClick={() => setCreateOpen(false)}>Cancel</button>
          </div>
        </div>
      )}

      {view === 'playlists' ? (
        <div className={`lib-grid${listMode ? ' library-list-view' : ''}`}>
          {playlists.filter((playlist) => playlist.name.toLowerCase().includes(search.toLowerCase())).map((playlist) => {
            const playlistTracks = playlist.trackIds.map(getTrack).filter((track): track is Track => !!track);
            return (
              <article className="lib-card playlist-library-card" key={playlist.id}>
                <Link to={`/playlist/${playlist.id}`} className="lib-art playlist-library-art">
                  {playlist.artwork || playlistTracks.find((track) => track.artwork)?.artwork
                    ? <img src={playlist.artwork || playlistTracks.find((track) => track.artwork)?.artwork} alt="" />
                    : <ListMusic size={25} />}
                </Link>
                <Link to={`/playlist/${playlist.id}`} className="playlist-library-title">
                  <span className="lib-title">{playlist.name}</span>
                  <span className="lib-artist">{playlistTracks.length} songs</span>
                </Link>
                <div className="lib-actions">
                  <button className={playlist.favorite ? 'on' : ''} aria-label={`Favorite ${playlist.name}`} onClick={() => togglePlaylistFavorite(playlist.id)}>
                    <Heart size={14} fill={playlist.favorite ? 'currentColor' : 'none'} />
                  </button>
                  <button disabled={!playlistTracks.length} title="Play playlist" onClick={() => playQueue(playlistTracks)}><Play size={14} /></button>
                  <button title="Delete playlist" onClick={() => deletePlaylist(playlist.id)}><Trash2 size={14} /></button>
                </div>
              </article>
            );
          })}
          {!playlists.length && <p className="dim">No playlists yet. Create one to start a collection.</p>}
        </div>
      ) : view === 'albums' || view === 'artists' ? (
        <div className="lib-grid">
          {(view === 'albums' ? albums : artists)
            .filter((value) => value.toLowerCase().includes(search.toLowerCase()))
            .map((value) => {
              const isAlbum = view === 'albums';
              const image = tracks.find((track) => (isAlbum ? track.album === value : track.artist === value) && track.artwork)?.artwork;
              return (
                <Link className="lib-card library-entity-card" key={value} to={`/${isAlbum ? 'album' : 'artist'}/${encodeURIComponent(value)}`}>
                  <span className={`lib-art library-entity-art${isAlbum ? '' : ' circular'}`}>
                    {image ? <img src={image} alt="" /> : isAlbum ? <Disc3 size={24} /> : <User size={24} />}
                  </span>
                  <span className="lib-title">{value}</span>
                  <span className="lib-artist">{isAlbum ? 'Album' : 'Artist'}</span>
                </Link>
              );
            })}
          {view === 'albums' && !albums.length && <p className="dim">No albums in your library yet.</p>}
          {view === 'artists' && !artists.length && <p className="dim">No artists in your library yet.</p>}
        </div>
      ) : (
        <>
          {(view === 'liked' || view === 'recent') && (
            <div className="library-feature">
              <span className="library-feature-art">{view === 'liked' ? <Heart size={28} /> : <Play size={28} />}</span>
              <div><h2>{view === 'liked' ? 'Liked Songs' : 'Recently Played'}</h2><p>{filteredTracks.length} songs</p></div>
              <button className="primary" disabled={!filteredTracks.length} onClick={() => playQueue(filteredTracks)}><Play size={14} fill="currentColor" /> Play all</button>
            </div>
          )}
          <div className={`lib-grid${listMode ? ' library-list-view' : ''}`}>
            {filteredTracks.map((track) => (
              <article className="lib-card library-track-card" key={track.id}>
                <button className="lib-art" onClick={() => playTrack(track, filteredTracks)} aria-label={`Play ${track.title}`}>
                  {track.artwork ? <img src={track.artwork} alt="" /> : <Music2 size={22} />}
                  <span className="tc-play"><Play size={16} fill="currentColor" /></span>
                </button>
                <div className="lib-meta">
                  <div className="lib-title">{track.title}</div>
                  <Link className="lib-artist" to={`/artist/${encodeURIComponent(track.artist)}`}>{track.artist}</Link>
                  {track.album && <Link className="lib-artist" to={`/album/${encodeURIComponent(track.album)}`}>{track.album}</Link>}
                </div>
                <div className="lib-actions">
                  <button
                    className={track.favorite || isCatalogFavorite(track.id) ? 'on' : ''}
                    aria-label={`Like ${track.title}`}
                    onClick={() => track.source === 'library' ? toggleCatalogFavorite(track.id) : toggleFavorite(track.id)}
                  >
                    <Heart size={14} fill={track.favorite || isCatalogFavorite(track.id) ? 'currentColor' : 'none'} />
                  </button>
                  {playlists.length > 0 && (
                    <select aria-label={`Add ${track.title} to playlist`} defaultValue="" onChange={(event) => {
                      if (event.target.value) addToPlaylist(event.target.value, [track.id]);
                      event.target.value = '';
                    }}>
                      <option value="">Add to playlist</option>
                      {playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
                    </select>
                  )}
                  {track.source === 'upload' && <button title="Remove from library" onClick={() => removeTrack(track.id)}><Trash2 size={14} /></button>}
                </div>
              </article>
            ))}
            {!filteredTracks.length && <p className="dim">Nothing here yet. Search for music or upload tracks to your library.</p>}
          </div>
        </>
      )}
    </div>
  );
}