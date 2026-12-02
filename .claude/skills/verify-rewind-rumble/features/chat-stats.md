# Offline group chat stats parser

In GM Studio, the GM drops in a family group-chat export: WhatsApp `.txt`, iMessage CSV, Discord JSON, or a generic CSV. The Rust server parses it entirely in memory and renders a "Chat Wrapped" preview: totals, busiest day, a chattiest-members leaderboard, top emojis, night owls and over/under trivia ideas. Only the aggregate summary is saved. The raw chat log never touches disk and is never sent anywhere.

## Sub-features

- `chat-banner` shows the `🔒 100% Local & Offline — Parsed in Rust on your machine.` status.
- `chat-format` uses the radiogroup `Chat format`: `WhatsApp (.txt)`, `iMessage (CSV)`, `Discord (JSON)` and `Other (CSV)`.
- `chat-year` uses the `Only count messages from year` box to drop messages from other years.
- `chat-upload` takes a file through `Choose File` or drag-and-drop onto the drop zone.
- `chat-wrapped` renders the region `Wrapped stats preview`: Messages, Words, Photos & media, Busiest day, leaderboard, emojis and night owls.
- `chat-private` keeps only `chat-stats.json`. No raw lines are stored anywhere in the data dir.
- `chat-bad-file` shows `Couldn't read that chat` for an unparseable export and keeps the previous stats.

## How to get to it (user POV)

- Open `<gm>/gm/studio`. In the navigation `GM Studio sections`, click `📊 Chat Stats`.
- The `🧪 Try a made-up sample chat` link exists only in Demo Mode.

## Driving it with rr-verify

Preconditions:

- `rr-verify doctor` reports `DOCTOR OK`. Any roster state works.
- The journey generates a fictional WhatsApp export (`fixture-whatsapp.txt`) with these lines:
  - 12 lines from `Nana` on 3/14/26, the first containing `RRVERIFY-PRIVATE-LINE`.
  - 6 from `Pops`.
  - 2 from `Zoe`: one at 2:15 AM and one `<Media omitted>`.
  - 4 lines from 2025.

- **Open tab.** Click `📊 Chat Stats`. The status `100% Local & Offline` appears, and there is no `Try a made-up sample chat` button.
- **Configure.** Click radio `WhatsApp (.txt)` and fill `/Only count messages from year/` with `2026`.
- **Upload.** Click `Choose File` and answer the file chooser with `family-chat.txt`. The region `Wrapped stats preview` appears with `🏅 Chattiest family members`. It reads `💬 20 Messages`, `📸 1 Photos & media`, `Busiest day 2026-03-14`, and `1 Nana 12`.
- **Side effects.** `chat-stats.json` holds `sourceFormat: whatsapp`, `yearFilter: 2026`, `totalMessages: 20`, `totalMediaMentions: 1`, `participants[0] = Nana/12`, Zoe with `nightOwlMessages ≥ 1`, and `topEmojis[0] = 😂`.
- **Privacy.** Scan every file under the data dir: none contains `RRVERIFY-PRIVATE-LINE`, and `tmp/` is empty.
- **Bad file.** Click radio `Discord (JSON)` and upload `broken.json` containing `this is not json`. The status `Couldn't read that chat` appears and `chat-stats.json` is byte-identical to before.
- **Proof.** Run `rr-verify drive chat-stats`. That produces `proof.json`, `02-wrapped-preview.png` and `.aria.yml` (the preview region), `chat-stats.json`, and `fixture-whatsapp.txt`.

## Gotchas

- The upload goes to `POST /api/gm/chat-stats/parse`, which is GM-only. It returns 404 on the submit port and 403 through a tunnel.
- The file input's `accept` follows the selected format. Pick the format before choosing the file, or the OS dialog filters the file out. Playwright's chooser ignores `accept`, but a human's does not.
- WhatsApp parsing accepts iOS `[M/D/YY, h:mm:ss AM] Name: msg` and Android `M/D/YY, HH:mm - Name: msg`. System lines such as "created group" are excluded from counts.
- An empty year box means all years, and `yearFilter` is then `null`.
- Each new upload replaces `chat-stats.json`. There is no history.
- The upload limit is 50 MB (`max_chat_bytes`). Larger exports get `413 That file is too big`.
