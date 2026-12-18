# Songwrap Architecture & Security Reference

## Monorepo Layout

```text
songwrap/
├── frontend/                   # React + TypeScript + Vite SPA
│   ├── src/
│   │   ├── app/ / components/  # UI components, AuthGate, PlayerBar, LyricsPanel
│   │   ├── audio/              # WebAudio AudioEngine & offline track analyzer
│   │   ├── auth/               # Server-session auth client
│   │   ├── lib/                # LRC parser, media tag reader, storage fallback
│   │   ├── lyric/              # Lyric templates (Orbit, Chat, Symbolia, Wordfall, Lenswave)
│   │   ├── pages/              # Route pages (Home, Discover, Search, Listen, Create, Library, Entity, Playlist, Settings)
│   │   ├── physics/            # Motion physics
│   │   ├── services/           # Centralized API client (apiClient.ts, userApi.ts)
│   │   ├── state/              # PlayerContext synced with backend Private User DB
│   │   └── visual/             # 8 audio-reactive canvas visualizers
│   ├── public/
│   ├── tests/
│   └── vite.config.ts
├── backend/                    # Modular Node.js + TypeScript API server
│   ├── src/
│   │   ├── config/             # Environment loading & validation
│   │   ├── database/           # Dual SQLite databases (universalDb.ts & privateDb.ts)
│   │   ├── middleware/         # Auth, CSRF, CORS, Rate Limiting, Security Headers
│   │   ├── modules/
│   │   │   ├── auth/           # Scrypt PIN auth, brute-force lockout, HttpOnly sessions
│   │   │   ├── catalog/        # Cache-first universal catalog, request coalescing
│   │   │   ├── music-providers/# Openverse, Internet Archive, Audius, Jamendo, MusicBrainz
│   │   │   ├── artwork/        # Wikidata/Wikimedia Commons/CoverArtArchive/iTunes enrichment
│   │   │   ├── lyrics/         # LRCLIB + Jamendo lookup, Groq Whisper queue, private lyrics
│   │   │   ├── playlists/      # Owned playlists & track order persistence
│   │   │   ├── library/        # Liked tracks, history, per-user catalog refs
│   │   │   ├── uploads/        # Signature-checked private audio/artwork storage & streaming
│   │   │   └── users/          # Profile state bundle, preferences, presets, local migration
│   │   ├── security/           # Crypto, SSRF protection, magic-byte & path-traversal checks
│   │   ├── utils/              # HTTP helpers & secret-redacting logger
│   │   ├── app.ts              # Versioned /api/v1 router
│   │   └── server.ts           # HTTP server, background recovery, graceful shutdown
│   └── tests/
├── shared/                     # Shared TypeScript types and constants
├── database/schema/            # Reference SQL schemas for Universal & Private DBs
├── docs/                       # Architecture & API documentation
└── .github/workflows/ci.yml    # Automated typecheck, lint, test, and build CI
```

## Dual-Database Architecture

Songwrap separates shared public music metadata from private user state into two independent SQLite databases (WAL mode, foreign keys enabled):

1. **Universal Music Catalog Database (`data/universal-catalog.sqlite`)**
   - `tracks`, `artists`, `albums`, `track_artists`, `album_tracks`, `track_sources`
   - `api_cache` (search/enrichment/entity TTL cache)
   - `lyrics` & `lyrics_jobs` (shared permitted catalog lyrics & transcription jobs)
   - `provider_health` (provider availability tracking)
   - Fetch-once + in-flight request coalescing ensures multiple users searching the same track reuse the verified catalog entry without duplicate provider requests.

2. **Private User Database (`data/private-users.sqlite`)**
   - `users` (salted `scrypt` PIN hashes, lockout tracking)
   - `sessions` (SHA-256 hashed opaque session tokens, CSRF tokens, expiration)
   - `user_preferences`, `visual_presets`
   - `private_tracks` (user upload metadata + quota-tracked `data/storage/private/<userId>/`)
   - `playlists`, `playlist_tracks`, `liked_tracks`, `listening_history`, `user_catalog_tracks`
   - `private_lyrics`, `private_lyrics_jobs`
   - `storage_quotas`, `security_audit_log`

## Security Controls

- **Authentication**: Salted `scrypt` PIN hashing (`node:crypto`), 5-attempt brute-force lockout, `HttpOnly` + `SameSite=Lax` cookies, server-validated sessions.
- **CSRF & Origin Protection**: Every state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) verifies `Origin` and timing-safe `X-CSRF-Token`.
- **Authorization / IDOR Prevention**: Every private track, playlist, preset, history, and private lyrics endpoint scopes queries strictly by `auth.user.id`. Playlists reject private track IDs owned by other users.
- **SSRF Protection**: `assertSafeExternalTarget` enforces HTTPS without credentials, blocks private/loopback/link-local/metadata IPs (`127.0.0.0/8`, `10.0.0.0/8`, `169.254.169.254`, `172.16.0.0/12`, `192.168.0.0/16`, IPv6 ULA/link-local), and re-validates manual redirects.
- **Upload & Path Traversal Hardening**: Audio and raster image uploads are verified by magic-byte file signatures (blocking SVG/HTML/script uploads), bounded by size and per-user storage quotas, and resolved via `safeStoragePath`.
- **XSS / Safe Links**: External URLs rendered in the frontend are filtered through `safeExternalHref` (`http:`/`https:` only).

## API Endpoints (`/api/v1`)

| Group | Endpoints | Auth |
| --- | --- | --- |
| Health | `GET /api/v1/health` | Public |
| Auth | `GET /api/v1/auth/me`, `POST /api/v1/auth/{check-phone,register,login,logout}` | Public / Session |
| Catalog | `GET /api/v1/catalog/{search,trending,stats}`, `GET /api/v1/catalog/tracks/:id{/stream}`, `GET /api/v1/catalog/{artists,albums}/:id{/tracks}` | Public |
| User State | `GET /api/v1/me/state`, `POST /api/v1/me/migrate`, `PUT /api/v1/me/preferences`, `GET/POST /api/v1/me/{liked-tracks,history}`, `POST/DELETE /api/v1/me/presets{/:id}` | Session + CSRF |
| Playlists | `GET/POST /api/v1/playlists`, `PATCH/DELETE /api/v1/playlists/:id`, `POST/DELETE /api/v1/playlists/:id/tracks`, `POST /api/v1/playlists/:id/reorder` | Session + CSRF |
| Uploads | `GET/POST /api/v1/uploads`, `GET /api/v1/uploads/:id/{audio,artwork}`, `PATCH/DELETE /api/v1/uploads/:id` | Session + CSRF |
| Lyrics | `GET /api/v1/lyrics/lookup`, `GET/PUT /api/v1/lyrics/:trackId`, `POST /api/v1/lyrics/:trackId/process` | Public (catalog) / Session + CSRF (mutations & private) |
