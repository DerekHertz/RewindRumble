#!/usr/bin/env sh
# One-command check: bounded-exhaustive interleaving + GM-guard exploration of
# the real crates/server handlers. Extra args pass through, e.g.
#   sh verification/run.sh --mode gm-guard
#   sh verification/run.sh --depth 1        (quick, ~30s)
set -e
here="$(cd "$(dirname "$0")" && pwd)"
export CARGO_TARGET_DIR="$here/../target"
exec cargo run --release --quiet --locked --manifest-path "$here/blind-drop-explorer/Cargo.toml" -- "$@"
