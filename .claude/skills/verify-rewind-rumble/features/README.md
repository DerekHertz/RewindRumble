# Verification feature oracles

These files are fixture oracles for the requested user journeys. Use the
[verification skill](../SKILL.md) for isolation and evidence rules and the CLI's
runtime help for commands. A listed feature is not a completed verification.

## Features

- [GM Studio roster & personalized invites](./gm-studio-invites.md) covers the demo family, adding a member, invite links, copying the text message, rotating tokens, the tunnel base URL, and removing a member.
- [Blind-drop pre-submission portal](./submit-portal.md) covers invite errors, the welcome, photo drops with caption and trivia, EXIF stripping, prompts, the done screen, and per-member isolation.
- [Live selfie Chibi Maker](./bobblehead-maker.md) (journey `bobblehead`) covers the selfie pick, crop drag and zoom, the selfie stitched onto the chibi head, shirt / skin / hair style / hair color / hat, saving, persistence, and the GM "Avatar ready" status.
- [Offline group chat stats parser](./chat-stats.md) covers WhatsApp upload, the year filter, the Wrapped preview, the guarantee that raw chats are never stored, and the bad-file error.
- [Dual-port security & tunnel isolation](./tunnel-isolation.md) covers the GM API and the live room being absent from `:submit`, the guard returning 403 for tunnel headers, the submit-only page surface, and the `share-submit.mjs` targets.
- [Unhinged Survey](./unhinged-survey.md) covers the 11-question default deck, WYR / custom Scenario / Most Likely To answers with notes, persistence, blind-drop isolation of answers, GM progress and Blind Box review with Peek, and GM question editing reaching `/submit`.
- [Live lobby: TV island, phone controllers & GM remote](./lobby.md) covers `/tv` (3D island, physics chibis, the physical QR slab that snaps flat and scans, riding it for 👑 QR Moon Monarch, the yeet), `/play` (face picker, reclaim, guests, move ring, JUMP, Swap Hat, chaos buttons and cooldowns) and `/gm` (snap/release, soundboard, show controls, kick).
- Host phone (journey `host-remote`, no separate oracle) covers pairing a phone from `/gm`, running Act 1 from its host bar at 360×640, no answer key on its sockets beyond the DER-123 judging key (`show-host-key`: in an Act 3 Family Feud the host bar lists every answer with its points, tapping one flips that tile, and no room socket gets the key or a hidden label), the DER-108 Room section (snap the TV QR, a soundboard pad, add and two-tap kick a guest, two-tap new join code) and Revoke.
- [Family Feud (D-27)](./feud.md) (journey `feud`) covers the Cozy/Unhinged spice switch reaching `/submit`, the `📋 Google Forms` CSV workbench (bad-CSV alert, a preview that writes nothing, contact columns skipped, quote approval, all-or-nothing import), and the Act 3 Who Wrote That?! and Survey Says! rounds with their spoiler-free vote and scored reveal.
- [Full live show](./show.md) (journeys `show` and `act4`; `act4` is the #112 Sync Squads phone fit at 390×844, 360×640 and 360×560 plus the 3-, 6- and 12-phone squad runs) covers Lobby → Acts 1–5 → the 2026 Wrapped Awards → Back to Lobby on one `/tv`, a Simple and a Full `/play` phone and the `/gm` Live Show Producer: lock-ins with the live Chaos Controller, reveals and scores, UNFREEZE, Hot Seat reactions, the Save 2026! Sync Squads and vault, the Act 1–5 How to Play intros, Goal Count Guess brackets, the 5×5 Goal Bingo spotlight with its row-by-row walk and the TV's row hits, phone cheers, the podium and award badges, and the `/tv` GPU budget.
