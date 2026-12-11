/**
 * Act 5 on `/tv`: 2026 Goal Bingo. Before each card, a Goal Count Guess (DER-78: four count brackets on the A–D
 * rugs; the exact bracket pays, a neighbour pays "Close!"), then that card's spotlight (a 5×5 card that gets
 * ink-stamped live). One cel-shaded HTML panel docked top-right over the live 3D island (D-18), so the chibis stay
 * visible and playable below. No extra canvas (D-17).
 */
import { useLayoutEffect, useState, type CSSProperties } from "react";
import type { BingoSpotlight, LobbySnapshot, RevealData, ShowPrompt } from "@rewind-rumble/protocol";
import { Icons, StickerAvatar } from "@rewind-rumble/design-system";
import {
  bracketCounts,
  bracketLetter,
  bracketVerdict,
  cellPosition,
  cellTone,
  completeLines,
  doneCount,
  findPlayer,
  followRowHit,
  goalTotal,
  lineCellSet,
  pointRows,
  REACTIONS,
  reactionMeta,
  reactionTotal,
  recentBursts,
  seatName,
  spotlitCell,
  verdictFor,
  type BoardHit,
  type HitTrack,
  type RowHit,
  type SpotlightCell,
} from "./model";
import type { GoalGuessShow, SpotlightShow, WrappedBingoReactionBurst, WrappedBingoTvProps } from "./types";
import { AdvanceCountdown } from "../shared/AdvanceCountdown";
import { HowToPlay } from "../shared/howToPlay";
import "./wrappedBingo.css";

export function WrappedBingoTvStage({ show, snapshot, membersById, reactions }: WrappedBingoTvProps) {
  return (
    <section className="wb wb-tv" data-testid="wrapped-bingo-tv" data-step={show.step} aria-live="polite">
      {show.step === "intro" && <TvIntro bingoCards={show.bingoCards ?? show.totalRounds} />}
      {(show.step === "goal_guess" || show.step === "goal_guess_reveal") && <TvGoalGuess show={show} snapshot={snapshot} membersById={membersById} />}
      {show.step === "bingo_spotlight" && <TvSpotlight show={show} snapshot={snapshot} reactions={reactions} />}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Intro
// ---------------------------------------------------------------------------

/** DER-78: the How to Play card, then what's on: a Goal Count Guess before each card's Live Goal Bingo (none without cards). */
function TvIntro({ bingoCards }: { bingoCards: number }) {
  return (
    <div className="wb-card wb-intro" data-testid="wrapped-bingo-tv-intro" data-bingo={bingoCards > 0 || undefined}>
      <HowToPlay phase="act5_wrapped_bingo">
        {bingoCards > 0 ? (
          <>
            <span className="rr-howto-chip" data-testid="wrapped-bingo-intro-guess">
              🎯 Goal Count Guess
            </span>
            <span className="rr-howto-chip" data-testid="wrapped-bingo-intro-bingo">
              ✅ Live Goal Bingo
            </span>
            <span className="rr-numeral">
              {bingoCards} {bingoCards === 1 ? "goal card" : "goal cards"}
            </span>
          </>
        ) : (
          <span data-testid="wrapped-bingo-intro-skip">No goal cards uploaded, so we head straight to the Finale!</span>
        )}
      </HowToPlay>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Goal Count Guess
// ---------------------------------------------------------------------------

function TvGoalGuess({ show, snapshot, membersById }: { show: Extract<GoalGuessShow, { prompt: ShowPrompt }>; snapshot: LobbySnapshot; membersById: WrappedBingoTvProps["membersById"] }) {
  const { prompt } = show;
  const reveal = show.step === "goal_guess_reveal" ? show.revealData : undefined;
  return (
    <div className="wb-card wb-gg" data-testid="wrapped-bingo-tv-guess" data-revealed={reveal ? true : undefined}>
      <header className="wb-head">
        <span className="wb-chip">🎯 Goal Count Guess</span>
        <span className="wb-chip wb-chip-quiet rr-numeral">
          Card {show.roundIndex + 1} of {show.totalRounds}
        </span>
      </header>
      <h2 className="wb-question" data-testid="wrapped-bingo-question">
        {prompt.title}
      </h2>
      {reveal ? <GoalCount reveal={reveal} total={goalTotal(prompt)} /> : prompt.body ? <p className="wb-body">{prompt.body}</p> : null}
      <Brackets prompt={prompt} reveal={reveal} />
      {reveal ? <RevealFooter reveal={reveal} snapshot={snapshot} membersById={membersById} /> : <BetCount show={show} snapshot={snapshot} />}
      {reveal ? <AdvanceCountdown timer={show.advanceTimer} /> : null}
    </div>
  );
}

/** The four count brackets, lettered like the floor rugs; on the reveal the exact one glows gold and its neighbours say "Close!". */
function Brackets({ prompt, reveal }: { prompt: ShowPrompt; reveal: RevealData | undefined }) {
  const counts = reveal ? bracketCounts(reveal) : {};
  return (
    <ol className="wb-brackets" data-testid="wrapped-bingo-brackets" data-count={prompt.choices.length}>
      {prompt.choices.map((c, i) => {
        const verdict = reveal ? bracketVerdict(prompt, reveal.correctChoiceId, c.id) : undefined;
        const n = counts[c.id] ?? 0;
        return (
          <li key={c.id} className="wb-bracket" data-slot={i} data-choice-id={c.id} data-verdict={verdict} data-testid={`wrapped-bingo-bracket-${c.id}`}>
            <span className="wb-bracket-letter" aria-hidden>
              {bracketLetter(i)}
            </span>
            <span className="wb-bracket-label rr-numeral">{c.label}</span>
            {reveal ? (
              <span className="wb-bracket-count rr-numeral">
                {n} {n === 1 ? "bet" : "bets"}
              </span>
            ) : null}
            {verdict === "won" ? <span className="wb-bracket-tag">Exact!</span> : verdict === "close" ? <span className="wb-bracket-tag">Close!</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function BetCount({ show, snapshot }: { show: GoalGuessShow; snapshot: LobbySnapshot }) {
  const bettors = new Set(show.answeredSeatIds);
  // The card's owner sits out their own guess, so they are never "thinking".
  const owner = "prompt" in show ? show.prompt.cardOwnerSeatId : undefined;
  const crew = snapshot.players.filter((p) => (p.connected || bettors.has(p.memberId)) && p.memberId !== owner);
  return (
    <footer className="wb-bets" data-testid="wrapped-bingo-bet-count">
      <p className="wb-bets-count">
        <b className="rr-numeral">
          {show.answeredSeatIds.length} / {crew.length}
        </b>{" "}
        locked in
      </p>
      <ul className="wb-crew" aria-label="Who has guessed">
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

/** "Crushed 9 of 24 goals", the count rolling up, before the card gets stamped. */
function GoalCount({ reveal, total }: { reveal: RevealData; total: number | undefined }) {
  const counted = useCountUp(reveal.actualValue);
  const shown = counted === undefined ? "?" : Math.round(counted);
  const of = total !== undefined ? ` of ${total}` : "";
  return (
    <div className="wb-actual" data-testid="wrapped-bingo-actual">
      <p className="wb-actual-num" aria-label={`Crushed ${reveal.actualValue ?? "?"}${of} goals`}>
        <small>Crushed</small>
        <b className="rr-numeral">{shown}</b>
        <span>{of.trim()} goals</span>
      </p>
      <p className="wb-winner-stamp" data-testid="wrapped-bingo-winner">
        Stamping it live!
      </p>
    </div>
  );
}

/** Who scored: the exact bracket (plus the fastest bonus) and, tagged "Close!", the neighbours (the only other points a guess pays). */
function RevealFooter({ reveal, snapshot, membersById }: { reveal: RevealData; snapshot: LobbySnapshot; membersById: WrappedBingoTvProps["membersById"] }) {
  const rows = pointRows(reveal.points);
  const bets = reveal.tally.reduce((n, t) => n + t.count, 0);
  const exact = new Set(reveal.winnerSeatIds);
  return (
    <footer className="wb-reveal-foot">
      {bets === 0 ? <p className="wb-quiet">Nobody guessed. Bold.</p> : null}
      {reveal.alreadyScored ? (
        <p className="wb-quiet" data-testid="wrapped-bingo-already-scored">
          Already scored this one. No double dipping.
        </p>
      ) : rows.length > 0 ? (
        <ul className="wb-points" data-testid="wrapped-bingo-points" aria-label="Points this round">
          {rows.map(({ seatId, points }) => {
            const p = findPlayer(snapshot, seatId);
            const name = seatName(seatId, membersById, snapshot);
            const close = !exact.has(seatId);
            return (
              <li key={seatId} data-member={seatId} data-close={close || undefined}>
                <StickerAvatar name={name} imageUrl={p?.avatar.selfieUrl} color={p?.avatar.bodyColor} size={28} />
                <span>{name}</span>
                {close ? <em className="wb-close">Close!</em> : null}
                <b className="rr-numeral">+{points.toLocaleString("en-US")}</b>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="wb-quiet" data-testid="wrapped-bingo-no-points">
          Nobody called it. The card's about to prove it.
        </p>
      )}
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
  const hit = useRowHit(spot);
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
      <BingoBoard spotlight={spot} glow={lineCellSet(lines)} hit={hit} />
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

function useRowHit(spot: BingoSpotlight): BoardHit | null {
  const [track, setTrack] = useState<HitTrack>({ spot, hit: null });
  if (track.spot === spot) return track.hit;
  const next = followRowHit(track, spot);
  setTrack(next);
  return next.hit;
}

/** Five sparks each way along the row, fanned ±28° around horizontal. */
const SPARK_ANGLES = [-28, -14, 0, 14, 28, 152, 166, 180, 194, 208];

/** DER-124: the boom's dust cloud, puffs drifting out both ways along the row (em, then scale). */
const DUST_PUFFS: ReadonlyArray<readonly [number, number]> = [
  [-9, 1.8],
  [-5, 2.2],
  [-1.5, 1.6],
  [1.5, 1.6],
  [5, 2.2],
  [9, 1.8],
];

/** The row's boom (sparks and a dust cloud across the row, a bigger gold ring for a new bingo line) or a small grey dud puff. */
function RowBurst({ hit }: { hit: RowHit }) {
  return (
    <span
      className="wb-hit"
      data-testid="wrapped-bingo-hit"
      data-kind={hit.kind}
      data-line={hit.line || undefined}
      style={{ "--wb-hit-row": hit.row ?? 2 } as CSSProperties}
      aria-hidden
    >
      <span className="wb-hit-ring" />
      {hit.kind === "boom" ? (
        <>
          {DUST_PUFFS.map(([x, size]) => (
            <span key={`dust${x}`} className="wb-hit-dust" style={{ "--wb-dust-x": `${x}em`, "--wb-dust-s": size } as CSSProperties} />
          ))}
          {SPARK_ANGLES.map((deg) => (
            <span key={deg} className="wb-hit-spark" style={{ "--wb-spark-angle": `${deg}deg` } as CSSProperties} />
          ))}
        </>
      ) : (
        <span className="wb-hit-puff">pfft</span>
      )}
    </span>
  );
}

export function BingoBoard({ spotlight, glow, hit }: { spotlight: BingoSpotlight; glow: ReadonlySet<number>; hit: BoardHit | null }) {
  // Stamps slam in board order, so a "stamp all" reads as one sweep rather than 25 simultaneous pops; a row hit
  // counts only its own fresh stamps, which wait for the rumble.
  let stampOrder = 0;
  const fresh = new Set(hit?.cells);
  return (
    <div className="wb-board-wrap">
      <ol
        className="wb-board"
        data-testid="wrapped-bingo-board"
        data-hit={hit?.kind}
        data-hit-row={hit?.row ?? undefined}
        data-hit-line={hit?.line || undefined}
        data-beat={hit?.beat}
        aria-label={`${spotlight.memberName}'s bingo card`}
      >
        {spotlight.cells.map((cell) => {
          const tone = cellTone(cell);
          const order = tone === "done" && (!hit || fresh.has(cell.index)) ? stampOrder++ : 0;
          return (
            <li
              key={cell.index}
              className="wb-cell"
              data-tone={tone}
              data-index={cell.index}
              data-fresh={fresh.has(cell.index) || undefined}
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
      {/* The last row's burst keeps its key (so it plays on, not restarts) while the new row's lands over it. */}
      {hit ? [hit.trail, hit].map((h) => (h ? <RowBurst key={h.key} hit={h} /> : null)) : null}
    </div>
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
