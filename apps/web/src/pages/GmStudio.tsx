/** /gm/studio — the Game Master's localhost-only management deck. */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArcadeButton, ArcadeInput, MuteToggle, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { GmStudioOverview, RoomCodeInfo, SpiceLevel } from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../api/client";
import { BackendGate, useApi } from "../api/ApiProvider";
import { BingoTab } from "../components/gm/BingoTab";
import { ChatStatsPanel } from "../components/gm/ChatStatsPanel";
import { FormsCsvWorkbench } from "../components/gm/FormsCsvWorkbench";
import { createGmFeudApi } from "../components/gm/gmFeudApi";
import { ShowPanel } from "../components/gm/ShowPanel";
import { ModerationPanel } from "../components/gm/ModerationPanel";
import { RosterPanel, type GmPanelProps } from "../components/gm/RosterPanel";
import { createRoomCodeApi } from "../components/gm/JoinCodePanel";
import { liveQuickTunnelUrl, PublicLinkPill, useRoomCodeInfo } from "../components/gm/PublicLinkPill";
import { SpiceToggle } from "../components/gm/SpiceToggle";
import { SurveyPanel } from "../components/gm/SurveyPanel";
import "./GmStudio.css";

export type Tab = "show" | "roster" | "moderation" | "chat" | "survey" | "forms" | "bingo";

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

/** DER-180: the longest event title `POST /api/gm/settings` accepts (characters, after trimming). */
export const MAX_EVENT_TITLE_CHARS = 120;

/** Rust's `char::is_control`: C0, DEL and C1. */
const isControl = (ch: string) => {
  const c = ch.codePointAt(0) ?? 0;
  return c < 0x20 || (c >= 0x7f && c <= 0x9f);
};

/** What is wrong with a typed event title (the server's own rule: 1–120 characters, no control characters), or `null`. */
export function eventTitleProblem(raw: string): string | null {
  const title = raw.trim();
  if (!title) return "Give the party a title.";
  if ([...title].length > MAX_EVENT_TITLE_CHARS) return `Keep it to ${MAX_EVENT_TITLE_CHARS} characters.`;
  if ([...title].some(isControl)) return "Use plain text (no line breaks or control characters).";
  return null;
}

/**
 * DER-180: saves the event title through the existing settings endpoint (in Demo Mode, the demo store's own
 * copy, so the hiring-manager demo edits its title the same way). The overview it returns is the new truth.
 */
export async function saveEventTitle(api: Pick<ApiClient, "gm">, raw: string): Promise<{ ok: true; overview: GmStudioOverview } | { ok: false; error: string }> {
  const problem = eventTitleProblem(raw);
  if (problem) return { ok: false, error: problem };
  try {
    return { ok: true, overview: await api.gm.updateSettings({ eventTitle: raw.trim() }) };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** A started title save: the edit session it belongs to and its place among saves. */
export type TitleSaveTicket = { edit: number; save: number };

/**
 * DER-180 review: which parts of a finished title save still apply. A save that a later save overtook never
 * updates the title shown (`apply`), and one whose edit session ended (Cancel/Escape, Edit again, more typing)
 * never closes the editor or shows its error there (`close`). So Escape after save A, then a new title B, is
 * never overwritten or closed by A landing late.
 */
export function createTitleSaves() {
  let edit = 0;
  let save = 0;
  return {
    /** A new edit session (Edit, Cancel/Escape, a keystroke): in-flight saves no longer speak for it. */
    newEdit(): void {
      edit += 1;
    },
    start(): TitleSaveTicket {
      edit += 1;
      save += 1;
      return { edit, save };
    },
    settle(t: TitleSaveTicket): { apply: boolean; close: boolean } {
      return { apply: t.save === save, close: t.edit === edit };
    },
  };
}

/** DER-180: the GM Studio header's title with an Edit button; Save / Cancel while editing, and why a save failed. */
export function EventTitleEditor({
  title,
  onSave,
  initialEditing = false,
}: {
  title: string;
  /** `apply` updates the page's title; the editor runs it only if no later save started ([`createTitleSaves`]). */
  onSave: (raw: string) => Promise<{ ok: true; apply?: () => void } | { ok: false; error: string }>;
  initialEditing?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(initialEditing ? title : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saves] = useState(() => createTitleSaves());
  if (draft === null) {
    return (
      <div className="rr-row rr-wrap" style={{ alignItems: "center" }}>
        <h1 className="rr-h1" style={{ margin: 0 }} data-testid="gm-event-title">
          🎛️ {title}
        </h1>
        <button type="button" className="rr-link-button" data-testid="gm-event-title-edit" onClick={() => {
            saves.newEdit();
            setDraft(title);
            setError(null);
          }}>
          ✏️ Edit title
        </button>
      </div>
    );
  }
  const cancel = () => {
    saves.newEdit();
    setBusy(false);
    setDraft(null);
    setError(null);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ticket = saves.start();
    setBusy(true);
    setError(null);
    void onSave(draft).then((r) => {
      const { apply, close } = saves.settle(ticket);
      if (apply) {
        setBusy(false);
        if (r.ok) r.apply?.();
      }
      if (!close) return;
      if (r.ok) setDraft(null);
      else setError(r.error);
    });
  };
  return (
    <form className="rr-row rr-wrap" aria-label="Event title" data-testid="gm-event-title-form" onSubmit={submit}>
      <ArcadeInput
        aria-label="Event title"
        data-testid="gm-event-title-input"
        value={draft}
        autoFocus
        onChange={(e) => {
          saves.newEdit();
          setDraft(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancel();
        }}
      />
      <ArcadeButton size="sm" variant="mint" type="submit" data-testid="gm-event-title-save" disabled={busy || !!eventTitleProblem(draft)}>
        {busy ? "Saving…" : "Save"}
      </ArcadeButton>
      <ArcadeButton size="sm" variant="neutral" type="button" data-testid="gm-event-title-cancel" disabled={busy} onClick={cancel}>
        Cancel
      </ArcadeButton>
      {error ? (
        <p className="rr-hint" role="alert" data-testid="gm-event-title-error">
          Couldn't save the title: {error}
        </p>
      ) : null}
    </form>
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
  const panelProps: GmPanelProps = {
    api, overview, refresh,
    setOverview: (next) => setOverview((prev) => typeof next === "function" ? (prev && next(prev)) : next),
  };

  return (
    <main className="rr-page rr-wide">
      <header className="rr-gm-header">
        <div>
          <p className="rr-eyebrow">
            <Link to="/">Rewind Rumble</Link> · GM Studio
          </p>
          <EventTitleEditor
            title={overview.eventTitle}
            onSave={async (raw) => {
              const r = await saveEventTitle(api, raw);
              return r.ok ? { ok: true, apply: () => setOverview(r.overview) } : r;
            }}
          />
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
            ["show", "🎬 Show Lineup"],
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
      {tab === "show" ? <ShowPanel {...panelProps} /> : null}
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
