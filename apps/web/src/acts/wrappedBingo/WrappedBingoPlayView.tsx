/**
 * Act 5 on `/play`. Over/Under: two giant OVER / UNDER bet buttons (the shell shows the "Locked in" banner, the
 * "Change" button and the Chaos Controller once the bet lands, so there is no "Locked in!" here). Goal Bingo: the
 * cheer bar, also exported as the shell's `RevealBar`; Simple Mode (D-19) keeps the two cheers anyone can mean,
 * stacked and ≥ 112px tall. A tap the socket dropped (`sendShow` → `false`) changes nothing and asks for a retry.
 */
import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { OverUnderSide, ShowPrompt, ShowReaction } from "@rewind-rumble/protocol";
import { ArcadeButton, type ArcadeVariant } from "@rewind-rumble/design-system";
import {
  formatStat,
  OVER_UNDER_SIDES,
  placeBet,
  REACTIONS,
  sendCheer,
  sideLabel,
  SIMPLE_REACTIONS,
  spotlitCell,
  verdictFor,
  winningSide,
  type CheerTaps,
} from "./model";
import type { BingoCheerBarProps, OverUnderShow, SpotlightShow, WrappedBingoPlayProps } from "./types";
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
  // Only the pick that left this phone; the server's accepted answer drives the shell's lock-in banner.
  const [bet, setBet] = useState<{ picked: OverUnderSide | null; dropped: boolean }>({ picked: null, dropped: false });
  const { picked, dropped } = bet;
  const line = formatStat(prompt.line);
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
          onClick={() => setBet(placeBet(sendShow, prompt.roundId, side, picked))}
        >
          {side === "over" ? <ArrowUp className="wb-bet-arrow" strokeWidth={3.25} aria-hidden /> : <ArrowDown className="wb-bet-arrow" strokeWidth={3.25} aria-hidden />}
          {sideLabel(side)} <span className="rr-numeral">{line}</span>
        </ArcadeButton>
      ))}
      {dropped ? <RetryNote /> : null}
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

/** Shown after a tap the socket dropped while reconnecting: nothing was sent, so the same tap works again. */
export function RetryNote() {
  return (
    <p className="wb-retry" role="status" data-testid="wrapped-bingo-retry">
      Reconnecting — tap again!
    </p>
  );
}

/**
 * The Goal Bingo cheer bar as the shell's `RevealBar` (mounted above the Chaos Controller). Renders only during
 * `bingo_spotlight`, so the shell can mount it for every Act 5 step.
 */
export function BingoCheerBar({ show, simpleMode, sendShow }: BingoCheerBarProps) {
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
