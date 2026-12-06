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
  (invite token), and, only with the room join code in `?room=` (#131), the `/play` page, `/api/room/info`
  and `/ws/room`. It never serves `/api/gm/*`, `/ws/gm`, `/tv`, `/gm` or GM Studio. Anything that lets a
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
- **Guessing** is limited per client: 8 wrong codes, then 429 with `Retry-After` and a backoff that
  doubles from 30 s up to 15 min (forgotten after 30 min quiet). While locked out even the right code
  gets 429, so the limit is not an oracle. A client is the TCP peer, or `cf-connecting-ip` only when the
  peer is loopback (the local cloudflared), with IPv6 keyed by /64. A global cap (60 wrong codes a
  minute from everyone) then answers 429 to every code check until the window slides. At those rates
  40 bits takes far longer than a party lasts. Codes are compared in constant time.
- **Seats.** Over the guest port a seat someone holds goes only to the phone that holds it (the same
  `deviceKey`, a random value the phone keeps in localStorage); anyone else gets `seat_taken` and
  nobody is kicked. On the home Wi-Fi the newest claimant still wins, as before. localStorage is per
  origin, so a phone that moves from the LAN address to the public link is a different device: a LAN
  seat it still holds blocks the reclaim until the LAN socket drops or the GM kicks it.
- `/ws/room` on the guest port also requires a same-origin `Origin` when one is sent. Code-carrying
  responses are `no-store` and `no-referrer`.
- Known limits: the global cap lets many clients together lock out the guest port for a minute at a
  time (denial of service, out of scope below); anyone the code is shared with can join until the GM
  rotates it.

Out of scope: running `:3001` on a public address against the docs, denial of service by flooding,
and issues in third-party dependencies that do not affect this project (report those upstream).
