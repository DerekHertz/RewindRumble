/** GM Studio → 2026 Bingo: per-person 5×5 goal cards, one-step Google Docs import and a square editor. */
import { displayPhotoUrl } from "../../lib/photoCache";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import { Camera, Check, ClipboardPaste, FileJson, ImagePlus, RotateCcw, Star, Trash2, Trophy, X } from "lucide-react";
import { ArcadeButton, ArcadeInput, ArcadeTextarea, StickerAvatar, ToastBanner, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import {
  BINGO_MAX_TEXT_CHARS,
  BINGO_MAX_TITLE_CHARS,
  BINGO_SIZE,
  computeBingoSummary,
  type BingoBoardResponse,
  type BingoCell,
  type BingoLine,
  type BingoSummary,
  type FamilyMember,
  type SaveBingoCardResponse,
} from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../../api/client";
import { parseBingoClipboard, parseBingoFromJson, type BingoImport } from "../../lib/bingoPaste";
import {
  BoardSequencer,
  draftOf,
  mergeSnapshot,
  patchDraftMedia,
  pruneDrafts,
  putDraft,
  settleDraft,
  withSaved,
  withoutCard,
  type DraftContent,
  type Drafts,
} from "../../lib/bingoDrafts";
import type { GmPanelProps } from "./RosterPanel";
import "./bingo.css";

type Toast = { tone: "success" | "error" | "info"; title: string; description?: string; undo?: { memberId: string; content: DraftContent } };

/** Imported goals replace the text; the GM's proof photos and stars stay on their squares. */
function mergeImported(current: BingoCell[], imported: BingoCell[]): BingoCell[] {
  return imported.map((cell, i) => {
    const keep = current[i];
    const out: BingoCell = { ...cell };
    if (keep?.mediaId) out.mediaId = keep.mediaId;
    if (keep?.highlight) out.highlight = true;
    return out;
  });
}

function lineLabel(line: BingoLine): string {
  switch (line.kind) {
    case "row":
      return `Row ${line.index + 1}`;
    case "column":
      return `Column ${line.index + 1}`;
    case "diagonal":
      return "Diagonal from top-left";
    case "anti-diagonal":
      return "Diagonal from top-right";
    default: {
      const _exhaustive: never = line.kind;
      return _exhaustive;
    }
  }
}

function badgeText(summary: BingoSummary | null): string {
  if (!summary) return "No card yet";
  const n = summary.bingoLines.length;
  return n > 0 ? `${summary.completedCount}/25 · ${n} BINGO${n > 1 ? "S" : ""}!` : `${summary.completedCount}/25`;
}

export function BingoTab({ api, overview }: GmPanelProps) {
  const { play } = useArcadeSfx();
  const [board, setBoard] = useState<BingoBoardResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [square, setSquare] = useState(0);
  const [hotLine, setHotLine] = useState<BingoLine | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  /** null = automatic (open while the card is empty). */
  const [importOpen, setImportOpen] = useState<boolean | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);

  const [requests] = useState(() => new BoardSequencer());
  const [imports] = useState(() => new BoardSequencer());
  const revCounter = useRef(0);
  const nextRev = () => ++revCounter.current;
  // Async callbacks (saves, uploads, FileReader) read the newest committed state, never a stale render's.
  const latest = useRef({ board, drafts });
  useEffect(() => {
    latest.current = { board, drafts };
  });

  // Re-read the board whenever GM Studio refreshes (e.g. after loading the demo family).
  useEffect(() => {
    let live = true;
    const ticket = requests.beginSnapshot();
    api.gm
      .getBingo()
      .then((snapshot) => {
        if (!live) return;
        const keep = requests.settleSnapshot(ticket);
        if (keep === null) return;
        setBoard((current) => mergeSnapshot(snapshot, current, keep));
        setLoadError(null);
      })
      .catch((e: unknown) => live && setLoadError(friendlyError(e)));
    return () => {
      live = false;
    };
  }, [api, overview, requests]);

  const members = overview.members;
  useEffect(() => {
    setDrafts((d) => pruneDrafts(d, members.map((m) => m.id)));
  }, [members]);

  const hasDrafts = Object.keys(drafts).length > 0;
  useEffect(() => {
    if (!hasDrafts) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDrafts]);

  const member = members.find((m) => m.id === selectedId) ?? members[0] ?? null;
  const memberId = member?.id ?? null;

  const summaries = useMemo(() => {
    const out: Record<string, BingoSummary | null> = {};
    for (const m of members) {
      const draft = drafts[m.id];
      out[m.id] = draft ? computeBingoSummary(draft.cells) : (board?.summaries[m.id] ?? null);
    }
    return out;
  }, [members, drafts, board]);

  if (members.length === 0) {
    return (
      <ToyCard padding="lg" className="rr-bingo-empty">
        <h2 className="rr-h3">No family members yet</h2>
        <p className="rr-muted">Add people on the Roster tab (or load the Demo Family), then give each of them a 2026 Goal Bingo card here.</p>
      </ToyCard>
    );
  }
  if (!board || !member || !memberId) {
    return loadError ? (
      <ToastBanner tone="error" title="Couldn't load the bingo cards" description={loadError} />
    ) : (
      <div className="rr-row rr-muted">
        <div className="rr-spinner" aria-hidden /> Loading bingo cards…
      </div>
    );
  }

  const saved = board.cards[memberId];
  const draft = drafts[memberId] ?? draftOf(saved);
  const dirty = memberId in drafts;
  const summary = computeBingoSummary(draft.cells);
  const bingoCells = new Set(summary.bingoLines.flatMap((l) => l.cells));
  const leaders = board.familyTotals.leaderMemberIds.map((id) => members.find((m) => m.id === id)?.name).filter(Boolean);
  const showImport = importOpen ?? (!saved && !dirty);
  const nameOf = (id: string) => members.find((m) => m.id === id)?.name ?? "That";

  /** The member's current content: their open draft, else their saved card. */
  const currentContent = (id: string): DraftContent => latest.current.drafts[id] ?? draftOf(latest.current.board?.cards[id]);

  const edit = (id: string, change: (d: DraftContent) => DraftContent) => {
    const rev = nextRev();
    setDrafts((d) => putDraft(d, id, change(d[id] ?? draftOf(latest.current.board?.cards[id])), rev));
  };
  const editCell = (i: number, patch: Partial<BingoCell>) =>
    edit(memberId, (d) => ({ ...d, cells: d.cells.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));

  const toggle = (i: number) => {
    const cells = draft.cells.map((c, j) => (j === i ? { ...c, completed: !c.completed } : c));
    play(computeBingoSummary(cells).bingoLines.length > summary.bingoLines.length ? "fanfare" : "click");
    selectSquare(i);
    edit(memberId, (d) => ({ ...d, cells: d.cells.map((c, j) => (j === i ? { ...c, completed: !c.completed } : c)) }));
  };

  /** Saves `content` (revision `rev`) for `id`; the draft is cleared only if it is still that revision. */
  const persist = async (id: string, content: DraftContent, rev: number | undefined, opts: { quiet?: boolean } = {}): Promise<SaveBingoCardResponse | null> => {
    setBusy(true);
    const ticket = requests.begin();
    try {
      const res = await api.gm.saveBingoCard(id, { title: content.title, cells: content.cells });
      if (requests.claimPatch(ticket, id)) setBoard((b) => (b ? withSaved(b, res) : b));
      setDrafts((d) => settleDraft(d, id, rev));
      if (!opts.quiet) {
        play("success");
        setToast({ tone: "success", title: `${res.card.title} saved` });
      }
      return res;
    } catch (e) {
      setToast({ tone: "error", title: "Couldn't save the card", description: friendlyError(e) });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = (id: string) => {
    const d = latest.current.drafts[id];
    if (d) void persist(id, d, d.rev);
  };

  /** Puts `content` into the member's draft first, so a failed save never loses it. */
  const replaceAndSave = (id: string, content: DraftContent) => {
    const rev = nextRev();
    setDrafts((d) => putDraft(d, id, content, rev));
    return persist(id, content, rev, { quiet: true });
  };

  const applyImport = async (id: string, result: BingoImport) => {
    if (!result.ok) {
      play("boing");
      setToast({ tone: "error", title: "That didn't look like a 5×5 bingo card", description: result.error });
      return;
    }
    const base = currentContent(id);
    const previous = latest.current.board?.cards[id] ? base : null;
    const res = await replaceAndSave(id, { title: result.title ?? base.title, cells: mergeImported(base.cells, result.cells) });
    if (!res) return;
    const s = res.summary;
    setImportOpen(false);
    play(s.bingoLines.length > 0 ? "fanfare" : "success");
    setToast({
      tone: "success",
      title: `Imported ${nameOf(id)}'s card`,
      description: `${s.completedCount}/25 done · ${s.bingoLines.length} bingo${s.bingoLines.length === 1 ? "" : "s"} · ${s.revisedCount} goalpost move${s.revisedCount === 1 ? "" : "s"}. Saved.`,
      undo: previous ? { memberId: id, content: previous } : undefined,
    });
  };

  const importPaste = (id: string, result: BingoImport) => {
    imports.begin(); // supersedes any .json file still being read
    void applyImport(id, result);
  };

  const importFile = (id: string, file: File) => {
    const ticket = imports.begin();
    const revAtPick = latest.current.drafts[id]?.rev;
    void file.text().then(
      (text) => {
        // A newer paste/file, or edits made while the file loaded, win over this late read.
        if (!imports.isLatest(ticket)) return;
        if (latest.current.drafts[id]?.rev !== revAtPick) {
          setToast({ tone: "info", title: "Import skipped", description: `${nameOf(id)}'s card changed while the file was loading — import it again.` });
          return;
        }
        void applyImport(id, parseBingoFromJson(text));
      },
      (e: unknown) => setToast({ tone: "error", title: "Couldn't read that file", description: friendlyError(e) }),
    );
  };

  const undoImport = async (u: { memberId: string; content: DraftContent }) => {
    if (await replaceAndSave(u.memberId, u.content)) setToast({ tone: "info", title: "Import undone" });
  };

  const clearCard = async () => {
    setConfirmClear(false);
    setBusy(true);
    const id = memberId;
    const rev = latest.current.drafts[id]?.rev;
    const ticket = requests.begin();
    try {
      if (saved) await api.gm.deleteBingoCard(id);
      if (requests.claimPatch(ticket, id)) setBoard((b) => (b ? withoutCard(b, id) : b));
      setDrafts((d) => settleDraft(d, id, rev));
      play("rip");
      setToast({ tone: "info", title: `${member.name}'s card cleared` });
    } catch (e) {
      setToast({ tone: "error", title: "Couldn't clear the card", description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };

  const uploadProof = async (id: string, index: number, file: File) => {
    // The upload saves the card server-side, so save pending edits first.
    const pending = latest.current.drafts[id];
    if (pending && !(await persist(id, pending, pending.rev, { quiet: true }))) return;
    setBusy(true);
    const ticket = requests.begin();
    try {
      const res = await api.gm.uploadBingoProof({ memberId: id, index, file, fileName: file.name });
      if (requests.claimPatch(ticket, id)) setBoard((b) => (b ? withSaved(b, res) : b));
      // Edits made during the upload stay in the draft — now carrying the new photo.
      const rev = nextRev();
      setDrafts((d) => patchDraftMedia(d, id, index, res.card.cells[index]?.mediaId, rev));
      play("success");
      setToast({ tone: "success", title: `Proof attached to square ${index + 1}` });
    } catch (e) {
      setToast({ tone: "error", title: "Couldn't attach that picture", description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };

  const selectMember = (m: FamilyMember) => {
    if (m.id !== memberId) play("click");
    setSelectedId(m.id);
    setConfirmClear(false);
    setHotLine(null);
    setImportOpen(null);
  };

  const selectSquare = (i: number) => {
    setSquare(i);
    setImportOpen(false);
  };

  return (
    <div className="rr-bingo">
      {toast ? (
        <ToastBanner
          tone={toast.tone}
          title={toast.title}
          description={toast.description}
          onDismiss={() => setToast(null)}
          action={
            toast.undo ? (
              <ArcadeButton size="sm" variant="neutral" icon={<RotateCcw size={18} />} disabled={busy} onClick={() => toast.undo && void undoImport(toast.undo)}>
                Undo
              </ArcadeButton>
            ) : undefined
          }
        />
      ) : null}

      <section className="rr-bingo-family" aria-label="Family bingo cards">
        <div className="rr-bingo-members" role="tablist" aria-label="Choose a card">
          {members.map((m) => {
            const s = summaries[m.id];
            const lines = s?.bingoLines.length ?? 0;
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={m.id === memberId}
                className="rr-bingo-member"
                data-active={m.id === memberId}
                data-bingo={lines > 0}
                data-empty={!s}
                onClick={() => selectMember(m)}
              >
                <StickerAvatar name={m.name} color={m.avatar.bodyColor} hat={m.avatar.hat} imageUrl={api.gm.memberSelfieUrl(m)} size={28} />
                <span className="rr-bingo-member__text">
                  <span className="rr-bingo-member__name">
                    {m.name}
                    {m.id in drafts ? <span className="rr-bingo-member__dirty" title="Unsaved changes" aria-label="unsaved changes" /> : null}
                  </span>
                  <span className="rr-bingo-member__badge">{badgeText(s)}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="rr-bingo-layout">
        <section className="rr-bingo-board" aria-label={`${member.name}'s bingo card`}>
          <div className="rr-bingo-board__head">
            <input
              className="rr-bingo-title"
              aria-label="Card title"
              value={draft.title}
              maxLength={BINGO_MAX_TITLE_CHARS}
              placeholder={`${member.name}'s ${overview.year} Bingo`}
              onChange={(e) => {
                const title = e.target.value;
                edit(memberId, (d) => ({ ...d, title }));
              }}
            />
            <div className="rr-bingo-actions">
              <span className="rr-bingo-savestate" data-dirty={dirty} role="status" aria-live="polite">
                {dirty ? "Unsaved changes" : saved ? "All changes saved" : "Not saved yet"}
              </span>
              <ArcadeButton
                size="sm"
                variant={showImport ? "sky" : "neutral"}
                icon={<ClipboardPaste size={18} />}
                aria-expanded={showImport}
                aria-controls="rr-bingo-import"
                onClick={() => setImportOpen(!showImport)}
              >
                Import (Google Docs / JSON)
              </ArcadeButton>
              <ArcadeButton size="sm" variant="mint" icon={<Check size={18} />} loading={busy} disabled={!dirty} onClick={() => saveDraft(memberId)}>
                Save card
              </ArcadeButton>
            </div>
          </div>

          <ol className="rr-bingo-grid" aria-label="5 by 5 goals — select a square to edit it, press its check to mark it done">
            {draft.cells.map((cell, i) => (
              <Square
                key={i}
                cell={cell}
                index={i}
                inBingo={bingoCells.has(i)}
                hot={hotLine?.cells.includes(i) ?? false}
                selected={square === i && !showImport}
                onSelect={() => selectSquare(i)}
                onToggle={() => toggle(i)}
              />
            ))}
          </ol>

          <div className="rr-bingo-board__foot">
            <div className="rr-bingo-stats">
              <span className="rr-bingo-stat">
                Completed <b>{summary.completedCount}/25</b>
              </span>
              <span className="rr-bingo-stat" data-hot={summary.bingoLines.length > 0}>
                Bingos <b>{summary.bingoLines.length}</b>
              </span>
              <span className="rr-bingo-stat">
                Goalpost moves <b>{summary.revisedCount}</b>
              </span>
            </div>
            <div className="rr-bingo-lines" aria-label="Completed lines">
              {summary.bingoLines.length === 0 ? (
                <span className="rr-muted">No 5-in-a-row yet — fill a row, column or diagonal.</span>
              ) : (
                summary.bingoLines.map((l) => (
                  <span
                    key={`${l.kind}-${l.index}`}
                    className="rr-bingo-line"
                    onMouseEnter={() => setHotLine(l)}
                    onMouseLeave={() => setHotLine(null)}
                  >
                    <Trophy size={15} aria-hidden /> BINGO! {lineLabel(l)}
                  </span>
                ))
              )}
            </div>
            {saved || dirty ? (
              <div className="rr-bingo-clear">
                {confirmClear ? (
                  <>
                    <ArcadeButton size="sm" variant="coral" disabled={busy} onClick={() => void clearCard()}>
                      Clear {member.name}'s card
                    </ArcadeButton>
                    <ArcadeButton size="sm" variant="neutral" onClick={() => setConfirmClear(false)}>
                      Keep it
                    </ArcadeButton>
                  </>
                ) : (
                  <ArcadeButton size="sm" variant="neutral" icon={<Trash2 size={18} />} disabled={busy} onClick={() => setConfirmClear(true)}>
                    Clear card
                  </ArcadeButton>
                )}
              </div>
            ) : null}
          </div>
        </section>

        <aside className="rr-bingo-side">
          {showImport ? (
            <ImportBox
              memberName={member.name}
              disabled={busy}
              autoFocus={importOpen === true}
              onPaste={(r) => importPaste(memberId, r)}
              onFile={(f) => importFile(memberId, f)}
              onClose={() => setImportOpen(false)}
            />
          ) : (
            <SquareInspector
              api={api}
              cell={draft.cells[square]}
              index={square}
              busy={busy}
              onChange={(patch) => editCell(square, patch)}
              onUpload={(f) => void uploadProof(memberId, square, f)}
            />
          )}
          <section className="rr-bingo-family__totals" aria-label="Family totals">
            <strong>Family</strong>
            <span>{board.familyTotals.totalCompleted} squares done</span>
            <span>{board.familyTotals.totalBingos} bingos</span>
            <span>
              {board.familyTotals.totalCards}/{members.length} cards
            </span>
            {leaders.length > 0 ? (
              <span className="rr-bingo-family__lead">
                <Trophy size={16} aria-hidden /> Leading: {leaders.join(" & ")}
              </span>
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  );
}

interface SquareProps {
  cell: BingoCell;
  index: number;
  inBingo: boolean;
  hot: boolean;
  selected: boolean;
  onSelect: () => void;
  onToggle: () => void;
}

function Square({ cell, index, inBingo, hot, selected, onSelect, onToggle }: SquareProps) {
  const free = cell.freeSpace === true;
  const label = cell.text || (free ? "Free space" : "Empty square");
  return (
    <li
      className="rr-bingo-sq"
      data-done={cell.completed}
      data-free={free}
      data-bingo={inBingo}
      data-hot={hot}
      data-selected={selected}
      data-empty={!cell.text}
      data-marked={Boolean(cell.highlight || cell.mediaId || free)}
    >
      <button
        type="button"
        className="rr-bingo-sq__body"
        aria-current={selected ? "true" : undefined}
        aria-label={`Square ${index + 1}: ${label}${cell.revisedFrom ? ` (was: ${cell.revisedFrom})` : ""}${cell.completed ? ", done" : ""}`}
        onClick={onSelect}
      >
        {cell.revisedFrom ? (
          <span className="rr-bingo-sq__was">
            <s>{cell.revisedFrom}</s>
          </span>
        ) : null}
        <span className="rr-bingo-sq__text">{label}</span>
        {cell.progressNote ? <span className="rr-bingo-sq__note">{cell.progressNote}</span> : null}
      </button>
      <span className="rr-bingo-sq__marks" aria-hidden>
        {cell.highlight ? (
          <span className="rr-bingo-sq__star">
            <Star size={12} strokeWidth={2.5} />
          </span>
        ) : null}
        {cell.mediaId ? (
          <span className="rr-bingo-sq__cam">
            <Camera size={12} strokeWidth={2.5} />
          </span>
        ) : null}
        {free ? <span className="rr-bingo-sq__free">Free</span> : null}
      </span>
      <button
        type="button"
        className="rr-bingo-sq__done"
        aria-pressed={cell.completed}
        aria-label={`Done: square ${index + 1}`}
        title={cell.completed ? "Done — press to reopen" : "Mark done"}
        onClick={onToggle}
      >
        <Check size={15} strokeWidth={3.5} aria-hidden />
      </button>
    </li>
  );
}

interface InspectorProps {
  api: ApiClient;
  cell: BingoCell;
  index: number;
  busy: boolean;
  onChange: (patch: Partial<BingoCell>) => void;
  onUpload: (file: File) => void;
}

const FLAGS: Array<[keyof Pick<BingoCell, "completed" | "freeSpace" | "highlight">, string]> = [
  ["completed", "Done"],
  ["freeSpace", "Free space"],
  ["highlight", "Show highlight"],
];

function SquareInspector({ api, cell, index, busy, onChange, onUpload }: InspectorProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const row = Math.floor(index / BINGO_SIZE) + 1;
  const col = (index % BINGO_SIZE) + 1;
  const optional = (v: string) => (v.trim() ? v : undefined);
  return (
    <ToyCard padding="sm" className="rr-bingo-inspector" aria-label={`Square ${index + 1}`}>
      <h3 className="rr-h3 rr-bingo-inspector__title">
        Square {index + 1}
        <span className="rr-muted">
          Row {row}, column {col}
        </span>
      </h3>
      <ArcadeTextarea
        label="Goal"
        fieldSize="md"
        rows={2}
        showCount={false}
        maxLength={BINGO_MAX_TEXT_CHARS}
        value={cell.text}
        onChange={(e) => onChange({ text: e.target.value })}
      />
      <ArcadeInput
        label="Progress note"
        fieldSize="md"
        maxLength={BINGO_MAX_TEXT_CHARS}
        placeholder="e.g. Count: 12"
        value={cell.progressNote ?? ""}
        onChange={(e) => onChange({ progressNote: optional(e.target.value) })}
      />
      <ArcadeInput
        label="Revised from (shows crossed out)"
        fieldSize="md"
        maxLength={BINGO_MAX_TEXT_CHARS}
        placeholder="Moved the goalposts? e.g. Run a marathon"
        value={cell.revisedFrom ?? ""}
        onChange={(e) => onChange({ revisedFrom: optional(e.target.value) })}
      />
      <div className="rr-bingo-toggles" role="group" aria-label="Square flags">
        {FLAGS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="rr-bingo-toggle"
            aria-pressed={cell[key] === true}
            data-kind={key}
            onClick={() => onChange({ [key]: cell[key] === true ? undefined : true })}
          >
            {key === "completed" ? <Check size={15} strokeWidth={3} aria-hidden /> : null}
            {key === "highlight" ? <Star size={15} strokeWidth={2.5} aria-hidden /> : null}
            {label}
          </button>
        ))}
      </div>
      <div className="rr-bingo-proof">
        {cell.mediaId ? (
          <img className="rr-bingo-proof__img" src={displayPhotoUrl(api.gm.bingoMediaUrl(cell.mediaId), 480)} alt={`Proof for “${cell.text || `square ${index + 1}`}”`} />
        ) : null}
        <div className="rr-bingo-proof__actions">
          <ArcadeButton size="sm" variant="sky" icon={<ImagePlus size={18} />} disabled={busy} onClick={() => fileRef.current?.click()}>
            {cell.mediaId ? "Replace photo" : "Attach proof photo"}
          </ArcadeButton>
          {cell.mediaId ? (
            <ArcadeButton size="sm" variant="neutral" disabled={busy} onClick={() => onChange({ mediaId: undefined })}>
              Remove
            </ArcadeButton>
          ) : null}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onUpload(f);
          }}
        />
      </div>
    </ToyCard>
  );
}

interface ImportBoxProps {
  memberName: string;
  disabled: boolean;
  autoFocus: boolean;
  onPaste: (r: BingoImport) => void;
  onFile: (file: File) => void;
  onClose: () => void;
}

function ImportBox({ memberName, disabled, autoFocus, onPaste, onFile, onClose }: ImportBoxProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    if (disabled) return;
    onPaste(parseBingoClipboard({ html: e.clipboardData.getData("text/html"), text: e.clipboardData.getData("text/plain") }));
  };
  return (
    <ToyCard padding="sm" className="rr-bingo-import" id="rr-bingo-import" aria-label={`Import ${memberName}'s card`}>
      <div className="rr-bingo-import__top">
        <h3 className="rr-bingo-import__head">
          <ClipboardPaste size={20} aria-hidden /> Import {memberName}'s card
        </h3>
        <button type="button" className="rr-bingo-import__close" aria-label="Close import" onClick={onClose}>
          <X size={18} strokeWidth={2.5} />
        </button>
      </div>
      <label className="rr-bingo-import__zone">
        <span className="rr-bingo-import__step">1 · From Google Docs</span>
        <textarea
          className="rr-bingo-import__paste"
          value=""
          onChange={() => undefined}
          onPaste={handlePaste}
          rows={4}
          disabled={disabled}
          // Only when the GM opened it on purpose — never steal focus on tab load.
          autoFocus={autoFocus}
          placeholder="Copy the 5×5 table in Google Docs, click here and press Ctrl+V — shaded cells auto-check as Done!"
        />
      </label>
      <p className="rr-hint">Strikethrough becomes “moved the goalposts”, and “Count:” / “Done:” lines become progress notes. A list of 25 goals works too.</p>
      <div className="rr-bingo-import__json">
        <span className="rr-bingo-import__step">2 · Or a saved card</span>
        <ArcadeButton size="sm" variant="neutral" icon={<FileJson size={18} />} disabled={disabled} onClick={() => fileRef.current?.click()}>
          Import a .json file
        </ArcadeButton>
      </div>
      <p className="rr-hint">Imports replace this card's goals and save right away — you can undo from the banner.</p>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
    </ToyCard>
  );
}
