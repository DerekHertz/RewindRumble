# Blind-drop pre-submission portal

A family member opens their personal invite link on a phone. They get a four-step wizard: Make Your Toy, Drop Photos & Videos, Quick Prompts, and the Unhinged Survey (proven by the `survey` journey, see [unhinged-survey.md](./unhinged-survey.md)). Then they finish on a celebration screen. Drops are "blind": only that member and the GM can see them. Uploaded photos have EXIF and GPS metadata stripped before they are stored. The same link can be reopened to add or delete drops.

## Sub-features

- `portal-bad-link` shows `Oops — this link is missing a piece` when there is no token, and `This link doesn't open anymore` when the token is unknown or revoked.
- `portal-welcome` greets the member by nickname, or by name: `Hey <name>! 👋 Ready to drop your 2026 moments for Rewind Rumble?`.
- `portal-drop` stages photos or videos with an optional caption and trivia question, then uploads them with progress.
- `portal-exif` strips EXIF and GPS from stored and served images (`exifStripped: true`).
- `portal-my-drops` lists the member's own drops in `🔒 My Drops`, with delete confirmation.
- `portal-prompts` saves answers to the four prompt cards: quote, brag-or-disaster, award nomination and inside joke.
- `portal-done` shows `You're in the 2026 show! 🎉` with drop and answer counts.
- `portal-isolation` returns 404 when another member's token tries to list, fetch or delete these drops.

## How to get to it (user POV)

- Open the link the GM sent: `http://127.0.0.1:<submitPort>/submit?invite=<token>`. The submit port is the one that gets tunneled.
- The same SPA route also works on the GM port, but family members never use it.
- Step pills are in the navigation `Steps`: `🧸 Make Your Toy`, `📸 Drop Photos & Videos`, `💬 Quick Prompts` and `🔥 Unhinged Survey` (with an `answered/total` badge). The footer has `Next: …` and `🎉 I'm all done!`.

## Driving it with rr-verify

Preconditions:

- `rr-verify doctor` reports `DOCTOR OK`.
- The journey creates two fresh members, `Portal Pat <stamp>` (nickname `Pat`) and `Other Olive <stamp>`, through `setupMember()`. Creating members is proven by `gm-invites`, not here.

- **Bad links.** Open `/submit`, then `/submit?invite=not-a-real-token`, on the submit port. The headings `Oops — this link is missing a piece` and then `This link doesn't open anymore` appear.
- **Welcome.** Open `/submit?invite=<Pat token>`. The heading `/Hey Pat! 👋 Ready to drop your 2026 moments/` appears.
- **Stage a drop.** Click the step button `/Drop Photos & Videos/`, then `/Add Photos & Videos/`, and answer the file chooser with a fictional JPEG that carries an EXIF marker `RRVERIFY-GPS-…`. In the region `Ready to drop`, the heading `Ready to drop (1)` appears. Fill `/What's happening here/` with `rr-verify pumpkin showdown`, check `/Make it a trivia question/`, and fill the `Where was this taken?` box.
- **Upload.** Click `/Drop It!/`. The region `/My Drops/` shows an `img` named after the caption, and `🧠 Which beach was this?`.
- **Side effects.** In `media.json`, the item has that caption, `status: pending` and `exifStripped: true`. The file `submissions/<memberId>/<id>.jpg` exists and does **not** contain the marker bytes. `GET /api/submit/<token>/media/<id>/file` returns 200 `image/jpeg` with `cache-control: no-store` and `referrer-policy: no-referrer`, and its bytes are also marker-free.
- **Isolation.** With Olive's token: `GET …/media/<Pat item>/file` returns 404, `DELETE …/media/<Pat item>` returns 404, and Olive's `session` lists 0 media and 0 prompts.
- **Prompt.** Click `/Next: 💬 Quick Prompts/` and fill the textbox `Funny Quote Someone Said`. In that `.rr-prompt-card`, click `Send it in ✨`. The card's status `Saved! 🎉` appears and the list `Your answers` contains the text. `prompts.json` has `category: quote, status: pending`.
- **Done.** Click `🎉 I'm all done!`. The heading `You're in the 2026 show! 🎉` appears with the badges `📸 1 photo/video drop` and `💬 1 prompt answer`. The GM overview invite for Pat shows `submissionCount: 2` and a `lastSubmittedAt`.
- **Reopen.** Reload the same link and go to Drops. The captioned image is still listed.
- **Proof.** Run `rr-verify drive submit-portal`. That produces `proof.json`, `01-invalid-link` through `06-done` as `.png` and `.aria.yml`, plus `fixture-upload.jpg` (with EXIF) next to `stored-on-server.jpg` (stripped).

## Gotchas

- The portal is gated by `BackendGate`. If `/api/health` does not answer within 3 s, the page shows `The game isn't open right now`, and the `🧪 Use Demo Mode` button there switches the tab to fake local data. Any `Demo Mode` ribbon invalidates the run.
- `Drop It!` becomes `Drop All N!` when several files are staged. Match `/Drop (It|All \d+)!/` if you stage more than one.
- Each member is capped at 15 items (`RR_MAX_ITEMS_PER_MEMBER`) and 40 prompts. Mutating calls are rate-limited per member: a bucket of 40, refilling at 0.5/s. Rapid scripted loops can hit 429 `Whoa, that's a lot of drops!`.
- A trivia prompt is only sent when its checkbox is on. Unchecking it hides the box but keeps the typed text out of the upload.
- `submissionCount` counts media plus prompts, not just media.
- A video upload needs a real MP4/MOV/WebM. The server sniffs magic bytes, so a renamed JPEG is rejected.
