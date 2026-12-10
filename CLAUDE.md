# Rewind Rumble: rules for agents

Each rule below closes a mistake that agents made at least twice in review. Every rule names what enforces it;
the enforcers run in `pnpm check:rules` and in the merge gate's `node-tests` step
(`scripts/checks/*.test.mjs`), so a change that breaks one fails before review.

Stable ids and their enforcers live in `scripts/checks/agent-rules.json`. A file states a setting in an HTML
comment on the rule: `rr-rule`, the id, then `key=value` pairs, and the paragraph after it must contain the sentence
the manifest's `says` gives for that value. `scripts/checks/agent-rules.test.mjs` (also run by `pnpm check:rules`)
fails when a rule has no enforcer, an enforcer does not resolve, two files give the same id different values, or the
prose after a marker does not say its sentence.

When a check fails:

- Fix the code the way the error message says. The message names the file, type or function to use instead.
<!-- rr-rule rr-allow -->
- If the instance is deliberate, put `rr-allow(<rule-id>): <reason> (expires YYYY-MM-DD)` on the offending
  line or the line above it. An expired or unused exception fails the check.
<!-- rr-rule known-instances -->
- Never add rows to `scripts/checks/known-instances.json`. It records instances that predate a rule, keyed by
  the offending line; it may only hold instances the rules also find on `origin/master`. When you fix a recorded
  instance, delete its row.

| # | Rule | Enforced by (and what it does not see) |
| --- | --- | --- |
| A | Points go to the seats that earned them. Record the earning seats when points are earned (buzz, flip, judge, submit) and pay that record, like `TeamCredits`, `coop.contributors` or the sentence `ballot`. A payout never reads `feud_teams`, `seats` or `conns`: a shuffle, Swap Rep or guest taking a seat in between moves the points. | `late-attribution` (`scripts/checks/rules/late-attribution.mjs`): `&mut` fns that pay. Misses a roster read inside a helper the payout calls. |
| B | Live room state has one lock. Put new room or show state in `LobbyState` (`crates/server/src/lobby.rs`) and check and change it inside the same `state.lobby.state.lock()` critical section as the action it guards. A lock for state no room decision reads (rate limiter, id counter) takes an `rr-allow` saying so. | `lock-registry`: every `Mutex`/`RwLock`/`Atomic*` field in `crates/server/src`. Misses tuple-struct fields and locals. |
| C | The server refuses a stale tap; the page never is the guard. Every host command that changes the show carries a required version: Rust `expect_version: u64` (no `Option`, no `#[serde(default)]`) in any `*GmCommand`/`*HostCommand` enum, TypeScript `expectVersion: number`, and journeys send it from the last snapshot. A disabled button or a "this phone only" guard is UX, not protection. | `pnpm -r typecheck` (`packages/protocol/src/show.ts`); `versioned-commands`. Misses sends that spread or pass a prebuilt object. |
| D | A journey proves the first try. Act once, then wait for the server-confirmed result with a timeout that fails the step. No tap-again loops, no `.catch(() => null)` on `until`/`waitFor`, no `reload()` before a check, no round or card picked by position (find it by id or kind in the snapshot). If the app needs a second tap, that is the bug. | `journey-evidence`. Position checks only on round/card/clue/tile/square/slot/question index names; a `.catch` that rethrows on any path counts as failing. |
| E | Room frames and guest responses never carry `/api/gm/` URLs: the guest listener 404s them. Only GM handler modules (`gm.rs`, `gm_*.rs`, `gm/`) render `UrlScope::Gm`; anything a phone receives uses a URL the guest listener serves. | `room-gm-urls`. Misses plain `"/api/gm/..."` string literals (routing uses them). |
| F | One list, one source. Explorer property IDs live only in `verification/blind-drop-explorer/src/props.rs` (a duplicate ID fails the build); docs run `verification/run.ps1 --list-properties` instead of copying them. The merge gate ratchets `scripts/merge-gate.baseline.json` when a passing merge measures more tests: floors only rise, and a lower floor or a higher skip ceiling needs `--allow-drop`. Nobody edits that file by hand; a merge tree whose baseline differs from the base commit fails baseline-upkeep. | `one-source`: `scripts/skill-docs.test.mjs`; `ratchetFloors` + `scripts/baseline-upkeep.test.mjs`; `formatBaseline` + `scripts/checks/baseline-format.test.mjs` |

Judgment only (a reviewer applies these; no script can see them):

- `readme-security-claim`: README claims the server does not back. A README sentence about security, pairing or what runs where names the
  test that proves it, or it isn't written.
- `format-hygiene`: `cargo fmt --all --check` and `cargo clippy -- -D warnings` are not clean (including frozen
  `crates/server/src/security.rs`). Don't reformat files you aren't changing; a one-time format pass needs the
  owner's go-ahead for `security.rs`.

<!-- rr-rule test-prune mode=prune-note -->
<!-- rr-rule floor-drop approval=owner -->

Merge approval and test floors: [docs/MERGE_GATE.md](docs/MERGE_GATE.md). A PR that adds far more test lines than
it removes needs a `prune-note:` line in its body or a commit message (the gate's `staleness` step). Derek must
explicitly approve any deliberate reduction in passing tests or increase in skips. Outside the gate, Derek's
explicit OK is also required for auth, payments, data deletion, secrets, and family personal data.
