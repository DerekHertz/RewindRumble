# Unhinged Survey

Step 4 of the blind-drop portal is a one-tap survey: Would You Rather (2 giant buttons), Unhinged Scenarios (4 preset buttons or `✏️ Or write my own answer`) and Most Likely To (tap a family member's face), each with an optional one-line defense or roast. Every tap saves instantly and only that player and the GM ever see the answer. In GM Studio, the `🔥 Survey` tab shows who has answered, loads the Unhinged 11-Q or Clean PG starter deck, edits the deck inline, and reviews answers behind Blind Box Mode with a per-question Peek.

## Sub-features

- `survey-deck` starts every new workspace with the 11-question Unhinged deck (`survey-questions.json`, ids from `content/survey-presets.json`: a D-27 mix of `unhinged-NN` and `feud-unhinged-NN`, starting `unhinged-01`).
- `survey-pill` adds the `🔥 Unhinged Survey` step pill with a live `answered/total` badge (`✓ all done` when complete).
- `survey-wyr` saves a Would You Rather tap (`selectedChoice`) plus a `🛡️ Defend yourself` note.
- `survey-custom` lets Scenario cards switch from a preset to a written answer; saving clears the preset (`selectedChoice: null`).
- `survey-most-likely` saves a tapped family member (`targetMemberId`) plus a `🔥 Roast them` note.
- `survey-persist` restores every pick, custom answer and note when the same link is reopened.
- `survey-blind-drop` keeps other players' sessions, pages and the submit port free of these answers; a foreign `DELETE` returns 404.
- `survey-gm-review` shows `X / N players answered` with per-player counts, and hides answers in Blind Box Mode until `👀 Peek`.
- `survey-gm-editor` edits, adds, reorders and deletes questions; `💾 Save questions` reaches `/submit` on the next page load.
- `survey-presets` loads a starter deck from the `Starter decks` region: `🧁 Load Cozy Deck` (6 questions, `feud-cozy-*`/`clean-06`) or `🌶️ Load Unhinged Deck` (11 questions), with an inline `role="alert"` confirm when answers or unsaved edits exist. The deck matching the show's spice wears a `Matches the … spice` badge.

## How to get to it (user POV)

- Player: open `http://127.0.0.1:<submitPort>/submit?invite=<token>` and tap the step pill `🔥 Unhinged Survey` in the navigation `Steps`. Each question is a region named `Question N of M`.
- GM: open `http://127.0.0.1:<gmPort>/gm/studio` and click the tab `🔥 Survey`. Regions `Survey progress`, `Starter decks`, `Question editor`, the switch `Blind Box Mode`, and one group `Responses to question N` per question.

## Driving it with rr-verify

Preconditions:

- `rr-verify doctor` reports `DOCTOR OK`.
- The journey creates `Survey Sam <stamp>` (nickname `Sam`) and `Blind Bea <stamp>` through `setupMember()`. The deck must still be the default Unhinged deck (no journey before it edits the deck). The step pill wears the show's spice (D-27): on a fresh run it reads `🔥 Unhinged Survey`, but after `gm-invites`' `Load Demo Family` the spice is Cozy and it reads `🧁 Cozy Family Survey` over the same Unhinged deck.

- **Open.** On the submit port, open Sam's link. The `Steps` button `/Unhinged Survey/` contains `0/11`. Click it; 11 regions `/^Question \d+ of 11$/` render. `survey-questions.json` holds 11 questions (2 wyr, 4 scenario, 5 most-likely).
- **WYR.** In `Question 1 of 11`, click `/Lick the airport TSA security bin/`; the card's `role=status` shows `Saved ✓`. Fill `/Defend yourself/`, click `Save note`. `survey-answers.json` has `selectedChoice: 1` and the note; the button has `aria-pressed=true`.
- **Custom scenario.** In `Question 3 of 11`, click `/Floor it/` (saved as `selectedChoice: 3`), then `✏️ Or write my own answer` (`aria-pressed=true`), fill textbox `Your own answer`, click `Save my answer ✨`; it becomes `✓ Your answer is saved`. On disk `customAnswer` is set and `selectedChoice` is `null`; the preset is no longer pressed.
- **Most Likely To.** In `Question 7 of 11`, click Bea's name, fill `/Roast them/` and press Enter. On disk `targetMemberId` is Bea's id with the roast. The pill shows `3/11`.
- **Reload.** Reload and reopen the step: the WYR button is pressed, `Your own answer` holds the custom text, Bea is pressed, the note is restored.
- **Blind drop.** Bea's `GET /api/submit/<token>/session` has `mySurveyAnswers: []` and its body has neither secret string; Bea's `DELETE …/survey/unhinged-03` is 404 and Sam's answer stays on disk; `GET /api/gm/overview` on the submit port is 404. Bea's own survey page shows `0/11`, zero `✓ Answered` badges and none of Sam's text.
- **GM review.** On the GM port click `🔥 Survey`. In `Survey progress`, the list `Answers per player` shows Sam with `3/11`. Turn the `Blind Box Mode` switch on if needed. The group `Responses to question 3` shows `🙈 Hidden in Blind Box Mode` and the page HTML lacks the custom answer; `👀 Peek` reveals it while question 1 stays hidden.
- **GM edit.** In `Question editor`, prefix textbox `Question 1 prompt`, click `➕ Would You Rather`, fill `Question 12 prompt`, `Question 12 choice 1` and `Question 12 choice 2`, click `💾 Save questions`; the toast `Survey questions saved! 🎉` appears. `survey-questions.json` has 12 questions, the edited Q1 and a UUID-id Q12; Sam still has 3 answers.
- **Edit reaches /submit.** Reopen Sam's link: the pill shows `3/12`, `Question 1 of 12` and `Question 12 of 12` carry the new headings, and tapping `/Wedding crocs/` saves to the new question id.
- **Proof.** `rr-verify drive survey` writes `proof.json` and `01-survey-start` through `10-submit-after-edit` (`.png` + `.aria.yml`).

## Gotchas

- Survey writes share the per-invite rate-limit bucket (40, refilling 0.5/s) with uploads and prompts. Each tap is one write; notes and custom answers save only on their button or Enter.
- Saving the deck deletes answers that no longer fit (removed question, kind change, choice index out of range, custom answers turned off). Re-wording a prompt or choice keeps answers. Loading a different preset therefore wipes the other deck's answers; reloading the active preset keeps them.
- Deleting a member deletes their answers **and** every Most Likely To pick of them. `seed-demo` clears all answers but keeps the deck.
- The pill and done-screen counts only count answers to questions in the current deck.
- If the GM empties the deck, the survey pill disappears from `/submit`.
