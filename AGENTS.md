# Songwrap

Immersive music listening app: React + TypeScript + Vite. Audio-reactive canvas visuals + synced lyric templates.

## Commands
- `npm run dev` — dev server (http://localhost:5173, HashRouter)
- `npm run build` — typecheck + production build
- `npm run lint` — oxlint
- `node scripts/generate-demo.mjs` — regenerate demo assets in `public/demo/` (synthesized WAV, PNG artwork, LRC lyrics)

## Architecture
- `src/audio/AudioEngine.ts` — singleton: HTMLAudioElement + WebAudio analyser; computes bass/mid/treble, spectral-flux onsets (beat/kick/snare), BPM estimate, section heuristic. Read via `audioEngine.snapshot()` / `subscribe()`.
- `src/visual/` — canvas visual engine; `styles.ts` has 8 style renderers (`StyleId`), `VisualCanvas.tsx` runs the rAF loop.
- `src/lyric/` — lyric templates (`LyricTemplateId`): `default` (LyricsOverlay component), `orbit`, `chat`, `symbolia`, `wordfall`, `lenswave`. Registered in `src/lyric/index.ts`. Templates read the playback clock via `useAudioFrame()` (rAF + `audioEngine.snapshot()`).
- `src/state/PlayerContext.tsx` — queue/playback/settings/tracks/playlists; persists to localStorage (`sw:*` keys) + IndexedDB (`blobs` store) for uploads.
- `src/lib/lrc.ts` — LRC parse/serialize, `lineAtTime`, `spreadWords` (even word timing fallback — never fabricate word timestamps).
- Server catalog lives in `server/` (run `npm run dev:api`, port 4174, proxied at `/api`). Providers: `server/providers/{archive,jamendo,audius,openverse}.ts`; aggregation/dedup/license-gating in `server/catalog.ts`; SQLite cache+catalog in `server/db.ts`. `server/providers/enrich.ts` resolves missing artist photos (MusicBrainz → Wikidata → Wikimedia Commons, license-checked → iTunes fallback) and album art (iTunes → MusicBrainz release → Cover Art Archive), all cached in `api_cache`.

## Conventions
- Demo assets live in `public/demo/`; demo tracks defined in `src/data/demo.ts`.
- Settings merge over `DEFAULT_SETTINGS` in PlayerContext — add new fields there.
- Lyric template prefs persist under their own `sw:*` localStorage keys.

## Upload pipeline (added)
- `src/lib/media.ts`: `readAudioMeta` (jsmediatags browser build `jsmediatags/dist/jsmediatags.min.js` — the package `main` pulls Node readers and breaks the build), `waveformPeaks` (RMS buckets via decodeAudioData), `generatedArtwork` (seeded canvas art).
- `Track` gained `album`, `year`, `format`, `waveform`, `lyricsStatus`, `artKey`. Artwork/audio blobs live in IndexedDB; `src`/`artwork` are stripped before persisting to localStorage and rehydrated on boot.
- `addUploadedTracks(items: UploadItem[])` in PlayerContext — per-file title/artist/album/artwork/lyrics/waveform; validates type/size (150MB cap); auto-generates artwork when missing.
- `addToPlaylist(playlistId, trackIds)` appends without duplicates.
- Search page at `#/search` (nav link added).

## This round
- Visual presets: `VisualPreset` type + `store.presets`; `savePreset/applyPreset/deletePreset` in PlayerContext; UI in Listen customize panel.
- Enhanced LRC: `parseLrc` now extracts `<mm:ss.xx>` word tags into `LyricLine.words`.
- Listen chrome auto-hides after ~2.8s idle during playback (pointer move reveals); `.listen.idle` CSS.
- Artist/album pages: `src/pages/Entity.tsx` at `#/artist/:name`, `#/album/:name`; Search chips navigate there.

## Lyrics pipeline (added)
- `src/lyric/service.ts`: `plainTextToLines` (untimed text → estimated segments), `probeDuration`, `fetchProviderLyrics` (lyrics.ovh, ~9s timeout), `transcribeAudio` (honest stub — no service configured), `autoDetectLyrics` orchestration. `LyricsMeta` = source/status/language/confidence.
- `readAudioMeta` now extracts embedded lyrics tags (USLT etc.) into `AudioMeta.lyrics`.
- `Track.lyricsStatus` extended: none|lrc|manual|embedded|provider|searching|unavailable|failed; `Track.lyricsMeta` stores provenance.
- Create page: per-file lyrics detection during processing + background `autoDetectLyrics` after save; per-row lyrics status badge.
- `LyricsPanel` component on Listen page: current/upcoming lines, auto-scroll, source+confidence, paste-LRC, "Looks right" verify, Edit → LyricEditor. Status-aware hint replaces static "Add lyrics".

## Supabase backend (added)
- `backend/src/database/supabase.ts` — service-role client, enabled when `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are set.
- `backend/src/database/userStore.ts` — async user-data store; SQLite (`privateDb`) fallback vs Supabase Postgres. Service-role bypasses RLS → every query filters by server-verified `user_id`.
- `backend/src/database/mediaStore.ts` — audio/artwork objects → Supabase Storage buckets (`sono-audio`/`sono-artwork`) or local `storageDir`. `/api/v1/uploads/:id/audio|artwork` 302-redirects to fresh signed URLs in Supabase mode.
- `supabase/migrations/0001_sono_init.sql` — schema + RLS (default-deny). Auth (phone+PIN, sessions) and transient lyrics jobs stay in SQLite.

## Admin user reset
- `backend/scripts/reset-users.ts` — one-time wipe of ALL user accounts + user data (SQLite private DB + Supabase Postgres cascade + verified Supabase Storage objects). Preserves catalog, schema, config, `security_audit_log`.
- Render Shell runbook (from repo root on the backend service):
  1. `cd backend`
  2. Dry run: `node --experimental-strip-types --env-file-if-exists=../.env scripts/reset-users.ts`
  3. Execute: same command + ` --confirm` (add `--db-only` or `--sb-only` to scope)
- Never run automatically at deploy; no HTTP endpoint exists for this.
