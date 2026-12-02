# GM Studio roster & personalized invites

The Game Master opens GM Studio on the host computer. There they build the family roster, either one member at a time or from the fictional demo family. Each member gets a private, unguessable invite link and a ready-to-paste text message. The GM can rotate a link that leaked, switch all links to an HTTPS tunnel address, or remove a member along with their drops.

## Sub-features

- `gm-open` loads GM Studio on the GM port against the live backend, with the `🔐 Localhost only` badge and no Demo ribbon.
- `gm-demo-seed` loads the 8-member demo family into an empty workspace.
- `gm-demo-refuse` refuses to overwrite a non-empty roster.
- `gm-add-member` adds a member and immediately shows their invite link.
- `gm-invite-link` builds `<base>/submit?invite=<43-char token>` that opens that member's portal.
- `gm-copy-message` copies `Hey <name>! Tap your personal link … <link>` to the clipboard.
- `gm-rotate` replaces the token. The old link dies and the new one works.
- `gm-tunnel-url` saves a tunnel base so links use `https://…`. Clearing it restores LAN links.
- `gm-remove` removes a member and kills their invite.

## How to get to it (user POV)

- Open `http://127.0.0.1:<gmPort>/gm/studio` on the host computer. The `👪 Roster & Invites` tab is the default.
- Use the `➕ Add a family member` card: the `Name` and `Nickname` fields, the `Add & Create Invite` button, and the `👪 Load Demo Family` button.
- Use the `🌐 Invite link address` card: the `Tunnel base URL` field and the `Save URL` button.
- Each roster row has the buttons `🔗 Copy Link`, `💬 Copy Text Message`, `Open ↗`, `🔄 Rotate Token` and `🗑️ Remove`.

## Driving it with rr-verify

Preconditions:

- A fresh `rr-verify launch` with an empty roster, and `rr-verify doctor` reports `DOCTOR OK`.
- The browser context has `clipboard-read` and `clipboard-write` granted for the GM origin. The journey does this.

- **Open.** Go to `/gm/studio`. Wait for the navigation `GM Studio sections` and the text `🔐 Localhost only`. No `Demo Mode` text is present.
- **Seed demo.** Click the button `/Load Demo Family/`. The status `Demo family loaded` appears, the heading becomes `👪 Family roster (8)`, and `GET /api/gm/overview` shows 8 members and 8 invites.
- **Refuse reseed.** Click `/Load Demo Family/` again. The status `That didn't work` appears with `pass ?force=true`, and the roster stays at 8.
- **Add member.** Fill `Name` with `Verify Vera` and the `Nana`-placeholder nickname box with `Vee`, then click `Add & Create Invite`. The status `Added Verify Vera! Their personal link is ready.` appears and the heading reads `(9)`. The row's `code.rr-link-preview` matches `http://127.0.0.1:<submitPort>/submit?invite=[A-Za-z0-9_-]{43}`. `invites.json` in the data dir holds that token, and `GET <submit>/api/submit/<token>/session` returns 200 with `member.name = Verify Vera`.
- **Copy message.** In that row, click `/Copy Text Message/`. The status `Text message copied! 📋` appears, and `navigator.clipboard.readText()` returns exactly `Hey Verify Vera! Tap your personal link to drop 2026 photos & make your toy avatar for Rewind Rumble: <link>`.
- **Rotate.** Click `/Rotate Token/`, then `Yes, new link`. The status `New link made for Verify Vera. Send it to them!` appears and the link's token changes. The old token's session returns 404 and the new one returns 200.
- **Tunnel base.** Fill `Tunnel base URL` with `rr-verify-example.trycloudflare.com/` and click `Save URL`. The status `Tunnel URL saved — invite links now use HTTPS.` appears, along with the badge `Links use: 🔒 HTTPS tunnel — https://rr-verify-example.trycloudflare.com`. The link becomes `https://rr-verify-example.trycloudflare.com/submit?invite=<token>`, and `settings.json` holds `tunnelSubmitBaseUrl`. Clear the field and save. The status `Tunnel cleared — invite links use your LAN address.` appears and the link returns to the submit port.
- **Remove.** Click `/Remove/`, then `Yes, remove`. The status `Verify Vera removed.` appears, the heading is back to `(8)`, and the token's session returns 404.
- **Proof.** Run `rr-verify drive gm-invites`. That produces `artifacts/<runId>/gm-invites/proof.json`, `02-demo-loaded.png`, `03-member-added.png` and `.aria.yml` (the roster region), plus `04-token-rotated`, `05-tunnel-links` and `06-member-removed`.

## Gotchas

- The `Load Demo Family` success text says "existing roster is never overwritten". In practice the server returns 409 for any non-empty workspace, so the button only works on an empty roster.
- The nickname input's label includes "(optional, used in their welcome)". Target it by placeholder `Nana`, or by `getByLabel(/Nickname/)`.
- `Copy Link` falls back to `execCommand('copy')` on plain-http LAN origins. `127.0.0.1` is a secure context, so headless uses the async clipboard. Grant the permission, or the copy reports `Couldn't copy`.
- `Open ↗` opens the link in a new tab (`target=_blank`). Follow the href instead of the popup.
- Links use the run's submit port only because `launch` unsets `RR_LAN_SUBMIT_BASE_URL`. If that variable is set in your shell, the links point elsewhere.
- Rotating also clears `revoked`. There is no separate "revoke" button. `Remove` is the way to kill a link for good.
