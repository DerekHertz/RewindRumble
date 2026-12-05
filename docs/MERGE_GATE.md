# Merge approval

Before merging, obtain a current passing receipt with `pnpm merge-gate <target>`.
Only fast-forward `master` to the merge commit that the receipt tested.

Derek must explicitly approve any deliberate reduction in passing tests or increase
in skips. Record that approval in the gate's `--allow-drop` reason.

A `--no-browser` receipt never grants merge approval. Passing local checks also does
not grant deployment, publication, owner policy approval or visual acceptance.
