# SONO (Songwrap) — Security Audit & Remediation Report

**Audit Date:** December 21, 2026  
**Repository:** `Honey-Singh716/SONO` (`songwrap` npm workspaces monorepo)  
**Backend Architecture:** Native Node.js `node:http` (`backend/src/server.ts`, `backend/src/app.ts`) — *not Fastify or Express*  
**Databases:** SQLite (`node:sqlite` for local fallback, sessions, and universal catalog) + Supabase Postgres & Storage (`backend/src/database/supabase.ts`, `userStore.ts`, `mediaStore.ts`)

---

## A. Executive Summary

- **Overall Security Status:** **Hardened & Passing** (pinned to patched Node.js `24.24.0 LTS`, zero npm dependency vulnerabilities, and application-level input/header/rate-limit gaps remediated).
- **Total Issues Discovered:** **9** (1 environment runtime exposure on local `v26.3.0` for `CVE-2026-143945`, 1 unpinned Node.js runtime range allowing unpatched `22.x`/`24.x`/`26.x`, 7 application-level hardening gaps).
- **Total Issues Fixed in Code & Config:** **8** (all 7 code/input/header/rate-limit/runtime-pinning issues fixed in repo + pre-parse JSON depth defense added against `CVE-2026-143945`).
- **Remaining Unresolved / Manual Actions:** **1 runtime action + 3 operational notes** (local developer machine still runs `node v26.3.0` until switched to `24.24.0 LTS`; Render/Vercel environment settings must be confirmed; live Supabase end-to-end sync test requires live credentials).
- **Severity Breakdown (Actual SONO Exposure):**
  - **Critical:** 1 *local-dev-only* (`CVE-2026-143945` affects local `node v26.3.0`; **NOT AFFECTED** on Node `24.24.0 LTS`; additionally mitigated by pre-parse JSON nesting-depth guard).
  - **High:** 4 upstream Node.js Dec 9 CVEs (`CVE-2026-143941`, `143942`, `143943`, `143948`) — all **NOT APPLICABLE** in SONO's code paths and **VERSION FIXED** once running Node `24.24.0 LTS`.
  - **Medium:** 3 application findings fixed (auth phone-check enumeration rate limit, unvalidated `PUT /api/v1/lyrics/:trackId` payload structure, unpinned Node.js deployment/CI runtime).
  - **Low:** 4 application hardening findings fixed (`__proto__`/deep-nesting guard on JSON bodies and `X-Upload-Meta`, strict `Range` header validation on external audio proxy, `removeTracksFromPlaylist` ID sanitization, baseline `Content-Security-Policy` + production `Strict-Transport-Security` headers).

---

## B. Node.js CVE Assessment

Official advisories reviewed:
- **December 9, 2026 Security Releases** (`v24.24.0 LTS`, `v22.24.0`, `v26.15.0`)
- **December 17, 2026 V8 `JSON.parse()` Vulnerability** (`v26.15.1` fixed; `26.0.0–26.15.0` and `27.0.0-alpha.0.0.0–27.0.0-alpha.0.3.0` affected; `22.x` and `24.x` unaffected)

| CVE | Severity | Affected in SONO? | Evidence | Action |
|---|---|---|---|---|
| **CVE-2026-143941** (HTTP/2 `stream.respondWithFD` UAF) | High (CVSS 7.5) | **NOT APPLICABLE** (code) / **VERSION FIXED** on `24.24.0` | Backend uses `node:http` (`createServer` in `backend/src/server.ts`). Zero imports of `node:http2` or calls to `respondWithFD`. | Pinned runtime to `>=24.24.0 <25.0.0` (`.nvmrc`, `package.json`, `ci.yml`). |
| **CVE-2026-143942** (TLS 1.2 renegotiation client-cert bypass) | High (CVSS 7.5) | **NOT APPLICABLE** (code) / **VERSION FIXED** on `24.24.0` | Render/Vercel terminate TLS externally; backend does not run `tls.createServer` with `requestCert: true` + `rejectUnauthorized: false`. | Pinned runtime to `>=24.24.0 <25.0.0`. |
| **CVE-2026-143943** (`tls.checkServerIdentity` bracketed IPv6 literal) | High (CVSS 7.4) | **NOT APPLICABLE** / **VERSION FIXED** on `24.24.0` | All outbound external fetches pass through `assertSafeExternalTarget` (`backend/src/security/ssrf.ts`), which blocks IP literals and `[ipv6]` hostnames via `isBlockedHostname` / `isPrivateIpAddress`. | Pinned runtime to `>=24.24.0 <25.0.0`. |
| **CVE-2026-143948** (Crypto encrypted PEM prompt DoS) | High | **NOT APPLICABLE** / **VERSION FIXED** on `24.24.0` | `backend/src/security/crypto.ts` only uses `scrypt`, `randomBytes`, `createHash`, and `timingSafeEqual`. No user-supplied PEM keys are passed to `createPublicKey`/`createPrivateKey`. | Pinned runtime to `>=24.24.0 <25.0.0`. |
| **CVE-2026-143945** (V8 `JSON.parse()` UAF on deeply nested malformed JSON) | Critical (CVSS 9.8) | **AFFECTED on local `v26.3.0`** / **NOT AFFECTED on `24.24.0 LTS`** | Local dev runs `node v26.3.0` (`26.0.0–26.15.0`). SONO calls `JSON.parse()` on HTTP bodies in `backend/src/utils/http.ts` and `x-upload-meta` in `backend/src/modules/uploads/uploads.routes.ts`. Node `24.x` (`24.24.0`) uses an unaffected V8 branch. | 1) Pinned engines/CI to `>=24.24.0 <25.0.0`. 2) Added pre-parse nesting-depth guard (`MAX_JSON_NESTING_DEPTH = 32`) + prototype-key rejection in `parseSafeJsonObject` before calling `JSON.parse()`. |
| **CVE-2026-144275 / 144276** (Proxy auth redaction & HTTP identity reuse, bundled in Dec 9 release) | Medium | **NOT APPLICABLE** / **VERSION FIXED** on `24.24.0` | No custom `node:http` proxy agent credentials or `checkServerIdentity` overrides on shared agent pools. | Covered automatically by pinning `>=24.24.0 <25.0.0`. |

---

## C. Dependency Audit

- **`npm audit --json` result:** **0 vulnerabilities** (`info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0` across 117 dependencies: 31 prod, 87 dev, 68 optional).
- **Framework note:** SONO does **not** install Fastify or Express (`package.json` / `backend/package.json` only depend on `@supabase/supabase-js: ^2.120.1`, dev `@types/node`, `typescript`).
- **Workspace lockfile status:** `package-lock.json` is intact and clean. Minor/patch updates available in `npm outdated` (`@supabase/supabase-js` `2.120.1 -> 2.121.0`, `vite` `8.4.3 -> 8.4.5`, etc.) are non-security updates and were intentionally not churned to avoid unnecessary breaking changes.

---

## D. Application Code Audit & Remediations

| # | Location | Root Cause | Exploitation Condition | Fix Implemented |
|---|---|---|---|---|
| 1 | `package.json`, `backend/package.json`, `.github/workflows/ci.yml`, `README.md` | Root `package.json` & repo lacked Node engine pin / `.nvmrc`; `backend/package.json` allowed `>=22.13.0` (vulnerable `22.x`/`24.x`/`26.x`); CI specified floating `'24'`; README recommended `Node.js 26`. | Deploying/running on unpatched Node `<24.24.0` or vulnerable `26.0.0–26.15.0` exposes runtime to Dec 9 CVEs and/or `CVE-2026-143945`. | Pinned `"engines": { "node": ">=24.24.0 <25.0.0" }`, added `.nvmrc` (`24.24.0`), pinned CI to `'24.24.0'`, updated README. |
| 2 | `backend/src/utils/http.ts` (`readJsonBody`) & `backend/src/modules/uploads/uploads.routes.ts` (`x-upload-meta`) | Direct `JSON.parse()` without pre-parse structural depth bounds or prototype-pollution key checks (`__proto__`, `constructor`, `prototype`); `x-upload-meta` lacked explicit byte cap before parsing. | On Node `26.0.0–26.15.0`, deeply nested malformed JSON reaches V8 `JSON.parse()` (`CVE-2026-143945`). Prototype keys could survive object spreads. | Implemented `parseSafeJsonObject` with character-level pre-parse bracket depth check (`MAX_JSON_NESTING_DEPTH = 32`), 16 KB `x-upload-meta` cap, and reviver rejection of `__proto__`/`constructor`/`prototype`. |
| 3 | `backend/src/middleware/rateLimit.ts` | `/api/v1/auth/check-phone` fell into the default 180 req/min `'api'` bucket instead of the 15 req/min `'auth'` bucket. | Faster enumeration of registered phone numbers. | Added `path.includes('/auth/check-phone')` to the strict `15 req/min` `'auth'` bucket. |
| 4 | `backend/src/modules/lyrics/lyrics.routes.ts` (`PUT /api/v1/lyrics/:trackId`) | Stored `body.lines`, `source`, `status`, `language`, `confidence` without structural/range validation; unbounded line/word counts. | Authenticated user could persist malformed timestamps or oversized/non-string lyric objects into `private_lyrics`. | Added strict schema validation (`sanitizeLyricLinesInput`, max 2000 lines, valid `0 <= start <= end <= 86400`, bounded strings/words, valid enums & `trackId` length <= 200). |
| 5 | `backend/src/modules/catalog/catalog.routes.ts` (`proxySafeExternalStream`) | Forwarded arbitrary `request.headers.range` string directly to external upstream CDN fetches. | Malformed or abusive `Range` header values passed through backend proxy. | Validated `Range` header strictly against `/^bytes=\d+-\d*$/i` or `/^bytes=-\d+$/i` before forwarding. |
| 6 | `backend/src/modules/playlists/playlists.service.ts` (`removeTracksFromPlaylist`) | Passed raw `trackIds` array directly to `store.deletePlaylistTracks` without checking array/element types. | Non-array or non-string `trackIds` triggering unexpected runtime errors. | Validated `Array.isArray(trackIds)` and sanitized unique trimmed strings (1..200 chars, max 500 items). |
| 7 | `backend/src/middleware/securityHeaders.ts` | Omitted baseline `Content-Security-Policy` for API responses and `Strict-Transport-Security` header in production. | Missing defense-in-depth browser framing/content restrictions & HSTS enforcement on API origin. | Set `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` on all API responses and `Strict-Transport-Security: max-age=31536000; includeSubDomains` when `NODE_ENV === 'production'`. |

---

## E. Files Modified / Created

| File | Change | Reason & Security Benefit | Compatibility Impact |
|---|---|---|---|
| `backend/src/utils/http.ts` | Added `assertJsonNestingDepth`, `parseSafeJsonObject`, used in `readJsonBody`. | Stops deep-nesting V8 `JSON.parse` payloads (`CVE-2026-143945`) and prototype-pollution keys before/during parsing. | Rejects >32-level nested JSON or `__proto__` keys with HTTP `400`; zero impact on SONO payloads. |
| `backend/src/modules/uploads/uploads.routes.ts` | Validated `X-Upload-Meta` length (<=16 KB) and parsed via `parseSafeJsonObject`. | Protects upload metadata header against deep JSON / prototype key attacks. | Rejects malformed/oversized metadata headers with HTTP `400`. |
| `backend/src/middleware/rateLimit.ts` | Added `/auth/check-phone` to strict `15 req/min` `auth` limiter. | Throttles phone enumeration attempts. | Normal sign-in/signup flow unaffected (<15 requests/min per IP). |
| `backend/src/middleware/securityHeaders.ts` | Added `Content-Security-Policy` (`default-src 'none'; frame-ancestors 'none'`) and prod `Strict-Transport-Security`. | Prevents framing/script execution on API responses and enforces HTTPS on Render. | None (APIs serve JSON and audio streams). |
| `backend/src/modules/catalog/catalog.routes.ts` | Regex-validated forwarded `Range` header in stream proxy. | Prevents malformed header forwarding in SSRF-guarded audio proxy. | Standard browser byte-range seeking (`bytes=0-`, `bytes=100-200`) works identically. |
| `backend/src/modules/lyrics/lyrics.routes.ts` | Added `sanitizeLyricLinesInput` & field validation on `PUT /api/v1/lyrics/:trackId`. | Prevents corrupted/malformed lyric JSON persistence. | All valid `LyricLine[]` structures (`time` bounds & text) remain valid. |
| `backend/src/modules/playlists/playlists.service.ts` | Added array/element sanitization in `removeTracksFromPlaylist`. | Prevents invalid body payloads reaching DB delete loop. | None for valid `string[]` requests. |
| `backend/tests/security-and-isolation.test.ts` | Added regression test covering depth guard, `__proto__` rejection, lyrics validation, security headers, and `/auth/check-phone` rate limit. | Continuously verifies all new security controls in CI. | Test-only. |
| `package.json`, `backend/package.json`, `.nvmrc`, `.github/workflows/ci.yml`, `README.md` | Pinned Node.js to `24.24.0 LTS` (`>=24.24.0 <25.0.0`). | Eliminates vulnerable `26.0.0–26.15.0` and pre-patch `<24.24.0` runtime risk in CI/Render. | Developers on Node 26 should switch to `24.24.0 LTS`. |

---

## F. Verification Results (Post-Final-Edit)

- **`npm audit --json`:** Passed (`0` vulnerabilities across `117` dependencies).
- **`npm ls --depth=0`:** Clean dependency tree across `@songwrap/backend`, `@songwrap/frontend`, `@songwrap/shared`.
- **`npm run typecheck` (`tsc -p tsconfig.app.json --noEmit` & `tsc -p tsconfig.json --noEmit`):** **Passed (0 errors)**.
- **`npm run lint` (`oxlint`):** **Passed with 0 errors** (`Found 33 warnings and 0 errors. Finished in 473ms on 104 files with 116 rules` — all warnings are pre-existing React Compiler/unused-var lints in `frontend/src/`).
- **`npm test`:**
  - **Backend (`@songwrap/backend`):** **45 passed, 0 failed, 1 skipped** out of 46 tests (including all SSRF, auth/CSRF, brute-force PIN lockout, universal catalog isolation, private upload isolation, and the new hardening test suite; 1 live Supabase test skipped cleanly because `SONO_LIVE_SUPABASE=1` + live Supabase env vars are not set).
  - **Frontend (`@songwrap/frontend`):** **6 passed, 0 failed, 0 skipped** out of 6 tests.
- **`npm run build` & `npm run build:backend`:** **Passed** (`vite build` succeeded in `4.04s`, backend `tsc` succeeded with 0 errors).

---

## G. Remaining Risks & Existing Controls Verified

1. **Local Machine Runtime:** This development workstation still has **Node.js `v26.3.0`** installed globally (`node --version`). While the pre-parse JSON depth guard protects `readJsonBody` and `x-upload-meta`, the local workstation binary should still be updated/switched to **`24.24.0 LTS`** (matching `.nvmrc`) or `26.15.1+`.
2. **Untracked Root Archive & Local Env:** `.env` and `backend.zip` exist in the local workspace root and were verified **untracked by git** (`git ls-files` only tracks `.env.example`). Ensure `.env` keys are never shared and remove `backend.zip` if no longer needed so stale code snapshots are not left on disk.
3. **In-Memory Rate Limiter Scope:** `backend/src/middleware/rateLimit.ts` uses an in-memory `Map`, which is effective for a single Render instance (`max 15 auth req/min`) but resets on restart and does not share counters across horizontally scaled replicas.
4. **Live Supabase Check:** `live supabase sync` was skipped in offline tests; run with `SONO_LIVE_SUPABASE=1` and staging Supabase credentials after deploying to verify RLS and Storage signed-URL behavior end-to-end.
5. **Confirmed Existing Protections Intact:**
   - Auth uses `scrypt` (`N=16384`) + timing-safe comparison, `HttpOnly` + `SameSite=Lax` cookies, CSRF header token (`X-CSRF-Token`), and per-user DB isolation (`user_id` filters + Supabase RLS default-deny).
   - SSRF protection (`assertSafeExternalTarget`) blocks loopback/private/link-local IPv4 & IPv6 literals, non-HTTPS protocols, credentials in URLs, and validates DNS resolution and redirects.
   - Uploads verify magic bytes (audio containers & PNG/JPEG/WebP artwork), reject SVG/scripts, cap sizes, and use `safeStoragePath` against directory traversal.

---

## H. Deployment Instructions (Render, Vercel, GitHub)

1. **Render (Backend Web Service):**
   - Render respects `.nvmrc` (`24.24.0`) and `package.json` `"engines": { "node": ">=24.24.0 <25.0.0" }`. Trigger a **Clear Build Cache & Deploy** on Render after pushing these commits and verify the build log prints `Using Node version 24.24.0`.
   - Ensure `NODE_ENV=production`, `FRONTEND_ORIGIN=https://<your-vercel-domain>` (exact HTTPS origin, no `*`), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `DATA_DIR` (persistent disk path) are configured in Render Environment Variables.
2. **Vercel (Frontend):**
   - Set **Node.js Version** in Project Settings → General to **24.x** (matching `engines`).
   - Confirm `VITE_API_BASE_URL` points to your HTTPS Render backend API URL (`/api/v1`) and **no secrets** (`GROQ_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) use `VITE_` prefixes.
3. **GitHub:**
   - Push changes including `.github/workflows/ci.yml` (now pinned to `node-version: '24.24.0'`). Wait for CI green check.
4. **Local Development:**
   - Switch local Node to `24.24.0` (e.g., `nvm install 24.24.0 && nvm use 24.24.0` or Node.js 24.24.0 installer).
