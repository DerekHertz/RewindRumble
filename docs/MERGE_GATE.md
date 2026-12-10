# Merge approval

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

## Work root and cargo target

The owner runs the gate with `--work-root F:\gate\RewindRumble` and `TEMP` and `TMP` set to
`F:\gate\RewindRumble\tmp`. The work root holds the gate lock, throwaway worktrees, logs and
verify evidence.

<!-- rr-rule gate-cargo-target -->

The gate's cargo target is exclusive at `<workRoot>\cargo-target`; an inherited `CARGO_TARGET_DIR`
is ignored, because in a dir shared with other checkouts cargo can reuse their builds and the gate
would pass on code that is not the merge tree.
