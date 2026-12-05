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

- **Submit port (`:3002`).** This is the only surface meant to face the internet, through the optional
  `pnpm submit:share` tunnel. When the GM port is on the LAN, it is on the LAN too: Wi-Fi invite links
  point here, never at the GM port. It serves `/api/health`, `/api/submit/*` and the `/submit` page only.
  Anything that lets a tunnel visitor read another person's submissions or media, reach a GM, room or
  WebSocket route, get around invite tokens or upload quotas, or run code on the host is in scope.
- **GM/TV port (`:3001`).** This is for the home LAN only and must never be tunnelled or port-forwarded.
  `gm_guard` rejects public peers and proxy or tunnel headers as a second line of defence. A way to
  reach `:3001` routes through the `:3002` tunnel, or to get past `gm_guard` from a non-local peer, is
  in scope. Attacks that need you to already be a trusted device on the family's Wi-Fi are not.

Out of scope: running `:3001` on a public address against the docs, denial of service by flooding,
and issues in third-party dependencies that do not affect this project (report those upstream).
