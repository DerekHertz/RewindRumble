/**
 * Act 5 on `/play`. Goal Count Guess (DER-78): four big count-bracket buttons lettered like the floor rugs (the
 * shell shows the "Locked in" banner, the "Change" button and the Chaos Controller once the guess lands, so there
 * is no "Locked in!" here). Goal Bingo: the cheer bar, also exported as the shell's `RevealBar`; Simple Mode
 * (D-19) keeps the two cheers anyone can mean, stacked and ≥ 112px tall. A tap the socket dropped (`sendShow` →
 * `false`) changes nothing and asks for a retry.
 */
import { useState } from "react";
import type { ShowPrompt, ShowReaction } from "@rewind-rumble/protocol";
import { ArcadeButton, type ArcadeVariant } from "@rewind-rumble/design-system";
import { bracketLetter, bracketVerdict, goalTotal, placeGuess, REACTIONS, sendCheer, SIMPLE_REACTIONS, spotlitCell, verdictFor, type CheerTaps } from "./model";
import type { BingoCheerBarProps, GoalGuessShow, SpotlightShow, WrappedBingoPlayProps } from "./types";
import { PhoneHowToPlay } from "../shared/howToPlay";
import "./wrappedBingo.css";

const CHEER_VARIANT: Record<ShowReaction, ArcadeVariant> = {
  crushed_it: "tangerine",
  next_year: "lavender",
  goalpost_move: "mint",
  applause: "sunbeam",
};

/** The brackets wear their rug's colour: A coral, B mint, C sky, D sunbeam (`floor.ts` SLOT_RAMPS). */
const BRACKET_VARIANT: readonly ArcadeVariant[] = ["coral", "mint", "sky", "sunbeam"];

export function WrappedBingoPlayView({ show, seatId, simpleMode, sendShow }: WrappedBingoPlayProps) {
  return (
    <section className="wb wb-play" data-testid="wrapped-bingo-play" data-step={show.step} data-simple={simpleMode || undefined}>
      {show.step === "intro" && (
        <div data-testid="wrapped-bingo-play-intro">
          <PhoneHowToPlay phase="act5_wrapped_bingo" />
        </div>
      )}
      {show.step === "goal_guess" &&
        (show.prompt.cardOwnerSeatId === seatId ? <OwnCardNote /> : <GuessPad key={show.prompt.roundId} prompt={show.prompt} sendShow={sendShow} />)}
      {show.step === "goal_guess_reveal" && <PlayReveal show={show} seatId={seatId} />}
      {show.step === "bingo_spotlight" && <CheerBar show={show} simpleMode={simpleMode} sendShow={sendShow} />}
    </section>
  );
}

/** PR #160: the card's owner knows the count, so they sit their own guess out (the server refuses their pick). */
function OwnCardNote() {
  return (
    <div className="wb-pcard" data-testid="wrapped-bingo-own-card" role="status">
      <h2 className="wb-ptitle">This one's about you — sit back &amp; watch 👀</h2>
      <p className="wb-ptext">Everyone's guessing how many goals you crushed.</p>
    </div>
  );
}

function GuessPad({ prompt, sendShow }: { prompt: ShowPrompt; sendShow: WrappedBingoPlayProps["sendShow"] }) {
  // Only the pick that left this phone; the server's accepted answer drives the shell's lock-in banner.
  const [guess, setGuess] = useState<{ picked: string | null; dropped: boolean }>({ picked: null, dropped: false });
  const { picked, dropped } = guess;
  return (
    <div className="wb-pstack" data-testid="wrapped-bingo-guess-pad">
      <header className="wb-phead">
        <h2 className="wb-pquestion">{prompt.title}</h2>
        {prompt.body ? <p className="wb-ptext">{prompt.body}</p> : null}
      </header>
      {prompt.choices.map((c, i) => (
        <ArcadeButton
          key={c.id}
          size="xl"
          fullWidth
          variant={BRACKET_VARIANT[i % BRACKET_VARIANT.length]}
          className="wb-guess"
          data-choice-id={c.id}
          data-testid={`wrapped-bingo-guess-${c.id}`}
          aria-pressed={picked === c.id}
          aria-label={`Guess ${bracketLetter(i)}: ${c.label}`}
          selected={picked === c.id}
          haptic
          onClick={() => setGuess(placeGuess(sendShow, prompt.roundId, c.id, picked))}
        >
          <span className="wb-guess-letter" aria-hidden>
            {bracketLetter(i)}
          </span>
          <span className="rr-numeral">{c.label}</span>
        </ArcadeButton>
      ))}
      {dropped ? <RetryNote /> : null}
    </div>
  );
}

function PlayReveal({ show, seatId }: { show: Extract<GoalGuessShow, { step: "goal_guess_reveal" }>; seatId: string }) {
  const { prompt, revealData } = show;
  const pts = revealData.points[seatId] ?? 0;
  // PR #160: the verdict comes from this seat's pick vs the real bracket (a replay pays nothing but is still Close!).
  const pick = revealData.seatPicks[seatId];
  const verdict = pick?.kind === "choice" ? bracketVerdict(prompt, revealData.correctChoiceId, pick.choiceId) : undefined;
  const won = verdict === "won";
  const close = verdict === "close";
  const total = goalTotal(prompt);
  const right = prompt.choices.find((c) => bracketVerdict(prompt, revealData.correctChoiceId, c.id) === "won");
  return (
    <div className="wb-pcard" data-testid="wrapped-bingo-play-reveal" data-won={won || undefined} data-close={close || undefined}>
      <h2 className="wb-ptitle">{won ? "Nailed it!" : close ? "Close!" : right ? `It was ${right.label}!` : "The count's in!"}</h2>
      <p className="wb-ptext">
        Crushed <b className="rr-numeral">{revealData.actualValue ?? "?"}</b>
        {total !== undefined ? ` of ${total}` : ""} goals
      </p>
      <p className="wb-ptext">{pts > 0 ? `+${pts.toLocaleString("en-US")} points! Watch the card get stamped.` : won || close ? "Already scored. Watch the card get stamped!" : "Not this time. Watch the card get stamped!"}</p>
    </div>
  );
}

/** Shown after a tap the socket dropped while reconnecting: nothing was sent, so the same tap works again. */
export function RetryNote() {
  return (
    <p className="wb-retry" role="status" data-testid="wrapped-bingo-retry">
      Reconnecting — tap again!
    </p>
  );
}

/**
 * The shell's `RevealBar` (mounted above the Chaos Controller): the Goal Count Guess reveal card on
 * `goal_guess_reveal` (PR #160: "Close!" and the real count reach the live phone too), the Goal Bingo cheer bar
 * on `bingo_spotlight`, nothing otherwise, so the shell can mount it for every Act 5 step.
 */
export function BingoCheerBar({ show, seatId, simpleMode, sendShow }: BingoCheerBarProps) {
  if (show.step === "goal_guess_reveal") {
    return (
      <section className="wb wb-play wb-revealbar" data-testid="wrapped-bingo-revealbar">
        <PlayReveal show={show} seatId={seatId} />
      </section>
    );
  }
  if (show.step !== "bingo_spotlight") return null;
  return (
    <section className="wb wb-play wb-cheerbar" data-testid="wrapped-bingo-cheerbar" data-simple={simpleMode || undefined}>
      <CheerBar show={show} simpleMode={simpleMode} sendShow={sendShow} />
    </section>
  );
}

function CheerBar({ show, simpleMode, sendShow }: { show: SpotlightShow; simpleMode: boolean; sendShow: WrappedBingoPlayProps["sendShow"] }) {
  const spot = show.bingoSpotlight;
  const [cheers, setCheers] = useState<{ taps: CheerTaps; dropped: boolean }>({ taps: {}, dropped: false });
  const { taps, dropped } = cheers;
  const focus = spotlitCell(spot);
  const options = simpleMode ? SIMPLE_REACTIONS : REACTIONS;
  const cheer = (reaction: ShowReaction) => setCheers(sendCheer(sendShow, reaction, taps));
  return (
    <div className="wb-pstack" data-testid="wrapped-bingo-cheer">
      <header className="wb-phead">
        <h2 className="wb-ptitle">Cheer for {spot.memberName}!</h2>
        {focus ? (
          <p className="wb-ptext wb-pfocus" data-testid="wrapped-bingo-play-focus">
            “{focus.text}” · <b>{verdictFor(focus)}</b>
          </p>
        ) : (
          <p className="wb-ptext">Goals are getting stamped on the TV.</p>
        )}
      </header>
      <div className="wb-cheers" data-count={options.length}>
        {options.map((r) => (
          <ArcadeButton
            key={r.id}
            size={simpleMode ? "xl" : "lg"}
            fullWidth
            variant={CHEER_VARIANT[r.id]}
            className="wb-cheer"
            data-reaction={r.id}
            data-testid={`wrapped-bingo-react-${r.id}`}
            haptic
            onClick={() => cheer(r.id)}
          >
            <span className="wb-cheer-emoji" aria-hidden>
              {r.emoji}
            </span>
            <span className="wb-cheer-label">{r.label}</span>
            {(taps[r.id] ?? 0) > 0 ? (
              <span key={taps[r.id]} className="wb-cheer-pop" aria-hidden>
                +1
              </span>
            ) : null}
          </ArcadeButton>
        ))}
      </div>
      {dropped ? <RetryNote /> : null}
    </div>
  );
}
