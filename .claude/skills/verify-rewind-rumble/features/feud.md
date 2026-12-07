# Family Feud (D-27): spice toggle, Google Forms importer, Who Wrote That?! & Survey Says!

The GM sets the show's tone with a Cozy/Unhinged switch in the GM Studio header. They paste a Google Forms CSV export into the `📋 Google Forms` workbench, preview it, approve items, and import them. The import builds the Feud bank. Every bank round plays in Act 3 on `/tv`, `/play` and `/gm`:

- **Who Wrote That?!** An anonymous quote. The phones guess which family member wrote it.
- **Survey Says!** The family's pre-show answers. The phones guess the #1 answer.

The answer stays off every public screen until the GM reveals it.

## Sub-features

- `spice-toggle`: the GM Studio header radiogroup `Show spice`, with radios `Cozy` and `Unhinged` (`gm-spice-toggle[data-spice]`). It calls `PUT /api/gm/spice` and persists to `settings.json`.
  - It changes the `/submit` survey pill (`🧁 Cozy Family Survey` / `🔥 Unhinged Survey`), the workbench's prompt ideas, the Survey Says! filler decoys and the Act 4 gadget names.
  - It swaps the survey deck only when the deck is an untouched, unanswered starter deck.
  - `GET /api/gm/spice` reports `{spice, deckMatchesSpice, deckAnswers}`.
  - The default is Unhinged. `Load Demo Family` sets Cozy.
- `forms-workbench`: `📋 Google Forms` tab (`gm-forms-workbench`). Paste into `…or paste the CSV` or pick a file. Then:
  - `🔍 Preview CSV` parses the CSV in memory. It writes nothing and shows `Preview only: nothing saved yet`.
  - Email and phone columns are skipped (`gm-forms-warnings`), and their values are never echoed.
  - The respondent→roster matches can be corrected.
  - The `Item types` tabs are `📊 Survey Says!`, `🕵️ Who Wrote That?!` and `👉 Most Likely To`. Survey Says! and Most Likely start included. Quotes start **unapproved** (`Approve for TV`).
  - `✅ Import Approved Items` writes `feud-rounds.json`, `survey-questions.json` and `survey-answers.json` all-or-nothing. The `gm-forms-summary` reads `🎉 Imported S Survey Says, W Who Wrote That?!, M Most Likely rounds into local pack!`.
  - A broken CSV raises the `role="alert"` toast `Couldn't read that CSV`, with its line number.
- `who-wrote-that`: Act 3 round `kind: who_wrote_that`.
  - TV: `hotseat-tv[data-kind]`, and the `hotseat-quote` card captioned `Anonymous family member`.
  - Phones: 4 member tiles in `Your answer`.
  - GM: the host cue `gm-cue-answer` names the author.
  - Reveal: `Wrote it!` (`hotseat-author`) sits on the author's tile, and `revealData.note` = `Written by <name>`. Phones go back to the Chaos Controller (every reveal does), and the `play-show-banner` headline is the seat's own reveal line (#78): `It was <author>!`, `You wrote it! Did they guess?` (`You wrote it! +N points!` if the author guessed their own quote), `You called it! +N points!` (`+1,100`, with a thousands separator), or for Survey Says! `Survey says: <#1>!`. The most important words come first (PR #92 review 2): the outcome, then the seat's own points, then the answers. A tie of any size opens the line (`Tie! +N points! Survey says: A & B!`, `A 3-way tie! +N points!`, `Tie! Survey says: A & B!` for a miss). A Most Likely To nominee who also scored reads `You're in the Hot Seat! +N points!`. The line is held to 3 lines, 2 on a screen 740px tall or less, and ends in an ellipsis: only the answers are ever cut.
- `survey-says`: Act 3 round `kind: survey_says`.
  - Vote: a board of up to 4 answers, each plate labelled `Hidden until the reveal`.
  - Reveal: ranked bars, the `.is-top` row, and the callout `N OF T SAID: LABEL!`. `revealData.surveyCounts` and `surveyTotal` come from the bank.
- Pickers (#111): after a reveal, each voter's face (`hotseat-pickers`, `data-pickers` = seat ids) sits beside exactly the option they picked: an author tile, a Feud row, a bar row or their own write-in bubble. Groups over 5 show 4 faces and `+N`. While voting there are no `hotseat-pickers` on the TV.
  - Every seat that named a tied #1 scores.

## How to get to it (user POV)

1. GM Studio (`/gm/studio`): pick `Cozy` or `Unhinged` in the header. Build the roster first, because quote authors must be on it.
2. `📋 Google Forms` → paste the export → `🔍 Preview CSV` → tick the quotes to show → `✅ Import Approved Items`.
3. Start (or restart) the show on `/gm`. The deck is built when a run starts, so import before `🚀 START SHOW` / `Jump to act`, or go `Back to Lobby` first.
4. In Act 3, bank rounds alternate with survey-deck rounds:
   - Round 2 (index 1) is the first Who Wrote That?!.
   - Round 4 (index 3) is the first Survey Says! (index 1 when there is no quote).

## Driving it with rr-verify

Preconditions: a launched run with `doctor` green. The journey loads the Demo Family through GM Studio and resets the live room over `/ws/gm`, so `drive all` runs it after `lobby` and before `show`.

- `rr-verify drive feud --run-id <id>` opens GM Studio (1280×900), a submit-port phone, `/tv` (1280×720), two `/play` phones (Sam Full, Grandma Rose Simple) and `/gm`.
- Spice:
  - After `Load Demo Family`, the server says Cozy.
  - Clicking `Unhinged` and then `Cozy` flips `aria-checked`, `data-spice`, `GET /api/gm/spice` and `settings.json` every time.
  - The `/submit` pill on the submit port reads `Unhinged Survey`, then `Cozy Family Survey`.
  - `/api/gm/spice` is 404 on the submit port.
- Workbench:
  - Previewing `a,"b` shows the alert `Line 1: a quoted cell is never closed`.
  - Previewing the fictional Demo Family export leaves every data-dir file byte-identical (sha256 of each file). It warns `Email Address (skipped: contact info)`, and `example.test` never appears in the page.
  - Every quote starts unapproved. The journey approves only Claire's, then imports.
  - The summary reports exactly what was imported: the Survey Says! rounds in `feud-rounds.json`, 1 Who Wrote That?! and 1 Most Likely (the CSV's one Most Likely column, and one `forms-ml-*` question on disk). The bank holds only the approved quote. `Passport` (3) is the trip question's #1. The Most Likely column becomes a `forms-ml-*` question. No respondent email is written to disk.
- Show: `Jump to act` → `Act 3`, with Auto-advance switched off. The journey paces with `paceTap`: `SKIP ⏭` over other votes, `NEXT →` elsewhere. Each round's countdown is paused.
  - Who Wrote That?! at index 1:
    - The TV quote card shows the quote.
    - `/api/room/info`, walked as JSON, has no `authorMemberId`, `decoyMemberIds`, `correctChoiceId`, `livePicks`, `surveyCounts` or `surveyTotal` field anywhere, and no `Written by` string (`spoilerLeaks`; the Survey Says! round uses the same check).
    - The GM cue names Claire.
    - Sam taps Claire and Rose taps someone else, then `🎉 REVEAL`.
    - The reveal note is `Written by Mom (Claire)`. Only Sam scores. Exactly one badge is on the TV, on Claire's tile, and it reads `Wrote it!`. Each phone's reveal banner headline is its own `revealLine` (#78): `You called it! +N points!` (Sam, Full) / `It was Mom (Claire)!` (Rose, Simple). `phoneFit` checks it at 390×844, 360×640 and 360×560, the last with the seat's name swapped for `Great-Grandma Rosemary` so Rose's Simple name takes two lines. The line is on screen and not cut off (a line may be clamped only when the step names its lead, and the lead must then be visible), and the banner never clips it. Both 🔥 / 👏 cheers and every control (arrows or ring, JUMP! / HONK!, Full's emotes) are on screen with no scroll. Rose's line is ≥ 22 px (≥ 20 px at 600px tall or less) and her arrows are ≥ 56 px, each holding its icon and label (`padFits`: no part past the border, nothing inside scrolling). Sam's ring is ≥ 114 px.
  - Survey Says! at index 3:
    - Every row is hidden.
    - The room JSON has no counts or totals.
    - Sam taps Passport, Rose another answer, then `🎉 REVEAL`.
    - `surveyCounts[Passport]` = 3 and `surveyTotal` = respondents. Only Sam scores.
    - No `hotseat-pickers` while voting, in both rounds. After each reveal (`checkPickers`, at 1280×720 and 1920×1080), Sam's and Rose's faces each sit beside the option they tapped, inside the TV panel.
    - The callout reads `3 OF 4 SAID: PASSPORT!`. The phone banners read `You called it! +N points!` (Sam) / `Survey says: Passport!` (Rose), with the same fit checks.
  - Survey Says! `Name something you'd grab in a fire` (the CSV's third question): `My phone and charger`, `The family photo albums` and `Grandma's handwritten recipe book` tie for #1. Sam and Rose each tap one, then `🎉 REVEAL`. Both score, and both banners read `A 3-way tie! +N points!`, with the same fit checks at all three sizes (the reviewer's 360×560 two-line-name case).
  - Survey Says! `What would you save first` (the CSV's last question): two answers of 88 and 93 characters tie for #1 (the `LONG_TIE` pair from `apps/web` `hotSeat.fixtures.ts`). Sam and Rose each tap one. Both score, and both banners read `Tie! +N points! Survey says: <A> & <B>!` (either order). The answers may be cut short, but `Tie! +N points!` must be visible at every size.
  - Wild Scenario (round index 4, right after the first Survey Says!; #111 option C): the other six Demo Family seats join as raw `/ws/room` players and type 140-character answers: five differ only in their last word (`longWriteIn`), and aunt-maya's is one unbroken word in narrow glyphs (`UNBROKEN_WRITE_IN`, so it ranks narrowest and is the answer the TV keeps whole). Sam and Rose tap options. The GM turns auto-advance ON (D-29's 7 s hold) and taps REVEAL with the TV at `RR_FEUD_TV` (default `1280x720`; run again with `RR_FEUD_TV=1920x1080`). Within the 7 s (`paradeFails`): no paging; at most 4 bubbles; at most 2 whole long answers, each beside exactly its own author's face, and no author whole in two bubbles; the TV's rendered fit (PR #116 fit round) may fold more into "+N more" when the panel is full; one `+N more write-ins` bubble wearing exactly the other authors' faces (N also counts the survey's anonymous answers); every bubble inside the panel, uncut, faces clear of the text; the unbroken answer shows whole and wraps inside its bubble; the bubbles stay inside the parade's box; the scoreboard (inside the reveal board's clip too) and the "Next in Ns" pill stay on screen (`revealLayoutFails`); both phones' faces sit beside their options. Then the show moves past the reveal by itself, and the GM turns auto-advance off again.
- Evidence: `spice-{unhinged,cozy}-{gm,submit}`, `forms-bad-csv`, `forms-preview-approved`, `forms-imported`, `tv-wwt-vote`, `tv-wwt-reveal`, `tv-wwt-reveal-1920x1080`, `phone-wwt-reveal`, `phone-wwt-reveal-simple`, `tv-survey-vote`, `tv-survey-reveal`, `tv-survey-reveal-1920x1080`, `phone-survey-reveal`, `tv-survey-tie-reveal`, `phone-survey-tie-reveal-{full,simple}-{390x844,360x640,360x560}`, `tv-survey-long-tie-reveal`, `phone-survey-long-tie-reveal-{full,simple}-{390x844,360x640,360x560}`, `tv-scenario-writeins-<RR_FEUD_TV>` (e.g. `tv-scenario-writeins-1280x720`). The run also passes the hardware WebGL check and the `/tv` context-loss watch, and has 0 console errors.

## Fit check: Hot Seat worst cases (no server)

`rr-verify fit [--case long8,same12] [--size 1280x720,1920x1080]` (#111) serves `apps/web/src/acts/hotSeat/hotSeatFit.tsx` from a throwaway Vite server on `127.0.0.1` and renders each `FIT_CASES` reveal from `hotSeat.fixtures.ts` through the real `HotSeatTvStage` in GPU Chrome at 1280×720 and 1920×1080. `fitFails` (unit-tested in `scripts/journeys/review-111.test.mjs`) checks real DOM rects: the panel stays in the stage zone, no text is cut, every score chip is on screen, at most 4 bubbles and 4 faces per bubble, every author shows once, RTL answers lay out right to left, nothing is cut by the reveal board's own clip (#127), the bubbles stay inside the parade's box, and the `.rr-advance` "Next in Ns" pill sits on the panel (PR #116 merge gate). It writes one screenshot per case and size plus `fit-report.json`.

## Gotchas

- `Load Demo Family` (`seed-demo`) replaces the Feud bank with `content/demo/feud-rounds.json`. That file doesn't exist, so seeding **empties** the bank. The `show` journey reseeds, so it never sees Feud rounds. Import after seeding.
- The spice deck swap happens only on an untouched starter deck with 0 answers. After `gm-invites`/`survey` the deck is answered, so the journey records `deckSwapped` as a note and does not require it.
- An imported quote whose author is not on the current roster is skipped when the deck is built.
- Error toasts are `role="alert"`. Success summaries and warnings are `role="status"`. The bad-CSV preview is a real `400`, which Chrome logs as a console error. The journey allows exactly that one.
- A reveal sends the phone to the Chaos Controller (`phoneHandoff` → `reveal`), so the seat's reveal line is the `play-show-banner` headline (`.rr-show-banner-text strong`), not a card in the act's view (#78).
- During the show `/play` is exactly one screen tall (`height: 100dvh`). Controls come first (PR #92 review 2): the move pad (Simple, arrows ≥ 56 px) or ring (Full) grows into spare room but never below its floor, and the reveal-line banner is the one part that gives way (fewer lines, then clipped from its bottom). Below 740px tall the gaps, JUMP! / HONK! and Full's emotes get shorter; below 600px the header and the line's font tighten too. `revealLines` and the screenshots resize each phone to 360×640 and 360×560 (swapping in the long name there) and back, so later steps still run at 390×844. Landscape (640×360) scrolls on both master and this branch.
