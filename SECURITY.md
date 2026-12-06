# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public issue.

1. Go to the repository's **Security** tab.
2. Select **Report a vulnerability**.
3. Describe the issue, how to reproduce it, and what an attacker could reach.

This is a one-person hobby project, so there is no fixed response time, but private reports are read
and fixed first.

## Scope

Rewind Rumble runs one server with two listeners:

- **Submit / guest port (`:3002`).** This is the only surface meant to face the internet, through the
  optional `pnpm submit:share` tunnel. It serves `/api/health`, `/api/submit/*` and the `/submit` page
  (only with a live invite token), and, only with the room join code in `?room=` (#131), the `/play` page,
  `/api/room/info` and `/ws/room`. The web bundle under `/assets` needs one of those too (#137 round 1):
  a valid `?room=`/`?invite=`, or the HttpOnly `rr_play`/`rr_submit` cookie (`SameSite=Lax`, `Path=/`, 12 h,
  `Secure` behind an https tunnel) that a valid `/play` or `/submit` sets. The cookie is an HMAC with a
  per-process key, bound to the current code generation or to the live invite token, so rotating either
  (or restarting) retires it. It never serves `/api/gm/*`, `/ws/gm`, `/tv`, `/gm` or GM Studio. Anything that lets a
  tunnel visitor read another person's submissions or media, reach a GM route or `/ws/gm`, reach the
  live room without the current join code, take a seat someone else holds, get around invite tokens,
  the join-code limits or upload quotas, or run code on the host is in scope.
- **GM/TV port (`:3001`).** This is for the home LAN only and must never be tunnelled or port-forwarded.
  `gm_guard` rejects public peers and proxy or tunnel headers as a second line of defence. A way to
  reach `:3001` routes through the `:3002` tunnel, or to get past `gm_guard` from a non-local peer, is
  in scope. Attacks that need you to already be a trusted device on the family's Wi-Fi are not.

### Guest play threat model (#131)

- **The join code** is 8 Crockford base32 characters (40 bits) from the OS CSPRNG, held in memory only
  (a restart makes a new one) and never logged. The GM reads it at `GET /api/gm/room-code` and replaces
  it with `POST /api/gm/room-code/rotate` (both GM port, behind `gm_guard`). A rotation closes every
  socket that came in through the guest port and frees its seat; a socket admitted under the old code is
  refused when it connects.
- **Guessing** is limited per client: 15 wrong codes, then 429 with `Retry-After` and a backoff that
  doubles from 30 s up to 15 min (forgotten after 30 min quiet). 15 leaves room for a household of 10-12
  phones behind one WAN IP that each send one request with a code a restart made unknown. While locked
  out even the right code gets 429, so the limit is not an oracle. A client is the TCP peer, or
  `cf-connecting-ip` only when the peer is loopback (the local cloudflared), with IPv6 keyed by /64.
  Codes are compared in constant time.
- **Rotated codes** (the last 4, for 10 min) answer 403 `code_rotated` and do not count as guesses, so a
  family re-scanning after a rotation never locks out its own WAN IP. Guest phones send one probe per
  (re)connect and stop for good on a 403 or the rotation kick.
- **Global cap** (60 wrong codes a minute from everyone): while it holds, every wrong code gets 429, but
  the exact current code is still admitted for clients that are not themselves locked out. So an outside
  flood cannot lock the family out of the party. The cap no longer bounds the total guess rate: each
  /64 or IPv4 address still gets 15 tries per backoff window, and 40 bits means an attacker with 10,000
  addresses has about a 1-in-7-million chance per window (15 x 10^4 / 2^40). IPv6 makes per-client
  limits cheap to dodge (one /48 holds 65,536 /64s), so the real bound is tunnel throughput: even 500
  wrong codes a second for a whole 6 h night is about 10^7 guesses, roughly a 1-in-100,000 (~1e-5)
  chance against 2^40, and a hit reaches only the guest lobby (`/play`, the room socket), never a GM
  route or page.
- **Seats.** Over the guest port a seat someone holds goes only to the phone that holds it (the same
  `deviceKey`, a random value the phone keeps in localStorage); anyone else gets `seat_taken` and
  nobody is kicked. On the home Wi-Fi the newest claimant still wins, as before. localStorage is per
  origin, so a phone that moves from the LAN address to the public link is a different device: a LAN
  seat it still holds blocks the reclaim until the LAN socket drops or the GM kicks it.
- `/ws/room` on the guest port also requires a same-origin `Origin` when one is sent. Code-carrying
  responses are `no-store` and `no-referrer`. Every gated guest answer (`/play`, `/submit`, `/assets/*`,
  `/api/room/info`, refusals) is `Cache-Control: private, no-store` with `Vary: Cookie` (#137 round 2),
  so a CDN in front of the tunnel (Cloudflare caches `.js` by default) never replays a session-gated
  chunk to a request without the cookie.
- **No join URL on the guest port** (#137 round 1): snapshots and `/api/room/info` sent over `:3002` carry
  an empty `joinUrl`, so a guest never sees the LAN address, and a socket the rotation revokes cannot read
  the new code (the kick is written and the socket closed before any later broadcast).
- **`RR_PUBLIC_BASE_URL`** must be an `https://` origin with a public DNS name or a public IP: no
  userinfo, path, query or fragment; loopback (in any spelling, e.g. `0177.0.0.1`), private, link-local,
  CGNAT, `0.0.0.0` and `localhost` names are refused.
- **GM port proxies** (#137 round 1): `gm_guard` refuses ANY `X-Forwarded-For`, `X-Real-IP`,
  `X-Client-IP` or `Forwarded: for=`, even a loopback value, because a tunnel or proxy on the same PC
  pointed at `:3001` stamps exactly that.
- Known limits: anyone the code is shared with can join until the GM rotates it; a phone that was
  offline during a rotation shows "Join link out of date" and needs a re-scan.

Out of scope: running `:3001` on a public address against the docs, denial of service by flooding,
and issues in third-party dependencies that do not affect this project (report those upstream).
