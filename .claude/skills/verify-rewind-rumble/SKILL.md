---
name: verify-rewind-rumble
description: Verify requested user journeys with isolated fictional data and preserve observable evidence.
---

Run `node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs` for CLI help.
[Feature oracles](features/README.md) describe the intended user paths.

Never touch `content/local/`, ports 3001/3002/5173, or a server you did not launch.
Pass the run ID from your own launch explicitly; the newest run and `runs` listing
may belong to another session. Clean up only your own recorded process tree after
every attempt, preserving evidence. Do not kill processes by name.

Use fictional fixtures only. Never start a live submit tunnel during verification;
the tunnel helper targets the user's real submit port. Dry-run evidence does not
verify a live tunnel. Do not install or repair dependencies without authorization.

Drive the actual UI path a claim names and confirm the result independently.
API setup does not prove the UI action it bypasses; a toast alone is insufficient.
Do not weaken an oracle, silently skip a failed precondition, or report an unrun
journey as verified. Keep failures, artifacts and actual coverage in the report.

Browser verification requires hardware WebGL; never use SwiftShader to pass a GPU
check. On this Windows machine require ANGLE D3D11 evidence from the actual scene.
Automated checks do not grant visual acceptance, gadget-policy approval, deployment
or publication. Obtain those decisions explicitly from Derek.
