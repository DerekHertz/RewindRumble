# Merge approval

<!-- rr-rule merge-receipt -->

Before merging, obtain a current passing receipt with `pnpm merge-gate <target>`.
Only fast-forward `master` to the merge commit that the receipt tested:

```sh
pnpm merge-gate --check <pr>                     # must exit 0: receipt current and mergeable
git push origin <merge-sha>:refs/heads/master    # the merge SHA that --check prints
```

Never push the gate's merge commit to the PR branch; `--check` then reports a stale head.

<!-- rr-rule no-grant pass-grants-approval=no -->

A `--no-browser` receipt never grants merge approval. Passing local checks also does
not grant deployment, publication, owner policy approval or visual acceptance.

## Work root and cargo target

The owner runs the gate with `--work-root F:\gate\RewindRumble` and `TEMP` and `TMP` set to
`F:\gate\RewindRumble\tmp`. The work root holds the gate lock, throwaway worktrees, logs and
verify evidence.

<!-- rr-rule gate-cargo-target -->

The gate's cargo target is exclusive at `<workRoot>\cargo-target`; an inherited `CARGO_TARGET_DIR`
is ignored, because in a dir shared with other checkouts cargo can reuse their builds and the gate
would pass on code that is not the merge tree.
