# Rewind Rumble — Phase 1 HTTP & Security Contract

All JSON payloads use `camelCase` matching `packages/protocol/src/index.ts`.

## Dual-Port Security Isolation

The Rust server (`crates/server`) runs **two physically separate HTTP listeners**:

1. **GM + Local App Listener (`127.0.0.1:3001` by default, or LAN for game night)**
   - Serves `/api/gm/*`, `/api/health`, static web app, and GM media previews (`/api/gm/media/:id/file`).
   - **MUST reject** requests that carry external tunnel proxy headers (`cf-connecting-ip`, `x-forwarded-host` not matching localhost/LAN) on `/api/gm/*` with `403 Forbidden`.
2. **Write-Only Submission Listener (`127.0.0.1:3002` by default — this is the ONLY port ever exposed via HTTPS tunnel!)**
   - Serves **ONLY** `/submit`, static frontend assets needed for `/submit`, `/api/health`, and `/api/submit/*`.
   - `/api/gm/*` MUST NOT even be mounted on port `3002` (returns `404`).

## Submission Endpoints (Mounted on Port 3002 AND Port 3001)

Every `/api/submit/:token/*` route validates `token` in constant time against non-revoked invites in `content/local/invites.json`. Invalid/revoked token → `404 Not Found` (never leak valid member existence).

- `GET  /api/submit/:token/session` → `SubmitSessionResponse`
- `PUT  /api/submit/:token/avatar` → JSON `UpdateAvatarRequest` → returns `FamilyMember`
- `POST /api/submit/:token/avatar/selfie` → `multipart/form-data` (`file`) → validates magic bytes (image only, <= 10MB), strips EXIF, saves to `content/local/submissions/<memberId>/selfie.<ext>` → returns `FamilyMember`
- `GET  /api/submit/:token/avatar/selfie` → serves ONLY this token's own selfie
- `POST /api/submit/:token/media` → `multipart/form-data` (`file`, optional `caption`, optional `triviaPrompt`) → validates magic bytes (`jpeg/png/webp/heic/mp4/mov/webm`), enforces size limits (20MB photo / 100MB video) & per-member quota (default 15), strips EXIF GPS from photos, saves with UUID filename → returns `SubmissionItem`
- `GET  /api/submit/:token/media/:itemId/file` → serves file **ONLY if `item.memberId == token.memberId`** (otherwise `404`)
- `DELETE /api/submit/:token/media/:itemId` → deletes file & record **ONLY if owned by token's member**
- `POST /api/submit/:token/prompts` → JSON `CreatePromptRequest` → returns `PromptSubmission`
- `DELETE /api/submit/:token/prompts/:promptId` → deletes **ONLY if owned by token's member**

## GM Studio Endpoints (Mounted ONLY on Port 3001 — Localhost Only)

- `GET    /api/gm/overview` → `GmStudioOverview`
- `POST   /api/gm/settings` → `{ eventTitle?: string, year?: number, blindBoxMode?: boolean, tunnelSubmitBaseUrl?: string | null }` → returns `GmStudioOverview`
- `POST   /api/gm/members` → `CreateMemberRequest` → creates member + 256-bit invite token → returns `{ member, invite }`
- `POST   /api/gm/members/:memberId/rotate-token` → rotates invite token → returns `InviteRecord`
- `DELETE /api/gm/members/:memberId` → deletes member & revokes invite
- `PATCH  /api/gm/media/:itemId` → `ModerateItemRequest` → returns `SubmissionItem`
- `GET    /api/gm/media/:itemId/file` → streams original uploaded photo/video (with Range support for video seeking!)
- `GET    /api/gm/members/:memberId/selfie` → streams member's selfie image
- `DELETE /api/gm/media/:itemId` → deletes submission
- `PATCH  /api/gm/prompts/:promptId` → `ModerateItemRequest` → returns `PromptSubmission`
- `DELETE /api/gm/prompts/:promptId` → deletes prompt
- `POST   /api/gm/chat-stats/parse` → `multipart/form-data` (`file`, `format`: `"whatsapp" | "imessage-csv" | "discord-json" | "generic-csv"`, optional `year`) → runs deterministic local `chat-parser` crate in memory (does NOT store raw chat log!), saves ONLY aggregate `ChatStatsSummary` to `content/local/chat-stats.json` → returns `ChatStatsSummary`
- `POST   /api/gm/seed-demo` → loads fictional `content/demo/family.json` into local workspace for testing (never overwrites non-empty real data unless `?force=true`).

## Health Endpoint

- `GET /api/health` → `{ status: "ok", mode: "gm" | "submit-only", version: "0.1.0" }`
