/**
 * DER-79 GM Studio → 🔥 Survey → Finish the Sentence Starters: review player pitches (approve / bench), toggle or edit
 * any starter (a built-in keeps the edit as an override; Restore undoes it), add your own, delete pitches and your own.
 * Up to 3 approved starters play in Act 4 (player pitches first, then the GM's, then the built-ins of the show's spice).
 */
import { useEffect, useState } from "react";
import { ArcadeButton, ToyBadge, ToyCard } from "@rewind-rumble/design-system";
import { SENTENCE_STARTER_MAX_CHARS, type SentenceStarterListItem, type SentenceStartersResponse, type SpiceLevel } from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../../api/client";
import { BuiltinsToggle, keepDraft } from "./BuiltinsToggle";
import { normalizeStarter, STARTER_BLANK, starterProblem } from "../../lib/sentenceStarters";

/** Starters a show plays at most (`MAX_SHOW_STARTERS`). */
export const SHOW_STARTERS = 3;

const SOURCE_LABEL: Record<SentenceStarterListItem["source"], string> = { player: "Player pitch", gm: "GM starter", builtin: "Built-in" };

/** The starters a show would play right now, in deck order (the server's `show_starters`). */
export function playingStarterIds(starters: SentenceStarterListItem[], spice: SpiceLevel | null | undefined, includeBuiltins = true): string[] {
  const order = ["player", "gm", "builtin"] as const;
  const fits = (s: SentenceStarterListItem) => s.source !== "builtin" || (includeBuiltins && (!s.spice || !spice || s.spice === spice));
  return order.flatMap((src) => starters.filter((s) => s.source === src && s.approved && fits(s))).slice(0, SHOW_STARTERS).map((s) => s.id);
}

interface Draft {
  /** `null` = a new starter. */
  id: string | null;
  text: string;
}

export function SentenceStartersPanel({ api, spice }: { api: ApiClient; spice?: SpiceLevel | null }) {
  const [starters, setStarters] = useState<SentenceStarterListItem[] | null>(null);
  const [includeBuiltins, setIncludeBuiltins] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (r: SentenceStartersResponse) => {
    setStarters(r.starters);
    setIncludeBuiltins(r.includeBuiltins);
    setDraft((d) => keepDraft(d, r.starters, r.includeBuiltins));
  };

  useEffect(() => {
    let live = true;
    api.gm
      .listSentenceStarters()
      .then((r) => live && apply(r))
      .catch((e: unknown) => live && setError(friendlyError(e)));
    return () => {
      live = false;
    };
  }, [api]);

  const run = async (fn: () => Promise<SentenceStartersResponse>, after?: () => void) => {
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

  const save = (d: Draft) =>
    run(() => (d.id ? api.gm.updateSentenceStarter(d.id, { text: d.text }) : api.gm.createSentenceStarter({ text: d.text })), () => setDraft(null));

  const playing = new Set(playingStarterIds(starters ?? [], spice, includeBuiltins));
  const shown = (starters ?? []).filter((s) => includeBuiltins || s.source !== "builtin");
  const builtins = (starters ?? []).filter((s) => s.source === "builtin").length;
  // Pitches to review first, then the rest in the server's order.
  const list = [...shown].sort((a, b) => Number(b.source === "player") - Number(a.source === "player"));
  const pending = list.filter((s) => s.source === "player" && !s.approved).length;

  return (
    <ToyCard padding="md" role="region" aria-label="Finish the Sentence Starters" data-testid="gm-sentence-starters">
      <div className="rr-row rr-wrap">
        <h3 className="rr-h3" style={{ margin: 0 }}>
          ✍️ Finish the Sentence Starters {starters ? `(${shown.length})` : ""}
        </h3>
        <span className="rr-spacer" />
        {pending > 0 ? <ToyBadge variant="sunbeam">{pending} pitch{pending === 1 ? "" : "es"} to review</ToyBadge> : null}
      </div>
      <p className="rr-hint">
        Up to {SHOW_STARTERS} approved starters play in Act 4: player pitches first, then yours, then the built-ins. Everyone types an
        ending on their phone, then votes for the funniest. Use ____ for the blank.
      </p>
      {error ? (
        <p className="rr-error" role="alert">
          {error}
        </p>
      ) : null}
      {starters ? (
        <BuiltinsToggle
          noun="starters"
          on={includeBuiltins}
          count={builtins}
          disabled={busy}
          testId="gm-sentence-builtins-toggle"
          onToggle={() => void run(() => api.gm.setSentenceStarterBuiltins(!includeBuiltins))}
        />
      ) : null}
      {!starters ? (
        <p className="rr-hint">Loading starters…</p>
      ) : (
        <ol className="rr-feud-boards" data-testid="gm-sentence-starter-list">
          {list.map((s) =>
            draft?.id === s.id ? (
              <li key={s.id}>
                <StarterEditor draft={draft} busy={busy} onChange={setDraft} onSave={() => void save(draft)} onCancel={() => setDraft(null)} />
              </li>
            ) : (
              <li
                key={s.id}
                className="rr-feud-board"
                data-starter-id={s.id}
                data-source={s.source}
                data-approved={s.approved}
                data-playing={playing.has(s.id) || undefined}
              >
                <div className="rr-row rr-wrap">
                  <ToyBadge variant={s.source === "player" ? "sky" : s.source === "gm" ? "mint" : "neutral"}>{SOURCE_LABEL[s.source]}</ToyBadge>
                  {s.spice ? <ToyBadge variant={s.spice === "cozy" ? "mint" : "coral"}>{s.spice === "cozy" ? "🧁 Cozy" : "🌶️ Unhinged"}</ToyBadge> : null}
                  {s.authorName ? <span className="rr-hint">by {s.authorName}</span> : null}
                  {s.edited ? <ToyBadge variant="sunbeam">Edited</ToyBadge> : null}
                  {playing.has(s.id) ? <ToyBadge variant="coral">▶ Plays tonight</ToyBadge> : null}
                  <span className="rr-spacer" />
                  <label className="rr-feud-approve">
                    <input
                      type="checkbox"
                      checked={s.approved}
                      disabled={busy}
                      onChange={(e) => void run(() => api.gm.updateSentenceStarter(s.id, { approved: e.target.checked }))}
                    />{" "}
                    Approved
                  </label>
                </div>
                <p className="rr-feud-board-prompt">{s.text}</p>
                <div className="rr-row rr-wrap">
                  <ArcadeButton size="sm" variant="neutral" disabled={busy || draft !== null} onClick={() => setDraft({ id: s.id, text: s.text })}>
                    ✏️ Edit
                  </ArcadeButton>
                  {s.source !== "builtin" ? (
                    <ArcadeButton size="sm" variant="coral" disabled={busy} onClick={() => void run(() => api.gm.deleteSentenceStarter(s.id))}>
                      🗑️ Delete
                    </ArcadeButton>
                  ) : s.edited ? (
                    <ArcadeButton size="sm" variant="neutral" disabled={busy} onClick={() => void run(() => api.gm.deleteSentenceStarter(s.id))}>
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
        <StarterEditor draft={draft} busy={busy} onChange={setDraft} onSave={() => void save(draft)} onCancel={() => setDraft(null)} />
      ) : (
        <ArcadeButton variant="mint" disabled={busy || draft !== null || !starters} onClick={() => setDraft({ id: null, text: "" })}>
          ➕ Add a starter
        </ArcadeButton>
      )}
    </ToyCard>
  );
}

function StarterEditor({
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
  const problem = starterProblem(draft.text);
  return (
    <div className="rr-feud-editor" role="group" aria-label={draft.id ? "Edit starter" : "New starter"} data-testid="gm-sentence-editor">
      <input
        className="rr-input"
        aria-label="Sentence starter"
        placeholder="My 2026 toxic trait was ____"
        maxLength={SENTENCE_STARTER_MAX_CHARS}
        value={draft.text}
        onChange={(e) => onChange({ ...draft, text: e.target.value })}
      />
      {problem && draft.text.trim() ? <p className="rr-hint">⚠️ {problem}</p> : null}
      {!problem && !draft.text.includes(STARTER_BLANK) ? (
        <p className="rr-hint" data-testid="gm-sentence-blank-hint">
          No {STARTER_BLANK} blank yet: it saves as “{normalizeStarter(draft.text)}”
        </p>
      ) : null}
      <div className="rr-row rr-wrap">
        <ArcadeButton variant="mint" disabled={busy || problem !== null} onClick={onSave}>
          💾 Save starter
        </ArcadeButton>
        <button type="button" className="rr-link-button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
