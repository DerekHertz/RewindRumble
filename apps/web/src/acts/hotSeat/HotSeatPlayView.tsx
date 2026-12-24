import { useEffect, useState } from "react";
import type { FeudBoardView, FeudTeam, JeopardyPublicState, RoundKind, SentencePublicState, ShowChoice, ShowPrompt, ShowReaction, ShowRoomClientMessage } from "@rewind-rumble/protocol";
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
  feudBuzzMessage,
  feudPhoneStatus,
  feudTeamOf,
  FEUD_TEAM_LABEL,
  hasFeudReps,
  hotSeatWinners,
  howItWorksFor,
  isFeudRep,
  isJeopardySubject,
  isLockedIn,
  jeopardyBuzzMessage,
  jeopardyPhoneStatus,
  jeopardyTeamOf,
  kindLabel,
  MAX_ENDING_CHARS,
  clipEnding,
  memberIndex,
  memberName,
  reactMessage,
  repOf,
  sentenceRevealLine,
  sentenceSubmit,
  sentenceVote,
  textAnswer,
  type JeopardySubjectNotice,
} from "./model";
import { useJeopardySubject } from "./jeopardySubject";
import { useSentenceMine } from "./sentenceMine";
import { sitOutLockIn, useSitOutLockedIn, useSittingOut } from "./sittingOut";
import { nameGuessLine } from "../receipts/quiz";
import type { HotSeatMember, HotSeatOpenShow, HotSeatPlayProps, HotSeatRevealShow } from "./types";
import "./hotSeat.css";

const REACT_COOLDOWN_MS = 900;

export function HotSeatPlayView(props: HotSeatPlayProps) {
  const { show, simpleMode } = props;
  // DER-77: the private "that clue is about you" notice (only ever sent to the subject's phone).
  const subject = useJeopardySubject(props.seatId);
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
      ) : show.step === "vote" && show.sentence ? (
        <SentencePlay key={show.prompt.roundId} {...props} show={show} sentence={show.sentence} />
      ) : show.step === "vote" && show.jeopardy ? (
        <JeopardyPlay key={show.prompt.roundId} {...props} show={show} jeopardy={show.jeopardy} subject={subject} />
      ) : show.step === "vote" && show.feud ? (
        <FeudBuzzer key={show.prompt.roundId} {...props} show={show} feud={show.feud} />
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
  // DER-109: a survey-results round about this seat (told privately by `show-sitting-out`): watch, don't answer.
  const sittingOut = useSittingOut(seatId, prompt.roundId);
  return (
    <div
      className="rr-hsp-card"
      data-testid="hotseat-vote"
      data-kind={prompt.kind}
      data-survey={prompt.surveyRespondents !== undefined ? "true" : undefined}
    >
      <p className="rr-hsp-meta">
        <span className="rr-hsp-sign">{kindLabel(prompt.kind)}</span>
        <span>
          {show.roundIndex + 1} / {show.totalRounds}
        </span>
      </p>
      {prompt.choices.length > 0 && <HowItWorks kind={prompt.kind} surveyRespondents={prompt.surveyRespondents} />}
      <h2 className="rr-hsp-question">{prompt.title}</h2>
      {prompt.body ? <p className="rr-hsp-note">{prompt.body}</p> : null}
      {prompt.kind === "who_wrote_that" && prompt.quote ? (
        <blockquote className="rr-hsp-quote" data-testid="hotseat-quote-play">
          {prompt.quote}
        </blockquote>
      ) : null}
      {sittingOut ? (
        <SitOutCard seatId={seatId} roundId={prompt.roundId} sendShow={sendShow} />
      ) : (
        <VoteChoices
          prompt={prompt}
          pick={pick}
          simpleMode={simpleMode}
          members={members}
          seatId={seatId}
          sendShow={sendShow}
        />
      )}
    </div>
  );
}

/**
 * DER-109: the sit-out phone's own lock-in. The tap is a decoy: it counts toward the room's "N locked in" and the
 * all-in beat exactly like a guess (so the count never names who sits out), and scores and records nothing.
 */
export function SitOutCard({ seatId, roundId, sendShow }: { seatId: string; roundId: string; sendShow: HotSeatPlayProps["sendShow"] }) {
  const lockedIn = useSitOutLockedIn(seatId, roundId);
  return (
    <div className="rr-hsp-sitout" data-testid="hotseat-sitting-out" data-locked={lockedIn ? "true" : undefined}>
      <p className="rr-hsp-feud-lock">🤫 This one's about you! Sit back & watch the family guess.</p>
      {lockedIn ? (
        <p className="rr-hsp-yours" data-testid="hotseat-sitout-locked">
          🔒 <b>Locked in.</b> Keep a straight face.
        </p>
      ) : (
        <button type="button" className="rr-hsp-send" data-testid="hotseat-sitout-lock-in" onClick={() => sendShow(sitOutLockIn(roundId))}>
          Keep a straight face. Tap to lock in.
        </button>
      )}
    </div>
  );
}

function VoteChoices({
  prompt,
  pick,
  simpleMode,
  members,
  seatId,
  sendShow,
}: {
  prompt: ShowPrompt;
  pick: SentPick | undefined;
  simpleMode: boolean;
  members: Record<string, HotSeatMember>;
  seatId: string;
  sendShow: HotSeatPlayProps["sendShow"];
}) {
  return (
    <>
      {pick ? (
        <p className="rr-hsp-yours" data-testid="hotseat-yours">
          Your pick: <b>{pick.label}</b>
        </p>
      ) : null}
      {prompt.choices.length > 0 && <ChoiceList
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
      />}
      {prompt.allowText ? (
        <WriteIn
          nameOnly={!prompt.choices.length}
          simpleMode={simpleMode}
          onSubmit={(raw) => {
            const msg = textAnswer(prompt.roundId, raw);
            if (msg) sendPick(sendShow, seatId, prompt.roundId, msg, { choiceId: null, label: `"${msg.text}"` });
          }}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// DER-76 Family Feud buzzer
// ---------------------------------------------------------------------------

const BUZZ_VIBRATE_MS = 60;

/**
 * The phone on a Family Feud board: this seat's team, one giant BUZZER (live only in the faceoff) and the board's
 * status. The board's author watches: their buzzer stays grayed (the server refuses their buzz too), unless the server
 * made them their team's rep (alone in the room): then they buzz like any rep.
 */
export function FeudBuzzer({
  show,
  feud,
  snapshot,
  seatId,
  sendShow,
}: Omit<HotSeatPlayProps, "show"> & { show: HotSeatOpenShow; feud: FeudBoardView }) {
  const members = memberIndex(snapshot);
  const team = feudTeamOf(feud, seatId);
  const author = feud.authorSeatId === seatId;
  const faceoff = feud.stage === "faceoff";
  // DER-77: only the two Face-Off reps buzz and their teammates cheer (a board without reps lets everyone buzz).
  const rep = isFeudRep(feud, seatId);
  // A rep always gets the live buzzer, even one who wrote the board (a solo playtest never stalls).
  const locked = author && !rep;
  const spectating = !locked && faceoff && hasFeudReps(feud) && !rep;
  const live = !locked && faceoff && !spectating;
  const buzz = () => {
    if (!live) return;
    if (sendShow(feudBuzzMessage(show.prompt.roundId)) === false) return;
    vibrate();
  };
  return (
    <div
      className={`rr-hsp-card rr-hsp-feud${team ? ` is-${team}` : ""}`}
      data-testid="hotseat-feud-play"
      data-stage={feud.stage}
      data-team={team ?? undefined}
      data-author={author ? "true" : undefined}
    >
      <p className="rr-hsp-meta">
        <span className="rr-hsp-sign">Family Feud</span>
        <span className="rr-hsp-team" data-testid="hotseat-feud-team">
          {team ? `Team ${FEUD_TEAM_LABEL[team]}` : "Joining a team…"}
        </span>
      </p>
      <HowItWorks kind="family_feud" />
      <h2 className="rr-hsp-question">{show.prompt.title}</h2>
      <p className="rr-hsp-feud-status" role="status" data-testid="hotseat-feud-status">
        {feudPhoneStatus(feud, seatId, members)}
      </p>
      {live && rep ? <BuzzerUp /> : null}
      {spectating ? (
        <p className="rr-hsp-spectator" data-testid="hotseat-feud-spectator">
          {feudSpectatorLine(team, team ? repOf(feud, team) : undefined, members)}
        </p>
      ) : (
        <button
          type="button"
          className="rr-hsp-buzzer"
          data-testid="hotseat-buzzer"
          disabled={!live}
          aria-label={locked ? "Buzzer locked: you wrote this board" : "Buzz in"}
          onClick={buzz}
        >
          {locked ? "🔒" : faceoff ? "BUZZ!" : feud.buzzedSeatId === seatId ? "FIRST!" : "⏳"}
        </button>
      )}
      {locked ? (
        <p className="rr-hsp-feud-lock" data-testid="hotseat-feud-author-lock">
          You wrote this one — sit back &amp; watch 👀
        </p>
      ) : null}
      <p className="rr-hsp-feud-score" data-testid="hotseat-feud-score">
        <span className="is-gold">Gold {feud.teamScores.gold}</span>
        <span>Bank {feud.roundBank}</span>
        <span className="is-coral">Coral {feud.teamScores.coral}</span>
      </p>
    </div>
  );
}

function vibrate() {
  try {
    navigator.vibrate?.(BUZZ_VIBRATE_MS);
  } catch {
    // No haptics on this phone.
  }
}

/** DER-77: the headline over a rep's live buzzer. */
function BuzzerUp() {
  return (
    <p className="rr-hsp-up" data-testid="hotseat-buzzer-up">
      YOU'RE UP AT THE BUZZER!
    </p>
  );
}

/** DER-77: a Feud teammate's line while their rep plays the Face-Off. */
export function feudSpectatorLine(team: FeudTeam | null, repSeatId: string | undefined, members: Record<string, HotSeatMember>): string {
  if (!team) return "📣 Face-off! Watch the TV";
  if (!repSeatId) return `📣 Team ${FEUD_TEAM_LABEL[team]} sits out this face-off. Cheer loud!`;
  return `📣 ${memberName(members, repSeatId)} is at the buzzer for Team ${FEUD_TEAM_LABEL[team]} — cheer them on!`;
}

/** DER-77: everyone but the reps (and the clue's subject) while a Jeopardy clue waits for its first buzz. */
export function jeopardySpectatorLine(view: JeopardyPublicState, team: FeudTeam | null, members: Record<string, HotSeatMember>): string {
  const mine = team ? repOf(view, team) : undefined;
  if (mine) return `📣 ${memberName(members, mine)} is up at the buzzer!`;
  const reps = [view.faceoffGoldSeatId, view.faceoffCoralSeatId].filter((id): id is string => !!id).map((id) => memberName(members, id));
  return reps.length > 0 ? `📣 ${reps.join(" vs ")} at the buzzers!` : "📣 Watch the TV!";
}

// ---------------------------------------------------------------------------
// DER-79 "How it works" and Finish the Sentence
// ---------------------------------------------------------------------------

/** DER-79: the one-line "how it works" pill on an Act 4 sub-mode (nothing for the classic polls). */
export function HowItWorks({ kind, surveyRespondents }: { kind: RoundKind; surveyRespondents?: number }) {
  const tip = howItWorksFor({ kind, surveyRespondents });
  return tip ? (
    <p className="rr-hsp-how" data-testid="hotseat-how">
      <span aria-hidden="true">💡</span> {tip}
    </p>
  ) : null;
}

/**
 * The phone on a Finish the Sentence round: write an ending (rewrite it any time while writing), then vote for the
 * funniest one. The seat's own ending is marked "Your entry" (told privately by `show-sentence-mine`) and can't be
 * picked; the server refuses a self-vote too. Never shows who wrote what before the TV reveal.
 */
export function SentencePlay({
  show,
  sentence,
  seatId,
  simpleMode,
  sendShow,
}: Omit<HotSeatPlayProps, "show"> & { show: Pick<HotSeatOpenShow, "prompt" | "roundIndex" | "totalRounds">; sentence: SentencePublicState }) {
  const { prompt } = show;
  const caption = prompt.kind === "fake_caption" || prompt.kind === "caption_this";
  const limit = sentence.maxChars ?? MAX_ENDING_CHARS;
  const mine = useSentenceMine(seatId, prompt.roundId);
  const writeKey = `${prompt.roundId}#write`;
  const voteKey = `${prompt.roundId}#vote`;
  const written = picks.get(pickKey(seatId, writeKey));
  const voted = picks.get(pickKey(seatId, voteKey));
  const [draft, setDraft] = useState(written?.label ?? "");
  const ready = draft.trim().length > 0;
  // A seat that joined during the all-in beat watches this round.
  const spectating = sentence.spectatorSeatIds?.includes(seatId) ?? false;
  return (
    <div className="rr-hsp-card rr-hsp-fs" data-testid="hotseat-sentence-play" data-stage={sentence.stage}>
      <p className="rr-hsp-meta">
        <span className="rr-hsp-sign">{kindLabel(prompt.kind)}</span>
        <span>
          {show.roundIndex + 1} / {show.totalRounds}
        </span>
      </p>
      <HowItWorks kind={prompt.kind} />
      <h2 className="rr-hsp-question rr-hsp-fs-starter" data-testid="hotseat-sentence-starter">
        {caption && sentence.stage === "voting" ? prompt.kind === "fake_caption" ? "Find the real caption" : "Vote for the funniest caption" : prompt.title}
      </h2>
      {sentence.starterBy ? <p className="rr-hsp-note">Submitted by {sentence.starterBy}</p> : null}
      {spectating ? (
        <p className="rr-hsp-note rr-hsp-fs-watch" data-testid="hotseat-sentence-spectating">
          👀 You joined mid-beat: watch this one on the TV, you're in next round!
        </p>
      ) : sentence.stage === "writing" ? (
        <form
          className="rr-hsp-write"
          data-testid="hotseat-sentence-write"
          onSubmit={(e) => {
            e.preventDefault();
            const msg = sentenceSubmit(prompt.roundId, draft, limit);
            if (msg) sendPick(sendShow, seatId, writeKey, msg, { choiceId: null, label: msg.text });
          }}
        >
          <label className="rr-hsp-write-label" htmlFor="rr-hsp-fs-text">
            {caption ? "Your caption" : prompt.kind === "freeze_frame" ? "What happens next?" : written ? "Your ending (you can still change it)" : "✍️ Type your funniest ending"}
          </label>
          {prompt.kind === "freeze_frame" ? (
            <input id="rr-hsp-fs-text" className="rr-hsp-textarea" value={draft}
              aria-describedby="rr-hsp-fs-count" onChange={(e) => setDraft(clipEnding(e.target.value, limit))} />
          ) : <textarea
            id="rr-hsp-fs-text"
            className="rr-hsp-textarea"
            value={draft}
            rows={simpleMode ? 3 : 2}
            placeholder={caption ? "Write a caption…" : "…and that's why I'm banned from Costco"}
            aria-describedby="rr-hsp-fs-count"
            onChange={(e) => setDraft(clipEnding(e.target.value, limit))}
          />}
          <span id="rr-hsp-fs-count" className="rr-hsp-fs-count" data-testid="hotseat-sentence-count">
            {Array.from(draft).length} / {limit}
          </span>
          <button type="submit" className="rr-hsp-send" disabled={!ready} data-testid="hotseat-sentence-send">
            {written ? "Update it" : "Send it"}
          </button>
        </form>
      ) : (
        <div className="rr-hsp-choices rr-hsp-fs-ballot" role="group" aria-label={prompt.kind === "fake_caption" ? "Find the real caption" : prompt.kind === "finish_sentence" ? "Vote for the funniest ending" : "Vote for the funniest answer"} data-testid="hotseat-sentence-ballot">
          {sentence.entries.map((e, i) => {
            const own = e.id === mine;
            const picked = voted?.choiceId === e.id;
            return (
              <button
                key={e.id}
                type="button"
                className={`rr-hsp-choice${picked ? " is-picked" : ""}${own ? " is-own" : ""}`}
                data-entry-id={e.id}
                data-tone={i % 4}
                data-own={own || undefined}
                aria-pressed={picked}
                disabled={own}
                onClick={() => sendPick(sendShow, seatId, voteKey, sentenceVote(prompt.roundId, e.id), { choiceId: e.id, label: e.text })}
              >
                <b className="rr-hsp-letter" aria-hidden="true">
                  {e.number}
                </b>
                <span className="rr-hsp-choice-label">{e.text}</span>
                {own ? <span className="rr-hsp-fs-own">Your entry</span> : null}
              </button>
            );
          })}
          {sentence.entries.length > 5 ? (
            <p className="rr-hsp-fs-scroll-cue" data-testid="hotseat-sentence-scroll-cue" aria-hidden="true">
              ↓ {sentence.entries.length} {prompt.kind === "finish_sentence" ? "endings" : "answers"}: scroll to see them all
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// DER-77 Personal Jeopardy
// ---------------------------------------------------------------------------

/**
 * The phone on the Personal Jeopardy board: this seat's team, the scores and the open clue. While a clue waits for
 * its first buzz the team's rep gets the BUZZER (always, even the clue's subject when the server made them the rep:
 * alone on their team), the member the clue is about (told privately by `show-jeopardy-subject`) sits back, and
 * everyone else cheers their rep on. Never shows the answer before the TV does.
 */
export function JeopardyPlay({
  show,
  jeopardy,
  subject,
  snapshot,
  seatId,
  sendShow,
}: Omit<HotSeatPlayProps, "show"> & { show: HotSeatOpenShow; jeopardy: JeopardyPublicState; subject: JeopardySubjectNotice | null }) {
  const members = memberIndex(snapshot);
  const team = jeopardyTeamOf(jeopardy, seatId);
  const active = jeopardy.active;
  const picker = jeopardy.phase === "board" ? jeopardy.pickingSeatId : undefined;
  if (picker && picker === seatId) {
    return (
      <div className="rr-hsp-card rr-hsp-pick" data-testid="hotseat-jeopardy-play" data-phase="board">
        <h2 className="rr-hsp-question">🎯 Your pick!</h2>
        {jeopardy.categories.map((cat, category) => (
          <div className="rr-hsp-pick-row" key={category}>
            <strong>{cat.title}</strong>
            {cat.clues.map((clue, row) => (
              <button
                key={row}
                type="button"
                data-testid={`jp-pick-${category}-${row}`}
                disabled={clue.solved}
                aria-label={`${cat.title} for ${clue.value}`}
                onClick={() => sendShow({ type: "show-jeopardy-player-pick", roundId: show.prompt.roundId, category, row })}
              >
                {clue.value}
              </button>
            ))}
          </div>
        ))}
      </div>
    );
  }
  const aboutMe = isJeopardySubject(subject, show.prompt.roundId, jeopardy);
  const rep = isFeudRep(jeopardy, seatId);
  // The server's rep slot decides; the "about you" notice is for a subject who is NOT their team's rep.
  const live = jeopardy.phase === "clue" && rep && !!active;
  const sittingOut = aboutMe && !rep;
  const buzz = () => {
    if (!live || !active) return;
    if (sendShow(jeopardyBuzzMessage(show.prompt.roundId, active.clueSeq)) === false) return;
    vibrate();
  };
  return (
    <div
      className={`rr-hsp-card rr-hsp-feud rr-hsp-jp${team ? ` is-${team}` : ""}`}
      data-testid="hotseat-jeopardy-play"
      data-phase={jeopardy.phase}
      data-team={team ?? undefined}
      data-subject={sittingOut ? "true" : undefined}
    >
      <p className="rr-hsp-meta">
        <span className="rr-hsp-sign">Personal Jeopardy</span>
        <span className="rr-hsp-team" data-testid="hotseat-jeopardy-team">
          {team ? `Team ${FEUD_TEAM_LABEL[team]}` : "Joining a team…"}
        </span>
      </p>
      <HowItWorks kind="personal_jeopardy" />
      {active ? (
        <div className="rr-hsp-jp-clue" data-testid="hotseat-jeopardy-clue-play">
          <p className="rr-hsp-jp-cat">
            <span>{active.categoryTitle}</span>
            <b>{active.value}</b>
          </p>
          <p className="rr-hsp-jp-text">{active.clue}</p>
        </div>
      ) : (
        <h2 className="rr-hsp-question">{show.prompt.body ?? show.prompt.title}</h2>
      )}
      <p className="rr-hsp-feud-status" role="status" data-testid="hotseat-jeopardy-status">
        {picker ? `👀 ${memberName(members, picker)} is picking from the board…` : jeopardyPhoneStatus(jeopardy, seatId, members)}
      </p>
      {sittingOut ? (
        <p className="rr-hsp-feud-lock" data-testid="hotseat-jeopardy-subject">
          That's about you — sit back &amp; watch 👀
        </p>
      ) : live ? (
        <>
          <BuzzerUp />
          <button type="button" className="rr-hsp-buzzer" data-testid="hotseat-jeopardy-buzzer" aria-label="Buzz in" onClick={buzz}>
            BUZZ!
          </button>
        </>
      ) : jeopardy.phase === "clue" ? (
        <p className="rr-hsp-spectator" data-testid="hotseat-jeopardy-spectator">
          {jeopardySpectatorLine(jeopardy, team, members)}
        </p>
      ) : null}
      {jeopardy.phase === "revealed" && jeopardy.revealedAnswer ? (
        <p className="rr-hsp-jp-answer" data-testid="hotseat-jeopardy-answer-play">
          <span>Answer</span>
          <b>{jeopardy.revealedAnswer}</b>
          {jeopardy.nominatorName && <span>nominated by {jeopardy.nominatorName}</span>}
        </p>
      ) : null}
      <p className="rr-hsp-feud-score" data-testid="hotseat-jeopardy-score">
        <span className="is-gold">Gold {jeopardy.teamScores.gold}</span>
        <span className="is-coral">Coral {jeopardy.teamScores.coral}</span>
      </p>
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

function WriteIn({ simpleMode, nameOnly, onSubmit }: { simpleMode: boolean; nameOnly: boolean; onSubmit: (text: string) => void }) {
  // Simple Mode keeps the screen to big buttons until someone asks for the keyboard.
  const [open, setOpen] = useState(nameOnly || !simpleMode);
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
      data-name-guess={nameOnly || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSubmit(draft);
      }}
    >
      <label className="rr-hsp-write-label" htmlFor="rr-hsp-write-text">
        {nameOnly ? "Your guess" : "Or write your own"}
      </label>
      <textarea
        id="rr-hsp-write-text"
        className="rr-hsp-textarea"
        value={draft}
        maxLength={MAX_TEXT_CHARS}
        rows={2}
        placeholder={nameOnly ? "Type a name" : "Something unhinged..."}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit" className="rr-hsp-send" disabled={!ready}>
        Send it
      </button>
      {simpleMode && !nameOnly ? (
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

export function revealLine(show: HotSeatRevealShow, seatId: string): string {
  const { prompt, revealData } = show;
  if (prompt.kind === "who_wrote_that" && prompt.allowText && !prompt.choices.length) return nameGuessLine(revealData, seatId);
  const pts = revealData.points[seatId] ?? 0;
  const scored = pts > 0 ? `${pointsLabel(pts)}!` : null;
  if (prompt.kind === "finish_sentence" || prompt.kind === "open_wall") return sentenceRevealLine(show.sentence, seatId, pts, !!revealData.alreadyScored, prompt.kind === "open_wall" ? "answer" : "ending");
  if (prompt.kind === "personal_jeopardy") {
    // Every member of a team gets its Jeopardy total; `winnerSeatIds` is the leading team (both on a dead heat).
    if (scored) return revealData.winnerSeatIds.includes(seatId) ? `Your team won Jeopardy! ${scored}` : `Your team scored ${scored}`;
    if (revealData.alreadyScored) return "Replay: points already counted.";
    return revealData.note ?? "Results are on the TV!";
  }
  if (prompt.kind === "family_feud") {
    if (scored) return `Your team banked it! ${scored}`;
    if (revealData.alreadyScored) return "Replay: points already counted.";
    return revealData.note ?? "Results are on the TV!";
  }
  if (prompt.kind === "spot_the_minority") {
    if (scored) return `You spotted them! ${scored}`;
    const secret = (revealData.surveySplit ?? [])
      .filter((side) => side.members.length > 0)
      .reduce<string[] | null>(
        (small, side) => (small === null || side.members.length < small.length ? side.members.map((m) => m.memberId) : small),
        null,
      );
    if (secret?.includes(seatId)) return "You were the secret minority! 🤫";
    if (revealData.alreadyScored) return "Replay: points already counted.";
    return revealData.note ?? "Results are on the TV!";
  }
  if (prompt.kind === "most_likely" && hotSeatWinners(prompt, revealData).some((w) => w.memberId === seatId)) {
    return scored ? `You're in the Hot Seat! ${scored}` : "You're in the Hot Seat!";
  }
  if (prompt.kind === "who_wrote_that" || prompt.kind === "survey_says") {
    const won = revealData.winnerSeatIds.includes(seatId) && scored;
    // Survey Says!: every answer tied for #1. A tie leads every seat's line, a winner's (who picked only one of the
    // tied answers) and a replay's too. Two tied answers are named at the end; three or more would run the line past
    // a phone screen, so the phone says how many and the TV board names them.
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
