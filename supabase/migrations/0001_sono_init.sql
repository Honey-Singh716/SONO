-- SONO universal schema — one shared Supabase project for all users.
-- Apply via Supabase SQL editor or `supabase db push`.
--
-- Ownership model: every private table carries user_id / owner_id referencing
-- sono_users.id (the permanent internal UUID minted by SONO's phone+PIN auth).
-- The backend uses the service-role key, which bypasses RLS — so all
-- repository queries MUST filter by the server-verified user_id explicitly.
-- RLS is enabled with NO policies = default-deny for anon/authenticated
-- direct access (defense in depth).

-- ---------------------------------------------------------------------------
-- Account mapping (phone verified by SONO auth → permanent UUID)
-- ---------------------------------------------------------------------------
create table if not exists public.sono_users (
  id text primary key,                       -- SONO auth user UUID (TEXT, not uuid, for compatibility)
  phone text not null,
  phone_normalized text not null unique,
  display_name text,
  created_at bigint not null,
  updated_at bigint not null
);

-- ---------------------------------------------------------------------------
-- Preferences / presets
-- ---------------------------------------------------------------------------
create table if not exists public.user_preferences (
  user_id text primary key references public.sono_users(id) on delete cascade,
  settings_json text,
  queue_ids_json text,
  queue_index integer not null default 0,
  updated_at bigint not null
);

create table if not exists public.visual_presets (
  id text primary key,
  user_id text not null references public.sono_users(id) on delete cascade,
  name text not null,
  visual_style text not null,
  template_id text not null,
  configuration_json text not null,
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists visual_presets_user_idx on public.visual_presets(user_id);

-- ---------------------------------------------------------------------------
-- Private uploaded tracks (audio/artwork binaries live in Storage, not here)
-- ---------------------------------------------------------------------------
create table if not exists public.user_tracks (
  id text primary key,
  user_id text not null references public.sono_users(id) on delete cascade,
  title text not null,
  artist text not null,
  album text,
  year text,
  format text,
  duration double precision,
  waveform_json text,
  audio_storage_key text,
  audio_mime text,
  audio_bytes bigint not null default 0,
  artwork_storage_key text,
  artwork_mime text,
  artwork_bytes bigint not null default 0,
  style text not null default 'cinematic',
  favorite boolean not null default false,
  lyrics_status text not null default 'none',
  lyrics_meta_json text,
  lyrics_text text,
  lyrics_offset double precision not null default 0,
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists user_tracks_user_idx on public.user_tracks(user_id, created_at desc);

create table if not exists public.user_track_lyrics (
  user_id text not null references public.sono_users(id) on delete cascade,
  -- No FK on track_id: lyrics attach to catalog/provider track ids
  -- (e.g. "jamendo:123") as well as user_tracks rows.
  track_id text not null,
  source text not null,
  status text not null,
  granularity text not null,
  language text,
  confidence double precision,
  lines_json text not null,
  updated_at bigint not null,
  primary key (user_id, track_id)
);
create index if not exists user_track_lyrics_track_idx on public.user_track_lyrics(track_id);

-- Per-user copies of catalog-track metadata (provider tracks stay external;
-- only the user's saved reference is stored here).
create table if not exists public.user_catalog_tracks (
  user_id text not null references public.sono_users(id) on delete cascade,
  track_id text not null,
  metadata_json text not null,
  added_at bigint not null,
  primary key (user_id, track_id)
);

create table if not exists public.user_liked_tracks (
  user_id text not null references public.sono_users(id) on delete cascade,
  track_id text not null,
  liked_at bigint not null,
  primary key (user_id, track_id)
);
create index if not exists user_liked_tracks_user_idx on public.user_liked_tracks(user_id, liked_at desc);

create table if not exists public.listening_history (
  id text primary key,
  user_id text not null references public.sono_users(id) on delete cascade,
  track_id text not null,
  played_at bigint not null,
  listened_duration_ms bigint not null default 0
);
create index if not exists listening_history_user_idx on public.listening_history(user_id, played_at desc);

-- ---------------------------------------------------------------------------
-- Playlists (playlist_tracks may reference provider catalog IDs — no FK on
-- track_id because catalog tracks are not rows in user_tracks)
-- ---------------------------------------------------------------------------
create table if not exists public.user_playlists (
  id text primary key,
  owner_id text not null references public.sono_users(id) on delete cascade,
  name text not null,
  description text,
  artwork_data_url text,
  favorite boolean not null default false,
  visibility text not null default 'private',
  created_at bigint not null,
  updated_at bigint not null
);
create index if not exists user_playlists_owner_idx on public.user_playlists(owner_id, created_at desc);

create table if not exists public.playlist_tracks (
  playlist_id text not null references public.user_playlists(id) on delete cascade,
  track_id text not null,
  position integer not null,
  added_at bigint not null,
  primary key (playlist_id, track_id)
);
create index if not exists playlist_tracks_order_idx on public.playlist_tracks(playlist_id, position);

-- ---------------------------------------------------------------------------
-- Storage quota accounting
-- ---------------------------------------------------------------------------
create table if not exists public.storage_quotas (
  user_id text primary key references public.sono_users(id) on delete cascade,
  used_bytes bigint not null default 0,
  quota_bytes bigint not null,
  updated_at bigint not null
);

-- ---------------------------------------------------------------------------
-- Row Level Security: enable everywhere, no policies → default deny.
-- The backend service role bypasses RLS; these protect against any future
-- direct anon/authenticated client access.
-- ---------------------------------------------------------------------------
alter table public.sono_users enable row level security;
alter table public.user_preferences enable row level security;
alter table public.visual_presets enable row level security;
alter table public.user_tracks enable row level security;
alter table public.user_track_lyrics enable row level security;
alter table public.user_catalog_tracks enable row level security;
alter table public.user_liked_tracks enable row level security;
alter table public.listening_history enable row level security;
alter table public.user_playlists enable row level security;
alter table public.playlist_tracks enable row level security;
alter table public.storage_quotas enable row level security;

-- ---------------------------------------------------------------------------
-- Grants: the backend connects as service_role, which bypasses RLS but still
-- needs table privileges. Without these, every query fails with
-- "permission denied for table ...".
-- ---------------------------------------------------------------------------
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

-- ---------------------------------------------------------------------------
-- Storage buckets (private). Uncomment after review if your Supabase plan
-- allows creating buckets via SQL; otherwise create them in Dashboard →
-- Storage as PRIVATE buckets named sono-audio and sono-artwork.
-- ---------------------------------------------------------------------------
-- insert into storage.buckets (id, name, public)
-- values ('sono-audio', 'sono-audio', false), ('sono-artwork', 'sono-artwork', false)
-- on conflict (id) do nothing;
