/**
 * DER-84: the host + player remote on one phone. A paired phone keeps its normal `/play` controller and gets
 * this compact bar pinned to the bottom of the screen: back, the pacing button, skip, and (one tap up) the
 * timer, Act 1–3 "jump to round" chips, blind Feud / Jeopardy controls and Act 5 Goal Bingo). DER-108: a Room
 * section runs the rest of the party from the couch: the TV's QR snap, the join link and a new join code, the
 * soundboard and the live roster (add a guest, kick a phone). DER-180: the tray also pauses and resumes the whole
 * room, jumps to an act or the Finale (two taps; never the lobby) and switches auto-advance. The bar reserves its
 * own height (`--rr-host-bar-h`), so it never covers the answer buttons; the folded row is unchanged.
 *
 * Judging (DER-123): `/ws/host` carries the public frames every phone gets plus `show-host-key`, the open Feud
 * board (every answer with its points) and the open Jeopardy clue's response, so the host can rule on a spoken
 * answer. Tapping a Feud answer flips it on the TV. The rest of the GM's cues (live answers, tallies, who a clue
 * is about, who wrote what) stay on the laptop's `/gm`.
 */
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { HostActMessage, HostJumpPhase, HostKey, HostRoomMessage, LobbySnapshot, RoomServerMessage, ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ArcadeButton, ArcadeInput } from "@rewind-rumble/design-system";
import {
  advanceControls,
  bingoMessage,
  bingoSteps,
  feudHostButtons,
  feudHostLine,
  feudOf,
  goalWalkControls,
  jeopardyHostButtons,
  jeopardyHostLine,
  jeopardyOf,
  paceButtons,
  phaseTitle,
  liveTitle,
  RepSwap,
  roundProgress,
  SOUND_PADS,
  timerControls,
  usePaceGate,
  guestDraftView,
  type GmShowSend,
  type GuestDraft,
  type PaceButton,
} from "../pages/GmRemote";
import { keyFor, useHostChannel } from "../lib/roomSocket";
import { createHostPhoneApi, HOST_FAIRNESS_NOTE, isHostCommand, parsePairHash, phoneLabel, type HostPhoneApi, type PairHash } from "../lib/hostPair";
import { friendlyError } from "../api/client";
import "./hostBar.css";

export { guestDraftView, type GuestDraft } from "../pages/GmRemote";

/** The acts whose rounds `show-jump-round` can open (the server refuses it elsewhere). */
const JUMP_PHASES: ReadonlySet<ShowStateSnapshot["phase"]> = new Set(["act1_receipts", "act2_freeze_frame", "act3_hot_seat"]);

export const BAR_HEIGHT_VAR = "--rr-host-bar-h";
export const BAR_BODY_CLASS = "rr-has-host-bar";
const OPEN_KEY = "rr-host-bar-open";

function jumpable(show: ShowStateSnapshot): show is ShowStateSnapshot & { roundIndex: number; totalRounds: number } {
  return JUMP_PHASES.has(show.phase) && "totalRounds" in show && "roundIndex" in show && show.totalRounds > 0;
}

/** "Back" re-opens the previous round of Acts 1–3 (`null` on the first round, an intro, or outside a quiz act). */
export function backMessage(show: ShowStateSnapshot): ShowGmClientMessage | null {
  if (!jumpable(show) || show.step === "intro" || show.roundIndex <= 0) return null;
  return { type: "show-jump-round", roundIndex: show.roundIndex - 1, expectVersion: show.version };
}

/** One numbered chip per round of the act (no titles or kinds: those come with the GM's cues, not here). */
export function jumpChips(show: ShowStateSnapshot): { index: number; label: string; current: boolean; msg: ShowGmClientMessage }[] {
  if (!jumpable(show)) return [];
  const current = show.step === "intro" ? null : show.roundIndex;
  return Array.from({ length: show.totalRounds }, (_, index) => ({
    index,
    label: String(index + 1),
    current: index === current,
    msg: { type: "show-jump-round", roundIndex: index, expectVersion: show.version },
  }));
}

export interface FeudFlipButton {
  tile: number;
  /** `#2` / `✓1` (the number on the TV's tile). */
  label: string;
  /** DER-123: the board's answer and its points, from the host key (absent until the key for this show lands). */
  answer?: { label: string; points: number };
  revealed: boolean;
  disabled: boolean;
  msg: ShowGmClientMessage;
}

/**
 * One button per Feud tile: the still-hidden ones can be flipped. DER-123: with the host key for this show
 * version, each carries its answer and points, so the host judges a spoken answer and taps the one it matches
 * (that tap is the flip). A key for another version (a resync, a newer board) is ignored: numbers only.
 */
export function feudFlipButtons(show: ShowStateSnapshot, hostKey: HostKey | null = null): FeudFlipButton[] {
  const feud = feudOf(show);
  if (!feud) return [];
  const canFlip = feud.stage !== "faceoff";
  const answers = keyFor(show, hostKey)?.feud?.answers;
  return feud.tiles.map((t, i) => ({
    tile: i,
    label: t.revealed ? `✓${t.rank}` : `#${t.rank}`,
    answer: answers?.[i],
    revealed: t.revealed,
    disabled: t.revealed || !canFlip,
    msg: { type: "show-feud-reveal", tile: i, expectVersion: show.version },
  }));
}

/** DER-123: the open Jeopardy clue's response from the host key (only for the square that is open in `show`). */
export function jeopardyHostAnswer(show: ShowStateSnapshot, hostKey: HostKey | null): string | null {
  const active = jeopardyOf(show)?.active;
  const key = keyFor(show, hostKey)?.jeopardy;
  return active && key && key.category === active.category && key.row === active.row ? key.answer : null;
}

/** The pacing buttons the host bar shows (the same ones the GM remote shows, all on the host whitelist). */
export function hostPaceButtons(show: ShowStateSnapshot): PaceButton[] {
  return paceButtons(show).filter((b) => isHostCommand(b.msg));
}

/** The Goal Bingo square's face on the host phone: only what the TV already shows (never which goals are done). */
export function bingoCellMark(cell: { index: number; state: "hidden" | "done" | "not_done"; freeSpace?: boolean }): string {
  if (cell.freeSpace) return "★";
  if (cell.state === "done") return "✓";
  if (cell.state === "not_done") return "✗";
  return String(cell.index + 1);
}

/** DER-180: the Act Jumper's targets, in show order (no Lobby: resetting a running show stays on the laptop). */
export const ACT_JUMPS: readonly { phase: HostJumpPhase; label: string }[] = [
  { phase: "act1_receipts", label: "Act 1" },
  { phase: "act2_freeze_frame", label: "Act 2" },
  { phase: "act4_save_2026", label: "Act 3" },
  { phase: "act3_hot_seat", label: "Act 4" },
  { phase: "act5_wrapped_bingo", label: "Act 5" },
  { phase: "finale_awards", label: "Finale" },
];

/**
 * DER-180: one chip per act, each a versioned jump. The arm key is tied to the show version, so a chip armed
 * by a pocket tap disarms itself when the show moves on instead of confirming a jump made against an older show.
 */
export function actJumpChips(show: ShowStateSnapshot): { phase: HostJumpPhase; label: string; title: string; current: boolean; key: string; msg: HostActMessage }[] {
  return ACT_JUMPS.map(({ phase, label }) => ({
    phase,
    label,
    title: show.phase === phase ? liveTitle(show) : phaseTitle(phase),
    current: show.phase === phase,
    key: `act:${phase}@${show.version}`,
    msg: { type: "show-jump-act", phase, expectVersion: show.version },
  }));
}

/** DER-180: the host bar's Auto-advance switch (server default on; an older server that omits it counts as on). */
export function autoAdvanceSwitch(show: ShowStateSnapshot): { enabled: boolean; msg: HostActMessage } {
  const enabled = show.autoAdvance !== false;
  return { enabled, msg: { type: "show-set-auto-advance", enabled: !enabled, expectVersion: show.version } };
}

/** How long a "tap again to confirm" (kick, new join code, act jump) stays armed. */
export const CONFIRM_MS = 3000;

/** One armed destructive control at a time: the first tap on `key` arms it, the next tap on it fires (and disarms). */
export function confirmPress(armed: string | null, key: string): { armed: string | null; fire: boolean } {
  return armed === key ? { armed: null, fire: true } : { armed: key, fire: false };
}

/** An armed confirm and the host socket state it was armed under. */
export type ConfirmState = { armed: string | null; online: boolean };

/**
 * DER-180 review: an arm never outlives the host socket dropping or coming back (the second tap after a
 * reconnect is a fresh first tap). Returns `state` itself while the connection is unchanged.
 */
export function confirmAcross(state: ConfirmState, online: boolean): ConfirmState {
  return state.online === online ? state : { armed: null, online };
}

/** [`confirmPress`] with the arm dropped after `CONFIRM_MS`, or when `online` changes ([`confirmAcross`]). */
function useConfirm(online: boolean): [string | null, (key: string, fire: () => void) => void] {
  const [stored, setStored] = useState<ConfirmState>({ armed: null, online });
  const state = confirmAcross(stored, online);
  if (state !== stored) setStored(state);
  const { armed } = state;
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setStored((s) => ({ ...s, armed: null })), CONFIRM_MS);
    return () => clearTimeout(t);
  }, [armed]);
  const press = (key: string, fire: () => void) => {
    const next = confirmPress(armed, key);
    setStored({ armed: next.armed, online });
    if (next.fire) fire();
  };
  return [armed, press];
}

/** DER-180 review: how long the room's Pause/Resume ignores taps after one fired (a LAN double tap). */
export const ROOM_PAUSE_COOLDOWN_MS = 500;

/**
 * DER-180 review: the snapshot after a Pause can land on a LAN phone before the second tap of a double tap, which
 * would then carry the new `pauseVersion` and undo the pause. A tap within `ms` of the last one that fired is
 * dropped; `tap` returns whether `fire` ran.
 */
export function createTapCooldown({ ms = ROOM_PAUSE_COOLDOWN_MS, now = () => performance.now() }: { ms?: number; now?: () => number } = {}) {
  let last = -Infinity;
  return {
    tap(fire: () => void): boolean {
      const t = now();
      if (t - last < ms) return false;
      last = t;
      fire();
      return true;
    },
  };
}

/**
 * DER-180 review: what the reveal countdown's Hold/Resume does on the host phone. Under a room pause the room
 * holds the countdown, and only the room's own Resume lifts that hold, so the button sends nothing then
 * (`blocked`: "room" when this phone has the room's Resume, "laptop" when only the laptop does). One tap never
 * sends a show frame and a room frame that could half-apply.
 */
export function hostAdvanceTap(
  advance: ReturnType<typeof advanceControls>,
  roomControls: boolean,
): { msg: ShowGmClientMessage | null; blocked: "room" | "laptop" | null } {
  if (!advance) return { msg: null, blocked: null };
  if (advance.resumeRoom) return { msg: null, blocked: roomControls ? "room" : "laptop" };
  return { msg: advance.pause, blocked: null };
}

/** The Hold/Resume click: [`hostAdvanceTap`]'s one show frame through the pace gate, or nothing. */
export function hostAdvanceClick(
  plan: ReturnType<typeof hostAdvanceTap>,
  version: number,
  gate: { tap: (t: { version: number; tappedAt?: number; send: () => boolean }) => boolean },
  send: (msg: ShowGmClientMessage) => boolean,
) {
  return (e: { timeStamp: number }) => {
    const msg = plan.msg;
    if (!msg) return;
    gate.tap({ version, tappedAt: e.timeStamp, send: () => send(msg) });
  };
}

/**
 * The room changes the host phone can tap, made against `room`: each carries its `roomVersion` (the server
 * refuses a tap the room already moved past; DER-180: Pause/Resume carries `pauseVersion` instead, so it never
 * makes a pending Add Guest or New Join Code stale) and a kick names the phone in the seat (`occupant`). The two that
 * take a second tap come with the key they arm under, tied to that version (and that phone), so a change in
 * between disarms them instead of confirming something else.
 */
export function hostRoomTaps(room: LobbySnapshot) {
  const expectVersion = room.roomVersion;
  return {
    qr: { type: "set-qr-snapped", snapped: !room.qrSnapped, expectVersion } satisfies HostRoomMessage,
    /** DER-180: pause the whole room (or resume it), as the laptop's Pause does. */
    pause: { type: "set-paused", paused: !room.paused, expectVersion: room.pauseVersion } satisfies HostRoomMessage,
    guest: (name: string) => ({ type: "add-guest", name, expectVersion }) satisfies HostRoomMessage,
    rotate: { key: `rotate@${expectVersion}`, msg: { type: "rotate-join-code", expectVersion } satisfies HostRoomMessage },
    kick: (p: LobbySnapshot["players"][number]) => ({
      key: `kick:${p.memberId}#${p.occupant}@${expectVersion}`,
      msg: { type: "kick-player", memberId: p.memberId, occupant: p.occupant, expectVersion } satisfies HostRoomMessage,
    }),
  };
}

/**
 * DER-108: the room controls the laptop's `/gm` has, for the couch: snap the TV's QR, the join link and a new
 * join code, the soundboard, the live roster ([`hostRoomTaps`]); kicking a phone and a new join code take a
 * second tap to confirm.
 */
export function HostRoomControls({ room, online, sendRoom, refusals = 0 }: { room: LobbySnapshot; online: boolean; sendRoom: (msg: HostRoomMessage) => boolean; refusals?: number }) {
  const [armed, confirm] = useConfirm(online);
  const [draft, setDraft] = useState<GuestDraft>({ text: "", sent: null });
  const guest = guestDraftView(draft, room, refusals);
  const taps = hostRoomTaps(room);
  const rotateKey = taps.rotate.key;
  const addGuest = (e: FormEvent) => {
    e.preventDefault();
    const name = guest.text.trim();
    if (name && sendRoom(taps.guest(name))) setDraft({ text: guest.text, sent: { name, version: room.roomVersion, refusals } });
  };
  const players = [...room.players].sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
  return (
    <section className="rr-hostbar-room" aria-label="Room controls" data-testid="host-room">
      <div className="rr-hostbar-row" role="group" aria-label="TV QR code">
        <ArcadeButton size="sm" variant={room.qrSnapped ? "sky" : "sunbeam"} data-room="qr" data-testid="host-qr-snap" aria-pressed={room.qrSnapped} disabled={!online} onClick={() => sendRoom(taps.qr)}>
          {room.qrSnapped ? "🌍 Release 3D QR" : "📸 Snap QR flat"}
        </ArcadeButton>
      </div>
      <p className="rr-hostbar-line">
        Join: <code className="rr-hostbar-url" data-testid="host-join-url">{room.joinUrl}</code>
      </p>
      <ArcadeButton
        size="sm"
        variant={armed === rotateKey ? "coral" : "neutral"}
        data-room="rotate"
        data-testid="host-rotate-code"
        data-armed={armed === rotateKey || undefined}
        disabled={!online}
        onClick={() => confirm(rotateKey, () => sendRoom(taps.rotate.msg))}
      >
        {armed === rotateKey ? "Tap again: phones on the public link must rejoin" : "🔄 New join code"}
      </ArcadeButton>
      <p className="rr-hostbar-sub">Soundboard{room.tvMuted ? " (the TV is muted)" : ""}</p>
      <div className="rr-hostbar-pads" role="group" aria-label="Soundboard">
        {SOUND_PADS.map((p) => (
          <ArcadeButton key={p.clip} size="sm" variant={p.variant} data-room="sfx" data-sfx={p.clip} disabled={!online} onClick={() => sendRoom({ type: "play-sfx", clip: p.clip })}>
            {p.label}
          </ArcadeButton>
        ))}
      </div>
      <p className="rr-hostbar-sub">Live roster · {room.players.filter((p) => p.connected).length} online</p>
      <ul className="rr-hostbar-roster" aria-label="Players" data-testid="host-roster">
        {players.map((p) => {
          const { key, msg } = taps.kick(p);
          return (
          <li key={p.memberId} data-member={p.memberId} data-online={String(p.connected)}>
            <span className="rr-hostbar-who">
              {p.connected ? "●" : "○"} {p.name}
              {p.isGuest ? <em> (guest)</em> : null}
            </span>
            <button
              type="button"
              className={`rr-hostbar-kick${armed === key ? " is-armed" : ""}`}
              data-room="kick"
              data-kick={p.memberId}
              disabled={!online}
              aria-label={armed === key ? `Tap again to kick ${p.name}` : `Kick ${p.name}`}
              onClick={() => confirm(key, () => sendRoom(msg))}
            >
              {armed === key ? "Sure?" : "Kick"}
            </button>
          </li>
          );
        })}
        {players.length === 0 ? <li className="rr-hostbar-line">Nobody has joined yet.</li> : null}
      </ul>
      <form className="rr-hostbar-row" aria-label="Add a guest" onSubmit={addGuest}>
        <ArcadeInput aria-label="Guest name" data-testid="host-guest-name" value={guest.text} maxLength={24} placeholder="Guest name" onChange={(e) => setDraft({ text: e.target.value, sent: null })} />
        <ArcadeButton size="sm" variant="peach" type="submit" data-room="guest" data-testid="host-add-guest" disabled={!online || !guest.text.trim()}>
          + Guest
        </ArcadeButton>
      </form>
      {guest.refused ? (
        <p className="rr-hostbar-line" role="status" data-testid="host-guest-refused">
          Not added: the room changed first. Check the roster and tap + Guest again.
        </p>
      ) : null}
    </section>
  );
}

/** Measures the bar into `--rr-host-bar-h` so the play screen above it shrinks instead of being covered. */
function useReservedHeight(ref: React.RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const body = document.body;
    const apply = () => root.style.setProperty(BAR_HEIGHT_VAR, `${Math.ceil(el.getBoundingClientRect().height)}px`);
    apply();
    body.classList.add(BAR_BODY_CLASS);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      body.classList.remove(BAR_BODY_CLASS);
      root.style.removeProperty(BAR_HEIGHT_VAR);
    };
  }, [ref]);
}

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean) {
  try {
    window.localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // Private mode: the bar just starts folded next time.
  }
}

/** How often a reconnecting bar asks `/api/host/me` whether this phone is still the paired host. */
export const PAIRING_RECHECK_MS = 3000;

/**
 * While the bar's socket is reconnecting, asks `/api/host/me` now and every `everyMs`. A laptop that
 * revoked the phone while it was offline, or a server restart (pairing lives in memory), refuses the socket
 * for good, so without this the bar would say "Reconnecting…" forever. `onUnpaired` runs once when the
 * answer is "not the host"; network errors are ignored (the next try asks again). Returns the stop function.
 */
export function watchPairing(
  api: Pick<HostPhoneApi, "me">,
  onUnpaired: () => void,
  { everyMs = PAIRING_RECHECK_MS, setTimer = setTimeout, clearTimer = clearTimeout }: { everyMs?: number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout } = {},
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctl = new AbortController();
  const ask = () => {
    api.me(ctl.signal).then(
      (r) => {
        if (stopped) return;
        if (!r.host) {
          stopped = true;
          onUnpaired();
          return;
        }
        timer = setTimer(ask, everyMs);
      },
      () => {
        if (!stopped) timer = setTimer(ask, everyMs);
      },
    );
  };
  ask();
  return () => {
    stopped = true;
    clearTimer(timer);
    ctl.abort();
  };
}

/**
 * `/play#pair=CODE` scanned while `/play` is already open only changes the hash, so the shell listens
 * for `hashchange` too. Calls `onHash` for every pairing hash; returns the unsubscribe function.
 */
export function subscribePairHash(win: Pick<Window, "addEventListener" | "removeEventListener" | "location">, onHash: (hash: NonNullable<PairHash>) => void): () => void {
  const listener = () => {
    const h = parsePairHash(win.location.hash);
    if (h) onHash(h);
  };
  win.addEventListener("hashchange", listener);
  return () => win.removeEventListener("hashchange", listener);
}

/** Server refusals worth a line on the bar (a stale double tap is not). */
const QUIET_ERRORS = new Set(["stale_version"]);

export interface HostBarViewProps {
  show: ShowStateSnapshot | null;
  room: LobbySnapshot | null;
  online: boolean;
  send: (msg: ShowGmClientMessage) => boolean;
  /** DER-108: the room commands (QR, sound, roster, join code); the Room section is hidden without it. */
  sendRoom?: (msg: HostRoomMessage) => boolean;
  notice?: string | null;
  /** How many stale-version refusals this bar's socket has had (the Add Guest box reports one that hits its add). */
  refusals?: number;
  open: boolean;
  onToggle: () => void;
  /** The pace gate to use (tests pass one that is holding); the bar makes its own otherwise. */
  pace?: ReturnType<typeof usePaceGate>;
  /** DER-123: the newest `show-host-key` (used only when it matches `show`'s version, and only while `online`). */
  hostKey?: HostKey | null;
  /** DER-180: the Act Jumper and Auto-advance switch; both are hidden without it. */
  sendAct?: (msg: HostActMessage) => boolean;
}

/** The bar itself (pure view; `HostBar` wires the socket). */
export function HostBarView({ show, room, online, send, sendRoom, sendAct, notice, refusals, open, onToggle, pace: givenPace, hostKey: lastKey = null }: HostBarViewProps) {
  // DER-123 review: while the host socket is down (or a reconnect is not yet synced) the bar shows no answers at
  // all, never the last key it had: a fresh snapshot and key bring them back.
  const hostKey = online ? lastKey : null;
  const ref = useRef<HTMLElement | null>(null);
  useReservedHeight(ref);
  const ownPace = usePaceGate(show?.version ?? -1);
  const { gate, locked } = givenPace ?? ownPace;
  /**
   * Every show command the bar sends goes through the pace gate (only +15s skips it: two taps there
   * just add 30s). Once a command moves the show, the button in the same spot means something else (Strike →
   * Steal missed, Wrong → judging the rebound, NEXT → REVEAL), so `expectVersion` alone can't stop the second
   * tap of a double tap. Each gated button wears `data-pace-locked` while the gate holds.
   */
  const gatedSend: GmShowSend = (msg) => !!show && gate.tap({ version: show.version, send: () => send(msg) });
  const tap = (msg: ShowGmClientMessage) => (e: { timeStamp: number }) => {
    if (!show) return;
    gate.tap({ version: show.version, tappedAt: e.timeStamp, send: () => send(msg) });
  };
  const lock = locked || undefined;
  const [armedAct, confirmAct] = useConfirm(online);
  const [pauseCooldown] = useState(() => createTapCooldown());
  const tapAct = (msg: HostActMessage) => !!show && !!sendAct && gate.tap({ version: show.version, send: () => sendAct(msg) });
  const nameOf = (seatId: string) => room?.players.find((p) => p.memberId === seatId)?.name ?? "Someone";
  const pace = show ? hostPaceButtons(show) : [];
  const primary = pace.find((b) => b.primary);
  const skip = pace.find((b) => b.id === "skip");
  const back = show ? backMessage(show) : null;
  const timer = show ? timerControls(show) : null;
  const advance = show ? advanceControls(show, room?.paused ?? false) : null;
  // DER-180: under a room pause the countdown's Resume is the room's ("▶ Resume room" above, or the laptop's
  // without the room controls): one versioned frame per tap.
  const advanceTap = hostAdvanceTap(advance, !!(room && sendRoom));
  const laptopPause = advanceTap.blocked === "laptop";
  const chips = show ? jumpChips(show) : [];
  const acts = show && sendAct ? actJumpChips(show) : [];
  const armedChip = acts.find((c) => c.key === armedAct) ?? null;
  const auto = show && sendAct ? autoAdvanceSwitch(show) : null;
  const roomPause = room && sendRoom ? hostRoomTaps(room).pause : null;
  const feud = show ? feudOf(show) : null;
  const jeopardy = show ? jeopardyOf(show) : null;
  const progress = show ? roundProgress(show) : null;
  const bingo = show?.phase === "act5_wrapped_bingo" && show.step === "bingo_spotlight" ? show : null;
  const steps = bingo ? bingoSteps(bingo) : null;
  const walk = show ? goalWalkControls(show) : null;
  const hasMore = !!(timer || advance || chips.length || acts.length || feud || jeopardy || bingo);

  let panel: ReactNode = null;
  if (open && show) {
    panel = (
      <div className="rr-hostbar-panel" id="rr-hostbar-panel" data-testid="host-bar-panel">
        <p className="rr-hostbar-head">
          <strong>🎤 {liveTitle(show)}</strong>
          {progress ? <span>{progress}</span> : null}
        </p>
        {roomPause || auto ? (
          <div className="rr-hostbar-row" role="group" aria-label="Show controls" data-testid="host-show-controls">
            {roomPause && room ? (
              <ArcadeButton
                size="sm"
                variant={room.paused ? "mint" : "neutral"}
                data-room="pause"
                data-testid="host-room-pause"
                aria-pressed={room.paused}
                disabled={!online}
                onClick={() => pauseCooldown.tap(() => sendRoom?.(roomPause))}
              >
                {room.paused ? "▶ Resume room" : "⏸ Pause room"}
              </ArcadeButton>
            ) : null}
            {auto ? (
              <ArcadeButton
                size="sm"
                variant={auto.enabled ? "sky" : "neutral"}
                role="switch"
                aria-checked={auto.enabled}
                data-testid="host-auto-advance"
                data-enabled={String(auto.enabled)}
                data-pace-locked={lock}
                disabled={!online}
                onClick={() => tapAct(auto.msg)}
              >
                {auto.enabled ? "Auto-next: ON" : "Auto-next: OFF"}
              </ArcadeButton>
            ) : null}
          </div>
        ) : null}
        {timer || advance ? (
          <div className="rr-hostbar-row" role="group" aria-label="Timer">
            {timer ? (
              <>
                <ArcadeButton size="sm" variant={timer.paused ? "mint" : "neutral"} data-testid="host-timer-pause" data-pace-locked={lock} disabled={!online} onClick={tap(timer.pause)}>
                  {timer.paused ? "▶ Resume timer" : "⏸ Pause timer"}
                </ArcadeButton>
                <ArcadeButton size="sm" variant="neutral" data-testid="host-timer-extend" disabled={!online} onClick={() => send(timer.extend)}>
                  +15s
                </ArcadeButton>
              </>
            ) : null}
            {advance ? (
              <ArcadeButton
                size="sm"
                variant={advance.paused ? "mint" : "neutral"}
                data-testid="host-advance-pause"
                data-pace-locked={lock}
                disabled={!online || !!advanceTap.blocked}
                aria-describedby={advanceTap.blocked ? "rr-hostbar-advance-why" : undefined}
                onClick={show ? hostAdvanceClick(advanceTap, show.version, gate, send) : undefined}
              >
                {advance.paused ? "▶ Resume auto-next" : "⏸ Hold auto-next"}
              </ArcadeButton>
            ) : null}
            {advanceTap.blocked === "room" ? (
              <span className="rr-hostbar-why" id="rr-hostbar-advance-why" data-testid="host-room-paused">
                The room is paused: ▶ Resume room restarts the countdown.
              </span>
            ) : null}
            {laptopPause ? (
              <span className="rr-hostbar-why" id="rr-hostbar-advance-why" data-testid="host-laptop-pause">
                Paused on the laptop: resume it there.
              </span>
            ) : null}
          </div>
        ) : null}
        {chips.length ? (
          <nav className="rr-hostbar-jump" aria-label="Jump to round" data-testid="host-round-jumper">
            {chips.map((c) => (
              <button
                key={c.index}
                type="button"
                className={`rr-hostbar-chip${c.current ? " is-current" : ""}`}
                aria-current={c.current ? "step" : undefined}
                aria-label={`Jump to round ${c.label}`}
                disabled={c.current || !online}
                data-jump-round={c.index}
                data-pace-locked={lock}
                onClick={tap(c.msg)}
              >
                {c.label}
              </button>
            ))}
          </nav>
        ) : null}
        {acts.length ? (
          <nav className="rr-hostbar-jump rr-hostbar-acts" aria-label="Jump to act" data-testid="host-act-jumper">
            {acts.map((c) => {
              const armed = armedAct === c.key;
              return (
                <button
                  key={c.phase}
                  type="button"
                  className={`rr-hostbar-chip${c.current ? " is-current" : ""}${armed ? " is-armed" : ""}`}
                  aria-current={c.current ? "step" : undefined}
                  aria-label={armed ? `Tap again to jump to ${c.title}` : `Jump to ${c.title}`}
                  disabled={c.current || !online}
                  data-jump-act={c.phase}
                  data-armed={armed || undefined}
                  data-pace-locked={lock}
                  onClick={() => confirmAct(c.key, () => tapAct(c.msg))}
                >
                  {armed ? "Sure?" : c.label}
                </button>
              );
            })}
          </nav>
        ) : null}
        {armedChip ? (
          <p className="rr-hostbar-line" role="status" data-testid="host-act-confirm">
            Tap “Sure?” to leave this act for {armedChip.title}.
          </p>
        ) : null}
        {feud ? (
          <section className="rr-hostbar-game" aria-label="Family Feud controls" data-testid="host-feud" data-stage={feud.stage}>
            <p className="rr-hostbar-line">{feudHostLine(feud, nameOf)}</p>
            {feud.stage === "faceoff" ? <RepSwap show={show} reps={feud} prefix="host-feud" nameOf={nameOf} sendShow={gatedSend} locked={locked} disabled={!online} /> : null}
            {(() => {
              const tiles = feudFlipButtons(show, hostKey);
              if (!tiles.some((t) => t.answer)) {
                return (
                  <div className="rr-hostbar-tiles" role="group" aria-label="Flip a tile by number">
                    {tiles.map((t) => (
                      <button key={t.tile} type="button" className="rr-hostbar-tile" data-tile={t.tile} data-pace-locked={lock} disabled={t.disabled || !online} onClick={tap(t.msg)}>
                        {t.label}
                      </button>
                    ))}
                  </div>
                );
              }
              return (
                <ol className="rr-hostbar-answers" aria-label="Board answers: tap the one they said to flip it" data-testid="host-feud-answers">
                  {tiles.map((t) => (
                    <li key={t.tile}>
                      <button
                        type="button"
                        className={`rr-hostbar-answer${t.revealed ? " is-revealed" : ""}`}
                        data-tile={t.tile}
                        data-revealed={t.revealed || undefined}
                        data-pace-locked={lock}
                        disabled={t.disabled || !online}
                        aria-label={`${t.revealed ? "Already on the board" : "Flip"} #${t.tile + 1}: ${t.answer?.label ?? "?"} (${t.answer?.points ?? "?"})`}
                        onClick={tap(t.msg)}
                      >
                        <b>{t.revealed ? "✓" : t.tile + 1}</b>
                        <span>{t.answer?.label ?? "?"}</span>
                        <em>{t.answer?.points ?? ""}</em>
                      </button>
                    </li>
                  ))}
                </ol>
              );
            })()}
            <div className="rr-hostbar-row" role="group" aria-label="Board controls">
              {feudHostButtons(show, feud)
                .filter((b) => isHostCommand(b.msg))
                .map((b) => (
                  <ArcadeButton key={b.id} size="sm" variant={b.variant} disabled={b.disabled || !online} data-feud-action={b.id} data-pace-locked={lock} onClick={tap(b.msg)}>
                    {b.label}
                  </ArcadeButton>
                ))}
            </div>
          </section>
        ) : null}
        {jeopardy ? (
          <section className="rr-hostbar-game" aria-label="Personal Jeopardy controls" data-testid="host-jeopardy" data-phase={jeopardy.phase}>
            <p className="rr-hostbar-line">{jeopardyHostLine(jeopardy, nameOf)}</p>
            {jeopardy.phase === "board" ? (
              <div className="rr-hostbar-jp" role="group" aria-label="Open a square" style={{ gridTemplateColumns: `repeat(${jeopardy.categories.length}, 1fr)` }}>
                {jeopardy.categories.map((cat, ci) =>
                  cat.clues.map((sq, row) => (
                    <button
                      key={`${ci}:${row}`}
                      type="button"
                      className="rr-hostbar-tile"
                      style={{ gridColumn: ci + 1, gridRow: row + 1 }}
                      data-testid="host-jeopardy-square"
                      data-category={ci}
                      data-row={row}
                      disabled={sq.solved || !online}
                      data-pace-locked={lock}
                      aria-label={`${cat.title} for ${sq.value}`}
                      onClick={tap({ type: "show-jeopardy-pick", category: ci, row, expectVersion: show.version })}
                    >
                      {sq.solved ? "—" : sq.value}
                    </button>
                  )),
                )}
              </div>
            ) : null}
            {jeopardy.active && jeopardy.phase !== "board" && jeopardy.phase !== "done" ? (
              <p className="rr-hostbar-secret" data-testid="host-jeopardy-answer">
                <span>Answer (host eyes only)</span>
                <b>{online ? (jeopardyHostAnswer(show, hostKey) ?? jeopardy.revealedAnswer ?? "Syncing the answer…") : "Reconnecting…"}</b>
              </p>
            ) : null}
            {jeopardy.phase === "clue" ? <RepSwap show={show} reps={jeopardy} prefix="host-jeopardy" nameOf={nameOf} sendShow={gatedSend} locked={locked} disabled={!online} /> : null}
            <div className="rr-hostbar-row" role="group" aria-label="Jeopardy controls">
              {jeopardyHostButtons(show, jeopardy)
                .filter((b) => isHostCommand(b.msg))
                .map((b) => (
                  <ArcadeButton
                    key={b.testId}
                    size="sm"
                    variant={b.variant}
                    data-testid={b.testId.replace(/^gm-/, "host-")}
                    data-pace-locked={lock}
                    disabled={!online}
                    onClick={tap(b.msg)}
                  >
                    {b.label}
                  </ArcadeButton>
                ))}
            </div>
          </section>
        ) : null}
        {bingo && steps ? (
          <section className="rr-hostbar-game" aria-label="Goal Bingo controls" data-testid="host-bingo">
            <p className="rr-hostbar-line">
              <strong>{bingo.bingoSpotlight.memberName}</strong> · card {bingo.bingoSpotlight.memberIndex + 1}/{bingo.bingoSpotlight.totalMembers} · {bingo.bingoSpotlight.revealedLines} line
              {bingo.bingoSpotlight.revealedLines === 1 ? "" : "s"}
            </p>
            {walk ? (
              <div className="rr-hostbar-row" role="group" aria-label="Goal walk" data-testid="host-goal-walk" data-paused={String(walk.paused)}>
                <span className="rr-hostbar-why">🥁 {walk.line}</span>
                <ArcadeButton size="sm" variant={walk.paused ? "mint" : "neutral"} data-testid="host-goal-walk-pause" data-pace-locked={lock} disabled={!online || laptopPause || !!room?.paused} onClick={tap(walk.pause)}>
                  {walk.paused ? "▶ Resume walk" : "⏸ Hold walk"}
                </ArcadeButton>
              </div>
            ) : null}
            <div className="rr-hostbar-row" role="group" aria-label="Stamp the card">
              {steps.nextRow ? (
                <ArcadeButton size="sm" variant="sunbeam" data-testid="host-bingo-next-row" data-pace-locked={lock} disabled={!online} onClick={tap(steps.nextRow)}>
                  Next row ⏬
                </ArcadeButton>
              ) : null}
              {steps.stampAll ? (
                <ArcadeButton size="sm" variant="mint" data-testid="host-bingo-stamp-all" data-pace-locked={lock} disabled={!online} onClick={tap(steps.stampAll)}>
                  Stamp all ✓
                </ArcadeButton>
              ) : null}
              <ArcadeButton size="sm" variant="sky" data-testid="host-bingo-next-card" data-pace-locked={lock} disabled={!online} onClick={tap(steps.nextMember)}>
                Next card →
              </ArcadeButton>
            </div>
            <div className="rr-hostbar-bingo" role="group" aria-label="Spotlight a square on the TV">
              {bingo.bingoSpotlight.cells.map((c) => (
                <button
                  key={c.index}
                  type="button"
                  className={`rr-hostbar-tile${c.state !== "hidden" ? " is-shown" : ""}${bingo.bingoSpotlight.spotlightCell === c.index ? " is-spot" : ""}`}
                  data-cell={c.index}
                  data-pace-locked={lock}
                  disabled={!online}
                  aria-pressed={bingo.bingoSpotlight.spotlightCell === c.index}
                  aria-label={`Square ${c.index + 1}${c.freeSpace ? " (free space)" : ""}: spotlight on TV`}
                  onClick={tap(bingoMessage({ action: "spotlight_cell", cellIndex: c.index }, bingo.version))}
                >
                  {bingoCellMark(c)}
                </button>
              ))}
            </div>
          </section>
        ) : null}
        <p className="rr-hostbar-fair" data-testid="host-fairness">
          {HOST_FAIRNESS_NOTE}
        </p>
        {room && sendRoom ? (
          <details className="rr-hostbar-roomwrap" data-testid="host-room-toggle">
            <summary>🏠 Room: QR, join code, sounds, roster</summary>
            <HostRoomControls room={room} online={online} sendRoom={sendRoom} refusals={refusals} />
          </details>
        ) : null}
      </div>
    );
  }

  return (
    <aside ref={ref} className={`rr-hostbar${open ? " is-open" : ""}`} aria-label="Host remote" data-testid="host-bar" data-online={online || undefined}>
      {panel}
      {notice ? (
        <p className="rr-hostbar-notice" role="status" data-testid="host-bar-notice">
          {notice}
        </p>
      ) : null}
      <div className="rr-hostbar-main" role="group" aria-label="Show pacing">
        <button type="button" className="rr-hostbar-side" data-testid="host-back" data-pace-locked={lock} disabled={!back || !online} aria-label="Back one round" onClick={back ? tap(back) : undefined}>
          ⏪
        </button>
        {primary ? (
          <ArcadeButton
            size="md"
            variant={primary.variant}
            className="rr-hostbar-primary"
            data-testid="host-pace"
            data-pace={primary.id}
            data-pace-locked={lock}
            disabled={!online}
            onClick={tap(primary.msg)}
          >
            {primary.label}
          </ArcadeButton>
        ) : (
          <span className="rr-hostbar-primary is-idle">{show && online ? "…" : "Reconnecting…"}</span>
        )}
        <button type="button" className="rr-hostbar-side" data-testid="host-skip" data-pace-locked={lock} disabled={!skip || !online} aria-label="Skip" onClick={skip ? tap(skip.msg) : undefined}>
          ⏭
        </button>
        <button
          type="button"
          className="rr-hostbar-side"
          data-testid="host-bar-toggle"
          aria-expanded={open}
          aria-controls="rr-hostbar-panel"
          aria-label={open ? "Hide host controls" : "More host controls"}
          data-has-more={hasMore || undefined}
          onClick={onToggle}
        >
          {open ? "▾" : "▴"}
        </button>
      </div>
    </aside>
  );
}

/**
 * The live bar for a paired phone: its own `/ws/host` socket (closed for good when the laptop revokes it).
 * The controls stay off until the socket's opening snapshot arrives (a reconnect never acts on the
 * show it remembers), and a reconnecting bar re-checks the pairing, so a revoke or a server restart drops the
 * bar cleanly instead of leaving it on "Reconnecting…"; the player's controller above it carries on.
 */
export function HostBar({ onRevoked, api }: { onRevoked: () => void; api: Pick<HostPhoneApi, "me"> }) {
  const [open, setOpen] = useState(readOpen);
  const [notice, setNotice] = useState<string | null>(null);
  const [refusals, setRefusals] = useState(0);
  const onMessage = useCallback((msg: RoomServerMessage) => {
    if (msg.type === "error" && !QUIET_ERRORS.has(msg.code)) setNotice(msg.message);
    if (msg.type === "error" && msg.code === "stale_version") setRefusals((n) => n + 1);
    if (msg.type === "show-state") setNotice(null);
  }, []);
  const host = useHostChannel({ onMessage });
  useEffect(() => {
    if (host.revoked) onRevoked();
  }, [host.revoked, onRevoked]);
  useEffect(() => (host.status === "reconnecting" ? watchPairing(api, onRevoked) : undefined), [host.status, api, onRevoked]);
  const send = useCallback((msg: ShowGmClientMessage) => isHostCommand(msg) && host.send(msg), [host]);
  const sendRoom = useCallback((msg: HostRoomMessage) => host.send(msg), [host]);
  const sendAct = useCallback((msg: HostActMessage) => host.send(msg), [host]);
  return (
    <HostBarView
      show={host.show}
      room={host.snapshot}
      online={host.status === "live" && host.synced}
      send={send}
      sendRoom={sendRoom}
      sendAct={sendAct}
      hostKey={host.hostKey}
      notice={notice}
      refusals={refusals}
      open={open}
      onToggle={() =>
        setOpen((o) => {
          writeOpen(!o);
          return !o;
        })
      }
    />
  );
}

type HostState = "checking" | "player" | "host" | "revoked";

/**
 * `/play`'s host state plus the generation of its host connection. Every successful redeem starts a new
 * generation (a fresh `/ws/host` with the new cookie), and a `kicked` from an older generation's socket (the
 * pairing this tab just replaced) is ignored, so it can't undo the re-pair.
 */
export interface HostShellState {
  mode: HostState;
  gen: number;
}

export type HostShellAction = { type: "checked"; host: boolean } | { type: "paired"; host: boolean } | { type: "revoked"; gen: number } | { type: "dismiss" };

export function hostShellReducer(s: HostShellState, a: HostShellAction): HostShellState {
  switch (a.type) {
    case "checked":
      return { ...s, mode: a.host ? "host" : "player" };
    case "paired":
      return { mode: a.host ? "host" : "player", gen: s.gen + 1 };
    case "revoked":
      return a.gen === s.gen && s.mode === "host" ? { ...s, mode: "revoked" } : s;
    case "dismiss":
      return { ...s, mode: "player" };
  }
}

/** `/play`'s pairing card: type the code `/gm` shows (or the QR filled it in). */
export function PairCard({ initialCode = "", busy, error, onPair, onCancel }: { initialCode?: string; busy: boolean; error: string | null; onPair: (code: string) => void; onCancel: () => void }) {
  const [code, setCode] = useState(initialCode);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.trim()) onPair(code.trim());
  };
  return (
    <form className="rr-hostbar rr-hostbar-pair" aria-label="Pair as host" data-testid="host-pair-card" onSubmit={submit}>
      <p className="rr-hostbar-head">
        <strong>🎤 Make this phone the host remote</strong>
      </p>
      <p className="rr-hostbar-line">Type the code shown on the laptop's /gm (home Wi-Fi only).</p>
      <div className="rr-hostbar-row">
        <ArcadeInput
          aria-label="Pairing code"
          data-testid="host-pair-code"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={12}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <ArcadeButton size="sm" variant="coral" type="submit" disabled={busy || !code.trim()} data-testid="host-pair-submit">
          PAIR
        </ArcadeButton>
        <ArcadeButton size="sm" variant="neutral" type="button" onClick={onCancel}>
          Not now
        </ArcadeButton>
      </div>
      {error ? (
        <p className="rr-hostbar-notice" role="alert" data-testid="host-pair-error">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function pairError(e: unknown): string {
  const status = typeof e === "object" && e && "status" in e ? (e as { status: number }).status : 0;
  if (status === 404 || status === 403) {
    return status === 404
      ? "Open the home Wi-Fi link (the laptop's address, port 3001) to pair; the public link can't."
      : "That code didn't work (they last 2 minutes and work once). Make a new one on the laptop.";
  }
  if (status === 429) return "Too many tries. Wait a minute, then ask the laptop for a new code.";
  return friendlyError(e);
}

/**
 * Wraps `/play`: checks whether this phone is the paired host (its HttpOnly cookie), redeems a `#pair=CODE`
 * from the `/gm` QR (then wipes it from the address bar), and pins the host bar under the player's controller.
 */
export function HostShell({ children, api: given }: { children: ReactNode; api?: HostPhoneApi }) {
  const [api] = useState(() => given ?? createHostPhoneApi());
  const [hash, setHash] = useState<PairHash>(() => (typeof window === "undefined" ? null : parsePairHash(window.location.hash)));
  const [{ mode: state, gen }, dispatch] = useReducer(hostShellReducer, { mode: "checking", gen: 0 });
  const [pairing, setPairing] = useState<{ code: string } | null>(hash && "manual" in hash ? { code: "" } : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pair = useCallback(
    (code: string) => {
      setBusy(true);
      setError(null);
      api.pair({ code, label: phoneLabel(navigator.userAgent) }).then(
        (r) => {
          setBusy(false);
          setPairing(null);
          dispatch({ type: "paired", host: r.host });
        },
        (e: unknown) => {
          setBusy(false);
          setError(pairError(e));
          setPairing({ code: "" });
        },
      );
    },
    [api],
  );

  useEffect(() => {
    // The code must not linger in the address bar, history or a screenshot.
    if (hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    if (hash && "code" in hash) {
      pair(hash.code);
      return;
    }
    const ctl = new AbortController();
    api.me(ctl.signal).then(
      (r) => dispatch({ type: "checked", host: r.host }),
      () => dispatch({ type: "checked", host: false }),
    );
    return () => ctl.abort();
  }, [api, hash, pair]);

  // A QR scanned while /play is already open only changes the hash.
  useEffect(
    () =>
      subscribePairHash(window, (h) => {
        if ("manual" in h) setPairing({ code: "" });
        setHash(h);
      }),
    [],
  );

  const onRevoked = useCallback(() => dispatch({ type: "revoked", gen }), [gen]);

  return (
    <>
      {children}
      {state === "host" ? <HostBar key={gen} onRevoked={onRevoked} api={api} /> : null}
      {state === "revoked" ? (
        <p className="rr-hostbar rr-hostbar-gone" role="status" data-testid="host-revoked">
          This phone is no longer the host remote. Pair it again from /gm on the laptop.
          <button type="button" className="rr-hostbar-side" aria-label="Dismiss" onClick={() => dispatch({ type: "dismiss" })}>
            ✕
          </button>
        </p>
      ) : null}
      {pairing && state !== "host" ? <PairCard initialCode={pairing.code} busy={busy} error={error} onPair={pair} onCancel={() => setPairing(null)} /> : null}
    </>
  );
}
