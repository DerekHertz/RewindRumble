# verification/

`blind-drop-explorer/` is a bounded-exhaustive interleaving explorer. It runs against the real `crates/server` handlers and checks blind-drop isolation, the invite-token lifecycle, upload quotas, storage hygiene, the GM-guard/dual-port split, live-room seat ownership, and the live show's pacing and spoiler safety (`--mode show`, SH1–SH13).

```powershell
powershell -ExecutionPolicy Bypass -File verification/run.ps1   # Windows
sh verification/run.sh                                         # macOS/Linux/Git Bash
```

How to read results, the properties, bounds, coverage record and sync commit are in `.claude/skills/formal-verify-rewind-rumble/SKILL.md`. Open real findings are listed in `blind-drop-explorer/known-findings.txt`.
