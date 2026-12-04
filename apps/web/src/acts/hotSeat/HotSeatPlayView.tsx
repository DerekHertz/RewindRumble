/**
 * Act 3 on `/play`: tap a side (or a family member, or write your own scenario answer). The show shell
 * owns the "Locked in!" banner and "Change answer" (D-18), so an open round always shows the controls
 * here. Simple Mode stacks giant full-width answer buttons (D-19).
 */
import { useEffect, useState } from "react";
import type { ShowChoice, ShowPrompt, ShowReaction, ShowRoomClientMessage } from "@rewind-rumble/protocol";
import { StickerAvatar } from "@rewind-rumble/design-system";
import {
  ACT_TITLE,
  MAX_TEXT_CHARS,
  authorChoice,
  feudRows,
  picksMember,
  REACTIONS,
  REVEAL_REACTIONS,
  choiceAnswer,
  choiceLetter,
  hotSeatWinners,
  isLockedIn,
  kindLabel,
  memberIndex,
  reactMessage,
  textAnswer,
} from "./model";
import type { HotSeatMember, HotSeatOpenShow, HotSeatPlayProps, HotSeatRevealShow } from "./types";
import "./hotSeat.css";

const REACT_COOLDOWN_MS = 900;

export function HotSeatPlayView(props: HotSeatPlayProps) {
  const { show, simpleMode } = props;
  return (
    <section
      className={`rr-hsp${simpleMode ? " is-simple" : ""}`}
      data-testid="hotseat-play"
      data-step={show.step}
      data-mode={simpleMode ? "simple" : "full"}
      aria-label={ACT_TITLE}
    >
      {show.step === "intro" ? (
        <div className="rr-hsp-card rr-hsp-intro">
          <p className="rr-hsp-sign">Hot Seat</p>
          <h2 className="rr-hsp-title">Unhinged Survey</h2>
          <p className="rr-hsp-note">
            {show.totalRounds} questions the family answered in secret. Vote fast, then go cause chaos on TV.
          </p>
        </div>
      ) : show.step === "vote" ? (
        <VoteRound key={show.prompt.roundId} {...props} show={show} />
      ) : null /* A reveal keeps the phone on the Chaos Controller; the shell's banner says `revealLine`. */}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Vote
// ---------------------------------------------------------------------------

interface SentPick {
  choiceId: string | null;
  label: string;
}

/**
 * The last answer this phone handed to the socket, per seat and round. It lives outside the component
 * because the shell unmounts the view once locked in and mounts it again for "Change answer".
 * It is only shown after the server confirms the seat answered.
 */
const picks = new Map<string, SentPick>();
const pickKey = (seatId: string, roundId: string) => `${seatId}:${roundId}`;

/** Sends an answer and remembers it, unless the socket refused it (`false`). */
export function sendPick(
  sendShow: HotSeatPlayProps["sendShow"],
  seatId: string,
  roundId: string,
  message: ShowRoomClientMessage,
  pick: SentPick,
): void {
  if (sendShow(message) === false) return;
  picks.set(pickKey(seatId, roundId), pick);
}

function VoteRound({
  show,
  snapshot,
  seatId,
  simpleMode,
  acceptedRoundId,
  sendShow,
}: Omit<HotSeatPlayProps, "show"> & { show: HotSeatOpenShow }) {
  const { prompt } = show;
  const pick = isLockedIn(show, seatId, acceptedRoundId) ? picks.get(pickKey(seatId, prompt.roundId)) : undefined;
  const members = memberIndex(snapshot);
  return (
    <div className="rr-hsp-card" data-testid="hotseat-vote" data-kind={prompt.kind}>
      <p className="rr-hsp-meta">
        <span className="rr-hsp-sign">{kindLabel(prompt.kind)}</span>
        <span>
          {show.roundIndex + 1} / {show.totalRounds}
        </span>
      </p>
      <h2 className="rr-hsp-question">{prompt.title}</h2>
      {prompt.body ? <p className="rr-hsp-note">{prompt.body}</p> : null}
      {prompt.kind === "who_wrote_that" && prompt.quote ? (
        <blockquote className="rr-hsp-quote" data-testid="hotseat-quote-play">
          {prompt.quote}
        </blockquote>
      ) : null}
      {pick ? (
        <p className="rr-hsp-yours" data-testid="hotseat-yours">
          Your pick: <b>{pick.label}</b>
        </p>
      ) : null}
      <ChoiceList
        prompt={prompt}
        simpleMode={simpleMode}
        members={members}
        pickedId={pick?.choiceId ?? null}
        onPick={(c) =>
          sendPick(sendShow, seatId, prompt.roundId, choiceAnswer(prompt.roundId, c.id), {
            choiceId: c.id,
            label: c.label,
          })
        }
      />
      {prompt.allowText ? (
        <WriteIn
          simpleMode={simpleMode}
          onSubmit={(raw) => {
            const msg = textAnswer(prompt.roundId, raw);
            if (msg) sendPick(sendShow, seatId, prompt.roundId, msg, { choiceId: null, label: `"${msg.text}"` });
          }}
        />
      ) : null}
    </div>
  );
}

export interface ChoiceListProps {
  prompt: ShowPrompt;
  simpleMode: boolean;
  members: Record<string, HotSeatMember>;
  pickedId: string | null;
  onPick: (choice: ShowChoice) => void;
}

/** Stateless so tests can walk its buttons and fire their handlers without a DOM. */
export function ChoiceList({ prompt, simpleMode, members, pickedId, onPick }: ChoiceListProps) {
  const nominees = picksMember(prompt.kind);
  return (
    <div
      className={`rr-hsp-choices${nominees && !simpleMode ? " is-grid" : ""}`}
      role="group"
      aria-label="Your answer"
      data-testid="hotseat-choices"
    >
      {prompt.choices.map((c, i) => {
        const member = c.memberId ? members[c.memberId] : undefined;
        return (
          <button
            key={c.id}
            type="button"
            className={`rr-hsp-choice${pickedId === c.id ? " is-picked" : ""}`}
            data-choice-id={c.id}
            data-tone={i % 4}
            aria-pressed={pickedId === c.id}
            onClick={() => onPick(c)}
          >
            {nominees ? (
              <StickerAvatar
                name={member?.name ?? c.label}
                imageUrl={member?.avatar.selfieUrl ?? null}
                color={member?.avatar.bodyColor ?? "sunbeam"}
                hat={member?.avatar.hat ?? "none"}
                size={simpleMode ? 52 : 44}
              />
            ) : (
              <b className="rr-hsp-letter" aria-hidden="true">
                {choiceLetter(i)}
              </b>
            )}
            <span className="rr-hsp-choice-label">{c.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function WriteIn({ simpleMode, onSubmit }: { simpleMode: boolean; onSubmit: (text: string) => void }) {
  // Simple Mode keeps the screen to big buttons until someone asks for the keyboard.
  const [open, setOpen] = useState(!simpleMode);
  const [draft, setDraft] = useState("");
  if (!open) {
    return (
      <button type="button" className="rr-hsp-choice rr-hsp-write-toggle" onClick={() => setOpen(true)}>
        <span className="rr-hsp-choice-label">Write my own answer</span>
      </button>
    );
  }
  const ready = draft.trim().length > 0;
  return (
    <form
      className="rr-hsp-write"
      data-testid="hotseat-write"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSubmit(draft);
      }}
    >
      <label className="rr-hsp-write-label" htmlFor="rr-hsp-write-text">
        Or write your own
      </label>
      <textarea
        id="rr-hsp-write-text"
        className="rr-hsp-textarea"
        value={draft}
        maxLength={MAX_TEXT_CHARS}
        rows={2}
        placeholder="Something unhinged..."
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit" className="rr-hsp-send" disabled={!ready}>
        Send it
      </button>
      {simpleMode ? (
        <button type="button" className="rr-hsp-back" onClick={() => setOpen(false)}>
          Back
        </button>
      ) : null}
    </form>
  );
}

// ---------------------------------------------------------------------------
// Reveal
// ---------------------------------------------------------------------------

/** The one-row 🔥 / 👏 strip the shell mounts right above the Chaos Controller during a reveal. */
export function HotSeatRevealBar({ simpleMode, sendShow }: Pick<HotSeatPlayProps, "simpleMode" | "sendShow">) {
  const [cooling, setCooling] = useState(false);
  useEffect(() => {
    if (!cooling) return;
    const t = window.setTimeout(() => setCooling(false), REACT_COOLDOWN_MS);
    return () => window.clearTimeout(t);
  }, [cooling]);

  const react = (reaction: ShowReaction) => {
    if (cooling) return;
    sendShow(reactMessage(reaction));
    setCooling(true);
  };

  return (
    <div className={`rr-hsp rr-hsp-bar${simpleMode ? " is-simple" : ""}`} data-testid="hotseat-reveal-bar">
      <ReactionStrip onReact={react} disabled={cooling} />
    </div>
  );
}

export function ReactionStrip({ onReact, disabled }: { onReact: (r: ShowReaction) => void; disabled: boolean }) {
  return (
    <div className="rr-hsp-reactions" role="group" aria-label="React" data-testid="hotseat-reactions">
      {REVEAL_REACTIONS.map((r) => (
        <button
          key={r}
          type="button"
          className="rr-hsp-react"
          data-reaction={r}
          disabled={disabled}
          onClick={() => onReact(r)}
        >
          <span aria-hidden="true">{REACTIONS[r].emoji}</span> {REACTIONS[r].label}
        </button>
      ))}
    </div>
  );
}

/** `+1,100 points`: a score as a player reads it out loud. */
export function pointsLabel(pts: number): string {
  return `+${pts.toLocaleString("en-US")} points`;
}

/**
 * One line about *you* on the reveal, shown in `/play`'s status banner. It carries every fact that applies to this
 * seat: its role (hot-seated, the author) and its points, so a role never hides a score (PR #92 review).
 *
 * The words run most important first (PR #92 review 2): the outcome (a tie of any size, "You called it!") and this
 * seat's points, then the answer text. A short phone clamps the banner to fewer lines, so a clamp only ever trims
 * answer text, never the tie or the score.
 */
export function revealLine(show: HotSeatRevealShow, seatId: string): string {
  const { prompt, revealData } = show;
  const pts = revealData.points[seatId] ?? 0;
  const scored = pts > 0 ? `${pointsLabel(pts)}!` : null;
  if (prompt.kind === "most_likely" && hotSeatWinners(prompt, revealData).some((w) => w.memberId === seatId)) {
    return scored ? `You're in the Hot Seat! ${scored}` : "You're in the Hot Seat!";
  }
  if (prompt.kind === "who_wrote_that" || prompt.kind === "survey_says") {
    const won = revealData.winnerSeatIds.includes(seatId) && scored;
    // Survey Says!: every answer tied for #1. A tie leads every seat's line, a winner's (who picked only one of the
    // tied answers) and a replay's too. Two tied answers are named at the end; three or more would run the line past
    // a phone screen (PR #92 review), so the phone says how many and the TV board names them.
    const tops = prompt.kind === "survey_says" ? feudRows(prompt, revealData).filter((r) => r.isTop) : [];
    const tie = tops.length > 2 ? `A ${tops.length}-way tie!` : tops.length === 2 ? "Tie!" : null;
    const says = tops.length === 1 || tops.length === 2 ? `Survey says: ${joinLabels(tops.map((r) => r.choice.label))}!` : null;
    const line = (...lead: string[]) => [tie, ...lead, says].filter(Boolean).join(" ");
    const author = prompt.kind === "who_wrote_that" ? authorChoice(prompt, revealData) : undefined;
    const wroteIt = author?.memberId === seatId;
    if (wroteIt && scored) return `You wrote it! ${scored}`;
    // A tie is the outcome, and the points say this seat called one of the tied answers.
    if (won) return tie ? line(won) : `You called it! ${won}`;
    if (revealData.alreadyScored) return line("Replay: points already counted.");
    if (author) return wroteIt ? "You wrote it! Did they guess?" : `It was ${author.label}!`;
    return says ? line() : tie ? `${tie} Results are on the TV!` : "Results are on the TV!";
  }
  if (scored) return revealData.winnerSeatIds.includes(seatId) ? `You read the room! ${scored}` : `${pointsLabel(pts)} for playing.`;
  if (revealData.alreadyScored) return "Replay: points already counted.";
  if (show.answeredSeatIds.includes(seatId)) return "The family saw it differently.";
  return "Results are on the TV!";
}

/** `"A"`, `"A & B"`, `"A, B & C"`: every answer tied for the family's #1. */
export function joinLabels(labels: string[]): string {
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} & ${labels[labels.length - 1]}` : (labels[0] ?? "");
}
