/** GM Studio → 🔥 Survey: completion progress, starter decks, the question editor and Blind-Box-aware responses. */
import { useEffect, useMemo, useState } from "react";
import { ArcadeButton, StickerAvatar, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type {
  SpiceLevel,
  SurveyAnswer,
  SurveyPresetId,
  SurveyQuestion,
  SurveyQuestionInput,
  SurveyQuestionKind,
} from "@rewind-rumble/protocol";
import { friendlyError } from "../../api/client";
import {
  describeAnswer,
  MAX_SCENARIO_CHOICES,
  MAX_SURVEY_CHOICE_CHARS,
  MAX_SURVEY_PROMPT_CHARS,
  MAX_SURVEY_QUESTIONS,
  SURVEY_KIND_META,
} from "../../lib/survey";
import type { GmPanelProps } from "./RosterPanel";
import { FeudBoardsPanel } from "./FeudBoardsPanel";
import { SentenceStartersPanel } from "./SentenceStartersPanel";
import { routedPrompts } from "./moderationPlan";

const SHOW_QUESTIONS = 8;
const MAX_OPEN_WALLS = 6;
const PLAYS = "▶ Plays tonight";
const IMPORT = "CSV import · separate cap";

/** Apply the show's local and shared board limits in draft order. */
export function classifySurvey(questions: SurveyQuestionInput[], answers: SurveyAnswer[], memberIds: string[], importedHotSeatRounds = 0) {
  const roster = new Set(memberIds);
  let openWalls = 0;
  let boards = 0;
  let local = 0;
  const classic: number[] = [];
  const labels: string[] = questions.map((q, index) => {
    const votes = answers.filter((a) => a.questionId === q.id);
    if (q.kind === "open") {
      const writers = new Set(votes.filter((a) => roster.has(a.memberId) && a.customAnswer?.trim()).map((a) => a.memberId));
      if (writers.size < 2) return "Needs answers to play";
      if (openWalls >= MAX_OPEN_WALLS) return "Over cap — won't play";
      openWalls++;
      return PLAYS;
    }
    const imported = q.id?.startsWith("forms-ml-");
    const targets = new Set(votes.map((v) => v.targetMemberId).filter((id) => id && roster.has(id)));
    const board = q.kind === "most-likely" && targets.size >= 2;
    // A verdict needs a decoy. A live Most Likely vote also needs two members.
    let playable = q.kind === "most-likely" ? roster.size >= 2 : q.choices.length >= 2;
    if (q.kind === "scenario") {
      const written = roster.size >= 2 && votes.some((a) => roster.has(a.memberId) && a.customAnswer?.trim());
      const picked = playable && votes.some((a) => a.selectedChoice != null && a.selectedChoice >= 0 && a.selectedChoice < q.choices.length);
      playable = written || picked;
    }
    if (!playable) return "Needs answers to play";
    if (board && boards >= 4) return "Over 4-board cap — won't play";
    if (!imported && local >= SHOW_QUESTIONS) return "Over cap — won't play";
    if (board) boards++;
    else classic.push(index);
    if (imported) return IMPORT;
    local++;
    return PLAYS;
  });

  // The server reserves the bank and all kept boards first, even when a
  // board occurs later in the draft. Imported live polls share the rest.
  const classicBudget = Math.max(0, 22 - Math.min(10, Math.max(0, importedHotSeatRounds)) - boards - openWalls);
  for (const index of classic.slice(classicBudget)) {
    labels[index] = "Over 22-round cap — won't play";
  }
  return labels;
}

/** D-27: the two starter decks are the Cozy and Unhinged prompt banks (`content/survey-presets.json`). */
export const STARTER_DECKS: Record<SurveyPresetId, { spice: SpiceLevel; label: string; emoji: string; blurb: string }> = {
  clean: {
    spice: "cozy",
    label: "Cozy Deck",
    emoji: "🧁",
    blurb: "6 Grandma-safe questions: potluck classics, sleepover sounds, who gets lost at the grocery store.",
  },
  unhinged: {
    spice: "unhinged",
    label: "Unhinged Deck",
    emoji: "🌶️",
    blurb: "11 Family Feud traps: what gets passed around, what a doctor pulls out, who sells feet pics.",
  },
};

/** The starter deck that matches the show's spice level. */
export function presetForSpice(spice: SpiceLevel): SurveyPresetId {
  return spice === "cozy" ? "clean" : "unhinged";
}

const KINDS: SurveyQuestionKind[] = ["wyr", "scenario", "most-likely", "open"];

const TEMPLATES: Record<SurveyQuestionKind, SurveyQuestionInput> = {
  wyr: { kind: "wyr", prompt: "", choices: ["", ""], allowCustomAnswer: false },
  open: { kind: "open", prompt: "", choices: [], allowCustomAnswer: false },
  scenario: { kind: "scenario", prompt: "", choices: ["", "", "", ""], allowCustomAnswer: true },
  "most-likely": { kind: "most-likely", prompt: "", choices: [], allowCustomAnswer: false },
};

/** Reshapes a question's choices when its kind changes. */
function withKind(q: SurveyQuestionInput, kind: SurveyQuestionKind): SurveyQuestionInput {
  const choices =
    kind === "most-likely" || kind === "open"
      ? []
      : kind === "wyr"
        ? [q.choices[0] ?? "", q.choices[1] ?? ""]
        : q.choices.length >= 2
          ? q.choices.slice(0, MAX_SCENARIO_CHOICES)
          : [...q.choices, "", ""].slice(0, 2);
  return { ...q, kind, choices, allowCustomAnswer: kind === "scenario" };
}

const toDraft = (qs: SurveyQuestion[]): SurveyQuestionInput[] => qs.map((q) => ({ ...q, choices: [...q.choices] }));

export function SurveyPanel({ api, overview, setOverview, spice }: GmPanelProps & { spice?: SpiceLevel | null }) {
  const { play } = useArcadeSfx();
  const questions = overview.surveyQuestions;
  const answers = overview.surveyAnswers;
  const [draft, setDraft] = useState<SurveyQuestionInput[]>(() => toDraft(questions));
  // Forms Most Likely To imports have their own pool in ShowDeck.
  const local = draft.filter((q) => !q.id?.startsWith("forms-ml-"));
  const plan = classifySurvey(draft, answers, overview.members.map((m) => m.id), (overview.importedHotSeatRounds ?? 0) + routedPrompts(overview.prompts ?? [], overview.members).length);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pendingPreset, setPendingPreset] = useState<SurveyPresetId | null>(null);
  const [pendingClear, setPendingClear] = useState(false);
  const [peeked, setPeeked] = useState<Set<string>>(new Set());
  const blind = overview.blindBoxMode;

  // Follow the server's deck while the GM has no unsaved edits.
  useEffect(() => {
    if (!dirty) setDraft(toDraft(questions));
  }, [questions, dirty]);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3000);
  };

  const edit = (fn: (d: SurveyQuestionInput[]) => SurveyQuestionInput[]) => {
    setDraft((d) => fn(d.map((q) => ({ ...q, choices: [...q.choices] }))));
    setDirty(true);
  };
  const editAt = (i: number, fn: (q: SurveyQuestionInput) => SurveyQuestionInput) => edit((d) => d.map((q, j) => (j === i ? fn(q) : q)));

  /** A request starts: the last one's banners and any open confirm go. */
  const begin = () => {
    setBusy(true);
    setError(null);
    setToast(null);
    setPendingClear(false);
    setPendingPreset(null);
  };

  const save = async () => {
    begin();
    try {
      setOverview(await api.gm.saveSurveyQuestions({ questions: draft }));
      setDirty(false);
      play("success");
      flash("Survey questions saved! 🎉");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const loadPreset = async (preset: SurveyPresetId) => {
    begin();
    try {
      setOverview(await api.gm.loadSurveyPreset(preset));
      setDirty(false);
      play("success");
      flash(`${STARTER_DECKS[preset].label} loaded! ${STARTER_DECKS[preset].emoji}`);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const askPreset = (preset: SurveyPresetId) => {
    setPendingClear(false);
    setPendingPreset(preset);
  };

  /** DER-181: an unsaved deck clears at once; a saved one (or one with answers) asks first. */
  const askClear = () => {
    setPendingPreset(null);
    if (questions.length > 0 || answers.length > 0) {
      setPendingClear(true);
      return;
    }
    setDraft([]);
    setDirty(false);
  };

  const clearAll = async () => {
    begin();
    try {
      setOverview(await api.gm.saveSurveyQuestions({ questions: [] }));
      setDraft([]);
      setDirty(false);
      // A starter deck loaded again has the same question ids: its answers start hidden.
      setPeeked(new Set());
      play("success");
      flash("Survey questions cleared");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleBlind = async () => {
    try {
      setOverview(await api.gm.updateSettings({ blindBoxMode: !blind }));
      setPeeked(new Set());
      play("click");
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

  const nameOf = (id: string) => overview.members.find((m) => m.id === id)?.name;
  const perMember = useMemo(
    () =>
      overview.members.map((m) => ({
        member: m,
        count: questions.filter((q) => answers.some((a) => a.memberId === m.id && a.questionId === q.id)).length,
      })),
    [overview.members, questions, answers],
  );
  const started = perMember.filter((p) => p.count > 0).length;
  const finished = perMember.filter((p) => questions.length > 0 && p.count === questions.length).length;

  return (
    <div className="rr-stack-lg">
      {toast ? <ToastBanner tone="success" title={toast} /> : null}
      {error ? <ToastBanner tone="error" title="Couldn't save the survey" description={error} /> : null}

      <ToyCard padding="md" className="rr-survey-progress" role="region" aria-label="Survey progress">
        <div className="rr-row rr-wrap">
          <h3 className="rr-h3" style={{ margin: 0 }}>
            🔥 {started} / {overview.members.length} players answered
          </h3>
          <ToyBadge variant={finished && finished === overview.members.length ? "mint" : "sunbeam"}>
            🏁 {finished} finished all {questions.length}
          </ToyBadge>
          <ToyBadge variant="sky">🗳️ {answers.length} answers total</ToyBadge>
        </div>
        {perMember.length > 0 ? (
          <ul className="rr-survey-players" aria-label="Answers per player">
            {perMember.map(({ member, count }) => (
              <li key={member.id} data-done={questions.length > 0 && count === questions.length}>
                <StickerAvatar
                  name={member.name}
                  color={member.avatar.bodyColor}
                  imageUrl={api.gm.memberSelfieUrl(member)}
                  size={36}
                />
                <span>{member.name}</span>
                <strong>
                  {count}/{questions.length}
                </strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rr-hint">Add players on the Roster tab, then send them their invite links.</p>
        )}
      </ToyCard>

      <ToyCard padding="md" role="region" aria-label="Starter decks">
        <h3 className="rr-h3" style={{ marginTop: 0 }}>
          🃏 Starter decks
        </h3>
        <div className="rr-survey-presets">
          {(Object.keys(STARTER_DECKS) as SurveyPresetId[]).map((id) => (
            <div key={id} className="rr-survey-preset" data-preset={id} data-matches-spice={spice ? presetForSpice(spice) === id : undefined}>
              <ArcadeButton
                variant={id === "unhinged" ? "coral" : "mint"}
                size="lg"
                fullWidth
                disabled={busy}
                onClick={() => (answers.length > 0 || dirty ? askPreset(id) : void loadPreset(id))}
              >
                {STARTER_DECKS[id].emoji} Load {STARTER_DECKS[id].label}
              </ArcadeButton>
              <p className="rr-hint">
                {spice && presetForSpice(spice) === id ? <ToyBadge variant="sunbeam">Matches the {STARTER_DECKS[id].label.split(" ")[0]} spice</ToyBadge> : null}{" "}
                {STARTER_DECKS[id].blurb}
              </p>
            </div>
          ))}
        </div>
        {pendingPreset ? (
          <div className="rr-survey-confirm" role="alert">
            <p style={{ margin: 0 }}>
              Replace the deck with the <strong>{STARTER_DECKS[pendingPreset].label}</strong>? Answers to questions that aren't in it
              will be deleted{dirty ? ", and your unsaved edits are lost" : ""}.
            </p>
            <div className="rr-row rr-wrap">
              <ArcadeButton variant="coral" disabled={busy} onClick={() => void loadPreset(pendingPreset)}>
                Yes, load it
              </ArcadeButton>
              <ArcadeButton variant="neutral" disabled={busy} onClick={() => setPendingPreset(null)}>
                Keep my deck
              </ArcadeButton>
            </div>
          </div>
        ) : null}
      </ToyCard>

      <ToyCard padding="md" role="region" aria-label="Question editor">
        <div className="rr-row rr-wrap">
          <h3 className="rr-h3" style={{ margin: 0 }}>
            ✏️ Question editor ({draft.length})
          </h3>
          <span className="rr-spacer" />
          {dirty ? <ToyBadge variant="sunbeam">Unsaved changes</ToyBadge> : <ToyBadge variant="mint">✓ Saved</ToyBadge>}
        </div>
        <p className="rr-hint">
          Edit, reorder or delete questions, then press <strong>Save questions</strong>. Players see the new deck the next time
          their page loads. Answers to deleted questions (or picks that no longer fit) are removed.
        </p>
        <ToyBadge variant="sky">
          Plays up to {SHOW_QUESTIONS} {draft.some((q) => q.kind === "open") ? `classic + ${MAX_OPEN_WALLS} open walls` : "local questions"} ({plan.filter((label) => label === PLAYS).length} of {local.length} will play)
        </ToyBadge>
        <ol className="rr-survey-editor">
          {draft.map((q, i) => (
            <QuestionEditor
              key={q.id ?? `new-${i}`}
              n={i + 1}
              count={draft.length}
              playLabel={plan[i]}
              q={q}
              onChange={(fn) => editAt(i, fn)}
              onMove={(delta) =>
                edit((d) => {
                  const [item] = d.splice(i, 1);
                  d.splice(i + delta, 0, item);
                  return d;
                })
              }
              onDelete={() => edit((d) => d.filter((_, j) => j !== i))}
            />
          ))}
        </ol>
        <div className="rr-row rr-wrap">
          {KINDS.map((k) => (
            <ArcadeButton
              key={k}
              variant="neutral"
              disabled={draft.length >= MAX_SURVEY_QUESTIONS}
              onClick={() => edit((d) => [...d, structuredClone(TEMPLATES[k])])}
            >
              ➕ {SURVEY_KIND_META[k].label}
            </ArcadeButton>
          ))}
        </div>
        <div className="rr-row rr-wrap" style={{ marginTop: 12 }}>
          <ArcadeButton variant="mint" size="lg" disabled={!dirty || busy} onClick={() => void save()}>
            💾 Save questions
          </ArcadeButton>
          <ArcadeButton
            variant="coral"
            data-testid="gm-survey-clear-all"
            disabled={busy || (draft.length === 0 && questions.length === 0)}
            onClick={askClear}
          >
            🗑️ Clear all
          </ArcadeButton>
          {dirty ? (
            <button
              type="button"
              className="rr-link-button"
              onClick={() => {
                setDraft(toDraft(questions));
                setDirty(false);
              }}
            >
              Discard changes
            </button>
          ) : null}
        </div>
        {pendingClear ? (
          <div className="rr-survey-confirm" role="alert" data-testid="gm-survey-clear-confirm">
            <p style={{ margin: 0 }}>
              Clear <strong>every survey question</strong>? Their answers ({answers.length}) will be deleted
              {dirty ? ", and your unsaved edits are lost" : ""}.
            </p>
            <div className="rr-row rr-wrap">
              <ArcadeButton variant="coral" disabled={busy} onClick={() => void clearAll()}>
                Yes, clear all
              </ArcadeButton>
              <ArcadeButton variant="neutral" disabled={busy} onClick={() => setPendingClear(false)}>
                Keep my questions
              </ArcadeButton>
            </div>
          </div>
        ) : null}
      </ToyCard>

      <FeudBoardsPanel api={api} spice={spice} />
      <SentenceStartersPanel api={api} spice={spice} />

      <ToyCard padding="md" className="rr-blind-toggle" data-on={blind}>
        <div>
          <h3 className="rr-h3" style={{ margin: 0 }}>
            🙈 Blind Box Mode {blind ? "is ON" : "is off"}
          </h3>
          <p className="rr-hint" style={{ margin: 0 }}>
            Hides every answer below so you stay surprised on game night. “Peek” opens one question at a time.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={blind}
          aria-label="Blind Box Mode"
          className="rr-switch"
          data-on={blind}
          onClick={() => void toggleBlind()}
        >
          <span />
        </button>
      </ToyCard>

      <section className="rr-stack" aria-label="Responses">
        <h3 className="rr-h3" style={{ margin: 0 }}>
          🗳️ Responses
        </h3>
        {questions.map((q, i) => {
          const list = answers.filter((a) => a.questionId === q.id);
          const hidden = blind && !peeked.has(q.id);
          return (
            <ToyCard key={q.id} padding="sm" className="rr-survey-response" role="group" aria-label={`Responses to question ${i + 1}`}>
              <div className="rr-row rr-wrap">
                <ToyBadge variant="neutral">
                  {SURVEY_KIND_META[q.kind].emoji} {i + 1}
                </ToyBadge>
                <strong className="rr-survey-response-prompt">{q.prompt}</strong>
                <span className="rr-spacer" />
                <ToyBadge variant={list.length ? "sky" : "neutral"}>
                  {list.length} answer{list.length === 1 ? "" : "s"}
                </ToyBadge>
                {blind && list.length > 0 ? (
                  <button type="button" className="rr-link-button" onClick={() => peek(q.id)}>
                    {hidden ? "👀 Peek" : "🙈 Hide again"}
                  </button>
                ) : null}
              </div>
              {list.length === 0 ? null : hidden ? (
                <div className="rr-survey-answers" data-blurred="true" aria-label="Answers hidden in Blind Box Mode">
                  {list.map((a) => (
                    <div key={a.memberId} className="rr-survey-answer-blur" aria-hidden>
                      <span />
                      <span />
                    </div>
                  ))}
                  <p className="rr-survey-blur-label">🙈 Hidden in Blind Box Mode</p>
                </div>
              ) : (
                <ul className="rr-survey-answers" data-blurred="false">
                  {list.map((a) => (
                    <AnswerRow key={a.memberId} a={a} q={q} nameOf={nameOf} />
                  ))}
                </ul>
              )}
            </ToyCard>
          );
        })}
      </section>
    </div>
  );
}

function AnswerRow({ a, q, nameOf }: { a: SurveyAnswer; q: SurveyQuestion; nameOf: (id: string) => string | undefined }) {
  return (
    <li>
      <strong>{a.memberName}:</strong> <span>{describeAnswer(q, a, nameOf)}</span>
      {a.note ? <em className="rr-survey-answer-note"> — “{a.note}”</em> : null}
    </li>
  );
}

function QuestionEditor({
  playLabel,
  n,
  count,
  q,
  onChange,
  onMove,
  onDelete,
}: {
  playLabel: string;
  n: number;
  count: number;
  q: SurveyQuestionInput;
  onChange: (fn: (q: SurveyQuestionInput) => SurveyQuestionInput) => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
}) {
  return (
    <li className="rr-survey-edit" data-kind={q.kind} role="group" aria-label={`Question ${n}`}>
      <ToyBadge variant={playLabel === PLAYS ? "mint" : "neutral"}>{playLabel}</ToyBadge>
      <div className="rr-row rr-wrap">
        <span className="rr-survey-num">#{n}</span>
        <select
          className="rr-input rr-select"
          aria-label={`Question ${n} type`}
          value={q.kind}
          onChange={(e) => onChange((x) => withKind(x, e.target.value as SurveyQuestionKind))}
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {SURVEY_KIND_META[k].emoji} {SURVEY_KIND_META[k].label}
            </option>
          ))}
        </select>
        <span className="rr-spacer" />
        <button type="button" className="rr-icon-button" aria-label={`Move question ${n} up`} disabled={n === 1} onClick={() => onMove(-1)}>
          ⬆️
        </button>
        <button type="button" className="rr-icon-button" aria-label={`Move question ${n} down`} disabled={n === count} onClick={() => onMove(1)}>
          ⬇️
        </button>
        <button type="button" className="rr-icon-button" aria-label={`Delete question ${n}`} onClick={onDelete}>
          🗑️
        </button>
      </div>
      <textarea
        className="rr-input rr-textarea"
        rows={2}
        maxLength={MAX_SURVEY_PROMPT_CHARS}
        aria-label={`Question ${n} prompt`}
        placeholder={q.kind === "open" ? "What was your highlight of 2026?" : q.kind === "most-likely" ? "Who is most likely to…?" : q.kind === "wyr" ? "Would you rather … OR …?" : "You're stuck in… What's your move?"}
        value={q.prompt}
        onChange={(e) => onChange((x) => ({ ...x, prompt: e.target.value }))}
      />
      {q.kind === "open" ? (
        <p className="rr-hint">✍️ Players type one short answer (1–140 chars) — no choices needed.</p>
      ) : q.kind === "most-likely" ? (
        <p className="rr-hint" style={{ margin: 0 }}>
          👉 Players tap a family member's face — no choices needed.
        </p>
      ) : (
        <div className="rr-survey-choices">
          {q.choices.map((c, ci) => (
            <div key={ci} className="rr-row">
              <input
                className="rr-input"
                maxLength={MAX_SURVEY_CHOICE_CHARS}
                aria-label={`Question ${n} choice ${ci + 1}`}
                placeholder={`Choice ${ci + 1}`}
                value={c}
                onChange={(e) => onChange((x) => ({ ...x, choices: x.choices.map((v, j) => (j === ci ? e.target.value : v)) }))}
              />
              {q.kind === "scenario" && q.choices.length > 2 ? (
                <button
                  type="button"
                  className="rr-icon-button"
                  aria-label={`Remove question ${n} choice ${ci + 1}`}
                  onClick={() => onChange((x) => ({ ...x, choices: x.choices.filter((_, j) => j !== ci) }))}
                >
                  ✖️
                </button>
              ) : null}
            </div>
          ))}
          {q.kind === "scenario" ? (
            <div className="rr-row rr-wrap">
              {q.choices.length < MAX_SCENARIO_CHOICES ? (
                <button type="button" className="rr-link-button" onClick={() => onChange((x) => ({ ...x, choices: [...x.choices, ""] }))}>
                  ➕ Add a choice
                </button>
              ) : null}
              <label className="rr-check">
                <input
                  type="checkbox"
                  checked={q.allowCustomAnswer}
                  aria-label={`Question ${n} allows a written answer`}
                  onChange={(e) => onChange((x) => ({ ...x, allowCustomAnswer: e.target.checked }))}
                />
                ✏️ Allow “Write my own!”
              </label>
            </div>
          ) : null}
        </div>
      )}
    </li>
  );
}
