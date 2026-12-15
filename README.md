# Songwrap

Immersive music listening app built with React, TypeScript, and Vite. Playback and uploaded-library data remain browser-local; the optional local API provides provider catalog search, stream resolution, and SQLite-backed lyric jobs.

## Requirements

- Node.js 26 or newer (uses native TypeScript stripping and `node:sqlite`)
- npm

## Local development

1. Copy `.env.example` to `.env` or set variables in `.env.local`. The primary catalog works anonymously; add `JAMENDO_CLIENT_ID` only if you want Jamendo as an additional English-language provider.
2. In one terminal, run `npm run dev:api`.
3. In another terminal, run `npm run dev` and open the Vite URL.

The API binds to `127.0.0.1:4174`; Vite proxies `/api` requests to it. Openverse and Internet Archive are the primary anonymous audio sources; Audius and configured Jamendo are queried as fallbacks. Audius uses its public API by default, and `AUDIUS_API_KEY` / `AUDIUS_BEARER_TOKEN` are optional. The API loads `.env` then `.env.local` at startup; restart the API after changing either file. `/api/health` reports feature availability without returning credentials.

Openverse and Internet Archive results require an explicit CC0, CC BY, CC BY-SA, or public-domain license claim; NC/ND results are excluded. Explicit or non-streamable tracks are not queued. Internet Archive results are labeled English only when its language metadata says English; other providers with no reliable language field remain unverified. MusicBrainz enrichment runs only for exact release IDs from provider metadata. Cover Art Archive images are shown only when the image response provides reusable license metadata.

`/api/catalog/stats` reports catalog records, unique title/artist pairs, streamable eligible tracks, artwork, confirmed-English count, and provider totals. Counts represent fetched provider metadata and streamability flags, not independent legal review or successful playback of every entry. Catalog results are cached in SQLite and expanded as searches/pages are browsed; provider APIs do not promise a fixed 10,000-song inventory.

## Lyrics transcription

Set `GROQ_API_KEY` in the local server `.env` to enable transcription. AI lyrics can be disabled with `ENABLE_AI_LYRICS=false`; audio is never transcribed automatically on Play. The user must request lyric search and explicitly consent for each track before audio is sent to Groq.

Uploads require the user to confirm they have permission to transcribe that file. Catalogue audio is eligible only for Jamendo or Internet Archive tracks with CC0, CC BY, or CC BY-SA metadata, plus an explicit server opt-in (`GROQ_ALLOW_JAMENDO_TRANSCRIPTION=true` or `GROQ_ALLOW_ARCHIVE_TRANSCRIPTION=true`). Set those flags only after verifying the provider's current terms permit processing. Audius and Openverse catalogue audio are not sent to Groq. The server resolves catalogue IDs itself, follows only HTTPS redirects within the provider domain, checks audio signatures, and rejects files over the configured size limit; it does not accept arbitrary audio URLs.

The default model is `whisper-large-v3`; `whisper-large-v3-turbo` can be selected with `GROQ_TRANSCRIPTION_MODEL`. Jobs are deduplicated by provider track ID, processed in a bounded queue, and subject to hourly and daily audio-duration limits. Results and job status are stored in the local SQLite database. The default 25 MiB audio limit (`TRANSCRIPTION_MAX_FILE_MB`) is not chunked: larger files are rejected. Only the server reads `GROQ_API_KEY`.

Transcription results remain marked as estimated. Returned Whisper timestamps are model-generated ASR timings, not forced alignment or verified lyric timing. Existing lyric records take priority; generated results are cached locally by exact provider track ID (uploads use their local track ID) and the server removes its temporary audio copy after processing.

On a new play, Songwrap checks the track's cached lyrics (including saved upload lyrics) and then tries LRCLIB using an exact artist/title match, duration within three seconds, and language agreement when track language is known. Playback waits up to 1.2 seconds by default; change this in Settings. If lyrics are still being fetched, playback starts without them and a matching late result is applied at the current audio position without restarting the track. Untimed text remains readable but is never assigned invented line or word timings. Synchronized templates use the existing global audio clock.

## Local data and configuration

- SQLite database: `data/songwrap.sqlite` (override with `SONGWRAP_DB_PATH`)
- Temporary transcription audio: `data/lyrics-audio` (override with `SONGWRAP_AUDIO_DIR`)
- Server host/port: `API_HOST` and `API_PORT`
- Server configuration template: `.env.example`

The `data/` directory and `.env` are git-ignored. Keep provider credentials in `.env` or `.env.local`, never in frontend settings or source control. Provider metadata includes license information when the provider supplies it; follow the applicable provider and track terms when using catalog streams.

## Checks

- `npm test` — provider, catalog, server lyric, and lyrics-service tests
- `npm run build` — TypeScript checks and production frontend build
- `npm run lint` — Oxlint
