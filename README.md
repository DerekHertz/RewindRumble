# Rewind Rumble

A local-first family game show: one TV laptop, phones on the same Wi-Fi, and a host remote.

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

## License and credits

The code is under the [MIT License](LICENSE). Bundled third-party media keeps its own license: the comedy sound effects are CC0, and Kevin MacLeod's show music and two stings are [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), whose attribution must be kept. [CREDITS.md](CREDITS.md) lists every clip, track and image with its source and license. The TV shows the music credits during the show.

See [CONTRIBUTING.md](CONTRIBUTING.md) to send a change and [SECURITY.md](SECURITY.md) to report a vulnerability.

Built with Rust (`axum`, `tokio`), React 19, Three.js (`@react-three/fiber`, `@react-three/drei`), Rapier3D, and Vite. The QR Moon builds on [every-qrcode](https://github.com/AlbertAZ1992/every-qrcode): [`@every-qrcode/core`](https://www.npmjs.com/package/@every-qrcode/core) (MIT) supplies URL normalization, the QR Role Map, and Link DNA.
