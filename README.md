<div align="center">

<img src="assets/icon.png" width="72" height="72" alt="Rewind Rumble icon">

# Rewind Rumble

A local-first family game show: one TV laptop, phones on the same Wi-Fi, and a host remote. Relatives off the Wi-Fi can join over an optional temporary Cloudflare quick tunnel.

![Rust](https://img.shields.io/badge/Rust-Axum%20%2B%20Tokio-B7410E?logo=rust&logoColor=white)
![React 19 + TypeScript](https://img.shields.io/badge/React%2019-TypeScript-3178C6?logo=typescript&logoColor=white)
![Three.js + Rapier3D](https://img.shields.io/badge/Three.js-Rapier3D-000000?logo=threedotjs&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-2E7D32)

</div>

![The /tv lobby: chibis on the wooden deck, the floating QR Moon on the right, and the roster dock](docs/screenshots/lobby-qr-moon.png)

<p align="center"><sub>The <code>/tv</code> lobby. Each phone drives one chibi. The floating moon is the join QR code; <b>Snap QR Flat</b> unfolds it into a flat code phones can scan.</sub></p>

## Demo

All screenshots use the fictional Demo Family from [`content/demo/`](content/demo).

### TV (`/tv`)

The host runs the show on the TV. Players answer on their phones, with no app install and no login.

| Segment | What happens |
| :--- | :--- |
| Lobby | Players run, jump, honk, and toot on a floating island while everyone joins. |
| Act 1: *Receipts!* | Guess who sent each family receipt. Picks stay secret until the reveal. |
| Act 2: *Freeze Frame!* | A family video pauses on a frame. Guess what happens next. |
| Act 3: *Hot Seat* | Vote on the survey. In opinion polls, each chibi runs to its coaster as soon as its phone taps. |
| Act 4: *Save 2026!* | Co-op Mission Control: your phone shows orders for gadgets on *other* phones, so the room has to shout. Every player plays before the rocket launches, unless the host excuses them or their dropped phone does not come back in time. |
| Act 5: *Family Wrapped* | Bet Over or Under on family stats, then the host spotlights each member's 5×5 Goal Bingo card. |
| Finale: *2026 Wrapped Awards* | Champions run to the podium, then everyone scrambles for the family photo. |

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/act3-hot-seat.png" alt="Act 3 on /tv: the Hot Seat reveal card with the vote split and points, chibis on the coaster rug"></td>
    <td width="50%"><img src="docs/screenshots/act4-mission-control.png" alt="Act 4 on /tv: Mission Control with the rocket fuel tank, who is shouting at whom, and a ticker of finished orders"></td>
  </tr>
  <tr>
    <td><b>Act 3, Hot Seat.</b> The reveal shows the vote split and the points.</td>
    <td><b>Act 4, Mission Control.</b> The TV shows only who is shouting at whom, never the order itself.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/act5-goal-bingo.png" alt="Act 5 on /tv: a 5x5 Goal Bingo card in the spotlight"></td>
    <td width="50%"><img src="docs/screenshots/finale-podium.png" alt="Finale on /tv: the awards card, the champion on the 3D podium, and the trophy categories"></td>
  </tr>
  <tr>
    <td><b>Act 5, Goal Bingo.</b> The host spotlights each member's card and stamps goals.</td>
    <td><b>Finale.</b> The champion runs to the 3D podium, then the set opens for the family photo.</td>
  </tr>
</table>

### Phones and host over the quick tunnel

Captured during a full show played by 4 phones on a live `https://*.trycloudflare.com` link, with the TV and host remote on the host PC.

<table>
  <tr>
    <td width="25%"><img src="docs/screenshots/phone-tunnel-lobby.png" alt="Phone /play controller for Sam on the public link, with the 📶 95 ms latency badge, the move ring, Swap Hat and JUMP buttons"></td>
    <td width="25%"><img src="docs/screenshots/phone-tunnel-act.png" alt="Phone /play during Act 3 Hot Seat: Locked in, ALL IN!, 📶 41 ms"></td>
    <td width="50%"><img src="docs/screenshots/gm-public-link-pill.png" alt="Host remote /gm: the Join Code panel with the 🌐 Public (temporary) pill, the 8-character code, the public /play?room= link and the NEW JOIN CODE button"></td>
  </tr>
  <tr>
    <td><b>Phone lobby.</b> The <code>📶 NN ms</code> badge shows the round trip to the server.</td>
    <td><b>Phone in Act 3.</b> Locked in; the round reveals once every phone is in.</td>
    <td><b>Host remote.</b> The <b>🌐 Public (temporary)</b> pill, the join code, the public link, and <b>🔁 NEW JOIN CODE</b>.</td>
  </tr>
</table>

![The /tv lobby with the JOIN banner and QR Moon pointing at the trycloudflare.com link, and three guests who dropped in over it](docs/screenshots/tv-lobby-tunnel.png)

<p align="center"><sub>With the tunnel up, the TV's JOIN banner and QR Moon point at the public link. The link in these screenshots is closed.</sub></p>

## Quickstart with the Demo Pack

You need Node.js 22, pnpm 12 (`package.json` pins `pnpm@12.23.0`), and a stable Rust toolchain.

1. Install dependencies and build the web app.

   ```bash
   pnpm install --config.strict-dep-builds=false
   pnpm build
   ```

   With pnpm 12, a plain `pnpm install` stops with `ERR_PNPM_IGNORED_BUILDS` because it skips `esbuild`'s build script. `--config.strict-dep-builds=false` turns that into a notice ("Packages awaiting approval: esbuild"), and `pnpm build` works without the skipped script. The merge gate installs the same way.

2. Start the server. Bind `:3001` to `0.0.0.0` so phones on your Wi-Fi can reach it.

   On macOS and Linux:

   ```bash
   RR_WEB_DIST=apps/web/dist RR_GM_BIND=0.0.0.0:3001 RR_SUBMIT_BIND=127.0.0.1:3002 pnpm dev:server
   ```

   On Windows PowerShell:

   ```powershell
   $env:RR_WEB_DIST = "apps\web\dist"
   $env:RR_GM_BIND = "0.0.0.0:3001"
   $env:RR_SUBMIT_BIND = "127.0.0.1:3002"
   pnpm dev:server
   ```

3. Open `http://localhost:3001/gm/studio` and select **Load Demo Family**. GM Studio writes 8 fictional members, their Goal Bingo cards, and the default survey deck to `content/local/`.
4. Open `http://localhost:3001/tv` on the TV and click the page once to unlock audio.
5. Open the host remote on the TV laptop itself: `http://localhost:3001/gm`. To run it from a second device instead, pair that device once from the laptop (see [Run /gm from a second device](#run-gm-from-a-second-device-game-day)); until then it gets a "Pair this device" page.
6. Scan the QR code on the TV with a phone, or open `http://localhost:3001/play` in another tab.
7. On `/gm`, select **Start Show**.

To test solo as the GM, run `pnpm playtest:bots -- --url http://127.0.0.1:3001 --live` (more options: `--bots 10 --moon-climbers 3`; `--help` lists them). There is no default server: `--url` (or `RR_URL`) is required, and the real room's ports 3001/3002 are refused without `--live`, so a test run against a throwaway server on other ports can never land in a family's live show. Bots join as fictional guests (up to 20), climb the QR Moon, answer every act, shout and work Act 4 Mission Control orders, rejoin if their connection drops and leave on Ctrl+C. Guest bots never touch roster seats, so they are safe to run while family members join. `--roster` makes bots claim free roster seats instead; use it only for GM-only runs, because a roster seat goes to whoever joined it last and a bot could bump someone picking the same seat. `pnpm playtest:bots -- --self-test` (or `node --test scripts/playtest-bots.test.mjs`) checks the bot logic without a server.

For frontend hot reload, keep `pnpm dev:server` running and run `pnpm dev:web` (Vite on port `5173`) in a second terminal.

## Play and host from one phone (game day)

If you're playing too, pair one phone as the **host phone**. It keeps the normal `/play` controller, so you join a seat and answer like everyone else, and a slim host bar sits at the bottom: ⏪ Back, the pacing button (START SHOW, REVEAL, NEXT →), ⏭ Skip, and ▴ for more. "More" opens ⏸ Pause room / ▶ Resume room, the Auto-next ON/OFF switch, the Act Jumper (Act 1–5 and Finale; tap a chip, then tap **Sure?**), the timer (pause, resume, +15s), Act 3's round chips, the Feud board (flip, strike, swap rep) the Jeopardy board (✓ correct, ✗ wrong) and a Room section (snap the TV QR flat, a sound pad, add a guest, kick a seat, new join code). The controller gives up exactly the bar's height, so the bar never covers an answer, even on a 360×640 phone.

1. Start the server with `RR_GM_BIND=0.0.0.0:3001` (see [Quickstart](#quickstart-with-the-demo-pack)), so the phone can reach it over your Wi-Fi.
2. On the TV laptop itself, open `http://localhost:3001/gm` and select **📱 PAIR HOST PHONE** in the **Host Phone** panel. Pairing only starts on the laptop: another device that opens `/gm` gets `403` from the pairing API.
3. Scan the QR code next to the code with the host phone's camera. Or open `http://<your-lan-ip>:3001/play#pair` on the phone and type the 8-character code. The code works once, for 2 minutes. Wrong guesses are rate-limited (`429`), and 5 wrong tries cancel the code.
4. The phone shows the host bar. Pick your seat and play. `/gm` shows **Paired: <phone> · 🟢 online**.
5. To take the controls away, select **✕ REVOKE** on `/gm`. The phone's host bar closes immediately and its token stops working; the phone keeps its player seat. Pairing a second phone also retires the first. A pairing ends by itself after 12 hours: the server refuses the phone's next command and closes its socket (`an_expired_pairing_closes_open_host_sockets_on_their_next_command` in `crates/server/tests/host_remote.rs`). A server restart clears pairing, so pair again after a restart.

Rules the server enforces:

- **The host bar needs pairing, and pairing starts only on the laptop.** A phone gets the host bar only after it redeems a code, and only the TV laptop itself (`localhost`) can create one: another device that opens `/gm` gets `403` from the pairing API.
- **The host bar is not a GM pass.** Host pairing grants only the host bar's show controls. A device on your Wi-Fi that opens `/gm` or GM Studio, the host phone included, gets the **Pair this device** page until the laptop pairs it as a GM device, which is a separate pairing (see [Run /gm from a second device](#run-gm-from-a-second-device-game-day)).
- **Tunnel traffic is always refused.** The host phone works only on the GM listener (`:3001`) from your network. Any request that carries a tunnel or proxy header (`cf-connecting-ip`, `cf-ray`, `cdn-loop`, `x-forwarded-for`, or a `trycloudflare` Host) is refused, even with a valid token, and the guest listener (`:3002`, the one the tunnel uses) has no host routes at all. Never pair through the public link.
- **A join code is not a host pass.** The room's join code, the TV QR, and a seat never grant host controls. Only a code from the laptop's `/gm` does.
- **Show controls only.** The token (an `HttpOnly`, `SameSite=Strict` cookie, never in a URL and never logged) can send only live-show commands: pacing, back, skip, jump to round, timer, Feud flip/strike/swap rep, Jeopardy correct/wrong, Finish the Sentence reveal/skip, room pause/resume, jump to an act or the Finale, the auto-advance switch, and the Room section: snap the TV QR, a sound pad, add a guest, kick a seat and rotate the join code. START SHOW from the phone works only in the lobby, so it can never restart a running show. The Room section's New Join Code, QR snap, Add Guest and Kick carry the room version the phone last saw, and a kick also names who holds the seat: a second New Join Code made against the same room (from the phone or the laptop), a double-tapped QR snap or Add Guest, or a late kick after the seat changed hands changes nothing (`two_taps_from_one_room_state_change_the_room_once` and `a_late_kick_never_removes_whoever_took_the_seat_since` in `crates/server/tests/host_remote.rs`). Room pause and resume carry their own pause version (`pauseVersion`, not the room version): two taps made against the same pause state change the room once (`the_host_phone_pauses_and_resumes_the_room_once_per_tap`), and a pause never makes the laptop's pending Add Guest or New Join Code stale (`a_phone_pause_never_invalidates_a_pending_laptop_add_guest_or_new_join_code`). The act jump and the auto-advance switch carry the show version the phone last saw: a jump or switch tapped against an older show version, including the second tap of a double-tapped switch, changes nothing, and the phone can never jump to the lobby, so resetting a running show stays on the laptop (`the_act_jumper_needs_the_live_version_and_never_resets_to_the_lobby` and `the_host_phone_toggles_auto_advance_against_the_live_version`). An expired or revoked pairing can do none of the three (`an_expired_or_revoked_pairing_cannot_pause_jump_or_toggle`; all in `crates/server/tests/host_remote.rs`). The phone can't reach GM Studio, invites, uploads, or pairing through its token.
- **Host eyes only: the host phone sees what it judges.** So the host can rule on a spoken answer from the couch, the paired host connection (`/ws/host`) gets the open Family Feud board's answers and points and the open Jeopardy clue's response, and nothing else from the laptop's answer key: no live answers, survey tallies, who a clue is about or who wrote which ending. The TV, every player socket and the host phone's own player socket never get it, and a host phone whose pairing has expired, been revoked or been replaced is not sent the answers for boards or clues opened after that; its socket is closed (`the_host_socket_gets_the_judging_key_and_no_tv_or_player_socket_does`, `an_idle_host_socket_past_its_session_gets_no_key_when_a_board_opens` and `a_revoked_or_replaced_host_socket_gets_no_key` in `crates/server/tests/host_remote.rs`). The host plays too, so keep the phone face down while you answer. A phone opens `/gm` (every answer) only if the laptop also paired it as a GM device, a separate pairing (see above).

## Run /gm from a second device (game day)

The laptop running the server opens `http://localhost:3001/gm` and GM Studio with no setup. Use `localhost` on the laptop: opening its own Wi-Fi address (`http://<your-lan-ip>:3001/gm`) counts as another device and gets the pairing page. Any other device on your Wi-Fi (a tablet, a second laptop, a phone nobody plays on) must be paired from the laptop first. Before it is paired, opening `http://<your-lan-ip>:3001/gm` on it shows only a **Pair this device** page with a code box. It gets no GM data: `/api/gm/*` and `/ws/gm` answer it `403`.

1. On the laptop, open `http://localhost:3001/gm` and select **🖥️ PAIR ANOTHER GM DEVICE** in the **GM Devices** panel.
2. Scan the QR code with the other device's camera, or type the 8-character code on its **Pair this device** page. The code works once, for 2 minutes, and follows the same limits as the host phone's code.
3. The device opens `/gm` (and `/gm/studio`). The panel on the laptop lists it with its Wi-Fi address and **🟢 online**. Up to 4 devices can be paired.
4. To take it away, select **✕ REVOKE** next to the device. Revoke takes effect at once, even while that device is uploading. Its open `/gm` and GM Studio tabs close their connection and go back to the **Pair this device** page, and a show command it already sent is either finished or never applied. A pairing also ends by itself after 12 hours, and a server restart ends every pairing, so pair again after a restart.

What the pairing does and doesn't do:

- **A GM device sees everything** the laptop's `/gm` sees: answer keys, invites, the join code. Don't pair a phone someone plays on. The host phone has its own pairing, which never shows answers (see above). The two are separate: the host phone's pairing doesn't open `/gm`, and a GM device pairing doesn't turn on the host bar. One phone can hold both if you choose, but then that phone can see the answers.
- **Extend, don't mirror.** While a pairing code (GM device or host phone) is on the laptop's screen, anyone who can see the screen can scan it. If the laptop drives the TV, extend the display to the TV instead of mirroring it, so the code never appears on the TV.
- **Bind to `0.0.0.0`, not to one Wi-Fi address.** The server refuses to start with `RR_GM_BIND` set to a single LAN address (`192.168.x.y:3001`), because nothing would listen on `localhost` and the laptop could never open `/gm` or pair a device. `0.0.0.0:3001` lets Wi-Fi devices reach `http://<your-lan-ip>:3001` and keeps `localhost` for the laptop.
- **The TV and phones need no pairing.** `/tv` and `/play` on your Wi-Fi load roster selfies and each round's photos and clips from `/api/room/*`. A round's media is served only after the round has shown it, so a device can't preview later rounds, and Bingo proof photos are never served there.
- **Wi-Fi only.** A request that arrives through a tunnel or proxy is refused even with a valid GM device pairing, and the guest listener (`:3002`) has no GM routes at all.
- The pairing is an `HttpOnly`, `SameSite=Strict` cookie (`rr_gm`). The server keeps only a hash of it and never logs it. Pairing, listing, and revoking GM devices happen on the laptop only.

## Host a game over the quick tunnel

Players who are not on your Wi-Fi (on cellular, or in another house) can join through a temporary Cloudflare quick tunnel. You need no Cloudflare account and no credentials. The server starts and supervises `cloudflared` itself and points it only at the guest listener on `:3002`. The GM listener on `:3001` is never tunneled.

1. Install [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) so it is on your `PATH`, or set `RR_CLOUDFLARED_BIN` to its full path. Run `pnpm install --config.strict-dep-builds=false` and `pnpm build` once: the tunnel is published only after the public link serves the built `/play` page.

2. Start the server with `RR_QUICK_TUNNEL=1`.

   On macOS and Linux:

   ```bash
   RR_WEB_DIST=apps/web/dist RR_GM_BIND=0.0.0.0:3001 RR_SUBMIT_BIND=127.0.0.1:3002 RR_QUICK_TUNNEL=1 pnpm dev:server
   ```

   On Windows PowerShell:

   ```powershell
   $env:RR_WEB_DIST = "apps\web\dist"
   $env:RR_GM_BIND = "0.0.0.0:3001"
   $env:RR_SUBMIT_BIND = "127.0.0.1:3002"
   $env:RR_QUICK_TUNNEL = "1"
   # Only if cloudflared is not on PATH:
   # $env:RR_CLOUDFLARED_BIN = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
   pnpm dev:server
   ```

   `RR_GM_BIND=0.0.0.0:3001` also lets phones on your Wi-Fi join. Use `127.0.0.1:3001` only if everyone joins over the tunnel: while the tunnel is down, the TV QR falls back to the GM listener's address, and with a loopback bind that is `http://127.0.0.1:3001`, which no phone on your Wi-Fi can reach. Keep `0.0.0.0:3001` if Wi-Fi phones need the fallback (a single LAN-address bind is refused: the laptop must reach `http://localhost:3001/gm`). The server logs `Quick tunnel → starting (guest port 3002 only; GM port 3001 is never tunneled)`. When the link is ready, usually within a minute or two, it logs `Public join URL → https://<random>.trycloudflare.com/play?room=<code shown in GM Studio> (quick tunnel, self-probed)`.

3. On the host PC, open the TV at `http://localhost:3001/tv` and the host remote at `http://localhost:3001/gm`. The **Join Code** panel on `/gm` shows one of these pills:
   - **🌐 Public (temporary)**: the link is live. The TV's JOIN banner and QR Moon now point at `https://<random>.trycloudflare.com/play?room=<CODE>`.
   - **⚠️ Public link down, reconnecting**: the tunnel is starting or restarting. The TV QR shows your Wi-Fi link until the tunnel passes its checks again.
   - **🌐 Public (fixed link)**: no quick tunnel, but `RR_PUBLIC_BASE_URL` is set (see step 3 of [Host your own family](#host-your-own-family)). The TV QR uses that link.
   - **🏠 Wi-Fi only**: no public link is configured.

4. Guests scan the QR Moon on the TV, or you send them the link from the Join Code panel. They play in the phone browser on any network. Each phone shows a `📶 NN ms` badge with its round trip to the server.

5. To lock out someone who should not have the link, select **🔁 NEW JOIN CODE** on `/gm`. Every phone on the public link is disconnected, and the TV QR switches to the new code. A phone holding the old code sees "Join link out of date" and needs to scan again. Phones on your Wi-Fi stay connected. The code is 8 characters and is new on every server restart. Wrong codes get `403`, and repeated guesses get `429`.

6. Press `Ctrl+C` in the server terminal to stop. The server shuts down the tunnel before it closes the listeners, and the `trycloudflare.com` link stops working. The next start gets a new URL and a new code.

What the public link can reach: the guest listener serves only `/play?room=<CODE>`, `/api/room/info` and `/ws/room` (both need the current code), `/api/health`, `/submit?invite=<token>`, the invite-token `/api/submit/*` API behind it, the web assets those pages load (only after a valid code or invite), and the five `/submit` icons (`favicon.ico`, `favicon-16.png`, `favicon-32.png`, `apple-touch-icon.png`, `icon-512.png`), which need no code or invite. `/gm`, `/gm/studio`, `/tv`, `/api/gm/*`, and `/ws/gm` do not exist on that listener and return `404`. Before it publishes a link, the server requests `/api/health`, `/api/gm/state`, `/api/gm/overview`, and `/play?room=<code>` through the public URL. It publishes only if both GM routes return `404`. A `5xx` from a GM route means the Cloudflare edge is not ready yet, so it probes again; any other non-`404` answer is treated as a leak: that launch is never published, `cloudflared` is stopped, and the tunnel restarts with a new URL after a backoff. If the tunnel dies or stops answering as this server, the TV QR falls back to the Wi-Fi link and the tunnel restarts the same way.

Over the public link, a held roster seat goes back only to the phone that holds it. On your Wi-Fi, the newest phone still wins. A phone that switches between the Wi-Fi link and the public link counts as a new device, so you may need to kick its old seat on `/gm`.

Quick-tunnel URLs change on every restart, so they are never used for `/submit` invite links. To collect uploads before game night, see step 3 of [Host your own family](#host-your-own-family).

## Desktop app (Windows `.exe` / macOS `.app`)

The desktop app runs the same Rust server inside the app process, with the web app and Demo Pack bundled. There is no terminal, no separate server process, and nothing to configure.

1. Open **Rewind Rumble**. GM Studio (`/gm/studio`) opens in the main window.
2. Choose **Show → Open TV Stage** (`Ctrl/Cmd+T`) and drag that second window onto the TV or HDMI display. Phones on your Wi-Fi join with the QR code it shows.
3. **Show → Open Live Remote** (`Ctrl/Cmd+L`) switches the main window to the live-show remote (`/gm`); **Show → Open GM Studio** (`Ctrl/Cmd+G`) switches back, reopening the window if you closed it.
4. **Show → Open TV in Browser** opens the stage in your default browser instead. **Open Data Folder** shows where your family's data lives. **Quit**, or closing the last window, lets in-flight uploads finish (up to 5 seconds), then stops the server and frees both ports.

The GM listener binds `0.0.0.0:3001` and the submit listener binds `127.0.0.1:3002`. If either port is busy (including another app on `127.0.0.1:3001`), the app picks a free one, and the QR join URL and `/submit` links use the real ports. Wi-Fi invite links point at the GM listener, which also serves `/submit`, so phones never get a `127.0.0.1` link; port `3002` stays loopback-only for an optional tunnel. `RR_GM_BIND`, `RR_SUBMIT_BIND`, `RR_DATA_DIR`, `RR_WEB_DIST`, `RR_LAN_APP_BASE_URL`, and `RR_LAN_SUBMIT_BASE_URL` still apply. Data goes to the per-user app data folder (`%APPDATA%\dev.rewindrumble.app\local` on Windows, `~/Library/Application Support/dev.rewindrumble.app/local` on macOS), never into the app bundle. Only one copy of the app can use a data folder at a time.

To build it, install the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/), then:

```bash
pnpm install --config.strict-dep-builds=false
pnpm desktop:dev     # run from source
pnpm desktop:build   # NSIS .exe + .msi on Windows, .app + .dmg on macOS
```

`pnpm build` builds only the web and TypeScript packages, so it runs without the Tauri prerequisites.

Installers land in `target/release/bundle/`.

## Host your own family

Your family's data lives in `content/local/`, which `.gitignore` excludes. The server creates the folder on first start. Set `RR_DATA_DIR` to use a different folder.

1. In `/gm/studio`, add each family member and copy their invite text.
2. Send each person their invite. They open it on any device to build a chibi and upload photos, videos, prompts, and survey answers.
3. To collect uploads from people outside your Wi-Fi, run `pnpm submit:share --provider tailscale --apply`. The script tunnels only `127.0.0.1:3002` through `cloudflared` or Tailscale Funnel, and probes the public URL up to 12 times for a submit-only `/api/health` and a `404` from `/api/gm/overview`. If a GM route answers with anything but `404`, it closes the tunnel and stops. If none of the 12 probes reaches guest health (fresh tunnel DNS can lag), it only warns, and `--apply` still goes ahead. With `--apply` it then saves the public URL as the invite base, so the invite links in GM Studio use it, and clears it again on `Ctrl+C`. Without `--provider`, the script picks `cloudflared` whenever it is installed, and it never saves a temporary `trycloudflare.com` URL as the invite base, because that URL changes on every restart; invites then stay on the Wi-Fi link. A Tailscale Funnel URL (`https://<machine>.ts.net`) stays the same, so pass `--provider tailscale` when you want invites that work off your Wi-Fi. Press `Ctrl+C` to close the tunnel.
   - To let far-away family **play** on game night too, start the server with `RR_PUBLIC_BASE_URL=https://<your-tunnel-host>`. The TV QR then opens `https://<tunnel>/play?room=<join code>`. The code (8 characters, new on every restart) is shown on `/gm` with a **🔁 NEW JOIN CODE** button that closes every phone on the public link. Wrong codes get `403`, repeated guesses `429`; a phone holding an old code shows "Join link out of date" and needs a re-scan. Over the public link a seat someone holds goes only back to the same phone; on the home Wi-Fi the newest phone still wins. A phone switching between the Wi-Fi address and the public link counts as a new device, so the GM may need to kick its old seat.
4. Approve uploads in **Blind Box Mode**, fill in the Goal Bingo cards, and optionally import a chat export for Act 5 stats.
5. On game night, follow steps 4 to 7 of the quickstart.

## Engineering decisions

Each entry states the problem, the decision, and the evidence.

### Isolate the public port by construction

**Problem.** The same server holds GM Studio, every invite token, every upload, and the live room. Relatives off the Wi-Fi need to reach the server to upload before game night and to play on the night. One routing bug on a shared router would expose everything.

**Decision.** [`crates/server/src/lib.rs`](crates/server/src/lib.rs) builds two Axum routers on two listeners over one shared store. `gm_app` on `:3001` serves the TV, the host, and Wi-Fi phones. `submit_app` on `:3002` is the guest listener, the only one ever put behind a tunnel. It mounts `/api/health`, `/api/submit/*`, `/submit`, `/play`, `/api/room/info`, and `/ws/room`, and everything else falls through to `404`. GM routes do not exist on that router. On `:3001`, `gm_guard` in [`security.rs`](crates/server/src/security.rs) also rejects public peer IPs, tunnel headers (`cf-*`, `tailscale-*`), forwarding-hop headers (`X-Forwarded-For`, `X-Real-IP`, `X-Client-IP`, and any `Forwarded` with a `for=` hop, even `for=127.0.0.1`, or a non-local `host=`), and non-local `Host` values. `X-Forwarded-Host` is allowed when it names a local or LAN host (the Vite dev proxy sends one). A browser WebSocket upgrade must carry a local `Origin`; non-browser clients may omit `Origin`.

**Guest room access.** On `:3002`, `guest_code_guard` admits `/play`, `/api/room/info`, and `/ws/room` only with the current 8-character join code. Wrong codes get `403` and repeated guesses get `429`. Rotating the code kicks every guest-listener socket and leaves Wi-Fi sockets alone. A guest socket takes a held roster seat only with the holder's device key. Guest frames never carry the TV's join URL, so a kicked socket cannot read the replacement code.

**Quick tunnel.** With `RR_QUICK_TUNNEL=1`, [`tunnel.rs`](crates/server/src/tunnel.rs) refuses, before it spawns anything, a target that is the GM port or anything other than the bound guest listener. `cloudflared` runs with a cleared environment, a fresh private home directory, and a config file that holds only `no-autoupdate: true`, so no tunnel name, stored credentials, or ingress rules can apply. The server publishes the `trycloudflare.com` URL only after a self-probe through it: `/api/health` must answer as this server's guest listener for this boot, `/api/gm/state` and `/api/gm/overview` must return `404`, and `/play?room=<code>` must return `200`. A `5xx` from a GM route is an edge that is not ready yet and is probed again. Any other non-`404` GM answer counts as a leak: that launch's probe stops, the launch is never published, and the supervisor kills `cloudflared` and restarts with a new URL after a backoff. A dead child or lost health check flips the TV QR back to the Wi-Fi link, then the tunnel restarts with capped backoff. On Windows the child sits in a kill-on-close job object, so a hard-killed server leaves no orphan.

**Upload path.** Invite tokens are 256 bits from the OS CSPRNG, compared in constant time. [`upload.rs`](crates/server/src/upload.rs) checks magic bytes and rejects HTML, SVG, and script polyglots. [`strip.rs`](crates/server/src/strip.rs) removes EXIF, GPS, and XMP from JPEG, PNG, WebP, and HEIF, and zeroes MP4 and MOV location atoms. JPEGs keep their orientation in a rebuilt EXIF segment that holds only the orientation tag. The commit step re-checks the token and the disk quota under the store lock.

### Keep spoilers on the server

**Problem.** Phones and the TV render the show, but the answer key must stay hidden until the reveal.

**Decision.** The server sends one public snapshot to the room and a separate `show-host-cues` frame to the host only. An open round carries no correct answers, tallies, or picks. The one exception is a Hot Seat opinion poll (would-you-rather, scenario, and most-likely rounds): its open vote carries `livePicks`, so chibis can run to their coasters before the reveal. Hot Seat's scored *Who Wrote That?!* and *Survey Says!* rounds carry no live picks. At the reveal, `revealData.seatPicks` tells the TV where every chibi runs. In Act 4, each phone gets only its own gadgets and the orders it owns or holds, and the TV gets only who is shouting at whom.

### Keep the TV under a hard GPU budget

**Problem.** The TV must draw every chibi at 60 FPS, with real collisions, while the act sets swap.

**Decision.** World geometry is merged into a few vertex-colored toon meshes with inverted-hull outlines and matching Rapier colliders. Each chibi is a Canvas2D standee baked into a 12-frame atlas. All atlases share one `THREE.DataArrayTexture`, and [`ChibiCrowd.tsx`](apps/web/src/components/lobby/ChibiCrowd.tsx) draws the whole crowd in one instanced call. Set swaps replace the scenery and colliders but keep the canvas, the physics world, and the crowd mounted.

**Measured.** The budget is 40 draw calls and 25,000 triangles for the whole TV frame ([3D_ART_BIBLE.md](docs/3D_ART_BIBLE.md)). [`Telemetry.tsx`](apps/web/src/kit3d/Telemetry.tsx) publishes live counts on `window.__kit3d`, and unit tests in [`budget.test.ts`](apps/web/src/kit3d/budget.test.ts) hold each set and the QR Moon to their share of the budget.

### Verify routing, races, and the show state machine exhaustively

**Problem.** Handler unit tests do not catch a token rotated while an upload body is still streaming, a socket that closes after its seat was reclaimed, a code rotation racing a guest's join, or a stale double-click on **REVEAL**.

**Decision.** [`verification/blind-drop-explorer`](verification/blind-drop-explorer) runs the real `gm_app` and `submit_app` routers and the real lobby and show functions, with no mocks, and checks every property after each explored interleaving. `verification/run.ps1 --list-properties` prints the property table from [`props.rs`](verification/blind-drop-explorer/src/props.rs). In short:

- **Blind drop:** blind-drop privacy, token lifecycle, upload quotas, and disk consistency.
- **GM guard:** no request on the guest listener, and no request on the GM listener that carries a tunnel, proxy, or public indicator, ever reaches a GM handler or a GM page, even with the right join code. The room variant checks that `/api/room/info` and `/ws/room` on the guest listener admit only the current join code.
- **Live room:** seat ownership, no seat theft over the public link, and join-code rotation kicking exactly the guest-listener sockets.
- **Live show:** the show state machine: legal phase and step pairs, no answer key in any public frame before its reveal, stale-version commands change nothing, scoring, the round timer, Hot Seat live picks, per-phone Act 4 visibility, and the Act 4 rule that the tank fills only after every player has shouted and worked an order, unless the host excuses that player or a dropped phone's seat grace has run out.

A pass covers only the explored bounds; [verification/README.md](verification/README.md) has the run command and bounds. The [`verify-rewind-rumble`](.claude/skills/verify-rewind-rumble/SKILL.md) skill drives the built app in headless Chrome with `playwright-core` (TV, phones, and host remote on throwaway ports and a throwaway data folder), and its `tunnel-isolation` journey checks the GM guard against tunnel and proxy headers.

### Design for a room aged 14 to 70

**Problem.** Short timers rush slower readers, and logins block anyone without an account.

**Decision.** Rounds get 45 or 60 seconds, and the host can pause or add 15 seconds. When every connected player has answered, the round reveals on its own. A player who reloads taps their face again to reclaim the seat. The server ties the seat to the newest socket, so the old socket closing cannot unseat them. The phone controller has a **Simple** mode with fewer buttons. The project has no auth server, no cloud database, no app-store install, and no runtime LLM calls.

## License and credits

The code is under the [MIT License](LICENSE). Bundled third-party media keeps its own license: the comedy sound effects are CC0, and Kevin MacLeod's show music and two stings are [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), whose attribution must be kept. [CREDITS.md](CREDITS.md) lists every clip, track and image with its source and license. The TV shows the music credits during the show.

See [CONTRIBUTING.md](CONTRIBUTING.md) to send a change and [SECURITY.md](SECURITY.md) to report a vulnerability.

Built with Rust (`axum`, `tokio`), React 19, Three.js (`@react-three/fiber`, `@react-three/drei`), Rapier3D, and Vite. The QR Moon builds on [every-qrcode](https://github.com/AlbertAZ1992/every-qrcode): [`@every-qrcode/core`](https://www.npmjs.com/package/@every-qrcode/core) (MIT) supplies URL normalization, the QR Role Map, and Link DNA.
