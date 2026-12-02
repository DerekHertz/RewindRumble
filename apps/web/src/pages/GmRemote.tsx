/**
 * `/gm` — the Game Master's live remote on `/ws/gm`: snap/release the 3D QR, start the show, pause,
 * mute the TV, unstick everyone, fire the 6-pad comedy soundboard and manage the live roster.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { RoomServerMessage, SoundboardClipId } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput, StickerAvatar, type ArcadeVariant } from "@rewind-rumble/design-system";
import { PHASE_LABELS } from "../lib/lobbyMath";
import { useGmChannel } from "../lib/roomSocket";

const PADS: { clip: SoundboardClipId; label: string; variant: ArcadeVariant }[] = [
  { clip: "toot", label: "💨 Toot", variant: "mint" },
  { clip: "mega-rip", label: "💥 Mega Rip", variant: "tangerine" },
  { clip: "rimshot", label: "🥁 Rimshot", variant: "sunbeam" },
  { clip: "airhorn", label: "📯 Airhorn", variant: "coral" },
  { clip: "dramatic", label: "🚨 Dramatic", variant: "berry" },
  { clip: "applause", label: "👏 Applause", variant: "sky" },
];

export default function GmRemote() {
  const [notice, setNotice] = useState<string | null>(null);
  const [guestName, setGuestName] = useState("");
  const [lastPad, setLastPad] = useState<SoundboardClipId | null>(null);

  const onMessage = useCallback((msg: RoomServerMessage) => {
    if (msg.type === "error") setNotice(`😬 ${msg.message}`);
  }, []);
  const { status, snapshot: room, error, send } = useGmChannel({ onMessage });

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    document.title = "Rewind Rumble — GM Remote";
  }, []);

  if (!room) {
    return (
      <main className="rr-gm-remote rr-page rr-narrow" data-testid="gm-remote">
        <h1 className="rr-h2">GM LIVE REMOTE</h1>
        <p className="rr-muted">{error ?? "Connecting to the live room…"}</p>
      </main>
    );
  }

  const online = room.players.filter((p) => p.connected).length;
  const seats = room.rosterChoices.length + room.players.filter((p) => p.isGuest).length;
  const inLobby = room.phase === "lobby";
  const guests = room.players.filter((p) => p.isGuest);
  const seatOf = (id: string) => room.players.find((p) => p.memberId === id);

  const addGuest = () => {
    const name = guestName.trim();
    if (!name) return;
    send({ type: "add-guest", name });
    setGuestName("");
  };

  return (
    <main className="rr-gm-remote rr-page rr-wide" data-testid="gm-remote" data-socket={status}>
      <header className="rr-gm-top">
        <h1 className="rr-gm-title">GM LIVE REMOTE</h1>
        <span className="rr-gm-pill" data-testid="gm-phase">
          {PHASE_LABELS[room.phase]}
          {room.paused ? " · ⏸ paused" : ""}
        </span>
        <span className="rr-gm-pill" data-testid="gm-online">
          {online} / {seats} online
        </span>
        <span className={`rr-live-badge${status === "live" ? "" : " is-off"}`}>{status === "live" ? "● Live" : "○ Reconnecting"}</span>
        <div className="rr-gm-top-actions">
          <ArcadeButton size="sm" variant={room.tvMuted ? "neutral" : "mint"} aria-pressed={!room.tvMuted} onClick={() => send({ type: "set-tv-muted", muted: !room.tvMuted })}>
            {room.tvMuted ? "🔇 TV Sound MUTED" : "🔊 TV Sound ON"}
          </ArcadeButton>
          <ArcadeButton size="sm" variant="lavender" onClick={() => send({ type: "unstick-all" })}>
            🌀 Unstick All
          </ArcadeButton>
          <Link to="/gm/studio" className="rr-gm-studio-link">
            GM Studio →
          </Link>
        </div>
      </header>

      <section className="rr-gm-hero" aria-label="Show controls">
        <ArcadeButton size="xl" variant={room.qrSnapped ? "sky" : "sunbeam"} onClick={() => send({ type: "set-qr-snapped", snapped: !room.qrSnapped })}>
          {room.qrSnapped ? "🌍 RELEASE 3D QR" : "📸 SNAP QR FLAT"}
        </ArcadeButton>
        <ArcadeButton size="xl" variant={inLobby ? "coral" : "neutral"} onClick={() => send({ type: "set-phase", phase: inLobby ? "act-1-receipts" : "lobby" })}>
          {inLobby ? "🚀 START SHOW →" : "← BACK TO LOBBY"}
        </ArcadeButton>
        <ArcadeButton size="xl" variant={room.paused ? "mint" : "neutral"} onClick={() => send({ type: "set-paused", paused: !room.paused })}>
          {room.paused ? "▶️ RESUME" : "⏸ PAUSE"}
        </ArcadeButton>
      </section>

      <div className="rr-gm-grid">
        <section className="rr-gm-panel" aria-label="Soundboard">
          <h2 className="rr-h3">Comedy Soundboard</h2>
          <p className="rr-hint">Plays on the TV{room.tvMuted ? " (TV is muted right now)" : ""}.</p>
          <div className="rr-soundboard">
            {PADS.map((p) => (
              <ArcadeButton
                key={p.clip}
                size="lg"
                variant={p.variant}
                selected={lastPad === p.clip}
                onClick={() => {
                  setLastPad(p.clip);
                  send({ type: "play-sfx", clip: p.clip });
                }}
              >
                {p.label}
              </ArcadeButton>
            ))}
          </div>
        </section>

        <section className="rr-gm-panel" aria-label="Live roster">
          <h2 className="rr-h3">Live Roster</h2>
          <ul className="rr-gm-roster" aria-label="Players">
            {room.rosterChoices.map((c) => {
              const seated = seatOf(c.memberId);
              return (
                <li key={c.memberId} className={`rr-gm-row ${c.connected ? "is-online" : "is-waiting"}`} data-member={c.memberId} data-online={String(c.connected)}>
                  <StickerAvatar name={c.name} imageUrl={c.avatar.selfieUrl} color={c.avatar.bodyColor} hat={c.avatar.hat} size={40} />
                  <span className="rr-gm-row-name">{c.name}</span>
                  <span className="rr-gm-status">{c.connected ? "● online" : "○ waiting"}</span>
                  {seated && (
                    <button type="button" className="rr-gm-kick" aria-label={`Kick ${c.name}`} onClick={() => send({ type: "kick-player", memberId: c.memberId })}>
                      Kick
                    </button>
                  )}
                </li>
              );
            })}
            {guests.map((g) => (
              <li key={g.memberId} className={`rr-gm-row is-guest ${g.connected ? "is-online" : "is-waiting"}`} data-member={g.memberId} data-online={String(g.connected)}>
                <StickerAvatar name={g.name} color={g.avatar.bodyColor} hat={g.avatar.hat} size={40} />
                <span className="rr-gm-row-name">
                  {g.name} <em>(guest)</em>
                </span>
                <span className="rr-gm-status">{g.connected ? "● online" : "○ on TV only"}</span>
                <button type="button" className="rr-gm-kick" aria-label={`Kick ${g.name}`} onClick={() => send({ type: "kick-player", memberId: g.memberId })}>
                  Kick
                </button>
              </li>
            ))}
            {room.rosterChoices.length === 0 && guests.length === 0 && <li className="rr-hint">Nobody yet — add family in GM Studio or add a guest.</li>}
          </ul>
          <form
            className="rr-gm-add-guest"
            onSubmit={(e) => {
              e.preventDefault();
              addGuest();
            }}
          >
            <ArcadeInput label="Guest name" value={guestName} maxLength={24} placeholder="e.g. Neighbor Dee" onChange={(e) => setGuestName(e.target.value)} />
            <ArcadeButton type="submit" size="md" variant="peach" disabled={!guestName.trim()}>
              + Add Guest
            </ArcadeButton>
          </form>
        </section>
      </div>

      {notice && (
        <div className="rr-gm-notice" role="status">
          {notice}
        </div>
      )}
    </main>
  );
}
