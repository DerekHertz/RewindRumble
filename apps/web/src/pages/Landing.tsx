/** `/` — local landing hub for the host computer. */
import { Link } from "react-router-dom";
import { ToyBadge, ToyCard } from "@rewind-rumble/design-system";

export default function Landing() {
  return (
    <main className="rr-page rr-narrow">
      <header className="rr-hero">
        <div className="rr-hero-toys" aria-hidden>
          🧸🎮🎉
        </div>
        <h1 className="rr-h1">Rewind Rumble</h1>
        <p className="rr-muted" style={{ fontSize: 18 }}>
          The family's 2026 Wrapped party game. Start here on the host computer.
        </p>
      </header>

      <div className="rr-stack-lg">
        <section className="rr-hub-live" aria-label="Party night">
          <Link to="/tv" className="rr-hub-link">
            <ToyCard padding="lg" className="rr-hub-card" accent="lavender">
              <span className="rr-hub-emoji" aria-hidden>
                📺
              </span>
              <span>
                <strong className="rr-h3">TV Lobby</strong>
                <span className="rr-hint">Open on the big screen: the 3D lobby island + the join QR.</span>
              </span>
            </ToyCard>
          </Link>
          <Link to="/play" className="rr-hub-link">
            <ToyCard padding="lg" className="rr-hub-card" accent="sunbeam">
              <span className="rr-hub-emoji" aria-hidden>
                🕹️
              </span>
              <span>
                <strong className="rr-h3">Phone Controller</strong>
                <span className="rr-hint">What phones get when they scan the QR — tap your face and drop in.</span>
              </span>
            </ToyCard>
          </Link>
          {/* DER-86: a full page load, so an unpaired Wi-Fi device gets the server's pair page. */}
          <Link to="/gm" reloadDocument className="rr-hub-link">
            <ToyCard padding="lg" className="rr-hub-card" accent="coral">
              <span className="rr-hub-emoji" aria-hidden>
                🎚️
              </span>
              <span>
                <strong className="rr-h3">GM Live Remote</strong>
                <span className="rr-hint">Snap the QR, start the show, soundboard, kick & add guests.</span>
              </span>
            </ToyCard>
          </Link>
        </section>

        <Link to="/gm/studio" reloadDocument className="rr-hub-link">
          <ToyCard padding="lg" className="rr-hub-card" accent="coral">
            <span className="rr-hub-emoji" aria-hidden>
              🎛️
            </span>
            <span>
              <strong className="rr-h3">GM Studio</strong>
              <span className="rr-hint">Roster & invite links, moderation queue, chat stats importer.</span>
            </span>
          </ToyCard>
        </Link>

        <Link to="/submit?demo=1" className="rr-hub-link">
          <ToyCard padding="lg" className="rr-hub-card" accent="sky">
            <span className="rr-hub-emoji" aria-hidden>
              📱
            </span>
            <span>
              <strong className="rr-h3">Preview the family submit page</strong>
              <span className="rr-hint">Opens a practice copy with the demo family — nothing is uploaded.</span>
            </span>
          </ToyCard>
        </Link>

        <Link to="/gm/studio?demo=1" className="rr-hub-link">
          <ToyCard padding="md" className="rr-hub-card" accent="mint">
            <span className="rr-hub-emoji" aria-hidden>
              🧪
            </span>
            <span>
              <strong className="rr-h3">GM Studio in Demo Mode</strong>
              <span className="rr-hint">Try everything offline before the Rust server is running.</span>
            </span>
          </ToyCard>
        </Link>

        <Link to="/3d-kit" className="rr-hub-link">
          <ToyCard padding="md" className="rr-hub-card" accent="lavender">
            <span className="rr-hub-emoji" aria-hidden>
              🧸
            </span>
            <span>
              <strong className="rr-h3">3D Visual Kit</strong>
              <span className="rr-hint">The lobby diorama, the snap-flat QR slab and the selfie-ready chibi studio.</span>
            </span>
          </ToyCard>
        </Link>

        <ToyCard padding="md" className="rr-security">
          <div className="rr-row rr-wrap">
            <ToyBadge variant="mint">🛡️ Security</ToyBadge>
            <strong>Only the family submit page is ever public.</strong>
          </div>
          <ul className="rr-plain-list">
            <li>
              <strong>Port 3001</strong> (this computer / home Wi-Fi): GM Studio, moderation, previews, and the live
              party (<code>/tv</code>, <code>/play</code>, <code>/gm</code>).
            </li>
            <li>
              <strong>Port 3002</strong> (the only port behind the HTTPS tunnel): just <code>/submit</code> — each person's
              private link can only add or remove <em>their own</em> drops. GM endpoints aren't even mounted there.
            </li>
          </ul>
        </ToyCard>
      </div>
    </main>
  );
}
