/**
 * Quiz parts shared by the choice-round acts (Receipts, Freeze Frame): the TV's answer counter, choice
 * board, tally bars, winners and points strip, and the phone's answer pad. Spoiler-safe by shape: open
 * steps read only `ShowPrompt`; reveal parts take `RevealData`.
 */
import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import type { AvatarConfig, LobbySnapshot, RevealData, RoundKind, ShowChoice, ShowPrompt, ShowRoomClientMessage } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput, ChoiceGrid, StickerAvatar, type ChoiceOption } from "@rewind-rumble/design-system";
import { Check, Send, Users, WifiOff } from "lucide-react";

/** Mirrors the server's `MAX_TEXT_ANSWER_CHARS`. */
export const MAX_TEXT_ANSWER = 140;

export const KIND_HINT: Record<RoundKind, string> = {
  zoom_roulette: "Zoom Roulette · speed bonus!",
  photo_meme: "What Do You Meme?",
  photo_award: "Award the Photo",
  photo_of_the_year: "Vote for your favorite!",
  who_submitted: "Who sent this in?",
  caption_this: "Write the funniest caption",
  fake_caption: "Find the real caption",
  guess_caption: "Guess the caption",
  funny_prompt: "Whose words are these?",
  crowd_pick: "Crowd pick",
  open_wall: "Vote for the funniest answer — no self-voting!",
  photo_date: "When in 2026?",
  freeze_frame: "What happens next?",
  wyr: "Would you rather",
  scenario: "Scenario",
  most_likely: "Most likely to",
  goal_guess: "Goal count guess",
  who_wrote_that: "Who wrote that?!",
  survey_says: "Survey says!",
  read_the_room: "Read the room!",
  spot_the_minority: "Spot the minority!",
  family_feud: "Family Feud!",
  personal_jeopardy: "Personal Jeopardy!",
  finish_sentence: "Finish the sentence!",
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

export function Face({ face, size, style }: { face: Face; size: number; style?: CSSProperties }) {
  return <StickerAvatar name={face.name} imageUrl={face.avatar?.selfieUrl} color={face.avatar?.bodyColor ?? "sky"} hat={face.avatar?.hat ?? "none"} size={size} style={style} />;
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

function ChoiceFace({ snapshot, choice, size, style }: { snapshot: LobbySnapshot; choice: ShowChoice; size: number; style?: CSSProperties }) {
  const face = choice.memberId ? faceOf(snapshot, choice.memberId) : null;
  return face ? <Face face={face} size={size} style={style} /> : null;
}

/** DER-72: the open board's faces size from `--act-face` (acts.css grows it on a roomy card on a big TV). */
const OPEN_FACE = { "--_size": "var(--act-face, 36px)" } as CSSProperties;

/** Open round on the TV: lettered choices, no hint of the answer. */
export function ChoiceBoard({ prompt, snapshot }: { prompt: ShowPrompt; snapshot: LobbySnapshot }) {
  return (
    <ol className="rr-act-choices" data-count={prompt.choices.length}>
      {prompt.choices.map((c, i) => (
        <li key={c.id} className="rr-act-choice" data-choice={c.id}>
          <span className="rr-act-letter">{letterOf(i)}</span>
          <ChoiceFace snapshot={snapshot} choice={c} size={36} style={OPEN_FACE} />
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

export function nameGuessLine(reveal: RevealData, seatId: string) {
  const points = reveal.points[seatId];
  const result = reveal.alreadyScored ? "Replay" : reveal.winnerSeatIds.includes(seatId) ? "Correct!" : "";
  return [result, reveal.note, points && !reveal.alreadyScored ? "+" + points.toLocaleString() : ""].filter(Boolean).join(" ");
}

/** Free-text answers on the reveal (anonymous on the TV: the room guesses who wrote what). */
export function TextAnswers({ reveal }: { reveal: RevealData }) {
  const texts = [...reveal.textAnswers.map((t) => t.text), ...reveal.customAnswers.slice(0, 4)];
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
 * How long a sent answer may wait for the server's ack before the pad gives up and lets the player send it
 * again (the socket dropped after the send). An ack normally lands in well under a second.
 */
export const ACK_TIMEOUT_MS = 4000;

/** What the pad shows after a send: the answer in flight, or nothing in flight and a "try again" note. */
export interface PadSend {
  pending: string | null;
  dropped: boolean;
}

/** `sent` is `sendShow`'s result: a message dropped while reconnecting never leaves the pad stuck loading. */
export const afterSend = (sent: boolean, key: string): PadSend => (sent ? { pending: key, dropped: false } : { pending: null, dropped: true });

export function QuizAnswerPad({
  prompt,
  snapshot,
  simpleMode,
  sendShow,
}: {
  prompt: ShowPrompt;
  snapshot: LobbySnapshot;
  simpleMode: boolean;
  sendShow: (msg: ShowRoomClientMessage) => boolean;
}) {
  const [{ pending, dropped }, setSend] = useState<PadSend>({ pending: null, dropped: false });
  const [text, setText] = useState("");
  // The ack swaps this pad out; if it never comes, stop spinning so the player can send again.
  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => setSend({ pending: null, dropped: true }), ACK_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [pending]);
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
    setSend(afterSend(sendShow({ type: "show-submit-answer", roundId: prompt.roundId, choiceId }), choiceId));
  };
  const submitText = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setSend(afterSend(sendShow({ type: "show-submit-answer", roundId: prompt.roundId, text: t.slice(0, MAX_TEXT_ANSWER) }), "text"));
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
      {dropped && (
        <p className="rr-quiz-dropped" role="alert" data-testid="quiz-dropped">
          <WifiOff aria-hidden size={22} strokeWidth={2.5} />
          That didn't reach the TV. Tap your answer again!
        </p>
      )}
      {prompt.allowText && (
        <form className="rr-quiz-text" data-name-guess={!prompt.choices.length || undefined} onSubmit={submitText}>
          <ArcadeInput
            label={prompt.choices.length ? "…or write your own" : "Your answer"}
            value={text}
            maxLength={MAX_TEXT_ANSWER}
            placeholder={prompt.choices.length ? "Type something funny" : "Type a name"}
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
