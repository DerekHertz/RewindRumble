# Live lobby: TV island, phone controllers & GM remote

On party night the TV opens `/tv`: the kit3d (D-17) cel-shaded floating "2026" island where every connected family member is a Rapier-driven Paper-Mario chibi standee (their selfie stitched on the head when they made one), next to a physical 3D QR slab (rounded modules, ink/cream towers, golden pines, dice and stars). Phones on the home Wi-Fi scan it, land on `/play`, tap their own face to claim a roster seat (or join as a guest) and drive their chibi with a move ring, JUMP, Swap Hat and HONK / POP / TOOT! chaos buttons. The GM runs the night from `/gm`: snapping the QR flat so it really scans (yeeting anyone standing on it), the soundboard, TV sound, unstick-all, start/pause/back-to-lobby, guests and kicks. Everything is driven by the authoritative live room on the GM port (`/api/room/info`, `/ws/room`, `/ws/gm`).

## Sub-features

- `lobby-tv`: `/tv` renders the WebGL island with Rapier physics (`data-webgl="ok"`, `data-scene="ready"`), the HUD of solid cream cel cards (title, `X / N IN LOBBY`, `👑 QR Moon Monarch`, JOIN chip, chaos feed capped at 3, roster dock, corner mini-QR) and the test hooks `data-testid="tv-lobby"`, `data-phase`, `data-qr-snapped`, `data-qr-morph`, `data-connected-count`, `data-last-sfx`, `data-yeet-count`, `data-paused`.
- `lobby-qr-slab`: the QR is a 3D slab built from `qrcode.create(joinUrl, {errorCorrectionLevel: "M"})` after `@every-qrcode/core` normalizes the URL. Its QR Role Map keeps towers on data modules only (finders, alignment, timing and format stay crisp), and Link DNA seeds a per-room city (FNV fallback on plain-http LAN TVs). In chaos mode it floats tilted beside the deck with a collider. Snapped (a 0.45 s morph), it flies camera-aligned and dead flat, the face swaps to sharp square modules with a cream quiet zone, and jsQR decodes it off the TV canvas. A running double jump from the deck's back-right edge lands on it (a single jump can't); whoever rides it longest is the 👑 QR Moon Monarch. Snapping launches riders (`💥 YEET! N players launched!`, starburst, whoosh + boing). Release springs it back.
- `lobby-play-picker`: `/play` shows `Tap Your Face to Join!`, a 2-column face grid, `In lobby · reclaim` on taken seats, the giant `🚀 DROP IN AS <NAME>!` button in an opaque paper bar stuck to the bottom of the screen (`play-drop-bar`; no card ever peeks through or around it), and `+ Join as Guest` (name 1–24, color, hat).
- `lobby-play-simple`: the `Simple | Full` pill (`play-mode`, a 2-radio group labelled by the `Buttons:` caption beside it; Left/Right/Home/End switch it, focus ring `#1E4578`; on the picker and the controller, stored as `localStorage["rr-play-mode"]`). Steering always ends in a zero move: each finger is tracked by pointer id (lifting one hands off to another), and pointercancel, lost capture, sliding off the pad, window blur, a hidden tab, a Simple ↔ Full switch and unmounting all stop the avatar at once (`lib/steering.ts`). Simple shows a 4-arrow pad (`play-simple-pad`, `Walk up/down/left/right`, hold to walk) and giant `🦘 JUMP!` and `📢 HONK!`, and hides Swap Hat, POP, TOOT! and the ring. Full is the default.
- `lobby-fall-props`: walk off the island and you plummet (gravity ×2.6 under the deck line), POOF! at y < −2.4, and drop back in from y 4.2 over the open deck with a dust puff. Seven loose props (cushions, beach ball, die front-right, gift, popcorn) get kicked, blasted by TOOT!/MEGA RIP (capped at 15 u/s across, 11 u/s up however many stack) and POOF! back too. Respawn drops avoid live chibis, live props and drops already handed out that frame (staggered upward when the deck is packed). `window.__rrLobby.falls` logs `{id, airborneMs, plummetMs, dropMs}`; `__rrLobby.props` / `propVel` have the prop centres and velocities.
- `lobby-play-controller`: top bar (avatar, name, hat, `● Live`, Switch), the dual-mode move ring (drag, or tap N/S/E/W to hop), `🦘 JUMP!`, `🎩 Swap Hat` (cycles 8 hats), and the chaos bar `📢 HONK`, `🎉 POP`, `💨 TOOT!` with a live cooldown (hold ≥450 ms for a mega-rip).
- `lobby-reclaim-kick`: claiming a seat already in use on another phone moves it to the new phone and sends the old phone a `kicked` banner. A GM kick does the same with `Removed by Game Master`.
- `lobby-gm-remote`: `/gm` `GM LIVE REMOTE` shows the phase and `X/N` pill, TV sound, Unstick All, `SNAP QR FLAT` / `RELEASE 3D QR`, `START SHOW →` / `← BACK TO LOBBY`, `PAUSE` / `RESUME`, a 6-pad soundboard (Toot, Mega Rip, Rimshot, Airhorn, Dramatic, Applause), and a live roster with Kick and `+ Add Guest`.
- `lobby-stage`: any phase other than `lobby` shows the `🚀 Act 1: Receipts! — Coming in Phase 3` card. Pause shows a banner.

## How to get to it (user POV)

- The GM opens `http://<pc>:3001/tv` on the TV and `http://<pc>:3001/gm` on their own phone or laptop. Both are linked from the Home Hub at `/`.
- Family phones on the same Wi-Fi scan the TV's QR (or type the JOIN chip URL), which opens `http://<pc>:3001/play`. The live room is only on the GM port. It is never tunneled, so remote family can't join the lobby.
- Phones tap their face, then play. The GM snaps the QR flat when someone's phone camera struggles with the 3D city.

## Driving it with rr-verify

Preconditions:

- `rr-verify doctor` reports `DOCTOR OK`, and `rr-verify setup` has installed `jsqr` next to `playwright-core`.
- The journey creates `Lobby Lou <stamp>`, `Lobby Bea <stamp>` and `Lobby Kai <stamp>` through `setupMember()`, then resets the shared room (lobby, unpaused, unmuted, QR in 3D) over `/ws/gm` as setup.
- Pages are `/tv` (1280×720), two phones on `/play` (390×844, touch, dpr 2) and `/gm` (1100×900), each in its own browser context so their sockets are independent.

- **TV renders.** Open `<gm>/tv` → `[data-scene="ready"]`, `data-webgl="ok"`, a canvas at least 1200×680, the JOIN chip shows `/api/room/info`'s `joinUrl` (this run's GM port `/play`), the corner mini-QR (`tv-mini-qr`) decodes to the same URL with jsQR, and the starting state is `data-phase="lobby"`, `data-qr-snapped="false"`, `data-qr-morph="chaos"`.
- **Props at rest.** Right after load, `__rrLobby.props` has 7 bodies on the deck, the party die front-right at ≈ (4.15, 2.75).
- **Phone joins.** Phone 1 → `heading "Tap Your Face to Join!"` → tap Lou's face → the DROP IN bar is sticky at `bottom: 0`, paper-opaque with a 3 px ink top border, 33 hit-test points across it land on the bar, and scrolled to the end the last face row sits above it → `🚀 DROP IN AS …` → `play-name` shows Lou and `● Live`. TV `data-connected-count` goes up by 1, the GM roster row shows online, and `/api/room/info` has the seat connected.
- **Reclaim.** Phone 2 sees Lou's card labelled `In lobby · reclaim` and drops in. Phone 1 shows `play-kicked` mentioning `another phone` and is back on the picker. The seat stays online.
- **Guest.** Phone 1 → `+ Join as Guest` → name `Gus <stamp>` → controller shows the guest. The TV dock and GM roster list the guest.
- **Controls.** Phone 2 drags `play-move-ring`, taps an arrow and `🦘 JUMP!` with no errors. `🎩 Swap Hat` changes `play-hat` and the server seat's hat. `💨 TOOT!` puts `💨 … tooted` in the TV feed, the button shows a countdown, and a second tap shows `recharging` in `play-notice`.
- **Mode pill.** Radiogroup `Buttons:` has exactly 2 radios with the caption left of the pill; on Full, ArrowLeft → Simple (focus follows, 4 px `rgb(30, 69, 120)` ring), ArrowRight → Full.
- **Switch mid-drag.** Phone 2 holds a ring drag toward the deck centre, a script click flips to Simple: the chibi drifts < 0.2 over 700 ms while the finger is still down.
- **Simple Mode.** Phone 2 taps `Simple` → pad of 4 arrows (≥ 64 px, ≥ 20 px labels), no Swap Hat / TOOT! / ring. Holding `Walk up` moves the chibi on the TV; holding `Walk down` then firing window `blur` (and, separately, `visibilitychange` → hidden) stops it with the finger still down and no arrow lit; `📢 HONK!` puts `📢 … honked!` in the feed, and `rr-play-mode` is `simple` in localStorage. `Full` restores the ring.
- **Ride the slab.** Kai's seat is claimed over a raw `/ws/room` socket (the same messages a phone sends) and steered closed-loop with the TV's read-only `window.__rrLobby.positions` hook: run to the deck's back-right edge, JUMP, JUMP again after the 380 ms cooldown. `tv-monarch` names Kai and his chibi stands about 3.3 above the deck (`tv-qr-moon-monarch.png`). Up to 3 attempts; a miss falls off and respawns.
- **Snap and scan.** GM `SNAP QR FLAT` → `data-qr-snapped="true"`, `data-qr-morph="flat"`, `data-yeet-count` +1, a `💥 YEET! N players launched!` toast with N ≥ 1 (Kai), and the mini-QR is gone. A raw TV screenshot of the flat 3D slab (`tv-snapped-raw.png`) decodes with jsQR to the `joinUrl`. `RELEASE 3D QR` → `data-qr-snapped="false"`, morph back to `chaos`, mini-QR back.
- **Soundboard.** GM `Rimshot` → TV `data-last-sfx="rimshot"`. `Applause` → `applause`.
- **Show controls.** `START SHOW →` → `tv-stage-card` with `Act 1: Receipts!`. `PAUSE` → `data-paused="true"`, phone 2 stays `● Live`. `← BACK TO LOBBY` and `RESUME` clear both. `Unstick All` puts a parachute line in the feed.
- **Kick.** GM `Kick Gus <stamp>` → guest gone from both rosters and `/api/room/info`, and phone 1 shows `Removed by Game Master`.
- **Fall off.** Kai walks off the +z edge → a new `__rrLobby.falls` entry and he stands back on the deck (`tv-after-poof`).
- **Clean console.** Zero console errors and page errors on `/tv`, both phones and `/gm`.
- **Proof.** Run `rr-verify drive lobby`. That produces `proof.json`, screenshots and ARIA snapshots (`tv-lobby-chaos`, `phone1-face-picker`, `phone1-controller`, `phone1-kicked`, `phone2-toot-cooldown`, `tv-after-toot`, `phone2-simple-mode`, `tv-qr-moon-monarch`, `tv-qr-snapped-flat`, `gm-remote`, `tv-stage-paused`, `gm-after-kick`, `tv-after-poof`), `tv-snapped-raw.png` and `console-<page>.log` per page.

## Gotchas

- The room is shared, in-memory state for the life of the server. Phase, pause, mute and snap persist across journeys and manual pokes, and guests from earlier attempts stay until they leave. That is why the journey resets the room first. Seat counts are checked as deltas, never absolutes.
- Headless Chrome renders with SwiftShader at about 17 fps. Physics runs on a fixed step, so the slab morph (0.45 s) and drop-ins look slower than on a real TV. Wait on the `data-*` hooks, never on sleeps.
- Stick axes: `x` is screen-right, `y` is away from the camera (`ringVector` flips screen-down). World `-z` (deck → slab) is stick `(0.71, 0.71)`. The double jump is rejected within 380 ms of the first, so a script that double-taps faster never leaves the ground twice.
- `player-hat` is not followed by a snapshot. The TV keeps a local hat override until the next snapshot, so assert hats through `/api/room/info`, not the TV dock alone.
- Honk is an emote, not a soundboard clip. The GM soundboard has no Honk pad, and `data-last-sfx` only changes for GM soundboard clips; the scene's own honk, pop and toot sounds play locally.
- TV audio needs a user gesture. Headless runs never unlock it, so `data-last-sfx` proves the clip was dispatched, not that a speaker played it.
- The live room is GM-port only. The `tunnel-isolation` journey proves `/api/room/info`, `/ws/room` and `/ws/gm` are 404 on the submit port and that the guard 403s tunnel headers on `/api/room/info`.
