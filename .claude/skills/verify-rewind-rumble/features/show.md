# Full live show: Acts 1–5, Goal Bingo & the 2026 Wrapped Awards

Party night, end to end. The GM taps `🚀 START SHOW` on the `/gm` Live Show Producer and paces the server's show engine (`show-next`, `show-reveal`, `show-unfreeze`, `show-force-launch`, `show-skip`, `show-bingo-action`, `show-jump-act`, `show-reset-lobby`) through six phases: Act 1 Receipts!, Act 2 Freeze Frame, Act 3 Hot Seat, Act 4 Save 2026!, Act 5 Family Wrapped & Goal Bingo, and the Finale (2026 Wrapped Awards). `/tv` mounts each act's own stage over the live island (D-18: chibis keep running during every act). Each `/play` phone gets the act's answer view when there is something to answer and the live Chaos Controller otherwise. Simple Mode (D-19) keeps everything on one 390×844 screen.

## Sub-features

- `show-producer`: `/gm` `gm-producer` holds the pace buttons (`🚀 START SHOW`, `NEXT →`, `🎉 REVEAL`, `▶ UNFREEZE CLIP!`, `⚡ FORCE LAUNCH`, `SKIP ⏭`, `🏁 WRAP UP → LOBBY`), the `Jump to act` nav (`Act 1` … `Act 5`, `Finale`), the Goal Bingo tools (`Stamp All Done ✓`, `button[data-cell=N]`) and a two-tap `Back to Lobby` (`[data-pace="reset"]`; the first tap arms it as `Tap again to reset the show`).
- `show-tv-stages`: `tv-act-stage[data-show-phase]` with the act header `tv-act-header` (`Act N · <title>`, `Finale · 2026 Wrapped Awards`), and the act test ids `act1-stage`, `hotseat-*`, `save2026-tv-launched`, `wrapped-bingo-board`, `finale-champion`. Every phase is registered in `apps/web/src/acts/registry.ts`, so `tv-act-ready` (the unregistered-act fallback) never shows.
- `show-phone-handoff`: an open round takes the phone (answer view). Locking in, intros, reveals and watch steps hand it back to the Chaos Controller with a status banner (`Locked in`, `+N points!`, `Answer's on the TV!`, `Cheer for <name>!`).
- `show-cheer-bars`: on Act 3 reveals and the Act 5 `bingo_spotlight` the act's `RevealBar` mounts above the controller. Goal Bingo shows 2 cheers in Simple (`crushed_it`, `applause`) and 4 in Full. Taps count in `bingoSpotlight.reactions` and land in the TV feed.
- `show-goal-bingo`: the 5×5 card (free space at index 12, never counted as done), stamped cells, completed lines (`BINGO!` badge) and the spotlight callout for one cell.
- `show-finale`: the podium with the champion and each phone's personal award badge (`personalAwards[seatId]`).
- `show-gpu-budget`: `/tv` stays within D-17's budget for the whole show: `window.__kit3d.maxCalls ≤ 40` and `maxTriangles ≤ 25 000`.

## How to get to it (user POV)

1. In GM Studio (`/gm/studio`), load or build the roster and submissions (the demo is `Load Demo Family`; an empty deck falls back to the built-in content).
2. Open `/tv` on the TV. Phones scan the QR, land on `/play` and drop in on their seats.
3. On `/gm`, tap `🚀 START SHOW`, then pace each act with the producer buttons until the Finale podium.
4. Tap `Back to Lobby` twice to return everyone to the island.

## Driving it with rr-verify

Preconditions: a launched run (`launch`, then `doctor` green). The journey reseeds the roster with the Demo Family through the GM Studio UI and resets the live room over `/ws/gm` first, so `drive all` runs it last.

- `node scripts/rr-verify.mjs drive show --run-id <id>` opens 6 browser contexts: GM Studio at 1280×900 (Load Demo Family), `/tv` at 1280×720, a Simple phone (`grandma-rose`) and a Full phone (`cousin-sam`) at 390×844, `/gm` at 1100×1000, and a 390×844 `/gm` for the D-24 phone-width check. The rest of the Demo Family plus 20 guests join as raw `/ws/room` bots (28 players on the TV).
- Act 1: both phones lock in, the Full ring moves a chibi more than 0.3, the Simple HONK! reaches the feed, then the GM pauses and resumes the countdown: with everyone in, `▶ Resume` flashes `ALL IN!` and the server auto-reveals (no `REVEAL` click) → scores, scoreboard and the `+N points!` banner.
- Act 2: `frozen` → `▶ UNFREEZE CLIP!` → `unfrozen_reveal`. Act 3: vote, `REVEAL`, `Crushed it` on the Hot Seat bar → feed `Sam says they crushed it`.
- Act 4 (D-30 Mission Control): the public room state carries no gadgets and no order text; the Full phone shows its gadgets and Simple Mode at most 2. Each held order is read off its holder's screen (a bot's own frame, or the phone's `save2026-order` card) and worked by the gadget's owner: a bot sends the value, a phone uses real pointer gestures (spin the crank, drag the lever, hold the big red button 2s, squeeze ×N, − / + the dial, drag the plug onto the socket). The TV text never contains an order and no owner sees one it does not hold. The tank fills, `TANK FULL!` beats, and the show auto-advances with no GM click; the vault is mashed and auto-launches. Named shots: `act4-mission-control.png` (TV), `act4-phone-gadgets.png`, `act4-phone-simple-gadgets.png`.
- Act 5: OVER/UNDER bets, `REVEAL`, `SKIP ⏭` until `bingo_spotlight`. Then `Stamp All Done ✓` (25 cells, done count matches the server minus the free space, `BINGO!`), spotlight a done cell, and check the cheer bars (2 / 4 reactions + HONK). In Simple the page must not scroll (`scrollHeight ≤ 844`, every button bottom ≤ 844) and cheers are ≥ 64 px with ≥ 20 px labels. The server counts `crushed_it` and `applause`, the feed shows the reaction, and JUMP! lifts the chibi more than 0.3.
- Finale: the header, the champion name matches the server, and both phones' badges match `personalAwards`. Then the two-tap reset → `data-show-phase="lobby"` on every client.
- D-22 sets (26 `/ws/room` bots join in Act 1, so 28 chibis): every set swaps in on the same pinned `<canvas>`. A reveal scatters live once, and settles after a TV reload. In Act 4 a bot steers around the crowd (`navigate`), climbs the gantry onto the near fin, then rides the launch. The frame trace must run `pad → countdown → launching → gone`, and the rider must land on the foreground cloud. In the Finale a bot jumps onto the cloud's shutter pad. The 📸 frame must show, and show again on the press after the cooldown. Two rounds of six `Jump to act` swaps keep calls ≤ 40, triangles ≤ 25k, all 28 chibis and flat `__rrLobby.memory` (`tv-act-swaps.json`).
- Evidence: `tv-act1-reveal` … `tv-act4-launched`, `act4-rider-on-fin.png`, `act4-rider-landed-on-cloud.png`, `finale-family-photo.png`, `finale-photo-frame.png`, `tv-act5-bingo-live.png`, `tv-finale-live.png`, `play-act5-bingo-cheer.png` (Simple), `phone-full-act5-bingo-cheer`, `phone-simple-finale-badge`, `tv-back-in-lobby`, `tv-budget.json` (peak `maxCalls` / `maxTriangles`), and console errors = 0 across all 4 pages.

## Gotchas

- The journey replaces the run's roster with the Demo Family (8 members, 8 bingo cards from `content/demo/bingo.json`). Run it last, or relaunch, before journeys that count seats from a blank roster.
- The live room is in-memory for the life of the server. Lobby stats (toots, crown time) from members who were removed still feed the Finale awards, so a podium can name someone who is no longer on the roster (for example a `lobby` journey guest). Assert awards from `/api/room/info`, not from names you expect.
- The TV marks the free space with the tone `free`, not `done`. Count stamped cells against the server's `done` cells only.
- Simple Mode's Goal Bingo screen fits 390×844 with no headroom (last button bottom at about 832 px). Any new row above the Chaos Controller in Simple will scroll; check `play-act5-bingo-cheer.png` after touching `acts.css` or the cheer bar.
- The Full phone scrolls on the bingo spotlight. That is expected; only Simple has the one-screen rule.
- Pace with `expectVersion`-safe producer buttons through `paceTap` (it waits for the GM's `[data-pace-locked]` pace gate to clear, then for the server's version bump) and wait on `data-show-phase` / the server's `step`, never on sleeps.
- `show.mjs` hard-codes the Act 4 geometry it checks against (`FIN`, `ACT_CLOUD`, and `SHUTTER`, which is derived from the cloud) as copies of `kit3d/sets/rocket.ts` and `components/lobby/layout.ts` `ACT_LEDGE`. When a set moves, update them: D-28 moved the act cloud 2.7 units out and 2.1 forward, and the stale copy failed the rider-landing and shutter-pad checks for a cloud the rider had in fact landed on.
- D-29: the journey flips `gm-auto-advance` off. That setting lives in the server's memory for the rest of the run, so a later journey on the same run starts with Auto-advance off. Headless frame rate varies with machine load, so never assume a fixed pace.
