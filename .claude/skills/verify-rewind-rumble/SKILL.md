---
name: verify-rewind-rumble
description: Launch an isolated Rewind Rumble instance (Rust rewind-rumble-server serving the built apps/web SPA on two throwaway ports) and drive GM Studio (/gm/studio), the blind-drop /submit?invite= portal, the selfie Chibi Maker (journey `bobblehead`), chat-stats parsing, the live lobby (/tv 3D island + QR slab, /play phone controllers, /gm live remote), the D-27 Cozy/Unhinged spice switch, Google Forms CSV workbench and Act 3 Who Wrote That?! / Survey Says! rounds (journey `feud`), the full live show (Acts 1–5, Goal Bingo, Awards finale) and the dual-port/tunnel isolation in headless Chrome, with screenshots, ARIA snapshots and on-disk side-effect checks. Use when you need proof that a Rewind Rumble change works in the real app, not just in unit tests.
---

Run `node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs` for CLI help.
[Feature oracles](features/README.md) describe the intended user paths.

Never touch `content/local/`, ports 3001/3002/5173, or a server you did not launch.
Pass the run ID from your own launch explicitly; the newest run and `runs` listing
may belong to another session. Clean up only your own recorded process tree after
every attempt, preserving evidence. Do not kill processes by name.

`launch` runs `RR_VERIFY_SERVER_BIN`, else `$CARGO_TARGET_DIR/debug`, else `target/debug`.
A shared `CARGO_TARGET_DIR` can be overwritten by another checkout's build between your
`build` and `launch`; copy the binary aside and point `RR_VERIFY_SERVER_BIN` at the copy
(the merge gate does this) when that matters.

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
