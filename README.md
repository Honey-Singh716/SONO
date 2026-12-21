# Songwrap

Immersive music listening app built with a separated React + TypeScript + Vite frontend and Node.js + TypeScript modular backend, backed by two isolated SQLite databases: a **Universal Music Catalog Database** and a **Private User Database**.

## Architecture

- `frontend/` — React + TypeScript + Vite SPA (audio playback, 8 canvas visualizers, synchronized lyric templates, responsive UI).
- `backend/` — Modular Node.js + TypeScript API (`/api/v1/*`) handling auth, sessions, CSRF, SSRF-safe catalog streaming, metadata enrichment, Groq transcription, private uploads, playlists, library, and listening history.
- `shared/` — Shared TypeScript interfaces and constants.
- `database/schema/` — Reference SQL schemas (`universal-catalog.sql` and `private-user.sql`).
- `docs/` — Architecture, database, security, and API reference ([ARCHITECTURE.md](docs/ARCHITECTURE.md)).

## Requirements

- Node.js 24.24.0 LTS (`>=24.24.0 <25.0.0`; uses native TypeScript stripping and `node:sqlite`)
- npm

## Local development

1. Copy `.env.example` to `.env` or set variables in `.env.local`. The primary catalog works anonymously; add `JAMENDO_CLIENT_ID` only if you want Jamendo as an additional English-language provider.
2. In one terminal, run `npm run dev:backend` (or `npm run dev:api`).
3. In another terminal, run `npm run dev:frontend` and open `http://localhost:5173`.

The backend binds to `127.0.0.1:4174`; Vite proxies `/api` requests to it. `/api/v1/health` reports service and database readiness without exposing secrets.

## Databases & Storage

- **Universal Music Catalog Database**: `data/universal-catalog.sqlite` (override with `SONGWRAP_UNIVERSAL_DB_PATH`) — shared tracks, artists, albums, track sources, API search/enrichment cache, and permitted catalog lyrics.
- **Private User Database**: `data/private-users.sqlite` (override with `SONGWRAP_PRIVATE_DB_PATH`) — scrypt-hashed PIN profiles, HttpOnly sessions, CSRF tokens, private uploads, playlists, liked songs, listening history, preferences, visual presets, private lyrics, storage quotas, and security audit log.
- **Private Object Storage**: `data/storage/private/<userId>/` (override with `SONGWRAP_STORAGE_DIR`).
- **Temporary Transcription Audio**: `data/lyrics-audio` (override with `SONGWRAP_AUDIO_DIR`).

Existing browser-local state from older versions is automatically migrated to the authenticated user's private database on first sign-in.

## Lyrics transcription

Set `GROQ_API_KEY` in the server `.env` to enable transcription. AI lyrics can be disabled with `ENABLE_AI_LYRICS=false`; audio is never transcribed automatically on Play. The user must explicitly consent per track before audio is sent to Groq.

## Checks

- `npm run typecheck` — TypeScript checks for frontend and backend
- `npm run lint` — Oxlint across the monorepo
- `npm test` — Backend security, isolation, catalog, provider, and frontend lyric-service tests
- `npm run build` — Production build verification
