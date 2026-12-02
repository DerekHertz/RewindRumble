/**
 * Act 3 on `/play`: tap a side (or a family member, or write your own scenario answer), then get
 * out of the way. Once locked in, the view shrinks to a "Locked in!" pill so the shell's live chaos
 * controller owns the phone again (D-18). Simple Mode stacks giant full-width buttons (D-19).
 */
import { useEffect, useState } from "react";
import type { ShowChoice, ShowPrompt, ShowReaction, ShowRoomClientMessage } from "@rewind-rumble/protocol";
import { StickerAvatar } from "@rewind-rumble/design-system";
import {
  ACT_TITLE,
  MAX_TEXT_CHARS,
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
      ) : (
        <RevealStrip key={show.prompt.roundId} {...props} show={show} />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Vote
// ---------------------------------------------------------------------------

interface Sent {
  choiceId: string | null;
  label: string;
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
  // State is per round: the parent keys this component by `roundId`.
  const [sent, setSent] = useState<Sent | null>(null);
  const [changing, setChanging] = useState(false);
  const locked = isLockedIn(show, seatId, acceptedRoundId) || sent !== null;

  const send = (msg: ShowRoomClientMessage, next: Sent) => {
    sendShow(msg);
    setSent(next);
    setChanging(false);
  };

  if (locked && !changing) {
    return (
      <div className="rr-hsp-locked" data-testid="hotseat-locked" role="status">
        <p className="rr-hsp-pill">Locked in! Mess around on TV</p>
        {sent ? (
          <p className="rr-hsp-yours">
            Your pick: <b>{sent.label}</b>
          </p>
        ) : null}
        <button type="button" className="rr-hsp-change" onClick={() => setChanging(true)}>
          Change answer
        </button>
      </div>
    );
  }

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
      <ChoiceList
        prompt={prompt}
        simpleMode={simpleMode}
        members={members}
        pickedId={sent?.choiceId ?? null}
        onPick={(c) => send(choiceAnswer(prompt.roundId, c.id), { choiceId: c.id, label: c.label })}
      />
      {prompt.allowText ? (
        <WriteIn
          simpleMode={simpleMode}
          onSubmit={(raw) => {
            const msg = textAnswer(prompt.roundId, raw);
            if (msg) send(msg, { choiceId: null, label: `"${msg.text}"` });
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
  const nominees = prompt.kind === "most_likely";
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
    </form>
  );
}

// ---------------------------------------------------------------------------
// Reveal
// ---------------------------------------------------------------------------

function RevealStrip({ show, seatId, sendShow }: Omit<HotSeatPlayProps, "show"> & { show: HotSeatRevealShow }) {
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
    <div className="rr-hsp-card rr-hsp-reveal" data-testid="hotseat-reveal-play">
      <p className="rr-hsp-result" data-testid="hotseat-result">
        {revealLine(show, seatId)}
      </p>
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

/** One line about *you* on the reveal: hot-seated, scored, or outvoted. */
export function revealLine(show: HotSeatRevealShow, seatId: string): string {
  const { prompt, revealData } = show;
  if (prompt.kind === "most_likely" && hotSeatWinners(prompt, revealData).some((w) => w.memberId === seatId)) {
    return "You're in the Hot Seat!";
  }
  const pts = revealData.points[seatId] ?? 0;
  if (pts > 0) return revealData.winnerSeatIds.includes(seatId) ? `+${pts}! You read the room.` : `+${pts} for playing.`;
  if (revealData.alreadyScored) return "Replay: points already counted.";
  if (show.answeredSeatIds.includes(seatId)) return "The family saw it differently.";
  return "Results are on the TV!";
}
