/**
 * DER-79 /submit: an optional "Pitch a Finish the Sentence starter" box. A player writes a one-line starter (with a ____
 * for the blank); the GM approves it in GM Studio, and on game night the TV says "Submitted by [Name]". Only this
 * player's own starters are listed, and only they can edit or delete them (the server checks the token).
 */
import { useState } from "react";
import { ArcadeButton, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import { SENTENCE_STARTER_MAX_CHARS, SENTENCE_STARTER_PITCH_LIMIT, type SentenceStarter } from "@rewind-rumble/protocol";
import { friendlyError, type SubmitApi } from "../../api/client";
import { normalizeStarter, starterProblem } from "../../lib/sentenceStarters";

interface Draft {
  /** `null` = a new pitch. */
  id: string | null;
  text: string;
}

const blank = (): Draft => ({ id: null, text: "" });

export function SentencePitchCard({
  token,
  api,
  pitches,
  onPitchesChange,
}: {
  token: string;
  api: SubmitApi;
  pitches: SentenceStarter[];
  onPitchesChange: (p: SentenceStarter[]) => void;
}) {
  const { play } = useArcadeSfx();
  const [draft, setDraft] = useState<Draft>(blank);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const full = !draft.id && pitches.length >= SENTENCE_STARTER_PITCH_LIMIT;

  const submit = async () => {
    const problem = starterProblem(draft.text);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const req = { text: normalizeStarter(draft.text) };
      const saved = draft.id ? await api.updateSentenceStarter(token, draft.id, req) : await api.pitchSentenceStarter(token, req);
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

  const remove = async (p: SentenceStarter) => {
    try {
      await api.deleteSentenceStarter(token, p.id);
      onPitchesChange(pitches.filter((x) => x.id !== p.id));
      if (draft.id === p.id) setDraft(blank());
      play("click");
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  return (
    <ToyCard padding="md" accent="sky" className="rr-prompt-card rr-feud-pitch" data-testid="submit-sentence-pitch">
      <div className="rr-prompt-head">
        <span className="rr-prompt-emoji" aria-hidden style={{ background: "var(--rr-sky)" }}>
          ✍️
        </span>
        <div>
          <h3 className="rr-h3" style={{ margin: 0 }}>
            Pitch a Finish the Sentence <span className="rr-muted">(optional)</span>
          </h3>
          <p className="rr-hint" style={{ margin: 0 }}>
            Start a sentence, leave a ____ for the blank, and the whole family races to finish it. Up to {SENTENCE_STARTER_PITCH_LIMIT}. The TV
            credits you if the host picks it.
          </p>
        </div>
      </div>
      <input
        className="rr-input"
        maxLength={SENTENCE_STARTER_MAX_CHARS}
        value={draft.text}
        placeholder="The real reason Dad hides in the garage: ____"
        aria-label="Your sentence starter"
        data-testid="submit-sentence-input"
        onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
      />
      {error ? <p className="rr-error">{error}</p> : null}
      <ArcadeButton variant="sky" size="lg" fullWidth disabled={saving || full} onClick={submit} data-testid="submit-sentence-send">
        {saving ? "Sending…" : draft.id ? "💾 Save my changes" : full ? "That's 5! Edit one below" : justSaved ? "✅ Pitched! Another one?" : "Pitch it ✍️"}
      </ArcadeButton>
      {draft.id ? (
        <button type="button" className="rr-link-button" onClick={() => setDraft(blank())}>
          Cancel editing
        </button>
      ) : null}
      {pitches.length > 0 ? (
        <ul className="rr-answer-list" aria-label="Your Finish the Sentence starters" data-testid="submit-sentence-pitches">
          {pitches.map((p) => (
            <li key={p.id} data-starter-id={p.id}>
              <span>
                “{p.text}”{" "}
                <ToyBadge variant={p.approved ? "mint" : "neutral"} size="sm">
                  {p.approved ? "✓ Approved" : "Waiting for the host"}
                </ToyBadge>
              </span>
              <span className="rr-row">
                <button type="button" className="rr-icon-button" aria-label="Edit this starter" onClick={() => setDraft({ id: p.id, text: p.text })}>
                  ✏️
                </button>
                <button type="button" className="rr-icon-button" aria-label="Delete this starter" onClick={() => void remove(p)}>
                  🗑️
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {justSaved ? <ToastBanner tone="success" title="Pitched! ✍️" /> : null}
    </ToyCard>
  );
}
