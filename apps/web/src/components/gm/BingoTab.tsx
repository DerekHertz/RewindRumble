/** GM Studio → 2026 Bingo: per-person 5×5 goal cards, one-step Google Docs import and a square editor. */
import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import { Camera, Check, ClipboardPaste, FileJson, ImagePlus, Pencil, RotateCcw, Star, Trash2, Trophy } from "lucide-react";
import { ArcadeButton, ArcadeInput, ArcadeTextarea, StickerAvatar, ToastBanner, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import {
  BINGO_MAX_TEXT_CHARS,
  BINGO_MAX_TITLE_CHARS,
  BINGO_SIZE,
  computeBingoFamilyTotals,
  computeBingoSummary,
  createEmptyBingoCells,
  type BingoBoardResponse,
  type BingoCard,
  type BingoCell,
  type BingoLine,
  type BingoSummary,
  type FamilyMember,
  type SaveBingoCardResponse,
} from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../../api/client";
import { parseBingoClipboard, parseBingoFromJson, type BingoImport } from "../../lib/bingoPaste";
import type { GmPanelProps } from "./RosterPanel";
import "./bingo.css";

interface Draft {
  title: string;
  cells: BingoCell[];
}

type Toast = { tone: "success" | "error" | "info"; title: string; description?: string; undo?: { memberId: string; draft: Draft } };

const draftOf = (card: BingoCard | undefined): Draft =>
  card ? { title: card.title, cells: structuredClone(card.cells) } : { title: "", cells: createEmptyBingoCells() };

function withSaved(board: BingoBoardResponse, res: SaveBingoCardResponse): BingoBoardResponse {
  const summaries = { ...board.summaries, [res.card.memberId]: res.summary };
  return { cards: { ...board.cards, [res.card.memberId]: res.card }, summaries, familyTotals: computeBingoFamilyTotals(summaries) };
}

function withoutCard(board: BingoBoardResponse, memberId: string): BingoBoardResponse {
  const { [memberId]: _card, ...cards } = board.cards;
  const { [memberId]: _summary, ...summaries } = board.summaries;
  return { cards, summaries, familyTotals: computeBingoFamilyTotals(summaries) };
}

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
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [square, setSquare] = useState(0);
  const [hotLine, setHotLine] = useState<BingoLine | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);

  // Re-read the board whenever GM Studio refreshes (e.g. after loading the demo family).
  useEffect(() => {
    let live = true;
    api.gm
      .getBingo()
      .then((b) => {
        if (!live) return;
        setBoard(b);
        setLoadError(null);
      })
      .catch((e: unknown) => live && setLoadError(friendlyError(e)));
    return () => {
      live = false;
    };
  }, [api, overview]);

  const members = overview.members;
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

  const setDraft = (next: Draft) => setDrafts((d) => ({ ...d, [memberId]: next }));
  const editCell = (i: number, patch: Partial<BingoCell>) =>
    setDraft({ ...draft, cells: draft.cells.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  const toggle = (i: number) => {
    const cells = draft.cells.map((c, j) => (j === i ? { ...c, completed: !c.completed } : c));
    const gained = computeBingoSummary(cells).bingoLines.length > summary.bingoLines.length;
    play(gained ? "fanfare" : "click");
    setDraft({ ...draft, cells });
  };

  const persist = async (target: Draft, opts: { quiet?: boolean } = {}): Promise<SaveBingoCardResponse | null> => {
    setBusy(true);
    try {
      const res = await api.gm.saveBingoCard(memberId, { title: target.title, cells: target.cells });
      setBoard((b) => (b ? withSaved(b, res) : b));
      setDrafts(({ [memberId]: _done, ...rest }) => rest);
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

  const applyImport = async (result: BingoImport) => {
    if (!result.ok) {
      play("boing");
      setToast({ tone: "error", title: "That didn't look like a 5×5 bingo card", description: result.error });
      return;
    }
    const previous = saved ? draft : null;
    const next: Draft = { title: result.title ?? draft.title, cells: mergeImported(draft.cells, result.cells) };
    const res = await persist(next, { quiet: true });
    if (!res) return;
    const s = res.summary;
    play(s.bingoLines.length > 0 ? "fanfare" : "success");
    setToast({
      tone: "success",
      title: `Imported ${member.name}'s card`,
      description: `${s.completedCount}/25 done · ${s.bingoLines.length} bingo${s.bingoLines.length === 1 ? "" : "s"} · ${s.revisedCount} goalpost move${s.revisedCount === 1 ? "" : "s"}. Saved.`,
      undo: previous ? { memberId, draft: previous } : undefined,
    });
  };

  const undoImport = async (u: { memberId: string; draft: Draft }) => {
    if (u.memberId !== memberId) return;
    if (await persist(u.draft, { quiet: true })) setToast({ tone: "info", title: "Import undone" });
  };

  const clearCard = async () => {
    setConfirmClear(false);
    setBusy(true);
    try {
      if (saved) await api.gm.deleteBingoCard(memberId);
      setBoard((b) => (b ? withoutCard(b, memberId) : b));
      setDrafts(({ [memberId]: _gone, ...rest }) => rest);
      play("rip");
      setToast({ tone: "info", title: `${member.name}'s card cleared` });
    } catch (e) {
      setToast({ tone: "error", title: "Couldn't clear the card", description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };

  const uploadProof = async (file: File) => {
    // The upload saves the card, so save pending edits first.
    if (dirty && !(await persist(draft, { quiet: true }))) return;
    setBusy(true);
    try {
      const res = await api.gm.uploadBingoProof({ memberId, index: square, file, fileName: file.name });
      setBoard((b) => (b ? withSaved(b, res) : b));
      play("success");
      setToast({ tone: "success", title: `Proof attached to square ${square + 1}` });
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
  };

  const importFirst = !saved && !dirty;
  const importBox = <ImportBox memberName={member.name} disabled={busy} onImport={(r) => void applyImport(r)} />;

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
              <ArcadeButton size="sm" variant="neutral" icon={<RotateCcw size={18} />} onClick={() => toast.undo && void undoImport(toast.undo)}>
                Undo
              </ArcadeButton>
            ) : undefined
          }
        />
      ) : null}

      <section className="rr-bingo-family" aria-label="Family bingo cards">
        <div className="rr-bingo-family__totals">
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
        </div>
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
                onClick={(e) => {
                  e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                  selectMember(m);
                }}
              >
                <StickerAvatar name={m.name} color={m.avatar.bodyColor} hat={m.avatar.hat} imageUrl={api.gm.memberSelfieUrl(m)} size={40} />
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
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            <div className="rr-bingo-stats" role="status" aria-live="polite">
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
          </div>

          <ol className="rr-bingo-grid" aria-label="5 by 5 goals — press a square to mark it done">
            {draft.cells.map((cell, i) => (
              <Square
                key={i}
                cell={cell}
                index={i}
                inBingo={bingoCells.has(i)}
                hot={hotLine?.cells.includes(i) ?? false}
                selected={square === i}
                onToggle={() => toggle(i)}
                onEdit={() => setSquare(i)}
              />
            ))}
          </ol>

          <div className="rr-bingo-board__foot">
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
            <div className="rr-row rr-wrap rr-bingo-actions">
              <span className="rr-bingo-savestate" data-dirty={dirty}>
                {dirty ? "Unsaved changes" : saved ? "All changes saved" : "Not saved yet"}
              </span>
              {saved || dirty ? (
                confirmClear ? (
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
                    Clear
                  </ArcadeButton>
                )
              ) : null}
              <ArcadeButton size="sm" variant="mint" icon={<Check size={18} />} loading={busy} disabled={!dirty} onClick={() => void persist(draft)}>
                Save card
              </ArcadeButton>
            </div>
          </div>
        </section>

        <aside className="rr-bingo-side">
          {importFirst ? importBox : null}
          <SquareInspector
            api={api}
            cell={draft.cells[square]}
            index={square}
            busy={busy}
            onChange={(patch) => editCell(square, patch)}
            onUpload={(f) => void uploadProof(f)}
          />
          {importFirst ? null : importBox}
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
  onToggle: () => void;
  onEdit: () => void;
}

function Square({ cell, index, inBingo, hot, selected, onToggle, onEdit }: SquareProps) {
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
    >
      <button
        type="button"
        className="rr-bingo-sq__toggle"
        aria-pressed={cell.completed}
        aria-label={`Square ${index + 1}: ${label}${cell.revisedFrom ? ` (was: ${cell.revisedFrom})` : ""}`}
        onClick={onToggle}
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
            <Star size={13} strokeWidth={2.5} />
          </span>
        ) : null}
        {cell.mediaId ? (
          <span className="rr-bingo-sq__cam">
            <Camera size={13} strokeWidth={2.5} />
          </span>
        ) : null}
        {free ? <span className="rr-bingo-sq__free">Free</span> : null}
      </span>
      {cell.completed ? (
        <span className="rr-bingo-sq__check" aria-hidden>
          <Check size={14} strokeWidth={3.5} />
        </span>
      ) : null}
      <button type="button" className="rr-bingo-sq__edit" aria-label={`Edit square ${index + 1}`} aria-pressed={selected} onClick={onEdit}>
        <Pencil size={14} strokeWidth={2.5} />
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

function SquareInspector({ api, cell, index, busy, onChange, onUpload }: InspectorProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const row = Math.floor(index / BINGO_SIZE) + 1;
  const col = (index % BINGO_SIZE) + 1;
  const optional = (v: string) => (v.trim() ? v : undefined);
  const toggles: Array<[keyof Pick<BingoCell, "completed" | "freeSpace" | "highlight">, string]> = [
    ["completed", "Done"],
    ["freeSpace", "Free space"],
    ["highlight", "Show highlight"],
  ];
  return (
    <ToyCard padding="md" className="rr-bingo-inspector" aria-label={`Square ${index + 1}`}>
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
        label="Revised from"
        hint="Moved the goalposts? The original goal shows crossed out."
        fieldSize="md"
        maxLength={BINGO_MAX_TEXT_CHARS}
        placeholder="e.g. Run a marathon"
        value={cell.revisedFrom ?? ""}
        onChange={(e) => onChange({ revisedFrom: optional(e.target.value) })}
      />
      <div className="rr-bingo-toggles" role="group" aria-label="Square flags">
        {toggles.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="rr-bingo-toggle"
            aria-pressed={cell[key] === true}
            data-kind={key}
            onClick={() => onChange({ [key]: cell[key] === true ? undefined : true })}
          >
            {key === "completed" ? <Check size={16} strokeWidth={3} aria-hidden /> : null}
            {key === "highlight" ? <Star size={16} strokeWidth={2.5} aria-hidden /> : null}
            {label}
          </button>
        ))}
      </div>
      <div className="rr-bingo-proof">
        {cell.mediaId ? (
          <img className="rr-bingo-proof__img" src={api.gm.bingoMediaUrl(cell.mediaId)} alt={`Proof for “${cell.text || `square ${index + 1}`}”`} />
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

function ImportBox({ memberName, disabled, onImport }: { memberName: string; disabled: boolean; onImport: (r: BingoImport) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    if (disabled) return;
    onImport(parseBingoClipboard({ html: e.clipboardData.getData("text/html"), text: e.clipboardData.getData("text/plain") }));
  };
  return (
    <ToyCard padding="md" className="rr-bingo-import">
      <label className="rr-bingo-import__zone">
        <span className="rr-bingo-import__head">
          <ClipboardPaste size={20} aria-hidden /> Import {memberName}'s card
        </span>
        <textarea
          className="rr-bingo-import__paste"
          value=""
          onChange={() => undefined}
          onPaste={onPaste}
          rows={3}
          disabled={disabled}
          placeholder="Copy a 5×5 table straight from Google Docs and press Ctrl+V here — shaded cells auto-check as Done!"
        />
      </label>
      <p className="rr-hint">Strikethrough becomes “moved the goalposts”, and “Count:” / “Done:” lines become progress notes. A list of 25 goals works too.</p>
      <ArcadeButton size="sm" variant="neutral" icon={<FileJson size={18} />} disabled={disabled} onClick={() => fileRef.current?.click()}>
        Import a .json file
      </ArcadeButton>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void f.text().then((t) => onImport(parseBingoFromJson(t)));
        }}
      />
    </ToyCard>
  );
}
