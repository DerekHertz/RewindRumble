# Rewind Rumble: rules for agents

Each rule below closes a mistake that agents made at least twice in review. Every rule names what enforces it;
the enforcers run in `pnpm check:rules` and in the merge gate's `node-tests` step
(`scripts/checks/*.test.mjs`), so a change that breaks one fails before review.

When a check fails:

- Fix the code the way the error message says. The message names the file, type or function to use instead.
- If the instance is deliberate, put `rr-allow(<rule-id>): <reason> (expires YYYY-MM-DD)` on the offending
  line or the line above it. An expired or unused exception fails the check.
- Never add entries to `scripts/checks/known-instances.json`. It records instances that predate a rule and can
  only shrink (checked against `origin/master`). When you fix a recorded instance, lower or delete its entry.

| # | Rule | Enforced by |
| --- | --- | --- |
| A | Points go to the seats that earned them. Record the earning seats when points are earned (buzz, flip, judge, submit) and pay that record, like `coop.contributors` or the sentence `ballot`. A payout never reads `feud_teams`, `seats` or `conns`: a shuffle, Swap Rep or guest taking a seat in between moves the points. | `late-attribution` rule (`scripts/checks/rules/late-attribution.mjs`) |
| B | Live room state has one lock. Put new shared server state in `LobbyState` (`crates/server/src/lobby.rs`) and check and change it inside the same `state.lobby.state.lock()` critical section as the action it guards. No new `Mutex`, `RwLock` or `Atomic*` field in `crates/server/src`. | `lock-registry` rule (`scripts/checks/rules/lock-registry.mjs`) |
| C | The server refuses a stale tap; the page never is the guard. Every host command that changes the show carries a required version: Rust `expect_version: u64` in any `*GmCommand`/`*HostCommand` enum, TypeScript `expectVersion: number`, and journeys send it from the last snapshot. A disabled button or a "this phone only" guard is UX, not protection. | `expectVersion: number` in `packages/protocol/src/show.ts` (`pnpm -r typecheck`); `versioned-commands` rule (`scripts/checks/rules/versioned-commands.mjs`) |
| D | A journey proves the first try. Act once, then wait for the server-confirmed result with a timeout that fails the step. No tap-again loops, no `.catch(() => null)` on `until`/`waitFor`, no `reload()` before a check, no round or card picked by position (find it by id or kind in the snapshot). If the app needs a second tap, that is the bug. | `journey-evidence` rule (`scripts/checks/rules/journey-evidence.mjs`) |
| E | Room frames and guest responses never carry `/api/gm/` URLs: the guest listener 404s them. Only `crates/server/src/gm.rs` renders `UrlScope::Gm`; anything a phone receives uses a URL the guest listener serves. Don't patch it in the client (`withoutGmSelfies`). | `room-gm-urls` rule (`scripts/checks/rules/room-gm-urls.mjs`) |
| F | One list, one source; copies are checked. An explorer invariant ID needs its emitter, one `title()` arm in `verification/blind-drop-explorer/src/main.rs` and one row in the formal-verify skill; take the next free number after rebasing (two PRs both took SH17). The merge-gate baseline is written from `node scripts/merge-gate.mjs --print-baseline <receipt>` output, never reformatted by hand (no BOM, one line per suite). | `invariant-ids` rule (`scripts/checks/rules/invariant-ids.mjs`); `formatBaseline` + `scripts/checks/baseline-format.test.mjs` |

Repeated, not yet enforced (no check can see them yet; reviewers watch for them):

- G: README claims the server does not back. A README sentence about security, pairing or what runs where names the
  test that proves it, or it isn't written (#164 P2 "README promises enforcement the server lacks", #165 P3 stale
  README:131).
- H: `cargo fmt --all --check` and `cargo clippy -- -D warnings` are not clean (about 1,700 fmt hunks across every
  crate, including frozen `crates/server/src/security.rs`; about 18 clippy warnings). Don't reformat files you aren't
  changing; a one-time format pass needs the owner's go-ahead for `security.rs`.

Merge approval and test floors: [docs/MERGE_GATE.md](docs/MERGE_GATE.md). A PR that adds far more test lines
than it removes needs a `prune-note:` line in its body or a commit message (the gate's `staleness` step).
