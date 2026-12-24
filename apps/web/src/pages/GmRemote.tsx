import { dayOfYearToLabel } from "../acts/receipts/timelineDate";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import type {
  AnswerView,
  BingoAction,
  CoopState,
  FeudBoardView,
  FeudTeam,
  GmClientMessage,
  HostCues,
  JeopardyHostBoard,
  JeopardyPublicState,
  LobbySnapshot,
  RoomServerMessage,
  RoundKind,
  RoundOutline,
  SentencePublicState,
  ShowGmClientMessage,
  ShowPhase,
  ShowStateSnapshot,
  ShowStep,
  SoundboardClipId,
} from "@rewind-rumble/protocol";
import { HOT_SEAT_PHASE_TITLES } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput, StickerAvatar, type ArcadeVariant } from "@rewind-rumble/design-system";
import { ACT_TITLES, SURVEY_TITLE, surveyMode } from "../acts/types";
import { RoundTimerPill } from "../acts/roundTimer";
import { AdvanceCountdown } from "../acts/shared/AdvanceCountdown";
import { tankOf } from "../acts/save2026/model";
import { feudShares, phaseOpensAt } from "../acts/hotSeat/model";
import "./GmRemote.css";
import { cuesFor, useGmChannel } from "../lib/roomSocket";
import { JoinCodePanel } from "../components/gm/JoinCodePanel";
import { HostPairPanel } from "../components/gm/HostPairPanel";
import { GmDevicePairPanel } from "../components/gm/GmDevicePairPanel";

/** The comedy soundboard (the laptop's grid and the host phone's, DER-108). */
export const SOUND_PADS: { clip: SoundboardClipId; label: string; variant: ArcadeVariant }[] = [
  { clip: "toot", label: "💨 Toot", variant: "mint" },
  { clip: "mega-rip", label: "💥 Mega Rip", variant: "tangerine" },
  { clip: "rimshot", label: "🥁 Rimshot", variant: "sunbeam" },
  { clip: "airhorn", label: "📯 Airhorn", variant: "coral" },
  { clip: "dramatic", label: "🚨 Dramatic", variant: "berry" },
  { clip: "applause", label: "👏 Applause", variant: "sky" },
];

/** Act jumper chips, in show order. */
export const JUMP_CHIPS: { phase: ShowPhase; label: string }[] = [
  { phase: "lobby", label: "Lobby" },
  { phase: "act1_receipts", label: "Act 1" },
  { phase: "act2_freeze_frame", label: "Act 2" },
  { phase: "act4_save_2026", label: "Act 3" },
  { phase: "act3_hot_seat", label: "Act 4" },
  { phase: "act5_wrapped_bingo", label: "Act 5" },
  { phase: "finale_awards", label: "Finale" },
];

const STEP_LABELS: Record<ShowStep, string> = {
  idle: "Waiting room",
  intro: "Intro",
  prompt: "Answering",
  reveal: "Reveal",
  frozen: "Clip frozen",
  unfrozen_reveal: "Reveal",
  vote: "Voting",
  stage1_switchboard: "Stage 1 · Switchboard",
  stage2_vault_launch: "Stage 2 · Gold Vault",
  launched: "Launched!",
  goal_guess: "Goal Count Guess",
  goal_guess_reveal: "Reveal",
  bingo_spotlight: "Goal Bingo",
  podium: "Podium",
};

/** How long the second tap of "Back to Lobby" stays armed. */
const RESET_ARM_MS = 4000;

export const liveTitle = (show: ShowStateSnapshot) => surveyMode(show) ? SURVEY_TITLE : phaseTitle(show.phase);
export const phaseTitle = (phase: ShowPhase) => (phase === "lobby" ? "Lobby" : ACT_TITLES[phase]);

/** The steps where the room is answering: Reveal (or Unfreeze in Act 2) is the next move. */
const isOpenStep = (show: ShowStateSnapshot) => "prompt" in show && !("revealData" in show);

export interface PaceButton {
  id: "start" | "next" | "reveal" | "unfreeze" | "force-launch" | "skip";
  label: string;
  variant: ArcadeVariant;
  primary: boolean;
  msg: ShowGmClientMessage;
}

/**
 * The pacing buttons for this exact show state. Every paced command echoes `expectVersion`, so a double tap
 * (or a tap queued before the show moved) acts once: the server answers the second with `stale_version`.
 */
export function paceButtons(show: ShowStateSnapshot): PaceButton[] {
  if (show.phase === "lobby") return [{ id: "start", label: "🚀 START SHOW", variant: "coral", primary: true, msg: { type: "show-start", expectVersion: show.version } }];
  const expectVersion = show.version;
  const skip: PaceButton = { id: "skip", label: "SKIP ⏭", variant: "neutral", primary: false, msg: { type: "show-skip", expectVersion } };
  if (show.phase === "finale_awards") {
    return [{ id: "next", label: "🏁 WRAP UP → LOBBY", variant: "coral", primary: true, msg: { type: "show-next", expectVersion } }];
  }
  if (show.phase === "act2_freeze_frame" && !show.surveyMode && show.step === "frozen") {
    const label = show.sentence?.stage === "writing" && show.sentence.submittedSeatIds.length >= 2 ? "🗳️ START VOTING" : "▶ UNFREEZE CLIP!";
    return [{ id: "unfreeze", label, variant: "sky", primary: true, msg: { type: "show-unfreeze", expectVersion } }, skip];
  }
  if (isOpenStep(show)) {
    // DER-76: on a Family Feud board REVEAL ends the board now (the team in control keeps its bank).
    // DER-77: on Personal Jeopardy it ends the board now (final scores on the TV).
    // DER-79: Finish the Sentence steps through its stages (writing → voting → crowned).
    const sentence = sentenceOf(show);
    const label = sentence
      ? sentencePaceLabel(sentence, "prompt" in show && show.prompt.kind === "fake_caption")
      : jeopardyOf(show)
        ? "🏁 END JEOPARDY"
        : feudOf(show)
          ? "🏁 END BOARD"
          : "🎉 REVEAL";
    return [{ id: "reveal", label, variant: "sunbeam", primary: true, msg: { type: "show-reveal", expectVersion } }, skip];
  }
  if (show.phase === "act4_save_2026" && (show.step === "stage1_switchboard" || show.step === "stage2_vault_launch")) {
    return [{ id: "force-launch", label: "⚡ FORCE LAUNCH", variant: "tangerine", primary: true, msg: { type: "show-force-launch", expectVersion } }, skip];
  }
  // D-29: while a reveal counts down to the automatic Next, the button jumps the queue.
  const now = show.advanceTimer && !show.advanceTimer.paused;
  // DER-77: Personal Jeopardy closes Act 4, so its reveal's NEXT leaves the act.
  const finishing = jeopardyOf(show) && "totalRounds" in show && show.roundIndex >= show.totalRounds - 1;
  const label = finishing ? (now ? "🏁 FINISH ACT 4 NOW →" : "🏁 FINISH ACT 4 →") : now ? "NEXT NOW →" : "NEXT →";
  return [{ id: "next", label, variant: "coral", primary: true, msg: { type: "show-next", expectVersion } }, skip];
}

/** D-24: +15s per tap on the round countdown. */
export const TIMER_EXTEND_MS = 15_000;

export function timerControls(show: ShowStateSnapshot): { pause: ShowGmClientMessage; extend: ShowGmClientMessage; paused: boolean } | null {
  const timer = show.roundTimer;
  if (!timer) return null;
  const expectVersion = show.version;
  return {
    paused: timer.paused,
    pause: { type: "show-timer-pause", paused: !timer.paused, expectVersion },
    extend: { type: "show-timer-extend", addMs: TIMER_EXTEND_MS, expectVersion },
  };
}

/**
 * D-29: Pause/Resume for a scored reveal's countdown to the automatic Next (the same `show-timer-pause` the
 * round timer uses; version-guarded so a double tap toggles once). `null` without a running advance countdown.
 * The room-wide GM pause also holds the countdown (it then reads `paused`), so Resume while the room is paused
 * lifts the room pause too (`resumeRoom`): otherwise the tap would do nothing.
 */
export function advanceControls(
  show: ShowStateSnapshot,
  roomPaused = false,
): { pause: ShowGmClientMessage; paused: boolean; resumeRoom: GmClientMessage | null } | null {
  const timer = show.advanceTimer;
  if (!timer) return null;
  return {
    paused: timer.paused,
    pause: { type: "show-timer-pause", paused: !timer.paused, expectVersion: show.version },
    resumeRoom: timer.paused && roomPaused ? { type: "set-paused", paused: false } : null,
  };
}

/** D-29: the reveal countdown's Pause/Resume tap: the show command, then (on Resume under a room pause) the room's. */
export function tapAdvancePause(
  advance: NonNullable<ReturnType<typeof advanceControls>>,
  sendShow: GmShowSend,
  sendRoom?: (msg: GmClientMessage) => boolean,
): void {
  sendShow(advance.pause);
  if (advance.resumeRoom) sendRoom?.(advance.resumeRoom);
}

/** D-29: the host's Auto-advance switch (server default on; an older server that omits it counts as on). */
export function autoAdvanceToggle(show: ShowStateSnapshot): { enabled: boolean; msg: ShowGmClientMessage } {
  const enabled = show.autoAdvance !== false;
  return { enabled, msg: { type: "show-set-auto-advance", enabled: !enabled } };
}

/** DER-108: versioned like every paced command, so a double tap (or one racing the goal walk) lands once. */
export const bingoMessage = (action: BingoAction, expectVersion: number): ShowGmClientMessage => ({ type: "show-bingo-action", ...action, expectVersion });

type BingoShow = Extract<ShowStateSnapshot, { step: "bingo_spotlight" }>;

/**
 * DER-111: the Goal Bingo spotlight's buttons. `nextRow` reveals the goal walk's next row now (`null` once every
 * goal is shown), `stampAll` is the skip to the end, `nextMember` moves to the next card.
 */
export function bingoSteps(show: BingoShow): { nextRow: ShowGmClientMessage | null; stampAll: ShowGmClientMessage | null; nextMember: ShowGmClientMessage } {
  const left = show.bingoSpotlight.cells.some((c) => c.state === "hidden" && !c.freeSpace);
  return {
    nextRow: left ? bingoMessage({ action: "stamp_next" }, show.version) : null,
    stampAll: left ? bingoMessage({ action: "stamp_all" }, show.version) : null,
    nextMember: bingoMessage({ action: "next_member" }, show.version),
  };
}

/** DER-111: the goal walk's status and Pause/Resume (`show-timer-pause`, version-guarded); `null` while no walk runs. */
export function goalWalkControls(show: ShowStateSnapshot): { pause: ShowGmClientMessage; paused: boolean; line: string } | null {
  const walk = show.goalWalk;
  if (!walk) return null;
  return {
    paused: walk.timer.paused,
    pause: { type: "show-timer-pause", paused: !walk.timer.paused, expectVersion: show.version },
    line: `Row ${walk.nextRow + 1} next · ${walk.left} row${walk.left === 1 ? "" : "s"} to go`,
  };
}

/** `Round 2/5` on a quiz step; the round count on its intro. */
export function roundProgress(show: ShowStateSnapshot): string | null {
  if (!("totalRounds" in show)) return null;
  if (show.step === "intro") return `${show.totalRounds} round${show.totalRounds === 1 ? "" : "s"}`;
  return `Round ${show.roundIndex + 1}/${show.totalRounds}`;
}

/** `N / M answered` while a round takes answers. M is everyone who answered plus everyone still online, less a Goal Count Guess's card owner (they sit it out). */
export function answeredCount(show: ShowStateSnapshot, room: LobbySnapshot): { answered: number; of: number } | null {
  if (!isOpenStep(show) || !("answeredSeatIds" in show)) return null;
  const owner = "prompt" in show ? show.prompt.cardOwnerSeatId : undefined;
  const online = room.players.filter((p) => p.connected && p.memberId !== owner).map((p) => p.memberId);
  if ("answeredCount" in show && show.answeredCount !== undefined) return { answered: show.answeredCount, of: Math.max(show.answeredCount, online.length) };
  return { answered: show.answeredSeatIds.length, of: new Set([...show.answeredSeatIds, ...online]).size };
}

export interface AnswerGroup {
  key: string;
  label: string;
  names: string[];
  correct: boolean;
}

/** The host's live view of who answered what, grouped by answer, correct pick flagged. */
export function liveAnswerGroups(show: ShowStateSnapshot, cues: HostCues, room: LobbySnapshot): AnswerGroup[] {
  const choices = "prompt" in show ? show.prompt.choices : [];
  const nameOf = (seatId: string) => room.players.find((p) => p.memberId === seatId)?.name ?? "Someone";
  // Every accepted answer (two secret minority pickers are two right answers), else the one key.
  const correctIds = new Set(cues.correctChoiceIds?.length ? cues.correctChoiceIds : cues.correctChoiceId ? [cues.correctChoiceId] : []);
  const describe = (a: AnswerView): { key: string; label: string; correct: boolean } => {
    if (a.kind === "date") return { key: `d:${a.dayOfYear}`, label: dayOfYearToLabel(a.dayOfYear), correct: a.dayOfYear === cues.actualValue };
    if (a.kind === "choice") {
      return { key: `c:${a.choiceId}`, label: choices.find((c) => c.id === a.choiceId)?.label ?? a.choiceId, correct: correctIds.has(a.choiceId) };
    }
    return { key: `t:${a.text}`, label: `“${a.text}”`, correct: false };
  };
  const groups = new Map<string, AnswerGroup>();
  for (const { seatId, answer } of cues.liveAnswers) {
    const d = describe(answer);
    const g = groups.get(d.key) ?? { ...d, names: [] };
    g.names.push(nameOf(seatId));
    groups.set(d.key, g);
  }
  return [...groups.values()].sort((a, b) => b.names.length - a.names.length || a.label.localeCompare(b.label));
}

/** `tappedAt`: the tap's `event.timeStamp`, for the pace gate (judging buttons pass it; other callers needn't). */
export type GmShowSend = (msg: ShowGmClientMessage, tappedAt?: number) => boolean;

/**
 * Feud / Jeopardy judging through the producer's pace gate, judged by when the finger landed (as the
 * pacing buttons and the phone are), so a double tap a busy laptop dispatches late still counts as one burst.
 */
export function gatedJudge(gate: Pick<ReturnType<typeof createPaceGate>, "tap">, version: number, sendShow: GmShowSend): GmShowSend {
  return (msg, tappedAt) => gate.tap({ version, tappedAt, send: () => sendShow(msg) });
}

/** Host commands that carry no `expectVersion`, so only this phone can stop a double tap. */
const LOCKED_COMMANDS: ReadonlySet<ShowGmClientMessage["type"]> = new Set(["show-start", "show-jump-act", "show-reset-lobby"]);

/** A command the server answers without a new version (e.g. re-stamping a card) frees the lock after this. */
export const IN_FLIGHT_MS = 1500;

export function createHostSender(send: GmShowSend, now: () => number = () => performance.now()) {
  let inFlight: { version: number; at: number } | null = null;
  return (msg: ShowGmClientMessage, version: number): "sent" | "offline" | "duplicate" => {
    const locks = LOCKED_COMMANDS.has(msg.type);
    const at = now();
    if (locks && inFlight?.version === version && at - inFlight.at < IN_FLIGHT_MS) return "duplicate";
    if (!send(msg)) return "offline";
    if (locks) inFlight = { version, at };
    return "sent";
  };
}

/** How long the pacing buttons ignore taps after the show moves (manually or by auto-advance). */
export const PACE_LOCK_MS = 700;
/** A tap ignored by the lockout keeps it on this much longer, so a long burst stays one burst. */
export const PACE_BURST_GAP_MS = 400;

/**
 * A burst of taps moves the show at most one step. `expectVersion` alone can't stop it: once the show
 * moves, the button in the same spot carries the new version (NEXT NOW becomes REVEAL), so the next tap of the
 * burst would land on a round nobody has answered. The gate:
 * - holds every pacing tap for `PACE_LOCK_MS` after the version on screen changes;
 * - keeps holding while the burst goes on (an ignored tap extends the lock to `PACE_BURST_GAP_MS` past it);
 * - sends one pacing command per version until the server answers (or `IN_FLIGHT_MS` passes).
 * A tap is judged by when the finger landed (`event.timeStamp`), not when a busy page got round to handling it,
 * so taps queued behind a stall still count as the same burst. An `offline` send holds nothing.
 */
export function createPaceGate({ now = () => performance.now() }: { now?: () => number } = {}) {
  let seen: number | null = null;
  let lockedUntil = -Infinity;
  let sent: { version: number; at: number } | null = null;
  const remaining = (at: number) => Math.max(0, lockedUntil - at);
  /** Records the version on screen (the first one never locks); returns how long the lock still holds. */
  const observe = (version: number): number => {
    const at = now();
    if (seen !== null && version !== seen) lockedUntil = at + PACE_LOCK_MS;
    seen = version;
    return remaining(at);
  };
  return {
    observe,
    /** How long the lock still holds (it can grow while a burst goes on). */
    remainingMs: () => remaining(now()),
    /**
     * How long a tap at `version` would still be held: the lock, or a command sent at this version that
     * the server hasn't answered yet (up to `IN_FLIGHT_MS`). The buttons show both, so no held tap looks live.
     */
    heldMs(version: number): number {
      const at = now();
      const flight = sent?.version === version ? Math.max(0, sent.at + IN_FLIGHT_MS - at) : 0;
      return Math.max(remaining(at), flight);
    },
    tap({ version, tappedAt, send }: { version: number; tappedAt?: number; send: () => boolean }): boolean {
      observe(version);
      const at = tappedAt !== undefined && tappedAt > 0 ? Math.min(tappedAt, now()) : now();
      if (at < lockedUntil) {
        lockedUntil = Math.max(lockedUntil, at + PACE_BURST_GAP_MS);
        return false;
      }
      if (sent?.version === version && at - sent.at < IN_FLIGHT_MS) return false;
      if (!send()) return false;
      sent = { version, at };
      return true;
    },
  };
}

/**
 * The pacing gate plus a `locked` flag that greys the pacing buttons out for as long as the gate holds.
 * The buttons only look disabled (`data-pace-locked`, not `disabled`), so taps during the lockout still reach
 * the gate and extend it. PR #164: `locked` also covers a command still in flight (sent, not yet answered),
 * which the gate holds too: a tap there used to vanish while the button looked ready.
 */
export function usePaceGate(version: number) {
  const [inner] = useState(() => createPaceGate());
  const [locked, setLocked] = useState(false);
  const versionRef = useRef(version);
  versionRef.current = version;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Wakes when the hold would end, and again if a burst (or a send) pushed it out meanwhile.
  const settle = useCallback(() => {
    clearTimeout(timer.current);
    const ms = inner.heldMs(versionRef.current);
    if (ms > 0) {
      setLocked(true);
      timer.current = setTimeout(settle, ms);
    } else setLocked(false);
  }, [inner]);
  // Layout effect: the lock is on before the browser can deliver another tap to the re-rendered button.
  useLayoutEffect(() => {
    inner.observe(version);
    settle();
  }, [inner, version, settle]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const gate = useMemo(
    () => ({
      ...inner,
      tap(args: Parameters<typeof inner.tap>[0]): boolean {
        const sent = inner.tap(args);
        settle();
        return sent;
      },
    }),
    [inner, settle],
  );
  return { gate, locked };
}

/** D-30: Mission Control running this long without a full tank nudges the host toward Force. */
export const MISSION_STALL_MS = 120_000;
export const MISSION_STALL_HINT = "Room is struggling — press Force to move on";

export function missionStalled(show: ShowStateSnapshot, openedAt: number | null, now: number): boolean {
  if (show.phase !== "act4_save_2026" || show.step !== "stage1_switchboard" || openedAt === null) return false;
  const c = show.coopState;
  if (c.advancing || c.switchboardCleared || (c.fuel ?? c.power) >= 100) return false;
  return now - openedAt >= MISSION_STALL_MS;
}

/**
 * When this remote first saw the current Mission Control visit (its own clock, so a phone or laptop with a
 * skewed clock still waits the full two minutes), re-checked every few seconds.
 */
function useMissionStall(show: ShowStateSnapshot): boolean {
  const visit = show.phase === "act4_save_2026" && show.step === "stage1_switchboard" ? (show.coopState.missionVisit ?? 0) : null;
  const [opened, setOpened] = useState<{ visit: number; at: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  if (visit !== null && opened?.visit !== visit) setOpened({ visit, at: Date.now() });
  useEffect(() => {
    if (visit === null) return;
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [visit]);
  return missionStalled(show, opened && opened.visit === visit ? opened.at : null, now);
}

/** The status strip: what is on the TV right now and what the host does next. */
function StatusStrip({ show, cues, room }: { show: ShowStateSnapshot; cues: HostCues | null; room: LobbySnapshot }) {
  const stalled = useMissionStall(show);
  const progress = roundProgress(show);
  const answered = answeredCount(show, room);
  const coop = show.phase === "act4_save_2026" ? show.coopState : null;
  return (
    <div className="rr-gm-status-strip" data-testid="gm-status-strip">
      <h2 className="rr-gm-show-title" data-testid="gm-show-title">
        {liveTitle(show)}
      </h2>
      <div className="rr-gm-status-chips">
        <span className="rr-gm-chip is-step" data-testid="gm-show-step">
          {surveyMode(show) && show.step === "frozen" ? "Vote" : STEP_LABELS[show.step]}
        </span>
        {progress && (
          <span className="rr-gm-chip" data-testid="gm-round-progress">
            {progress}
          </span>
        )}
        {answered && (
          <span className={`rr-gm-chip is-answered${answered.answered >= answered.of ? " is-all" : ""}`} data-testid="gm-answered">
            {answered.answered} / {answered.of} answered
          </span>
        )}
        {coop && (show.step === "stage1_switchboard" || show.step === "stage2_vault_launch") && (
          <span className="rr-gm-chip" data-testid="gm-coop">
            {show.step === "stage1_switchboard" ? coopChip(coop) : `Vault ${coop.vaultCharge}/${coop.vaultTarget}`}
          </span>
        )}
      </div>
      <p className="rr-gm-next-hint" data-testid="gm-next-hint">
        {cues?.nextHint ?? (show.phase === "lobby" ? "Start the show" : "Syncing the host cues…")}
      </p>
      {stalled && <MissionStallCue />}
    </div>
  );
}

/** Shared Orders' chip, from the server's tank state: the task target only while it is still filling. */
function coopChip(coop: CoopState): string {
  const done = coop.tasksDone;
  switch (tankOf(coop)) {
    case "filling":
      return `Fuel ${coop.fuel}% · ${done}/${coop.tasksToFill} synced · ${coop.tasksMissed} sputtered`;
    case "held": {
      const n = coop.waitingOn?.length ?? 0;
      return `Fuel in · waiting on ${n === 1 ? "1 phone" : `${n} phones`} · ${done} synced`;
    }
    case "full":
      return `Tank full! · ${done} synced · ${coop.tasksMissed} sputtered`;
  }
}

/** One Skip per phone Mission Control is still waiting on; Skip stops waiting for that phone this visit. */
export interface CrewSkip {
  seatId: string;
  name: string;
  /** Why the tank still waits on that phone, for the host: "no order win yet", plus "offline". */
  owes: string;
  msg: ShowGmClientMessage;
}

export function crewSkips(show: ShowStateSnapshot): CrewSkip[] {
  if (show.phase !== "act4_save_2026" || show.step !== "stage1_switchboard" || tankOf(show.coopState) === "full") return [];
  return (show.coopState.waitingOn ?? []).map((w) => {
    const owes = ["no order win yet", w.offline ? "offline" : ""].filter(Boolean).join(" · ");
    return { seatId: w.seatId, name: w.name, owes, msg: { type: "show-coop-excuse", seatId: w.seatId } };
  });
}

/** The tank waits for every phone: who it is waiting on, and a Skip for a phone that can't or won't play. */
export function CrewWaiting({ show, sendShow }: { show: ShowStateSnapshot; sendShow: GmShowSend }) {
  const skips = crewSkips(show);
  if (skips.length === 0) return null;
  return (
    <div className="rr-gm-crew" role="group" aria-label="Mission Control is waiting on" data-testid="gm-crew-waiting">
      <p className="rr-gm-crew-head">🚀 Waiting on {skips.length === 1 ? "1 phone" : `${skips.length} phones`} to play their part</p>
      <ul>
        {skips.map((s) => (
          <li key={s.seatId} data-testid={`gm-crew-${s.seatId}`}>
            <span>
              <strong>{s.name}</strong> <small>{s.owes}</small>
            </span>
            <button type="button" className="rr-gm-crew-skip" aria-label={`Skip ${s.name}: stop waiting on them`} onClick={() => sendShow(s.msg)}>
              Skip
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MissionStallCue() {
  return (
    <p className="rr-gm-stall" data-testid="gm-stall" role="status">
      ⏱ {MISSION_STALL_HINT}
    </p>
  );
}

/** 🔒 Host eyes only: the answer key and the live answers, before the TV reveals anything. */
export function HostCueCard({ show, cues, room }: { show: ShowStateSnapshot; cues: HostCues | null; room: LobbySnapshot }) {
  const groups = cues ? liveAnswerGroups(show, cues, room) : [];
  const hasKey = !!cues && (cues.correctLabel !== undefined || cues.actualValue !== undefined || !!cues.surveyTally?.length || !!cues.note);
  return (
    <details className="rr-gm-cues" open data-testid="gm-host-cues">
      <summary>
        <span className="rr-gm-cues-badge">🔒 HOST ONLY — ANSWER KEY</span>
      </summary>
      {!cues ? (
        <p className="rr-gm-cues-empty">{show.phase === "lobby" ? "The answer key appears once the show starts." : "Syncing the answer key…"}</p>
      ) : (
        <div className="rr-gm-cues-body">
          {cues.correctLabel !== undefined && (
            <p className="rr-gm-cue-answer" data-testid="gm-cue-answer">
              <span>Answer</span>
              <strong>{cues.correctLabel}</strong>
            </p>
          )}
          {cues.actualValue !== undefined && (
            <p className="rr-gm-cue-answer" data-testid="gm-cue-actual">
              <span>Actual</span>
              <strong>{cues.actualValue}</strong>
            </p>
          )}
          {!!cues.surveyTally?.length && (
            <p className="rr-gm-cue-survey" data-testid="gm-cue-survey">
              <span>Family survey</span>
              {cues.surveyTally.map((t) => (
                <strong key={t.choiceId}>
                  {t.label} · {t.count}
                </strong>
              ))}
            </p>
          )}
          {cues.note && (
            <p className="rr-gm-cue-note" data-testid="gm-cue-note">
              {cues.note}
            </p>
          )}
          {!hasKey && <p className="rr-gm-cues-empty">No answer key on this step — riff away.</p>}
          {cues.roundId !== undefined && (
            <div className="rr-gm-live-answers" data-testid="gm-live-answers">
              <p className="rr-gm-live-count">
                <strong>{cues.liveAnswers.length}</strong> live answer{cues.liveAnswers.length === 1 ? "" : "s"}
              </p>
              {groups.length > 0 && (
                <ul>
                  {groups.map((g) => (
                    <li key={g.key} className={g.correct ? "is-correct" : undefined}>
                      <strong>
                        {g.correct ? "✓ " : ""}
                        {g.label} ×{g.names.length}
                      </strong>
                      <span>{g.names.join(", ")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </details>
  );
}

/**
 * Act 5 Goal Bingo Spotlight: the server walks the card a row at a time (DER-111) unless Auto-advance is off;
 * the GM can hold it, reveal the next row now, stamp the rest, move to the next family member, or spotlight any
 * square. The server routes "Next Family Member" through that member's Goal Count Guess while it has yet to play.
 */
export function BingoControls({ show, cues, sendShow }: { show: BingoShow; cues: HostCues | null; sendShow: GmShowSend }) {
  const spot = show.bingoSpotlight;
  const done = new Set(cues?.bingoDoneCells ?? []);
  const steps = bingoSteps(show);
  const walk = goalWalkControls(show);
  return (
    <section className="rr-gm-bingo" aria-label="Goal Bingo spotlight" data-testid="gm-bingo">
      <p className="rr-gm-bingo-who">
        <strong>{spot.memberName}</strong>
        <span>
          Card {spot.memberIndex + 1}/{spot.totalMembers} · {spot.revealedLines} line{spot.revealedLines === 1 ? "" : "s"}
        </span>
      </p>
      {walk && show.goalWalk ? (
        <div className="rr-gm-bingo-walk" data-testid="gm-goal-walk" data-paused={String(walk.paused)}>
          <span>🥁 {walk.line}</span>
          <AdvanceCountdown timer={show.goalWalk.timer} />
          <ArcadeButton size="sm" variant={walk.paused ? "mint" : "neutral"} data-testid="gm-goal-walk-pause" onClick={() => sendShow(walk.pause)}>
            {walk.paused ? "▶ Resume walk" : "⏸ Hold walk"}
          </ArcadeButton>
        </div>
      ) : null}
      <div className="rr-gm-bingo-actions">
        {steps.nextRow ? (
          <ArcadeButton size="lg" variant="sunbeam" data-testid="gm-bingo-next-row" onClick={() => steps.nextRow && sendShow(steps.nextRow)}>
            Next Row ⏬
          </ArcadeButton>
        ) : null}
        <ArcadeButton size="lg" variant="mint" data-testid="gm-bingo-stamp-all" disabled={!steps.stampAll} onClick={() => steps.stampAll && sendShow(steps.stampAll)}>
          Stamp All Done ✓
        </ArcadeButton>
        <ArcadeButton size="lg" variant="sky" onClick={() => sendShow(steps.nextMember)}>
          Next Family Member →
        </ArcadeButton>
      </div>
      <div className="rr-gm-bingo-grid" role="group" aria-label="Spotlight a square on the TV">
        {spot.cells.map((c) => {
          const isDone = done.has(c.index);
          const cls = ["rr-gm-bingo-cell", isDone && "is-done", c.freeSpace && "is-free", c.state !== "hidden" && "is-shown", spot.spotlightCell === c.index && "is-spot"]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              key={c.index}
              type="button"
              className={cls}
              data-cell={c.index}
              aria-pressed={spot.spotlightCell === c.index}
              aria-label={`${c.freeSpace ? "Free space" : c.text}${isDone ? " (done)" : ""}: spotlight on TV`}
              title={c.text}
              onClick={() => sendShow(bingoMessage({ action: "spotlight_cell", cellIndex: c.index }, show.version))}
            >
              <span className="rr-gm-bingo-mark" aria-hidden>
                {c.freeSpace ? "★" : isDone ? "✓" : c.index + 1}
              </span>
              <span className="rr-gm-bingo-text">{c.freeSpace ? "Free" : c.text}</span>
            </button>
          );
        })}
      </div>
      <p className="rr-hint">Green = done on their card. Tap a square to spotlight it on the TV. Stamp All skips to the end of the walk.</p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// DER-79 Finish the Sentence host panel and the "Jump to round" strip
// ---------------------------------------------------------------------------

/** The open Finish the Sentence round on this show step, if any. */
export function sentenceOf(show: ShowStateSnapshot): SentencePublicState | null {
  return "sentence" in show && show.sentence ? show.sentence : null;
}

/** REVEAL's label on a Finish the Sentence round: what the next tap does. */
export function sentencePaceLabel(sentence: SentencePublicState, fakeCaption = false): string {
  if (fakeCaption && sentence.stage === "voting") return "REVEAL REAL CAPTION";
  if (sentence.stage === "writing") return sentence.submittedSeatIds.length >= (fakeCaption ? 1 : 2) ? "🗳️ START VOTING" : "⏭ SKIP THE VOTE";
  return "👑 REVEAL WINNER";
}

/** The host's private view of the endings: who wrote what, and the votes so far. */
export function SentenceHostPanel({ sentence, cues, title = "Finish the Sentence" }: { sentence: SentencePublicState; cues: HostCues | null; title?: string }) {
  const board = cues?.sentenceBoard;
  const line =
    sentence.stage === "writing"
      ? `${sentence.submittedSeatIds.length} in. START VOTING when the room is done (it moves on by itself once everyone's in).`
      : sentence.stage === "voting"
        ? title === "Fake Caption" ? "Reveal the real caption and who fell for each fake." : `${sentence.votedSeatIds.length} voted. ${title === "Freeze Frame" ? "UNFREEZE CLIP!" : "REVEAL WINNER"} crowns the funniest.`
        : title === "Fake Caption" ? "The real caption is up. NEXT when everyone is ready." : "Crowned! NEXT when the room is done laughing.";
  return (
    <section className="rr-gm-feud rr-gm-sentence" aria-label={`${title} host`} data-testid="gm-sentence" data-stage={sentence.stage}>
      <p className="rr-gm-feud-title">
        <strong>✍️ {title}</strong>
        {sentence.starterBy ? <span>Submitted by {sentence.starterBy}</span> : null}
      </p>
      <p className="rr-gm-feud-line" data-testid="gm-sentence-line">
        {line}
      </p>
      {board && board.entries.length > 0 ? (
        <ol className="rr-gm-sentence-entries" data-testid="gm-sentence-entries">
          {board.entries.map((e) => (
            <li key={e.seatId} data-seat-id={e.seatId} data-votes={e.votes}>
              <b>{e.name}</b>: {e.text}
              {sentence.stage !== "writing" ? <span className="rr-gm-sentence-votes"> · {e.votes} {e.votes === 1 ? "vote" : "votes"}</span> : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="rr-hint">No endings yet.</p>
      )}
    </section>
  );
}

const ROUND_CHIP: Partial<Record<RoundKind, string>> = {
  wyr: "WYR",
  scenario: "🌀 Scenario",
  most_likely: "👉 Most Likely",
  who_wrote_that: "✍️ Who Wrote",
  survey_says: "📊 Survey",
  read_the_room: "🎯 Read Room",
  spot_the_minority: "🔍 Minority",
  open_wall: "Quiplash Wall",
  caption_this: "Caption This",
  fake_caption: "Fake Caption",
  freeze_frame: "Freeze Frame",
  finish_sentence: "✍️ Finish",
  family_feud: "🔔 Feud",
  personal_jeopardy: "💎 Jeopardy",
};

/** `1. WYR`, `2. ✍️ Finish`, `3. 🔔 Feud`: one chip per round of the act's running order. */
export function roundChipLabel(r: RoundOutline): string {
  return `${r.index + 1}. ${ROUND_CHIP[r.kind] ?? r.title}`;
}

/** DER-79: Act 4's running order as one-tap chips; tapping one opens that round now. */
/** Scroll the current round's chip into view in the strip, only when it is out of view (the GM can browse). */
function keepInView(el: HTMLElement | null) {
  const strip = el?.parentElement;
  if (!el || !strip) return;
  const [c, s] = [el.getBoundingClientRect(), strip.getBoundingClientRect()];
  if (c.left < s.left || c.right > s.right) el.scrollIntoView?.({ block: "nearest", inline: "center" });
}

/**
 * Act 4's "Jump to round" strip: one scrolling row of numbered chips (15+ rounds stay one row), the current round
 * pressed in and kept in view, and Personal Jeopardy pinned at the end so the finale is always one tap.
 */
export function RoundJumper({ show, rounds, sendShow }: { show: ShowStateSnapshot; rounds: RoundOutline[]; sendShow: GmShowSend }) {
  const current = "roundIndex" in show && show.step !== "intro" ? show.roundIndex : null;
  const chip = (r: RoundOutline) => {
    const here = r.index === current;
    return (
      <button
        key={r.index}
        ref={here ? keepInView : undefined}
        type="button"
        className={`rr-gm-jump${here ? " is-current" : ""}`}
        aria-current={here ? "step" : undefined}
        disabled={here}
        title={r.title}
        data-jump-round={r.index}
        data-kind={r.kind}
        onClick={() => sendShow({ type: "show-jump-round", roundIndex: r.index, expectVersion: show.version })}
      >
        {roundChipLabel(r)}
      </button>
    );
  };
  const pinned = rounds.filter((r) => r.kind === "personal_jeopardy");
  const strip = rounds.filter((r) => r.kind !== "personal_jeopardy");
  return (
    <nav className="rr-gm-round-jumper" aria-label="Jump to round" data-testid="gm-round-jumper">
      <div className="rr-gm-round-strip" data-testid="gm-round-strip">
        {strip.map((r, i) => {
          // DER-110: Act 4 plays in phases; each phase's name heads its first round.
          const opens = phaseOpensAt(strip, i);
          return opens ? (
            <Fragment key={r.index}>
              <span className="rr-gm-round-phase" data-round-phase={opens}>
                {HOT_SEAT_PHASE_TITLES[opens]}
              </span>
              {chip(r)}
            </Fragment>
          ) : (
            chip(r)
          );
        })}
      </div>
      {pinned.length > 0 ? (
        <div className="rr-gm-round-pinned" data-testid="gm-round-pinned">
          {pinned.map(chip)}
        </div>
      ) : null}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// DER-76 Family Feud host panel
// ---------------------------------------------------------------------------

const FEUD_TEAM_NAME: Record<FeudTeam, string> = { gold: "Gold", coral: "Coral" };

/** The open Family Feud board on this show step, if any (open or resolved). */
export function feudOf(show: ShowStateSnapshot): FeudBoardView | null {
  return show.phase === "act3_hot_seat" && "feud" in show && show.feud ? show.feud : null;
}

export interface FeudHostButton {
  id: string;
  label: string;
  variant: ArcadeVariant;
  msg: ShowGmClientMessage;
  disabled: boolean;
  /** Why a disabled control is off (its tooltip). */
  hint?: string;
}

/** The server shuffles teams only at the Face-off (no bank has an owner yet). */
export const FEUD_SHUFFLE_HINT = "Available during Face-off";

/** The board controls for this exact board state; each echoes `expectVersion` so a double tap acts once. */
export function feudHostButtons(show: ShowStateSnapshot, feud: FeudBoardView): FeudHostButton[] {
  const expectVersion = show.version;
  const live = feud.stage === "playing" || feud.stage === "steal";
  const stealing = feud.stage === "steal";
  return [
    {
      id: "strike",
      label: stealing ? "✕ STEAL MISSED" : `✕ STRIKE (${feud.strikes}/3)`,
      variant: "coral",
      msg: { type: "show-feud-strike", expectVersion },
      disabled: !live,
    },
    ...(["gold", "coral"] as const).map((team) => ({
      id: `control-${team}`,
      label: `${feud.controlTeam === team ? "▶ " : ""}${FEUD_TEAM_NAME[team]} control`,
      variant: (team === "gold" ? "sunbeam" : "tangerine") as ArcadeVariant,
      msg: { type: "show-feud-set-control", team, expectVersion } as ShowGmClientMessage,
      disabled: !(feud.stage === "faceoff" || feud.stage === "playing") || feud.controlTeam === team,
    })),
    { id: "reopen", label: "🔔 Re-open buzzer", variant: "sky", msg: { type: "show-feud-reopen-buzz", expectVersion }, disabled: feud.stage === "resolved" || feud.stage === "faceoff" },
    {
      id: "reveal-all",
      label: "📋 Reveal remaining",
      variant: "mint",
      msg: { type: "show-feud-reveal-all", expectVersion },
      disabled: feud.stage !== "resolved" || feud.tiles.every((t) => t.revealed),
    },
    {
      id: "shuffle",
      label: "🔀 Shuffle teams",
      variant: "neutral",
      msg: { type: "show-feud-shuffle-teams", expectVersion },
      disabled: feud.stage !== "faceoff" || feud.roundBank > 0,
      hint: feud.stage !== "faceoff" || feud.roundBank > 0 ? FEUD_SHUFFLE_HINT : undefined,
    },
  ];
}

/** One line on what the host should do right now. */
export function feudHostLine(feud: FeudBoardView, nameOf: (seatId: string) => string): string {
  const team = (t: FeudTeam | undefined) => (t ? `Team ${FEUD_TEAM_NAME[t]}` : "no team");
  switch (feud.stage) {
    case "faceoff":
      return "Faceoff! Read the question out loud. First phone to buzz wins control (or tap a team).";
    case "playing":
      return `${feud.buzzedSeatId ? `${nameOf(feud.buzzedSeatId)} buzzed. ` : ""}${team(feud.controlTeam)} is guessing: tap the tile they name, or STRIKE.`;
    case "steal":
      return `Steal! ${team(feud.controlTeam === "gold" ? "coral" : "gold")} gets one guess: tap it if it's on the board, else STEAL MISSED.`;
    case "resolved": {
      // Each team's own share (a control tap splits the pot, it never moves it).
      const shares = feudShares(feud);
      const w = feud.winnerTeam;
      if (!w || shares[w] <= 0) return "Nobody banked it. Reveal the rest, then NEXT.";
      const o = w === "gold" ? "coral" : "gold";
      return `${team(w)} banks ${shares[w]}!${shares[o] > 0 ? ` ${team(o)} banks ${shares[o]}.` : ""} Reveal the rest, then NEXT.`;
    }
  }
}

/** The game-show host's console: the full answer key as flip buttons plus every board control. */
export function FeudHostPanel({
  show,
  feud,
  cues,
  room,
  sendShow,
  locked = false,
}: {
  show: ShowStateSnapshot;
  feud: FeudBoardView;
  cues: HostCues | null;
  room: LobbySnapshot;
  /** The producer passes its pace gate here, so a double tap judges once (Strike never turns into Steal missed). */
  sendShow: GmShowSend;
  /** The gate is holding: every board button wears the locked look. */
  locked?: boolean;
}) {
  const key = cues?.feudBoard;
  const nameOf = (seatId: string) => room.players.find((p) => p.memberId === seatId)?.name ?? "Someone";
  const canFlip = feud.stage !== "faceoff";
  return (
    <section className="rr-gm-feud" aria-label="Family Feud host" data-testid="gm-feud" data-stage={feud.stage}>
      <p className="rr-gm-feud-title">
        <strong>🎤 Family Feud · you're the host</strong>
        <span>
          Bank {feud.roundBank} · Strikes {feud.strikes}/3 · Gold {feud.teamScores.gold} · Coral {feud.teamScores.coral}
        </span>
      </p>
      <p className="rr-gm-feud-line" data-testid="gm-feud-line">
        {feudHostLine(feud, nameOf)}
      </p>
      {feud.authorName ? <p className="rr-hint">Pitched by {feud.authorName}: their buzzer is locked.</p> : null}
      {feud.stage === "faceoff" ? <RepSwap show={show} reps={feud} prefix="gm-feud" nameOf={nameOf} sendShow={sendShow} locked={locked} /> : null}
      <ol className="rr-gm-feud-tiles" role="group" aria-label="Flip an answer on the TV" data-testid="gm-feud-tiles">
        {(key?.answers ?? []).map((a, i) => {
          const flipped = key?.flipped.includes(i) ?? false;
          return (
            <li key={i}>
              <button
                type="button"
                className={`rr-gm-feud-tile${flipped ? " is-flipped" : ""}`}
                data-tile={i}
                disabled={flipped || !canFlip}
                data-pace-locked={locked || undefined}
                aria-label={`Flip #${i + 1}: ${a.label} (${a.points})`}
                onClick={(e) => sendShow({ type: "show-feud-reveal", tile: i, expectVersion: show.version }, e.timeStamp)}
              >
                <b>{i + 1}</b>
                <span>{a.label}</span>
                <em>{a.points}</em>
              </button>
            </li>
          );
        })}
      </ol>
      {!key ? <p className="rr-hint">Syncing the answer key…</p> : null}
      <div className="rr-gm-feud-actions" role="group" aria-label="Board controls">
        {feudHostButtons(show, feud).map((b) => (
          <ArcadeButton key={b.id} size="md" variant={b.variant} disabled={b.disabled} title={b.hint} data-feud-action={b.id} data-pace-locked={locked || undefined} onClick={(e) => sendShow(b.msg, e.timeStamp)}>
            {b.label}
          </ArcadeButton>
        ))}
      </div>
      <p className="rr-hint">
        Teams: Gold {feud.teams.gold.length} · Coral {feud.teams.coral.length}. NEXT ends the board (the team in control keeps its bank).
        {feud.stage !== "faceoff" ? ` Shuffle teams: ${FEUD_SHUFFLE_HINT.toLowerCase()}.` : null}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// DER-77 Face-Off reps and the Personal Jeopardy host panel
// ---------------------------------------------------------------------------

/** The two Face-Off reps a Feud board or a Jeopardy clue names (only they may buzz). */
export interface FaceoffRepsView {
  faceoffGoldSeatId?: string;
  faceoffCoralSeatId?: string;
}

const repSeat = (reps: FaceoffRepsView, team: FeudTeam) => (team === "gold" ? reps.faceoffGoldSeatId : reps.faceoffCoralSeatId);

/** "🔄 Swap Rep": `team`'s buzzer passes to its next eligible teammate (echoes `expectVersion`). */
export const swapRepMessage = (show: ShowStateSnapshot, team: FeudTeam): ShowGmClientMessage => ({
  type: "show-feud-swap-rep",
  team,
  expectVersion: show.version,
});

/** Who holds each team's buzzer, with a 🔄 Swap Rep button per team (a team with nobody eligible can't swap). */
export function RepSwap({
  show,
  reps,
  prefix,
  nameOf,
  sendShow,
  locked = false,
  disabled = false,
}: {
  show: ShowStateSnapshot;
  reps: FaceoffRepsView;
  /** `gm-feud` or `gm-jeopardy`: the buttons are `${prefix}-swap-gold` / `${prefix}-swap-coral`. */
  prefix: string;
  nameOf: (seatId: string) => string;
  sendShow: GmShowSend;
  /** The pace gate is holding (shown on the swap buttons). */
  locked?: boolean;
  /** The remote is offline (the host bar before its socket syncs). */
  disabled?: boolean;
}) {
  return (
    <div className="rr-gm-reps" role="group" aria-label="Face-Off reps" data-testid={`${prefix}-reps`}>
      {(["gold", "coral"] as const).map((team) => {
        const seat = repSeat(reps, team);
        return (
          <div key={team} className={`rr-gm-rep is-${team}`} data-team={team} data-rep={seat}>
            <span>
              📣 {FEUD_TEAM_NAME[team]}: <b>{seat ? nameOf(seat) : "nobody eligible"}</b>
            </span>
            <ArcadeButton size="sm" variant="neutral" data-testid={`${prefix}-swap-${team}`} data-pace-locked={locked || undefined} disabled={!seat || disabled} onClick={(e) => sendShow(swapRepMessage(show, team), e.timeStamp)}>
              🔄 Swap Rep
            </ArcadeButton>
          </div>
        );
      })}
    </div>
  );
}

/** The open Personal Jeopardy board on this show step, if any (open, or revealed as `done`). */
export function jeopardyOf(show: ShowStateSnapshot): JeopardyPublicState | null {
  return show.phase === "act3_hot_seat" && "jeopardy" in show && show.jeopardy ? show.jeopardy : null;
}

export interface JeopardyHostButton {
  /** The control's `data-testid`. */
  testId: string;
  label: string;
  variant: ArcadeVariant;
  msg: ShowGmClientMessage;
}

/** The clue / judge controls for this exact board state; each echoes `expectVersion` so a double tap acts once. */
export function jeopardyHostButtons(show: ShowStateSnapshot, jeopardy: JeopardyPublicState): JeopardyHostButton[] {
  const expectVersion = show.version;
  const value = jeopardy.active?.value ?? 0;
  const skip: JeopardyHostButton = { testId: "gm-jeopardy-skip", label: "⏭️ Reveal & Skip", variant: "neutral", msg: { type: "show-jeopardy-skip", expectVersion } };
  switch (jeopardy.phase) {
    case "board":
      return [{ testId: "gm-jeopardy-end", label: "🏁 End Jeopardy", variant: "coral", msg: { type: "show-next", expectVersion } }];
    case "clue":
      return [skip];
    case "answering":
      return [
        { testId: "gm-jeopardy-correct", label: `✅ Correct (+${value})`, variant: "mint", msg: { type: "show-jeopardy-judge", correct: true, expectVersion } },
        { testId: "gm-jeopardy-wrong", label: "❌ Wrong", variant: "coral", msg: { type: "show-jeopardy-judge", correct: false, expectVersion } },
        skip,
      ];
    case "rebound":
      return [
        { testId: "gm-jeopardy-correct", label: "✅ Rebound Correct", variant: "mint", msg: { type: "show-jeopardy-judge", correct: true, expectVersion } },
        { testId: "gm-jeopardy-wrong", label: "❌ No One Got It", variant: "coral", msg: { type: "show-jeopardy-judge", correct: false, expectVersion } },
      ];
    case "revealed":
      return [
        { testId: "gm-jeopardy-back", label: jeopardy.cluesLeft > 0 ? "Back to Board" : "Back to Board · final scores", variant: "sky", msg: { type: "show-jeopardy-back", expectVersion } },
        { testId: "gm-jeopardy-finish", label: "🏁 Finish Act 4", variant: "coral", msg: { type: "show-next", expectVersion } },
      ];
    case "done":
      return [];
  }
}

/** One line on what the host should do right now. */
export function jeopardyHostLine(jeopardy: JeopardyPublicState, nameOf: (seatId: string) => string): string {
  const team = (t: FeudTeam | undefined) => (t ? `Team ${FEUD_TEAM_NAME[t]}` : "nobody");
  const who = jeopardy.buzzedSeatId ? nameOf(jeopardy.buzzedSeatId) : team(jeopardy.buzzedTeam);
  switch (jeopardy.phase) {
    case "board":
      return jeopardy.pickingSeatId
        ? `${nameOf(jeopardy.pickingSeatId)} is picking for ${team(jeopardy.pickingTeam)}. Tap a square to override.`
        : `${team(jeopardy.pickingTeam)}'s pick: tap the square they call out.`;
    case "clue":
      return "Read the clue out loud. The two reps race to buzz.";
    case "answering":
      return `${who} buzzed for ${team(jeopardy.buzzedTeam)}. Right or wrong?`;
    case "rebound":
      return `Rebound! ${who} answers for ${team(jeopardy.buzzedTeam)}. Right, or nobody got it?`;
    case "revealed": {
      const r = jeopardy.lastResult;
      const line = r?.winnerTeam ? `${team(r.winnerTeam)} +${r.value}.` : "Nobody got it.";
      return `${line} Back to the board${jeopardy.cluesLeft > 0 ? "" : " for the final scores"}, or finish the act.`;
    }
    case "done":
      return "That's the board! NEXT moves on.";
  }
}

/** The host's Jeopardy console: the answer key as a pick grid, then the open clue with its secret answer and controls. */
export function JeopardyHostPanel({
  show,
  jeopardy,
  cues,
  room,
  sendShow,
  locked = false,
}: {
  show: ShowStateSnapshot;
  jeopardy: JeopardyPublicState;
  cues: HostCues | null;
  room: LobbySnapshot;
  /** Gated like the Feud panel, so a double tap on Wrong never judges the rebound too. */
  sendShow: GmShowSend;
  locked?: boolean;
}) {
  const key: JeopardyHostBoard | undefined = cues?.jeopardyBoard;
  const nameOf = (seatId: string) => room.players.find((p) => p.memberId === seatId)?.name ?? "Someone";
  const active = jeopardy.active;
  const secret = active ? key?.categories[active.category]?.clues[active.row] : undefined;
  const open = jeopardy.phase === "clue" || jeopardy.phase === "answering" || jeopardy.phase === "rebound" || jeopardy.phase === "revealed";
  const rows = Math.max(1, ...jeopardy.categories.map((c) => c.clues.length));
  return (
    <section className="rr-gm-feud rr-gm-jp" aria-label="Personal Jeopardy host" data-testid="gm-jeopardy-panel" data-phase={jeopardy.phase}>
      <p className="rr-gm-feud-title">
        <strong>🎤 Personal Jeopardy · you're the host</strong>
        <span>
          Gold {jeopardy.teamScores.gold} · Coral {jeopardy.teamScores.coral} · {jeopardy.cluesLeft} left
        </span>
      </p>
      <p className="rr-gm-feud-line" data-testid="gm-jeopardy-line">
        {jeopardyHostLine(jeopardy, nameOf)}
      </p>
      {jeopardy.phase === "board" ? (
        <div className="rr-gm-jp-board" role="group" aria-label="Open a square" style={{ "--gm-jp-cols": jeopardy.categories.length, "--gm-jp-rows": rows } as CSSProperties}>
          {jeopardy.categories.map((cat, ci) => (
            <Fragment key={`${ci}:${cat.title}`}>
              <p className="rr-gm-jp-cat">{cat.title}</p>
              {cat.clues.map((sq, row) => {
                const about = key?.categories[ci]?.clues[row]?.subjectName;
                return (
                  <button
                    key={row}
                    type="button"
                    className={`rr-gm-jp-square${sq.solved ? " is-solved" : ""}`}
                    data-testid="gm-jeopardy-square"
                    data-category={ci}
                    data-row={row}
                    data-value={sq.value}
                    disabled={sq.solved}
                    data-pace-locked={locked || undefined}
                    aria-label={`${cat.title} for ${sq.value}${sq.solved ? " (done)" : ""}`}
                    onClick={(e) => sendShow({ type: "show-jeopardy-pick", category: ci, row, expectVersion: show.version }, e.timeStamp)}
                  >
                    <b>{sq.solved ? (sq.winnerTeam ? FEUD_TEAM_NAME[sq.winnerTeam] : "—") : sq.value}</b>
                    {about && !sq.solved ? <small>{about}</small> : null}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
      ) : null}
      {open && active ? (
        <div className="rr-gm-jp-clue" data-testid="gm-jeopardy-clue">
          <p className="rr-gm-jp-clue-head">
            <span>{active.categoryTitle}</span>
            <b>{active.value}</b>
          </p>
          <p className="rr-gm-jp-clue-text">{active.clue}</p>
          <p className="rr-gm-jp-secret" data-testid="gm-jeopardy-answer">
            <span>Answer (only you see this)</span>
            <b>{secret?.answer ?? jeopardy.revealedAnswer ?? "Syncing the answer key…"}</b>
          </p>
          {jeopardy.nominatorName && <p>Nominated by {jeopardy.nominatorName}</p>}
          {secret?.subjectName ? (
            <p className="rr-hint" data-testid="gm-jeopardy-subject">
              About {secret.subjectName}: their phone sits this one out.
            </p>
          ) : null}
        </div>
      ) : null}
      {jeopardy.phase === "clue" ? <RepSwap show={show} reps={jeopardy} prefix="gm-jeopardy" nameOf={nameOf} sendShow={sendShow} locked={locked} /> : null}
      {jeopardy.phase !== "done" ? (
        <div className="rr-gm-feud-actions" role="group" aria-label="Jeopardy controls">
          {jeopardyHostButtons(show, jeopardy).map((b) => (
            <ArcadeButton key={b.testId} size="md" variant={b.variant} data-testid={b.testId} data-pace-locked={locked || undefined} onClick={(e) => sendShow(b.msg, e.timeStamp)}>
              {b.label}
            </ArcadeButton>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The Live Show Producer deck: status strip, pacing buttons, the host-only cue card, Goal Bingo controls and
 * the act jumper. `Back to Lobby` (and the Lobby chip mid-show) need a second tap within a few seconds,
 * because a reset ends the run for everyone.
 */
export function ShowProducer({
  show,
  cues,
  room,
  sendShow,
  sendRoom,
}: {
  show: ShowStateSnapshot;
  cues: HostCues | null;
  room: LobbySnapshot;
  sendShow: GmShowSend;
  /** Room-level GM commands (D-29: Resume on the reveal countdown also lifts the room pause). */
  sendRoom?: (msg: GmClientMessage) => boolean;
}) {
  const [resetArmed, setResetArmed] = useState(false);
  useEffect(() => {
    if (!resetArmed) return;
    const t = setTimeout(() => setResetArmed(false), RESET_ARM_MS);
    return () => clearTimeout(t);
  }, [resetArmed]);
  // A new step disarms a pending reset: the host was looking at something else when they armed it.
  useEffect(() => {
    setResetArmed(false);
  }, [show.version]);

  const inLobby = show.phase === "lobby";
  const feud = feudOf(show);
  const jeopardy = jeopardyOf(show);
  const sentence = sentenceOf(show);
  const rounds = show.phase === "act3_hot_seat" ? (cues?.rounds ?? []) : [];
  const timer = timerControls(show);
  const advance = advanceControls(show, room.paused);
  const auto = autoAdvanceToggle(show);
  const buttons = paceButtons(show);
  const primary = buttons.filter((b) => b.primary);
  const secondary = buttons.filter((b) => !b.primary);
  const { gate: paceGate, locked: paceLocked } = usePaceGate(show.version);
  const pace = (b: PaceButton, e: MouseEvent<HTMLButtonElement>) => paceGate.tap({ version: show.version, tappedAt: e.timeStamp, send: () => sendShow(b.msg) });
  // Feud and Jeopardy judging goes through the same gate. Once a judgement moves the show, the button in
  // the same spot means something else (Strike → Steal missed, Wrong → judging the rebound), so `expectVersion`
  // alone can't stop the second tap of a double tap.
  const judge = gatedJudge(paceGate, show.version, sendShow);
  const reset = () => {
    if (!resetArmed) {
      setResetArmed(true);
      return;
    }
    setResetArmed(false);
    sendShow({ type: "show-reset-lobby" });
  };

  return (
    <section
      className="rr-gm-producer"
      aria-label="Live Show Producer"
      data-testid="gm-producer"
      data-show-phase={show.phase}
      data-show-step={show.step}
      data-show-version={show.version}
    >
      <StatusStrip show={show} cues={cues} room={room} />
      <CrewWaiting show={show} sendShow={sendShow} />

      <div className="rr-gm-pace" role="group" aria-label="Pacing">
        {timer && show.roundTimer && (
          <div className="rr-gm-timer" role="group" aria-label="Round timer" data-testid="gm-timer">
            <RoundTimerPill timer={show.roundTimer} variant="gm" />
            <ArcadeButton
              size="sm"
              variant={timer.paused ? "mint" : "neutral"}
              data-testid="gm-timer-pause"
              aria-pressed={timer.paused}
              onClick={() => sendShow(timer.pause)}
            >
              {timer.paused ? "▶ Resume" : "⏸ Pause"}
            </ArcadeButton>
            <ArcadeButton size="sm" variant="sky" data-testid="gm-timer-extend" onClick={() => sendShow(timer.extend)}>
              +15s
            </ArcadeButton>
          </div>
        )}
        {advance && show.advanceTimer && (
          <div className="rr-gm-timer rr-gm-advance" role="group" aria-label="Auto-advance countdown" data-testid="gm-advance">
            <AdvanceCountdown timer={show.advanceTimer} />
            <ArcadeButton
              size="sm"
              variant={advance.paused ? "mint" : "neutral"}
              data-testid="gm-advance-pause"
              aria-pressed={advance.paused}
              onClick={() => tapAdvancePause(advance, sendShow, sendRoom)}
            >
              {advance.paused ? "▶ Resume" : "⏸ Pause"}
            </ArcadeButton>
          </div>
        )}
        {primary.map((b) => (
          <ArcadeButton
            key={b.id}
            size="xl"
            variant={b.variant}
            fullWidth
            className="rr-gm-pace-primary"
            data-pace={b.id}
            data-pace-locked={paceLocked || undefined}
           
            onClick={(e) => pace(b, e)}
          >
            {b.label}
          </ArcadeButton>
        ))}
        {(secondary.length > 0 || !inLobby) && (
          <div className="rr-gm-pace-row">
            {secondary.map((b) => (
              <ArcadeButton key={b.id} size="sm" variant={b.variant} data-pace={b.id} data-pace-locked={paceLocked || undefined} onClick={(e) => pace(b, e)}>
                {b.label}
              </ArcadeButton>
            ))}
            {!inLobby && (
              <ArcadeButton
                size="sm"
                variant={auto.enabled ? "mint" : "neutral"}
                role="switch"
                aria-checked={auto.enabled}
                data-testid="gm-auto-advance"
                data-enabled={String(auto.enabled)}
                title="After each reveal, move on by itself after a few seconds"
                onClick={() => sendShow(auto.msg)}
              >
                {auto.enabled ? "Auto-advance: On" : "Auto-advance: Off"}
              </ArcadeButton>
            )}
            {!inLobby && (
              <ArcadeButton size="sm" variant={resetArmed ? "coral" : "neutral"} data-pace="reset" aria-live="polite" onClick={reset}>
                {resetArmed ? "Tap again to reset the show" : "Back to Lobby"}
              </ArcadeButton>
            )}
          </div>
        )}
      </div>

      {show.phase === "act5_wrapped_bingo" && show.step === "bingo_spotlight" && <BingoControls show={show} cues={cues} sendShow={sendShow} />}
      {feud && <FeudHostPanel show={show} feud={feud} cues={cues} room={room} sendShow={judge} locked={paceLocked} />}
      {jeopardy && <JeopardyHostPanel show={show} jeopardy={jeopardy} cues={cues} room={room} sendShow={judge} locked={paceLocked} />}
      {sentence && <SentenceHostPanel sentence={sentence} cues={cues} title={"prompt" in show && show.prompt.kind !== "finish_sentence" ? ROUND_CHIP[show.prompt.kind] : undefined} />}
      {show.phase === "act5_wrapped_bingo" && "bingoCards" in show && show.bingoCards === 0 && (
        <p className="rr-gm-bingo-skipped" role="note" data-testid="gm-bingo-skipped">
          No goal cards uploaded. Goal Bingo will be skipped. Cards added in GM Studio's 2026 Bingo tab count from the next show.
        </p>
      )}

      {!inLobby && <HostCueCard show={show} cues={cues} room={room} />}

      {rounds.length > 0 && <RoundJumper show={show} rounds={rounds} sendShow={sendShow} />}

      <nav className="rr-gm-jumper" aria-label="Jump to act">
        {JUMP_CHIPS.map((c) => {
          const current = c.phase === show.phase;
          const armedLobby = c.phase === "lobby" && resetArmed;
          return (
            <button
              key={c.phase}
              type="button"
              className={`rr-gm-jump${current ? " is-current" : ""}${armedLobby ? " is-armed" : ""}`}
              aria-current={current ? "step" : undefined}
              disabled={current}
              title={current ? liveTitle(show) : phaseTitle(c.phase)}
              data-jump={c.phase}
              onClick={() => (c.phase === "lobby" ? reset() : sendShow({ type: "show-jump-act", phase: c.phase }))}
            >
              {armedLobby ? "Sure?" : c.label}
            </button>
          );
        })}
      </nav>
    </section>
  );
}

/** The Add Guest box: what is typed, and the add it last sent (the room version it was made against, and how many stale refusals the socket had seen before it). */
export interface GuestDraft {
  text: string;
  sent: { name: string; version: number; refusals: number } | null;
}

/**
 * What the Add Guest box shows, on the host phone's bar and (DER-180 review) the laptop's remote. The typed name stays until the server confirms the guest (a newer room with
 * that guest in it). A refusal that comes back first (the room moved on before the add landed) keeps it too,
 * and says so.
 */
export function guestDraftView(draft: GuestDraft, room: LobbySnapshot, refusals: number): { text: string; refused: boolean } {
  const sent = draft.sent;
  if (!sent) return { text: draft.text, refused: false };
  if (room.roomVersion > sent.version && room.players.some((p) => p.isGuest && p.name === sent.name)) return { text: "", refused: false };
  return { text: draft.text, refused: refusals > sent.refusals };
}

export default function GmRemote() {
  const [notice, setNotice] = useState<string | null>(null);
  const [guestDraft, setGuestDraft] = useState<GuestDraft>({ text: "", sent: null });
  const [refusals, setRefusals] = useState(0);
  const [lastPad, setLastPad] = useState<SoundboardClipId | null>(null);

  const onMessage = useCallback((msg: RoomServerMessage) => {
    // `stale_version` is the expected answer to a double tap: the first tap already moved the show.
    if (msg.type === "error" && msg.code !== "stale_version") setNotice(`😬 ${msg.message}`);
    // DER-180 review: a stale refusal tells the Add Guest box its name didn't land (it keeps the name).
    if (msg.type === "error" && msg.code === "stale_version") setRefusals((n) => n + 1);
  }, []);
  const { status, snapshot: room, error, send, hostCues, sendGmShow } = useGmChannel({ onMessage });
  const [hostSend] = useState(() => createHostSender(sendGmShow));
  const version = room?.showState.version ?? 0;
  const sendShow = useCallback(
    (msg: ShowGmClientMessage) => {
      const result = hostSend(msg, version);
      if (result === "offline") setNotice("📡 Reconnecting… tap again in a second");
      return result === "sent";
    },
    [hostSend, version],
  );

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    document.title = "Rewind Rumble — GM Remote";
  }, []);

  if (!room) {
    return (
      <main className="rr-gm-remote rr-page rr-narrow" data-testid="gm-remote">
        <h1 className="rr-h2">GM LIVE REMOTE</h1>
        <p className="rr-muted">{error ?? "Connecting to the live room…"}</p>
      </main>
    );
  }

  const liveShow = room.showState;
  const cues = cuesFor(liveShow, hostCues);
  const online = room.players.filter((p) => p.connected).length;
  const seats = room.rosterChoices.length + room.players.filter((p) => p.isGuest).length;
  const guests = room.players.filter((p) => p.isGuest);
  const seatOf = (id: string) => room.players.find((p) => p.memberId === id);

  // DER-180 review: the typed name stays until the server confirms the guest, so a refused add (the room moved on
  // first) never loses it.
  const guest = guestDraftView(guestDraft, room, refusals);
  const addGuest = () => {
    const name = guest.text.trim();
    if (!name) return;
    if (send({ type: "add-guest", name, expectVersion: room.roomVersion })) setGuestDraft({ text: guest.text, sent: { name, version: room.roomVersion, refusals } });
  };

  return (
    <main className="rr-gm-remote rr-page rr-wide" data-testid="gm-remote" data-socket={status}>
      <header className="rr-gm-top">
        <h1 className="rr-gm-title">GM LIVE REMOTE</h1>
        <span className="rr-gm-pill" data-testid="gm-phase">
          {liveTitle(liveShow)}
          {room.paused ? " · ⏸ paused" : ""}
        </span>
        <span className="rr-gm-pill" data-testid="gm-online">
          {online} / {seats} online
        </span>
        <span className={`rr-live-badge${status === "live" ? "" : " is-off"}`}>{status === "live" ? "● Live" : "○ Reconnecting"}</span>
        <div className="rr-gm-top-actions">
          <ArcadeButton size="sm" variant={room.tvMuted ? "neutral" : "mint"} aria-pressed={!room.tvMuted} onClick={() => send({ type: "set-tv-muted", muted: !room.tvMuted })}>
            {room.tvMuted ? "🔇 TV Sound MUTED" : "🔊 TV Sound ON"}
          </ArcadeButton>
          <ArcadeButton size="sm" variant="lavender" onClick={() => send({ type: "unstick-all" })}>
            🌀 Unstick All
          </ArcadeButton>
          <Link to="/gm/studio" className="rr-gm-studio-link">
            GM Studio →
          </Link>
        </div>
      </header>

      <ShowProducer show={liveShow} cues={cues} room={room} sendShow={sendShow} sendRoom={send} />

      <section className="rr-gm-hero" aria-label="Room controls">
        <ArcadeButton size="lg" variant={room.qrSnapped ? "sky" : "sunbeam"} onClick={() => send({ type: "set-qr-snapped", snapped: !room.qrSnapped, expectVersion: room.roomVersion })}>
          {room.qrSnapped ? "🌍 RELEASE 3D QR" : "📸 SNAP QR FLAT"}
        </ArcadeButton>
        <ArcadeButton size="lg" variant={room.paused ? "mint" : "neutral"} onClick={() => send({ type: "set-paused", paused: !room.paused })}>
          {room.paused ? "▶️ RESUME" : "⏸ PAUSE"}
        </ArcadeButton>
      </section>

      <div className="rr-gm-grid">
        <JoinCodePanel />
        <HostPairPanel />
        <GmDevicePairPanel />
        <section className="rr-gm-panel" aria-label="Soundboard">
          <h2 className="rr-h3">Comedy Soundboard</h2>
          <p className="rr-hint">Plays on the TV{room.tvMuted ? " (TV is muted right now)" : ""}.</p>
          <div className="rr-soundboard">
            {SOUND_PADS.map((p) => (
              <ArcadeButton
                key={p.clip}
                size="lg"
                variant={p.variant}
                selected={lastPad === p.clip}
                onClick={() => {
                  setLastPad(p.clip);
                  send({ type: "play-sfx", clip: p.clip });
                }}
              >
                {p.label}
              </ArcadeButton>
            ))}
          </div>
        </section>

        <section className="rr-gm-panel" aria-label="Live roster">
          <h2 className="rr-h3">Live Roster</h2>
          <ul className="rr-gm-roster" aria-label="Players">
            {room.rosterChoices.map((c) => {
              const seated = seatOf(c.memberId);
              return (
                <li key={c.memberId} className={`rr-gm-row ${c.connected ? "is-online" : "is-waiting"}`} data-member={c.memberId} data-online={String(c.connected)}>
                  <StickerAvatar name={c.name} imageUrl={c.avatar.selfieUrl} color={c.avatar.bodyColor} hat={c.avatar.hat} size={40} />
                  <span className="rr-gm-row-name">{c.name}</span>
                  <span className="rr-gm-status">{c.connected ? "● online" : "○ waiting"}</span>
                  {seated && (
                    <button type="button" className="rr-gm-kick" aria-label={`Kick ${c.name}`} onClick={() => send({ type: "kick-player", memberId: c.memberId, occupant: seated.occupant, expectVersion: room.roomVersion })}>
                      Kick
                    </button>
                  )}
                </li>
              );
            })}
            {guests.map((g) => (
              <li key={g.memberId} className={`rr-gm-row is-guest ${g.connected ? "is-online" : "is-waiting"}`} data-member={g.memberId} data-online={String(g.connected)}>
                <StickerAvatar name={g.name} color={g.avatar.bodyColor} hat={g.avatar.hat} size={40} />
                <span className="rr-gm-row-name">
                  {g.name} <em>(guest)</em>
                </span>
                <span className="rr-gm-status">{g.connected ? "● online" : "○ on TV only"}</span>
                <button type="button" className="rr-gm-kick" aria-label={`Kick ${g.name}`} onClick={() => send({ type: "kick-player", memberId: g.memberId, occupant: g.occupant, expectVersion: room.roomVersion })}>
                  Kick
                </button>
              </li>
            ))}
            {room.rosterChoices.length === 0 && guests.length === 0 && <li className="rr-hint">Nobody yet — add family in GM Studio or add a guest.</li>}
          </ul>
          <form
            className="rr-gm-add-guest"
            onSubmit={(e) => {
              e.preventDefault();
              addGuest();
            }}
          >
            <ArcadeInput label="Guest name" value={guest.text} maxLength={24} placeholder="e.g. Neighbor Dee" onChange={(e) => setGuestDraft({ text: e.target.value, sent: null })} />
            <ArcadeButton type="submit" size="md" variant="peach" disabled={!guest.text.trim()}>
              + Add Guest
            </ArcadeButton>
          </form>
          {guest.refused ? (
            <p className="rr-hint" role="status" data-testid="gm-guest-refused">
              The room changed before that guest was added: tap + Add Guest again.
            </p>
          ) : null}
        </section>
      </div>

      {notice && (
        <div className="rr-gm-notice" role="status">
          {notice}
        </div>
      )}
    </main>
  );
}
