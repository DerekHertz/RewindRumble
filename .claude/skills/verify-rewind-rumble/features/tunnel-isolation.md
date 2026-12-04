# Dual-port security & tunnel isolation

Rewind Rumble is designed so the GM can safely expose submissions to far-away family over an HTTPS tunnel without exposing GM Studio. It does this in four ways:

- The GM API and the live room (`/api/room/info`, `/ws/room`, `/ws/gm`) live only on the GM port.
- The GM API refuses anything that looks like it came through a tunnel or proxy.
- The submit-only port serves just the `/submit` page and the token-scoped submit API.
- `scripts/share-submit.mjs` can only ever tunnel the submit port.

## Sub-features

- `iso-modes`: `/api/health` reports `mode: gm` on the GM port and `mode: submit-only` on the submit port.
- `iso-no-gm-api`: every `/api/gm/*` route returns 404 on the submit port, including writes, and has no side effects.
- `iso-no-room`: `/api/room/info`, `/ws/room` and `/ws/gm` return 404 on the submit port, and WebSocket upgrades there are refused. On the GM port the room answers loopback and 403s tunnel headers.
- `iso-page-surface`: the submit port serves `/submit` (and `/submit/*`, the same SPA shell), `/assets/*` and the exact-path icons the page links (`SUBMIT_ICON_FILES` in `crates/server/src/lib.rs`), but `/`, `/gm/studio`, `/tv`, `/play`, `/gm` and `/index.html` return 404.
- `iso-guard`: on the GM port, `/api/gm/*` returns 403 when any of these is present:
  - Cloudflare or Tailscale headers.
  - A public `X-Forwarded-For`.
  - A non-local `X-Forwarded-Host` or `Forwarded`.
  - A `Host` such as `*.trycloudflare.com` or `*.ts.net`.
- `iso-guard-ui`: GM Studio loaded with a tunnel header shows `GM Studio couldn't load`.
- `iso-headers`: token responses carry `no-store`, `no-referrer`, `nosniff` and `x-robots-tag: noindex`.
- `iso-share-script`: `share-submit.mjs` targets only `127.0.0.1:3002`, refuses unknown providers, and spawns nothing in `--dry-run`.

## How to get to it (user POV)

- The GM runs `pnpm submit:share`, which is `node scripts/share-submit.mjs`, to open a cloudflared or Tailscale Funnel tunnel to the submit port. They then paste the public URL into GM Studio's `Tunnel base URL`.
- A family member reaches only `https://<tunnel>/submit?invite=…`. Anyone probing the tunnel for GM Studio gets 404 or 403.
- Verification probes the same surfaces on the isolated run's two ports. Tunnel traffic is simulated with the headers and `Host` values that cloudflared and Tailscale add.

## Driving it with rr-verify

Preconditions:

- `rr-verify doctor` reports `DOCTOR OK`.
- The journey creates a fresh member `Tunnel Tom <stamp>` through `setupMember()` for token-scoped and delete probes.
- `--dry-run` is the only `share-submit.mjs` mode used. Live tunnels are out of scope.

- **Modes.** `GET <gm>/api/health` returns `gm`, and `GET <submit>/api/health` returns `submit-only`.
- **No GM API on submit.** On the submit port, `GET /api/gm/overview`, `POST /api/gm/settings`, `POST /api/gm/seed-demo` and `DELETE /api/gm/members/<Tom>` each return 404, and Tom still exists in the GM overview afterwards.
- **No live room on submit.** On the submit port, `GET /api/room/info`, `/ws/room` and `/ws/gm` each return 404, and WebSocket upgrades to `/ws/room` and `/ws/gm` fail. As a control, a `/ws/room` upgrade on the GM port opens. `<gm>/api/room/info` returns 200 with a `joinUrl` from loopback and 403 with `cf-connecting-ip: 203.0.113.9`.
- **Page surface.** `<submit>/submit` returns 200 with `id="root"`. `<submit>/`, `/gm/studio`, `/tv`, `/play`, `/gm` and `/index.html` each return 404. `<submit>/api/submit/<token>/session` returns 200 with `cache-control: no-store`, `referrer-policy: no-referrer`, `x-content-type-options: nosniff` and `x-robots-tag: noindex, nofollow`.
- **Guard.** `GET <gm>/api/gm/overview` with no extra headers returns 200. Each of these headers makes it return 403:
  - `cf-connecting-ip: 203.0.113.9`
  - `x-forwarded-for: 203.0.113.9`
  - `x-forwarded-host: fam.trycloudflare.com`
  - `Host: my-family.trycloudflare.com`
  - `Host: pc.tail1234.ts.net`
  - `tailscale-funnel-request: ?1`
  - `forwarded: for=203.0.113.9;host=abc.example.com`

  `POST /api/gm/settings {"eventTitle":"pwned"}` with `cf-connecting-ip` returns 403, and the title is unchanged.
- **Browser view.** `<submit>/gm/studio` shows a bare 404 with no SPA. With an extra `cf-connecting-ip` header, `<gm>/gm/studio` shows the heading `GM Studio couldn't load` and the text `never through the public tunnel`.
- **Share script.**
  - `node scripts/share-submit.mjs --help` exits 0.
  - `--dry-run` exits 0 and prints exactly `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:3002` and `tailscale funnel 3002`, with no `3001` anywhere.
  - `--provider ngrok --dry-run` exits 1 with `Unknown provider "ngrok"`.
  - The count of `cloudflared` and `tailscale` processes is unchanged before and after.
- **Proof.** Run `rr-verify drive tunnel-isolation`. That produces `proof.json`, `http-probes.json` (every request, header and status), `share-submit-dry-run.json`, `01-submit-port-gm-studio-404.png` and `02-gm-studio-via-tunnel-header.png`.

## Gotchas

- Node's `fetch` (undici) silently drops a custom `Host` header, so a `Host` spoof "passes" with 200. `lib.mjs` `http()` sends any `Host` probe through `node:http`. Keep it that way, or the probe shows 200 when the guard never saw the spoofed `Host`.
- `share-submit.mjs` hard-codes ports 3002 (target) and 3001 (`--apply` settings writes). It cannot be pointed at an isolated run. A non-dry run on this machine would tunnel the **user's** `:3002` for real, because `cloudflared` is installed and a `cloudflared.exe` process was already running during skill creation. Live tunnel behavior (`verifyPublic`, `--apply`) stays unverified.
- The guard allows LAN peers and single-label hostnames (`derek-pc:3001`) by design, so LAN Host values are not a failure.
- Setting `RR_GM_BIND` to `0.0.0.0:*` only logs a warning. The GM API is then LAN-reachable but still refuses tunnel traffic. Verification always binds `127.0.0.1`.
- The SPA's `/submit` on the submit port fetches lazy chunks from `/assets/*`. If a future build emits assets elsewhere, the portal breaks only on the submit port. The `submit-portal` journey would catch that because it runs there.
