# Rewind Rumble verification map

This directory is the maintained source for verifying the user-facing behavior of Rewind Rumble (Phase 1 pre-submissions, the Phase 2 live lobby and the Phase 3/4 live show). Read this index before driving the app, then use the matching feature file as the recipe. `rr-verify` means `node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs`, run from the repo root.

## Baseline preconditions

- Build the current checkout with `rr-verify build`. This builds `apps/web/dist` and `target/debug/rewind-rumble-server.exe`.
- Launch a fresh instance with `rr-verify launch`. It gets OS-assigned GM and submit ports and an empty `RR_DATA_DIR` under `%TEMP%\rr-verify\runs\<runId>\data`.
- Run `rr-verify doctor` and require `DOCTOR OK`. That means: our pid owns both ports, the modes are `gm` and `submit-only`, the version is `0.1.0`, the served bundle matches `dist`, and the data dir is not `content/local`.
- The roster starts empty. `gm-invites` needs that, so run it first on a fresh run. The other journeys create their own members.
- Never drive ports `3001`, `3002` or `5173`, or any instance this run did not launch.

## Driving conventions

- Run each journey with `rr-verify drive <journey>`, or all of them in the order of the list below with `rr-verify drive all`.
- Use ARIA roles and accessible names (`getByRole`, `getByLabel`), plus the `.rr-roster-row` and `.rr-prompt-card` containers to scope a row or card. Do not use coordinates, except for the crop drag, which is a pointer gesture by nature.
- Success and info toasts are `role="status"`; error-tone toasts (`ToastBanner tone="error"`, e.g. a broken CSV) are `role="alert"`. Wait for the exact title text, never a fixed sleep.
- Feed hidden file inputs by clicking their visible button and answering the `filechooser`.
- Open invite links on the **submit** port, as family members do. GM Studio is only on the GM port.
- Use fictional fixtures only, generated per run. Never upload real family photos or chats.

## Proof and skip reporting

- Each journey writes `proof.json`, numbered `NN-step.png` and `NN-step.aria.yml` files, and side-effect files to `.claude/skills/verify-rewind-rumble/artifacts/<runId>/<journey>/`.
- A UI step counts only when a second view confirms it: JSON in the data dir, stored file bytes, or an API read from another token or port.
- Privacy claims (EXIF stripping, blind-drop isolation, raw chats never stored, the GM API not exposed) are proven by negative observation, not by trusting a flag.
- A failed precondition is a `FAIL` with its reason. Never report one entry point as verified through another.
- A live HTTPS tunnel (`share-submit.mjs` without `--dry-run`) is out of scope and stays unverified. Say so when reporting tunnel isolation.

## Feature entry contract

Each feature file starts with an H1 and one paragraph describing the user-visible behavior. It then has exactly four H2 sections, in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with rr-verify`, and `Gotchas`. Driving sections start with `Preconditions:`. Each bullet after that pairs a user action with the exact handle and the observable result.

## Features

- [GM Studio roster & personalized invites](./gm-studio-invites.md) covers the demo family, adding a member, invite links, copying the text message, rotating tokens, the tunnel base URL, and removing a member.
- [Blind-drop pre-submission portal](./submit-portal.md) covers invite errors, the welcome, photo drops with caption and trivia, EXIF stripping, prompts, the done screen, and per-member isolation.
- [Live selfie Chibi Maker](./bobblehead-maker.md) (journey `bobblehead`) covers the selfie pick, crop drag and zoom, the selfie stitched onto the chibi head, shirt / skin / hair style / hair color / hat, saving, persistence, and the GM "Avatar ready" status.
- [Offline group chat stats parser](./chat-stats.md) covers WhatsApp upload, the year filter, the Wrapped preview, the guarantee that raw chats are never stored, and the bad-file error.
- [Dual-port security & tunnel isolation](./tunnel-isolation.md) covers the GM API and the live room being absent from `:submit`, the guard returning 403 for tunnel headers, the submit-only page surface, and the `share-submit.mjs` targets.
- [Unhinged Survey](./unhinged-survey.md) covers the 11-question default deck, WYR / custom Scenario / Most Likely To answers with notes, persistence, blind-drop isolation of answers, GM progress and Blind Box review with Peek, and GM question editing reaching `/submit`.
- [Live lobby: TV island, phone controllers & GM remote](./lobby.md) covers `/tv` (3D island, physics chibis, the physical QR slab that snaps flat and scans, riding it for 👑 QR Moon Monarch, the yeet), `/play` (face picker, reclaim, guests, move ring, JUMP, Swap Hat, chaos buttons and cooldowns) and `/gm` (snap/release, soundboard, show controls, kick).
- [Family Feud (D-27)](./feud.md) (journey `feud`) covers the Cozy/Unhinged spice switch reaching `/submit`, the `📋 Google Forms` CSV workbench (bad-CSV alert, a preview that writes nothing, contact columns skipped, quote approval, all-or-nothing import), and the Act 3 Who Wrote That?! and Survey Says! rounds with their spoiler-free vote and scored reveal.
- [Full live show](./show.md) (journey `show`) covers Lobby → Acts 1–5 → the 2026 Wrapped Awards → Back to Lobby on one `/tv`, a Simple and a Full `/play` phone and the `/gm` Live Show Producer: lock-ins with the live Chaos Controller, reveals and scores, UNFREEZE, Hot Seat reactions, the Save 2026! Mission Control shouted orders and vault, Over/Under bets, the 5×5 Goal Bingo spotlight with phone cheers, the podium and award badges, and the `/tv` GPU budget.
