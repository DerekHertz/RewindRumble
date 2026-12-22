/**
 * Step 4 of /submit: the Unhinged Survey. One card per question, 1-tap answers that save
 * instantly, an optional write-your-own answer on Scenario cards and a one-line defense box.
 */
import { useEffect, useRef, useState } from "react";
import {
  ArcadeButton,
  ChoiceGrid,
  StickerAvatar,
  ToyBadge,
  ToyCard,
  useArcadeSfx,
  type ArcadeVariant,
  type ChoiceOption,
} from "@rewind-rumble/design-system";
import type { SpiceLevel, SubmitSessionResponse, SurveyAnswer, SurveyQuestion, UpsertSurveyAnswerRequest } from "@rewind-rumble/protocol";
import { friendlyError, type SubmitApi } from "../../api/client";
import { MAX_OPEN_ANSWER_CHARS, MAX_SURVEY_TEXT_CHARS, SURVEY_KIND_META } from "../../lib/survey";

export function clipOpenAnswer(value: string) {
  return Array.from(value).slice(0, MAX_OPEN_ANSWER_CHARS).join("");
}

const ACCENT: Record<SurveyQuestion["kind"], ArcadeVariant> = {
  wyr: "sky",
  scenario: "lavender",
  open: "sunbeam",
  "most-likely": "coral",
};

export interface SurveyStepProps {
  token: string;
  api: SubmitApi;
  session: SubmitSessionResponse;
  answers: SurveyAnswer[];
  onAnswersChange: (answers: SurveyAnswer[]) => void;
}

export function SurveyStep({ token, api, session, answers, onAnswersChange }: SurveyStepProps) {
  const questions = session.surveyQuestions;
  const answered = questions.filter((q) => answers.some((a) => a.questionId === q.id)).length;
  // Keep the latest list for async saves that resolve out of order.
  const latest = useRef(answers);
  latest.current = answers;

  const setAnswer = (questionId: string, answer: SurveyAnswer | null, noteOnly: boolean) => {
    const next = applySavedAnswer(latest.current, questionId, answer, noteOnly);
    latest.current = next;
    onAnswersChange(next);
  };

  if (questions.length === 0) {
    return (
      <ToyCard padding="lg" style={{ textAlign: "center" }}>
        <div style={{ fontSize: 56 }} aria-hidden>
          🫥
        </div>
        <h2 className="rr-h2">No survey questions yet</h2>
        <p className="rr-muted">The game host hasn't set up the survey. Check back later!</p>
      </ToyCard>
    );
  }

  return (
    <div className="rr-survey">
      <ToyCard padding="md" accent="coral" className="rr-survey-intro">
        <h2 className="rr-h2" style={{ margin: 0 }}>
          {surveyHeading(session)}
        </h2>
        <p className="rr-hint" style={{ margin: 0 }}>
          Tap an answer — it saves instantly. Nobody sees your picks until game night.
        </p>
        <div
          className="rr-progress"
          role="progressbar"
          aria-label="Survey progress"
          aria-valuenow={answered}
          aria-valuemin={0}
          aria-valuemax={questions.length}
        >
          <div style={{ width: `${(answered / questions.length) * 100}%` }} />
          <span>
            {answered} / {questions.length} answered{answered === questions.length ? " 🎉" : ""}
          </span>
        </div>
      </ToyCard>
      {questions.map((q, i) => (
        <SurveyCard
          key={q.id}
          n={i + 1}
          total={questions.length}
          question={q}
          answer={answers.find((a) => a.questionId === q.id) ?? null}
          token={token}
          api={api}
          family={session.familyChoices}
          onSaved={(a, noteOnly) => setAnswer(q.id, a, noteOnly)}
        />
      ))}
    </div>
  );
}

function SurveyCard({
  n,
  total,
  question: q,
  answer,
  token,
  api,
  family,
  onSaved,
}: {
  n: number;
  total: number;
  question: SurveyQuestion;
  answer: SurveyAnswer | null;
  token: string;
  api: SubmitApi;
  family: SubmitSessionResponse["familyChoices"];
  /** `noteOnly`: the pick is unchanged, so every saved vote for this question keeps its target. */
  onSaved: (a: SurveyAnswer | null, noteOnly: boolean) => void;
}) {
  const { play } = useArcadeSfx();
  const meta = SURVEY_KIND_META[q.kind];
  const [customMode, setCustomMode] = useState(Boolean(answer?.customAnswer));
  const [custom, setCustom] = useState(answer?.customAnswer ?? "");
  const [note, setNote] = useState(answer?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  const labelId = `rr-survey-q-${q.id}`;
  const savedNote = answer?.note ?? "";
  const noteDirty = note.trim() !== savedNote;
  const customDirty = custom.trim() !== (answer?.customAnswer ?? "");

  const save = async (fields: UpsertSurveyAnswerRequest, sfx: boolean, noteOnly = false) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await api.upsertSurveyAnswer(token, q.id, { note: note.trim() || null, ...fields });
      onSaved(saved, noteOnly);
      setNote(saved.note ?? "");
      if (sfx) play("success");
      setSavedFlash(true);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setSavedFlash(false), 2500);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSaving(false);
    }
  };

  const pickChoice = (id: string) => {
    const idx = Number(id);
    setCustomMode(false);
    if (answer?.selectedChoice === idx) return;
    void save({ selectedChoice: idx }, false);
  };

  const pickMember = (id: string) => {
    if (answer?.targetMemberId === id) return;
    void save({ targetMemberId: id }, false);
  };

  const saveCustom = () => {
    if (!custom.trim()) {
      setError("Type your answer first. 🙂");
      return;
    }
    void save({ customAnswer: custom.trim() }, true);
  };

  const saveNote = () => {
    if (!answer) return;
    void save(notePick(answer), true, true);
  };

  const clear = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.deleteSurveyAnswer(token, q.id);
      onSaved(null, false);
      setCustom("");
      setNote("");
      setCustomMode(false);
      play("click");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSaving(false);
    }
  };

  const choiceOptions: ChoiceOption[] = q.choices.map((c, i) => ({
    id: String(i),
    label: c,
    icon: q.kind === "wyr" ? <span aria-hidden>{i === 0 ? "🅰️" : "🅱️"}</span> : undefined,
  }));
  const memberOptions: ChoiceOption[] = family.map((f) => ({
    id: f.id,
    label: f.name,
    icon: <StickerAvatar name={f.name} size={44} tilt />,
  }));

  return (
    <ToyCard
      padding="md"
      accent={ACCENT[q.kind]}
      className="rr-survey-card"
      data-kind={q.kind}
      data-answered={Boolean(answer)}
      role="region"
      aria-label={`Question ${n} of ${total}`}
    >
      <div className="rr-survey-head">
        <ToyBadge variant={ACCENT[q.kind]}>
          {meta.emoji} {meta.label}
        </ToyBadge>
        <span className="rr-survey-num">
          {n} / {total}
        </span>
        <span className="rr-spacer" />
        {answer ? <ToyBadge variant="mint">✓ Answered</ToyBadge> : null}
      </div>
      <h3 className="rr-h3 rr-survey-prompt" id={labelId}>
        {q.prompt}
      </h3>

      {q.kind === "open" ? (
        <form onSubmit={(e) => {
          e.preventDefault();
          if (!saving && customDirty && custom.trim()) void save({ customAnswer: custom.trim(), note: null }, true);
        }}>
          <input className="rr-input" aria-label="Your answer"
            value={custom} disabled={saving} onChange={(e) => setCustom(clipOpenAnswer(e.target.value))} />
          <small>{[...custom].length} / {MAX_OPEN_ANSWER_CHARS}</small>
          <ArcadeButton type="submit" variant="sunbeam" size="lg" fullWidth disabled={saving || !customDirty || !custom.trim()}>
            {answer && !customDirty ? "✓ Saved" : "Save answer ✨"}
          </ArcadeButton>
        </form>
      ) : q.kind === "most-likely" ? (
        <ChoiceGrid
          label="Tap a family member"
          options={memberOptions}
          value={answer?.targetMemberId ?? null}
          onChange={pickMember}
          columns={2}
          colorMode="uniform"
          variant="neutral"
        />
      ) : (
        <ChoiceGrid
          label={q.kind === "wyr" ? "Pick one" : "Pick your move"}
          options={choiceOptions}
          value={!customMode && answer?.selectedChoice != null ? String(answer.selectedChoice) : null}
          onChange={pickChoice}
          columns={1}
          size={q.kind === "wyr" ? "xl" : "lg"}
        />
      )}

      {q.kind === "scenario" && q.allowCustomAnswer ? (
        <div className="rr-survey-custom" data-on={customMode}>
          <button
            type="button"
            className="rr-survey-custom-toggle"
            aria-pressed={customMode}
            onClick={() => {
              play("click");
              setCustomMode((on) => !on);
              setError(null);
            }}
          >
            ✏️ Or write my own answer
          </button>
          {customMode ? (
            <div className="rr-stack">
              <input
                className="rr-input"
                maxLength={MAX_SURVEY_TEXT_CHARS}
                value={custom}
                placeholder="Something even more unhinged…"
                aria-label="Your own answer"
                onChange={(e) => setCustom(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveCustom();
                }}
              />
              <ArcadeButton variant="lavender" size="lg" fullWidth disabled={saving || (!customDirty && Boolean(answer?.customAnswer))} onClick={saveCustom}>
                {answer?.customAnswer && !customDirty ? "✓ Your answer is saved" : "Save my answer ✨"}
              </ArcadeButton>
            </div>
          ) : null}
        </div>
      ) : null}

      {q.kind !== "open" && <div className="rr-survey-note">
        <label className="rr-label">
          <span>
            {q.kind === "most-likely" ? "🔥 Roast them (optional)" : "🛡️ Defend yourself (optional)"}
          </span>
          <input
            className="rr-input"
            maxLength={MAX_SURVEY_TEXT_CHARS}
            value={note}
            placeholder={answer ? "One line. Make it count." : "Pick an answer first, then add a line"}
            disabled={!answer}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && noteDirty) saveNote();
            }}
          />
        </label>
        {answer && noteDirty ? (
          <ArcadeButton variant="sunbeam" size="lg" disabled={saving} onClick={saveNote}>
            Save note
          </ArcadeButton>
        ) : null}
      </div>}

      <div className="rr-survey-foot">
        <span role="status" className="rr-survey-saved" data-visible={savedFlash || saving}>
          {saving ? "Saving…" : savedFlash ? "Saved ✓" : ""}
        </span>
        <span className="rr-spacer" />
        {answer ? (
          <button type="button" className="rr-link-button" disabled={saving} onClick={() => void clear()}>
            Clear my answer
          </button>
        ) : null}
      </div>
      {error ? <p className="rr-error">{error}</p> : null}
    </ToyCard>
  );
}

/**
 * Save note re-sends exactly the pick on screen (the first saved vote). The server reads that as
 * "note only" and writes the note onto EVERY saved vote for the question, so an imported
 * multi-target Most Likely answer ("Alex or Jordan") keeps both targets.
 */
export function notePick(answer: SurveyAnswer): UpsertSurveyAnswerRequest {
  return { selectedChoice: answer.selectedChoice, customAnswer: answer.customAnswer, targetMemberId: answer.targetMemberId };
}

/**
 * The player's answers after a save. A new pick replaces every row for the question (the server
 * did the same); a note-only save updates the note on each row and keeps all of them.
 */
export function applySavedAnswer(
  answers: SurveyAnswer[],
  questionId: string,
  saved: SurveyAnswer | null,
  noteOnly: boolean,
): SurveyAnswer[] {
  const first = answers.find((a) => a.questionId === questionId);
  const samePick =
    first !== undefined &&
    saved !== null &&
    first.selectedChoice === saved.selectedChoice &&
    first.customAnswer === saved.customAnswer &&
    first.targetMemberId === saved.targetMemberId;
  if (noteOnly && samePick) {
    return answers.map((a) => (a.questionId === questionId ? { ...a, note: saved.note, updatedAt: saved.updatedAt } : a));
  }
  const rest = answers.filter((a) => a.questionId !== questionId);
  return saved ? [...rest, saved] : rest;
}

/** The survey card's heading, in the show's spice (D-27). */
export function surveyHeading(session: Pick<SubmitSessionResponse, "spice" | "surveyQuestions">): string {
  const { emoji, label } = surveyStepMeta(session);
  return `${emoji} ${label === "Unhinged Survey" ? "The Unhinged Survey" : label}`;
}

/**
 * D-27: the survey step wears the show's spice, which the server sends with the /submit session.
 * Demo Mode has no spice setting, so there a deck made only of Cozy starter questions reads as Cozy.
 */
export function surveyStepMeta(
  session: Pick<SubmitSessionResponse, "spice"> & { surveyQuestions: ReadonlyArray<{ id: string }> },
): { label: string; emoji: string; spice: SpiceLevel } {
  const qs = session.surveyQuestions;
  const spice =
    session.spice ?? (qs.length > 0 && qs.every((q) => q.id.startsWith("clean-") || q.id.startsWith("feud-cozy-")) ? "cozy" : "unhinged");
  return spice === "cozy" ? { label: "Cozy Family Survey", emoji: "🧁", spice } : { label: "Unhinged Survey", emoji: "🔥", spice };
}
