# One-command check: bounded-exhaustive interleaving + GM-guard exploration of
# the real crates/server handlers. Extra args pass through, e.g.
#   powershell -ExecutionPolicy Bypass -File verification/run.ps1 --mode gm-guard
#   powershell -ExecutionPolicy Bypass -File verification/run.ps1 --depth 1        (quick, ~30s)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (Test-Path "$env:USERPROFILE\.cargo\bin") { $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH" }
$env:CARGO_TARGET_DIR = Join-Path $root 'target'
cargo run --release --quiet --locked --manifest-path (Join-Path $PSScriptRoot 'blind-drop-explorer\Cargo.toml') -- @args
exit $LASTEXITCODE
