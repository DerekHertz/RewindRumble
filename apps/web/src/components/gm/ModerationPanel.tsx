import { useCallback, useMemo, useState } from "react";
import { ArcadeButton, ToastBanner, ToyBadge, ToyCard, useArcadeSfx, type ArcadeVariant } from "@rewind-rumble/design-system";
import type { AssignedAct, ModerateItemRequest, PromptSubmission, SubmissionItem, SubmissionStatus } from "@rewind-rumble/protocol";
import { friendlyError } from "../../api/client";
import { formatBytes, formatTimestamp } from "../../lib/format";
import { FreezeFramePicker } from "./FreezeFramePicker";
import type { GmPanelProps } from "./RosterPanel";
import { FREEZE_CAP, HOT_SEAT_CAP, moderationPlan, RECEIPTS_CAP } from "./moderationPlan";
import { PromptTools } from "./PromptTools";

export { moderationPlan };

function PlayBadge({ label }: { label?: string }) {
  return label ? <ToyBadge variant={label.startsWith("▶") ? "mint" : "neutral"}>{label}</ToyBadge> : null;
}

const ACTS: Record<AssignedAct, string> = {
  unassigned: "📥 Unassigned (Auto)",
  receipts: "🧾 Act 1: Receipts",
  "freeze-frame": "⏸️ Act 2: Freeze Frame",
  "hot-seat": "🔥 Act 4: Hot Seat (Who Wrote That?!)",
  jeopardy: "❓ Act 4: Personal Jeopardy",
  scrapbook: "🖼️ Lobby Scrapbook only",
};
const routes = {
  photo: ["unassigned", "receipts", "jeopardy", "scrapbook"],
  video: ["unassigned", "freeze-frame", "receipts"],
  prompt: ["unassigned", "receipts", "hot-seat", "jeopardy"],
} satisfies Record<string, AssignedAct[]>;

const STATUS_VARIANT: Record<SubmissionStatus, ArcadeVariant> = {
  pending: "sunbeam",
  approved: "mint",
  rejected: "coral",
};

const PROMPT_LABEL: Record<PromptSubmission["category"], string> = {
  quote: "💬 Funny Quote",
  "brag-or-disaster": "🏆 Brag or Disaster",
  "award-nomination": "🎖️ Award Nomination",
  "inside-joke": "🤫 Inside Joke",
};

type StatusFilter = SubmissionStatus | "all";
type ActFilter = AssignedAct | "all";

export function ModerationPanel({ api, overview, setOverview }: GmPanelProps) {
  const { play } = useArcadeSfx();
  const [tab, setTab] = useState<"media" | "prompts">("media");
  const [status, setStatus] = useState<StatusFilter>("pending");
  const [act, setAct] = useState<ActFilter>("all");
  const [category, setCategory] = useState("all");
  const [peeked, setPeeked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const blind = overview.blindBoxMode;

  const toggleBlind = async () => {
    try {
      const { blindBoxMode } = await api.gm.updateSettings({ blindBoxMode: !blind });
      setOverview((prev) => ({ ...prev, blindBoxMode }));
      setPeeked(new Set());
      play("toot");
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const matches = useCallback(
    (x: { status: SubmissionStatus; assignedAct: AssignedAct }) =>
      (status === "all" || x.status === status) && (act === "all" || x.assignedAct === act),
    [status, act],
  );

  const { receipts, freeze, hot, scrapbook, label } = moderationPlan(overview.media, overview.prompts, overview.members, overview.playableSurveySays);
  const media = useMemo(() => overview.media.filter(matches), [overview.media, matches]);
  const prompts = useMemo(() => overview.prompts.filter((p) => matches(p) && (category === "all" || p.category === category)), [overview.prompts, matches, category]);
  const source = tab === "media" ? overview.media : overview.prompts;
  const count = (s: StatusFilter) => source.filter((x) => s === "all" || x.status === s).length;
  const memberName = (id: string | null | undefined) => overview.members.find((m) => m.id === id)?.name;

  const updateMedia = async (item: SubmissionItem, req: ModerateItemRequest) => {
    setError(null);
    try {
      const updated = await api.gm.moderateMedia(item.id, req);
      setOverview((prev) => ({ ...prev, media: prev.media.map((m) => (m.id === updated.id ? updated : m)) }));
      play(req.status === "approved" ? "success" : "click");
    } catch (e) {
      setError(friendlyError(e));
    }
  };
  const applyPrompt = (updated: PromptSubmission) => {
    setOverview((prev) => ({ ...prev, prompts: prev.prompts.map((p) => p.id === updated.id ? updated : p) }));
  };
  const updatePrompt = async (p: PromptSubmission, req: ModerateItemRequest) => {
    setError(null);
    try {
      const updated = await api.gm.moderatePrompt(p.id, req);
      applyPrompt(updated);
      play(req.status === "approved" ? "success" : "click");
    } catch (e) {
      setError(friendlyError(e));
    }
  };
  const removeMedia = async (item: SubmissionItem) => {
    try {
      await api.gm.deleteMedia(item.id);
      setOverview((prev) => ({ ...prev, media: prev.media.filter((m) => m.id !== item.id) }));
    } catch (e) {
      setError(friendlyError(e));
    }
  };
  const removePrompt = async (p: PromptSubmission) => {
    try {
      await api.gm.deletePrompt(p.id);
      setOverview((prev) => ({ ...prev, prompts: prev.prompts.filter((x) => x.id !== p.id) }));
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const peek = (id: string) =>
    setPeeked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="rr-stack-lg">
      <ToyCard padding="md" className="rr-blind-toggle" data-on={blind}>
        <div>
          <h3 className="rr-h3" style={{ margin: 0 }}>
            🙈 Blind Box Mode {blind ? "is ON" : "is off"}
          </h3>
          <p className="rr-hint" style={{ margin: 0 }}>
            Blurs photos and hides captions & quotes so you stay surprised on game night too. Use “Peek” on a card when you
            must.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={blind}
          aria-label="Blind Box Mode"
          className="rr-switch"
          data-on={blind}
          onClick={toggleBlind}
        >
          <span />
        </button>
      </ToyCard>

      <div className="rr-row rr-wrap">
        <button type="button" className="rr-tab" data-active={tab === "media"} onClick={() => setTab("media")}>
          📸 Photos & Videos ({overview.media.length})
        </button>
        <button type="button" className="rr-tab" data-active={tab === "prompts"} onClick={() => setTab("prompts")}>
          💬 Prompt Answers ({overview.prompts.length})
        </button>
      </div>

      <div className="rr-row rr-wrap">
        <ToyBadge variant="sky">Act 1 Receipts: {receipts.length} / {RECEIPTS_CAP}</ToyBadge>
        <ToyBadge variant="sky">Act 2 Freeze Frame: {freeze.length} / {FREEZE_CAP}</ToyBadge>
        <ToyBadge variant="sky">Act 4 Hot Seat quotes: {hot.length} / {HOT_SEAT_CAP}</ToyBadge>
        <ToyBadge variant="sky">Lobby Scrapbook: {scrapbook.length} photos</ToyBadge>
      </div>
      <div className="rr-filters">
        <div className="rr-chips" role="radiogroup" aria-label="Filter by status">
          {(["pending", "approved", "rejected", "all"] as StatusFilter[]).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={status === s} className="rr-chip" data-selected={status === s} onClick={() => setStatus(s)}>
              {s === "all" ? "All" : s[0].toUpperCase() + s.slice(1)} ({count(s)})
            </button>
          ))}
        </div>
        <label className="rr-label rr-row">
          Act
          <select className="rr-input rr-select" value={act} onChange={(e) => setAct(e.target.value as ActFilter)}>
            <option value="all">All acts</option>
            {Object.entries(ACTS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {tab === "prompts" && <label className="rr-label rr-row">Prompt Category
          <select className="rr-input rr-select" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="all">All categories</option>
            {Object.entries(PROMPT_LABEL).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>}
      </div>

      {error ? <ToastBanner tone="error" title="Couldn't update" description={error} /> : null}

      {tab === "media" ? (
        media.length === 0 ? (
          <p className="rr-muted">Nothing here with these filters. 🎈</p>
        ) : (
          <div className="rr-mod-grid">
            {media.map((item) => (
              <MediaCard
                key={item.id}
                item={item}
                playLabel={label(item)}
                src={api.gm.mediaFileUrl(item)}
                hidden={blind && !peeked.has(item.id)}
                blind={blind}
                onPeek={() => peek(item.id)}
                onUpdate={(req) => updateMedia(item, req)}
                onDelete={() => removeMedia(item)}
              />
            ))}
          </div>
        )
      ) : prompts.length === 0 ? (
        <p className="rr-muted">Nothing here with these filters. 🎈</p>
      ) : (
        <div className="rr-mod-grid">
          {prompts.map((p) => {
            const hidden = blind && !peeked.has(p.id);
            return (
              <ToyCard key={p.id} padding="sm" className="rr-mod-card">
                <div className="rr-row rr-wrap">
                  <ToyBadge variant="neutral">{PROMPT_LABEL[p.category]}</ToyBadge>
                  <PlayBadge label={label(p)} />
                  <ToyBadge variant={STATUS_VARIANT[p.status]}>{p.status}</ToyBadge>
                </div>
                <p className="rr-hint">from {p.memberName}</p>
                <div className="rr-quote" data-hidden={hidden}>
                  {hidden ? "🙈 Hidden in Blind Box Mode" : `“${p.answerText}”`}
                  {!hidden && memberName(p.aboutMemberId) ? <em> — about {memberName(p.aboutMemberId)}</em> : null}
                </div>
                {blind ? (
                  <button type="button" className="rr-link-button" onClick={() => peek(p.id)}>
                    {hidden ? "👀 Peek" : "🙈 Hide again"}
                  </button>
                ) : null}
                {!hidden && <PromptTools api={api} prompt={p} members={overview.members}
                  onSaved={applyPrompt} />}
                <ModerationActions
                  kind="prompt"
                  status={p.status}
                  act={p.assignedAct}
                  onUpdate={(req) => updatePrompt(p, req)}
                  onDelete={() => removePrompt(p)}
                />
              </ToyCard>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ModerationActions({
  kind,
  status,
  act,
  onUpdate,
  onDelete,
}: {
  kind: keyof typeof routes;
  status: SubmissionStatus;
  act: AssignedAct;
  onUpdate: (req: ModerateItemRequest) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="rr-stack">
      <div className="rr-row rr-wrap">
        <ArcadeButton size="sm" variant={status === "approved" ? "mint" : "neutral"} onClick={() => onUpdate({ status: status === "approved" ? "pending" : "approved" })}>
          ✅ {status === "approved" ? "Approved" : "Approve"}
        </ArcadeButton>
        <ArcadeButton size="sm" variant={status === "rejected" ? "coral" : "neutral"} onClick={() => onUpdate({ status: status === "rejected" ? "pending" : "rejected" })}>
          ❌ {status === "rejected" ? "Rejected" : "Reject"}
        </ArcadeButton>
        <select
          className="rr-input rr-select"
          aria-label="Assign act"
          value={act}
          onChange={(e) => onUpdate({ assignedAct: e.target.value as AssignedAct })}
        >
          {routes[kind].map((id) => <option key={id} value={id}>{ACTS[id]}</option>)}
        </select>
      </div>
      {confirm ? (
        <div className="rr-row">
          <ArcadeButton size="sm" variant="coral" onClick={onDelete}>
            Delete forever
          </ArcadeButton>
          <ArcadeButton size="sm" variant="neutral" onClick={() => setConfirm(false)}>
            Cancel
          </ArcadeButton>
        </div>
      ) : (
        <button type="button" className="rr-link-button" onClick={() => setConfirm(true)}>
          🗑️ Delete
        </button>
      )}
    </div>
  );
}

function MediaCard({
  playLabel,
  item,
  src,
  hidden,
  blind,
  onPeek,
  onUpdate,
  onDelete,
}: {
  playLabel?: string;
  item: SubmissionItem;
  src: string;
  hidden: boolean;
  blind: boolean;
  onPeek: () => void;
  onUpdate: (req: ModerateItemRequest) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [freeze, setFreeze] = useState(false);
  const [happenedAt, setHappenedAt] = useState(item.happenedAt ?? "");
  const [caption, setCaption] = useState(item.caption);
  const [trivia, setTrivia] = useState(item.triviaPrompt ?? "");

  return (
    <ToyCard padding="sm" className="rr-mod-card">
      <div className="rr-mod-thumb" data-blurred={hidden}>
        {item.kind === "video" ? <video src={src} muted playsInline preload="metadata" /> : <img src={src} alt="" loading="lazy" />}
        {hidden ? (
          <button type="button" className="rr-blind-overlay" onClick={onPeek}>
            🙈 <span>Peek</span>
          </button>
        ) : null}
      </div>
      <div className="rr-row rr-wrap">
        <ToyBadge variant={item.kind === "video" ? "lavender" : "sky"}>{item.kind === "video" ? "🎬 Video" : "📷 Photo"}</ToyBadge>
        <PlayBadge label={playLabel} />
        <ToyBadge variant={STATUS_VARIANT[item.status]}>{item.status}</ToyBadge>
        {item.assignedAct !== "unassigned" ? (
          <ToyBadge variant="neutral">{ACTS[item.assignedAct]}</ToyBadge>
        ) : null}
        {typeof item.freezeAtSec === "number" ? <ToyBadge variant="lavender">⏸ {formatTimestamp(item.freezeAtSec)}</ToyBadge> : null}
      </div>
      <p className="rr-hint">
        from {item.memberName} · {formatBytes(item.sizeBytes)}
        {item.exifStripped ? " · 📍 location removed" : ""}
      </p>
      {hidden ? (
        <p className="rr-quote" data-hidden>
          🙈 Caption hidden
        </p>
      ) : editing ? (
        <div className="rr-stack">
          <label className="rr-label">
            Caption
            <input className="rr-input" value={caption} onChange={(e) => setCaption(e.target.value)} />
          </label>
          <label className="rr-label">Date in 2026 (optional)
            <input className="rr-input" type="date" min="2026-01-01" max="2026-12-31"
              value={happenedAt} onChange={(e) => setHappenedAt(e.target.value)} />
          </label>
          <label className="rr-label">
            Trivia prompt
            <input className="rr-input" value={trivia} placeholder="Where was this?" onChange={(e) => setTrivia(e.target.value)} />
          </label>
          <div className="rr-row">
            <ArcadeButton
              size="sm"
              variant="mint"
              onClick={async () => {
                await onUpdate({ happenedAt: happenedAt || null, caption, triviaPrompt: trivia });
                setEditing(false);
              }}
            >
              Save
            </ArcadeButton>
            <ArcadeButton size="sm" variant="neutral" onClick={() => setEditing(false)}>
              Cancel
            </ArcadeButton>
          </div>
        </div>
      ) : (
        <>
          {item.happenedAt && <span>📅 {item.happenedAt}</span>}
          <p className="rr-quote">{item.caption || <span className="rr-muted">No caption</span>}</p>
          {item.triviaPrompt ? <p className="rr-hint">🧠 {item.triviaPrompt}</p> : null}
          <div className="rr-row rr-wrap">
            <button
              type="button"
              className="rr-link-button"
              onClick={() => {
                setHappenedAt(item.happenedAt ?? "");
                setCaption(item.caption);
                setTrivia(item.triviaPrompt ?? "");
                setEditing(true);
              }}
            >
              ✏️ Edit caption & trivia
            </button>
            {blind ? (
              <button type="button" className="rr-link-button" onClick={onPeek}>
                🙈 Hide again
              </button>
            ) : null}
          </div>
        </>
      )}
      {item.kind === "video" && !hidden ? (
        <>
          <button type="button" className="rr-link-button" onClick={() => setFreeze((f) => !f)}>
            {freeze ? "Close freeze picker" : "⏸️ Pick Freeze Frame moment"}
          </button>
          {freeze ? (
            <FreezeFramePicker src={src} freezeAtSec={item.freezeAtSec} onSave={(sec) => onUpdate({ freezeAtSec: sec })} />
          ) : null}
        </>
      ) : null}
      <ModerationActions kind={item.kind} status={item.status} act={item.assignedAct} onUpdate={onUpdate} onDelete={onDelete} />
    </ToyCard>
  );
}
