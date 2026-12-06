<div align="center">

<img src="assets/icon.png" width="72" height="72" alt="Rewind Rumble icon">

# Rewind Rumble

A local-first year-in-review game show for one family night. One Rust server runs on the TV laptop, phones on your Wi-Fi join by scanning a QR code, and the whole show runs on your home network. The one opt-in exception is the temporary submit tunnel (`:3002`): if you turn it on, each invited relative's browser uses it to load their own invite form (their profile, their own uploads and answers, and the survey questions) plus the family roster's names and IDs for the *Most Likely* picks, and to upload their answers. If you also set `RR_PUBLIC_BASE_URL` to the tunnel's address, relatives far away can scan the TV's QR and play in the live show through it, but only with the room's join code (#131). Everyone else's submissions and media, GM Studio, the TV and the host remote never go over the tunnel.

![Rust](https://img.shields.io/badge/Rust-Axum%20%2B%20Tokio-B7410E?logo=rust&logoColor=white)
![React 19 + TypeScript](https://img.shields.io/badge/React%2019-TypeScript-3178C6?logo=typescript&logoColor=white)
![Three.js + Rapier3D](https://img.shields.io/badge/Three.js-Rapier3D-000000?logo=threedotjs&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-2E7D32)

</div>

![The /tv lobby with 25 of 28 players online: chibis on the wooden deck, the floating QR Moon on the right, and the compact roster dock](docs/screenshots/lobby-qr-moon.png)

<p align="center"><sub>The <code>/tv</code> lobby with the Demo Family plus 20 guests. Each phone drives one chibi. The floating moon on the right is the join QR code. On <b>Snap QR Flat</b> it unfolds into a flat code that phones can scan.</sub></p>

## What the show is

A host runs a 20-minute show on the TV. Up to 28 players (the family roster plus up to 20 guests) play on their phones, with no app install and no login.

| Segment | What happens | 3D stage set on `/tv` |
| :--- | :--- | :--- |
| Lobby | Players run, jump, honk, and toot on a floating island while everyone joins. | Den deck, fairy lights, and the QR Moon |
| Act 1: *Receipts!* | Guess who sent each family receipt. Picks stay secret until the reveal, then every chibi runs to its answer. | Jury couch, recliner, and lettered file folders |
| Act 2: *Freeze Frame!* | A family video pauses on a frame. Guess what happens next. | Backyard movie night with picnic blankets |
| Act 3: *Hot Seat* | Vote on the Unhinged Survey. Each chibi sprints to its coaster as soon as its phone taps. | Recliner with A, B, C, and D coasters |
| Act 4: *Save 2026!* | Co-op Mission Control: every phone gets silly gadgets and shouted orders for gadgets on *other* phones. Yell them across the room to fuel the rocket, then mash to launch. The show advances and launches on its own. | Workshop, vault pad, and a boardable thermos rocket |
| Act 5: *Family Wrapped* | Bet Over or Under on family stats, then the host spotlights each member's 5×5 Goal Bingo card. | Kitchen scale, rice cooker, and lumpia platter |
| Finale: *2026 Wrapped Awards* | Champions run to the podium, then everyone scrambles for the family photo. | Winner's podium and red carpet |

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/act3-hot-seat.png" alt="Act 3 on /tv: the Hot Seat reveal card with the vote split and points, chibis on the coaster rug"></td>
    <td width="50%"><img src="docs/screenshots/act4-mission-control.png" alt="Act 4 on /tv: Mission Control with the rocket fuel tank, who is shouting at whom with countdowns, and a ticker of finished orders"></td>
  </tr>
  <tr>
    <td><b>Act 3, Hot Seat.</b> Each chibi runs to its coaster as soon as its phone votes. The reveal shows the split and the points.</td>
    <td><b>Act 4, Mission Control.</b> Your phone shows orders for someone else's crank, lever, big red button, squeeze toy, dial or wire plug. The TV only shows who is shouting at whom, so the family has to yell.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/act5-goal-bingo.png" alt="Act 5 on /tv: a 5x5 Goal Bingo card in the spotlight next to the kitchen scale and lumpia platter"></td>
    <td width="50%"><img src="docs/screenshots/finale-podium.png" alt="Finale on /tv: the awards card, the champion on the 3D podium, and the trophy categories"></td>
  </tr>
  <tr>
    <td><b>Act 5, Goal Bingo.</b> The host spotlights each member's card and stamps goals. Phones cheer from a bar above their controller.</td>
    <td><b>Finale.</b> The champion runs to the 3D podium first. Then the whole set opens for the family photo.</td>
  </tr>
</table>

All screenshots use the fictional Demo Family from [`content/demo/`](content/demo).

## Features

- **Blind-drop portal.** `/submit?invite=<token>` gives each family member a personal link. Players upload photos, videos, trivia prompts, survey answers, and a selfie for their chibi. Each player sees only their own uploads.
- **GM Studio.** `/gm/studio` manages the roster and invites, moderates uploads with **Blind Box Mode**, sets Freeze Frame timestamps, edits the survey deck and 5×5 Goal Bingo cards, and parses group-chat exports.
- **Phone controller.** `/play` has a face picker with seat reclaim, a guest option, and two modes. **Simple** mode is for grandparents. **Full** mode adds the move ring, **Swap Hat**, **POP**, and **TOOT!**.
- **GM live remote.** `/gm` paces the show with **NEXT**, **REVEAL**, **SKIP**, act jumps, **Pause**, and **+15s**. It also has kicks, guest seats, and a soundboard. The host sees the answer key. Phones and the TV never do.
- **Round timer.** Choice rounds get 45 seconds and write-in rounds get 60. When every connected player has answered, the server shows **ALL IN!** for 1.5 seconds and reveals. The host can pause or extend at any time.
- **3D stage.** One Three.js canvas and one Rapier3D physics world stay mounted all night. Each act swaps in its own merged set: 6 sets plus the lobby. The island deck grows with the roster in three tiers (8 or fewer, 9 to 16, and 17 to 28).
- **QR Moon.** The join URL is a sculpted, walkable moon. A single vertex-morph shader unfolds it into a flat QR code in 0.45 seconds.
- **Offline audio.** Every sound effect, from UI blips to the rimshot, air horn, and applause on the soundboard, is synthesized in the browser with the Web Audio API, so the repo ships no recorded effects. Show music is 4 Kevin MacLeod tracks under CC BY 4.0, ducked under video and stings. The game needs no internet connection on the night.

## Quickstart with the Demo Pack

You need Node.js 22, pnpm 12 (`package.json` pins `pnpm@12.23.0`), and a stable Rust toolchain.

1. Install dependencies and build the web app.

   ```bash
   pnpm install
   pnpm build
   ```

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
5. Open the host remote. On the TV laptop itself, use `http://localhost:3001/gm`. On a separate phone or laptop, use the TV laptop's LAN address, `http://<your-lan-ip>:3001/gm` (for example `http://192.168.1.20:3001/gm`). `localhost` on a phone points at the phone itself.
6. Scan the QR code on the TV with a phone, or open `http://localhost:3001/play` in another tab.
7. On `/gm`, select **Start Show**.

To test solo as the GM, run `pnpm playtest:bots -- --url http://127.0.0.1:3001 --live` (more options: `--bots 10 --moon-climbers 3`; `--help` lists them). There is no default server: `--url` (or `RR_URL`) is required, and the real room's ports 3001/3002 are refused without `--live`, so a test run against a throwaway server on other ports can never land in a family's live show. Bots join as fictional guests (up to 20), climb the QR Moon, answer every act, shout and work Act 4 Mission Control orders, rejoin if their connection drops and leave on Ctrl+C. Guest bots never touch roster seats, so they are safe to run while family members join. `--roster` makes bots claim free roster seats instead; use it only for GM-only runs, because a roster seat goes to whoever joined it last and a bot could bump someone picking the same seat. `pnpm playtest:bots -- --self-test` (or `node --test scripts/playtest-bots.test.mjs`) checks the bot logic without a server.

For frontend hot reload, keep `pnpm dev:server` running and run `pnpm dev:web` (Vite on port `5173`) in a second terminal.

## Desktop app (Windows `.exe` / macOS `.app`)

The desktop app runs the same Rust server inside the app process, with the web app and Demo Pack bundled. There is no terminal, no separate server process, and nothing to configure.

1. Open **Rewind Rumble**. GM Studio (`/gm/studio`) opens in the main window.
2. Choose **Show → Open TV Stage** (`Ctrl/Cmd+T`) and drag that second window onto the TV or HDMI display. Phones on your Wi-Fi join with the QR code it shows.
3. **Show → Open Live Remote** (`Ctrl/Cmd+L`) switches the main window to the live-show remote (`/gm`); **Show → Open GM Studio** (`Ctrl/Cmd+G`) switches back, reopening the window if you closed it.
4. **Show → Open TV in Browser** opens the stage in your default browser instead. **Open Data Folder** shows where your family's data lives. **Quit**, or closing the last window, lets in-flight uploads finish (up to 5 seconds), then stops the server and frees both ports.

The GM listener binds `0.0.0.0:3001` and the submit listener binds `127.0.0.1:3002`. If either port is busy (including another app on `127.0.0.1:3001`), the app picks a free one, and the QR join URL and `/submit` links use the real ports. Wi-Fi invite links point at the GM listener, which also serves `/submit`, so phones never get a `127.0.0.1` link; port `3002` stays loopback-only for an optional tunnel. `RR_GM_BIND`, `RR_SUBMIT_BIND`, `RR_DATA_DIR`, `RR_WEB_DIST`, `RR_LAN_APP_BASE_URL`, and `RR_LAN_SUBMIT_BASE_URL` still apply. Data goes to the per-user app data folder (`%APPDATA%\dev.rewindrumble.app\local` on Windows, `~/Library/Application Support/dev.rewindrumble.app/local` on macOS), never into the app bundle. Only one copy of the app can use a data folder at a time.

To build it, install the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/), then:

```bash
pnpm install
pnpm desktop:dev     # run from source
pnpm desktop:build   # NSIS .exe + .msi on Windows, .app + .dmg on macOS
```

`pnpm build` builds only the web and TypeScript packages, so it runs without the Tauri prerequisites.

Installers land in `target/release/bundle/`.

## Host your own family

Your family's data lives in `content/local/`, which `.gitignore` excludes. The server creates the folder on first start. Set `RR_DATA_DIR` to use a different folder.

1. In `/gm/studio`, add each family member and copy their invite text.
2. Send each person their invite. They open it on any device to build a chibi and upload photos, videos, prompts, and survey answers.
3. To collect uploads from people outside your Wi-Fi, run `pnpm submit:share --apply`. The script tunnels only `127.0.0.1:3002` through `cloudflared` or Tailscale Funnel. It confirms that `/api/gm/overview` returns `404` through the public URL before it updates the invite links. Press `Ctrl+C` to close the tunnel.
   - To let far-away family **play** on game night too, start the server with `RR_PUBLIC_BASE_URL=https://<your-tunnel-host>`. The TV QR then opens `https://<tunnel>/play?room=<join code>`. The code (8 characters, new on every restart) is shown on `/gm` with a **🔁 NEW JOIN CODE** button that closes every phone on the public link. Wrong codes get `403`, repeated guesses `429`; a phone holding an old code shows "Join link out of date" and needs a re-scan. Over the public link a seat someone holds goes only back to the same phone; on the home Wi-Fi the newest phone still wins. A phone switching between the Wi-Fi address and the public link counts as a new device, so the GM may need to kick its old seat.
4. Approve uploads in **Blind Box Mode**, fill in the Goal Bingo cards, and optionally import a chat export for Act 5 stats.
5. On game night, follow steps 4 to 7 of the quickstart.

## Architecture

One Rust process opens two TCP listeners over one shared store. The TV, the phones, and the host use the LAN listener `:3001`. Only the write-only listener `:3002` is ever put behind a public tunnel.

```mermaid
flowchart LR
    subgraph LAN["Home Wi-Fi"]
        TV["TV browser<br/>/tv"]
        Phones["Phones<br/>/play"]
        GM["Host<br/>/gm, /gm/studio"]
    end

    Family["Family members anywhere<br/>/submit?invite=token"]
    Tunnel["cloudflared or Tailscale Funnel<br/>ephemeral HTTPS URL"]

    subgraph Server["rewind-rumble-server (Rust, Axum, Tokio)"]
        direction TB
        P3001[":3001 gm_app<br/>gm_guard on /api/gm, /api/room, /ws/*"]
        P3002[":3002 submit_app<br/>/api/health, /api/submit/*, /submit only"]
        Room["Live room and show engine<br/>authoritative WebSocket state"]
        Store[("content/local/<br/>members, tokens, media, survey, bingo, chat stats")]
        P3001 --> Room
        P3001 --> Store
        P3002 --> Store
        Room --> Store
    end

    TV <-->|"/ws/room"| P3001
    Phones <-->|"/ws/room"| P3001
    GM <-->|"/ws/gm, /api/gm"| P3001
    Family -->|HTTPS| Tunnel -->|"127.0.0.1:3002"| P3002
```

## Engineering decisions

Each entry states the problem, the decision, and the evidence.

### Isolate the public port by construction

**Problem.** Relatives outside the house upload photos before game night. The same server holds the GM controls, every invite token, and the live room. One routing bug on a shared router would expose all of it.

**Decision.** [`crates/server/src/lib.rs`](crates/server/src/lib.rs) builds two separate Axum routers on two listeners. `submit_app` on `:3002` mounts only `/api/health`, `/api/submit/*`, the `/submit` page and, behind the room join code (#131: `guest_code_guard`, 8 random characters, per-client and global guess limits), `/play`, `/api/room/info` and `/ws/room`. GM, Goal Bingo and `/ws/gm` routes and the TV and GM pages do not exist on that router, so the tunnel gets `404`. On `:3001`, `gm_guard` in [`security.rs`](crates/server/src/security.rs) also rejects public peer IPs, proxy and tunnel headers (any `x-forwarded-for`/`x-real-ip` even from loopback, `x-forwarded-*`, `Forwarded`, `cf-*`, `tailscale-*`), and non-local `Host` values. WebSocket upgrades need a local `Origin`.

**Upload path.** Invite tokens are 256 bits from the OS CSPRNG, compared in constant time. [`upload.rs`](crates/server/src/upload.rs) checks magic bytes and rejects HTML, SVG, and script polyglots. [`strip.rs`](crates/server/src/strip.rs) removes EXIF, GPS, and XMP from JPEG, PNG, WebP, and HEIF, and zeroes MP4 and MOV location atoms. The commit step re-checks the token and the disk quota under the store lock.

### Keep spoilers on the server

**Problem.** Phones and the TV render the show, but the answer key must stay hidden until the reveal.

**Decision.** The server sends one public snapshot to the room and a separate `show-host-cues` frame to the host only. An open round carries no correct answers, tallies, or picks. The one exception is Hot Seat: its open vote carries `livePicks`, so chibis can sprint to their coasters before the reveal. Receipts and Freeze Frame never carry live picks. At the reveal, `revealData.seatPicks` tells the TV where every chibi runs.

### Keep 28 players under a hard GPU budget

**Problem.** The TV must hold 28 chibis at 60 FPS, with real collisions, while the act sets swap.

**Decision.** World geometry is merged into a few vertex-colored toon meshes with inverted-hull outlines and matching Rapier colliders. Each chibi is a Canvas2D standee baked into a 12-frame atlas. All atlases share one `THREE.DataArrayTexture`, and [`ChibiCrowd.tsx`](apps/web/src/components/lobby/ChibiCrowd.tsx) draws the whole crowd in one instanced call. Set swaps replace the scenery and colliders but keep the canvas, the physics world, and the crowd mounted.

**Measured.** The budget is 40 draw calls and 25,000 triangles for the whole TV frame ([3D_ART_BIBLE.md](docs/3D_ART_BIBLE.md)). [`Telemetry.tsx`](apps/web/src/kit3d/Telemetry.tsx) publishes live counts on `window.__kit3d`. The `show` journey samples them with 28 players at every reveal, the rocket launch, and two full rounds of set swaps. Peak at this commit: 27 of 40 draw calls and 24,008 of 25,000 triangles. Unit tests in [`budget.test.ts`](apps/web/src/kit3d/budget.test.ts) hold each set and the QR Moon to their share of the budget.

### Verify races and route isolation exhaustively

**Problem.** Handler unit tests do not catch a token rotated while an upload body is still streaming, a socket that closes after its seat was reclaimed, or a stale double-click on **REVEAL**.

**Decision.** [`verification/blind-drop-explorer`](verification/blind-drop-explorer) runs the real `gm_app` and `submit_app` routers and the real lobby functions, with no mocks. It checks these properties, listed in [the formal-verify skill](.claude/skills/formal-verify-rewind-rumble/SKILL.md):

- P1 to P8: blind-drop privacy, token lifecycle, quotas, and disk consistency, over 3,430 interleaving scenarios.
- GG: 25,668 GM-guard requests over 29 GM routes and pages (Goal Bingo and the room join code included), about 35 path spellings, and 23 tunnel, proxy, and LAN contexts, plus 5,934 live-room route requests with no, a wrong and the right join code.
- RM1 to RM7: seat ownership, no seat theft over the public link and join-code rotation, over 537,824 sequences.
- SH1 to SH11: show legality, spoiler safety, pacing, scoring, the round timer, Hot Seat live picks, and Act 4 Mission Control, over 50,000 random sequences of 24 operations each.

Each property group is mutation-tested. For example, moving the Goal Bingo router outside `gm_guard` fails the run on every bingo route. A run at `b0fbc5a` found 3 real bugs, fixed in `a186555` with regression tests in [`crates/server/tests/api.rs`](crates/server/tests/api.rs).

The [`verify-rewind-rumble`](.claude/skills/verify-rewind-rumble/SKILL.md) skill drives the built app in headless Chrome with `playwright-core`: one TV, two phones, and the host remote, each with its own socket, on throwaway ports and a throwaway data folder.

### Design for a room aged 14 to 70

**Problem.** Short timers rush slower readers, and logins block anyone without an account.

**Decision.** Rounds get 45 or 60 seconds, and the host can pause or add 15 seconds. A player who reloads taps their face again to reclaim the seat. The server ties the seat to the newest socket, so the old socket closing cannot unseat them. The project has no auth server, no cloud database, no app-store install, and no runtime LLM calls.

## Verification

Run these from the repository root. The counts are from this commit.

| Command | Result |
| :--- | :--- |
| `cargo test --workspace` | 162 Rust tests pass |
| `cargo clippy --workspace --all-targets -- -D warnings` | 0 warnings |
| `pnpm --filter @rewind-rumble/web test` | 596 web tests pass (31 files) |
| `pnpm -r typecheck` and `pnpm --filter @rewind-rumble/web build` | Pass |
| `powershell -ExecutionPolicy Bypass -File verification/run.ps1` (or `sh verification/run.sh`) | `RESULT: PASS (no violations)` |
| `rr-verify drive lobby` | 83 of 83 checks pass |
| `rr-verify drive show` | 118 of 118 checks pass |

`rr-verify` is `node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs`. Run `rr-verify setup`, `rr-verify build`, and `rr-verify launch` first. The other journeys are `gm-invites`, `submit-portal`, `bobblehead`, `chat-stats`, `tunnel-isolation`, and `survey`.

## Routes

The `:3001` listener serves every route below. The `:3002` listener serves only `/submit`.

| Route | Purpose |
| :--- | :--- |
| `/` | Landing hub |
| `/submit?invite=<token>` | Blind-drop portal: Chibi Maker, uploads, prompts, and survey |
| `/gm/studio` | Roster, invites, moderation, Freeze Frame scrubber, chat import, survey editor, and Goal Bingo cards |
| `/tv` | TV lobby and the show |
| `/play` | Phone face picker and controller |
| `/gm` | Live host remote and soundboard |
| `/3d-kit` | Chibi Studio and render telemetry |

## Repository layout

```text
crates/
  server/                 Axum and Tokio dual-port server, media scrubber, live room and show engine
  chat-parser/            Offline WhatsApp, iMessage, Discord, and CSV parser
packages/
  protocol/               Shared TypeScript API and WebSocket types
  design-system/          Tokens, components, sound effects, and show music
apps/
  web/                    React 19, Three.js, Rapier3D, and Vite frontend
    src/acts/             The five acts and the finale
    src/kit3d/            Island, QR Moon, stage sets, chibi painter, and telemetry
content/
  demo/                   Fictional Demo Family and Goal Bingo cards
  survey-presets.json     Unhinged (11 questions) and Clean PG (6 questions) decks
  local/                  Your family's data and uploads (gitignored)
docs/
  3D_ART_BIBLE.md         Visual rules and render budgets
  images/                 Phase 1 and 2 screenshots
  screenshots/            README screenshots of the full show (Demo Family only)
scripts/
  share-submit.mjs        HTTPS tunnel helper locked to port 3002
verification/
  blind-drop-explorer/    Interleaving, GM-guard, room, and show explorer
```

## License and credits

The code is under the [MIT License](LICENSE). Bundled third-party media keeps its own license: the comedy sound effects are CC0, and Kevin MacLeod's show music and two stings are [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), whose attribution must be kept. [CREDITS.md](CREDITS.md) lists every clip, track and image with its source and license. The TV shows the music credits during the show.

See [CONTRIBUTING.md](CONTRIBUTING.md) to send a change and [SECURITY.md](SECURITY.md) to report a vulnerability.

Built with Rust (`axum`, `tokio`), React 19, Three.js (`@react-three/fiber`, `@react-three/drei`), Rapier3D, and Vite. The QR Moon builds on [every-qrcode](https://github.com/AlbertAZ1992/every-qrcode): [`@every-qrcode/core`](https://www.npmjs.com/package/@every-qrcode/core) (MIT) supplies URL normalization, the QR Role Map, and Link DNA.
