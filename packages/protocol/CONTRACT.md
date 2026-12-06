# Rewind Rumble — Phase 1 HTTP & Security Contract

All JSON payloads use `camelCase` matching `packages/protocol/src/index.ts`.

## Dual-Port Security Isolation

The Rust server (`crates/server`) runs **two physically separate HTTP listeners**:

1. **GM + Local App Listener (`127.0.0.1:3001` by default, or LAN for game night)**
   - Serves `/api/gm/*`, `/api/health`, static web app, and GM media previews (`/api/gm/media/:id/file`).
   - **MUST reject** requests that carry external tunnel proxy headers (`cf-connecting-ip`, `x-forwarded-host` not matching localhost/LAN, and since #137 round 1 any `x-forwarded-for`/`x-real-ip`/`x-client-ip` or `forwarded: for=`, even a loopback value) on `/api/gm/*`, the live room and the GM pages (`/`, `/gm`, `/gm/studio`, `/tv`; #131) with `403 Forbidden`.
2. **Write-Only Submission Listener (`127.0.0.1:3002` by default — this is the ONLY port ever exposed via HTTPS tunnel!)**
   - Serves **ONLY** `/submit`, static frontend assets needed for `/submit`, `/api/health`, and `/api/submit/*`, plus (#131 guest play) `/play`, `/api/room/info` and `/ws/room`, each **only with the current room join code** in `?room=<code>`.
   - (#137 round 1) `/submit` serves the SPA only with a live `?invite=`; no invite → `400` HTML page "Oops — this link is missing a piece", an unknown or revoked one → `403` "This link doesn't open anymore". `/assets/*` needs a valid `?room=`/`?invite=` or the HttpOnly `rr_play`/`rr_submit` cookie (`SameSite=Lax`, `Path=/`, `Max-Age=43200`, `Secure` behind an https tunnel) set by a valid `/play` or `/submit`; otherwise `403 { code: "no_guest_session" }`. Rotating the join code retires `rr_play`; rotating or revoking the invite retires `rr_submit`.
   - `/api/gm/*`, `/ws/gm`, `/tv`, `/gm` and GM Studio MUST NOT even be mounted on port `3002` (returns `404`, with or without a code).
   - **Room join code** (#131): 8 Crockford base32 characters, OS-random, in memory only, never logged. A missing or wrong code → `403` (`/play` gets a small "Join link out of date" HTML page; the APIs get `{ code: "bad_room_code" }`). A recently rotated code (last 4, 10 min) → `403 { code: "code_rotated" }` and does not count as a guess. After 15 wrong codes from one client (the peer, or `cf-connecting-ip` from a loopback peer) → `429` `{ code: "rate_limited" }` with `Retry-After` (backoff 30 s doubling to 15 min); while the global cap (60 wrong codes a minute) holds, wrong codes get `429` but the exact current code is still admitted unless that client is locked out. Snapshots and `/api/room/info` on port 3002 carry `joinUrl: ""`. Code-carrying responses are `no-store` + `no-referrer`. Guest `/ws/room` also needs a same-origin `Origin` when one is sent.
   - `GET /api/gm/room-code` → `RoomCodeInfo` (`{ code, joinUrl, publicBaseUrl, guestPlayPath }`); `POST /api/gm/room-code/rotate` → a new `RoomCodeInfo`, and every socket that came in through port 3002 gets `kicked` with `KICK_REASON_CODE_ROTATED` ("The join code changed. Scan the QR on the TV again", exported from `src/lobby.ts`; guest phones stop reconnecting on it) and loses its seat, and that socket is closed before any later broadcast; a socket admitted under the old code is refused when it connects. GM port only, behind `gm_guard`.
   - `RR_PUBLIC_BASE_URL` (an `https://` origin with a public host, e.g. the tunnel's; no path, query, fragment or userinfo; loopback, private, link-local and CGNAT hosts refused) makes `joinUrl` (and the TV QR) `<public>/play?room=<code>`; unset, it stays the LAN `http://<host>:3001/play`.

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
- `PUT  /api/submit/:token/survey/:questionId` → JSON `UpsertSurveyAnswerRequest` → creates or replaces **this player's own** answer to one question → returns `SurveyAnswer` (see *Unhinged Survey* below)
- `DELETE /api/submit/:token/survey/:questionId` → clears **this player's own** answer (`404` if they have none)

`GET /session` includes `surveyQuestions` (the GM's deck, in order) and `mySurveyAnswers` — **strictly only this token's member's answers**. No route on port 3002 ever returns another member's survey answer.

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
- `POST   /api/gm/seed-demo` → loads fictional `content/demo/family.json` into local workspace for testing (never overwrites non-empty real data unless `?force=true`). Replacing the roster also clears every survey answer (the survey deck is kept).
- `PUT    /api/gm/survey/questions` → `SaveSurveyQuestionsRequest` (`{ questions: SurveyQuestionInput[] }`, the **full ordered deck**: add, edit, reorder and delete in one call; a question without `id` gets a server UUID) → returns `GmStudioOverview`
- `POST   /api/gm/survey/preset` → `LoadSurveyPresetRequest` (`{ preset: "unhinged" | "clean" }`) → replaces the deck with that starter deck → returns `GmStudioOverview`

`GET /api/gm/overview` includes `surveyQuestions` and every player's `surveyAnswers`. `DELETE /api/gm/members/:memberId` also deletes that member's survey answers **and** every "Most Likely To" pick that named them.

## Unhinged Survey

Persisted atomically in `RR_DATA_DIR` as `survey-questions.json` (the ordered deck) and `survey-answers.json` (one record per player per question). A missing or empty `survey-questions.json` starts as the 11-question **Unhinged** deck; a deck the GM emptied (`[]`) stays empty. Both starter decks live in `content/survey-presets.json` (shared by the server and Demo Mode); preset question ids are stable (`unhinged-01` … `unhinged-11`, `clean-01` … `clean-06`).

**Question rules** (`400 invalid_question` otherwise; at most 40 questions; ids `[A-Za-z0-9_-]{1,64}`, unique):

| `kind` | `choices` | `allowCustomAnswer` |
| --- | --- | --- |
| `wyr` (Would You Rather) | exactly 2 | forced `false` |
| `scenario` | 2–6 | as sent |
| `most-likely` (Most Likely To) | none — players pick a member from `familyChoices` | forced `false` |

Prompts are 1–280 characters, choices 1–140.

**Answer rules** (`PUT /api/submit/:token/survey/:questionId`): the token is resolved, rate limited (same per-invite bucket as every other submit write) and **re-checked under the store lock** that commits the write (`recheck`, invariant F1), so a rotation or deletion that completed first wins with `404`. Unknown token or `questionId` → `404`. Text is trimmed and control characters become spaces; `customAnswer` and `note` are ≤ 280 characters (`400 field_too_long`). Exactly one answer field must fit the question (`400 invalid_answer`):

- `wyr` → `selectedChoice` (index into `choices`)
- `scenario` → `selectedChoice` **or** `customAnswer` (only when `allowCustomAnswer`), never both
- `most-likely` → `targetMemberId` (an existing member; picking yourself is allowed)

`note` (the optional one-line defense / roast) is allowed on every kind. A `PUT` replaces the whole answer, so switching from a preset to a custom answer clears the preset.

**Keeping answers consistent:** whenever the deck or roster changes (`PUT /api/gm/survey/questions`, `POST /api/gm/survey/preset`, `DELETE /api/gm/members/:id`), answers whose question was removed or that no longer fit it (choice index out of range, kind changed, custom answers turned off, picked member deleted) are deleted. Loading a preset therefore clears the answers of a different deck, while reloading the active preset (same stable ids) keeps them.

## 2026 Goal Bingo (GM Port Only)

Per-member 5×5 goal cards (`packages/protocol/src/bingo.ts`). Persisted atomically in `RR_DATA_DIR/bingo.json` (`{ cards: { [memberId]: BingoCard }, media: { [mediaId]: … } }`; a missing file is an empty book). Every route is behind `gm_guard` and **not mounted on port 3002** (`404`).

- `GET    /api/gm/bingo` → `BingoBoardResponse` (`{ cards, summaries, familyTotals: { totalCompleted, totalBingos, totalCards, leaderMemberIds } }`)
- `PUT    /api/gm/bingo/:memberId` → `SaveBingoCardRequest` (`{ title?, cells }`, **exactly 25** cells, row-major) → `SaveBingoCardResponse` (`{ card, summary }`). Unknown member → `404`. Text is trimmed (CRLF → LF, other control characters → spaces); `text`, `progressNote` and `revisedFrom` ≤ 400 characters, `title` ≤ 120 (`400 field_too_long`); a blank title becomes `"<Name>'s <year> Bingo"`. A `mediaId` must be one of **this member's** proof photos (`400 unknown_media`); photos no longer referenced by the card are deleted.
- `DELETE /api/gm/bingo/:memberId` → removes the card and its proof photos → `{ ok: true }`
- `POST   /api/gm/bingo/:memberId/cell/:index/media` → `multipart/form-data` (`file`), `index` 0–24 (`400 invalid_cell`). Same magic-byte allow-list, HTML/SVG polyglot refusal and EXIF/GPS/XMP scrub as player uploads, **images only**, photo size limit and global disk quota. Stored as `bingo-media/<memberId>/<uuid>.<ext>`, attached to the square (an empty card is created if needed; the square's previous photo is deleted) → `SaveBingoCardResponse`. Served by `GET /api/gm/media/:mediaId/file`; never listed in `media` or visible to players.

**Summary rules** (`computeBingoSummary` in TS, `bingo::compute_summary` in Rust): a line (5 rows, 5 columns, the main diagonal `[0,6,12,18,24]`, the anti-diagonal `[4,8,12,16,20]`) is a bingo when every square is `completed` **or** a `freeSpace`. `completedCount` counts `completed` squares only, so a free space counts toward it only once checked. `revisedCount` counts squares with a non-blank `revisedFrom`. Family leaders have the most bingo lines, ties broken by most completed squares (none while nobody has progress).

`DELETE /api/gm/members/:memberId` also deletes that member's card and photos. `POST /api/gm/seed-demo` replaces every card with the fictional `content/demo/bingo.json` (next to `family.json`) and deletes all proof photos.

## Health Endpoint

- `GET /api/health` → `{ status: "ok", mode: "gm" | "submit-only", version: "0.1.0" }`

## Live Show (Phase 3/4, host-paced)

Types: `src/show.ts`. Engine: `crates/server/src/show.rs` (pure state machine), wired in `lobby.rs`. It runs over the Phase 2 sockets. `/ws/gm` is mounted ONLY on port 3001 (`404` on port 3002). Since #131, `/ws/room` and `/api/room/info` are also on port 3002, but only with the room join code (see Dual-Port Security Isolation).

**Seats over the public link** (#131): `join-seat` may carry `deviceKey` (the phone's own random key, kept in localStorage). A socket that came in through port 3002 takes a roster seat someone else holds only with that holder's `deviceKey`; otherwise it gets `{ type: "error", code: "seat_taken" }` and nobody is kicked. LAN sockets keep newest-claimant-wins (a reload takes the seat back and the old tab gets `kicked: reclaimed`). Because localStorage is per origin, a phone that switches between the LAN address and the public link counts as a different device.

**Phases and steps** (`showState.phase` / `showState.step`; `LobbySnapshot.phase` is derived from it):

| Phase | Steps |
| --- | --- |
| `lobby` | `idle` |
| `act1_receipts` | `intro` → (`prompt` → `reveal`)×N |
| `act2_freeze_frame` | `intro` → (`frozen` → `unfrozen_reveal`)×N |
| `act3_hot_seat` | `intro` → (`vote` → `reveal`)×N |
| `act4_save_2026` | `intro` → `stage1_switchboard` → `stage2_vault_launch` → `launched` |
| `act5_wrapped_bingo` | `intro` → (`over_under` → `over_under_reveal`)×N → `bingo_spotlight` |
| `finale_awards` | `podium` |

**Who can do what.** Only `/ws/gm` sockets can send `show-start`, `show-jump-act`, `show-next`, `show-reveal`, `show-skip`, `show-unfreeze`, `show-force-launch`, `show-bingo-action` and `show-reset-lobby`. These are not variants of the room message type, so `/ws/room` answers `invalid_message`. Seated room sockets can send `show-submit-answer`, `show-coop-input` and `show-react`, but these never change the phase, step, `version` or scores; players never advance the show. The legacy GM `set-phase` is treated as `show-jump-act`. Lobby play (`move`, `jump`, `emote`, `swap-hat`, `set-qr-snapped`) works in every phase (D-18).

**Spoiler safety.** `ShowPrompt` has no answer field. Answer keys exist only in `revealData`, which is present only on reveal steps, and in `show-host-cues`, which is sent only to `/ws/gm` sockets. Bingo cells stay `hidden` until the GM stamps the card or spotlights the cell.

**Pacing.** `version` bumps when a GM command changes the public snapshot, and always on `show-start` and `show-reset-lobby` (a restart into an identical Act 1 intro is still a new run), so it never goes backwards. If a command fails, the engine rolls back. `show-next`, `show-skip`, `show-reveal`, `show-unfreeze` and `show-force-launch` accept an optional `expectVersion`; when it doesn't match, the server answers `stale_version` instead of acting, so a double click (or a click queued against the previous run) acts only once. Send it on Force Launch: a double tap then skips the switchboard or launches the vault, never both.

**Ordering.** `snapshot`, `show-state` and `show-host-cues` carry `rev`, a room revision that increases with every such frame the server makes. A socket is never sent a full-state frame older than one it already got (the snapshot on connect or after a lag resync is not followed by the stale backlog); clients may drop any frame whose `rev` is not newer than the last of its kind.

**Answers and scoring.** Answers are keyed by seat (member id), so they survive a reclaim. A socket superseded by a reclaim or kicked by the GM is revoked at once: frames it already sent can't re-claim the seat or answer. Re-submitting before the reveal replaces the answer privately (an ack and fresh GM cues, no `show-state` broadcast, since `answeredSeatIds` didn't change) and counts as that seat's latest answer for the fastest-correct bonus; after the reveal the server answers `answers_closed`. A guest who leaves before the reveal takes their ballot with them. `roundId` names one visit to a round: replaying a round (the GM jumped back) issues `…#v2`, and an answer for an earlier visit gets `stale_round`, as does any other wrong `roundId`. Choice order and the Over/Under line direction come from a per-run OS-random nonce, so a `roundId` says nothing about the answer. Each round is scored once per run, and `revealData.points` is exactly what that reveal added to `scores` (a replayed round shows `{}` and `alreadyScored: true`):

| Rule | Points |
| --- | --- |
| Correct | 1000, plus 100 for the fastest correct answer |
| Majority (rounds with no single right answer: crowd picks and Hot Seat) | 500 |
| Correct Over/Under side | 500, plus 100 for the fastest correct answer |
| Participation (text answers) | 100 |
| Act 4 contributors | 300 (150 when the GM force-advanced the stage) |

**Deck.** The deck is built from the store when the show starts or the GM jumps to an act, and each act falls back to built-in rounds when its source is empty:

- Act 1: Receipts photos and videos (who submitted it / guess the caption) plus prompts.
- Act 2: Freeze Frame videos.
- Act 3: Unhinged Survey questions.
- Act 5: chat-stat Over/Unders. The line is always `n + 0.5`; counts are capped at 2^50 so lines and award values stay exact.
- Goal Bingo cards: read from `RR_DATA_DIR/bingo.json` when that file exists, in GM Studio's saved shape (`{ cards: { [memberId]: BingoCard }, media }`) or as an array of cards (`content/demo/bingo.json`). `completed` cells count as goals crushed; a `freeSpace` cell always completes a line but is never a goal, and the spotlight marks it `freeSpace: true`.

The Finale's awards are computed deterministically from the run.

**Errors** (`{ type: "error", code, message }`): `show_not_running`, `deck_unavailable`, `stale_version`, `wrong_step`, `stale_round`, `answers_closed`, `invalid_answer`, `invalid_input`, `not_your_control`, `unknown_member`, `bad_cell`, `not_seated`, `invalid_message`.
