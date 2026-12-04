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
  - Reveal: `Wrote it!` (`hotseat-author`) sits on the author's tile, and `revealData.note` = `Written by <name>`. Phones go back to the Chaos Controller (every reveal does), so the phone verdict is the `play-show-banner` status: `+N points! Mess around on TV` or `Answer's on the TV! Mess around meanwhile`.
- `survey-says`: Act 3 round `kind: survey_says`.
  - Vote: a board of up to 4 answers, each plate labelled `Hidden until the reveal`.
  - Reveal: ranked bars, the `.is-top` row, and the callout `N OF T SAID: LABEL!`. `revealData.surveyCounts` and `surveyTotal` come from the bank.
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
    - The reveal note is `Written by Mom (Claire)`. Only Sam scores. Exactly one badge is on the TV, on Claire's tile, and it reads `Wrote it!`. The phone banners read `+N points!` (Sam) / `Answer's on the TV!` (Rose).
  - Survey Says! at index 3:
    - Every row is hidden.
    - The room JSON has no counts or totals.
    - Sam taps Passport, Rose another answer, then `🎉 REVEAL`.
    - `surveyCounts[Passport]` = 3 and `surveyTotal` = respondents. Only Sam scores.
    - The callout reads `3 OF 4 SAID: PASSPORT!`. The phone banners read `+N points!` / `Answer's on the TV!`.
- Evidence: `spice-{unhinged,cozy}-{gm,submit}`, `forms-bad-csv`, `forms-preview-approved`, `forms-imported`, `tv-wwt-vote`, `tv-wwt-reveal`, `phone-wwt-reveal`, `tv-survey-vote`, `tv-survey-reveal`, `phone-survey-reveal`. The run also passes the hardware WebGL check and the `/tv` context-loss watch, and has 0 console errors.

## Gotchas

- `Load Demo Family` (`seed-demo`) replaces the Feud bank with `content/demo/feud-rounds.json`. That file doesn't exist, so seeding **empties** the bank. The `show` journey reseeds, so it never sees Feud rounds. Import after seeding.
- The spice deck swap happens only on an untouched starter deck with 0 answers. After `gm-invites`/`survey` the deck is answered, so the journey records `deckSwapped` as a note and does not require it.
- An imported quote whose author is not on the current roster is skipped when the deck is built.
- Error toasts are `role="alert"`. Success summaries and warnings are `role="status"`. The bad-CSV preview is a real `400`, which Chrome logs as a console error. The journey allows exactly that one.
- `HotSeatPlayView`'s `RevealCard` (`hotseat-result`: `You called it.`, `It was <name>!`, `Survey says: …!`) is not shown on a live phone. `phoneHandoff` sends every reveal to the Chaos Controller, so don't wait on it (#78).
