/**
 * Act 4 on `/tv`: a talk-show "Hot Seat" panel that floats in the upper-right stage zone while the
 * live Rapier island keeps running underneath (D-18). Pure HTML/CSS over the shared canvas (D-17),
 * no extra WebGL. Reads `ShowPrompt` while voting and `RevealData` only on the reveal step, so who
 * picked what (#111) shows only once voting closes.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { HOT_SEAT_PHASE_TITLES } from "@rewind-rumble/protocol";
import type { FeudBoardView, FeudTeam, HotSeatPhase, JeopardyPublicState, RevealData, SentencePublicState, ShowChoice, ShowPrompt } from "@rewind-rumble/protocol";
import { StickerAvatar } from "@rewind-rumble/design-system";
import { StagePhoto } from "../shared/StagePhoto";
import { TextAnswers } from "../receipts/quiz";
import { feudTileCompact } from "./feudFit";
import { jeopardyAnswerCompact, jeopardyClueCompact } from "./jeopardyFit";
import {
  ACT_TITLE,
  REACTIONS,
  authorChoice,
  choiceLetter,
  feudRows,
  feudBanner,
  feudShares,
  FEUD_TEAM_LABEL,
  isNomineeVote,
  isReadRoomKind,
  isTwoSided,
  jeopardyBanner,
  jeopardyResultLine,
  repOf,
  repsVersus,
  liveCounts,
  splitCallers,
  splitMajority,
  rightGuessers,
  surveyCallout,
  hotSeatWinners,
  howItWorksFor,
  HOT_SEAT_PHASE_BLURB,
  SENTENCE_FIT_FLOOR,
  SENTENCE_PAGE_MS,
  sentencePages,
  shrinkSentenceFit,
  sentenceProgress,
  sentenceStandings,
  kindLabel,
  memberIndex,
  memberName,
  phaseCardOf,
  pointDeltas,
  revealPickers,
  revealSplit,
  topRows,
  MAX_PICKER_FACES,
  sumCounts,
  voteProgress,
  writeIns,
  writeInCeiling,
  writeInParade,
  revealFoldPx,
  type RevealPickers,
  type SplitRow,
  type WriteIn,
} from "./model";
import { HS_MAX_VOTERS, roomyVoteScale } from "./roomyFit";
import type { HotSeatMember, HotSeatReactionBurst, HotSeatRevealShow, HotSeatShow, HotSeatTvProps } from "./types";
import { AdvanceCountdown } from "../shared/AdvanceCountdown";
import { HowToPlay } from "../shared/howToPlay";
import "./hotSeat.css";

const SWATCHES = ["coral", "sky", "mint", "lavender", "tangerine", "berry", "peach", "sunbeam"] as const;
const MAX_POPS = 6;
const MAX_POINT_CHIPS = 6;
const MAX_BAR_ROWS = 4;
/** #111 picker face sizes (px): beside a bar row, under a Who Wrote That?! tile or a Feud answer, in a bubble. */
const PICKER_SIZE_ROW = 36;
const PICKER_SIZE_TILE = 34;
const PICKER_SIZE_BUBBLE = 30;
/** Faces in one write-in bubble before the rest fold into `+k`: an answer all 12 players typed keeps room for its text. */
const MAX_BUBBLE_FACES = 4;
/** A write-in typed by this many players or more puts its faces on their own line above the text. */
const CROWD_AUTHORS = 3;
/** Faces in the "+N more write-ins" strip before the rest fold into `+N`: every author of a 12-player party fits. */
const MAX_MORE_FACES = 12;
/** A group this small gets name chips; a bigger one stacks bare faces. */
const NAMED_PICKERS = 2;

function swatch(index: number): CSSProperties {
  const id = SWATCHES[index % SWATCHES.length];
  return { "--hs-c": `var(--rr-${id}-500)`, "--hs-c-lip": `var(--rr-${id}-600)` } as CSSProperties;
}

export function HotSeatTvStage({ show, snapshot, membersById, reactions, survey }: HotSeatTvProps & { survey?: boolean }) {
  const members = memberIndex(snapshot, membersById, show.step === "reveal" ? show.revealData : undefined);
  const kind = show.step === "intro" ? undefined : show.prompt.kind;
  const roomy = show.step === "vote" ? roomyVoteScale(show.prompt) : null;
  const phaseCard = show.step === "intro" ? null : phaseCardOf(show);
  return (
    <section
      className="rr-hs-tv"
      data-testid="hotseat-tv"
      data-step={show.step}
      data-kind={kind}
      data-feud-stage={show.step !== "intro" ? show.feud?.stage : undefined}
      data-jeopardy-phase={show.step !== "intro" ? show.jeopardy?.phase : undefined}
      data-roomy={roomy !== null ? "true" : undefined}
      style={roomy !== null ? ({ "--hs-fit": roomy.fit, "--hs-tv-fit": roomy.tv } as CSSProperties) : undefined}
      aria-label={survey ? "Act 2 · Unhinged Survey" : ACT_TITLE}
      aria-live="polite"
    >
      {show.step === "intro" ? (
        <IntroCard totalRounds={show.totalRounds} />
      ) : show.sentence ? (
        <>
          <Marquee surveyAct={survey} prompt={show.prompt} roundIndex={show.roundIndex} totalRounds={show.totalRounds} />
          <SentenceStage kind={show.prompt.kind} title={show.prompt.title} sentence={show.sentence} snapshot={snapshot} members={members} />
          {show.step === "reveal" ? <AdvanceCountdown timer={show.advanceTimer} /> : null}
        </>
      ) : show.jeopardy ? (
        <>
          <Marquee surveyAct={survey} prompt={show.prompt} roundIndex={show.roundIndex} totalRounds={show.totalRounds} />
          <JeopardyStage jeopardy={show.jeopardy} members={members} note={show.step === "reveal" ? show.revealData.note : undefined} />
          {show.step === "reveal" ? <AdvanceCountdown timer={show.advanceTimer} /> : null}
        </>
      ) : show.feud ? (
        <>
          <Marquee surveyAct={survey} prompt={show.prompt} roundIndex={show.roundIndex} totalRounds={show.totalRounds} />
          <h2 className="rr-hs-question">{show.prompt.title}</h2>
          <FeudStage feud={show.feud} members={members} />
          {show.step === "reveal" ? <AdvanceCountdown timer={show.advanceTimer} /> : null}
        </>
      ) : (
        <>
          <Marquee surveyAct={survey} prompt={show.prompt} roundIndex={show.roundIndex} totalRounds={show.totalRounds} />
          <h2 className="rr-hs-question">{show.prompt.title}</h2>
          {show.prompt.body ? <p className="rr-hs-body">{show.prompt.body}</p> : null}
          {show.prompt.kind === "who_wrote_that" && show.prompt.quote ? (
            <QuoteCard quote={show.prompt.quote} roster={show.prompt.choices.length > 0} compact={show.step === "reveal"} />
          ) : null}
          {show.step === "vote" ? (
            <VoteBoard show={show} snapshot={snapshot} prompt={show.prompt} members={members} />
          ) : (
            <>
              <RevealBoard show={show} members={members} />
              <AdvanceCountdown timer={show.advanceTimer} />
            </>
          )}
        </>
      )}
      {phaseCard && show.step !== "intro" ? <PhaseCard key={show.prompt.roundId} phase={phaseCard} /> : null}
      <ReactionPops reactions={reactions} />
    </section>
  );
}

/** How long the TV holds a phase's title card over its first round. */
export const PHASE_CARD_MS = 3_200;

/**
 * DER-110: Act 4 plays in phases (all Would You Rather, then Finish the Sentence, Most Likely To, Family Feud and
 * Personal Jeopardy last). The first round of each phase opens under its title card, which lifts on its own. It
 * overlays the panel, so no 720p/1080p fit changes.
 */
function PhaseCard({ phase }: { phase: HotSeatPhase }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const t = window.setTimeout(() => setShown(false), PHASE_CARD_MS);
    return () => window.clearTimeout(t);
  }, []);
  return shown ? (
    <div className="rr-hs-phase-card" data-testid="hotseat-phase-card" data-phase={phase} role="status">
      <p className="rr-hs-sign">Up next</p>
      <h2 className="rr-hs-phase-title">{HOT_SEAT_PHASE_TITLES[phase]}</h2>
      <p className="rr-hs-phase-blurb">{HOT_SEAT_PHASE_BLURB[phase]}</p>
    </div>
  ) : null;
}

/** DER-78: the Act 4 intro is its How to Play card, the round count under the three steps. */
function IntroCard({ totalRounds }: { totalRounds: number }) {
  return (
    <HowToPlay phase="act3_hot_seat" testId="hotseat-intro">
      <p className="rr-hs-sign rr-hs-sign-big" aria-hidden="true">
        <span>On Air</span>
      </p>
      <span className="rr-howto-chip" data-testid="hotseat-round-count">
        {totalRounds} {totalRounds === 1 ? "question" : "questions"}
      </span>
    </HowToPlay>
  );
}

function Marquee({ surveyAct, prompt, roundIndex, totalRounds }: { surveyAct?: boolean; prompt: ShowPrompt; roundIndex: number; totalRounds: number }) {
  // DER-79: the "how it works" pill rides the marquee row (no extra height, so every 720p/1080p fit holds) and
  // ellipsizes when the row runs out of width. DER-109: a survey-results round says so there.
  const tip = prompt.kind === "who_wrote_that" && prompt.allowText && !prompt.choices.length ? "Guess the name" : howItWorksFor(prompt);
  const survey = prompt.surveyRespondents !== undefined;
  return (
    <header className="rr-hs-marquee" data-survey={survey ? "true" : undefined}>
      <span className="rr-hs-sign">{surveyAct ? "Survey" : "Hot Seat"}</span>
      <span className="rr-hs-kind">{kindLabel(prompt.kind)}</span>
      {tip ? (
        <span className="rr-hs-how" data-testid="hotseat-how" title={tip}>
          <span aria-hidden="true">{survey ? "📋" : "💡"}</span> {tip}
        </span>
      ) : null}
      <span className="rr-hs-round" data-testid="hotseat-round">
        {roundIndex + 1} / {totalRounds}
      </span>
    </header>
  );
}

// ---------------------------------------------------------------------------
// Vote
// ---------------------------------------------------------------------------

/** DER-72: nominee faces size from `--hs-nominee-face` (54px unless a roomy card grows them with the screen). */
const NOMINEE_FACE = { "--_size": "var(--hs-nominee-face, 54px)" } as CSSProperties;

function VoteBoard({
  show,
  snapshot,
  prompt,
  members,
}: {
  show: HotSeatShow;
  snapshot: HotSeatTvProps["snapshot"];
  prompt: ShowPrompt;
  members: Record<string, HotSeatMember>;
}) {
  const { answered, total } = voteProgress(show, snapshot);
  return (
    <>
      {prompt.allowText && !prompt.choices.length ? null : isTwoSided(prompt) ? (
        <div className="rr-hs-sides" data-testid="hotseat-sides">
          <SidePill choice={prompt.choices[0]} index={0} />
          <span className="rr-hs-vs" aria-hidden="true">
            vs
          </span>
          <SidePill choice={prompt.choices[1]} index={1} />
        </div>
      ) : prompt.kind === "who_wrote_that" ? (
        <AuthorTiles prompt={prompt} members={members} />
      ) : prompt.kind === "survey_says" ? (
        <FeudBoardHidden prompt={prompt} />
      ) : isNomineeVote(prompt.kind) ? (
        <ul className="rr-hs-nominees" data-testid="hotseat-nominees">
          {prompt.choices.map((c, i) => (
            <li key={c.id} className="rr-hs-nominee">
              <Avatar member={c.memberId ? members[c.memberId] : undefined} fallbackName={c.label} index={i} size={54} style={NOMINEE_FACE} />
              <span>{c.label}</span>
            </li>
          ))}
        </ul>
      ) : (
        <ol className="rr-hs-options" data-testid="hotseat-options">
          {prompt.choices.map((c, i) => (
            <li key={c.id} style={swatch(i)}>
              <b className="rr-hs-letter">{choiceLetter(i)}</b>
              <span>{c.label}</span>
            </li>
          ))}
        </ol>
      )}
      <footer className="rr-hs-foot">
        <span className="rr-hs-progress" data-testid="hotseat-progress">
          {total === null ? (
            <>
              <b>{answered}</b> locked in
            </>
          ) : (
            <>
              <b>{answered}</b> / {total} voted
            </>
          )}
        </span>
        <ul className="rr-hs-pips" aria-label="Locked in">
          {show.answeredSeatIds.slice(0, HS_MAX_VOTERS).map((id, i) => (
            <li key={id}>
              <Avatar member={members[id]} fallbackName={memberName(members, id)} index={i} size={34} />
            </li>
          ))}
          {show.answeredSeatIds.length > HS_MAX_VOTERS ? (
            <li className="rr-hs-pips-more" data-testid="hotseat-pips-more">
              +{show.answeredSeatIds.length - HS_MAX_VOTERS}
            </li>
          ) : null}
        </ul>
        {prompt.allowText ? <span className="rr-hs-hint">{prompt.choices.length ? "Write-ins welcome" : "Type a name on your phone"}</span> : null}
      </footer>
    </>
  );
}

function SidePill({ choice, index }: { choice: ShowChoice; index: number }) {
  return (
    <div className="rr-hs-side" style={swatch(index)} data-choice-id={choice.id}>
      <b className="rr-hs-letter">{choiceLetter(index)}</b>
      <span>{choice.label}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reveal
// ---------------------------------------------------------------------------

function RevealBoard({ show, members }: { show: HotSeatRevealShow; members: Record<string, HotSeatMember> }) {
  const { prompt, revealData } = show;
  const pickers = revealPickers(revealData);
  if (isReadRoomKind(prompt.kind) && revealData.surveySplit) {
    return (
      <div className="rr-hs-reveal" data-testid="hotseat-reveal">
        <SurveySplitCard reveal={revealData} members={members} />
        <Guessers seatIds={splitCallers(revealData)} points={revealData.points} members={members} title={prompt.kind === "spot_the_minority" ? "Spotted them" : "Read the room"} />
        {revealData.alreadyScored ? <Scoreboard show={show} members={members} /> : null}
      </div>
    );
  }
  // DER-109: the family's verdict (one name on the pregame survey): who they named, who named them, who called it.
  if (prompt.kind === "most_likely" && revealData.surveySplit) {
    const voters = revealData.surveySplit.flatMap((side) => side.members);
    return (
      <div className="rr-hs-reveal" data-testid="hotseat-reveal" data-verdict="true">
        <Spotlight winners={hotSeatWinners(prompt, revealData)} note={revealData.note} members={members} />
        <p className="rr-hs-legend" data-testid="hotseat-named-by">
          <span className="rr-hs-guessers-title">Named by</span>
          <Pickers
            forId="named-by"
            seatIds={voters.map((m) => m.memberId)}
            members={members}
            names={Object.fromEntries(voters.map((m) => [m.memberId, m.name]))}
            size={PICKER_SIZE_ROW}
            named={NAMED_PICKERS}
          />
        </p>
        <Guessers seatIds={rightGuessers(revealData)} points={revealData.points} members={members} />
        {revealData.alreadyScored ? <Scoreboard show={show} members={members} /> : null}
      </div>
    );
  }
  if (prompt.kind === "who_wrote_that" || prompt.kind === "survey_says") {
    const by = revealData.note?.startsWith("Nominated: ") ? revealData.note.split(" — by ")[1] : undefined;
    const nominator = by && Object.values(members).find((m) => m.name === by);
    return (
      <div className="rr-hs-reveal" data-testid="hotseat-reveal">
        {by && <p className="rr-act-note">
          {nominator && <Avatar member={nominator} fallbackName={by} index={0} size={32} />}
          {revealData.note}
        </p>}
        {prompt.allowText && !prompt.choices.length ? (
          <>
            {!by && <p className="rr-act-note">{revealData.note}</p>}
            <TextAnswers reveal={revealData} />
          </>
        ) : prompt.kind === "who_wrote_that" ? (
          <AuthorTiles prompt={prompt} members={members} reveal={revealData} pickers={pickers} />
        ) : (
          <FeudBoard prompt={prompt} reveal={revealData} pickers={pickers} members={members} />
        )}
        <Guessers seatIds={rightGuessers(revealData)} points={revealData.points} members={members} />
        {revealData.alreadyScored ? <Scoreboard show={show} members={members} /> : null}
      </div>
    );
  }
  const allRows = revealSplit(prompt, revealData);
  const rows = topRows(allRows, MAX_BAR_ROWS);
  const shownIds = new Set(rows.map((r) => r.choice.id));
  // Pickers of rows the TV has no room for share one "Other picks" row, so nobody's pick goes missing.
  const otherPickers = allRows
    .filter((r) => !shownIds.has(r.choice.id))
    .flatMap((r) => pickers.byChoice[r.choice.id] ?? [])
    .sort();
  const hasSurvey = rows.some((r) => r.survey !== null);
  // Survey write-ins belong to Wild Scenarios; a typed answer from tonight always shows with its author.
  const bubbles = writeIns(revealData).filter((w) => prompt.kind === "scenario" || w.seatIds.length > 0);
  return (
    <div className="rr-hs-reveal" data-testid="hotseat-reveal">
      {prompt.kind === "most_likely" ? (
        <Spotlight winners={hotSeatWinners(prompt, revealData)} note={revealData.note} members={members} />
      ) : null}
      <SplitBars
        rows={rows}
        pickers={pickers}
        otherPickers={otherPickers}
        hasSurvey={hasSurvey}
        members={members}
        compact={bubbles.length > 0}
        withTitle={prompt.kind !== "most_likely"}
        noVotes={sumCounts(revealData.tally) === 0 && revealData.textAnswers.length === 0}
      />
      {bubbles.length > 0 ? <WriteInParade answers={bubbles} members={members} /> : null}
      <Scoreboard show={show} members={members} />
    </div>
  );
}

function SplitBars({
  rows,
  pickers,
  otherPickers,
  hasSurvey,
  members,
  compact,
  withTitle,
  noVotes,
}: {
  rows: SplitRow[];
  pickers: RevealPickers;
  otherPickers: string[];
  hasSurvey: boolean;
  members: Record<string, HotSeatMember>;
  compact: boolean;
  withTitle: boolean;
  noVotes: boolean;
}) {
  // The title doubles as the bar legend: each phrase carries its bar's swatch.
  const legend = hasSurvey ? (
    <>
      <span className="rr-hs-key is-survey">Family pre-game survey</span> vs.{" "}
      <span className="rr-hs-key is-live">tonight's room!</span>
    </>
  ) : noVotes ? (
    "Nobody voted yet!"
  ) : (
    "Tonight's room has spoken!"
  );
  return (
    <div className={`rr-hs-split${compact ? " is-compact" : ""}${hasSurvey ? "" : " is-solo"}`}>
      {withTitle ? (
        <p className="rr-hs-legend">
          <span className="rr-hs-versus" data-testid="hotseat-versus">
            {legend}
          </span>
        </p>
      ) : hasSurvey ? (
        <p className="rr-hs-legend">
          <span className="rr-hs-key is-live">Tonight</span>
          <span className="rr-hs-key is-survey">Family survey</span>
        </p>
      ) : null}
      <ul className="rr-hs-bars" data-testid="hotseat-bars">
        {rows.map((r) => {
          const seats = pickers.byChoice[r.choice.id] ?? [];
          return (
          <li
            key={r.choice.id}
            className={`rr-hs-bar-row${r.isMajority ? " is-majority" : ""}${seats.length > 0 ? " has-pickers" : ""}`}
            style={swatch(r.index)}
            data-choice-id={r.choice.id}
          >
            <div className="rr-hs-bar-head">
              {r.choice.memberId ? (
                <Avatar member={members[r.choice.memberId]} fallbackName={r.choice.label} index={r.index} size={30} />
              ) : (
                <b className="rr-hs-letter">{choiceLetter(r.index)}</b>
              )}
              <span className="rr-hs-bar-label">{r.choice.label}</span>
              {r.isMajority ? <span className="rr-hs-says">{hasSurvey ? "Survey says!" : "Top pick"}</span> : null}
            </div>
            <Bar kind="live" pct={r.live.pct} count={r.live.count} />
            {r.survey ? <Bar kind="survey" pct={r.survey.pct} count={r.survey.count} /> : null}
            <Pickers forId={r.choice.id} seatIds={seats} members={members} size={PICKER_SIZE_ROW} named={NAMED_PICKERS} />
          </li>
          );
        })}
        {otherPickers.length > 0 ? (
          <li className="rr-hs-bar-row is-others has-pickers" data-choice-id="others">
            <div className="rr-hs-bar-head">
              <span className="rr-hs-bar-label">Other picks</span>
            </div>
            <Pickers forId="others" seatIds={otherPickers} members={members} size={PICKER_SIZE_ROW} named={NAMED_PICKERS} />
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function Bar({ kind, pct, count }: { kind: "live" | "survey"; pct: number; count: number }) {
  return (
    <div className={`rr-hs-bar is-${kind}`} data-pct={pct}>
      <span className="rr-hs-bar-track">
        <span className="rr-hs-bar-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="rr-hs-bar-num">
        {pct}%<small> · {count}</small>
      </span>
    </div>
  );
}

function Spotlight({
  winners,
  note,
  members,
}: {
  winners: ShowChoice[];
  note: string | undefined;
  members: Record<string, HotSeatMember>;
}) {
  if (winners.length === 0) {
    return (
      <p className="rr-hs-versus" data-testid="hotseat-winner" data-winners="0">
        Nobody's in the Hot Seat... this time.
      </p>
    );
  }
  const tie = winners.length > 1;
  const names = winners.map((w) => w.label);
  const headline = tie
    ? `Tie! ${names.slice(0, -1).join(", ")} & ${names[names.length - 1]} share the Hot Seat!`
    : (note ?? `${names[0]} is in the Hot Seat!`);
  return (
    <div className="rr-hs-spotlight" data-testid="hotseat-winner" data-winners={winners.length}>
      <ul className="rr-hs-spotlight-row">
        {winners.slice(0, 4).map((w, i) => (
          <li key={w.id} className="rr-hs-crowned">
            <Crown />
            <Avatar
              member={w.memberId ? members[w.memberId] : undefined}
              fallbackName={w.label}
              index={i}
              size={tie ? 68 : 80}
              status="winner"
              bareHead
            />
          </li>
        ))}
      </ul>
      <p className="rr-hs-headline">{headline}</p>
    </div>
  );
}

/**
 * How far (px) the reveal holding `parade` must shrink to fit its TV panel (≤ 0 = it fits): the board past the panel,
 * or the bubbles past the parade's own box (the board's flexible part, so on a full panel only this shows it, PR #116
 * merge gate). Reads layout offsets only, so the bubbles' pop-in transforms never count; 0 outside a laid-out panel.
 */
function paradeFoldPx(parade: HTMLElement | null): number {
  const board = parade?.closest<HTMLElement>(".rr-hs-reveal");
  const panel = board?.offsetParent;
  const zone = panel instanceof HTMLElement ? panel.offsetParent : null;
  if (!parade || !board || !(panel instanceof HTMLElement) || !panel.classList.contains("rr-hs-tv") || !(zone instanceof HTMLElement)) return 0;
  const cs = getComputedStyle(panel);
  const list = parade.querySelector<HTMLElement>(":scope > ul");
  return revealFoldPx(
    {
      boardBottom: board.offsetTop + board.offsetHeight + parseFloat(cs.paddingBottom),
      panelClient: panel.clientHeight,
      panelTop: panel.offsetTop,
      borders: parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth),
      zoneHeight: zone.clientHeight,
    },
    list && list.offsetParent === parade.offsetParent
      ? { listTop: list.offsetTop - parade.offsetTop, listHeight: list.offsetHeight, paradeHeight: parade.clientHeight }
      : null,
  );
}

/**
 * The write-ins the TV shows in full, decided from the rendered panel (#111 fit round): start at option C's ceiling
 * and, before the frame paints, fold one more full bubble into "+N more" while the reveal board runs past the panel or
 * the bubbles run past the parade's box.
 * A new set of answers, a resized screen or a late web font starts over from the ceiling.
 */
function useParadeRoom(parade: RefObject<HTMLDivElement | null>, answers: WriteIn[]): number {
  const ceiling = writeInCeiling(answers);
  const [epoch, setEpoch] = useState(0);
  const stamp = JSON.stringify([epoch, answers.map((w) => [w.text, w.seatIds])]);
  const [fit, setFit] = useState({ stamp, room: ceiling });
  const room = fit.stamp === stamp ? fit.room : ceiling;
  // No dependency array on purpose: the fold is measured after every commit. Space the parade does not own (the GM
  // turning on auto-advance mid-reveal adds the countdown) changes the fit without changing room or stamp. The update
  // chain ends because each pass either stops or lowers room toward 0.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-measure after every commit; deps would skip outside layout changes
  useLayoutEffect(() => {
    if (room > 0 && paradeFoldPx(parade.current) > 0.5) setFit({ stamp, room: room - 1 });
  });
  useEffect(() => {
    const refit = () => setEpoch((e) => e + 1);
    window.addEventListener("resize", refit);
    document.fonts?.addEventListener("loadingdone", refit);
    return () => {
      window.removeEventListener("resize", refit);
      document.fonts?.removeEventListener("loadingdone", refit);
    };
  }, []);
  return room;
}

/**
 * Write-in bubbles (#111 option C): tonight's carry their authors' faces, the pre-game survey's stay anonymous. At most
 * 4 bubbles; as many whole answers as the panel has room for (never more than 4, or 2 when one is long); every other
 * answer folds into one "+N more write-ins" bubble that wears the faces of their authors (an anonymous answer adds to
 * N, no face). The text reads in its own direction (`dir="auto"`).
 */
function WriteInParade({ answers, members }: { answers: WriteIn[]; members: Record<string, HotSeatMember> }) {
  const ref = useRef<HTMLDivElement>(null);
  const room = useParadeRoom(ref, answers);
  const { shown, more } = writeInParade(answers, room);
  return (
    <div className="rr-hs-parade" data-testid="hotseat-writeins" data-full={shown.length} data-ceiling={writeInCeiling(answers)} ref={ref}>
      <p className="rr-hs-parade-title">Written in by the family</p>
      <ul>
        {shown.map((w, i) => (
          <li key={w.text} className={`rr-hs-bubble${w.seatIds.length >= CROWD_AUTHORS ? " is-crowd" : ""}`} style={{ "--i": i } as CSSProperties}>
            <Pickers forId="write-in" seatIds={w.seatIds} members={members} size={PICKER_SIZE_BUBBLE} named={0} maxFaces={MAX_BUBBLE_FACES} />
            <span className="rr-hs-bubble-text" dir="auto">
              {w.text}
            </span>
          </li>
        ))}
        {more.count > 0 ? (
          <li className="rr-hs-bubble is-more" data-testid="hotseat-writeins-more" style={{ "--i": shown.length } as CSSProperties}>
            <span className="rr-hs-bubble-text">{`+${more.count} more write-${more.count === 1 ? "in" : "ins"}`}</span>
            <Pickers forId="write-in-more" seatIds={more.seatIds} members={members} size={PICKER_SIZE_BUBBLE} named={0} maxFaces={MAX_MORE_FACES} />
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function Scoreboard({ show, members }: { show: HotSeatRevealShow; members: Record<string, HotSeatMember> }) {
  const { revealData } = show;
  if (revealData.alreadyScored) {
    return (
      <p className="rr-hs-score-note" data-testid="hotseat-scores" data-already-scored="true">
        Replay: these points already counted.
      </p>
    );
  }
  const deltas = pointDeltas(revealData);
  if (deltas.length === 0) return null;
  const readers = revealData.winnerSeatIds.length;
  const shown = deltas.slice(0, MAX_POINT_CHIPS);
  return (
    <footer className="rr-hs-scores" data-testid="hotseat-scores">
      {readers > 0 && sumCounts(revealData.surveyTally) > 0 ? (
        <span className="rr-hs-readers">
          {readers} read the room
        </span>
      ) : null}
      <ul>
        {shown.map((d) => (
          <li key={d.seatId} data-seat={d.seatId}>
            <b>+{d.points}</b>{" "}
            <span className="rr-hs-score-name" title={memberName(members, d.seatId)}>
              {memberName(members, d.seatId)}
            </span>
          </li>
        ))}
        {deltas.length > shown.length ? <li>+{deltas.length - shown.length} more</li> : null}
      </ul>
    </footer>
  );
}

// ---------------------------------------------------------------------------
// D-27 Family Feud: Who Wrote That?! and Survey Says!
// ---------------------------------------------------------------------------

function QuoteCard({ quote, roster, compact }: { quote: string; roster: boolean; compact: boolean }) {
  return (
    <figure className={`rr-hs-quote${compact ? " is-compact" : ""}`} data-testid="hotseat-quote">
      <span className="rr-hs-quote-mark" aria-hidden="true">
        &ldquo;
      </span>
      <blockquote>{quote}</blockquote>
      {roster && <figcaption>Anonymous family member</figcaption>}
    </figure>
  );
}

/** Four family-member tiles. Without `reveal` nothing hints at the author (spoiler-safe). */
function AuthorTiles({
  prompt,
  members,
  reveal,
  pickers,
}: {
  prompt: ShowPrompt;
  members: Record<string, HotSeatMember>;
  reveal?: HotSeatRevealShow["revealData"];
  /** #111: who guessed each tile; only passed on the reveal. */
  pickers?: RevealPickers;
}) {
  const author = reveal ? authorChoice(prompt, reveal) : undefined;
  const votes = reveal ? liveCounts(reveal) : null;
  return (
    <ul className="rr-hs-authors" data-testid="hotseat-authors">
      {prompt.choices.map((c, i) => {
        const isAuthor = author?.id === c.id;
        return (
          <li
            key={c.id}
            className={`rr-hs-author${isAuthor ? " is-author" : ""}${author && !isAuthor ? " is-out" : ""}`}
            style={swatch(i)}
            data-choice-id={c.id}
          >
            {isAuthor ? (
              <span className="rr-hs-wrote-it" data-testid="hotseat-author">
                Wrote it!
              </span>
            ) : null}
            <Avatar
              member={c.memberId ? members[c.memberId] : undefined}
              fallbackName={c.label}
              index={i}
              size={isAuthor ? 64 : 52}
              status={isAuthor ? "winner" : undefined}
            />
            <span className="rr-hs-author-name">{c.label}</span>
            {votes ? (
              <span className="rr-hs-author-votes">
                {votes[c.id] ?? 0} {(votes[c.id] ?? 0) === 1 ? "vote" : "votes"}
              </span>
            ) : null}
            {pickers ? (
              <Pickers forId={c.id} seatIds={pickers.byChoice[c.id] ?? []} members={members} size={PICKER_SIZE_TILE} named={NAMED_PICKERS} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Survey Says! while voting: the four answers on blank scoreboard plates (counts stay secret). */
function FeudBoardHidden({ prompt }: { prompt: ShowPrompt }) {
  return (
    <ol className="rr-hs-feud" data-testid="hotseat-feud" data-revealed="false">
      {prompt.choices.map((c, i) => (
        <li key={c.id} className="rr-hs-feud-row" style={swatch(i)} data-choice-id={c.id}>
          <b className="rr-hs-letter">{choiceLetter(i)}</b>
          <span className="rr-hs-feud-label">{c.label}</span>
          <span className="rr-hs-feud-plate is-hidden" aria-label="Hidden until the reveal">
            ?
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Survey Says! reveal: Family Feud vote bars, most respondents first, plus the big callout. */
function FeudBoard({
  prompt,
  reveal,
  pickers,
  members,
}: {
  prompt: ShowPrompt;
  reveal: HotSeatRevealShow["revealData"];
  pickers: RevealPickers;
  members: Record<string, HotSeatMember>;
}) {
  const rows = feudRows(prompt, reveal);
  const callout = surveyCallout(prompt, reveal);
  return (
    <>
      {callout ? (
        <p className="rr-hs-feud-callout" data-testid="hotseat-callout">
          {callout}
        </p>
      ) : null}
      <ol className="rr-hs-feud" data-testid="hotseat-feud" data-revealed="true">
        {rows.map((r) => (
          <li
            key={r.choice.id}
            className={`rr-hs-feud-row is-revealed${r.isTop ? " is-top" : ""}`}
            style={{ ...swatch(r.index), "--hs-fill": `${r.pct}%`, "--i": r.rank } as CSSProperties}
            data-choice-id={r.choice.id}
            data-count={r.count}
          >
            <b className="rr-hs-feud-rank">{r.rank}</b>
            <span className="rr-hs-feud-label">{r.choice.label}</span>
            <Pickers forId={r.choice.id} seatIds={pickers.byChoice[r.choice.id] ?? []} members={members} size={PICKER_SIZE_TILE} named={NAMED_PICKERS} />
            <span className="rr-hs-feud-plate">{r.count}</span>
            <span className="rr-hs-feud-bar" aria-hidden="true">
              <span className="rr-hs-feud-fill" />
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Guessers({
  seatIds,
  points,
  members,
  title = "Called it",
}: {
  seatIds: string[];
  points: Record<string, number>;
  members: Record<string, HotSeatMember>;
  title?: string;
}) {
  if (seatIds.length === 0) {
    return (
      <p className="rr-hs-guessers is-none" data-testid="hotseat-guessers" data-count="0">
        Nobody called it!
      </p>
    );
  }
  const shown = seatIds.slice(0, MAX_POINT_CHIPS);
  return (
    <div className="rr-hs-guessers" data-testid="hotseat-guessers" data-count={seatIds.length}>
      <span className="rr-hs-guessers-title">{title}</span>
      <ul>
        {shown.map((id, i) => (
          <li key={id}>
            <Avatar member={members[id]} fallbackName={memberName(members, id)} index={i} size={30} />
            <span className="rr-hs-guesser-name" title={memberName(members, id)}>
              {memberName(members, id)}
            </span>
            {(points[id] ?? 0) > 0 ? <b>+{points[id]}</b> : null}
          </li>
        ))}
        {seatIds.length > shown.length ? <li>+{seatIds.length - shown.length}</li> : null}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// DER-76 Read the Room / Spot the Minority: the family's secret split
// ---------------------------------------------------------------------------

/** Faces beside one side of the split before the rest fold into `+N`. */
const MAX_SPLIT_FACES = 6;

/** The pre-show split, side A then side B: exact percent, head count and who picked it. */
function SurveySplitCard({ reveal, members }: { reveal: RevealData; members: Record<string, HotSeatMember> }) {
  const sides = reveal.surveySplit ?? [];
  const majority = splitMajority(reveal);
  return (
    <div className="rr-hs-survey-split" data-testid="hotseat-survey-split" data-tie={majority === null ? "true" : undefined}>
      <p className="rr-hs-legend">
        <span className="rr-hs-versus">{reveal.note ?? "The family's secret split!"}</span>
      </p>
      <ul>
        {sides.map((side, i) => {
          const names = Object.fromEntries(side.members.map((m) => [m.memberId, m.name]));
          return (
            <li
              key={i}
              className={`rr-hs-split-side${majority === i ? " is-majority" : ""}`}
              style={{ ...swatch(i), "--hs-fill": `${side.percent}%` } as CSSProperties}
              data-side={i}
              data-count={side.count}
              data-percent={side.percent}
            >
              <div className="rr-hs-split-head">
                <b className="rr-hs-letter">{choiceLetter(i)}</b>
                <span className="rr-hs-split-label">{side.label}</span>
              </div>
              <p className="rr-hs-split-num">
                <b>{side.percent}%</b>
                <small>
                  {side.count} {side.count === 1 ? "person" : "people"}
                </small>
              </p>
              <span className="rr-hs-bar-track" aria-hidden="true">
                <span className="rr-hs-bar-fill" style={{ width: `${side.percent}%` }} />
              </span>
              <Pickers
                forId={`side-${i}`}
                seatIds={side.members.map((m) => m.memberId)}
                members={members}
                names={names}
                size={PICKER_SIZE_ROW}
                named={NAMED_PICKERS}
                maxFaces={MAX_SPLIT_FACES}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// DER-76 Family Feud board
// ---------------------------------------------------------------------------

/** Faces on a team card before the rest fold into `+N` (a 12-player party splits 6 / 6). */
const MAX_TEAM_FACES = 6;

/** Gold · Round Bank · Coral, the six answer tiles, three strike slots and the host's stage banner. */
function FeudStage({ feud, members }: { feud: FeudBoardView; members: Record<string, HotSeatMember> }) {
  const rows = Math.max(1, Math.ceil(feud.tiles.length / 2));
  const struck = feud.stealMissed ? feud.strikes + 1 : feud.strikes;
  // DER-77: the Face-Off reps (only they buzz) take over the faceoff banner.
  const reps = feud.stage === "faceoff" ? repsVersus(feud, members) : null;
  return (
    <div className="rr-hs-fb" data-testid="hotseat-feudboard" data-stage={feud.stage} data-strikes={feud.strikes}>
      {feud.source === "most_likely" ? (
        <p className="rr-hs-fb-source" data-testid="hotseat-feud-source">
          Most Likely To · Survey Says!
        </p>
      ) : null}
      {feud.authorName ? (
        <p className="rr-hs-fb-author" data-testid="hotseat-feud-author">
          Pitched by <b>{feud.authorName}</b> · their buzzer is locked 🔒
        </p>
      ) : null}
      <div className="rr-hs-fb-teams">
        <FeudTeamCard team="gold" feud={feud} members={members} />
        <div className="rr-hs-fb-bank" data-testid="hotseat-feud-bank">
          <span>Round bank</span>
          <b>{feud.roundBank}</b>
        </div>
        <FeudTeamCard team="coral" feud={feud} members={members} />
      </div>
      <ol className="rr-hs-fb-tiles" style={{ "--hs-fb-rows": rows } as CSSProperties} data-testid="hotseat-feud-tiles">
        {feud.tiles.map((t) => (
          <li
            key={`${t.rank}:${t.revealed ? "up" : "down"}`}
            className={`rr-hs-fb-tile${t.revealed ? " is-revealed" : ""}${t.revealed && feudTileCompact(t.label) ? " is-compact" : ""}`}
            data-rank={t.rank}
            data-revealed={t.revealed ? "true" : "false"}
          >
            {t.revealed ? (
              <>
                <span className="rr-hs-fb-label">{t.label}</span>
                <b className="rr-hs-fb-points">{t.points}</b>
              </>
            ) : (
              <b className="rr-hs-fb-rank">{t.rank}</b>
            )}
          </li>
        ))}
      </ol>
      <footer className="rr-hs-fb-foot">
        <p className="rr-hs-fb-banner" data-testid="hotseat-feud-banner">
          {reps ? <span data-testid="hotseat-feud-reps">📣 FACE-OFF: {reps}</span> : feudBanner(feud, members)}
        </p>
        <ol className="rr-hs-fb-strikes" aria-label={`${feud.strikes} of 3 strikes`} data-testid="hotseat-feud-strikes">
          {[0, 1, 2].map((i) => (
            <li key={i} className={i < feud.strikes ? "is-struck" : undefined}>
              {i < feud.strikes ? "✕" : ""}
            </li>
          ))}
        </ol>
      </footer>
      {struck > 0 && feud.stage !== "faceoff" ? (
        <p key={struck} className="rr-hs-fb-xflash" aria-hidden="true" data-testid="hotseat-feud-xflash">
          {"✕".repeat(feud.stealMissed ? 1 : feud.strikes)}
        </p>
      ) : null}
    </div>
  );
}

function FeudTeamCard({ team, feud, members }: { team: FeudTeam; feud: FeudBoardView; members: Record<string, HotSeatMember> }) {
  const live = feud.stage === "playing" || feud.stage === "steal";
  const control = live && feud.controlTeam === team;
  const stealing = feud.stage === "steal" && feud.controlTeam !== undefined && feud.controlTeam !== team;
  const share = feudShares(feud)[team];
  const won = feud.stage === "resolved" && share > 0;
  // DER-77: during the faceoff the team's rep leads the face row with a ring around them.
  const rep = feud.stage === "faceoff" ? repOf(feud, team) : undefined;
  const lineup = rep && feud.teams[team].includes(rep) ? [rep, ...feud.teams[team].filter((id) => id !== rep)] : feud.teams[team];
  // PR #164 round 4: a share is paid to the players who earned it (departed ones too), not today's lineup.
  const seats = won && feud.earners ? feud.earners[team] : lineup;
  return (
    <section
      className={`rr-hs-fb-team is-${team}${control ? " has-control" : ""}${stealing ? " is-stealing" : ""}${won && feud.winnerTeam === team ? " is-winner" : ""}`}
      data-team={team}
      data-testid={`hotseat-feud-team-${team}`}
      aria-label={`Team ${FEUD_TEAM_LABEL[team]}`}
    >
      <header>
        <span className="rr-hs-fb-team-name">{FEUD_TEAM_LABEL[team]}</span>
        <b className="rr-hs-fb-team-score">{feud.teamScores[team]}</b>
      </header>
      {control ? <span className="rr-hs-fb-badge">Control</span> : stealing ? <span className="rr-hs-fb-badge">Steal!</span> : won ? <span className="rr-hs-fb-badge">+{share}</span> : null}
      <Pickers forId={`team-${team}`} seatIds={seats} members={members} size={28} named={0} maxFaces={MAX_TEAM_FACES} highlight={rep} />
    </section>
  );
}

// ---------------------------------------------------------------------------
// DER-79 Finish the Sentence
// ---------------------------------------------------------------------------

/**
 * Finish the Sentence on the TV. Writing: the starter, big, and who pitched it, with the submitted count. Voting: a
 * numbered grid of the endings, nobody's name on them. Revealed: the same grid, most votes first, every author's face,
 * name and votes, and a crown on the winner.
 */
export function SentenceStage({
  kind,
  title,
  sentence,
  snapshot,
  members,
}: {
  kind: ShowPrompt["kind"];
  title: string;
  sentence: SentencePublicState;
  snapshot: HotSeatTvProps["snapshot"];
  members: Record<string, HotSeatMember>;
}) {
  const { done, total } = sentenceProgress(sentence, snapshot);
  const writing = sentence.stage === "writing";
  const tip = kind === "fake_caption" ? writing ? "Write a convincing fake!" : "Find the real caption!"
    : kind === "caption_this" ? writing ? "Write a funny caption!" : "Vote for the funniest caption!"
    : kind === "freeze_frame"
    ? writing ? "✍️ Write what happens next on your phone!" : "Vote for your favorite prediction!"
    : kind === "open_wall" ? "Vote for the funniest answer — no self-voting!"
    : writing ? "✍️ Type your funniest ending on your phone!" : "🗳️ Vote for the funniest ending on your phone!";
  const revealed = sentence.stage === "revealed";
  const all = revealed ? sentenceStandings(sentence) : sentence.entries;
  // PR #161: long ballots page (auto-cycling) instead of clipping: every ending is read in full. The server holds
  // voting open until each page has been up once.
  const pages = sentencePages(all, revealed);
  const [page, setPage] = useState(0);
  const at = page < pages.length ? page : 0;
  useEffect(() => {
    if (pages.length < 2) return;
    const t = window.setInterval(() => setPage((p) => (p + 1) % pages.length), SENTENCE_PAGE_MS);
    return () => window.clearInterval(t);
  }, [pages.length]);
  const entries = pages[at] ?? [];
  const size = pages[0]?.length ?? 0;
  // The overflow guard: the page sizes fit the widest glyphs at 720p; should a page still overflow (a TV's own
  // zoom, a long name on the reveal), its type steps down until it fits, so nothing is ever cut off.
  const grid = useRef<HTMLOListElement>(null);
  const [fit, setFit] = useState(1);
  const pageKey = `${sentence.stage}:${at}:${entries.map((e) => e.id).join(",")}`;
  useLayoutEffect(() => setFit(1), [pageKey]);
  useLayoutEffect(() => {
    const el = grid.current;
    if (el && fit > SENTENCE_FIT_FLOOR && el.scrollHeight > el.clientHeight + 1) setFit(shrinkSentenceFit(fit));
  }, [fit, pageKey]);
  return (
    <div className="rr-hs-fs" data-testid="hotseat-sentence" data-stage={sentence.stage}>
      <h2 className={`rr-hs-question rr-hs-fs-starter${sentence.stage === "writing" ? " is-big" : ""}`} data-testid="hotseat-sentence-starter">
        {kind === "fake_caption" && !writing ? revealed ? "The real caption" : "Find the real caption!" : title}
      </h2>
      {sentence.starterBy ? (
        <p className="rr-hs-fs-by" data-testid="hotseat-sentence-by">
          Submitted by <b>{sentence.starterBy}</b>
        </p>
      ) : null}
      {entries.length > 0 ? (
        <ol
          ref={grid}
          className={`rr-hs-fs-grid${size <= 3 ? " is-wide" : ""}`}
          style={{ "--hs-fs-fit": fit } as CSSProperties}
          data-testid="hotseat-sentence-entries"
          data-fit={fit}
        >
          {entries.map((e, i) => (
            <li
              key={e.id}
              className={`rr-hs-fs-entry${e.realCaption || e.crowned ? " is-crowned" : ""}`}
              style={swatch(e.number - 1)}
              data-entry-id={e.id}
              data-crowned={e.crowned ? "true" : undefined}
            >
              <b className="rr-hs-fs-num">{e.crowned ? "👑" : e.number}</b>
              <span className="rr-hs-fs-text">{e.text}</span>
              {revealed && e.realCaption && <strong>✓ Real caption</strong>}
              {revealed && e.voterNames?.length ? <small>{e.realCaption ? "Spotted by" : "Fooled"} {e.voterNames.join(", ")}</small> : null}
              {revealed && e.seatId ? (
                <span className="rr-hs-fs-author" data-testid="hotseat-sentence-author">
                  <Avatar member={members[e.seatId]} fallbackName={e.name ?? memberName(members, e.seatId)} index={i} size={28} />
                  <span className="rr-hs-fs-name">{e.name ?? memberName(members, e.seatId)}</span>
                  <b className="rr-hs-fs-votes">
                    {e.votes ?? 0} {(e.votes ?? 0) === 1 ? "vote" : "votes"}
                  </b>
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {pages.length > 1 ? (
        <p className="rr-hs-fs-pager" data-testid="hotseat-sentence-pager" data-page={at + 1} data-pages={pages.length}>
          {pages.map((_, i) => (
            <span key={i} className={`rr-hs-fs-dot${i === at ? " is-on" : ""}`} aria-hidden="true" />
          ))}
          <span>
            {kind === "open_wall" ? "Answers" : kind === "freeze_frame" ? "Predictions" : kind === "fake_caption" || kind === "caption_this" ? "Captions" : "Endings"} {at * size + 1}–{at * size + entries.length} of {all.length}
          </span>
        </p>
      ) : null}
      {revealed ? null : (
        <footer className="rr-hs-foot">
          <span className="rr-hs-progress" data-testid="hotseat-sentence-progress">
            <b>{done}</b> / {total} {sentence.stage === "writing" ? "submitted" : "voted"}
          </span>
          <span className="rr-hs-fs-tip" data-testid="hotseat-sentence-tip">
            {tip}
          </span>
        </footer>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// DER-77 Personal Jeopardy
// ---------------------------------------------------------------------------

/**
 * Gold · clues left · Coral, then the board (and whose pick it is) or the open clue (reps, buzz status, and the answer
 * once it is over). `done` is the board's reveal: every square, the final totals and `note` (who won).
 */
function JeopardyStage({ jeopardy, members, note }: { jeopardy: JeopardyPublicState; members: Record<string, HotSeatMember>; note?: string }) {
  const onBoard = jeopardy.phase === "board" || jeopardy.phase === "done" || !jeopardy.active;
  return (
    <div className="rr-hs-jp" data-testid="hotseat-jeopardy" data-phase={jeopardy.phase}>
      <JeopardyScores jeopardy={jeopardy} />
      {onBoard ? (
        <>
          <JeopardyBoard jeopardy={jeopardy} />
          {jeopardy.phase === "done" ? (
            <p className="rr-hs-jp-banner is-final" data-testid="hotseat-jeopardy-final">
              {note ?? jeopardyBanner(jeopardy, members)}
            </p>
          ) : (
            <p className={`rr-hs-jp-banner is-${jeopardy.pickingTeam}`} data-testid="hotseat-jeopardy-banner">
              {jeopardy.pickingSeatId ? (
                <>
                  <Avatar member={members[jeopardy.pickingSeatId]} fallbackName={memberName(members, jeopardy.pickingSeatId)} index={0} size={36} />
                  🎯 {memberName(members, jeopardy.pickingSeatId)} (Team {FEUD_TEAM_LABEL[jeopardy.pickingTeam]}) — pick a square on your phone!
                </>
              ) : jeopardyBanner(jeopardy, members)}
            </p>
          )}
        </>
      ) : (
        <JeopardyClueCard jeopardy={jeopardy} members={members} />
      )}
    </div>
  );
}

function JeopardyScores({ jeopardy }: { jeopardy: JeopardyPublicState }) {
  const { gold, coral } = jeopardy.teamScores;
  const done = jeopardy.phase === "done";
  const chip = (team: FeudTeam) => {
    const picking = jeopardy.phase === "board" && jeopardy.pickingTeam === team;
    const won = done && jeopardy.teamScores[team] > 0 && jeopardy.teamScores[team] >= jeopardy.teamScores[team === "gold" ? "coral" : "gold"];
    return (
      <span
        className={`rr-hs-jp-team is-${team}${picking ? " is-picking" : ""}${won ? " is-winner" : ""}`}
        data-team={team}
        data-score={jeopardy.teamScores[team]}
      >
        <span className="rr-hs-jp-team-name">{FEUD_TEAM_LABEL[team]}</span>
        <b className="rr-hs-jp-team-score">{jeopardy.teamScores[team]}</b>
      </span>
    );
  };
  return (
    <div className="rr-hs-jp-scores" data-testid="hotseat-jeopardy-scores" data-gold={gold} data-coral={coral}>
      {chip("gold")}
      <span className="rr-hs-jp-left">{done ? "Final" : `${jeopardy.cluesLeft} ${jeopardy.cluesLeft === 1 ? "clue" : "clues"} left`}</span>
      {chip("coral")}
    </div>
  );
}

/** Category columns of 200 / 400 / 600 squares; a solved square shows who won it (or nothing, when nobody did). */
function JeopardyBoard({ jeopardy }: { jeopardy: JeopardyPublicState }) {
  const rows = Math.max(1, ...jeopardy.categories.map((c) => c.clues.length));
  return (
    <div
      className="rr-hs-jp-board"
      data-testid="hotseat-jeopardy-board"
      style={{ "--hs-jp-cols": Math.max(1, jeopardy.categories.length), "--hs-jp-rows": rows } as CSSProperties}
    >
      {jeopardy.categories.map((cat, ci) => (
        <JeopardyColumn key={`${ci}:${cat.title}`} title={cat.title} clues={cat.clues} category={ci} rows={rows} />
      ))}
    </div>
  );
}

function JeopardyColumn({ title, clues, category, rows }: { title: string; clues: JeopardyPublicState["categories"][number]["clues"]; category: number; rows: number }) {
  return (
    <>
      <p className="rr-hs-jp-cat">
        {title}
      </p>
      {Array.from({ length: rows }, (_, row) => {
        const sq = clues[row];
        if (!sq) return <span key={row} className="rr-hs-jp-square is-empty" aria-hidden="true" />;
        return (
          <span
            key={row}
            className={`rr-hs-jp-square${sq.solved ? " is-solved" : ""}${sq.winnerTeam ? ` is-${sq.winnerTeam}` : ""}`}
            data-testid="hotseat-jeopardy-square"
            data-category={category}
            data-row={row}
            data-value={sq.value}
            data-solved={sq.solved ? "true" : "false"}
            data-winner={sq.winnerTeam}
            aria-label={sq.solved ? `${title} ${sq.value}: ${sq.winnerTeam ? `won by Team ${FEUD_TEAM_LABEL[sq.winnerTeam]}` : "nobody got it"}` : `${title} for ${sq.value}`}
          >
            {sq.solved ? (sq.winnerTeam ? <small>{FEUD_TEAM_LABEL[sq.winnerTeam]}</small> : null) : sq.value}
          </span>
        );
      })}
    </>
  );
}

/** The open clue: category and value, the clue (beside its photo on a Photo Receipts square), then reps or the answer. */
function JeopardyClueCard({ jeopardy, members }: { jeopardy: JeopardyPublicState; members: Record<string, HotSeatMember> }) {
  const active = jeopardy.active!;
  const media = active.media;
  const hasPhoto = !!media?.url;
  const revealed = jeopardy.phase === "revealed";
  const reps = repsVersus(jeopardy, members);
  return (
    <>
      <article
        className={`rr-hs-jp-clue${hasPhoto ? " has-photo" : ""}`}
        data-testid="hotseat-jeopardy-clue"
        data-has-photo={hasPhoto ? "true" : "false"}
        data-category={active.category}
        data-row={active.row}
      >
        <header className="rr-hs-jp-clue-head">
          <span className="rr-hs-jp-clue-cat" data-testid="hotseat-jeopardy-category">
            {active.categoryTitle}
          </span>
          <b className="rr-hs-jp-clue-value" data-testid="hotseat-jeopardy-value">
            {active.value}
          </b>
        </header>
        <div className="rr-hs-jp-clue-body">
          {hasPhoto && media ? (
            <figure className="rr-hs-jp-photo" data-testid="hotseat-jeopardy-photo">
              {media.kind === "video" ? (
                <video src={media.url} muted autoPlay loop playsInline aria-label="Photo receipt" />
              ) : (
                <StagePhoto url={media.url} alt="Photo receipt" />
              )}
            </figure>
          ) : null}
          <p className={`rr-hs-jp-clue-text${jeopardyClueCompact(active.clue, hasPhoto) ? " is-compact" : ""}`}>{active.clue}</p>
        </div>
      </article>
      {revealed ? (
        <p className="rr-hs-jp-answer" data-testid="hotseat-jeopardy-answer" data-winner={jeopardy.lastResult?.winnerTeam}>
          <span className="rr-hs-jp-answer-head">
            <span>Answer</span>
            <span className="rr-hs-jp-result" data-testid="hotseat-jeopardy-result">
              {jeopardyResultLine(jeopardy, members)}
            </span>
          </span>
          <span className={`rr-hs-jp-answer-text${jeopardyAnswerCompact(jeopardy.revealedAnswer ?? "") ? " is-compact" : ""}`}>
            {jeopardy.revealedAnswer}
            {jeopardy.nominatorName && <small> · nominated by {jeopardy.nominatorName}</small>}
          </span>
        </p>
      ) : (
        <footer className="rr-hs-jp-foot">
          <p className="rr-hs-jp-reps" data-testid="hotseat-jeopardy-reps">
            {reps ? `📣 ${reps}` : "📣 Reps to the buzzers!"}
          </p>
          <p className={`rr-hs-jp-banner${jeopardy.buzzedTeam ? ` is-${jeopardy.buzzedTeam}` : ""}`} data-testid="hotseat-jeopardy-status">
            {jeopardyBanner(jeopardy, members)}
          </p>
        </footer>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Bits
// ---------------------------------------------------------------------------

/**
 * #111: the sticker faces of the seats that picked one option. A small group (`named` or fewer) gets
 * name chips; a bigger one stacks bare faces and folds past `maxFaces` (default `MAX_PICKER_FACES`) into `+N`.
 * `data-pickers` lists every seat, drawn or folded, so tests can prove nobody goes missing.
 */
function Pickers({
  forId,
  seatIds,
  members,
  size,
  named,
  maxFaces = MAX_PICKER_FACES,
  names,
  highlight,
}: {
  forId: string;
  seatIds: string[];
  members: Record<string, HotSeatMember>;
  size: number;
  named: number;
  /** Faces drawn before the rest fold into `+N`. */
  maxFaces?: number;
  /** Names for seats `members` doesn't know (a survey answerer who isn't in the room tonight). */
  names?: Record<string, string>;
  /** DER-77: a seat drawn with a ring (the team's Face-Off rep). */
  highlight?: string;
}) {
  const nameOf = (id: string) => members[id]?.name ?? names?.[id] ?? memberName(members, id);
  if (seatIds.length === 0) return null;
  const withNames = seatIds.length <= named;
  const shown = seatIds.length > maxFaces ? seatIds.slice(0, maxFaces - 1) : seatIds;
  const more = seatIds.length - shown.length;
  return (
    <span
      className={`rr-hs-pickers ${withNames ? "is-named" : "is-stack"}`}
      data-testid="hotseat-pickers"
      data-for={forId}
      data-pickers={seatIds.join(" ")}
    >
      {shown.map((id, i) => (
        <span
          key={id}
          className={`rr-hs-picker${id === highlight ? " is-rep" : ""}`}
          data-seat={id}
          data-rep={id === highlight ? "true" : undefined}
          style={{ "--i": i } as CSSProperties}
        >
          <Avatar member={members[id]} fallbackName={nameOf(id)} index={i} size={size} bareHead />
          {withNames ? <span className="rr-hs-picker-name">{nameOf(id)}</span> : null}
        </span>
      ))}
      {more > 0 ? (
        <span className="rr-hs-pickers-more" aria-label={`and ${more} more`}>{`+${more}`}</span>
      ) : null}
    </span>
  );
}

function Avatar({
  member,
  fallbackName,
  index,
  size,
  status,
  bareHead = false,
  style,
}: {
  member: HotSeatMember | undefined;
  fallbackName: string;
  index: number;
  size: number;
  status?: "winner";
  /** Drop the hat sticker (the winner wears the Hot Seat crown instead). */
  bareHead?: boolean;
  style?: CSSProperties;
}) {
  return (
    <StickerAvatar
      name={member?.name ?? fallbackName}
      imageUrl={member?.avatar.selfieUrl ?? null}
      color={member?.avatar.bodyColor ?? SWATCHES[index % SWATCHES.length]}
      hat={bareHead ? "none" : (member?.avatar.hat ?? "none")}
      size={size}
      status={status}
      style={style}
    />
  );
}

function Crown() {
  return (
    <svg className="rr-hs-crown" viewBox="0 0 64 40" aria-hidden="true">
      <path
        d="M6 34 3 10l15 11L32 4l14 17 15-11-3 24Z"
        fill="#FFD147"
        stroke="#1F1D36"
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="25" r="4" fill="#FF5C58" stroke="#1F1D36" strokeWidth="2.5" />
    </svg>
  );
}

/** Crowd reaction pops rising off the panel's bottom edge, newest last, at a stable lane per burst. */
function ReactionPops({ reactions }: { reactions: HotSeatReactionBurst[] }) {
  if (reactions.length === 0) return null;
  return (
    <ul className="rr-hs-pops" aria-hidden="true" data-testid="hotseat-pops">
      {reactions.slice(-MAX_POPS).map((r) => (
        <li key={r.id} className="rr-hs-pop" style={{ "--lane": (r.id * 37) % 84 } as CSSProperties}>
          <span className="rr-hs-pop-emoji">{REACTIONS[r.reaction].emoji}</span>
          <span className="rr-hs-pop-name">{r.name}</span>
        </li>
      ))}
    </ul>
  );
}
