# Family Feud (D-27): spice toggle, Google Forms importer, Who Wrote That?!, Survey Says!, Feud boards & Personal Jeopardy

The GM sets the show's tone with a Cozy/Unhinged switch in the GM Studio header. They paste a Google Forms CSV export into the `📋 Google Forms` workbench, preview it, approve items, and import them. The import builds the Feud bank. Every bank round plays in Act 3 on `/tv`, `/play` and `/gm`:

- **Who Wrote That?!** An anonymous quote. The phones guess which family member wrote it.
- **Survey Says!** The family's pre-show answers. The phones guess the #1 answer.
- **Family Feud boards** (DER-76/77). Built-in boards, plus every Most Likely To question with 2 or more names. Each team plays through one Face-Off rep.
- **Personal Jeopardy** (DER-77). Always the last round of Act 3.

Act 3 never re-asks a question the family answered before the show (DER-109): a Would You Rather plays as Spot the Minority or Read the Room, a Most Likely To as a board (2+ names) or the family's verdict (one name), and a Wild Scenario write-in as a "whose answer is this?" Who Wrote That?! titled with its question (preset Scenario picks with no write-in play like a Would You Rather, over up to six sides). Whoever a round is about sits it out (`show-sitting-out` to their phone only, `author_locked` from the server). Until the reveal such a round publishes `answeredCount` instead of `answeredSeatIds` and no `livePicks`, so no screen can tell who sits out; the TV shows "N locked in" and each phone learns its own lock-in from `show-answer-accepted`. The sit-out phone gets its own "Keep a straight face. Tap to lock in." button (`show-sit-out-lock-in`, confirmed by `show-sitting-out` with `lockedIn: true`): a decoy that counts toward `answeredCount` and the all-in beat like a guess and scores and records nothing, so the beat (and the early close) waits for every connected seat, sit-outs included; the timer and the GM still end the round otherwise. A round nobody connected can guess (everyone here sits it out or joined late) goes straight to its reveal with no points, and an open one whose last guesser leaves reveals at once (answers already accepted still pay their seats, and the revealed split counts them, so bars, faces and points agree). A round that opens straight to its reveal still shows its phase's title card there (`revealData.openedToReveal`). Only a question nobody answered plays as a live poll.

One phone, one ballot per round: a phone (device key) that leaves a seat holding the open round's ballot (an answer, a departed guest's kept answer, a decoy, or a sit-out) and takes another seat answers from the next round there: its phone hears `show-joined-late` and shows "You're in from the next round", and the server refuses its answer `joined_late` under the room lock (choice and write-in rounds and Goal Count Guess; Finish the Sentence has its own spectators, and Feud/Jeopardy buzzers are not affected). So a guest who taps Switch and rejoins cannot vote twice. A phone that arrives mid-round, a fresh phone taking a seat over, and the same phone coming back to its own seat (a reload) all play the open round.

Act 3 plays in phases (DER-110), each opened by a title card on the TV and named in the GM's `Jump to round` strip: Would You Rather → Finish the Sentence (with every Who Wrote That?!) → Most Likely To (with the Most Likely To boards) → Family Feud (the boards and every Survey Says!) → Personal Jeopardy. The answer stays off every public screen until the GM reveals it.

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
- `feud-reps` (DER-77): during a Feud faceoff or an open Jeopardy clue, each team has one rep (`faceoffGoldSeatId` / `faceoffCoralSeatId`).
  - Reps rotate between rounds. A seat alone on its team is always the rep. The quote's author or the clue's subject is never the rep.
  - Only the rep's phone gets a buzzer (`hotseat-buzzer` / `hotseat-jeopardy-buzzer`). Every other phone shows a spectator line (`hotseat-feud-spectator` / `hotseat-jeopardy-spectator`). The clue's subject sees `hotseat-jeopardy-subject` instead.
  - A buzz from any other seat is refused with `not_rep` (or `author_locked`) and changes nothing.
  - The GM's `🔄 Swap Rep` (`gm-feud-swap-{gold,coral}`, `gm-jeopardy-swap-{gold,coral}`) hands the team's buzzer to the next teammate.
  - The TV names both reps (`hotseat-feud-reps`, `hotseat-jeopardy-reps`).
  - A Most Likely To board is captioned `Most Likely To · Survey Says!` (`hotseat-feud-source`; `feud.source` = `most_likely`).
- `personal-jeopardy` (DER-77): Act 3 round `kind: personal_jeopardy`, untimed, with 3–4 categories of 200 / 400 / 600 squares about the family.
  - TV: `hotseat-jeopardy-board` / `-square[data-solved][data-winner]`, `-scores[data-gold][data-coral]`, the clue card `hotseat-jeopardy-clue[data-has-photo]` (with `hotseat-jeopardy-photo` on a Photo Receipts square), then `hotseat-jeopardy-answer` and, at the end, `hotseat-jeopardy-final`.
  - GM: `gm-jeopardy-panel`. Its `gm-jeopardy-square` buttons name each square's subject (`<small>`), and `gm-jeopardy-answer` shows the secret answer. The panel then shows the judging buttons for the phase: `gm-jeopardy-correct` / `-wrong` / `-skip`, then `-back` / `-finish`, and `-end` on the board.
  - The answer key (`answer`, `subjectSeatId`, `subjectName`, the full board) never reaches the room. `revealedAnswer` appears only in phase `revealed`.
  - End Jeopardy reveals the board (phase `done`) and pays each member of a scoring team that team's total.
- Pickers (#111): after a reveal, each voter's face (`hotseat-pickers`, `data-pickers` = seat ids) sits beside exactly the option they picked: an author tile, a Feud row, a bar row or their own write-in bubble. Groups over 5 show 4 faces and `+N`. While voting there are no `hotseat-pickers` on the TV.
  - Every seat that named a tied #1 scores.

## How to get to it (user POV)

1. GM Studio (`/gm/studio`): pick `Cozy` or `Unhinged` in the header. Build the roster first, because quote authors must be on it.
2. `📋 Google Forms` → paste the export → `🔍 Preview CSV` → tick the quotes to show → `✅ Import Approved Items`.
3. Start (or restart) the show on `/gm`. The deck is built when a run starts, so import before `🚀 START SHOW` / `Jump to act`, or go `Back to Lobby` first.
4. In Act 3, the rounds play phase by phase (DER-110). With the Demo Family import:
   - The Would You Rather rounds come first.
   - The Who Wrote That?! rounds play in the Finish the Sentence phase, beside the starters.
   - The imported Most Likely To question (`forms-ml-*`) plays as a Feud board in the Most Likely To phase.
   - The built-in Family Feud boards and every Survey Says! close the act before Personal Jeopardy.
   - Personal Jeopardy is always the last round.
   - The journey finds each round by kind and title (or quote) on the strip, never by index.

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
  - Family Feud at index 2 (DER-76), a built-in board:
    - The two phones split into Gold and Coral. Each is alone on its team, so each is its team's rep (DER-77): both have a live buzzer and no spectator line, and the TV's `hotseat-feud-reps` names both.
    - Sam buzzes, the host flips #1, three strikes hand over the steal, the steal is missed, and the control team banks it. Every member scores the bank × 10.
  - Survey Says! at index 4:
    - Every row is hidden.
    - The room JSON has no counts or totals.
    - Sam taps Passport, Rose another answer, then `🎉 REVEAL`.
    - `surveyCounts[Passport]` = 3 and `surveyTotal` = respondents. Only Sam scores.
    - No `hotseat-pickers` while voting, in both rounds. After each reveal (`checkPickers`, at 1280×720 and 1920×1080), Sam's and Rose's faces each sit beside the option they tapped, inside the TV panel.
    - The callout reads `3 OF 4 SAID: PASSPORT!`. The phone banners read `You called it! +N points!` (Sam) / `Survey says: Passport!` (Rose), with the same fit checks.
  - Survey Says! `Name something you'd grab in a fire` (the CSV's third question): `My phone and charger`, `The family photo albums` and `Grandma's handwritten recipe book` tie for #1. Sam and Rose each tap one, then `🎉 REVEAL`. Both score, and both banners read `A 3-way tie! +N points!`, with the same fit checks at all three sizes (the reviewer's 360×560 two-line-name case).
  - Survey Says! `What would you save first` (the CSV's last question): two answers of 88 and 93 characters tie for #1 (the `LONG_TIE` pair from `apps/web` `hotSeat.fixtures.ts`). Sam and Rose each tap one. Both score, and both banners read `Tie! +N points! Survey says: <A> & <B>!` (either order). The answers may be cut short, but `Tie! +N points!` must be visible at every size.
  - Most Likely To board (DER-77):
    - `grandpa-hal` joins as a raw `/ws/room` player that buzzes only when told. It lands on one phone's team.
    - The journey opens the board whose `feud.source` is `most_likely` (the imported question, no author). The TV caption reads `Most Likely To`.
    - The GM swaps the rep until the phone holds its team's buzzer. The bot's `show-feud-buzz` is then refused (`not_rep`): still the faceoff, same version.
    - `🔄 Swap Rep` hands the buzzer to Grandpa Hal. The teammate phone then has no `hotseat-buzzer` and shows `hotseat-feud-spectator`. The other phone keeps a live buzzer, and the TV names Grandpa Hal.
    - Hal buzzes, and his team gets control without the version moving.
  - Personal Jeopardy, the last round (DER-77):
    - Untimed, on the board, with 3–4 categories of 200 / 400 / 600 and nothing solved. No answer key is in `/api/room/info` (`jeopardyLeaks`).
    - The TV shows every square. The GM grid lists every square, and the journey picks one about none of the three seats in play when there is one.
    - After the clue opens, the journey reads the GM's answer and checks it is in no room state.
    - The TV clue card has a photo exactly when the clue has media, a reps line, and no answer box.
    - Each team's rep is never the subject. Each phone passes `repPhoneFails`: the rep has a buzzer; a non-rep has none and shows the spectator line, or the subject line.
    - The bot, when it is not a rep, is refused (`not_rep` / `author_locked`).
    - A rep buzzes: a phone's button, or else the bot. The phase becomes `answering`, and neither the version nor the scores move.
    - `gm-jeopardy-correct` banks the square's value for that team and reveals exactly the answer the GM saw. The TV and the phone (`hotseat-jeopardy-answer-play`) show it.
    - `gm-jeopardy-back` returns to the board: one clue fewer, the square solved with `data-winner` = that team, and that team picks next.
    - `gm-jeopardy-end` reveals the board (phase `done`, `hotseat-jeopardy-final`) and pays every member of the team the value, and nobody else (`jeopardyPayoutFails`).
  - Unit tests: `review-der77.test.mjs` pins `isRep`, `repOf`, `repPhoneFails`, `jeopardyLeaks`, `jeopardyPayoutFails` and `jeopardyFitFails`.
- Evidence: `spice-{unhinged,cozy}-{gm,submit}`, `forms-bad-csv`, `forms-preview-approved`, `forms-imported`, `tv-wwt-vote`, `tv-wwt-reveal`, `tv-wwt-reveal-1920x1080`, `phone-wwt-reveal`, `phone-wwt-reveal-simple`, `tv-survey-vote`, `tv-survey-reveal`, `tv-survey-reveal-1920x1080`, `phone-survey-reveal`, `tv-survey-tie-reveal`, `phone-survey-tie-reveal-{full,simple}-{390x844,360x640,360x560}`, `tv-survey-long-tie-reveal`, `phone-survey-long-tie-reveal-{full,simple}-{390x844,360x640,360x560}`, `tv-feud-faceoff`, `phone-feud-faceoff`, `tv-feud-steal`, `tv-feud-resolved`, `phone-feud-resolved`, `tv-feud-most-likely-faceoff`, `phone-feud-spectator`, `tv-jeopardy-board`, `gm-jeopardy-board`, `tv-jeopardy-clue`, `phone-jeopardy-clue-{full,simple}`, `tv-jeopardy-answer`, `tv-jeopardy-final`. The run also passes the hardware WebGL check and the `/tv` context-loss watch, and has 0 console errors.

## Fit check: Hot Seat worst cases (no server)

`rr-verify fit [--case long8,same12] [--size 1280x720,1920x1080]` (#111) serves `apps/web/src/acts/hotSeat/hotSeatFit.tsx` from a throwaway Vite server on `127.0.0.1` and renders each `FIT_CASES` reveal from `hotSeat.fixtures.ts` through the real `HotSeatTvStage` in GPU Chrome at 1280×720 and 1920×1080. `fitFails` (unit-tested in `scripts/journeys/review-111.test.mjs`) checks real DOM rects: the panel stays in the stage zone, no text is cut, every score chip is on screen, at most 4 bubbles and 4 faces per bubble, every author shows once, RTL answers lay out right to left, nothing is cut by the reveal board's own clip (#127), the bubbles stay inside the parade's box, and the `.rr-advance` "Next in Ns" pill sits on the panel (PR #116 merge gate). It writes one screenshot per case and size plus `fit-report.json`.

DER-77: the same run renders each `JEOPARDY_FIT_CASES` Personal Jeopardy stage (`jp-board`, `jp-photo-revealed`, `jp-plain-rebound`, `jp-photo-answering`, `jp-done`) at 1280×720, 1920×1080 and 3840×2160 (`JEOPARDY_FIT_SIZES`). Those cases cover the 4 × 3 grid with the longest titles, a 220-character clue with and without a photo, a 160-character answer, 24-character names, and the final board.
- The harness module is never on disk. The script's Vite plugin serves it from memory at `/__fitjp`, beside `hotSeatFit.tsx`, through the real `HotSeatTvStage`.
- Photo requests (`/api/gm/media/*`) get a tall placeholder SVG.
- `jeopardyFitFails` (unit-tested in `review-der77.test.mjs`) checks that:
  - the panel stays in its zone and nothing is clipped;
  - no category, clue, answer, banner, reps or score text is cut inside its box;
  - every square sits on the grid, and the square count matches;
  - `data-has-photo` matches the case, and the photo is drawn inside the clue card;
  - the answer box shows only when the clue is revealed;
  - the clue card does not overlap the answer or the reps footer;
  - the final board has its note.
- `--case` takes ids from either set. `--size` overrides both size lists.

## Gotchas

- `Load Demo Family` (`seed-demo`) replaces the Feud bank with `content/demo/feud-rounds.json`. That file doesn't exist, so seeding **empties** the bank. The `show` journey reseeds, so it never sees Feud rounds. Import after seeding.
- The spice deck swap happens only on an untouched starter deck with 0 answers. After `gm-invites`/`survey` the deck is answered, so the journey records `deckSwapped` as a note and does not require it.
- An imported quote whose author is not on the current roster is skipped when the deck is built.
- Error toasts are `role="alert"`. Success summaries and warnings are `role="status"`. The bad-CSV preview is a real `400`, which Chrome logs as a console error. The journey allows exactly that one.
- A reveal sends the phone to the Chaos Controller (`phoneHandoff` → `reveal`), so the seat's reveal line is the `play-show-banner` headline (`.rr-show-banner-text strong`), not a card in the act's view (#78).
- During the show `/play` is exactly one screen tall (`height: 100dvh`). Controls come first (PR #92 review 2): the move pad (Simple, arrows ≥ 56 px) or ring (Full) grows into spare room but never below its floor, and the reveal-line banner is the one part that gives way (fewer lines, then clipped from its bottom). Below 740px tall the gaps, JUMP! / HONK! and Full's emotes get shorter; below 600px the header and the line's font tighten too. `revealLines` and the screenshots resize each phone to 360×640 and 360×560 (swapping in the long name there) and back, so later steps still run at 390×844. Landscape (640×360) scrolls on both master and this branch.
