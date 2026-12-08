# Merge approval

Before merging, obtain a current passing receipt with `pnpm merge-gate <target>`.
Only fast-forward `master` to the merge commit that the receipt tested:

```sh
pnpm merge-gate --check <pr>                     # must exit 0: receipt current and mergeable
git push origin <merge-sha>:refs/heads/master    # the merge SHA that --check prints
```

Never push the gate's merge commit to the PR branch; `--check` then reports a stale head.

Derek must explicitly approve any deliberate reduction in passing tests or increase
in skips. Record that approval in the gate's `--allow-drop` reason.

A `--no-browser` receipt never grants merge approval. Passing local checks also does
not grant deployment, publication, owner policy approval or visual acceptance.

## Work root and cargo target

The owner runs the gate with `--work-root F:\gate\RewindRumble` and `TEMP` and `TMP` set to
`F:\gate\RewindRumble\tmp`. The work root holds the gate lock, throwaway worktrees, logs,
verify evidence and a per-gate copy of the server binary under `bin\<gate-id>`.

The gate has no cargo target dir of its own when `CARGO_TARGET_DIR` is set (the owner's is
`F:\caches\cargo-target`): every build step uses that shared dir. The gate never deletes it and
never kills processes running out of it. Right after the verify build, the gate copies
`debug\rewind-rumble-server.exe` into `bin\<gate-id>` and verify launches that copy, so another
checkout's build into the shared dir cannot swap the binary under test. The receipt's
`cargoTarget` and the verify step's `serverBin` (path and sha256) record what was used. Only when
`CARGO_TARGET_DIR` is unset or empty does the gate fall back to `<work-root>\cargo-target`.
