# Server verification

From the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File verification/run.ps1
```

On macOS/Linux use `sh verification/run.sh`. The explorer's `--help` describes
options and bounds; its stdout records actual coverage and the result. Unknown
options or modes exit 2 without exploring. `cargo test --manifest-path
verification/blind-drop-explorer/Cargo.toml` tests that command line.
[known-findings.txt](blind-drop-explorer/known-findings.txt) is a functional input.

Read the [oracle review rules](../.claude/skills/formal-verify-rewind-rumble/SKILL.md)
before interpreting a pass. A bounded run is not a proof about all executions.
