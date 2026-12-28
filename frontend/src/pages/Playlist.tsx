import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowLeft, ArrowUp, Heart, ImagePlus, ListMusic, Music2, Play, Search, Shuffle, Trash2 } from 'lucide-react';
import { usePlayer } from '../state/PlayerContext';
import { compressArtworkDataUrl } from '../lib/media';
import { displayTrackTitle } from '../lib/trackTitle';
import type { Track } from '../types';

export default function PlaylistPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const {
    playlists,
    tracks,
    catalogTracks,
    current,
    getTrack,
    playQueue,
    playNextTrack,
    toggleFavorite,
    togglePlaylistFavorite,
    updatePlaylist,
    removePlaylistTracks,
    reorderPlaylistTrack,
    deletePlaylist,
    addToPlaylist,
  } = usePlayer();
  const playlist = playlists.find((item) => item.id === id);
  const playlistTracks = useMemo(
    () => (playlist?.trackIds ?? []).map(getTrack).filter((track): track is Track => !!track),
    [getTrack, playlist],
  );
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [searchWithin, setSearchWithin] = useState('');
  const filteredTracks = playlistTracks.filter((track) =>
    [track.title, track.artist, track.album ?? ''].some((value) =>
      value.toLowerCase().includes(searchWithin.trim().toLowerCase()),
    ),
  );
  const addableTracks = useMemo(() => {
    const combined = [...tracks, ...catalogTracks.filter((c) => !tracks.some((t) => t.id === c.id))];
    return combined.filter((track) =>
      !playlist?.trackIds.includes(track.id)
      && [track.title, track.artist, track.album ?? ''].some((value) =>
        value.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    );
  }, [tracks, catalogTracks, playlist?.trackIds, query]);
  const totalDuration = playlistTracks.reduce((sum, track) => sum + (track.duration ?? 0), 0);
  const artwork = playlist?.artwork || playlistTracks.find((track) => track.artwork)?.artwork;

  if (!playlist) {
    return (
      <div className="page">
        <Link to="/library?view=playlists" className="back-link"><ArrowLeft size={14} /> Your Library</Link>
        <p className="dim">This playlist is no longer available.</p>
      </div>
    );
  }

  const beginEdit = () => {
    setNameDraft(playlist.name);
    setDescriptionDraft(playlist.description ?? '');
    setEditing(true);
  };
  const saveEdit = () => {
    const name = nameDraft.trim();
    if (!name) return;
    updatePlaylist(playlist.id, { name, description: descriptionDraft.trim() });
    setEditing(false);
  };
  const setArtwork = async (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    const dataUrl = await compressArtworkDataUrl(file, 640, 0.84);
    updatePlaylist(playlist.id, { artwork: dataUrl });
  };

  return (
    <div className="page">
      <Link to="/library?view=playlists" className="back-link"><ArrowLeft size={14} /> Your Library</Link>
      <header className="playlist-detail-head">
        <label className="playlist-artwork" title="Change playlist artwork">
          {artwork ? <img src={artwork} alt="" /> : <ListMusic size={30} />}
          <span><ImagePlus size={14} /></span>
          <input type="file" accept="image/*" hidden onChange={(event) => void setArtwork(event.target.files?.[0])} />
        </label>
        <div className="playlist-detail-copy">
          <p className="eyebrow">Playlist</p>
          {editing ? (
            <div className="playlist-edit-fields">
              <input aria-label="Playlist name" value={nameDraft} onChange={(event) => setNameDraft(event.target.value)} />
              <textarea aria-label="Playlist description" value={descriptionDraft} onChange={(event) => setDescriptionDraft(event.target.value)} placeholder="Add a description" rows={2} />
              <div className="playlist-edit-actions">
                <button className="primary" onClick={saveEdit} disabled={!nameDraft.trim()}>Save</button>
                <button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <>
              <h1 className="page-title">{playlist.name}</h1>
              {playlist.description && <p className="page-sub">{playlist.description}</p>}
              <p className="playlist-facts">
                {playlistTracks.length} {playlistTracks.length === 1 ? 'song' : 'songs'}{totalDuration > 0 ? ` · ${formatDuration(totalDuration)}` : ''}
              </p>
            </>
          )}
        </div>
      </header>

      <div className="playlist-controls">
        <button className="primary" disabled={!playlistTracks.length} onClick={() => playQueue(playlistTracks)}>
          <Play size={14} fill="currentColor" /> Play
        </button>
        <button
          className="ghost"
          disabled={!playlistTracks.length}
          onClick={() => playQueue(playlistTracks, Math.floor(Math.random() * playlistTracks.length))}
        >
          <Shuffle size={14} /> Shuffle
        </button>
        <button
          className={`catalog-favorite-inline${playlist.favorite ? ' on' : ''}`}
          aria-label={playlist.favorite ? 'Remove playlist from favorites' : 'Add playlist to favorites'}
          aria-pressed={!!playlist.favorite}
          onClick={() => togglePlaylistFavorite(playlist.id)}
        >
          <Heart size={16} fill={playlist.favorite ? 'currentColor' : 'none'} />
        </button>
        <button className="ghost" onClick={beginEdit}>Edit playlist</button>
        <button
          className="ghost"
          onClick={() => {
            deletePlaylist(playlist.id);
            navigate('/library?view=playlists');
          }}
        >
          <Trash2 size={14} /> Delete
        </button>
      </div>

      <section className="playlist-section">
        <div className="playlist-toolbar">
          <h2>Songs</h2>
          <label className="playlist-search">
            <Search size={14} />
            <input value={searchWithin} onChange={(event) => setSearchWithin(event.target.value)} placeholder="Search playlist" />
          </label>
        </div>
        {filteredTracks.map((track) => {
          const index = playlist.trackIds.indexOf(track.id);
          return (
            <div key={`${track.id}-${index}`} className={`playlist-track-row${current?.id === track.id ? ' current' : ''}`}>
              <span className="playlist-track-number">{index + 1}</span>
              <button className="playlist-track-main" onClick={() => playQueue(playlistTracks, playlistTracks.findIndex((item) => item.id === track.id))}>
                {track.artwork ? <img src={track.artwork} alt="" /> : <span className="playlist-track-placeholder"><Music2 size={18} /></span>}
                <span className="playlist-track-copy">
                  <span className="lib-title">{displayTrackTitle(track.title)}</span>
                  <span className="lib-artist">{track.artist}{track.album ? ` · ${track.album}` : ''}</span>
                </span>
              </button>
              <span className="playlist-track-duration">{track.duration ? formatDuration(track.duration) : ''}</span>
              <button className={track.favorite ? 'on' : ''} aria-label={`Like ${track.title}`} onClick={() => toggleFavorite(track.id)}>
                <Heart size={14} fill={track.favorite ? 'currentColor' : 'none'} />
              </button>
              <button disabled={index === 0} title="Move up" onClick={() => reorderPlaylistTrack(playlist.id, index, index - 1)}><ArrowUp size={14} /></button>
              <button disabled={index === playlist.trackIds.length - 1} title="Move down" onClick={() => reorderPlaylistTrack(playlist.id, index, index + 1)}><ArrowDown size={14} /></button>
              <button title="Play next" onClick={() => playNextTrack(track)}><Play size={14} /></button>
              <button title="Remove from playlist" onClick={() => removePlaylistTracks(playlist.id, [track.id])}><Trash2 size={14} /></button>
            </div>
          );
        })}
        {!playlistTracks.length && (
          <div className="playlist-empty">
            <p>This playlist is empty.</p>
            <p className="dim">Add songs from your library below.</p>
          </div>
        )}
      </section>

      <details className="playlist-add-songs">
        <summary>Add songs</summary>
        <div className="playlist-add-panel">
          <label className="playlist-search">
            <Search size={14} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your library" />
          </label>
          {addableTracks.map((track) => (
            <div className="playlist-add-row" key={track.id}>
              <span>{displayTrackTitle(track.title)} <small>{track.artist}</small></span>
              <button className="ghost" onClick={() => addToPlaylist(playlist.id, [track.id])}>Add</button>
            </div>
          ))}
          {!addableTracks.length && <p className="dim">No matching songs in your library.</p>}
        </div>
      </details>
    </div>
  );
}

function formatDuration(seconds: number): string {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
