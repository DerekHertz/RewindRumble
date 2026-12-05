---
name: formal-verify-rewind-rumble
description: Bounded-exhaustive verification of the Rewind Rumble server's blind-drop privacy, invite-token lifecycle, upload quotas, GM-guard/dual-port isolation, live-room seat ownership and live-show pacing, timer and spoiler safety, run against the real crates/server handlers. Use whenever a change touches crates/server/src/{submit,gm,security,store,upload,lib,files,model,lobby,show}.rs, the store lock, invite tokens, upload/quota logic, routing, or gm_guard; or when asked to "verify blind-drop isolation", "check token rotation races", or "prove the GM port can't be reached through the tunnel".
---

Run instructions: [verification/README.md](../../../verification/README.md).

A pass covers only the explored bounds and modeled properties. Review changed
handlers against the oracle, especially new routes, resources and awaits between
store locks. Hashes, old sync commits and a passing run do not certify that mapping.

Replay a counterexample against the real handlers before calling it a model error.
Do not weaken an oracle or add a known-finding key merely to make a run pass.
Change an intended property deliberately and disclose the changed guarantee.
Preserve failures and bounds in the receipt; a setup or self-check failure proves
no product property. No pass grants deployment, publication or owner approval.

## Properties checked

The explorer checks each property after every explored interleaving; finding keys start with its ID.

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
