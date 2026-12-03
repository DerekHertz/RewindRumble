/** /gm/studio — the Game Master's localhost-only management deck. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArcadeButton, MuteToggle, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { GmStudioOverview, SpiceLevel } from "@rewind-rumble/protocol";
import { friendlyError } from "../api/client";
import { BackendGate, useApi } from "../api/ApiProvider";
import { BingoTab } from "../components/gm/BingoTab";
import { ChatStatsPanel } from "../components/gm/ChatStatsPanel";
import { FormsCsvWorkbench } from "../components/gm/FormsCsvWorkbench";
import { createGmFeudApi } from "../components/gm/gmFeudApi";
import { ModerationPanel } from "../components/gm/ModerationPanel";
import { RosterPanel } from "../components/gm/RosterPanel";
import { SpiceToggle } from "../components/gm/SpiceToggle";
import { SurveyPanel } from "../components/gm/SurveyPanel";
import "./GmStudio.css";

type Tab = "roster" | "moderation" | "chat" | "survey" | "forms" | "bingo";

const DEMO_ONLY = "Demo Mode has no host server: start rewind-rumble-server to switch spice or import a Google Forms CSV.";

export default function GmStudioPage() {
  return (
    <BackendGate audience="gm">
      <GmStudio />
    </BackendGate>
  );
}

function GmStudio() {
  const api = useApi();
  const [overview, setOverview] = useState<GmStudioOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("roster");
  // Bingo keeps unsaved card drafts in its own state, so once opened it stays mounted (hidden) across tab switches.
  const [bingoOpened, setBingoOpened] = useState(false);
  const { play } = useArcadeSfx();
  const feudApi = useMemo(() => createGmFeudApi(), []);
  const [spice, setSpice] = useState<SpiceLevel | null>(null);
  const unavailable = api.kind === "demo" ? DEMO_ONLY : null;

  const refresh = useCallback(async () => {
    try {
      setOverview(await api.gm.getOverview());
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!overview) {
    return (
      <div className="rr-center-screen">
        {error ? (
          <ToyCard padding="lg" style={{ maxWidth: 480, textAlign: "center" }}>
            <h1 className="rr-h2">GM Studio couldn't load</h1>
            <p className="rr-muted">{error}</p>
            <p className="rr-hint">
              GM Studio only works on the host computer (localhost / LAN port 3001) — never through the public tunnel.
            </p>
            <ArcadeButton variant="sky" onClick={() => void refresh()}>
              Try again
            </ArcadeButton>
          </ToyCard>
        ) : (
          <>
            <div className="rr-spinner" aria-hidden />
            <p className="rr-muted">Loading GM Studio…</p>
          </>
        )}
      </div>
    );
  }

  const pending = overview.media.filter((m) => m.status === "pending").length + overview.prompts.filter((p) => p.status === "pending").length;
  const panelProps = { api, overview, setOverview, refresh };

  return (
    <main className="rr-page rr-wide">
      <header className="rr-gm-header">
        <div>
          <p className="rr-eyebrow">
            <Link to="/">Rewind Rumble</Link> · GM Studio
          </p>
          <h1 className="rr-h1" style={{ margin: 0 }}>
            🎛️ {overview.eventTitle}
          </h1>
        </div>
        <div className="rr-row rr-wrap">
          <ToyBadge variant="neutral">🔐 Localhost only</ToyBadge>
          <ToyBadge variant="sky">👪 {overview.members.length} players</ToyBadge>
          <ToyBadge variant={pending ? "sunbeam" : "mint"}>📥 {pending} to review</ToyBadge>
          <ToyBadge variant={overview.blindBoxMode ? "lavender" : "neutral"}>🙈 Blind Box {overview.blindBoxMode ? "ON" : "off"}</ToyBadge>
          <MuteToggle className="rr-mute-compact" />
        </div>
        <SpiceToggle feudApi={feudApi} unavailable={unavailable} onSpice={setSpice} />
      </header>

      <nav className="rr-gm-tabs" aria-label="GM Studio sections">
        {(
          [
            ["roster", "👪 Roster & Invites"],
            ["moderation", `🗂️ Moderation${pending ? ` (${pending})` : ""}`],
            ["chat", "📊 Chat Stats"],
            ["survey", "🔥 Survey"],
            ["forms", "📋 Google Forms"],
            ["bingo", "🎯 2026 Bingo"],
          ] as Array<[Tab, string]>
        ).map(([id, label]) => (
          <button key={id} type="button" className="rr-tab" data-active={tab === id} aria-current={tab === id ? "page" : undefined} onClick={() => {
            if (id !== tab) play("click");
            if (id === "bingo") setBingoOpened(true);
            setTab(id);
          }}>
            {label}
          </button>
        ))}
        <span className="rr-spacer" />
        <button type="button" className="rr-link-button" onClick={() => void refresh()}>
          ↻ Refresh
        </button>
      </nav>

      {error ? <ToastBanner tone="error" title="Couldn't refresh" description={error} /> : null}

      {tab === "roster" ? <RosterPanel {...panelProps} /> : null}
      {tab === "moderation" ? <ModerationPanel {...panelProps} /> : null}
      {tab === "chat" ? <ChatStatsPanel {...panelProps} /> : null}
      {tab === "survey" ? <SurveyPanel {...panelProps} spice={spice} /> : null}
      {tab === "forms" ? (
        <FormsCsvWorkbench
          feudApi={feudApi}
          members={overview.members}
          spice={spice}
          unavailable={unavailable}
          onImported={() => void refresh()}
        />
      ) : null}
      {bingoOpened || tab === "bingo" ? (
        <div hidden={tab !== "bingo"}>
          <BingoTab {...panelProps} />
        </div>
      ) : null}
    </main>
  );
}
