---
name: formal-verify-rewind-rumble
description: Review and run bounded server verification after changes to routing, privacy, storage, room ownership or show pacing.
---

Run instructions: [verification/README.md](../../../verification/README.md).

A pass covers only the explored bounds and modeled properties. Review changed
handlers against the oracle, especially new routes, resources and awaits between
store locks. Hashes, old sync commits and a passing run do not certify that mapping.

Replay a counterexample against the real handlers before calling it a model error.
Do not weaken an oracle or add a known-finding key merely to make a run pass.
Change an intended property deliberately and disclose the changed guarantee.
Preserve failures and bounds in the receipt; a setup or self-check failure proves
no product property. No pass grants deployment, publication or owner approval.
