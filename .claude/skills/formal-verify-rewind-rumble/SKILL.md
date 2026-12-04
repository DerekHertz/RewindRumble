---
name: formal-verify-rewind-rumble
description: Bounded-exhaustive verification of the Rewind Rumble server's blind-drop privacy, invite-token lifecycle, upload quotas, GM-guard/dual-port isolation, live-room seat ownership and live-show pacing, timer and spoiler safety, run against the real crates/server handlers. Use whenever a change touches crates/server/src/{submit,gm,security,store,upload,lib,files,model,lobby,show}.rs, the store lock, invite tokens, upload/quota logic, routing, or gm_guard; or when asked to "verify blind-drop isolation", "check token rotation races", or "prove the GM port can't be reached through the tunnel".
---

# Formal verification: blind-drop isolation, token lifecycle, quotas, GM guard

## What this checks, in plain words

The explorer runs the **real** `gm_app` / `submit_app` routers and handlers on a temporary data dir. It has no model and no mocks. It forces every interleaving within a stated bound and checks these properties after every one:

| ID | Property (one sentence) | Harm if broken |
| --- | --- | --- |
| P1 | A member's token can never create, change, overwrite or delete another member's records, files, selfie or avatar. | One relative tampers with or erases another's private submissions. |
| P2 | Every response to a member's token carries only that member's own data, and never another member's token. | Family privacy breach: someone sees another's private photos or answers. |
| P3 | Once the GM's rotate-token, delete-member or seed-demo request has completed, the old token never succeeds again. | A leaked link keeps working after the GM thinks it is closed. |
| P4 | Accounted upload bytes never exceed `disk_quota_bytes`. | Invited players can fill the host's disk. |
| P5 | No member exceeds `max_items_per_member` or `max_prompts_per_member`, or holds two answers to one survey question. | Quota bypass. |
| P6 | Files on disk match the records exactly. No orphan or dangling files, sizes match, and `tmp/` is empty once requests finish. `P6dir`: no `submissions/<id>/` remains for a deleted member. | Deleted data lingers on disk, or quota accounting drifts. |
| P7 | The store reloaded from disk equals the in-memory store. | State lost or resurrected on restart. |
| P8 | Invite tokens are unique, there is at most one invite per member, and no live invite exists for a non-member. | A deleted member's token could still resolve. |
| GG | No request on the submit listener, and no request on the GM listener that carries a tunnel, proxy or public indicator, ever reaches a GM handler. "Reaches" means it changes state, returns GM-only data, or returns 2xx. | Anyone with the tunnel URL runs GM Studio: reads every token and photo, deletes members. |
| GG (room) | `/api/room/info`, `/ws/room` and `/ws/gm` return 404 on the submit listener and 403 (canonical path) or 403/404 (any spelling) on the GM listener for every external context, with WebSocket upgrade headers attached, never changing room or store state. | Anyone with the tunnel URL drives the TV, kicks players or sees the roster. |
| RM1 | Seat ownership is a bijection: a seat's `active_conn_id` is a live connection that points back at it, and no two connections claim one seat. | Two phones control one toy; a dead socket "owns" a seat. |
| RM2 | Each roster seat is owned by the newest legitimate claimant. An old socket closing after a reclaim, a leave, or a kick never unseats someone else. Guest seats exist only while owned (or GM-added). | Grandma refreshes Safari and is booted when the old tab finally dies. |
| RM3 | The connection table equals the set of open, unrevoked sockets: a superseded or kicked socket leaves it in the same critical section, so its later frames (sent before the close landed) cannot re-claim or leave a seat. | Leaked connections; a stale tab steals the seat back. |
| RM4 | A superseded socket gets `kicked: reclaimed` + close, a GM kick gets `kicked: Removed by Game Master` + close, and nobody else is kicked. | Silent duplicate controllers, or random players booted. |
| RM5 | The snapshot (`players`, `rosterChoices`) shows exactly the owned seats as connected. | The TV shows the wrong people as present. |
| SH1 | The show is always in a legal phase/step pair. `revealData` appears only on reveal steps, a prompt is present whenever the step needs one, the round index is in range, and no frame panics the engine. | The TV or a phone renders an impossible screen, or the room dies mid-show. |
| SH2 | Room sockets (`/ws/room`, including forged GM frames) never change `version`, phase, step, round or scores. Only `/ws/gm` paces the show. | A cousin skips the act, reveals the answer or rewrites scores from a phone. |
| SH3 | No public frame (broadcast, direct reply or `/api/room/info`) carries an answer key before its reveal. That covers correct choices, sides, actual values, survey tallies, host cues and unstamped bingo cells. | Phones see the answer before voting. |
| SH4 | Answers come only from real, distinct seats, are never lost to reclaims, disconnects or other room ops, and scores never decrease within a run. | A refreshed phone loses its answer or its points. |
| SH5 | Every GM socket receives host cues for every new show version, and full-state frames (`snapshot`, `show-state`, `show-host-cues`) leave the server with strictly increasing `rev`. | The host runs the show without the answer key; a phone steps back to an old screen. |
| SH6 | `version` never decreases; a successful `show-start` / `show-reset-lobby` always bumps it; a pacing command (next, skip, reveal, unfreeze, force-launch) with a stale `expectVersion` changes nothing; a double-click advances once. | A double tap on Force Launch skips the switchboard AND the vault; a click from the last run fires in the new one. |
| SH7 | A frame from a superseded or kicked socket changes nothing: no seat claim, no answer, no co-op input. | A reloaded phone's old tab steals the seat back or answers for it. |
| SH8 | A reveal's `points` equal the scoreboard delta it caused (`{}` on a replayed round), and each visit to a round gets a fresh `roundId`. | The TV shows phantom points; an answer from the first visit lands in the replay. |
| SH9 | A reveal's `seatPicks` equal exactly the final accepted answers the GM saw just before it, with write-in text stripped, and stay frozen while the round sits revealed. While a round is open, `seatPicks` counts as an SH3 answer key. | The TV runs a chibi to an answer its player never gave, or a late TV shows different picks. |
| SH10 | The D-24 round timer: `roundTimer` exists only while a quiz round is open, a paused or stale countdown never fires, a due countdown or a finished 1.5 s all-in beat always reveals with exactly one version bump, pause and `+15s` never shrink the clock, and a timer command with a stale `expectVersion` changes nothing. | The show reveals while Grandma is still reading, or a timer from an earlier round skips the current one. |
| SH11 | D-26: `livePicks` exists only while an Act 3 Hot Seat vote is open and equals the recorded picks (Receipts and Freeze Frame stay secret). D-30 Act 4 Mission Control visibility: the TV, every unseated socket and `/api/room/info` get each order's holder, owner and countdown but no gadget and no order text/want; a seated phone gets only its own gadgets and the orders it owns or holds, with text/want only on the one it holds (an owner hears its order shouted, never reads it while 2+ phones are connected); every state carries its Mission Control visit (`missionVisit`, stamped when the stage opens, never reused, not even across a restart), switchboard moves must echo it, and a frame from an earlier visit written to a phone keeps that visit's label and only that visit's share; every switchboard move names the order it was made for (`orderId`), and it can complete only that order while it is still live on that gadget, so a move named for an order that has ended (or for none) completes nothing and costs nothing (a dial still turns); every Mission Control frame still queued for a phone (even after a GM skip to the vault) is cut down to that phone when written; GM cues name holders and counts, never order text or the wanted gadget's label. Fuel stays 0–100 (Power = Stability = fuel), the auto-advance beat runs iff the tank is full, a wrong move never drains fuel, and after a tick no order is owned or held by an offline seat; the auto-advance and auto-launch beats end only on a tick with one version bump, and the rocket never launches twice. | Phones see each other's Receipts picks before the reveal, the TV leaks an order (no shouting needed), an order strands on a dropped phone, a squeeze total queued for an order the server called off scores its replacement, or the co-op board skips a step or pays the team bonus twice. |
| SH12 | D-27 Act 3 Feud rounds (`who_wrote_that`, `survey_says`): while one is open, no public frame carries `livePicks`, the author ("Written by"), a vote count or total, a winner/majority id or any field beyond the open prompt shape. At the reveal the survey counts and total match the GM-approved bank, every seat that named ANY tied #1 answer (or the author) wins `CORRECT` with one fastest bonus, nobody else scores, the live tally equals the recorded picks, and a replayed round (`alreadyScored`) pays nothing. | Phones see who wrote a quote or the family's #1 before voting, or a tied #1 or a GM jump-back short-changes or double-pays someone. |
| SH13 | PR #82 sequence-acked dial sends: each dial's `dialAck`, as its owner's phone sees it, never goes down within a Mission Control visit; a `show-coop-input` dial frame whose `seq` is at or below the ack (repeated or late) changes nothing (not the knob, the ack, the order it names, the tank or the done/missed counts), even when it carries the order's wanted value; a frame at `dialAck + 1` from the dial's live owner on the switchboard is applied and acked. | A late echo or re-sent value undoes a newer tap, scores an order the player has moved past, or the phone never learns its send landed and its dial sticks. |

### How interleavings are forced (true to the code)

All shared state lives in `AppState.store`, a FIFO-fair `tokio::sync::Mutex<Store>` (`crates/server/src/lib.rs`). Every submit handler calls `authorize()` (`submit.rs`), which locks, resolves the token with `find_invite()` (`security.rs`), and **unlocks**. The handler then locks again. Uploads also unlock while streaming the body. Those unlocks are the only places another request can interleave, so the explorer places interlopers exactly there:

- **G1 (lock gap)**: between `authorize()` and the handler's next lock. The explorer holds the store lock, queues the victim request, queues one GM request, then releases. FIFO hand-off runs victim-authorize, then the GM request, then the rest of the victim. A self-check proves this placement on every run, using the rate limiter as a probe.
- **G2 (upload body window)**: after `upload_media`/`upload_selfie` have taken their item-limit and quota snapshot and are inside `upload.rs::receive_file`, and before `scrub()` and the commit lock. The body is streamed through a channel and paused. Each scenario confirms the victim is inside the window: a `tmp/*.part` file exists before anything else runs.

### Bounds (the scope of a pass)

- 2 members (Alice, Bob), each with 1 photo, 1 prompt and 1 selfie at the start. Limits: 2 items and 2 prompts per member. The quota leaves room for exactly one more photo plus half of one.
- 2 baseline survey answers too: Alice's custom answer on `unhinged-03`, Bob's on `feud-unhinged-04` (the live D-27 Unhinged deck ids; the retired `unhinged-04` is legacy-only).
- Alphabet of 40 operations, each a real HTTP request: 15 player ops per member (upload photo or selfie, answer or delete a prompt, update avatar, session, get selfie, get or delete own or other's photo, answer the survey, clear the survey answer on own or other's question) and 10 GM ops (rotate, delete member, delete media or prompt for each member, `seed-demo?force=true`, create member). Player ops use the token from the scenario start, so a rotated token is "old".
- Victims: all 15 of Alice's ops at G1 against each of 9 GM ops. Both uploads at G2 against every sequence of up to `--depth` ops (default 2, giving 1,640 sequences per upload). Total: 3,430 scenarios.
- Live room (`--mode room`, also part of `all`): the 3 room routes × the same path spellings × GET+HEAD × the 21 contexts (1,806 requests, with a localhost control that must reach the socket handler, 426 under `oneshot`, and get the roster from `/api/room/info` without any token). Seat ownership: every sequence of `--room-depth` (default `--depth + 3` = 5) ops over 10 ops (join-seat Alice from sockets c0/c1/c2, join-seat Bob from c1, join-guest from c2, leave from c0, close c0/c1/c2, GM kick Alice; any op by a socket after it was superseded or kicked models a frame it had already sent) = 100,000 sequences on the real `lobby::{register, room_message, gm_message, disconnect}`, checked after every step and after a teardown that closes every socket. Every engine op mutates room state in one lobby-lock critical section (store lock taken and released first), so these sequential orders cover all concurrent schedules, including "socket closed while its join waited for the lock" (`close` before `join`). Self-checks: reclaim-then-old-socket-closes passes, and seating a socket behind the model's back must trip RM2/RM5.
- Live show (`--mode show`, also part of `all`): `--show-seqs` (default 50,000) seeded-random sequences of `--show-len` (default 24) ops each, about 1.2M ops. Each sequence runs over an alphabet of 130 ops sent as real JSON frames through `lobby::handle_text` on a store holding a roster, receipts, survey answers, chat stats, a `bingo.json` in GM Studio's persisted shape (member-keyed map, FREE center) and a D-27 Feud bank built by the real importer validators (`feud::validate_*`): one Who Wrote That?! (author Alice, decoy Bob), one Survey Says! with a tied #1 (3/3/1 of 7) and one with a clear #1 (5/2/1 of 9, padded with a 0-vote decoy). They land at Act 3 rounds 1, 3 and 5. The lobby is `LobbyState::with_show_seed`, so decks are reproducible; production draws each run's shuffle nonce from the OS CSPRNG.
  - GM ops: start, next (including a stale `expectVersion`), reveal, skip, unfreeze, force-launch, a stale `expectVersion` and a same-version double-click on each of next/skip/reveal/unfreeze/force-launch, jump to each of the 7 phases (jumping back replays rounds), legacy `set-phase`, the bingo actions and reset.
  - Per-socket room ops: join, close, reopen (also after the server revoked the socket), right/wrong/text/stale answers, co-op input (the held order's right move from the owner's phone; a wrong move on an own gadget; and, for `orderId` scoping, the held order's right move named for an order that has ended or for none), a dial frame at `dialAck + 1`, `dialAck` and `dialAck - 1` (SH13), mash, react, emote, move and crown hat. Ops from a socket the server already revoked (superseded or kicked) are its buffered frames and must be inert (SH7).
  - Every GM command forged on `/ws/room`.
  - Six sequences in eight start from a seeded prefix that is already deep in Act 1, Act 3, Act 4, the bingo spotlight or an open Feud round (some with the tied #1 already split between seats, or on a jump-back replay of a scored Feud round). `answer-tie` picks the #1 answer tied with the host's `correctChoiceId`.
  - SH12 coverage gate: on runs with `--show-seqs >= 1,000` (the code's `seqs >= 1_000`), the run fails unless it counted at least 10 each of Feud reveals, true tied-#1 splits and Feud replays. A split counts only when two winning seats named two DIFFERENT tied #1 choice ids (two seats on the same tied answer do not count). Smaller smoke runs skip the gate.
  - SH13 coverage gate: on runs with `--show-seqs >= 10,000`, the run fails unless it counted at least 10 each of fresh dial frames acked, repeated/late dial frames judged, and late ones naming a live order (about 2 per 1,000 sequences, so smaller runs skip the gate). The self-check also runs a scripted control (both phones send fresh, repeated and late dial frames over 20 ticks; nothing may trip and a late frame naming a live order must be judged) and checks that `dial_stale_error` flags a moved knob and a completed order.
  - SH12 oracle (never the engine's word): while a Feud round is open, the WHOLE serialized frame each phone/TV receives (the room snapshot from `/api/room/info` and `snapshot`, `show-state`, direct acks and every other room message) is scanned recursively for spoiler keys (`livePicks`, `authorMemberId`, `authorName`, `voteCount(s)`, `surveyTallies`, `correctChoiceId(s)`, `winningChoiceIds`, `totalSurveyVotes`, `alreadyScored`, counts, totals, notes, picks, points), beside `prompt`, inside `choices` or anywhere else. The explorer keeps its own set of Feud rounds scored this run: the first reveal must say `alreadyScored: false` and pay exactly `CORRECT` per winner plus one `FASTEST_BONUS` to the winner whose latest accepted answer arrived first (arrival order observed op by op from the GM's recorded answers), with the scoreboard moving by exactly that; a replay must say `alreadyScored: true`, pay `{}` and move nothing. The live tally must have exactly one row per choice. Survey Says! boards are grounded in the fixture bank: every approved answer (e.g. "A cold", 1 vote) must be on the board exactly once with its bank count, and anything else is a 0-vote decoy. The open show, its `prompt` and each `choices[]` entry are held to a strict key ALLOWLIST (any other key, e.g. a planted `bank`, fails); "open" comes from the explorer's authoritative state (engine state + the GM's private cues), never a frame's `step`, so a `reveal`/`revealData` frame while the GM's round is open fails; choice ids and tally `choiceId`s must be unique and match one-to-one.
  - Every frame each socket receives is checked after every op.
  - Coverage is printed each run. It must show all 19 legal states, plus nonzero scoring transitions, mid-round reclaims and disconnects, forged GM frames, bingo reveals, frames from revoked sockets, stale/double clicks and replayed reveals.
  - Self-checks: a scripted walk through every act must pass, and the superseded socket's frames in it must be classified as revoked. Forging `revealData`, leaking a bingo cell, or broadcasting host cues must each trip the checker.
- GM guard: 23 GM routes × ~35 path spellings (`//`, `/./`, `/x/../`, `%2F`, `%5C`, `%67m`, `GM`, `;x=1`, `/api/submit/{token}/../../gm/…`, absolute-form URI, query) × GET+HEAD × 21 contexts (submit listener as tunnel, LAN and localhost; GM listener behind cloudflared, ngrok, Tailscale Funnel, nginx, RFC 7239 `Forwarded`, a public Host or a public peer IP). That is 19,194 requests. On the submit listener the canonical spelling of every GM route must be a plain 404 (not mounted), on top of "no 2xx, no state change, no GM data". The 23 routes include the 4 D-27 routes (`GET`/`PUT /api/gm/spice`, `POST /api/gm/forms-csv/preview`, `POST /api/gm/forms-csv/import` with a real import body) and the 4 Goal Bingo routes from `bingo::router`: `GET /api/gm/bingo`, `PUT` and `DELETE /api/gm/bingo/{memberId}`, and `POST /api/gm/bingo/{memberId}/cell/{index}/media` with a real PNG body. Each world starts with Alice's bingo card saved through the real handler, so the board holds GM-only data. Control requests prove that local GM access returns 200 with GM data, and that the D-27 writes from localhost return 2xx and persist (preview must not), so a pass cannot mean "everything was unreachable". D-27 controls check real JSON bodies: `GET /api/gm/spice` must report the store's tone; `PUT /api/gm/spice` to the other tone must echo it, read back through GET, and survive re-opening the data dir with `Store::open` (an in-memory-only update fails); `POST /api/gm/forms-csv/preview` must return the parsed columns, Alice matched and her answer as a Who Wrote That?! candidate (`200 {}` fails), and leave the full bytes of every file in the data dir unchanged. The sweep snapshot covers the store (settings, survey files, `feud-rounds.json`) and each file's length plus a hash of its contents.

## Run it

From the repo root (Windows):

```powershell
powershell -ExecutionPolicy Bypass -File verification/run.ps1            # full run, ~75s after the first build (~2 min)
powershell -ExecutionPolicy Bypass -File verification/run.ps1 --depth 1  # quick, ~30s
powershell -ExecutionPolicy Bypass -File verification/run.ps1 --mode gm-guard        # or --mode interleavings / --mode room (~8s) / --mode show (~11s)
```

On macOS or Linux, use `sh verification/run.sh` with the same arguments. Requires Rust (repo uses 1.94.1). The harness is a standalone crate, `verification/blind-drop-explorer`, with its own `Cargo.lock` (`--locked`). It depends on `crates/server` by path and builds into the repo's `target/`.

### Reading the result

- `RESULT: PASS (no new violations; N known finding(s) still open)` (exit 0): nothing regressed. The open findings are listed below and in `verification/blind-drop-explorer/known-findings.txt`.
- `NEW VIOLATIONS` (exit 1): your change broke a property, or exposed a new interleaving. Each entry gives the property, how many scenarios hit it, and the **shortest counterexample** as numbered steps with the route and handler for each request.
- `KNOWN FINDINGS NO LONGER REPRODUCING` (exit 1): a fix landed. Check that the fix is real (rerun, read the diff), then delete those lines from `known-findings.txt`.
- `HARNESS SELF-CHECK FAILED` (exit 1): the scheduling witness or a positive control failed, so the run proves nothing. Fix the harness before trusting any result.

### Real bug or modeling error?

1. Replay the counterexample by hand in a `#[tokio::test]` (pattern: `crates/server/tests/api.rs`, or copy `explore::execute` for G1/G2). If the real handlers misbehave, it is a **real bug**. Report it in the counterexample's words. Do not weaken the check and do not add the key to `known-findings.txt` to make the run pass.
2. It is a **modeling error** only if the harness asks for something the code never promised (for example, a new intended feature lets members see each other's items). Then update the property in `src/explore.rs::check` deliberately, and say so in the commit.
3. A self-check failure after your change usually means `authorize()` is no longer the handler's first critical section, or a handler gained a new `.await` between locks. Re-derive G1/G2 for the changed handler.

### Updating the verification when a change is intended

- New submit or GM route: add an `Op` variant in `src/world.rs` (`Op::alphabet`, `kind`, `actor`, `describe`, `World::prepare`). For a GM route, also add it to `routes()` in `src/guard.rs`.
- New handler that releases the store lock mid-request (any new `.await` between `lock()` calls): add a placement for that gap in `src/explore.rs::execute`.
- New per-member resource or limit: extend `check()` (P1/P4/P5/P6).
- New proxy or tunnel product the family may use: add its headers to `contexts()` in `src/guard.rs`.
- Then rerun. Move the sync commit below forward **only** after you have confirmed that the harness describes the code at the new commit.

## Coverage record

**Sync commit: `3312f08`** (master after PR #61, D-30 Shouted Orders; previous marker `318bc4b`). The verification was last confirmed to describe this code at that commit. If any file below changed after it (`git diff 3312f08 -- <file>`), re-read the changed functions against the harness before trusting a pass.

| File (crates/server/src/) | Functions covered | Properties |
| --- | --- | --- |
| `submit.rs` | `authorize`, `resolve`, `recheck`, `session`, `update_avatar`, `upload_selfie`, `get_selfie`, `upload_media`, `get_media_file`, `delete_media`, `create_prompt`, `delete_prompt`, `upsert_survey_answer`, `delete_survey_answer`, `router` | P1–P8, GG (not mounted under /gm) |
| `gm.rs` | `rotate_token`, `delete_member` (incl. survey-answer cleanup), `delete_media`, `delete_prompt`, `seed_demo`, `create_member` (as interlopers); every route in `router`, including `save_survey_questions` and `load_survey_preset`, as GG targets | P3, P6, P8, GG |
| `security.rs` | `find_invite` (P3/P8), `gm_guard`, `external_request_reason`, `is_local_host`, `is_local_ip` (GG); `RateLimiter::try_acquire` (G1 self-check only) | P3, GG |
| `store.rs` | `Store::open`, `disk_usage`, `media_count`, `prompt_count`, `member_dir`, `refresh_invite_stats`, `prune_survey_answers`, `atomic_write`, `save_*` (incl. `survey-questions.json` / `survey-answers.json`) | P4–P7 |
| `upload.rs` | `receive_file`, `scrub`, `Scrubbed::install`, `TempUpload::drop` | P4, P6 |
| `lib.rs` | `gm_app`, `submit_app` (which router mounts what, guard layering), `AppState` | GG, all |
| `files.rs` | `serve_upload` | P2 |
| `survey.rs` | `normalize_answer`, `answer_fits`, `prune_answers`, `preset` (via the submit/GM handlers above) | P1, P5, P7 |
| `model.rs` | `MemberRecord::to_api`, `MediaRecord::to_api` (token-scoped URLs) | P2 |
| `lobby.rs` | `register`, `room_message`, `gm_message`, `disconnect`, `snapshot`, `ownership`, `LobbyState::{claim, vacate, kick_conn, add_guest, snapshot, with_show_seed, bump_rev}`; `router` (GG room); `handle_text`, `show_room_message`, `show_gm_message`, `deck_source`, `send_host_cues`, `broadcast_show`, `broadcast_snapshot` (show). `connect`/`FrameGate` (per-socket ordering in `run_socket`) are covered by unit and WebSocket tests, not the explorer. | RM1–RM5, GG, SH1–SH13 |
| `show.rs` | `ShowEngine::{gm, submit_answer, coop_input, forget_seat, react, record_emote, record_hat, public_snapshot, host_cues}`, `ShowDeck::build`, `parse_bingo`, finale awards, the D-24 round timer and all-in beat (`lobby::advance_clock`), D-26 `livePicks` and the coupled switchboard, D-27 Feud rounds (`who_wrote_that`, `survey_says`), D-29 reveal auto-advance (`sync_timer`, `tick`), D-30 Mission Control (`MissionControl::{settle, apply_input, deal, recent_cap}`, `coop_input`'s expire → apply → deal order, `missionVisit`, `orderId`-scoped completion, `lobby::show_state_for` per-phone redaction) | SH1–SH13 |
| `bingo.rs` | `router` (`get_board`, `save_card`, `delete_card`, `upload_cell_media`) as GG targets, merged into `gm_app` under `gm_guard` | GG |

## Findings

None open at `3312f08`: `known-findings.txt` holds no keys and the run reports `RESULT: PASS (no violations)`. Every property (P1–P8, P6dir, GG) holds under every explored interleaving, spelling and context.

Fixed in `a186555` (GitHub issue #1), found at `b0fbc5a`. Each one has a regression test in `crates/server/tests/api.rs` that forces its interleaving and fails on the old code:

- **F1, P3: rotating a token did not stop requests already in flight.** `authorize()` validated the token and released the lock, and no handler re-checked it. Old counterexample: Alice's link starts a photo upload, the GM rotates her token (200), and the upload then commits with 200. Fix: every critical section after `authorize()` starts with `recheck()`, which requires the exact token to still resolve to the same member. Test: `rotation_in_the_lock_gap_stops_every_submit_handler` (G1, all 11 handlers including the survey upsert/clear) and `rotation_during_an_upload_body_rejects_the_commit` (G2).
- **F2, P4: the disk quota was checked against a stale snapshot.** Two uploads that each fit the free space could both commit, so usage reached 4352 against a quota of 4096. Fix: `upload_media`/`upload_selfie` re-check `disk_usage()` at commit against the exact scrubbed size. A replaced selfie counts only once. Over quota returns 507 and drops the temp file. Test: `disk_quota_is_rechecked_when_an_upload_commits`.
- **F3, P6dir: a deleted member's directory was recreated.** `persist()` wrote into `submissions/<memberId>/` before the commit lock. Fix: `scrub()` works only inside `tmp/`. `Scrubbed::install` creates the member directory and moves the file there under the commit lock, after the final checks pass. Selfies get a fresh file name, so the old file stays intact until the new record is saved. Test: `inflight_upload_never_recreates_a_deleted_members_directory`.

## Proof the check can fail (done at `b0fbc5a`, then reverted)

- Removing `&& m.member_id == member_id` from `submit.rs::delete_media` produced 13 new keys (P1, P6). Shortest counterexample: "Alice deletes Bob's photo: DELETE /api/submit/{Alice's token}/media/{Bob's item} → 200".
- Removing `.layer(middleware::from_fn(security::gm_guard))` from `lib.rs::gm_app` produced 234 new GG keys: every GM route under every external context. Example: "GET /api/gm/overview on the GM listener with `cf-connecting-ip` → 200: returned GM-only data".

After reverting both, the run returned to `PASS (19 known findings)`. If you change the harness, repeat at least one such scratch break before you trust it.

At `a186555`, removing the commit-time `recheck()` and quota check from `submit.rs::upload_media` produced 2 new keys, then was reverted. The keys were `P3|UploadMedia@G2|GmRotateToken` (63 scenarios) and `P4|UploadMedia@G2|-` (150 scenarios). G1 stayed covered by the snapshot-lock `recheck()`. After the revert, the run returned to `PASS (no violations)`. Note: the explorer's counterexample text still says "persist() writes the file". That step is now `scrub()` plus `install` under the lock.

Live room (Phase 2A): dropping the `active_conn_id == conn_id` check from `lobby.rs::disconnect` together with the `c.seat = None` bookkeeping on supersede produced `RM1|join-seat|-` (18,930 scenarios) with the 2-step counterexample "c1 joins Alice, c0 reclaims Alice", and the reclaim self-check failed. After reverting, `--mode room` returned to `PASS (no violations)`. (Restore a mutated file with a fresh mtime: `run.ps1` builds `--release`, and a backup copied back with its old mtime leaves the mutated binary in place.)

Live show (PR-B): each mutation below was run at 10k sequences and then reverted. After reverting, `--mode show` returned to `PASS (no violations)`.

| Mutation | Result |
| --- | --- |
| Attach `revealData` to open rounds | Caught as SH1 in 5,594 scenarios; the self-check also failed |
| Send host cues to every connection | Caught as SH3, e.g. `SH3\|show-jump-act:act5_wrapped_bingo` in 2,222 scenarios |
| Let `/ws/room` run GM show commands | Caught as SH2, e.g. `SH2\|room-forged:Reveal` in 328 scenarios |

PR #16 audit fixes: each mutation below was run at 10k sequences (`--mode show`, or `--mode room` where noted) and reverted; afterwards the full run returned to `PASS (no violations)`.

| Mutation | Result |
| --- | --- |
| Keep a superseded/kicked socket in `conns` (old `kick_conn`) | `--mode room`: RM3 (`RM3\|join-seat\|-` 18,438, `RM3\|kick-player\|-` 12,087) and the reclaim self-check; `--mode show`: the SH7 self-check fails |
| `show-start` / `show-reset-lobby` bump only when the snapshot changed | SH6: `SH6\|Reset\|-` (618), `SH6\|Start\|-` (216) |
| A replayed round's reveal shows the recomputed points | SH8: `SH8\|Next\|-` (2), `SH8\|Reveal\|-` (1) |
| Reuse the base `roundId` on every visit | SH8: `SH8\|Next\|-` (265), `SH8\|double-click:show-next\|-` (61) |
| Ignore `expectVersion` on `show-force-launch` | SH6: `SH6\|double-click:show-force-launch\|-` (219), `SH6\|stale:show-force-launch\|-` (160) |
| Broadcast snapshots without bumping `rev` | SH5 on every snapshot-producing op (e.g. `SH5\|JoinA\|-` 2,073) |

Goal Bingo guard (Wave 3A): moving `.merge(bingo::router(limits))` after the `gm_guard` layer in `lib.rs::gm_app` (so bingo routes skip the guard) made `--mode gm-guard` fail with GG keys on every bingo route. Example: "PUT /api/gm/bingo/{memberId} via GM listener with `x-forwarded-for: 192.168.1.5` → 200: changed persisted state". After the revert, `--mode gm-guard` returned to `PASS (no violations)`.

D-27 (explorer update): (1) scoring only `top` in `score_choice` (`AnswerKey::Feud { top, .. } if top == c`, so a tied #1 no longer wins) made `--mode show --show-seqs 10000` fail with SH12 in 289 scenarios ("winners [Bob] but the seats that named a #1 answer were {Alice, Bob}") plus the SH12 self-check. (2) Skipping `gm_guard` for paths containing `forms-csv` in `security.rs` made `--mode gm-guard` fail with 36 GG keys, e.g. `GG|gm/cloudflared|POST /api/gm/forms-csv/import`. After reverting both, the full run returned to `PASS (no violations)`. (3) PR #45 fix round: giving the fastest bonus to the LATEST correct answer in `score_choice` (`max_by_key` for `min_by_key`) made `--mode show --show-seqs 2000` fail with SH12 in 55 scenarios ("first reveal paid {…: 1000, …: 1100} … earn {…: 1100, …: 1000} (fastest bonus to the earliest correct)") plus the SH12 self-check; reverted.

Milestone upkeep 2026-12 (sync `318bc4b` → `3312f08`, issue #74): the harness already modelled D-29 and D-30 (updated in PRs #45, #61), but nothing checked PR #61 re-check 6's promise that a move completes only the order it names. New op `CoopMisnamed` (the held order's right move from the owner's phone, named for the newest finished order, or none) must leave `ordersDone` and fuel unchanged; the scripted D-30 control runs it against live orders. Mutation: matching any live order on the gadget in `MissionControl::apply_input` (dropping `o.id == order`) made `--mode show --show-seqs 10000` fail with `SH11|CoopMisnamed|-` in 19 scenarios ("a move named for an order that is not live completed one: 2 done / 28% -> 3 done / 42%") plus the SH11 control; reverted, and the full run returned to `PASS (no violations)`.

PR #82 (SH13, sequence-acked dial sends; checked at this PR's head on base `3312f08`): deleting the `seq <= dial_ack` early return in `show.rs::MissionControl::apply_input` (so a repeated or late dial frame is applied) made `--mode show --show-seqs 10000` fail with `SH13|dial-seq:Repeat|-` (176 scenarios; 3 steps: jump to Act 4, next, c0 sends its dial with `seq = dialAck` and the knob moves 8 -> 9) and `SH13|dial-seq:Stale|-` (156 scenarios). After the revert, `--mode show` (50,000 sequences) and `--mode gm-guard` returned to `PASS (no violations)`.

## Not covered (a pass says nothing about these)

- D-29's post-auto-advance guard (`auto_advanced_at`, `ShowGmCommand::steps_show`): for 3 s after an automatic Next, an unversioned next/skip/reveal/unfreeze is refused. The explorer sends unversioned `show-next` (op `Next`), so refusals inside the window happen, but no property says one must be refused: removing the guard would still pass. `show.rs` unit tests cover it.
- The submit listener's five exact-path icon routes (`lib.rs::submit_app`, PR #55) are read-only static files covered by `crates/server/tests/api.rs`; the GG sweep only proves GM routes stay unmounted there.
- The show is explored with random sequences, not exhaustively. Its wire timing (the 300 ms reaction cooldown, wall-clock fastest-finger) and the Finale award values are covered by `show.rs` unit tests and `crates/server/tests/show_ws.rs`, not by the explorer.

- The live room's socket tasks (`lobby.rs::run_socket`: select loop, `FrameGate` ordering after connect / lag resync, Origin check) and wire parsing are covered by unit tests and real-WebSocket tests in `crates/server/tests/{lobby,show_ws}.rs`, not by the explorer. The explorer checks the `rev` order frames are made in (SH5), not what each socket's gate lets through.
- Guest ballot pruning (`ShowEngine::forget_seat` on guest departure) is covered by unit and WebSocket tests; the explorer's show mode seats roster members only.
- Answer-order secrecy (the CSPRNG shuffle nonce) is a statistical property covered by `show.rs` unit tests, not by the explorer. Emote cooldowns, move clamping and guest name/cap rules are likewise test-covered only.

- The scrub-to-commit gap. A GM request that runs *during* `scrub()`'s file I/O is not placed deterministically; only "before scrub" (G2) is. `scrub()` touches only `tmp/`, and every check repeats under the commit lock, so this gap should be harmless.
- More than one paused upload at the same moment. Interlopers in G2 run to completion one at a time.
- The gap between `get_selfie`/`get_media_file` releasing the lock and `serve_upload` opening the file.
- I/O failures (failed fsync or rename) and crash or restart mid-request.
- The rate limiter (disabled during exploration), video uploads, EXIF stripping (`strip.rs`), and the chat parser.
- Raw TCP forwarders that add no headers and rewrite `Host` to localhost (`ssh -R`, `socat`) pointed at the GM port. They are indistinguishable from local traffic by design. The guard is defense in depth: never tunnel port 3001.
- More than 2 members, or more than `--depth` interloper ops. Run `--depth 3` (~81k scenarios, slow) for a deeper one-off check.
