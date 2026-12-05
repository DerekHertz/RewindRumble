# Merge gate

Rewind Rumble has no required GitHub CI. `scripts/merge-gate.mjs` is the gate: it merges a PR onto the latest `origin/master` in a throwaway worktree, runs every suite and the verify skill on that exact merge commit, and writes a sealed receipt. `master` only ever fast-forwards to a merge commit that has a receipt passing `--check`.

```sh
pnpm merge-gate 82                       # gate PR #82, post the receipt as a PR comment
pnpm merge-gate feat/x --no-browser      # everything except the browser run (never mergeable)
pnpm merge-gate --check 82               # is PR #82's receipt current and mergeable?
```

## What a run does

1. Takes a lock (one gate at a time), fetches `origin/master` and the PR head, creates a detached worktree under `%TEMP%\rr-merge-gate\` and runs `git merge --no-ff <head>`. A conflict stops the gate with exit 1. The merge commit is kept at `refs/merge-gate/<head-sha>` so it survives the worktree.
2. Runs, in the merge worktree:

   | step | command | counted by |
   | --- | --- | --- |
   | `install` | `pnpm install --frozen-lockfile` | exit code |
   | `typecheck` | `pnpm -r typecheck` | exit code |
   | `vitest:web`, `vitest:design-system` | `vitest run --reporter=json` | JSON report; any suite whose file failed to load fails the step, even when its tests show as skipped with 0 failed |
   | `cargo` | `cargo test -p rewind-rumble-server -p rewind-rumble-chat-parser` (the workspace-wide run fails in the Tauri build script) | `test result:` lines, cross-checked against `running N tests` so a crashed test binary fails |
   | `node-tests` | `node --test --test-reporter=tap` over every `*.test.mjs` outside `apps/` and `packages/` | TAP summary; cancelled counts as failed |
   | `bot-self-test` | `node scripts/playtest-bots.mjs --self-test` (offline) | its summary line |
   | `formal:show`, `formal:gm-guard` | `verification/run.ps1 --mode <mode>` | `RESULT: PASS` |
   | `staleness` | `scripts/test-staleness.mjs` if the repo has it, else the chief-of-staff template, with `--base <base> --pr-body <PR body>` | findings |
   | `verify` | `rr-verify build`, `launch`, ONE `drive all`, `cleanup` | journey verdicts |
   | `tree-clean` | `git status` on the merge worktree | tests must not modify tracked files |

   Cargo builds into `%TEMP%\rr-merge-gate\cargo-target`, away from the live server's `target/`.
3. `verify` uses GPU Chrome (`--use-angle=d3d11`, see the verify skill's GPU rule) on OS-assigned ports. It refuses to start while another rr-verify run is live or any `rr-verify.mjs` process is running, and fails if a launch lands on 3001/3002/5173. It is skipped when an earlier step failed, so a red gate never takes the browser slot. A HOST result (rr-verify exits 75: socket exhaustion such as `ERR_NO_BUFFER_SPACE`, or its ephemeral-port preflight gave up; see the verify skill's host rule) is not a test failure, but it is never green either: the gate prints `HOST`, records `host: "host: port exhaustion"` in the receipt, titles the comment `HOST ERROR`, and exits 75. Re-run the gate on a healthy host.
4. Cleans up: rr-verify `cleanup --run-id`, kills anything still running out of the worktree or the gate's cargo target dir, then `git worktree remove` (never `--force`). A cleanup failure fails the gate.
5. Writes `.agents/gates/<head-sha>.json` in the main checkout and, for a PR, posts it as a comment. Exit 0 only when every step passed; 75 for a HOST error; 1 otherwise.

## Baseline: fewer tests or more skips fail

Every counted suite has a floor (`tests`, minimum passing) and a ceiling (`skipped`). They come from the **base** commit, never from the PR: the passing receipt whose merge commit is the current `origin/master`, and `scripts/merge-gate.baseline.json` as committed at the base. The tightest value wins. A deleted test drops the passing count below the floor; a `.skip`, `skipIf` or `#[ignore]` both raises skips and drops passes. Either fails the gate.

A deliberate drop needs Derek's explicit OK and is recorded: `--allow-drop cargo="merged two duplicate tests (Derek OK in #NN)"`. `--check` prints every allowance.

When a PR adds tests, raise the floors in `scripts/merge-gate.baseline.json` in that PR (`node scripts/merge-gate.mjs --print-baseline <receipt>` prints the counts a passing receipt proved).

## Receipt and `--check`

The receipt holds the target, head, base and merge SHAs, the merge commit's tree, the tree the tests ran on, the gate script's git SHA and file hashes, the baseline and its source, every step's raw counts, exit code and status, the verify run id and evidence folder, the log folder, timestamps, and a `digest`: sha256 of the canonical receipt plus the merge tree SHA.

`--check <head-sha|pr|branch>` rejects a receipt when:

- the digest doesn't match (edited by hand),
- a step's stored status disagrees with what its own counts and the baseline say (edited by hand with a recomputed digest),
- the PR or branch has moved past the gated head (stale head),
- it carries a `host` error (the verify run hit socket exhaustion; re-run on a healthy host),
- `origin/master` is no longer the receipt's base (stale base; re-run the gate),
- the merge commit is missing, or its tree or parents differ from the receipt,
- a required step is missing, failed or was skipped (`--no-browser` receipts need `--allow-no-browser`, which is not a merge approval).

On OK it prints the fast-forward: `git push origin <merge-sha>:refs/heads/master`.

## Tests

`node --test scripts/merge-gate.test.mjs` covers the parsers, the baseline rule (skipped, removed and failing tests) and the checker (stale head and base, failed suite, missing step, hand-edited receipts, `--no-browser`, browser-slot refusal).
