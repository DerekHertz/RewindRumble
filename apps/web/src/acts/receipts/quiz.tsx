/**
 * Quiz parts shared by the choice-round acts (Receipts, Freeze Frame): the TV's answer counter, choice
 * board, tally bars, winners and points strip, and the phone's answer pad. Spoiler-safe by shape: open
 * steps read only `ShowPrompt`; reveal parts take `RevealData`.
 */
import { useState, type FormEvent, type ReactNode } from "react";
import type { AvatarConfig, LobbySnapshot, RevealData, RoundKind, ShowChoice, ShowPrompt, ShowRoomClientMessage } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput, ChoiceGrid, StickerAvatar, type ChoiceOption } from "@rewind-rumble/design-system";
import { Check, Send, Users } from "lucide-react";

/** Mirrors the server's `MAX_TEXT_ANSWER_CHARS`. */
export const MAX_TEXT_ANSWER = 140;

export const KIND_HINT: Record<RoundKind, string> = {
  who_submitted: "Who sent this in?",
  guess_caption: "Guess the caption",
  funny_prompt: "Whose words are these?",
  crowd_pick: "Crowd pick",
  freeze_frame: "What happens next?",
  wyr: "Would you rather",
  scenario: "Scenario",
  most_likely: "Most likely to",
  over_under: "Over or under",
};

const LETTERS = "ABCDEFGH";
export const letterOf = (i: number) => LETTERS[i] ?? String(i + 1);

interface Face {
  name: string;
  avatar?: AvatarConfig;
}

/** A seat or roster member's face, connected or not. */
export function faceOf(snapshot: LobbySnapshot, memberId: string): Face | null {
  const p = snapshot.players.find((x) => x.memberId === memberId);
  if (p) return { name: p.name, avatar: p.avatar };
  const r = snapshot.rosterChoices.find((x) => x.memberId === memberId);
  return r ? { name: r.name, avatar: r.avatar } : null;
}

export function Face({ face, size }: { face: Face; size: number }) {
  return <StickerAvatar name={face.name} imageUrl={face.avatar?.selfieUrl} color={face.avatar?.bodyColor ?? "sky"} hat={face.avatar?.hat ?? "none"} size={size} />;
}

/** The winning choice(s): the right answer when there is one, otherwise the crowd's majority. */
export const winningChoiceIds = (reveal: RevealData): string[] => (reveal.correctChoiceId ? [reveal.correctChoiceId] : reveal.majorityChoiceIds);

/** Answer counter denominator: phones in the room right now (never below the answers already in). */
export function expectedAnswers(snapshot: LobbySnapshot, answered: readonly string[]): number {
  const live = snapshot.players.filter((p) => p.connected).length;
  return Math.max(live, answered.length);
}

/** `"3 / 5 answered"` with the faces of who is in. */
export function AnsweredCounter({ snapshot, answered }: { snapshot: LobbySnapshot; answered: readonly string[] }) {
  const total = expectedAnswers(snapshot, answered);
  const done = total > 0 && answered.length >= total;
  return (
    <div className={`rr-act-answered${done ? " is-done" : ""}`} data-testid="act-answered" data-answered={answered.length} data-total={total}>
      <Users aria-hidden size={22} strokeWidth={2.5} />
      <span className="rr-act-answered-count">
        <b>{answered.length}</b> / {total} answered
      </span>
      <span className="rr-act-answered-faces" aria-hidden>
        {answered.slice(0, 10).map((id) => {
          const face = faceOf(snapshot, id);
          return face ? <Face key={id} face={face} size={30} /> : null;
        })}
      </span>
    </div>
  );
}

function ChoiceFace({ snapshot, choice, size }: { snapshot: LobbySnapshot; choice: ShowChoice; size: number }) {
  const face = choice.memberId ? faceOf(snapshot, choice.memberId) : null;
  return face ? <Face face={face} size={size} /> : null;
}

/** Open round on the TV: lettered choices, no hint of the answer. */
export function ChoiceBoard({ prompt, snapshot }: { prompt: ShowPrompt; snapshot: LobbySnapshot }) {
  return (
    <ol className="rr-act-choices" data-count={prompt.choices.length}>
      {prompt.choices.map((c, i) => (
        <li key={c.id} className="rr-act-choice" data-choice={c.id}>
          <span className="rr-act-letter">{letterOf(i)}</span>
          <ChoiceFace snapshot={snapshot} choice={c} size={36} />
          <span className="rr-act-choice-label">{c.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** Reveal on the TV: one bar per choice, the winner stamped. */
export function TallyBoard({ prompt, reveal, snapshot }: { prompt: ShowPrompt; reveal: RevealData; snapshot: LobbySnapshot }) {
  const winners = new Set(winningChoiceIds(reveal));
  const counts = new Map(reveal.tally.map((t) => [t.choiceId, t.count]));
  const max = Math.max(1, ...reveal.tally.map((t) => t.count));
  return (
    <ol className="rr-act-choices is-reveal" data-count={prompt.choices.length}>
      {prompt.choices.map((c, i) => {
        const n = counts.get(c.id) ?? 0;
        const win = winners.has(c.id);
        return (
          <li key={c.id} className={`rr-act-choice${win ? " is-winner" : " is-dim"}`} data-choice={c.id} data-winner={win || undefined} data-votes={n}>
            <span className="rr-act-bar" style={{ inlineSize: `${(n / max) * 100}%` }} aria-hidden />
            <span className="rr-act-letter">{win ? <Check aria-label="Winner" size={22} strokeWidth={3.5} /> : letterOf(i)}</span>
            <ChoiceFace snapshot={snapshot} choice={c} size={36} />
            <span className="rr-act-choice-label">{c.label}</span>
            <span className="rr-act-votes">
              {n} {n === 1 ? "vote" : "votes"}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Who scored this reveal, with their points; a replayed round says so instead. */
export function PointsStrip({ reveal, snapshot }: { reveal: RevealData; snapshot: LobbySnapshot }) {
  if (reveal.alreadyScored) {
    return (
      <p className="rr-act-replay" data-testid="act-already-scored">
        Replay — this round was already scored
      </p>
    );
  }
  const rows = Object.entries(reveal.points)
    .filter(([, pts]) => pts > 0)
    .sort((a, b) => b[1] - a[1]);
  if (rows.length === 0) return <p className="rr-act-replay">Nobody scored this one. Brutal.</p>;
  const best = rows[0]![1];
  return (
    <ul className="rr-act-points" data-testid="act-points">
      {rows.slice(0, 8).map(([seat, pts]) => {
        const face = faceOf(snapshot, seat);
        return (
          <li key={seat} className={pts === best ? "is-top" : undefined}>
            {face && <Face face={face} size={34} />}
            <span className="rr-act-points-name">{face?.name ?? "Guest"}</span>
            <b>+{pts.toLocaleString()}</b>
          </li>
        );
      })}
    </ul>
  );
}

/** Free-text answers on the reveal (anonymous on the TV: the room guesses who wrote what). */
export function TextAnswers({ reveal }: { reveal: RevealData }) {
  const texts = [...reveal.textAnswers.map((t) => t.text), ...reveal.customAnswers].slice(0, 4);
  if (texts.length === 0) return null;
  return (
    <ul className="rr-act-texts" aria-label="Written answers">
      {texts.map((t, i) => (
        <li key={i}>“{t}”</li>
      ))}
    </ul>
  );
}

/** The act's step plate: `ROUND 2 / 5 · Who sent this in?` */
export function RoundPlate({ icon, act, roundIndex, totalRounds, hint }: { icon: ReactNode; act: string; roundIndex: number; totalRounds: number; hint?: string }) {
  return (
    <header className="rr-act-plate">
      <span className="rr-act-plate-act">
        {icon}
        {act}
      </span>
      {totalRounds > 0 && (
        <span className="rr-act-plate-round">
          Round {Math.min(roundIndex + 1, totalRounds)} / {totalRounds}
        </span>
      )}
      {hint && <span className="rr-act-plate-hint">{hint}</span>}
    </header>
  );
}

/**
 * The phone's answer pad: big choice buttons (one column, giant text in Simple Mode) and, when the round
 * takes words, a one-line answer box. Sends `show-submit-answer`; the shell swaps back to the Chaos
 * Controller once the server acknowledges it.
 */
export function QuizAnswerPad({
  prompt,
  snapshot,
  simpleMode,
  sendShow,
}: {
  prompt: ShowPrompt;
  snapshot: LobbySnapshot;
  simpleMode: boolean;
  sendShow: (msg: ShowRoomClientMessage) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [text, setText] = useState("");
  const options: ChoiceOption[] = prompt.choices.map((c, i) => {
    const face = c.memberId ? faceOf(snapshot, c.memberId) : null;
    return {
      id: c.id,
      label: c.label,
      icon: face ? <Face face={face} size={simpleMode ? 48 : 40} /> : <span className="rr-quiz-letter">{letterOf(i)}</span>,
    };
  });
  const short = prompt.choices.every((c) => c.label.length <= 16);

  const pick = (choiceId: string) => {
    setPending(choiceId);
    sendShow({ type: "show-submit-answer", roundId: prompt.roundId, choiceId });
  };
  const submitText = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setPending("text");
    sendShow({ type: "show-submit-answer", roundId: prompt.roundId, text: t.slice(0, MAX_TEXT_ANSWER) });
  };

  return (
    <section className={`rr-quiz${simpleMode ? " is-simple" : ""}`} data-testid="quiz-pad" data-simple={simpleMode} aria-labelledby="rr-quiz-title">
      <h2 className="rr-quiz-title" id="rr-quiz-title">
        {prompt.title}
      </h2>
      {prompt.body && <p className="rr-quiz-body">{prompt.body}</p>}
      {prompt.choices.length > 0 && (
        <ChoiceGrid
          className="rr-quiz-choices"
          label="Your answer"
          options={options}
          value={pending}
          columns={simpleMode || !short ? 1 : 2}
          size={simpleMode ? "xl" : "lg"}
          onChange={pick}
        />
      )}
      {prompt.allowText && (
        <form className="rr-quiz-text" onSubmit={submitText}>
          <ArcadeInput
            label={prompt.choices.length ? "…or write your own" : "Your answer"}
            value={text}
            maxLength={MAX_TEXT_ANSWER}
            placeholder="Type something funny"
            onChange={(e) => setText(e.target.value)}
          />
          <ArcadeButton type="submit" variant="sky" size={simpleMode ? "xl" : "lg"} fullWidth disabled={!text.trim()} loading={pending === "text"} icon={<Send aria-hidden size={22} />}>
            Send it
          </ArcadeButton>
        </form>
      )}
    </section>
  );
}
