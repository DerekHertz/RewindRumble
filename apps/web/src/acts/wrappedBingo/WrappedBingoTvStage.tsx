/**
 * Act 5 on `/tv`: Family Wrapped Over/Under (a comic balance scale on the betting line) and the 2026 Goal Bingo
 * spotlight (a 5×5 card that gets ink-stamped live). One cel-shaded HTML panel docked top-right over the live
 * 3D island (D-18), so the chibis stay visible and playable below. No extra canvas (D-17).
 */
import { useLayoutEffect, useState, type CSSProperties } from "react";
import type { BingoSpotlight, LobbySnapshot, OverUnderSide, RevealData, ShowPrompt } from "@rewind-rumble/protocol";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Icons, StickerAvatar } from "@rewind-rumble/design-system";
import {
  cellPosition,
  cellTone,
  completeLines,
  doneCount,
  findPlayer,
  formatStat,
  lineCellSet,
  pointRows,
  REACTIONS,
  reactionMeta,
  reactionTotal,
  recentBursts,
  seatName,
  sideLabel,
  sidePercents,
  spotlitCell,
  verdictFor,
  winningSide,
  type SpotlightCell,
} from "./model";
import type { OverUnderShow, SpotlightShow, WrappedBingoReactionBurst, WrappedBingoTvProps } from "./types";
import { AdvanceCountdown } from "../shared/AdvanceCountdown";
import "./wrappedBingo.css";

export function WrappedBingoTvStage({ show, snapshot, membersById, reactions }: WrappedBingoTvProps) {
  return (
    <section className="wb wb-tv" data-testid="wrapped-bingo-tv" data-step={show.step} aria-live="polite">
      {show.step === "intro" && <TvIntro totalRounds={show.totalRounds} bingoCards={show.bingoCards} />}
      {(show.step === "over_under" || show.step === "over_under_reveal") && <TvOverUnder show={show} snapshot={snapshot} membersById={membersById} />}
      {show.step === "bingo_spotlight" && <TvSpotlight show={show} snapshot={snapshot} reactions={reactions} />}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Intro
// ---------------------------------------------------------------------------

/** #113: with no goal cards the show skips Goal Bingo, so the intro only promises the Over/Under. */
function TvIntro({ totalRounds, bingoCards }: { totalRounds: number; bingoCards?: number }) {
  const bingo = bingoCards !== 0;
  return (
    <div className="wb-card wb-intro" data-testid="wrapped-bingo-tv-intro" data-bingo={bingo || undefined}>
      <h2 className="wb-hero-title">
        FAMILY WRAPPED
        {bingo ? (
          <>
            {" "}
            <span className="wb-amp">&amp;</span> 2026 GOAL BINGO
          </>
        ) : null}
      </h2>
      <p className="wb-lede">{bingo ? "Your year in numbers, then everybody's goals get graded. Live." : "Your year in numbers. Live."}</p>
      <ol className="wb-briefing">
        <li>
          <strong>Over / Under</strong>
          <span>
            {totalRounds > 0 ? `${totalRounds} family stats. ` : ""}Bet OVER or UNDER the line on your phone. Closest guts win.
          </span>
        </li>
        {bingo ? (
          <li>
            <strong>Goal Bingo</strong>
            <span>Each card gets stamped square by square. Cheer, heckle, and call out every goalpost move.</span>
          </li>
        ) : null}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Over / Under
// ---------------------------------------------------------------------------

function TvOverUnder({ show, snapshot, membersById }: { show: Extract<OverUnderShow, { prompt: ShowPrompt }>; snapshot: LobbySnapshot; membersById: WrappedBingoTvProps["membersById"] }) {
  const { prompt } = show;
  const reveal = show.step === "over_under_reveal" ? show.revealData : undefined;
  const winner = reveal ? winningSide(reveal, prompt.line) : undefined;
  return (
    <div className="wb-card wb-ou" data-testid="wrapped-bingo-tv-ou" data-revealed={reveal ? true : undefined}>
      <header className="wb-head">
        <span className="wb-chip">Over / Under</span>
        <span className="wb-chip wb-chip-quiet rr-numeral">
          Stat {show.roundIndex + 1} of {show.totalRounds}
        </span>
      </header>
      <h2 className="wb-question" data-testid="wrapped-bingo-question">
        {prompt.title}
      </h2>
      {prompt.body ? <p className="wb-body">{prompt.body}</p> : null}
      {reveal ? <ActualValue reveal={reveal} winner={winner} unit={prompt.unit} /> : null}
      <BalanceScale line={prompt.line} unit={prompt.unit} winner={winner} tally={reveal?.sideTally} />
      {reveal ? <RevealFooter reveal={reveal} snapshot={snapshot} membersById={membersById} /> : <BetCount show={show} snapshot={snapshot} />}
      {reveal ? <AdvanceCountdown timer={show.advanceTimer} /> : null}
    </div>
  );
}

function BetCount({ show, snapshot }: { show: OverUnderShow; snapshot: LobbySnapshot }) {
  const bettors = new Set(show.answeredSeatIds);
  const crew = snapshot.players.filter((p) => p.connected || bettors.has(p.memberId));
  return (
    <footer className="wb-bets" data-testid="wrapped-bingo-bet-count">
      <p className="wb-bets-count">
        <b className="rr-numeral">
          {show.answeredSeatIds.length} / {crew.length}
        </b>{" "}
        bet
      </p>
      <ul className="wb-crew" aria-label="Who has bet">
        {crew.map((p) => (
          <li key={p.memberId} data-bet={bettors.has(p.memberId) || undefined}>
            <StickerAvatar name={p.name} imageUrl={p.avatar.selfieUrl} color={p.avatar.bodyColor} size={30} status={bettors.has(p.memberId) ? "ready" : "thinking"} />
          </li>
        ))}
      </ul>
    </footer>
  );
}

/** Counts up from 0 to the actual value once per reveal; renders the final value on the server and in tests. */
function useCountUp(target: number | undefined, durationMs = 1100): number | undefined {
  const [value, setValue] = useState(target);
  useLayoutEffect(() => {
    if (target === undefined) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setValue(target);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      setValue(target * (1 - (1 - t) ** 4));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    setValue(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return value;
}

function ActualValue({ reveal, winner, unit }: { reveal: RevealData; winner: OverUnderSide | undefined; unit: string | undefined }) {
  const counted = useCountUp(reveal.actualValue);
  const shown = counted === undefined || reveal.actualValue === undefined ? undefined : Number.isInteger(reveal.actualValue) ? Math.round(counted) : counted;
  return (
    <div className="wb-actual" data-testid="wrapped-bingo-actual">
      <p className="wb-actual-num" aria-label={`Actual: ${formatStat(reveal.actualValue)} ${unit ?? ""}`.trim()}>
        <small>Actual</small>
        <b className="rr-numeral">{formatStat(shown)}</b>
        {unit ? <span>{unit}</span> : null}
      </p>
      {winner ? (
        <p className="wb-winner-stamp" data-side={winner} data-testid="wrapped-bingo-winner">
          <SideArrow side={winner} size={24} />
          {sideLabel(winner)} WINS!
        </p>
      ) : null}
    </div>
  );
}

/** The betting line sits on the fulcrum; on reveal the winning pan drops and glows gold. */
function BalanceScale({ line, unit, winner, tally }: { line: number | undefined; unit: string | undefined; winner: OverUnderSide | undefined; tally: RevealData["sideTally"] }) {
  return (
    <figure className="wb-scale" data-tilt={winner ?? "level"} data-testid="wrapped-bingo-scale">
      <div className="wb-beam">
        <Pan side="under" winner={winner} count={tally?.under} />
        <Pan side="over" winner={winner} count={tally?.over} />
      </div>
      <figcaption className="wb-line-plate" data-testid="wrapped-bingo-line">
        <small>OVER / UNDER</small>
        <b className="rr-numeral">{formatStat(line)}</b>
        {unit ? <span>{unit}</span> : null}
      </figcaption>
      <span className="wb-post" aria-hidden />
    </figure>
  );
}

function SideArrow({ side, size }: { side: OverUnderSide; size: number }) {
  const Arrow = side === "over" ? ArrowUp : ArrowDown;
  return <Arrow size={size} strokeWidth={3.2} aria-hidden />;
}

function Pan({ side, winner, count }: { side: OverUnderSide; winner: OverUnderSide | undefined; count: number | undefined }) {
  return (
    <div className={`wb-pan wb-pan-${side}`} data-won={winner === side || undefined} data-lost={(winner && winner !== side) || undefined}>
      <span className="wb-pan-cord" aria-hidden />
      <div className="wb-pan-dish">
        <span className="wb-pan-label">
          <SideArrow side={side} size={20} />
          {sideLabel(side)}
        </span>
        {count !== undefined ? (
          <span className="wb-pan-count rr-numeral" data-testid={`wrapped-bingo-pan-${side}`}>
            {count} {count === 1 ? "bet" : "bets"}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function RevealFooter({ reveal, snapshot, membersById }: { reveal: RevealData; snapshot: LobbySnapshot; membersById: WrappedBingoTvProps["membersById"] }) {
  const split = sidePercents(reveal.sideTally);
  const rows = pointRows(reveal.points);
  return (
    <footer className="wb-reveal-foot">
      {split.total > 0 ? (
        <div className="wb-split" data-testid="wrapped-bingo-split" aria-label={`Under ${split.under}%, Over ${split.over}%`}>
          <span className="wb-split-under" style={{ flexGrow: Math.max(split.under, 1) }}>
            UNDER <b className="rr-numeral">{split.under}%</b>
          </span>
          <span className="wb-split-over" style={{ flexGrow: Math.max(split.over, 1) }}>
            OVER <b className="rr-numeral">{split.over}%</b>
          </span>
        </div>
      ) : (
        <p className="wb-quiet">Nobody bet. Bold.</p>
      )}
      {reveal.alreadyScored ? (
        <p className="wb-quiet" data-testid="wrapped-bingo-already-scored">
          Already scored this one. No double dipping.
        </p>
      ) : rows.length > 0 ? (
        <ul className="wb-points" data-testid="wrapped-bingo-points" aria-label="Points this round">
          {rows.map(({ seatId, points }) => {
            const p = findPlayer(snapshot, seatId);
            const name = seatName(seatId, membersById, snapshot);
            return (
              <li key={seatId} data-member={seatId}>
                <StickerAvatar name={name} imageUrl={p?.avatar.selfieUrl} color={p?.avatar.bodyColor} size={28} />
                <span>{name}</span>
                <b className="rr-numeral">+{points.toLocaleString("en-US")}</b>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="wb-quiet" data-testid="wrapped-bingo-no-points">
          Nobody called it. The family surprised itself.
        </p>
      )}
      {reveal.note ? <p className="wb-note">{reveal.note}</p> : null}
    </footer>
  );
}

// ---------------------------------------------------------------------------
// Goal Bingo spotlight
// ---------------------------------------------------------------------------

function TvSpotlight({ show, snapshot, reactions }: { show: SpotlightShow; snapshot: LobbySnapshot; reactions: WrappedBingoReactionBurst[] }) {
  const spot = show.bingoSpotlight;
  const owner = findPlayer(snapshot, spot.memberId);
  const lines = completeLines(spot.cells);
  const focus = spotlitCell(spot);
  return (
    <div className="wb-card wb-spot" data-testid="wrapped-bingo-tv-spotlight" data-member={spot.memberId}>
      <header className="wb-spot-head">
        <StickerAvatar name={spot.memberName} imageUrl={owner?.avatar.selfieUrl} color={owner?.avatar.bodyColor} hat={owner?.avatar.hat} size={44} />
        <div className="wb-spot-title">
          <h2>{spot.memberName}'s 2026 Goal Bingo</h2>
          <p className="rr-numeral">
            Card {spot.memberIndex + 1} of {spot.totalMembers} · <b>{doneCount(spot.cells)}</b> goals crushed
          </p>
        </div>
        {spot.revealedLines > 0 ? (
          <span className="wb-bingo-badge" data-testid="wrapped-bingo-badge" key={spot.revealedLines}>
            BINGO!{spot.revealedLines > 1 ? <small className="rr-numeral">×{spot.revealedLines}</small> : null}
          </span>
        ) : null}
      </header>
      {focus ? <SpotlightCallout cell={focus} /> : <p className="wb-spot-hint">Stamping goals… watch the card!</p>}
      <BingoBoard spotlight={spot} glow={lineCellSet(lines)} />
      <ReactionMeter reactions={spot.reactions} bursts={reactions} />
    </div>
  );
}

function SpotlightCallout({ cell }: { cell: SpotlightCell }) {
  const tone = cellTone(cell);
  return (
    <div className="wb-callout" data-tone={tone} data-testid="wrapped-bingo-callout" key={`${cell.index}-${tone}`}>
      <span className="wb-callout-pos rr-numeral">{cellPosition(cell.index)}</span>
      <p className="wb-callout-text">{cell.text || "(blank square)"}</p>
      <span className="wb-callout-verdict">{verdictFor(cell)}</span>
    </div>
  );
}

function BingoBoard({ spotlight, glow }: { spotlight: BingoSpotlight; glow: ReadonlySet<number> }) {
  // Stamps slam in board order, so a "stamp all" reads as one sweep rather than 25 simultaneous pops.
  let stampOrder = 0;
  return (
    <ol className="wb-board" data-testid="wrapped-bingo-board" aria-label={`${spotlight.memberName}'s bingo card`}>
      {spotlight.cells.map((cell) => {
        const tone = cellTone(cell);
        const order = tone === "done" ? stampOrder++ : 0;
        return (
          <li
            key={cell.index}
            className="wb-cell"
            data-tone={tone}
            data-index={cell.index}
            data-line={glow.has(cell.index) || undefined}
            data-spot={spotlight.spotlightCell === cell.index || undefined}
            style={{ "--wb-order": order } as CSSProperties}
          >
            {tone === "free" ? <span className="wb-free-badge">FREE</span> : <span className="wb-cell-text">{cell.text}</span>}
            {tone === "done" ? (
              <span className="wb-stamp" aria-label="Done">
                <Icons.Check size={30} />
              </span>
            ) : null}
            {tone === "not_done" ? <span className="wb-next-tag">Next year!</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function ReactionMeter({ reactions, bursts }: { reactions: BingoSpotlight["reactions"]; bursts: WrappedBingoReactionBurst[] }) {
  const total = reactionTotal(reactions);
  return (
    <footer className="wb-react" data-testid="wrapped-bingo-reactions">
      <ul className="wb-react-counts" aria-label={`${total} crowd reactions`}>
        {REACTIONS.map((r) => (
          <li key={r.id} data-reaction={r.id} data-active={(reactions[r.id] ?? 0) > 0 || undefined}>
            <span className="wb-react-emoji" aria-hidden>
              {r.emoji}
            </span>
            <span className="wb-react-label">{r.short}</span>
            <b className="rr-numeral" key={reactions[r.id] ?? 0}>
              {reactions[r.id] ?? 0}
            </b>
          </li>
        ))}
      </ul>
      <ul className="wb-bursts" aria-hidden>
        {recentBursts(bursts).map((b, i) => (
          <li key={b.id} style={{ "--wb-lane": i } as CSSProperties}>
            {reactionMeta(b.reaction).emoji} {b.name}
          </li>
        ))}
      </ul>
    </footer>
  );
}
