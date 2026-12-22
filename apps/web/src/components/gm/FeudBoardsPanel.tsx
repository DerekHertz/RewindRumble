/**
 * DER-76 GM Studio → 🔥 Survey → Family Feud Boards: review player pitches (approve / bench), edit any board's
 * question, answers and points (a built-in keeps the edit as an override; Restore undoes it), and add new boards.
 * Up to 3 approved boards play in Act 4 (player pitches first, then the GM's, then the built-ins).
 */
import { useEffect, useState } from "react";
import { ArcadeButton, ToyBadge, ToyCard } from "@rewind-rumble/design-system";
import { FEUD_BOARD_MAX_ANSWERS, type FeudBoardAnswer, type FeudBoardListItem, type FeudBoardsResponse, type SpiceLevel } from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../../api/client";
import { BuiltinsToggle, keepDraft } from "./BuiltinsToggle";
import { boardPointsTotal, boardProblem, FEUD_POINTS_TOTAL, MAX_FEUD_ANSWER_CHARS, MAX_FEUD_PROMPT_CHARS } from "../../lib/feudBoards";

/** Boards a show plays at most (`MAX_SHOW_BOARDS`). */
export const SHOW_BOARDS = 3;

const SOURCE_LABEL: Record<FeudBoardListItem["source"], string> = { player: "Player pitch", gm: "GM board", builtin: "Built-in" };

interface Draft {
  /** `null` = a new board. */
  id: string | null;
  prompt: string;
  answers: FeudBoardAnswer[];
}

const NEW_BOARD: Draft = {
  id: null,
  prompt: "",
  answers: [
    { label: "", points: 40 },
    { label: "", points: 30 },
    { label: "", points: 20 },
    { label: "", points: 10 },
  ],
};

/** The boards a show would play right now, in deck order (matches the server's `show_boards`: built-ins of the show's spice only, none while they are switched off). */
export function playingBoardIds(boards: FeudBoardListItem[], spice: SpiceLevel | null | undefined, includeBuiltins = true): string[] {
  const order = ["player", "gm", "builtin"] as const;
  const fits = (b: FeudBoardListItem) => b.source !== "builtin" || (includeBuiltins && (!b.spice || !spice || b.spice === spice));
  return order.flatMap((s) => boards.filter((b) => b.source === s && b.approved && fits(b))).slice(0, SHOW_BOARDS).map((b) => b.id);
}

export function FeudBoardsPanel({ api, spice }: { api: ApiClient; spice?: SpiceLevel | null }) {
  const [boards, setBoards] = useState<FeudBoardListItem[] | null>(null);
  const [includeBuiltins, setIncludeBuiltins] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (r: FeudBoardsResponse) => {
    setBoards(r.boards);
    setIncludeBuiltins(r.includeBuiltins);
    setDraft((d) => keepDraft(d, r.boards, r.includeBuiltins));
  };

  useEffect(() => {
    let live = true;
    api.gm
      .listFeudBoards()
      .then((r) => live && apply(r))
      .catch((e: unknown) => live && setError(friendlyError(e)));
    return () => {
      live = false;
    };
  }, [api]);

  const run = async (fn: () => Promise<FeudBoardsResponse>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      apply(await fn());
      after?.();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const save = (d: Draft) => {
    const req = { prompt: d.prompt, answers: d.answers };
    return run(() => (d.id ? api.gm.updateFeudBoard(d.id, req) : api.gm.createFeudBoard(req)), () => setDraft(null));
  };

  const playing = new Set(playingBoardIds(boards ?? [], spice, includeBuiltins));
  const shown = (boards ?? []).filter((b) => includeBuiltins || b.source !== "builtin");
  const builtins = (boards ?? []).filter((b) => b.source === "builtin").length;
  const pitches = (boards ?? []).filter((b) => b.source === "player");
  const pending = pitches.filter((b) => !b.approved).length;

  return (
    <ToyCard padding="md" role="region" aria-label="Family Feud Boards" data-testid="gm-feud-boards">
      <div className="rr-row rr-wrap">
        <h3 className="rr-h3" style={{ margin: 0 }}>
          🔔 Family Feud Boards {boards ? `(${shown.length})` : ""}
        </h3>
        <span className="rr-spacer" />
        {pending > 0 ? <ToyBadge variant="sunbeam">{pending} pitch{pending === 1 ? "" : "es"} to review</ToyBadge> : null}
      </div>
      <p className="rr-hint">
        Up to {SHOW_BOARDS} approved boards play in Act 4: player pitches first, then yours, then the built-ins. Each board has{" "}
        3–{FEUD_BOARD_MAX_ANSWERS} answers worth {FEUD_POINTS_TOTAL} points in all. A pitch's author can't buzz in on it.
      </p>
      {error ? (
        <p className="rr-error" role="alert">
          {error}
        </p>
      ) : null}
      {boards ? (
        <BuiltinsToggle
          noun="boards"
          on={includeBuiltins}
          count={builtins}
          disabled={busy}
          testId="gm-feud-builtins-toggle"
          onToggle={() => void run(() => api.gm.setFeudBuiltins(!includeBuiltins))}
        />
      ) : null}
      {!boards ? (
        <p className="rr-hint">Loading boards…</p>
      ) : (
        <ol className="rr-feud-boards" data-testid="gm-feud-board-list">
          {shown.map((b) =>
            draft?.id === b.id ? (
              <li key={b.id}>
                <BoardEditor draft={draft} busy={busy} onChange={setDraft} onSave={() => void save(draft)} onCancel={() => setDraft(null)} />
              </li>
            ) : (
              <li
                key={b.id}
                className="rr-feud-board"
                data-board-id={b.id}
                data-source={b.source}
                data-approved={b.approved}
                data-playing={playing.has(b.id) || undefined}
              >
                <div className="rr-row rr-wrap">
                  <ToyBadge variant={b.source === "player" ? "sky" : b.source === "gm" ? "mint" : "neutral"}>{SOURCE_LABEL[b.source]}</ToyBadge>
                  {b.spice ? <ToyBadge variant={b.spice === "cozy" ? "mint" : "coral"}>{b.spice === "cozy" ? "🧁 Cozy" : "🌶️ Unhinged"}</ToyBadge> : null}
                  {b.authorName ? <span className="rr-hint">by {b.authorName}</span> : null}
                  {b.edited ? <ToyBadge variant="sunbeam">Edited</ToyBadge> : null}
                  {playing.has(b.id) ? <ToyBadge variant="coral">▶ Plays tonight</ToyBadge> : null}
                  <span className="rr-spacer" />
                  <label className="rr-feud-approve">
                    <input
                      type="checkbox"
                      checked={b.approved}
                      disabled={busy}
                      onChange={(e) => void run(() => api.gm.updateFeudBoard(b.id, { approved: e.target.checked }))}
                    />{" "}
                    Approved
                  </label>
                </div>
                <p className="rr-feud-board-prompt">{b.prompt}</p>
                <ol className="rr-feud-board-answers">
                  {b.answers.map((a, i) => (
                    <li key={i}>
                      <span>{a.label}</span> <b>{a.points}</b>
                    </li>
                  ))}
                </ol>
                <div className="rr-row rr-wrap">
                  <ArcadeButton size="sm" variant="neutral" disabled={busy || draft !== null} onClick={() => setDraft({ id: b.id, prompt: b.prompt, answers: b.answers.map((a) => ({ ...a })) })}>
                    ✏️ Edit
                  </ArcadeButton>
                  {b.source !== "builtin" ? (
                    <ArcadeButton size="sm" variant="coral" disabled={busy} onClick={() => void run(() => api.gm.deleteFeudBoard(b.id))}>
                      🗑️ Delete
                    </ArcadeButton>
                  ) : b.edited ? (
                    <ArcadeButton size="sm" variant="neutral" disabled={busy} onClick={() => void run(() => api.gm.deleteFeudBoard(b.id))}>
                      ↩️ Restore original
                    </ArcadeButton>
                  ) : null}
                </div>
              </li>
            ),
          )}
        </ol>
      )}
      {draft?.id === null ? (
        <BoardEditor draft={draft} busy={busy} onChange={setDraft} onSave={() => void save(draft)} onCancel={() => setDraft(null)} />
      ) : (
        <ArcadeButton variant="mint" disabled={busy || draft !== null || !boards} onClick={() => setDraft(structuredClone(NEW_BOARD))}>
          ➕ Add a board
        </ArcadeButton>
      )}
    </ToyCard>
  );
}

function BoardEditor({
  draft,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  busy: boolean;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const problem = boardProblem(draft.prompt, draft.answers);
  const total = boardPointsTotal(draft.answers);
  const setAnswer = (i: number, patch: Partial<FeudBoardAnswer>) =>
    onChange({ ...draft, answers: draft.answers.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  return (
    <div className="rr-feud-editor" role="group" aria-label={draft.id ? "Edit board" : "New board"} data-testid="gm-feud-editor">
      <textarea
        className="rr-input rr-textarea"
        aria-label="Survey question"
        placeholder="We surveyed 100 relatives: name something…"
        maxLength={MAX_FEUD_PROMPT_CHARS}
        rows={2}
        value={draft.prompt}
        onChange={(e) => onChange({ ...draft, prompt: e.target.value })}
      />
      <ol className="rr-feud-editor-answers">
        {draft.answers.map((a, i) => (
          <li key={i} className="rr-row">
            <input
              className="rr-input"
              aria-label={`Answer ${i + 1}`}
              placeholder={`Answer ${i + 1}`}
              maxLength={MAX_FEUD_ANSWER_CHARS}
              value={a.label}
              onChange={(e) => setAnswer(i, { label: e.target.value })}
            />
            <input
              className="rr-input rr-feud-points"
              type="number"
              inputMode="numeric"
              min={1}
              max={FEUD_POINTS_TOTAL}
              aria-label={`Answer ${i + 1} points`}
              value={Number.isFinite(a.points) ? a.points : ""}
              onChange={(e) => setAnswer(i, { points: e.target.value === "" ? Number.NaN : Math.round(Number(e.target.value)) })}
            />
            <button
              type="button"
              className="rr-icon-button"
              aria-label={`Remove answer ${i + 1}`}
              disabled={draft.answers.length <= 3}
              onClick={() => onChange({ ...draft, answers: draft.answers.filter((_, j) => j !== i) })}
            >
              🗑️
            </button>
          </li>
        ))}
      </ol>
      <div className="rr-row rr-wrap">
        <ArcadeButton
          size="sm"
          variant="neutral"
          disabled={draft.answers.length >= FEUD_BOARD_MAX_ANSWERS}
          onClick={() => onChange({ ...draft, answers: [...draft.answers, { label: "", points: Math.max(1, FEUD_POINTS_TOTAL - total) }] })}
        >
          ➕ Answer
        </ArcadeButton>
        <span className="rr-hint" data-testid="gm-feud-total" data-total={total}>
          {total} / {FEUD_POINTS_TOTAL} points
        </span>
      </div>
      {problem ? <p className="rr-hint">⚠️ {problem}</p> : null}
      <div className="rr-row rr-wrap">
        <ArcadeButton variant="mint" disabled={busy || problem !== null} onClick={onSave}>
          💾 Save board
        </ArcadeButton>
        <button type="button" className="rr-link-button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
