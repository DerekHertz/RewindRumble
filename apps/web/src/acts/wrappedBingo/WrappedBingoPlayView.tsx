/**
 * Act 5 on `/play`. Over/Under: two giant OVER / UNDER bet buttons (the shell shows the lock-in banner and the
 * Chaos Controller once the bet lands, so there is no "Locked in!" here). Goal Bingo: a cheer bar; Simple Mode
 * (D-19) keeps the two cheers anyone can mean, stacked and ≥ 112px tall.
 */
import { useState } from "react";
import type { OverUnderSide, ShowPrompt, ShowReaction } from "@rewind-rumble/protocol";
import { ArcadeButton, type ArcadeVariant } from "@rewind-rumble/design-system";
import {
  formatStat,
  OVER_UNDER_SIDES,
  overUnderAnswer,
  reactInput,
  REACTIONS,
  sideLabel,
  SIMPLE_REACTIONS,
  spotlitCell,
  verdictFor,
  winningSide,
} from "./model";
import type { OverUnderShow, SpotlightShow, WrappedBingoPlayProps } from "./types";
import "./wrappedBingo.css";

const CHEER_VARIANT: Record<ShowReaction, ArcadeVariant> = {
  crushed_it: "tangerine",
  next_year: "lavender",
  goalpost_move: "mint",
  applause: "sunbeam",
};

export function WrappedBingoPlayView({ show, seatId, simpleMode, sendShow }: WrappedBingoPlayProps) {
  return (
    <section className="wb wb-play" data-testid="wrapped-bingo-play" data-step={show.step} data-simple={simpleMode || undefined}>
      {show.step === "intro" && (
        <div className="wb-pcard" data-testid="wrapped-bingo-play-intro">
          <h2 className="wb-ptitle">Family Wrapped!</h2>
          <p className="wb-ptext">Over/Under bets are coming. Eyes on the TV!</p>
        </div>
      )}
      {show.step === "over_under" && <BetPad key={show.prompt.roundId} prompt={show.prompt} sendShow={sendShow} />}
      {show.step === "over_under_reveal" && <PlayReveal show={show} seatId={seatId} />}
      {show.step === "bingo_spotlight" && <CheerBar show={show} simpleMode={simpleMode} sendShow={sendShow} />}
    </section>
  );
}

function BetPad({ prompt, sendShow }: { prompt: ShowPrompt; sendShow: WrappedBingoPlayProps["sendShow"] }) {
  // Only the pick tapped on this screen; the server's accepted answer drives the shell's lock-in banner.
  const [picked, setPicked] = useState<OverUnderSide | null>(null);
  const line = formatStat(prompt.line);
  const bet = (side: OverUnderSide) => {
    setPicked(side);
    sendShow(overUnderAnswer(prompt.roundId, side));
  };
  return (
    <div className="wb-pstack" data-testid="wrapped-bingo-bet-pad">
      <header className="wb-phead">
        <h2 className="wb-pquestion">{prompt.title}</h2>
        <p className="wb-pline">
          Line: <b className="rr-numeral">{line}</b>
          {prompt.unit ? ` ${prompt.unit}` : ""}
        </p>
      </header>
      {OVER_UNDER_SIDES.map((side) => (
        <ArcadeButton
          key={side}
          size="xl"
          fullWidth
          variant={side === "over" ? "coral" : "sky"}
          className="wb-bet"
          data-side={side}
          data-testid={`wrapped-bingo-bet-${side}`}
          aria-pressed={picked === side}
          aria-label={`Bet ${sideLabel(side)} ${line}${prompt.unit ? ` ${prompt.unit}` : ""}`}
          selected={picked === side}
          haptic
          onClick={() => bet(side)}
        >
          <span className="wb-bet-arrow" aria-hidden>
            {side === "over" ? "⬆️" : "⬇️"}
          </span>
          {sideLabel(side)} <span className="rr-numeral">{line}</span>
        </ArcadeButton>
      ))}
    </div>
  );
}

function PlayReveal({ show, seatId }: { show: Extract<OverUnderShow, { step: "over_under_reveal" }>; seatId: string }) {
  const { prompt, revealData } = show;
  const winner = winningSide(revealData, prompt.line);
  const pts = revealData.points[seatId] ?? 0;
  const won = revealData.winnerSeatIds.includes(seatId);
  return (
    <div className="wb-pcard" data-testid="wrapped-bingo-play-reveal" data-won={won || undefined}>
      <h2 className="wb-ptitle">{winner ? `${sideLabel(winner)} wins!` : "The answer's in!"}</h2>
      <p className="wb-ptext">
        Actual: <b className="rr-numeral">{formatStat(revealData.actualValue)}</b>
        {prompt.unit ? ` ${prompt.unit}` : ""}
      </p>
      <p className="wb-ptext">{won ? (pts > 0 ? `You called it! +${pts.toLocaleString("en-US")}` : "You called it!") : "Not this time. Mess around on the TV!"}</p>
    </div>
  );
}

function CheerBar({ show, simpleMode, sendShow }: { show: SpotlightShow; simpleMode: boolean; sendShow: WrappedBingoPlayProps["sendShow"] }) {
  const spot = show.bingoSpotlight;
  const [taps, setTaps] = useState<Partial<Record<ShowReaction, number>>>({});
  const focus = spotlitCell(spot);
  const options = simpleMode ? SIMPLE_REACTIONS : REACTIONS;
  const cheer = (reaction: ShowReaction) => {
    sendShow(reactInput(reaction));
    setTaps((prev) => ({ ...prev, [reaction]: (prev[reaction] ?? 0) + 1 }));
  };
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
    </div>
  );
}
