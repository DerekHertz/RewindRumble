---
name: verify-rewind-rumble
description: Launch an isolated Rewind Rumble instance (Rust server serving the built apps/web SPA on throwaway ports) and drive real user journeys in headless Chrome (GM Studio, the /submit portal, the Chibi Maker, the /tv + /play + /gm live lobby and show, tunnel isolation) with screenshots, ARIA snapshots and on-disk side-effect checks; `rr-verify.mjs` help lists the journeys. Use when you need proof that a Rewind Rumble change works in the real app, not just in unit tests.
---

Run `node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs` for CLI help.
[Feature oracles](features/README.md) describe the intended user paths.

Never touch `content/local/`, ports 3001/3002/5173, or a server you did not launch.
Pass the run ID from your own launch explicitly; the newest run and `runs` listing
may belong to another session. Clean up only your own recorded process tree after
every attempt, preserving evidence. Do not kill processes by name.

`launch` runs `RR_VERIFY_SERVER_BIN`, else `$CARGO_TARGET_DIR/debug` (a relative
`CARGO_TARGET_DIR` resolves against the repo root, as cargo does), else `target/debug`.

Use fictional fixtures only. Never start a live submit tunnel during verification;
the tunnel helper targets the user's real submit port. Dry-run evidence does not
verify a live tunnel. Do not install or repair dependencies without authorization.

Drive the actual UI path a claim names and confirm the result independently.
API setup does not prove the UI action it bypasses; a toast alone is insufficient.
Do not weaken an oracle, silently skip a failed precondition, or report an unrun
journey as verified. Keep failures, artifacts and actual coverage in the report.

Browser verification requires hardware WebGL; never use SwiftShader to pass a GPU
check. On this Windows machine require ANGLE D3D11 evidence from the actual scene.
<!-- rr-rule no-grant pass-grants-approval=no -->
No passing check grants deployment, publication, owner policy approval or visual acceptance.
Obtain those decisions, and gadget-policy approval, explicitly from Derek.
