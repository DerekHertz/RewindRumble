---
name: formal-verify-rewind-rumble
description: Bounded-exhaustive verification of the Rewind Rumble server's blind-drop privacy, invite-token lifecycle, upload quotas, GM-guard/dual-port isolation, live-room seat ownership and live-show pacing, timer and spoiler safety, run against the real crates/server handlers. Use whenever a change touches crates/server/src/{submit,gm,security,store,upload,lib,files,model,lobby,show}.rs, the store lock, invite tokens, upload/quota logic, routing, or gm_guard; or when asked to "verify blind-drop isolation", "check token rotation races", or "prove the GM port can't be reached through the tunnel".
---

Run instructions: [verification/README.md](../../../verification/README.md).

The property table is generated, not written here:
`powershell -ExecutionPolicy Bypass -File verification/run.ps1 --list-properties`
(`sh verification/run.sh --list-properties` elsewhere). Finding keys start with a
property ID. A new property is a new row in
`verification/blind-drop-explorer/src/props.rs`; a reused ID fails the build. What a
property means in detail is its oracle in the explorer source. Bounds, alphabets and
sequence counts are in the run's stdout. `scripts/skill-docs.test.mjs` fails if this
folder restates IDs or counts.

A pass covers only the explored bounds and modeled properties. Review changed
handlers against the oracle, especially new routes, resources and awaits between
store locks: search `verification/blind-drop-explorer/src` for the changed function
or route. If no op, route sweep or oracle reaches it, the pass says nothing about it;
extend the explorer or say so in the receipt. Hashes, old sync commits and a passing
run do not certify that mapping.

Not explored (covered by unit/WebSocket tests instead): per-socket frame ordering
(`connect`/`FrameGate` in `run_socket`), and every rate limiter, code expiry and
single-use rule (the explorer disables limits).

Replay a counterexample against the real handlers before calling it a model error.
Do not weaken an oracle or add a known-finding key merely to make a run pass.
Change an intended property deliberately and disclose the changed guarantee.
Preserve failures and bounds in the receipt; a setup or self-check failure proves
no product property.
<!-- rr-rule no-grant pass-grants-approval=no -->
No passing check grants deployment, publication, owner policy approval or visual acceptance.
