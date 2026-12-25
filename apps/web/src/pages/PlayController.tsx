/**
 * `/play` — grandparent-first phone controller. Screen A: tap your face, then one giant DROP IN button
 * (or join as a guest; no passwords). Screen B comes in two styles, switched by the Simple / Full pill
 * (remembered on the phone):
 * - **Simple**: a big UP / DOWN / LEFT / RIGHT pad (hold to walk) and HONK!, TOMATO and JUMP!.
 * - **Full**: move ring (drag or tap arrows to hop), JUMP, hat swap and the HONK / POP / TOOT! chaos bar
 *   (hold TOOT! for a MEGA RIP).
 * During the show (D-18) the act's view takes the screen only while a round waits for this phone's answer;
 * once locked in, and through intros and reveals, a status banner (plus the act's optional cheer strip: Act 3's
 * reveal reactions, Act 5's Goal Bingo cheers) sits right above the same live controller, so nobody stares at a
 * "waiting…" screen. The finale (D-26) is a keepsake, not a question: its badge rides above the live controller
 * so the family can still walk their chibis up to the podium.
 * Talks to `/ws/room` as a player. DER-84: a phone paired from the laptop's `/gm` also gets the host bar
 * (`play/HostBar.tsx`, its own `/ws/host` socket), so the host can play and run the show on one screen.
 */
import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { LobbyEmoteKind, LobbyRosterChoice, LobbySnapshot, RoomServerMessage, ShowStateSnapshot, ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput, haptic, StickerAvatar, TOY_COLORS } from "@rewind-rumble/design-system";
import { Clapperboard, Lock, PartyPopper, Tv } from "lucide-react";
import { actTitle, hasRevealBar, isActShow, openRound, phoneHandoff, playViewFor, revealBarFor, revealLineFor, revealOf, showSteerKey, type ActShow, type PhoneHandoff } from "../acts/registry";
import {
  ARROW_HOP_MS,
  ARROW_VECTORS,
  CONTROLLER_MODE_KEY,
  tomatoLabel,
  cooldownLabel,
  cooldownRemaining,
  emoteForPress,
  HAT_CYCLE,
  HAT_LABELS,
  LONG_PRESS_MS,
  MOVE_INTERVAL_MS,
  nextHat,
  parseControllerMode,
  ringVector,
  type ArrowDir,
  type ControllerMode,
  type MoveVec,
} from "../lib/lobbyMath";
import { RoundTimerPill } from "../acts/roundTimer";
import { hasHowToPlay, PhoneHowToPlay } from "../acts/shared/howToPlay";
import { noteJeopardySubject } from "../acts/hotSeat/jeopardySubject";
import { dayOfYearToLabel } from "../acts/receipts/timelineDate";
import { noteMemeHand } from "../acts/receipts/photos";
import { noteSentenceMine } from "../acts/hotSeat/sentenceMine";
import { noteJoinedLate, noteSittingOut, useJoinedLate } from "../acts/hotSeat/sittingOut";
import { buzzRefusalNotice, sentenceRefusalNotice } from "../acts/hotSeat/model";
import type { PlayActProps } from "../acts/types";
import { deviceKey } from "../lib/roomCode";
import { guestJoinMessage, playPage, RATE_LIMITED_MESSAGE, rejoinMessage } from "../lib/roomConnector";
import { nextAccepted, STALE_LINK_MESSAGE, useRoomChannel, type AcceptedAnswer } from "../lib/roomSocket";
import { ChaosKeys, PadSteer, type ChaosKeyEvent } from "../lib/steering";
import { LiveBadge } from "../play/LiveBadge";
import { HostShell } from "../play/HostBar";
import "./PlayController.css";

interface Seat {
  memberId: string;
  name: string;
  isGuest: boolean;
}

interface GuestDraft {
  name: string;
  color: ToyColorId;
  hat: ToyHatId;
}

const SEAT_KEY = "rr-play-seat";
const COLOR_IDS = Object.keys(TOY_COLORS) as ToyColorId[];
const RING = 220;

function rememberedSeat(): string | null {
  try {
    return window.localStorage.getItem(SEAT_KEY);
  } catch {
    return null;
  }
}

function remember(memberId: string | null) {
  try {
    if (memberId) window.localStorage.setItem(SEAT_KEY, memberId);
    else window.localStorage.removeItem(SEAT_KEY);
  } catch {
    /* private mode */
  }
}

function storedMode(): ControllerMode {
  try {
    return parseControllerMode(window.localStorage.getItem(CONTROLLER_MODE_KEY));
  } catch {
    return parseControllerMode(null);
  }
}

function rememberMode(mode: ControllerMode) {
  try {
    window.localStorage.setItem(CONTROLLER_MODE_KEY, mode);
  } catch {
    /* private mode: the toggle still works for this visit */
  }
}

const MODES: { id: ControllerMode; label: string }[] = [
  { id: "simple", label: "Simple" },
  { id: "full", label: "Full" },
];

/**
 * The Simple / Full pill: one tap flips the whole controller, and the phone remembers it. A real radio
 * group: one tab stop (the checked option); Left/Right (and Up/Down, Home/End) move the choice.
 */
function ModeToggle({ mode, onChange }: { mode: ControllerMode; onChange: (mode: ControllerMode) => void }) {
  const group = useRef<HTMLDivElement>(null);
  const choose = (next: ControllerMode) => {
    if (next === mode) return;
    haptic(10);
    onChange(next);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = MODES.findIndex((o) => o.id === mode);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const target = e.key === "Home" ? MODES[0] : e.key === "End" ? MODES[MODES.length - 1] : step ? MODES[(at + step + MODES.length) % MODES.length] : undefined;
    if (!target) return;
    e.preventDefault();
    choose(target.id);
    group.current?.querySelector<HTMLButtonElement>(`[data-mode-option="${target.id}"]`)?.focus();
  };
  return (
    <div className="rr-mode-row">
      <span className="rr-mode-label" id="rr-mode-label">
        Buttons:
      </span>
      <div ref={group} className="rr-mode" role="radiogroup" aria-labelledby="rr-mode-label" data-testid="play-mode" data-mode={mode} onKeyDown={onKeyDown}>
        {MODES.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={mode === o.id}
            tabIndex={mode === o.id ? 0 : -1}
            data-mode-option={o.id}
            className={`rr-mode-option${mode === o.id ? " is-on" : ""}`}
            onClick={() => choose(o.id)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function useReleaseWhenAway(release: () => void, showKey: string) {
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") release();
    };
    window.addEventListener("blur", release);
    window.addEventListener("pagehide", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", release);
      window.removeEventListener("pagehide", release);
      document.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, [release]);
  useEffect(() => release, [release, showKey]);
}

/** A stable `move` sender over the (possibly re-created) room `send`, so steering state lives once per mount. */
function useMoveSender(send: PlayerSend) {
  const ref = useRef(send);
  ref.current = send;
  return useCallback((v: MoveVec) => void ref.current({ type: "move", x: v.x, y: v.y }), []);
}

/**
 * Which `/play` layout a show step gets: the act's full-screen answer view (`act`), or the live controller
 * (`live`) that keeps move / jump / emote. The finale's "answer" handoff is a keepsake badge with nothing to
 * answer, so it stays `live` with the badge above the pad (D-26: movement works during `finale_awards`).
 */
export function playScreen(show: ActShow | null, handoff: PhoneHandoff | null): "act" | "live" {
  if (!show || handoff?.mode !== "answer") return "live";
  return show.phase === "finale_awards" ? "live" : "act";
}

/** What this phone answered, in words: the choice label or the typed text. */
export function answerLabel(show: ShowStateSnapshot, accepted: AcceptedAnswer | null): string | null {
  const round = openRound(show) ?? revealOf(show);
  if (!accepted || !round || accepted.roundId !== round.prompt.roundId) return null;
  const a = accepted.answer;
  if (a.kind === "date") return dayOfYearToLabel(a.dayOfYear);
  if (a.kind === "choice") {
    // DER-79: a Finish the Sentence vote names a ballot entry, not a prompt choice.
    const ending = "sentence" in show ? show.sentence?.entries.find((e) => e.id === a.choiceId)?.text : undefined;
    if (ending) return "“" + ending + "”";
    return round.prompt.choices.find((c) => c.id === a.choiceId)?.label ?? null;
  }
  return `“${a.text}”`;
}

export function quietStaleError(code: string, show: ShowStateSnapshot | null | undefined, missionVisit?: number): boolean {
  const onScreen = show?.phase === "act4_save_2026" && show.step === "stage1_switchboard" ? (show.coopState.missionVisit ?? 0) : 0;
  if (typeof missionVisit === "number") return code === "stale_round" || missionVisit !== onScreen;
  return code === "stale_round" && onScreen > 0;
}

/**
 * The status banner that sits right above the Chaos Controller during an act (D-18): locked in (one compact
 * row with a "Change" pill while the round is open, so the whole controller still fits a phone screen), the
 * act's intro, a reveal (with this seat's points), or a step with nothing to answer.
 */
export function ShowBanner({
  show,
  handoff,
  seatId,
  accepted,
  compact = false,
  onChange,
}: {
  show: ActShow;
  handoff: Extract<PhoneHandoff, { mode: "chaos" }>;
  seatId: string;
  accepted: AcceptedAnswer | null;
  /** One short line, for a cheer step (a reveal, Goal Bingo) that shares the screen with the act's RevealBar. */
  compact?: boolean;
  onChange: () => void;
}) {
  const reveal = revealOf(show);
  const pts = reveal?.revealData.points[seatId] ?? 0;
  // The act's own line about this seat ("It was Aunt Maya!", "You're in the Hot Seat!") beats the generic one.
  const line = handoff.reason === "reveal" ? revealLineFor(show, seatId) : null;
  const pick = answerLabel(show, accepted);
  const locked = handoff.reason === "locked";
  const late = handoff.reason === "late";
  // Goal Bingo: the status line names whose card is up, so the cheer bar below needs no header of its own.
  const cheer = show.step === "bingo_spotlight" ? `Cheer for ${show.bingoSpotlight.memberName}!` : null;
  const title =
    line ??
    (locked
      ? "Locked in"
      : late
        ? "You're in from the next round"
        : handoff.reason === "intro"
        ? "Get ready! Mess around on TV"
        : handoff.reason === "reveal" && pts > 0
          ? `+${pts.toLocaleString()} points! Mess around on TV`
          : handoff.reason === "reveal"
            ? "Answer's on the TV! Mess around meanwhile"
            : (cheer ?? "Eyes on the TV! Mess around meanwhile"));
  const short = line ?? (pts > 0 ? `+${pts.toLocaleString()} points!` : handoff.reason === "reveal" ? "Answer's on the TV!" : (cheer ?? "Eyes on the TV!"));
  const detail = locked ? (pick ? `Pick: ${pick}` : "Mess around on TV") : late ? "Mess around on TV meanwhile" : pick ? `Your pick: ${pick}` : actTitle(show);
  const Icon = locked ? Lock : handoff.reason === "intro" ? Clapperboard : (handoff.reason === "reveal" && pts > 0) || cheer ? PartyPopper : Tv;
  return (
    <section className={`rr-show-banner is-${handoff.reason}${pts > 0 ? " is-scored" : ""}${compact ? " is-compact" : ""}${cheer ? " is-cheer" : ""}${line ? " has-line" : ""}`} data-testid="play-show-banner" data-reason={handoff.reason} role="status">
      <Icon aria-hidden className="rr-show-banner-icon" size={locked ? 26 : 30} strokeWidth={2.5} />
      <p className="rr-show-banner-text">
        <strong>{compact ? short : title}</strong>
        {!compact && <span>{detail}</span>}
      </p>
      {handoff.canChange && (
        <button type="button" className="rr-show-banner-change" data-testid="play-change-answer" aria-label="Change answer" onClick={onChange}>
          Change
        </button>
      )}
    </section>
  );
}

/**
 * What the live screen stacks above the Chaos Controller during an act (D-18): the status banner, the
 * countdown while locked in, and the act's cheer strip on the step it cheers for.
 */
export function PlayShowStatus({
  show,
  handoff,
  room,
  seatId,
  simple,
  accepted,
  sendShow,
  onChange,
}: {
  show: ActShow;
  handoff: Extract<PhoneHandoff, { mode: "chaos" }>;
  /** `null` until the first room snapshot lands: the banner still shows, the cheer strip waits. */
  room: LobbySnapshot | null;
  seatId: string;
  simple: boolean;
  accepted: AcceptedAnswer | null;
  sendShow: PlayActProps["sendShow"];
  onChange: () => void;
}) {
  const revealBar = room && revealBarFor(show, { snapshot: room, seatId, simpleMode: simple, acceptedRoundId: accepted?.roundId ?? null, sendShow });
  // DER-78: every act intro is a How to Play card on the phone too, until the host starts the act.
  if (handoff.reason === "intro" && hasHowToPlay(show.phase)) return <PhoneHowToPlay phase={show.phase} survey={show.phase === "act2_freeze_frame" && show.surveyMode} />;
  return (
    <>
      {/* Simple Mode has no spare height for the RevealBar: the status tightens while it is up. */}
      {/* Act 5's guess reveal card is not a cheer strip: the banner keeps this seat's full pick line. */}
      <ShowBanner show={show} handoff={handoff} seatId={seatId} accepted={accepted} compact={simple && !!revealBar && show.step !== "goal_guess_reveal"} onChange={onChange} />
      {show.roundTimer && handoff.reason === "locked" && <RoundTimerPill timer={show.roundTimer} variant="play" />}
      {revealBar}
    </>
  );
}

/** DER-84: `/play`, plus the host bar when this phone is the paired host remote. */
export default function PlayPage() {
  return (
    <HostShell>
      <PlayController />
    </HostShell>
  );
}

function PlayController() {
  const [seat, setSeat] = useState<Seat | null>(null);
  const [picked, setPicked] = useState<string | null>(() => (typeof window === "undefined" ? null : rememberedSeat()));
  const [joining, setJoining] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lateRoundId = useJoinedLate(seat?.memberId);
  const [hat, setHat] = useState<ToyHatId>("none");
  const [cooldowns, setCooldowns] = useState<Partial<Record<LobbyEmoteKind, number>>>({});
  const [now, setNow] = useState(() => Date.now());
  const [guestOpen, setGuestOpen] = useState(false);
  const [guest, setGuest] = useState<GuestDraft>({ name: "", color: "sky", hat: "party" });
  const [mode, setModeState] = useState<ControllerMode>(() => (typeof window === "undefined" ? parseControllerMode(null) : storedMode()));
  const setMode = useCallback((next: ControllerMode) => {
    setModeState(next);
    rememberMode(next);
  }, []);
  const simple = mode === "simple";
  /** The round this phone is re-answering after "Change answer" (cleared by the server's ack). */
  const [changingRoundId, setChangingRoundId] = useState<string | null>(null);
  /** The server's last ack, scoped to the seat that sent it (a seat switch forgets it). */
  const [acceptedAnswer, dispatchAccepted] = useReducer(nextAccepted, null);
  const seatRef = useRef<Seat | null>(null);
  const guestRef = useRef<GuestDraft | null>(null);
  /** The newest show frame off the socket (ahead of React's render), for judging an error that follows it. */
  const latestShow = useRef<ShowStateSnapshot | null>(null);
  seatRef.current = seat;

  /** Takes (or leaves) a seat. `seatRef` moves now, so a message in the same tick already sees the new seat. */
  const takeSeat = useCallback((next: Seat | null) => {
    if (next?.memberId !== seatRef.current?.memberId) setChangingRoundId(null);
    seatRef.current = next;
    setSeat(next);
    dispatchAccepted({ type: "seat", seatId: next?.memberId ?? null });
  }, []);

  const flash = useCallback((text: string) => setNotice(text), []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(t);
  }, [notice]);

  const startCooldown = useCallback((kind: LobbyEmoteKind, ms: number) => {
    setCooldowns((c) => ({ ...c, [kind]: Date.now() + ms }));
    setNow(Date.now());
  }, []);

  const onMessage = useCallback(
    (msg: RoomServerMessage) => {
      switch (msg.type) {
        case "seat-assigned": {
          takeSeat({ memberId: msg.memberId, name: msg.name, isGuest: msg.isGuest });
          setJoining(false);
          setBanner(null);
          if (!msg.isGuest) remember(msg.memberId);
          return;
        }
        case "snapshot": {
          latestShow.current = msg.room.showState;
          dispatchAccepted({ type: "show", show: msg.room.showState });
          const me = seatRef.current && msg.room.players.find((p) => p.memberId === seatRef.current!.memberId);
          if (me) setHat(me.avatar.hat);
          return;
        }
        case "show-state":
          latestShow.current = msg.show;
          dispatchAccepted({ type: "show", show: msg.show });
          return;
        case "player-hat":
          if (msg.memberId === seatRef.current?.memberId) setHat(msg.hat);
          return;
        case "player-emote":
          if (msg.memberId === seatRef.current?.memberId) startCooldown(msg.kind, msg.cooldownMs);
          return;
        case "cooldown-rejected":
          startCooldown(msg.kind, msg.remainingMs);
          flash(msg.kind === "tomato" ? `⏳ Tomatoes are reloading — ${cooldownLabel(msg.remainingMs)}` : `⏳ ${msg.kind === "mega-rip" ? "Mega rip" : msg.kind === "toot" ? "Toot" : "That"} is recharging — ${cooldownLabel(msg.remainingMs)}`);
          return;
        case "kicked": {
          const who = seatRef.current?.name ?? "your seat";
          setBanner(msg.reason === "reclaimed" ? `📱 ${who} was just picked on another phone. Tap your face to jump back in!` : `🚪 ${msg.reason}. Tap your face to rejoin.`);
          takeSeat(null);
          guestRef.current = null;
          setJoining(false);
          return;
        }
        case "show-answer-accepted": {
          const s = seatRef.current;
          if (!s) return;
          haptic(15);
          dispatchAccepted({ type: "ack", seatId: s.memberId, roundId: msg.roundId, answer: msg.answer });
          setChangingRoundId(null);
          return;
        }
        case "show-jeopardy-subject":
          // DER-77: only this phone is told the open clue is about its seat.
          noteJeopardySubject(seatRef.current?.memberId, msg);
          return;
        case "show-meme-hand":
          noteMemeHand(seatRef.current?.memberId, msg);
          break;
        case "show-sentence-mine":
          // DER-79: only this phone hears which Finish the Sentence ending is its own ("Your entry").
          noteSentenceMine(seatRef.current?.memberId, msg);
          return;
        case "show-sitting-out":
          // DER-109: only this phone hears that the survey-results round is about its seat (it sits it out).
          noteSittingOut(seatRef.current?.memberId, msg);
          return;
        case "show-joined-late":
          // This phone left another seat holding the open round's ballot: this seat answers from the next round.
          noteJoinedLate(seatRef.current?.memberId, msg);
          return;
        case "error": {
          setJoining(false);
          if (quietStaleError(msg.code, latestShow.current, msg.missionVisit)) return;
          // DER-77: a refused buzz (not this team's rep, or the clue is about you) reads as a friendly note, not an error.
          flash(buzzRefusalNotice(msg.code) ?? sentenceRefusalNotice(msg.code) ?? `😬 ${msg.message}`);
          return;
        }
        default:
          return;
      }
    },
    [flash, startCooldown, takeSeat],
  );

  const { status, snapshot: room, error, linkExpired, blocked, retry, send, sendShow, show, rtt } = useRoomChannel({
    heartbeat: true,
    onOpen: (sendRaw) => {
      sendRaw({ type: "hello", role: "player" });
      // Dropped connection (Wi-Fi blip): take the same seat back. The device key proves a reload is this phone
      // (over the public link a held seat needs it).
      const again = rejoinMessage(seatRef.current, guestRef.current, deviceKey());
      if (again) sendRaw(again);
    },
    onMessage,
  });

  // The server picks a squad's sync window from its phones' modes, so tell it ours on every seat (a
  // reconnect re-seats with a fresh `seat`) and on every Simple / Full switch.
  const sendShowRef = useRef(sendShow);
  sendShowRef.current = sendShow;
  useEffect(() => {
    if (seat) sendShowRef.current({ type: "show-play-mode", simple });
  }, [seat, simple]);

  // Tick the countdown labels while anything is cooling down.
  const cooling = Object.values(cooldowns).some((u) => u && u > now);
  useEffect(() => {
    if (!cooling) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [cooling]);

  useEffect(() => {
    document.title = "Rewind Rumble — Play";
  }, []);

  const choices = room?.rosterChoices ?? [];
  const pickedChoice = choices.find((c) => c.memberId === picked) ?? null;

  const dropIn = (c: LobbyRosterChoice) => {
    haptic(20);
    setJoining(true);
    guestRef.current = null;
    if (!send({ type: "join-seat", memberId: c.memberId, deviceKey: deviceKey() })) {
      setJoining(false);
      flash("📡 Reconnecting… try again in a second");
    }
  };

  const joinGuest = () => {
    const name = guest.name.trim();
    if (name.length < 1 || Array.from(name).length > 24) {
      flash("✏️ Names are 1–24 characters");
      return;
    }
    haptic(20);
    setJoining(true);
    guestRef.current = { ...guest, name };
    if (!send(guestJoinMessage({ ...guest, name }, deviceKey()))) {
      setJoining(false);
      flash("📡 Reconnecting… try again in a second");
    }
  };

  const leave = () => {
    send({ type: "leave-seat" });
    takeSeat(null);
    guestRef.current = null;
  };

  // A link whose join code no longer opens the room wins over everything, seated or not, so
  // a phone that missed the rotation kick never sits on "Reconnecting" (its reconnects have stopped).
  const page = playPage({ seated: seat !== null, linkExpired, blocked });
  if (page === "expired") {
    return (
      <main className={`rr-play${simple ? " is-simple" : ""}`} data-testid="play-expired" data-socket={status}>
        <h1 className="rr-play-title">Join link out of date</h1>
        <div className="rr-play-banner" role="alert" data-testid="play-link-expired">
          🔗 {STALE_LINK_MESSAGE}
        </div>
      </main>
    );
  }

  // Repeated rate limits stopped the retries; the player decides when to try again.
  if (page === "blocked") {
    return (
      <main className={`rr-play${simple ? " is-simple" : ""}`} data-testid="play-blocked" data-socket={status}>
        <h1 className="rr-play-title">Too many attempts</h1>
        <div className="rr-play-banner" role="alert" data-testid="play-rate-limited">
          ⏳ {RATE_LIMITED_MESSAGE}
        </div>
        <ArcadeButton variant="coral" size="xl" fullWidth data-testid="play-retry" onClick={retry}>
          🔁 Retry
        </ArcadeButton>
      </main>
    );
  }

  if (!seat) {
    return (
      <main className={`rr-play${simple ? " is-simple" : ""}`} data-testid="play-picker" data-socket={status}>
        <h1 className="rr-play-title">Tap Your Face to Join!</h1>
        <ModeToggle mode={mode} onChange={setMode} />
        {banner && (
          <div className="rr-play-banner" role="alert" data-testid="play-kicked">
            {banner}
          </div>
        )}
        {error && !room && <p className="rr-play-muted">{error}</p>}
        {!room && !error && <p className="rr-play-muted">Finding the party…</p>}
        <div className="rr-face-grid" role="radiogroup" aria-label="Who are you?">
          {choices.map((c) => (
            <button
              key={c.memberId}
              type="button"
              role="radio"
              aria-checked={picked === c.memberId}
              className={`rr-face-choice${picked === c.memberId ? " is-picked" : ""}`}
              onClick={() => {
                haptic(10);
                setPicked(c.memberId);
              }}
            >
              <StickerAvatar name={c.name} imageUrl={c.avatar.selfieUrl} color={c.avatar.bodyColor} hat={c.avatar.hat} size={simple ? 104 : 84} />
              <span className="rr-face-name">{c.name}</span>
              {c.connected && <span className="rr-face-live">In lobby · reclaim</span>}
            </button>
          ))}
        </div>
        {room && choices.length === 0 && <p className="rr-play-muted">Nobody is on the family roster yet — join as a guest below!</p>}

        {pickedChoice && (
          <div className="rr-drop-bar" data-testid="play-drop-bar">
            <ArcadeButton variant="coral" size="xl" fullWidth className="rr-drop-in" loading={joining} onClick={() => dropIn(pickedChoice)}>
              🚀 DROP IN AS {pickedChoice.name.toUpperCase()}!
            </ArcadeButton>
          </div>
        )}

        {!guestOpen ? (
          <button type="button" className="rr-guest-link" onClick={() => setGuestOpen(true)}>
            + Join as Guest
          </button>
        ) : (
          <section className="rr-guest-form" aria-label="Join as a guest">
            <ArcadeInput
              label="Your name"
              value={guest.name}
              maxLength={24}
              placeholder="e.g. Cousin Pat"
              onChange={(e) => setGuest((g) => ({ ...g, name: e.target.value }))}
            />
            <div className="rr-swatches" role="radiogroup" aria-label="Toy color">
              {COLOR_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={guest.color === id}
                  aria-label={TOY_COLORS[id].label}
                  className={`rr-swatch${guest.color === id ? " is-picked" : ""}`}
                  style={{ background: TOY_COLORS[id].hex, borderColor: TOY_COLORS[id].shadow }}
                  onClick={() => setGuest((g) => ({ ...g, color: id }))}
                />
              ))}
            </div>
            <div className="rr-swatches" role="radiogroup" aria-label="Hat">
              {HAT_CYCLE.map((h) => (
                <button
                  key={h}
                  type="button"
                  role="radio"
                  aria-checked={guest.hat === h}
                  className={`rr-hat-chip${guest.hat === h ? " is-picked" : ""}`}
                  onClick={() => setGuest((g) => ({ ...g, hat: h }))}
                >
                  {HAT_LABELS[h]}
                </button>
              ))}
            </div>
            <ArcadeButton variant="sky" size="lg" fullWidth loading={joining} onClick={joinGuest}>
              🎉 Join as Guest
            </ArcadeButton>
          </section>
        )}
        {notice && (
          <div className="rr-play-notice" role="status">
            {notice}
          </div>
        )}
      </main>
    );
  }

  const me = room?.players.find((p) => p.memberId === seat.memberId);
  const tootLeft = cooldownRemaining(cooldowns.toot ?? 0, now);
  const tomatoLeft = cooldownRemaining(cooldowns.tomato ?? 0, now);
  const megaLeft = cooldownRemaining(cooldowns["mega-rip"] ?? 0, now);

  const emote = (kind: LobbyEmoteKind) => {
    const left = cooldownRemaining(cooldowns[kind] ?? 0, Date.now());
    if (left > 0) {
      flash(kind === "tomato" ? `⏳ Tomatoes are reloading — ${cooldownLabel(left)}` : `⏳ ${kind === "mega-rip" ? "Mega rip" : kind === "toot" ? "Toot" : "Easy there"} recharging — ${cooldownLabel(left)}`);
      haptic([10, 40, 10]);
      return;
    }
    haptic(kind === "mega-rip" ? [30, 30, 60] : 20);
    send({ type: "emote", kind });
  };

  const jump = () => {
    haptic(15);
    send({ type: "jump" });
  };

  const header = (
    <header className="rr-play-top">
      <StickerAvatar name={seat.name} imageUrl={me?.avatar.selfieUrl} color={me?.avatar.bodyColor ?? "sky"} hat={hat} size={52} />
      <div className="rr-play-who">
        <strong data-testid="play-name">{seat.name}</strong>
        <span className="rr-play-hat" data-testid="play-hat">
          {HAT_LABELS[hat]}
        </span>
      </div>
      <LiveBadge status={status} rtt={rtt} />
      <button type="button" className="rr-switch" onClick={leave}>
        Switch
      </button>
    </header>
  );

  const actShow = isActShow(show) ? show : null;
  const showKey = showSteerKey(show);
  // An ack only ever counts for the seat it was given to.
  const accepted = acceptedAnswer?.seatId === seat.memberId ? acceptedAnswer : null;
  const acceptedRoundId = accepted?.roundId ?? null;
  const handoff = actShow ? phoneHandoff(actShow, seat.memberId, acceptedRoundId, changingRoundId, lateRoundId) : null;

  const screen = playScreen(actShow, handoff);
  // A round is waiting on this phone: the act's answer view gets the whole screen.
  if (room && actShow && handoff?.mode === "answer" && screen === "act") {
    const pick = handoff.changing ? answerLabel(actShow, accepted) : null;
    return (
      <main
        className={`rr-play rr-play-act${simple ? " is-simple" : ""}`}
        data-testid="play-act"
        data-socket={status}
        data-member={seat.memberId}
        data-mode={mode}
        data-show-phase={actShow.phase}
        data-show-step={actShow.step}
      >
        {header}
        <ModeToggle mode={mode} onChange={setMode} />
        {actShow.roundTimer && <RoundTimerPill timer={actShow.roundTimer} variant="play" />}
        {handoff.changing && (
          <div className="rr-show-changing" data-testid="play-changing">
            <span>{pick ? `Current pick: ${pick}` : "Pick again"}</span>
            <button type="button" onClick={() => setChangingRoundId(null)}>
              Keep it
            </button>
          </div>
        )}
        {playViewFor(actShow, { snapshot: room, seatId: seat.memberId, simpleMode: simple, acceptedRoundId, sendShow })}
        {notice && (
          <div className="rr-play-notice" role="status" data-testid="play-notice">
            {notice}
          </div>
        )}
      </main>
    );
  }

  // The finale keepsake (an "answer" handoff kept on the live screen) sits above the controller.
  const keepsake =
    room && actShow && handoff?.mode === "answer" ? playViewFor(actShow, { snapshot: room, seatId: seat.memberId, simpleMode: simple, acceptedRoundId, sendShow }) : null;
  // Simple Mode has no spare height for the RevealBar: the status and spacing tighten while it is up.
  const tight = simple && !!room && !!actShow && handoff?.mode === "chaos" && hasRevealBar(actShow);

  return (
    <main
      className={`rr-play rr-play-live${simple ? " is-simple" : ""}${actShow ? " is-show" : ""}${tight ? " has-reveal-bar" : ""}${keepsake ? " has-keepsake" : ""}`}
      data-testid="play-controller"
      data-socket={status}
      data-member={seat.memberId}
      data-mode={mode}
      data-show-phase={show?.phase ?? "lobby"}
      data-show-step={show?.step ?? "idle"}
    >
      {header}
      {actShow && handoff?.mode === "chaos" && (
        <PlayShowStatus
          show={actShow}
          handoff={handoff}
          room={room}
          seatId={seat.memberId}
          simple={simple}
          accepted={accepted}
          sendShow={sendShow}
          onChange={() => {
            const round = openRound(actShow);
            if (round) setChangingRoundId(round.prompt.roundId);
          }}
        />
      )}
      {keepsake}
      <ModeToggle mode={mode} onChange={setMode} />

      <KeyboardControls send={send} showKey={showKey} onJump={jump} onEmote={emote} />
      {/* During the show the screen is exactly one phone tall: everything above keeps its size and this block takes
          what is left, its move pad or ring shrinking first, so JUMP! / HONK! never leave the screen. */}
      <div className="rr-play-ctl" data-testid="play-controls">
        {simple ? (
          <>
            <div className="rr-pad-slot">
              <SimplePad send={send} showKey={showKey} />
            </div>
            {/* JUMP! sits on the right, under the right thumb, while the left thumb holds an arrow. */}
            <div className="rr-simple-actions">
              <ArcadeButton variant="mint" size="xl" className="rr-simple-big" data-testid="play-honk" {...pressHandlers(() => emote("honk"))}>
                📢 HONK!
              </ArcadeButton>
              <TomatoButton left={tomatoLeft} emote={emote} />
              <JumpButton className="rr-simple-big" onJump={jump} />
            </div>
          </>
        ) : (
          <FullControls
            showKey={showKey}
            hat={hat}
            tootLeft={tootLeft}
            tomatoLeft={tomatoLeft}
            megaLeft={megaLeft}
            send={send}
            onJump={jump}
            onEmote={emote}
            onHat={(h) => {
              setHat(h);
              send({ type: "swap-hat", hat: h });
            }}
          />
        )}
      </div>
      {notice && (
        <div className="rr-play-notice" role="status" data-testid="play-notice">
          {notice}
        </div>
      )}
    </main>
  );
}

export function TomatoButton({ left, emote }: { left: number; emote: (kind: LobbyEmoteKind) => void }) {
  return (
    <ArcadeButton variant="tangerine" size="lg" className="rr-chaos" data-testid="play-tomato" {...pressHandlers(() => emote("tomato"))}>
      {tomatoLabel(left)}
    </ArcadeButton>
  );
}

type PlayerSend = (
  msg: { type: "move"; x: number; y: number } | { type: "jump" } | { type: "swap-hat"; hat: ToyHatId } | { type: "emote"; kind: LobbyEmoteKind },
) => boolean;

/** The Full chaos controller: move ring, JUMP, Swap Hat and the HONK / POP / TOOT! bar. */
function FullControls({
  showKey,
  hat,
  tootLeft,
  tomatoLeft,
  megaLeft,
  send,
  onJump,
  onEmote: emote,
  onHat,
}: {
  showKey: string;
  hat: ToyHatId;
  tootLeft: number;
  tomatoLeft: number;
  megaLeft: number;
  send: PlayerSend;
  onJump: () => void;
  onEmote: (kind: LobbyEmoteKind) => void;
  onHat: (hat: ToyHatId) => void;
}) {
  return (
    <>
      <MoveRing send={send} showKey={showKey} />

      {/* JUMP! on the right (right thumb) while the left thumb drags the ring. */}
      <div className="rr-play-actions">
        <ArcadeButton variant="neutral" size="lg" className="rr-hat-swap" onClick={() => onHat(nextHat(hat))}>
          🎩 Swap Hat
        </ArcadeButton>
        <JumpButton className="rr-jump" onJump={onJump} />
      </div>

      <div className="rr-chaos-bar">
        {CHAOS_PADS.map((pad) => (
          <ArcadeButton key={pad.kind} variant={pad.variant} size="lg" className="rr-chaos" data-testid={`play-${pad.kind}`} {...pressHandlers(() => emote(pad.kind))}>
            {pad.label}
          </ArcadeButton>
        ))}
        <TomatoButton left={tomatoLeft} emote={emote} />
        <TootButton tootLeft={tootLeft} megaLeft={megaLeft} onFire={emote} />
      </div>
    </>
  );
}

/** The Full chaos bar's one-tap emotes (TOOT! is press-and-hold, see `TootButton`). */
const CHAOS_PADS: { kind: LobbyEmoteKind; label: string; variant: "sky" | "lavender" }[] = [
  { kind: "honk", label: "📢 HONK", variant: "sky" },
  { kind: "confetti", label: "🎉 POP", variant: "lavender" },
];

type PressPointer = { pointerType: string; button: number };

export function pressHandlers(onPress: () => void) {
  return {
    onPointerDown: (e: PressPointer) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      onPress();
    },
    onClick: (e: Pick<ReactMouseEvent, "detail">) => {
      if (e.detail === 0) onPress();
    },
    onContextMenu: (e: Pick<ReactMouseEvent, "preventDefault">) => e.preventDefault(),
  };
}

export class TootPress {
  private pressed: { pointerId: number; at: number } | null = null;
  constructor(
    private readonly fire: (kind: LobbyEmoteKind) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}
  /** `true` when this press started a charge (the button then shows its charge timer). */
  down(e: PressPointer & { pointerId: number }): boolean {
    if (e.pointerType === "mouse" && e.button !== 0) return false;
    this.pressed = { pointerId: e.pointerId, at: this.now() };
    return true;
  }
  up(e: { pointerId: number }): boolean {
    if (this.pressed?.pointerId !== e.pointerId) return false;
    const held = this.now() - this.pressed.at;
    this.pressed = null;
    this.fire(emoteForPress(held));
    return true;
  }
  cancel(e: { pointerId: number }): void {
    if (this.pressed?.pointerId === e.pointerId) this.pressed = null;
  }
  click(e: { detail: number }): void {
    if (e.detail === 0 && !this.pressed) this.fire("toot");
  }
}

function JumpButton({ className, onJump }: { className: string; onJump: () => void }) {
  return (
    <ArcadeButton variant="sunbeam" size="xl" className={`${className} rr-jump-btn`} data-testid="play-jump" {...pressHandlers(onJump)}>
      🦘 JUMP!
    </ArcadeButton>
  );
}

/**
 * Desktop keyboard on the Chaos Controller (Simple and Full): WASD / arrows steer 8 ways while held, Space
 * jumps (so W+D+Space runs and jumps together), H honks, F throws a tomato, P pops confetti and T toots (hold T for a MEGA RIP).
 * Keys typed into a text field, and Space / Enter on a focused button, are left to the browser. Steering releases on keyup and, like the pointer controls, on
 * blur, a hidden tab, a host transition (`showKey`) and unmount.
 */
function KeyboardControls({
  send,
  showKey,
  onJump,
  onEmote,
}: {
  send: PlayerSend;
  showKey: string;
  onJump: () => void;
  onEmote: (kind: LobbyEmoteKind) => void;
}) {
  const move = useMoveSender(send);
  const actions = useRef({ onJump, onEmote });
  actions.current = { onJump, onEmote };
  const [keys] = useState(
    () =>
      new ChaosKeys({
        move,
        jump: () => actions.current.onJump(),
        emote: (kind) => actions.current.onEmote(kind),
        toot: (held) => actions.current.onEmote(emoteForPress(held)),
      }),
  );
  const releaseAll = useCallback(() => keys.releaseAll(), [keys]);
  useReleaseWhenAway(releaseAll, showKey);

  useEffect(() => {
    const view = (e: KeyboardEvent): ChaosKeyEvent => ({
      code: e.code,
      repeat: e.repeat,
      target: e.target instanceof Element ? e.target : null,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      defaultPrevented: e.defaultPrevented,
      preventDefault: () => e.preventDefault(),
    });
    const onDown = (e: KeyboardEvent) => keys.keydown(view(e));
    const onUp = (e: KeyboardEvent) => keys.keyup(view(e));
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [keys]);
  return null;
}

const PAD: { dir: ArrowDir; label: string; turn: number }[] = [
  { dir: "N", label: "UP", turn: 0 },
  { dir: "W", label: "LEFT", turn: 270 },
  { dir: "E", label: "RIGHT", turn: 90 },
  { dir: "S", label: "DOWN", turn: 180 },
];

/** Pseudo pointer id for keyboard steps (real pointer ids are non-negative). */
const KEYBOARD_POINTER = -1;

function SimplePad({ send, showKey }: { send: PlayerSend; showKey: string }) {
  const move = useMoveSender(send);
  const [active, setActive] = useState<ArrowDir | null>(null);
  const [steer] = useState(() => new PadSteer({ move }, setActive));
  const pad = useRef<HTMLElement>(null);
  const releaseAll = useCallback(() => {
    // A finger still on the glass keeps its capture past a release; drop it so the pad stops listening.
    const dropped = steer.releaseAll();
    for (const btn of pad.current?.querySelectorAll("button") ?? []) {
      for (const id of dropped) if (btn.hasPointerCapture(id)) btn.releasePointerCapture(id);
    }
  }, [steer]);
  useReleaseWhenAway(releaseAll, showKey);

  /** The arrow under (x, y); "off" once the finger has left the pad; null over the gaps between arrows. */
  const arrowAt = (x: number, y: number): ArrowDir | "off" | null => {
    const box = pad.current?.getBoundingClientRect();
    if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return "off";
    const dir = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-dir]")?.dataset.dir;
    return PAD.find((a) => a.dir === dir)?.dir ?? null;
  };

  const onMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const at = arrowAt(e.clientX, e.clientY);
    if (at === "off") {
      steer.cancel(e.pointerId);
      e.currentTarget.releasePointerCapture(e.pointerId);
    } else if (at && steer.slide(e.pointerId, at)) {
      // `slide` only turns a finger still held: one dropped by `releaseAll` needs a fresh pointerdown.
      haptic(8);
    }
  };

  return (
    <section ref={pad} className="rr-pad" aria-label="Move" data-testid="play-simple-pad">
      {PAD.map((a) => (
        <button
          key={a.dir}
          type="button"
          data-dir={a.dir}
          className={`rr-pad-btn rr-pad-${a.dir}${active === a.dir ? " is-held" : ""}`}
          aria-label={`Walk ${a.label.toLowerCase()}`}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            haptic(10);
            steer.press(e.pointerId, a.dir);
          }}
          onPointerMove={onMove}
          onPointerUp={(e) => steer.release(e.pointerId)}
          onPointerCancel={(e) => steer.cancel(e.pointerId)}
          // Also fires right after a normal pointerup; that finger is already released, so it is a no-op.
          onLostPointerCapture={(e) => steer.cancel(e.pointerId)}
          onContextMenu={(e) => e.preventDefault()}
          onClick={(e) => {
            // Pointer presses are handled above; a keyboard click (detail 0) takes one step.
            if (e.detail !== 0) return;
            steer.press(KEYBOARD_POINTER, a.dir);
            steer.release(KEYBOARD_POINTER);
          }}
        >
          {/* SVG, not arrow characters: some phones render those as colour emoji. */}
          <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden style={{ transform: `rotate(${a.turn}deg)` }}>
            <path d="M12 3 L22 19 H2 Z" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          </svg>
          <span>{a.label}</span>
        </button>
      ))}
    </section>
  );
}

/** 💨 TOOT! — tap to toot, press and hold ≥450 ms for a MEGA RIP. Shows the live cooldown. */
function TootButton({ tootLeft, megaLeft, onFire }: { tootLeft: number; megaLeft: number; onFire: (kind: LobbyEmoteKind) => void }) {
  const fire = useRef(onFire);
  fire.current = onFire;
  const [press] = useState(() => new TootPress((kind) => fire.current(kind)));
  const [charged, setCharged] = useState(false);
  const chargeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const release = () => {
    if (chargeTimer.current) clearTimeout(chargeTimer.current);
    chargeTimer.current = null;
    setCharged(false);
  };
  useEffect(() => release, []);
  return (
    <ArcadeButton
      variant="mint"
      size="lg"
      className={`rr-chaos rr-toot${charged ? " is-charged" : ""}`}
      data-testid="play-toot"
      aria-label={tootLeft > 0 ? `Toot recharging ${cooldownLabel(tootLeft)}` : "Toot! Hold for a mega rip"}
      onPointerDown={(e) => {
        if (!press.down(e)) return;
        // Keep this finger's pointerup here even if it slides off the button while charging.
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic or already-released pointers cannot be captured; the press still counts.
        }
        release();
        chargeTimer.current = setTimeout(() => setCharged(true), LONG_PRESS_MS);
      }}
      onPointerUp={(e) => {
        if (press.up(e)) release();
      }}
      onPointerCancel={(e) => {
        press.cancel(e);
        release();
      }}
      onClick={(e) => press.click(e)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {charged ? "💥 MEGA!" : tootLeft > 0 ? `💨 ${cooldownLabel(tootLeft)}` : "💨 TOOT!"}
      {megaLeft > 0 && !charged && <span className="rr-toot-mega">mega {cooldownLabel(megaLeft)}</span>}
    </ArcadeButton>
  );
}

// ---------------------------------------------------------------------------
// D-29 Full Mode joystick
// ---------------------------------------------------------------------------

/** Inside this fraction of the ring radius the stick reads as centred (no drift from a resting thumb). */
export const JOYSTICK_DEADZONE = 0.12;
/**
 * Every slide, however sharp, goes out at most once per this window (≈20 Hz, the same per-phone budget as
 * Simple Mode and master's ring). 28 phones share one server fan-out to every seat and the TV, so this cap is
 * what keeps the room's load flat; only grab, release and the trailing send bypass it.
 */
export const JOYSTICK_SEND_MS = MOVE_INTERVAL_MS;
/** After this long with nothing sent while the stick is held off-centre, the current move goes out again. */
export const JOYSTICK_KEEPALIVE_MS = 250;

const ZERO_MOVE: MoveVec = { x: 0, y: 0 };
const isZeroMove = (v: MoveVec) => v.x === 0 && v.y === 0;
const sameMove = (a: MoveVec, b: MoveVec) => a.x === b.x && a.y === b.y;

/** The stick vector for a thumb `dx, dy` px from the centre: dead zone 0.12, radially clamped to length 1. */
export function joystickVector(dx: number, dy: number, radius: number): MoveVec {
  return ringVector(dx, dy, radius, JOYSTICK_DEADZONE);
}

/** The slice of a `PointerEvent` the joystick cares about. */
export interface StickPointer {
  pointerId: number;
  pointerType?: string;
  button?: number;
}

export interface JoystickDeps {
  /** Sends a move to the room. */
  move: (v: MoveVec) => void;
  /** Paints the thumb puck (straight to the DOM: no React render per pointermove). */
  knob?: (v: MoveVec, dragging: boolean) => void;
  now?: () => number;
}

export class Joystick {
  private active: number | null = null;
  private sent: MoveVec = ZERO_MOVE;
  private sentAt = -Infinity;
  private pending: MoveVec | null = null;
  private trailing: ReturnType<typeof setTimeout> | null = null;
  private keepalive: ReturnType<typeof setTimeout> | null = null;
  private hopTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: JoystickDeps) {
    this.now = deps.now ?? (() => performance.now());
  }

  /** The pointer steering the stick, if any. */
  get activePointer(): number | null {
    return this.active;
  }

  /** The last move the room was sent. */
  get lastSent(): MoveVec {
    return this.sent;
  }

  owns(pointerId: number): boolean {
    return this.active === pointerId;
  }

  /**
   * A pointer went down on the ring at stick vector `v`. Returns true when it now owns the stick (the caller
   * then captures it). Refused while another pointer owns it, and for non-primary mouse buttons.
   */
  down(p: StickPointer, v: MoveVec): boolean {
    if (p.pointerType === "mouse" && (p.button ?? 0) !== 0) return false;
    if (this.active !== null && this.active !== p.pointerId) return false;
    this.clearHop();
    this.active = p.pointerId;
    this.paint(v, true);
    this.sendNow(v);
    return true;
  }

  /** The owning pointer moved to stick vector `v`. Any other pointer is ignored. */
  slide(p: StickPointer, v: MoveVec): void {
    if (p.pointerId !== this.active) return;
    this.paint(v, true);
    if (sameMove(v, this.sent)) {
      // Back where the room already is: nothing left to send.
      this.pending = null;
      if (this.trailing) clearTimeout(this.trailing);
      this.trailing = null;
      return;
    }
    if (this.pending && sameMove(v, this.pending)) return;
    const wait = this.sentAt + JOYSTICK_SEND_MS - this.now();
    if (wait <= 0) {
      this.sendNow(v);
      return;
    }
    this.pending = v;
    this.trailing ??= setTimeout(() => {
      this.trailing = null;
      const next = this.pending;
      this.pending = null;
      if (next && this.active !== null) this.sendNow(next);
    }, wait);
  }

  /** `pointerup` / `pointercancel` / `lostpointercapture`: ends the drag if `p` owns it. Returns whether it did. */
  end(p: StickPointer): boolean {
    if (p.pointerId !== this.active) return false;
    this.active = null;
    this.stop();
    return true;
  }

  /**
   * Window blurred, tab hidden, host transition or unmount: drop the drag and any hop and stop now. Returns
   * the dropped pointer id so the caller can release the capture it still holds.
   */
  releaseAll(): number | null {
    const dropped = this.active;
    this.active = null;
    const hopping = this.hopTimer !== null;
    this.clearHop();
    if (dropped !== null || hopping || !isZeroMove(this.sent)) this.stop();
    return dropped;
  }

  /** An arrow tap: walk `dir` for `ARROW_HOP_MS`, then stop. Ignored mid-drag; returns whether it hopped. */
  hop(dir: ArrowDir): boolean {
    if (this.active !== null) return false;
    this.clearHop();
    this.paint(ARROW_VECTORS[dir], false);
    this.sendNow(ARROW_VECTORS[dir]);
    this.hopTimer = setTimeout(() => {
      this.hopTimer = null;
      this.stop();
    }, ARROW_HOP_MS);
    return true;
  }

  /** Snap the puck home and send (0, 0) right away (always: a lost (0, 0) is what strands a chibi). */
  private stop() {
    this.clearTimers();
    this.paint(ZERO_MOVE, false);
    this.sendNow(ZERO_MOVE);
  }

  private sendNow(v: MoveVec) {
    this.pending = null;
    if (this.trailing) clearTimeout(this.trailing);
    this.trailing = null;
    this.sent = v;
    this.sentAt = this.now();
    this.deps.move(v);
    this.armKeepalive();
  }

  /** Re-arms the idle keepalive after every send, so it only fires once the stick has been quiet that long. */
  private armKeepalive() {
    if (this.keepalive) clearTimeout(this.keepalive);
    this.keepalive = null;
    if (this.active === null || isZeroMove(this.sent)) return;
    this.keepalive = setTimeout(() => {
      this.keepalive = null;
      if (this.active !== null) this.sendNow(this.sent);
    }, JOYSTICK_KEEPALIVE_MS);
  }

  private paint(v: MoveVec, dragging: boolean) {
    this.deps.knob?.(v, dragging);
  }

  private clearTimers() {
    this.pending = null;
    if (this.trailing) clearTimeout(this.trailing);
    this.trailing = null;
    if (this.keepalive) clearTimeout(this.keepalive);
    this.keepalive = null;
  }

  private clearHop() {
    if (this.hopTimer) clearTimeout(this.hopTimer);
    this.hopTimer = null;
  }
}

/** How far the puck travels from the centre at full push, for a ring `size` px wide. */
const knobTravel = (size: number) => Math.max(0, size / 2 - 40);

/** Drag anywhere in the ring to steer smoothly, or tap an arrow to hop that way. */
function MoveRing({ send, showKey }: { send: PlayerSend; showKey: string }) {
  const ring = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  const move = useMoveSender(send);
  const [stick] = useState(
    () =>
      new Joystick({
        move,
        knob: (v, dragging) => {
          const el = knob.current;
          if (!el) return;
          const travel = knobTravel(ring.current?.offsetWidth || RING);
          el.style.transform = `translate3d(${v.x * travel}px, ${-v.y * travel}px, 0)`;
          ring.current?.classList.toggle("is-dragging", dragging);
        },
      }),
  );
  const releaseAll = useCallback(() => {
    // The dropped finger may still be down; release its capture so only a fresh pointerdown steers again.
    const dropped = stick.releaseAll();
    if (dropped !== null && ring.current?.hasPointerCapture?.(dropped)) ring.current.releasePointerCapture(dropped);
  }, [stick]);
  useReleaseWhenAway(releaseAll, showKey);

  const vectorAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return joystickVector(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2), r.width / 2 - 24);
  };

  // Up, cancel and lost capture all end the drag, but only for the finger that owns it.
  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!stick.end(e)) return;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const hop = (dir: ArrowDir) => {
    if (!stick.hop(dir)) return;
    haptic(10);
    send({ type: "jump" });
  };

  const arrows: { dir: ArrowDir; label: string; turn: number }[] = [
    { dir: "N", label: "Hop up", turn: 0 },
    { dir: "W", label: "Hop left", turn: 270 },
    { dir: "E", label: "Hop right", turn: 90 },
    { dir: "S", label: "Hop down", turn: 180 },
  ];

  return (
    <section className="rr-ring-wrap" aria-label="Move">
      <div
        ref={ring}
        className="rr-ring rr-stick"
        style={{ "--rr-ring": `${RING}px` } as CSSProperties}
        data-testid="play-move-ring"
        onPointerDown={(e) => {
          if (e.target instanceof Element && e.target.closest("button")) return;
          if (!stick.down(e, vectorAt(e))) return;
          // No text selection, no compat mouse events, no native drag: this surface is only a joystick.
          e.preventDefault();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // The pointer is already gone (lifted between dispatch and here): its pointerup still ends the drag.
          }
        }}
        onPointerMove={(e) => {
          if (stick.owns(e.pointerId)) stick.slide(e, vectorAt(e));
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        // A mouse drag that starts on a leftover text selection turns into a native drag, which cancels the
        // pointer and stops the chibi at once. The ring is a joystick, never a drag source.
        onDragStart={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div ref={knob} className="rr-ring-knob rr-stick-puck" data-testid="play-move-knob" onDragStart={(e) => e.preventDefault()} aria-hidden />
        {arrows.map((a) => (
          <button key={a.dir} type="button" className={`rr-ring-arrow rr-ring-${a.dir}`} aria-label={a.label} onClick={() => hop(a.dir)}>
            {/* SVG, not ▲/▶ characters: some phones render those as colour emoji. */}
            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden style={{ transform: `rotate(${a.turn}deg)` }}>
              <path d="M12 4 L21 19 H3 Z" fill="#1F1D36" stroke="#1F1D36" strokeWidth="2" strokeLinejoin="round" />
            </svg>
          </button>
        ))}
      </div>
      <p className="rr-play-muted">Drag to run · tap an arrow to hop</p>
    </section>
  );
}
