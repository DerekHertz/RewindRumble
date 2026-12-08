/**
 * Pure Act 4 rules shared by the TV stage and the phone view. Mirrors the server's #112 Sync Squads
 * (`crates/server/src/show.rs`, `SyncSquads`): squads of 2-3 phones each get one big control, and a task
 * succeeds only when every member acts inside the squad's sync window. The server decides; phones only press.
 */
import { HOLD_MS, PUMP_TAPS, SWITCH_COUNT } from "./gestures";
import type { ControlKind, CoopSquad, CoopState, CoopTank, CoopWaiting, LobbyPlayer, LobbySnapshot, ShowRoomClientMessage } from "@rewind-rumble/protocol";

export const CONTROL_KINDS: readonly ControlKind[] = ["lever", "button", "crank", "hold", "pump", "switches", "slider"];

/** The one word on the phone's control. */
export const CONTROL_LABEL: Record<ControlKind, string> = {
  lever: "PULL!",
  button: "TAP!",
  crank: "SPIN!",
  hold: `HOLD ${HOLD_MS / 1000}s!`,
  pump: `PUMP ${PUMP_TAPS}×!`,
  switches: `FLIP ${SWITCH_COUNT}!`,
  slider: "SLIDE!",
};

/** The TV's big call for a squad's task. */
export const CONTROL_CALL: Record<ControlKind, string> = {
  lever: "PULL THE LEVER!",
  button: "SMASH THE BUTTON!",
  crank: "SPIN THE CRANK!",
  hold: `HOLD THE PAD ${HOLD_MS / 1000}s!`,
  pump: `PUMP IT ${PUMP_TAPS}×!`,
  switches: `FLIP ALL ${SWITCH_COUNT}!`,
  slider: "SLIDE RIGHT!",
};

/** The TV's icon for each control (the phone draws the real toy). */
export const CONTROL_ICON: Record<ControlKind, string> = {
  lever: "🕹️",
  button: "🔴",
  crank: "⚙️",
  hold: "✋",
  pump: "⛽",
  switches: "🎚️",
  slider: "⚡",
};

/** The phone control's word once this phone acted, during the miss beat and during the cheer. */
export const ACTED_LABEL = "✓";
export const SPUTTER_LABEL = "PFFT!";
export const SUCCESS_LABEL = "YES!";

/** #112 intro, on the TV and every phone. */
export const INTRO_LINE = "Find your squad on the TV. When your faces light up, do it TOGETHER!";
export const INTRO_PICTURE = "📱🐸 + 📱🦊 → 💥 → 🚀";

/** Faces for squad members, one per seat in join order (unique up to 16 players). */
const FACES = ["🐸", "🦊", "🐼", "🐵", "🦄", "🐯", "🐨", "🐷", "🐙", "🐔", "🐶", "🐱", "🐰", "🐻", "🐮", "🐲"] as const;

/** The face the TV and the phones show for `seatId`: by join order, or by a hash for a seat no longer listed. */
export function faceFor(seatId: string, players: readonly Pick<LobbyPlayer, "memberId">[]): string {
  const i = players.findIndex((p) => p.memberId === seatId);
  if (i >= 0) return FACES[i % FACES.length]!;
  let h = 0;
  for (const ch of seatId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FACES[h % FACES.length]!;
}

export function squadsOf(state: CoopState): CoopSquad[] {
  return state.squads ?? [];
}

/**
 * A squad member's face on the TV: `go` (lit: the squad is open and it has not pressed yet), `in` (it pressed,
 * or the squad succeeded) or `wait` (dimmed during the miss beat before the retry).
 */
export function faceState(squad: Pick<CoopSquad, "phase">, member: Pick<CoopSquad["members"][number], "acted">): "go" | "in" | "wait" {
  if (squad.phase === "sputter") return "wait";
  return squad.phase === "success" || member.acted ? "in" : "go";
}

/** The squad this seat is in right now (a seat is in at most one). */
export function mySquad(state: CoopState, seatId: string): CoopSquad | undefined {
  return squadsOf(state).find((q) => q.members.some((m) => m.seatId === seatId));
}

/** "Your squad: 🐸 Aunt Ann + 🦊 Grandpa Bob" — the phone's only line besides its control's label. */
export function squadLine(squad: Pick<CoopSquad, "members">, players: readonly Pick<LobbyPlayer, "memberId">[]): string {
  return `Your squad: ${squad.members.map((m) => `${faceFor(m.seatId, players)} ${m.name}`).join(" + ")}`;
}

/** This phone's one action for `squad`, scoped to the Mission Control visit and the attempt it was made in. */
export function squadInput(squad: Pick<CoopSquad, "id" | "attempt">, missionVisit: number): ShowRoomClientMessage {
  return { type: "show-coop-input", stage: "switchboard", controlId: squad.id, value: true, missionVisit, attempt: squad.attempt };
}

export const MASH_INPUT: ShowRoomClientMessage = { type: "show-coop-input", stage: "vault", controlId: "mash", value: true };

/** Tells the server this phone is in Simple Mode (a squad with a Simple phone gets the long sync window). */
export function playModeInput(simple: boolean): ShowRoomClientMessage {
  return { type: "show-play-mode", simple };
}

/** One press per squad attempt per visit: the key a phone remembers after sending. */
export function pressKey(missionVisit: number, squad: Pick<CoopSquad, "id" | "attempt">): string {
  return `${missionVisit}:${squad.id}:${squad.attempt}`;
}

/**
 * Whether this phone's control is live: its squad is open, it has not acted in this attempt, and it has not
 * already sent for this attempt (`sent`: the `pressKey` of its last send, before the server's frame says so).
 */
export function canPress(squad: CoopSquad, seatId: string, missionVisit: number, sent: string | null): boolean {
  const me = squad.members.find((m) => m.seatId === seatId);
  return !!me && !me.acted && squad.phase === "open" && sent !== pressKey(missionVisit, squad);
}

/** How much of the sync window is left once someone acted (0-1), or `null` while nobody has. */
export function windowFraction(squad: Pick<CoopSquad, "windowMs" | "windowLeftMs">): number | null {
  if (squad.windowLeftMs === undefined || squad.windowMs <= 0) return null;
  return Math.min(1, Math.max(0, squad.windowLeftMs / squad.windowMs));
}

/** Fuel 0-100. */
export function fuelOf(state: CoopState): number {
  return Math.min(100, Math.max(0, Math.round(state.fuel ?? state.power)));
}

/** #95: the seats the tank still waits on (each has to be in one successful squad). Empty once everyone has. */
export function waitingOn(state: CoopState): CoopWaiting[] {
  return state.waitingOn ?? [];
}

/** "Waiting on: Derek, Nana Bot" (the first `max` names, then "+N more"); empty when no one is missing. */
export function waitingLine(state: CoopState, max = 3): string {
  const names = waitingOn(state).map((w) => w.name);
  if (names.length === 0) return "";
  const shown = names.slice(0, max).join(", ");
  return `Waiting on: ${shown}${names.length > max ? ` +${names.length - max} more` : ""}`;
}

/** #98: the server's tank state, the one thing every tank cue (TV, phones, GM) reads. */
export function tankOf(state: CoopState): CoopTank {
  return state.tank ?? (state.advancing ? "full" : "filling");
}

/** The fuel is all in but the tank is held (frozen at 99%) for the seats in `waitingOn`. */
export function heldForCrew(state: CoopState): boolean {
  return tankOf(state) === "held";
}

/** At most one sputter sound this often, so a struggling room is not drowned in them (cheers are never held back). */
export const SPUTTER_SFX_GAP_MS = 3000;

export function sputterSfxDue(lastAt: number | null, now: number): boolean {
  return lastAt === null || now - lastAt >= SPUTTER_SFX_GAP_MS;
}

export function percent(n: number, of: number): number {
  return of > 0 ? Math.round(Math.min(1, Math.max(0, n / of)) * 100) : 0;
}

export function vaultPercent(state: CoopState): number {
  return percent(state.vaultCharge, state.vaultTarget);
}

export function wasForced(state: CoopState): boolean {
  return state.switchboardForced || state.launchForced;
}

/** No point values: a replayed Act 4 grants none, and `CoopState` does not say whether this is a replay. */
export function bonusLine(state: CoopState): string {
  return wasForced(state) ? "Half bonus for everyone who helped!" : "Bonus points for everyone who helped!";
}

export function findPlayer(snapshot: LobbySnapshot, seatId: string | undefined): LobbyPlayer | undefined {
  return seatId ? snapshot.players.find((p) => p.memberId === seatId) : undefined;
}

export function seatName(snapshot: LobbySnapshot, seatId: string | undefined, membersById?: Record<string, { name: string }>): string {
  if (!seatId) return "Anyone";
  return findPlayer(snapshot, seatId)?.name ?? membersById?.[seatId]?.name ?? "Someone";
}
