# Merge approval

## Local pre-flight

Run these from the checkout root after committing and before starting the gate.
Use the same staleness script as the gate. This checkout currently uses the
shared template. The PowerShell pre-flight also checks the working tree.
Pass `-Pr <number>` to the PowerShell script if the `prune-note:` appears
only in the PR body.

```powershell
if (Test-Path -LiteralPath scripts/test-staleness.mjs) {
    node scripts/test-staleness.mjs --base origin/master
} else {
    node "$HOME/.claude/skills/chief-of-staff/templates/test-staleness.mjs" --root . --base origin/master
}
if ($LASTEXITCODE) { throw "Staleness check failed" }
& F:\agents\scripts\pre-gate-check.ps1 -Repo (Get-Location).Path
```

<!-- rr-rule cap-sync -->
Run `pnpm check:rules` to catch round limits in the Rust show deck, GM panels
and verification journeys. Every eligible round plays. Submission limits and
Personal Jeopardy’s grid size still apply. These checks do not issue a merge receipt.

<!-- rr-rule merge-receipt -->

Before merging, obtain a current passing receipt with `pnpm merge-gate <target>`.
Only fast-forward `master` to the SHA `--check` prints. That SHA is the merge commit
the receipt tested, or, when the run measured more passing tests than the committed
floors, the gate's floor commit on top of that merge. The floor commit changes only
`scripts/merge-gate.baseline.json`. Floors only rise. The gate never lowers a floor
or raises a skip ceiling unless that suite was passed with `--allow-drop`.

```sh
pnpm merge-gate --check <pr>                     # must exit 0: receipt current and mergeable
git push origin <sha>:refs/heads/master          # the SHA that --check prints
```

Never push the gate's merge commit or floor commit to the PR branch; `--check` then reports a stale head.
Do not edit `scripts/merge-gate.baseline.json` in a PR. A hand edit fails baseline-upkeep.

<!-- rr-rule floor-drop approval=owner -->

Derek must explicitly approve any deliberate reduction in passing tests or increase
in skips. Record that approval in the gate's `--allow-drop` reason. The gate then
commits that lower floor itself.

<!-- rr-rule no-grant pass-grants-approval=no -->

No passing check grants deployment, publication, owner policy approval or visual acceptance.
A `--no-browser` receipt never grants merge approval.

## First ratcheted merge

The PR that lands the floor ratchet (#169, batched with #168, #170 and #171) cannot get a green
receipt from master's runner. That runner predates the ratchet: it fails baseline-upkeep until the
PR hand-bumps every floor it measured higher, and the merge tree's own baseline-upkeep test rejects
any hand bump. It also has no `lint` step. For that one merge only:

1. Leave `scripts/merge-gate.baseline.json` at master's values.
2. Run the gate and `--check` with the PR's runner, from a clean checkout of the PR branch
   (`node <pr-checkout>\scripts\merge-gate.mjs <pr> --work-root F:\gate\RewindRumble`, then
   `node <pr-checkout>\scripts\merge-gate.mjs --check <pr>`). It still merges onto `origin/master`
   in its own worktree and writes the receipt to the main checkout's `.agents/gates`.
3. Push the SHA `--check` prints. When the run measured more tests, that is the floor commit on
   top of the merge, and master then carries the ratchet runner.

Every later PR runs the gate from the main checkout as above.

## Work root and cargo target

The owner runs the gate with `--work-root F:\gate\RewindRumble` and `TEMP` and `TMP` set to
`F:\gate\RewindRumble\tmp`. The work root holds the gate lock, throwaway worktrees, logs and
verify evidence.

<!-- rr-rule gate-cargo-target -->

The gate's cargo target is exclusive at `<workRoot>\cargo-target`; an inherited `CARGO_TARGET_DIR`
is ignored, because in a dir shared with other checkouts cargo can reuse their builds and the gate
would pass on code that is not the merge tree.
