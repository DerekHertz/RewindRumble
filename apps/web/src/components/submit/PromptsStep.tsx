import { useState } from "react";
import { ArcadeButton, ToastBanner, ToyCard, useArcadeSfx, type ArcadeVariant } from "@rewind-rumble/design-system";
import type { PromptCategory, PromptSubmission, SubmitSessionResponse } from "@rewind-rumble/protocol";
import { friendlyError, type SubmitApi } from "../../api/client";

export interface PromptCardDef {
  category: PromptCategory;
  emoji: string;
  title: string;
  helper: string;
  placeholder: string;
  accent: ArcadeVariant;
  /** Label for the tap-to-pick family member selector (omitted = no selector). */
  pickLabel?: string;
}

export const PROMPT_CARDS: PromptCardDef[] = [
  {
    category: "quote",
    emoji: "💬",
    title: "Funny Quote Someone Said",
    helper: "The line everyone still repeats.",
    placeholder: "\"I don't need GPS, I have instincts.\"",
    accent: "sky",
    pickLabel: "Who said it?",
  },
  {
    category: "brag-or-disaster",
    emoji: "🏆",
    title: "Tiny 2026 Brag or Disaster",
    helper: "A small win or a glorious fail from your year.",
    placeholder: "I finally beat Dad at chess… then burned the toast.",
    accent: "sunbeam",
  },
  {
    category: "award-nomination",
    emoji: "🎖️",
    title: "Nominate Someone for a Goofy Award",
    helper: "Make up the award, pick the winner!",
    placeholder: "Most Likely to Fall Asleep During a Movie",
    accent: "lavender",
    pickLabel: "Who wins it?",
  },
  {
    category: "inside-joke",
    emoji: "🤫",
    title: "Inside Joke",
    helper: "Just a few words — we'll know.",
    placeholder: "The Great Lasagna Incident",
    accent: "mint",
  },
];

export interface PromptsStepProps {
  token: string;
  api: SubmitApi;
  session: SubmitSessionResponse;
  myPrompts: PromptSubmission[];
  onPromptsChange: (prompts: PromptSubmission[]) => void;
}

export function PromptsStep({ token, api, session, myPrompts, onPromptsChange }: PromptsStepProps) {
  return (
    <div className="rr-prompt-grid">
      {PROMPT_CARDS.map((card) => (
        <PromptCard
          key={card.category}
          card={card}
          token={token}
          api={api}
          familyChoices={session.familyChoices}
          myPrompts={myPrompts}
          onPromptsChange={onPromptsChange}
          year={session.year}
        />
      ))}
    </div>
  );
}

function PromptCard({
  card,
  token,
  api,
  familyChoices,
  myPrompts,
  onPromptsChange,
  year,
}: {
  card: PromptCardDef;
  token: string;
  api: SubmitApi;
  familyChoices: SubmitSessionResponse["familyChoices"];
  myPrompts: PromptSubmission[];
  onPromptsChange: (p: PromptSubmission[]) => void;
  year: number;
}) {
  const { play } = useArcadeSfx();
  const [answer, setAnswer] = useState("");
  const [about, setAbout] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const mine = myPrompts.filter((p) => p.category === card.category);
  const title = card.title.replace("2026", String(year));
  const nameOf = (id: string | null | undefined) => familyChoices.find((f) => f.id === id)?.name;

  const submit = async () => {
    if (!answer.trim()) {
      setError("Type a few words first. 🙂");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await api.createPrompt(token, {
        category: card.category,
        promptText: title,
        answerText: answer.trim(),
        aboutMemberId: card.pickLabel ? about : null,
      });
      onPromptsChange([...myPrompts, created]);
      setAnswer("");
      setAbout(null);
      setJustSaved(true);
      play("success");
      setTimeout(() => setJustSaved(false), 2500);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (p: PromptSubmission) => {
    try {
      await api.deletePrompt(token, p.id);
      onPromptsChange(myPrompts.filter((x) => x.id !== p.id));
      play("click");
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  return (
    <ToyCard padding="md" accent={card.accent} className="rr-prompt-card" data-category={card.category}>
      <div className="rr-prompt-head">
        <span className="rr-prompt-emoji" aria-hidden style={{ background: `var(--rr-${card.accent})` }}>
          {card.emoji}
        </span>
        <div>
          <h3 className="rr-h3" style={{ margin: 0 }}>
            {title}
          </h3>
          <p className="rr-hint" style={{ margin: 0 }}>
            {card.helper}
          </p>
        </div>
      </div>
      <textarea
        className="rr-input rr-textarea"
        rows={2}
        maxLength={280}
        value={answer}
        placeholder={card.placeholder}
        aria-label={title}
        onChange={(e) => setAnswer(e.target.value)}
      />
      {card.pickLabel ? (
        <div>
          <p className="rr-label" style={{ marginBottom: 8 }}>
            {card.pickLabel} <span className="rr-muted">(tap one, optional)</span>
          </p>
          <div className="rr-chips" role="radiogroup" aria-label={card.pickLabel}>
            {familyChoices.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={about === f.id}
                className="rr-chip"
                data-selected={about === f.id}
                onClick={() => setAbout((cur) => (cur === f.id ? null : f.id))}
              >
                {f.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {error ? <p className="rr-error">{error}</p> : null}
      <ArcadeButton variant={card.accent} size="lg" fullWidth disabled={saving} onClick={submit}>
        {saving ? "Sending…" : justSaved ? "✅ Got it! Add another?" : "Send it in ✨"}
      </ArcadeButton>
      {mine.length > 0 ? (
        <ul className="rr-answer-list" aria-label="Your answers">
          {mine.map((p) => (
            <li key={p.id}>
              <span>
                “{p.answerText}”{p.aboutMemberId && nameOf(p.aboutMemberId) ? <em> — {nameOf(p.aboutMemberId)}</em> : null}
              </span>
              <button type="button" className="rr-icon-button" aria-label="Delete this answer" onClick={() => remove(p)}>
                🗑️
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {justSaved ? <ToastBanner tone="success" title="Saved! 🎉" /> : null}
    </ToyCard>
  );
}
