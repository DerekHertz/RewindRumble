<div align="center">

<img src="assets/icon.svg" width="72" height="72" alt="Rewind Rumble icon">

# Rewind Rumble

A local-first year-in-review party game: one Rust server on the TV laptop, phones join by scanning a QR code, and no family data leaves the house.

![Rust](https://img.shields.io/badge/Rust-Axum%20%2B%20Tokio-B7410E?logo=rust&logoColor=white)
![React 19 + TypeScript](https://img.shields.io/badge/React%2019-TypeScript-3178C6?logo=typescript&logoColor=white)
![Three.js + Rapier3D](https://img.shields.io/badge/Three.js-Rapier3D-000000?logo=threedotjs&logoColor=white)
![Local-first](https://img.shields.io/badge/Local--first-zero%20cloud-2E7D32)

</div>

![The /tv lobby: four chibi players on the floating 2026 island next to the physical 3D QR slab](docs/images/tv-lobby.png)

<p align="center"><sub>The <code>/tv</code> lobby. Each phone drives one physics-driven chibi. The slab on the right is the join QR code, built as a climbable mini-city.</sub></p>

<table>
  <tr>
    <td width="50%"><img src="docs/images/tv-snapped.png" alt="The QR slab snapped flat and camera-aligned on /tv"></td>
    <td width="50%"><img src="docs/images/submit-chibi.png" alt="The /submit Chibi Maker with a selfie cropped onto the chibi head"></td>
  </tr>
  <tr>
    <td><b>Snap QR.</b> The GM taps <b>Snap QR Flat</b> and the slab morphs flat and square to the camera in 0.45 s. Anyone standing on it gets launched. The verify harness decodes this frame with <code>jsQR</code>.</td>
    <td><b>Chibi Maker.</b> Each family member opens a personal invite link with no login. Their cropped selfie is stitched onto the chibi head that appears on the TV.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/kit3d-studio.png" alt="The /3d-kit Chibi Studio with the FPS, draw call and triangle counter"></td>
    <td width="50%" valign="top"><b>3D kit workbench.</b> <code>/3d-kit</code> previews every pose, face, hat, skin tone and hair style. The counter in the bottom-left corner reads live FPS, draw calls and triangles against the budgets in <a href="docs/3D_ART_BIBLE.md">3D_ART_BIBLE.md</a>.</td>
  </tr>
</table>

## 🎮 What works today

Phases 1 and 2 are complete on `master`.

- **Blind-drop portal.** `/submit?invite=<token>` gives each family member a personal link with no account or password. Players see only their own uploads.
- **Chibi Maker.** Players pick a shirt color, skin tone, hair style, hair color, and hat, then crop a selfie onto the chibi head.
- **Media drop.** Photos and videos upload with captions, trivia prompts, and Freeze Frame pause timestamps.
- **Unhinged Survey.** The default deck has 11 questions (Would You Rather, Wild Scenarios with preset or custom answers, and Most Likely To). A 6-question Clean PG deck and an inline GM editor are included.
- **Offline chat stats.** [`crates/chat-parser`](crates/chat-parser) reads WhatsApp `.txt`, iMessage CSV, Discord JSON, and generic CSV exports into counts in memory.
- **GM Studio.** `/gm/studio` manages the roster, copies ready-to-text invite messages, hides spoilers with **Blind Box Mode**, scrubs Freeze Frame timestamps, and previews chat stats.
- **TV lobby.** `/tv` renders a cel-shaded island in Three.js with Rapier3D physics. Players climb the sofa, kick loose cushions, a beach ball and a party die around, chase the crown, honk, pop confetti, and toot for radial knockback. Anyone who walks off the edge drops fast, POOF!s, and lands back on the deck in about a second.
- **Phone controller.** `/play` has a one-tap face picker with seat reclaim and a guest option. **Simple** mode (big UP / DOWN / LEFT / RIGHT pad, giant **JUMP!** and **HONK!**, 20px+ text, 96px+ targets) suits grandparents; **Full** mode adds the move ring, **Swap Hat**, **POP**, and **TOOT!** (hold for **MEGA RIP**). The phone remembers the choice.
- **GM live remote.** `/gm` has **Snap QR Flat**, **Start Show**, **Pause**, **Unstick All**, kicks, guest seats, and a 6-pad soundboard of bundled audio clips.

## 🗺️ Roadmap

- **Phase 3** adds the five show acts: *Receipts!*, *Freeze Frame!*, *Hot Seat: Unhinged Survey*, *Save 2026!* (a two-stage co-op launch), and *Family Wrapped: Over/Under*. Each act keeps a live stage on `/tv`, so players who have locked in an answer can still move and emote.
- **Phase 4** adds the *2026 Wrapped Awards* finale podium, personal phone badges, a larger demo pack, and Tauri v2 desktop builds.

## 🏗️ Architecture

One Rust process runs two TCP listeners over one shared store. The TV, the phones, and the GM all talk to the LAN listener. Only the write-only listener is ever put behind a public tunnel.

```mermaid
flowchart LR
    subgraph LAN["Home Wi-Fi"]
        TV["TV browser<br/>/tv"]
        Phones["Phones<br/>/play"]
        GM["GM laptop<br/>/gm, /gm/studio"]
    end

    Family["Family members anywhere<br/>/submit?invite=token"]
    Tunnel["cloudflared or Tailscale Funnel<br/>ephemeral HTTPS URL"]

    subgraph Server["rewind-rumble-server (Rust, Axum, Tokio)"]
        direction TB
        P3001[":3001 gm_app<br/>gm_guard on /api/gm, /api/room, /ws/*"]
        P3002[":3002 submit_app<br/>/api/health, /api/submit/*, /submit only"]
        Room["Live room engine<br/>authoritative WebSocket state"]
        Store[("content/local/<br/>members, tokens, media, survey, chat stats")]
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

## 🧠 Architecture and engineering decisions

Each entry states the problem, the decision, and the evidence. File links point at the code that implements it.

### Isolate the public port by construction, not by middleware

**Problem.** Family members outside the house need to upload photos before game night. The same server holds the GM controls, every invite token, and the live room. A middleware ACL bug or a path-normalization trick on a single router would expose all of it.

**Decision.** [`crates/server/src/lib.rs`](crates/server/src/lib.rs) builds two separate Axum routers on two TCP listeners. `submit_app` on `:3002` mounts only `/api/health`, `/api/submit/*`, and the `/submit` page with its static assets. GM, room, and WebSocket routes do not exist on that router, so they return `404` from the tunnel. `main.rs` refuses to start if both binds share a port. [`scripts/share-submit.mjs`](scripts/share-submit.mjs) hard-codes the tunnel target to `127.0.0.1:3002` and checks that `/api/gm/overview` returns `404` through the public URL before it prints the link.

The LAN listener adds a second layer. `gm_guard` in [`security.rs`](crates/server/src/security.rs) rejects requests from public peer IPs, requests that carry proxy or tunnel headers (`x-forwarded-*`, `Forwarded`, `cf-*`, `tailscale-*`), and requests with a non-local `Host`. WebSocket upgrades also need a local `Origin`.

**Upload path.** Invite tokens are 256 bits from the OS CSPRNG, compared with `subtle::ConstantTimeEq`. [`upload.rs`](crates/server/src/upload.rs) sniffs magic bytes with `infer` and rejects HTML, SVG, and script polyglots. [`strip.rs`](crates/server/src/strip.rs) is a pure-Rust scrubber that removes EXIF, GPS, and XMP from JPEG, PNG, WebP, and HEIF, and zeroes MP4 and MOV location atoms. Files are scrubbed in `tmp/`. The commit step in [`submit.rs`](crates/server/src/submit.rs) re-checks the token and the quota under the store lock, then renames the file into place.

### Keep a full room under a hard GPU budget with hybrid 2.5D

**Problem.** The TV lobby must hold 28 players (8 roster seats plus `MAX_GUESTS = 20`) at 60 FPS on the TV machine, with real collisions on the sofa, table, and QR slab. Before the fix in PR #12, every chibi had its own draw call: 19 calls for the world plus 1 per chibi, so 47 or more in a full room.

**Decision.** World geometry is true 3D, merged into a few vertex-colored toon meshes with inverted-hull outlines, and mirrored by Rapier colliders ([`Island.tsx`](apps/web/src/kit3d/Island.tsx), [`toon.ts`](apps/web/src/kit3d/toon.ts)). Players are flat Canvas2D standees. Each look bakes into a 12-frame atlas ([`chibi/atlas.ts`](apps/web/src/kit3d/chibi/atlas.ts)). On `/tv`, every player's atlas is one layer of a `THREE.DataArrayTexture`, and [`ChibiCrowd.tsx`](apps/web/src/components/lobby/ChibiCrowd.tsx) draws the whole room in one instanced call. Physics writes pose, facing, and squash into a ref, so React does not re-render per frame. The selfie is drawn into the head region of the atlas on the CPU ([`drawChibi.ts`](apps/web/src/kit3d/chibi/drawChibi.ts)), so the stitched face needs no extra UVs or draw calls.

**Measured.** RTX 3060 Ti, Chrome D3D11, 1280×720, full room of 28 players:

| Metric | Budget | Measured |
| :--- | :--- | :--- |
| Frame rate | 60 FPS | 60 FPS |
| Draw calls | 40 | 23 steady, 29 with 6 live FX cards (7 loose props included) |
| Triangles | 25,000 | 19.5k–20.9k (the QR city varies per join URL) |

[`Telemetry.tsx`](apps/web/src/kit3d/Telemetry.tsx) publishes these numbers on `window.__kit3d`, where a capture script reads them. The per-part call budget is in [3D_ART_BIBLE.md](docs/3D_ART_BIBLE.md#5-performance-budget).

### Make the join QR code a physical object that still scans

**Problem.** A 2D QR modal covers the game. A QR code built from 3D towers looks good on the TV but no phone can read it.

**Decision.** [`QrSlab.tsx`](apps/web/src/kit3d/QrSlab.tsx) renders the join URL as a slab with instanced towers grown from dark module clusters. [`qrCity.ts`](apps/web/src/kit3d/qrCity.ts) uses [`@every-qrcode/core`](https://www.npmjs.com/package/@every-qrcode/core) three ways: URL normalization, so the slab, mini-QR and decode agree; the QR Role Map, so towers grow only on data modules and finders, alignment, timing and format stay crisp; and Link DNA, which seeds a deterministic city per room (with an FNV fallback on plain-http LAN TVs, where WebCrypto is unavailable). It caps the skyline at `MAX_TOWERS = 24` (tallest kept), so a long URL cannot exceed the triangle budget. A 235-character hostname has a regression test. On **Snap QR Flat**, the slab flies camera-square in `SNAP_SECONDS = 0.45`, retracts towers and decor, and swaps to sharp square modules on a cream quiet zone. The server sets `yeet` only on the unsnapped-to-snapped transition. The TV then gives every Rapier body on the slab an outward launch velocity.

**Verified.** The `lobby` journey screenshots the TV canvas, decodes the flat slab with `jsQR`, and checks the result equals the room's `joinUrl`. It also drives a chibi onto the slab with a double jump, snaps the slab, and checks that the `YEET!` toast reports at least 1 player launched.

### Verify races and route isolation exhaustively, then in a real browser

**Problem.** Handler unit tests do not catch a token rotated while an upload body is still streaming, or a socket that closes after its seat was reclaimed.

**Decision.** [`verification/blind-drop-explorer`](verification/blind-drop-explorer) runs the real `gm_app` and `submit_app` routers with no mocks. It forces requests to interleave at every point where a handler releases the store lock. Bounds, from [the skill file](.claude/skills/formal-verify-rewind-rumble/SKILL.md):

- 3,430 upload and authorization scenarios over a 40-operation alphabet.
- 12,474 GM-guard requests: 15 GM routes, about 35 path spellings (`%2F`, `/./`, `;x=1`, absolute-form URIs), and 21 tunnel, proxy, and LAN contexts.
- 100,000 seat-ownership sequences on the real `lobby` functions.

The explorer is mutation-tested. Removing the commit-time token and quota re-check produced 2 new violation keys. Removing the reclaim ownership check produced 18,930 failing scenarios with a 2-step counterexample. A run at `b0fbc5a` found 3 real bugs, including a token rotation that did not stop an in-flight upload. Commit `a186555` fixed them, with regression tests in [`crates/server/tests/api.rs`](crates/server/tests/api.rs).

The [`verify-rewind-rumble`](.claude/skills/verify-rewind-rumble/SKILL.md) skill drives the built app with `playwright-core` in separate browser contexts: one TV, two phones, and the GM remote, each with its own socket.

### Keep private data on the laptop

**Problem.** The input is a family's photos, videos, and group chats. None of it should reach a cloud service or a language model.

**Decision.** All state lives in `content/local/`, which `.gitignore` excludes. [`crates/chat-parser`](crates/chat-parser/src/lib.rs) is deterministic, with no network and no LLM. `parse_chat_stats` in [`gm.rs`](crates/server/src/gm.rs) parses the upload in memory and saves only the aggregate summary, never the raw log. Comedy and soundboard clips are bundled MP3s in [`packages/design-system/src/audio/samples/`](packages/design-system/src/audio/samples), so game night needs no internet connection.

### Design for a multi-generational room and say no to the rest

**Problem.** Players range from teenagers to grandparents (ages 14 to 70). Countdown timers rush slower readers, and logins block anyone without an account.

**Decision.** The host paces the night. The room phase changes only on a GM `set-phase` message, and [`lobby.rs`](crates/server/src/lobby.rs) runs no phase timers. A player who reloads or switches phones taps their face again to reclaim the seat. The server ties the seat to the newest socket, so the old socket closing cannot unseat them. The project has explicit non-goals: no auth server, no cloud database, no app-store install, and no runtime LLM calls.

## 🚀 Run locally with demo data

You need Node.js, pnpm 12 (`package.json` pins `pnpm@12.23.0`), and a stable Rust toolchain.

1. Install dependencies and build the web app.

   ```bash
   pnpm install
   pnpm build
   ```

2. Start the server with the built web bundle. Bind `:3001` to `0.0.0.0` so phones on your Wi-Fi can reach it.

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

3. Open `http://localhost:3001/gm/studio` and select **Load Demo Family**. GM Studio writes 8 fictional members and the default survey deck to `content/local/`.
4. Open `http://localhost:3001/tv` and click the page once to unlock TV audio.
5. Open `http://localhost:3001/gm` in a second window.
6. Open `http://localhost:3001/play` in a third tab. To join from a phone, select **Snap QR Flat** on `/gm` and scan the TV.

For frontend hot reload, keep `pnpm dev:server` running and start `pnpm dev:web` (Vite on port `5173`) in a second terminal. `pnpm dev:ds` opens the design-system gallery.

## 🔗 Collect family submissions over HTTPS

You can open uploads to relatives outside your network without exposing GM Studio or the live room.

1. Install `cloudflared` or Tailscale Funnel, and start the server.
2. Start the tunnel and save its URL into GM Studio:

   ```bash
   pnpm submit:share --apply
   ```

   The script tunnels only `127.0.0.1:3002`, confirms `/api/gm/overview` is `404` through the public URL, and updates the invite links.
3. Copy each member's invite text from `/gm/studio`.
4. Press `Ctrl+C` in the tunnel terminal when everyone is done. The public URL stops working at once.

## 🧭 Routes

The SPA routes below are served from the `:3001` listener. The `:3002` listener serves only `/submit`.

| Route | Purpose |
| :--- | :--- |
| `/` | Landing hub with links to every mode |
| `/submit?invite=<token>` | Blind-drop portal: Chibi Maker, uploads, prompts, and survey |
| `/gm/studio` | Roster, invites, Blind Box moderation, Freeze Frame scrubber, chat import, and survey editor |
| `/tv` | TV lobby and physical QR slab |
| `/play` | Phone face picker and controller |
| `/gm` | Live GM remote and soundboard |
| `/3d-kit` | Lobby diorama, Chibi Studio, and render telemetry |

## 📁 Repository layout

```text
crates/
  server/                 Axum and Tokio dual-port server, media scrubber, live room engine
  chat-parser/            Offline WhatsApp, iMessage, Discord, and CSV parser
packages/
  protocol/               Shared TypeScript API and WebSocket types, CONTRACT.md
  design-system/          Tokens, components, and bundled audio clips
apps/
  web/                    React 19, Three.js, Rapier3D, and Vite frontend
    src/kit3d/            Hybrid 2.5D kit: island, QR slab, chibi painter, telemetry
content/
  demo/family.json        Fictional demo family
  survey-presets.json     Unhinged (11 questions) and Clean PG (6 questions) decks
  local/                  Private family data and uploads (gitignored)
docs/
  3D_ART_BIBLE.md         Visual rules, chibi proportions, and render budgets
  images/                 README screenshots
scripts/
  share-submit.mjs        HTTPS tunnel helper locked to port 3002
verification/
  blind-drop-explorer/    Bounded-exhaustive interleaving and GM-guard explorer
```

## ✅ Verification

Run these from the repository root.

```bash
pnpm typecheck
pnpm test
pnpm build
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

Run the interleaving explorer:

```bash
sh verification/run.sh                                         # macOS, Linux, Git Bash
powershell -ExecutionPolicy Bypass -File verification/run.ps1  # Windows
```

The browser journeys live in [`.claude/skills/verify-rewind-rumble/`](.claude/skills/verify-rewind-rumble/SKILL.md): `gm-invites`, `submit-portal`, `bobblehead`, `chat-stats`, `tunnel-isolation`, `survey`, and `lobby`.

## 🙏 Credits

- Built with Rust (`axum`, `tokio`), React 19, Three.js (`@react-three/fiber`, `@react-three/drei`), Rapier3D, and Vite.
- The morphing QR diorama is inspired by and built on [every-qrcode](https://github.com/AlbertAZ1992/every-qrcode): [`@every-qrcode/core`](https://www.npmjs.com/package/@every-qrcode/core) (MIT) supplies URL normalization, the QR Role Map and Link DNA.
- Audio clips in `packages/design-system/src/audio/samples/` are from Mixkit under the [Mixkit Sound Effects Free License](https://mixkit.co/license/#sfxFree). The clip list is in [LICENSE.md](packages/design-system/src/audio/samples/LICENSE.md).
