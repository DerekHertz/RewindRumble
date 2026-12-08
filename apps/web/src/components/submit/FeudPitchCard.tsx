/**
 * DER-76 /submit: an optional "Pitch a Family Feud round" card. A player writes a survey question plus 3–5 answers,
 * most popular first; the GM approves it in GM Studio, and on game night the author watches (their buzzer is locked).
 * Only this player's own pitches are listed, and only they can edit or delete them (the server checks the token).
 */
import { useState } from "react";
import { ArcadeButton, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import { FEUD_PITCH_MAX_ANSWERS, FEUD_PITCH_MIN_ANSWERS, type FeudBoard } from "@rewind-rumble/protocol";
import { friendlyError, type SubmitApi } from "../../api/client";
import { MAX_FEUD_ANSWER_CHARS, MAX_FEUD_PROMPT_CHARS, pitchAnswers, pitchProblem } from "../../lib/feudBoards";

interface Draft {
  /** `null` = a new pitch. */
  id: string | null;
  prompt: string;
  answers: string[];
}

const blank = (): Draft => ({ id: null, prompt: "", answers: Array.from({ length: FEUD_PITCH_MIN_ANSWERS }, () => "") });

export function FeudPitchCard({
  token,
  api,
  pitches,
  onPitchesChange,
}: {
  token: string;
  api: SubmitApi;
  pitches: FeudBoard[];
  onPitchesChange: (p: FeudBoard[]) => void;
}) {
  const { play } = useArcadeSfx();
  const [draft, setDraft] = useState<Draft>(blank);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const problem = pitchProblem(draft.prompt, draft.answers);

  const submit = async () => {
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const req = { prompt: draft.prompt.trim(), answers: pitchAnswers(draft.answers) };
      const saved = draft.id ? await api.updateFeudPitch(token, draft.id, req) : await api.pitchFeudBoard(token, req);
      onPitchesChange(draft.id ? pitches.map((p) => (p.id === saved.id ? saved : p)) : [...pitches, saved]);
      setDraft(blank());
      setJustSaved(true);
      play("success");
      setTimeout(() => setJustSaved(false), 2500);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (p: FeudBoard) => {
    try {
      await api.deleteFeudPitch(token, p.id);
      onPitchesChange(pitches.filter((x) => x.id !== p.id));
      if (draft.id === p.id) setDraft(blank());
      play("click");
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const setAnswer = (i: number, value: string) => setDraft((d) => ({ ...d, answers: d.answers.map((a, j) => (j === i ? value : a)) }));

  return (
    <ToyCard padding="md" accent="sunbeam" className="rr-prompt-card rr-feud-pitch" data-testid="submit-feud-pitch">
      <div className="rr-prompt-head">
        <span className="rr-prompt-emoji" aria-hidden style={{ background: "var(--rr-sunbeam)" }}>
          🔔
        </span>
        <div>
          <h3 className="rr-h3" style={{ margin: 0 }}>
            Pitch a Family Feud round <span className="rr-muted">(optional)</span>
          </h3>
          <p className="rr-hint" style={{ margin: 0 }}>
            “We surveyed the family…” Write the question and {FEUD_PITCH_MIN_ANSWERS}–{FEUD_PITCH_MAX_ANSWERS} answers, most popular first. If the
            host picks it, you'll sit that round out and watch everyone squirm. 👀
          </p>
        </div>
      </div>
      <textarea
        className="rr-input rr-textarea"
        rows={2}
        maxLength={MAX_FEUD_PROMPT_CHARS}
        value={draft.prompt}
        placeholder="Name something Uncle Ray always brings to Thanksgiving"
        aria-label="Your Family Feud question"
        onChange={(e) => setDraft((d) => ({ ...d, prompt: e.target.value }))}
      />
      <ol className="rr-feud-pitch-answers">
        {draft.answers.map((a, i) => (
          <li key={i} className="rr-row">
            <input
              className="rr-input"
              maxLength={MAX_FEUD_ANSWER_CHARS}
              value={a}
              placeholder={i === 0 ? "#1 answer (most popular)" : `#${i + 1} answer`}
              aria-label={`Answer ${i + 1}`}
              onChange={(e) => setAnswer(i, e.target.value)}
            />
            {draft.answers.length > FEUD_PITCH_MIN_ANSWERS ? (
              <button
                type="button"
                className="rr-icon-button"
                aria-label={`Remove answer ${i + 1}`}
                onClick={() => setDraft((d) => ({ ...d, answers: d.answers.filter((_, j) => j !== i) }))}
              >
                ✖️
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      {draft.answers.length < FEUD_PITCH_MAX_ANSWERS ? (
        <button type="button" className="rr-link-button" onClick={() => setDraft((d) => ({ ...d, answers: [...d.answers, ""] }))}>
          ➕ Add an answer
        </button>
      ) : null}
      {error ? <p className="rr-error">{error}</p> : null}
      <ArcadeButton variant="sunbeam" size="lg" fullWidth disabled={saving} onClick={submit}>
        {saving ? "Sending…" : draft.id ? "💾 Save my changes" : justSaved ? "✅ Pitched! Another one?" : "Pitch it 🔔"}
      </ArcadeButton>
      {draft.id ? (
        <button type="button" className="rr-link-button" onClick={() => setDraft(blank())}>
          Cancel editing
        </button>
      ) : null}
      {pitches.length > 0 ? (
        <ul className="rr-answer-list" aria-label="Your Family Feud pitches" data-testid="submit-feud-pitches">
          {pitches.map((p) => (
            <li key={p.id} data-board-id={p.id}>
              <span>
                “{p.prompt}” <em>— {p.answers.map((a) => a.label).join(" · ")}</em>{" "}
                <ToyBadge variant={p.approved ? "mint" : "neutral"} size="sm">
                  {p.approved ? "✓ Approved" : "Waiting for the host"}
                </ToyBadge>
              </span>
              <span className="rr-row">
                <button
                  type="button"
                  className="rr-icon-button"
                  aria-label="Edit this pitch"
                  onClick={() => setDraft({ id: p.id, prompt: p.prompt, answers: p.answers.map((a) => a.label) })}
                >
                  ✏️
                </button>
                <button type="button" className="rr-icon-button" aria-label="Delete this pitch" onClick={() => void remove(p)}>
                  🗑️
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {justSaved ? <ToastBanner tone="success" title="Pitched! 🔔" /> : null}
    </ToyCard>
  );
}
