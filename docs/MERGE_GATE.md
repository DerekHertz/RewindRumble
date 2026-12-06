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
