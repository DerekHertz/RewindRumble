---
name: verify-rewind-rumble
description: Launch an isolated Rewind Rumble instance (Rust rewind-rumble-server serving the built apps/web SPA on two throwaway ports) and drive GM Studio (/gm/studio), the blind-drop /submit?invite= portal, the selfie Chibi Maker (journey `bobblehead`), chat-stats parsing, the live lobby (/tv 3D island + QR slab, /play phone controllers, /gm live remote), the D-27 Cozy/Unhinged spice switch, Google Forms CSV workbench and Act 3 Who Wrote That?! / Survey Says! rounds (journey `feud`), the full live show (Acts 1–5, Goal Bingo, Awards finale) and the dual-port/tunnel isolation in headless Chrome, with screenshots, ARIA snapshots and on-disk side-effect checks. Use when you need proof that a Rewind Rumble change works in the real app, not just in unit tests.
---

# Verify Rewind Rumble

Rewind Rumble is a local-first family "Wrapped" party game. One Rust binary (`crates/server`, `rewind-rumble-server`) opens **two listeners on one shared store**:

| Listener | Env | User default | Serves |
| --- | --- | --- | --- |
| GM + local app | `RR_GM_BIND` | `127.0.0.1:3001` | whole SPA (`/`, `/gm/studio`, `/submit`, `/tv`, `/play`, `/gm`), `/api/health` (`mode: gm`), `/api/gm/*` and the live room (`/api/room/info`, `/ws/room`, `/ws/gm`) behind a tunnel/proxy guard, `/api/submit/*` |
| Submit-only | `RR_SUBMIT_BIND` | `127.0.0.1:3002` | `/submit`, `/assets/*`, `/api/health` (`mode: submit-only`), `/api/submit/*`. No `/api/gm/*`, no `/`, no `/gm/studio`. The only port `scripts/share-submit.mjs` tunnels. |

The SPA (`apps/web`, React and Vite) is served only when `RR_WEB_DIST` points at a built `apps/web/dist`. State lives as JSON files plus `submissions/<memberId>/` media in `RR_DATA_DIR` (user default `content/local/`, private family data).

Every command below runs from the repo root through one helper:

```powershell
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs <command>
```

Below, `rr-verify` means that line.

## Isolation rules (read first)

- **Never** touch `content/local/`, ports `3001`/`3002`/`5173`, or a server you did not launch. `launch` refuses those ports. Every run gets OS-assigned free ports and its own `RR_DATA_DIR`.
- **Never** run `node scripts/share-submit.mjs` without `--dry-run` during verification. `cloudflared` is installed on this machine, often with a tunnel already up. The script hard-wires `127.0.0.1:3002`, so a live run would expose (or `--apply` would reconfigure) the user's real session, not your isolated one.
- Several runs can be up at once. Each command takes `--run-id <id>` and defaults to the newest live run. Always pass the run id from **your own** `launch` output. Never pick one from `rr-verify runs`: it lists other sessions' runs too, and driving one resets that session's live room (issue #57).
- Throwaway state goes in `%TEMP%\rr-verify\runs\<runId>\` (`RR_VERIFY_HOME` overrides `%TEMP%\rr-verify`). It holds `data\` (the `RR_DATA_DIR`), `server.log` and `state.json` (pid, ports, paths).

## Launch

One-time per machine. This installs `playwright-core@1.57.0` and `jsqr@1.4.0` (decodes the TV's QR codes from screenshots) into `%TEMP%\rr-verify\tools`. It drives the installed Chrome or Edge, so no browser download is needed.

```powershell
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs setup
```

Build after any source change, or on a fresh checkout. Cargo must be on PATH. On this Windows box, run `$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"` first.

```powershell
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs build
```

`build` runs `pnpm install --frozen-lockfile --config.strict-dep-builds=false`, then `pnpm --filter @rewind-rumble/web build` (writes `apps/web/dist`), then `cargo build -p rewind-rumble-server` (writes `target/debug/rewind-rumble-server.exe`). A cold build takes about 1 minute for cargo and about 10 s for vite.

Start an instance:

```powershell
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs launch            # free ports, empty data dir
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs launch --gm-port 4101 --submit-port 4102
```

`launch` spawns the binary detached with `RR_DATA_DIR`, `RR_GM_BIND`, `RR_SUBMIT_BIND`, `RR_WEB_DIST=apps/web/dist` and `RR_DEMO_PATH=content/demo/family.json`. It unsets `RR_LAN_SUBMIT_BASE_URL` so invite links point at this run's submit port. The server creates its store files on first start, so an empty dir is a valid starting state with no migrations or seed step.

**Ready** means all four of these hold within 30 s:

- GM `/api/health` returns `mode: "gm"`.
- Submit `/api/health` returns `mode: "submit-only"`.
- `GET /api/gm/overview` returns 200.
- `GET /gm/studio` returns the SPA shell (`id="root"`).

`launch` then prints JSON with `runId`, `pid`, `gmUrl`, `submitUrl`, `dataDir` and `evidenceDir`. If it fails, it prints the server log tail and the matching `cleanup --run-id` command.

Teardown is **Cleanup** below.

## Doctor

Run it read-only, first, and whenever anything looks off:

```powershell
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs doctor [--run-id <id>]
```

It checks the following and exits 0 only when every check passes:

- The pid is alive and is `rewind-rumble-server.exe`.
- Both ports are LISTENING under that pid (`netstat -ano`).
- GM `/api/health` reports `mode=gm` with the version from `Cargo.toml` (`0.1.0`), and submit `/api/health` reports `submit-only`.
- The GM API answers from loopback.
- The served `index-*.js` bundle is the one in `apps/web/dist/index.html`.
- The data dir is under `%TEMP%\rr-verify\runs` and not `content/local`.
- `dist` is newer than `apps/web/src`, and the binary is newer than `crates/**/*.rs`. If either is stale, the fix is `rr-verify build` followed by a new `launch`.

It also says whether something else (the user's own session) holds `:3001`. Never drive that.

## Drive

```powershell
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs drive <journey> [--run-id <id>]
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs drive all
```

| Journey | Feature map | Where |
| --- | --- | --- |
| `gm-invites` | [GM Studio roster & invites](features/gm-studio-invites.md) | GM port `/gm/studio`. **Needs a fresh run.** Its precondition is an empty roster, so run it first (`all` does). |
| `submit-portal` | [Blind-drop portal](features/submit-portal.md) | submit port `/submit?invite=` |
| `bobblehead` | [Selfie Chibi Maker](features/bobblehead-maker.md) | submit port `/submit?invite=`, step 1 |
| `chat-stats` | [Chat stats parser](features/chat-stats.md) | GM port `/gm/studio` → `📊 Chat Stats` |
| `tunnel-isolation` | [Dual-port & tunnel isolation](features/tunnel-isolation.md) | both ports, plus `scripts/share-submit.mjs --dry-run` |
| `survey` | [Unhinged Survey](features/unhinged-survey.md) | submit port `/submit?invite=`, step 4, then GM port `/gm/studio` → `🔥 Survey`. Needs the default deck. |
| `lobby` | [Live lobby](features/lobby.md) | GM port `/tv`, two phones on `/play`, and `/gm`. Resets the shared live room first. |
| `feud` | [Family Feud (D-27)](features/feud.md) | GM port `/gm/studio` header spice switch and `📋 Google Forms`, submit port `/submit?invite=`, then `/tv`, two phones on `/play` and `/gm` in Act 3. Loads the Demo Family and resets the live room, so `all` runs it after `lobby`. |
| `show` | [Full live show](features/show.md) | GM Studio `Load Demo Family`, then `/tv`, a Simple and a Full phone on `/play` and the `/gm` Live Show Producer through every act. Replaces the roster with the Demo Family, so `all` runs it last. |

The driver is headless Chrome through `playwright-core`, using ARIA roles and accessible names from the real UI. Examples:

- `getByRole("button", { name: "Add & Create Invite" })`
- `getByRole("region", { name: "Family roster" })`
- `getByRole("radiogroup", { name: "3. Pick a hat" })`
- `getByRole("status")` for success and info toasts, `getByRole("alert")` for error toasts (`ToastBanner` renders `role="alert"` for `tone="error"`)

File pickers are hidden `<input type=file>` elements behind buttons. The driver clicks the visible button and feeds the native `filechooser`, which is the real user path. Fixtures are fictional and generated per run: a canvas-drawn face PNG, a beach JPEG with an injected EXIF GPS marker, and a WhatsApp export. Set `RR_VERIFY_HEADED=1` to watch (`0`, `false`, `no`, `off` or empty keep it headless), or `RR_VERIFY_BROWSER=<exe>` to choose the browser.

### GPU rule: hardware WebGL only

Every verify browser is the installed system Chrome (Playwright `channel: "chrome"`), falling back to Edge (`"msedge"`), launched with `--use-angle=d3d11` on Windows. The three.js chibi stage and the /tv lobby render on the real GPU. Never add `--use-angle=swiftshader`, `--enable-unsafe-swiftshader`, `--use-gl=*` or `--disable-gpu`. Software WebGL (SwiftShader) used about 9 CPU cores per 3D run and pegged the host's fans (issue #58). Every launch path (including `RR_VERIFY_BROWSER`) also passes `ignoreDefaultArgs: ["--enable-unsafe-swiftshader"]`, because Playwright 1.57 adds that switch by default on macOS.

The renderer check fails closed (`classifyWebGL()` in `lib.mjs`, unit-tested by `node --test scripts/lib.test.mjs`; the GM pacing helper `paceTap` is unit-tested by `node --test scripts/journeys/pace-tap.test.mjs`, and the PR #79 journey checks (feud spoilers, import counts and author badge; Act 4 server-confirmed phone orders and send margin; the set geometry loader; the D-29 Hot Seat pad targets) by `node --test scripts/journeys/review-79.test.mjs`, and the Act 5 held-arrow verdict (motion counts only while the D-22 scatter run is active) by `node --test scripts/journeys/review-56.test.mjs`, and the PR #92 phone-fit checks (`padFits`, `phoneFit`) by `node --test scripts/journeys/review-92.test.mjs`, and the #97 Act 4 phone-fit check (`act4Fit`) by `node --test scripts/journeys/review-97.test.mjs`). It needs a WebGL2 or WebGL context that is not lost, a visible `WEBGL_debug_renderer_info`, and an unmasked renderer that names a real GPU vendor (an allowlist: NVIDIA, AMD/ATI/Radeon, Intel, Apple, Qualcomm/Adreno, ARM/Mali). The rule runs in three steps. First it normalizes the renderer: runs of whitespace, `_` and `-` become one space, so `SWR_AVX2` or `Software<TAB>Rasterizer` can't slip past. Then a deny-list rejects SwiftShader, llvmpipe, softpipe, OpenSWR/SWR, "Microsoft Basic Render Driver", WARP and any standalone word "software" (`Software Rasterizer`, `Apple Software Renderer`, "Software Rendering"), in any case and whatever vendor is named. SwiftShader, llvmpipe, softpipe and OpenSWR are also matched with every space, `_` and `-` removed, so `Swift-Shader`, `LLVM_pipe` and `Soft-Pipe` can't split the name. Last, it requires GPU vendor evidence. A vendor named as the CPU (`ARM CPU`, `AMD host CPU`) doesn't count. Empty, `null`, `WebKit WebGL` and other generic strings fail. So does any string that mentions LLVM without naming a GPU vendor, and any ANGLE string whose vendor or device is `Unknown` (fields are trimmed first). A named GPU vendor wins over an LLVM mention, because Mesa hardware drivers print their LLVM version (e.g. `AMD Radeon RX 7600 (radeonsi, navi33, LLVM 17.0.6, ...)` passes). `launchChromium()` runs it on a blank page right after launch and dies on failure. `lobby` and `show` run it again on the mounted `/tv` scene's own canvas (and `show` again after its deliberate TV reload), plus once more at the end of the run. A failed scene check aborts the journey at once (`GpuFailure`: the step rethrows, the journey closes its browser and reports FAIL). They also watch `/tv` for WebGL context loss: every WebGL canvas gets a listener when its context is created, so a loss still counts after the canvas detaches, while a deliberate `WEBGL_lose_context.loseContext()` (three.js disposing a renderer) does not. A loss aborts the journey the same way; `until()` checks it on every poll and the long `/tv` waits run under `guardGpu()`, so it surfaces within about 250 ms instead of after a 45 s timeout. The loss record belongs to that page, so it never fails the next journey in `drive all`. The renderer string is printed in each journey's `browser:` note.

### Host rule: port exhaustion is HOST, not FAIL

A run that can't open a socket proves nothing about the app (PR #118: one `drive lobby` of 20 failed its console check on `/ws/gm` with `net::ERR_NO_BUFFER_SPACE`; Windows logged TCP/IP event 4231, ephemeral ports exhausted). `scripts/host.mjs` handles it, unit-tested by `node --test scripts/host.test.mjs`:

- **Preflight.** Before every journey, `drive` counts the ephemeral ports in use (`netstat -ano` against `netsh int ipv4 show dynamicport tcp`). It needs 1/8 of the range free (2048 of Windows' default 16384). Below that it re-samples every 5 s for up to 300 s while TIME_WAIT drains. If headroom never comes back, it exits **75** with a `HOST: host: port exhaustion ...` message naming the top states and owning processes. `rr-verify preflight` runs the same check on its own. On other platforms, or when netstat/netsh fails, the check is skipped and says so.
- **Classification.** When every failed check shows socket exhaustion in its name or detail (`ERR_NO_BUFFER_SPACE`, `ERR_ADDRESS_IN_USE`, `ENOBUFS`/`WSAENOBUFS`, `EADDRNOTAVAIL`, `WSAEADDRINUSE`, "no buffer space available"), the journey is **HOST**. `proof.json` gets `verdict: "HOST"`, `host: "host: port exhaustion"`, the evidence lines and a port reading. HOST is never PASS. If any failed check has no such evidence, the journey stays FAIL, so a real failure is never relabelled; the host evidence is still recorded. A journey that throws on such an error is HOST too. `drive` exits 0 when all journeys pass, 1 on any real FAIL (a FAIL outranks HOST), and 75 when the only non-passes are HOST. `ERR_INSUFFICIENT_RESOURCES` (an in-page request flood) and a listen `EADDRINUSE` (a port clash in setup) stay FAIL.
- **The harness isn't the cause.** Measured on PR #118: one `drive lobby` run opens about 40 loopback connections to its server, and the host peaked at about 500 of 16384 ports in use. Node `fetch` keeps connections alive, and Chrome and the server are reaped after each run. The System log shows event 4231 on this host every one to three days back to Nov 7, so something else on the host fills the range.

To drive a new or changed behavior, add steps to the matching `scripts/journeys/<journey>.mjs`. Use `proof.step()`, `proof.check()` and `proof.capture()`, and keep the feature file in sync. Non-journey setup goes through `setupMember()` in `scripts/lib.mjs`. It calls the same `POST /api/gm/members` that the GM button calls, so only use it when member creation is not what you are proving.

For a quick manual poke, take the printed `gmUrl` or `submitUrl` and use `curl.exe` or a browser. `/api/gm/*` is open to plain loopback requests.

## Evidence

Each journey writes to `.claude/skills/verify-rewind-rumble/artifacts/<runId>/<journey>/`. That folder is gitignored by the skill's `.gitignore`, and cleanup never deletes it. `RR_VERIFY_EVIDENCE` relocates it.

- `proof.json`: verdict, every named check with pass or fail and detail, notes, git HEAD, URLs and data dir.
- `NN-<step>.png` plus `NN-<step>.aria.yml`: full-page screenshot and ARIA snapshot at each user step, numbered in order. That covers the action and the resulting state, not just the final screen.
- Side-effect artifacts:
  - `stored-on-server.jpg` next to `fixture-upload.jpg`, for the EXIF proof.
  - `stored-selfie-*.jpg` and `chibi-preview-*.png`.
  - `chat-stats.json` next to `fixture-whatsapp.txt`.
  - `http-probes.json`, with every request, header and status from the isolation probes.
  - `share-submit-dry-run.json`.
- `browser-console.log`: console output and page errors.
- After cleanup, the run folder also holds `server.log` and `cleanup.json` (pid stopped, ports released).

Proof standards:

- Drive the real user path: GM Studio buttons, the invite link on the **submit** port, and file choosers. A journey must never call an endpoint in place of the UI step it claims to verify.
- Every UI action is paired with a second, independent view of the result, such as the on-disk JSON in `dataDir`, a stored file's bytes, or an API read from another token or port. A toast alone is not proof.
- Prove privacy claims by observation:
  - The stored file must not contain the EXIF marker.
  - No file in the data dir may contain a raw chat line.
  - Another member's token gets 404.
  - Tunnel headers get 403.
- `share-submit.mjs` is proven only through `--help`, `--dry-run` and the refusal of an unknown provider. Its dry-run returns before provider detection and spawns nothing; the journey compares the cloudflared and tailscale process counts before and after to confirm. A live tunnel stays **unverified** by this skill, by design.
- Report a journey as verified only on `PASS` in its `proof.json`. When a precondition is missing, report the failure. Do not weaken the journey.

## Cleanup

```powershell
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs cleanup             # newest run
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs cleanup --run-id <id>
node .claude/skills/verify-rewind-rumble/scripts/rr-verify.mjs cleanup --all       # every rr-verify run
```

For each run, cleanup does the following:

1. It kills only the pid recorded in that run's `state.json`, and only after confirming the pid's image is still `rewind-rumble-server.exe` (`taskkill /PID <pid> /T /F`). It never kills by process name.
2. It waits for the process to exit.
3. It copies `server.log` and writes `cleanup.json` into the evidence folder.
4. It deletes `%TEMP%\rr-verify\runs\<runId>\` (data and uploads).

Finally it prints how many `rewind-rumble-server` processes remain on the machine. Any it reports were not started by rr-verify, or belong to another live run, so leave them alone. Run cleanup after **every** attempt, including failed ones. The browser closes at the end of each `drive`. `rr-verify runs` lists live runs and evidence folders.

## Helpers

All helpers are Node 22 ES modules with no repo dependencies. They are under `scripts/`:

- `rr-verify.mjs`: the CLI. Running it with no arguments prints usage. Commands are `setup`, `build`, `launch`, `doctor`, `drive <journey|all>`, `cleanup` and `runs`.
- `lib.mjs`: shared code.
  - Paths and run state.
  - pid and port ownership (`tasklist`/`netstat` on Windows, `ps`/`lsof` elsewhere).
  - The `http()` client. It switches to `node:http` whenever a `Host` header is set, because `fetch` silently drops a spoofed `Host`.
  - The `Proof` recorder.
  - `openBrowser()`, `launchChromium()` (hardware-GPU Chrome/Edge, see [GPU rule](#gpu-rule-hardware-webgl-only)), `assertHardwareWebGL()`, `classifyWebGL()`, `checkSceneGpu()`, `watchGpuContext()`, `guardGpu()`, `GpuFailure`, `pickFile()`, `until()`.
  - `decodeQrPng()` (jsQR over a screenshot) and `wsProbe()` (does a WebSocket upgrade open?).
  - Fixture generators `renderImage()` and `withExif()`.
  - `setupMember()`.
- `journeys/*.mjs`: one default-exported `async (state) => proofResult` per mapped feature.

The feature map in [`features/README.md`](features/README.md) is the maintained list of user journeys. Keep it current with `/pstack:maintain-verification-skill` as the app changes.

## Known gotchas

- **pnpm 12 exits 1 on install** with `ERR_PNPM_IGNORED_BUILDS` for esbuild, even though `pnpm-workspace.yaml` lists `onlyBuiltDependencies: [esbuild]` and the install is complete. `build` passes `--config.strict-dep-builds=false`. A bare `pnpm install` looks like a failure.
- `Load Demo Family` calls `seed-demo` directly on an empty roster; on a populated roster it shows a `Roster active` badge and an inline confirm (`Yes, replace with demo` / `Keep my roster`) before calling `seed-demo?force=true`.
- Demo Mode (`?demo=1` or the `🧪 Use Demo Mode` button) swaps in an in-browser fake backend that is remembered per tab in `sessionStorage`. Every journey asserts the live backend: no `Demo Mode` ribbon, and side effects on disk.
- The `🧪 Try a made-up sample chat` button exists only in Demo Mode. Live verification uploads a file.
- `share-submit.mjs` ignores `RR_GM_BIND`/`RR_SUBMIT_BIND`, because its ports are hard-coded.
- The Vite dev server (`pnpm dev:web`, `:5173`) proxies to the user's `:3001`/`:3002`. Never use it for verification; this skill serves the built `dist` from the isolated server instead.
