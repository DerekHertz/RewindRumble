/** /gm/studio — the Game Master's localhost-only management deck. */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArcadeButton, MuteToggle, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { GmStudioOverview, RoomCodeInfo, SpiceLevel } from "@rewind-rumble/protocol";
import { friendlyError } from "../api/client";
import { BackendGate, useApi } from "../api/ApiProvider";
import { BingoTab } from "../components/gm/BingoTab";
import { ChatStatsPanel } from "../components/gm/ChatStatsPanel";
import { FormsCsvWorkbench } from "../components/gm/FormsCsvWorkbench";
import { createGmFeudApi } from "../components/gm/gmFeudApi";
import { ModerationPanel } from "../components/gm/ModerationPanel";
import { RosterPanel } from "../components/gm/RosterPanel";
import { createRoomCodeApi } from "../components/gm/JoinCodePanel";
import { liveQuickTunnelUrl, PublicLinkPill, useRoomCodeInfo } from "../components/gm/PublicLinkPill";
import { SpiceToggle } from "../components/gm/SpiceToggle";
import { SurveyPanel } from "../components/gm/SurveyPanel";
import "./GmStudio.css";

export type Tab = "roster" | "moderation" | "chat" | "survey" | "forms" | "bingo";

/** Tabs holding unsaved work (a moderated CSV, Bingo card drafts): hidden, never unmounted, once opened. */
export const KEEP_MOUNTED: readonly Tab[] = ["forms", "bingo"];

/**
 * The live Quick Tunnel URL handed to the roster's invite links. Demo Mode is isolated from the host's live
 * tunnel (`null` = no live tunnel), so demo tokens never land in a live tunnel link. `undefined` = no poll yet.
 */
export function rosterLiveQuickTunnelUrl(apiKind: string, info: RoomCodeInfo | null): string | null | undefined {
  if (apiKind === "demo") return null;
  return info ? liveQuickTunnelUrl(info.tunnel) : undefined;
}

export function keepOpened(opened: ReadonlySet<Tab>, id: Tab): ReadonlySet<Tab> {
  return opened.has(id) ? opened : new Set([...opened, id]);
}

/** Renders a kept tab from its first visit on, hiding (not unmounting) it while another tab is active. */
export function KeptTab({ id, tab, opened, children }: { id: Tab; tab: Tab; opened: ReadonlySet<Tab>; children: ReactNode }) {
  if (tab !== id && !opened.has(id)) return null;
  return (
    <div hidden={tab !== id} data-kept-tab={id}>
      {children}
    </div>
  );
}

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
  // Bingo and the Google Forms workbench keep unsaved drafts in their own state, so once opened
  // they stay mounted (hidden) across tab switches.
  const [opened, setOpened] = useState<ReadonlySet<Tab>>(() => new Set());
  const { play } = useArcadeSfx();
  const feudApi = useMemo(() => createGmFeudApi(), []);
  const [spice, setSpice] = useState<SpiceLevel | null>(null);
  const unavailable = api.kind === "demo" ? DEMO_ONLY : null;
  // One live poll of /api/gm/room-code feeds the public-link pill and (DER-71) the invite links.
  const [roomCodeApi] = useState(() => createRoomCodeApi());
  // Demo Mode never polls the live server: demo tokens must never be embedded in a live tunnel URL.
  const { info: roomCodeInfo } = useRoomCodeInfo(roomCodeApi, undefined, api.kind !== "demo");

  const refresh = useCallback(async (): Promise<GmStudioOverview | undefined> => {
    try {
      const ov = await api.gm.getOverview();
      setOverview(ov);
      setError(null);
      return ov;
    } catch (e) {
      setError(friendlyError(e));
      return undefined;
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
          <PublicLinkPill tunnel={api.kind === "demo" ? null : roomCodeInfo?.tunnel} />
          <ToyBadge variant="sky">👪 {overview.members.length} players</ToyBadge>
          <ToyBadge variant={pending ? "sunbeam" : "mint"}>📥 {pending} to review</ToyBadge>
          <ToyBadge variant={overview.blindBoxMode ? "lavender" : "neutral"}>🙈 Blind Box {overview.blindBoxMode ? "ON" : "off"}</ToyBadge>
          <MuteToggle className="rr-mute-compact" />
        </div>
        <SpiceToggle
          feudApi={feudApi}
          unavailable={unavailable}
          onSpice={setSpice}
          overview={overview}
          loadPreset={(preset) => api.gm.loadSurveyPreset(preset)}
          onOverview={setOverview}
          onDeckSwapped={() => void refresh()}
        />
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
            if (KEEP_MOUNTED.includes(id)) setOpened((o) => keepOpened(o, id));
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

      {tab === "roster" ? (
        <RosterPanel {...panelProps} liveQuickTunnelUrl={rosterLiveQuickTunnelUrl(api.kind, roomCodeInfo)} />
      ) : null}
      {tab === "moderation" ? <ModerationPanel {...panelProps} /> : null}
      {tab === "chat" ? <ChatStatsPanel {...panelProps} /> : null}
      {tab === "survey" ? <SurveyPanel {...panelProps} spice={spice} /> : null}
      <KeptTab id="forms" tab={tab} opened={opened}>
        <FormsCsvWorkbench
          feudApi={feudApi}
          members={overview.members}
          spice={spice}
          unavailable={unavailable}
          onImported={() => void refresh()}
        />
      </KeptTab>
      <KeptTab id="bingo" tab={tab} opened={opened}>
        <BingoTab {...panelProps} />
      </KeptTab>
    </main>
  );
}
