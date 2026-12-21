-- Lyrics must be attachable to catalog/provider tracks (e.g. "jamendo:123"),
-- which are not rows in user_tracks. playlist_tracks already has no track FK
-- for the same reason. Drop the FK so user_track_lyrics.track_id is a plain
-- text key scoped by user_id. user_id FK to sono_users stays intact.
alter table public.user_track_lyrics
  drop constraint if exists user_track_lyrics_track_id_fkey;
