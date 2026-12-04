/**
 * The shared Wave 2 act contract (`.agents/contracts/act-modules.md`): every act exports a `/tv` stage and a
 * `/play` view with exactly these props, and registers one `ActModule` in `registry.ts`.
 */
import type { ComponentType } from "react";
import type {
  LobbyPlayer,
  LobbySnapshot,
  ShowPhase,
  ShowReaction,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";

/**
 * A seat on the TV (roster member or guest). The contract calls it `LobbyMember`; the protocol's name is
 * `LobbyPlayer`, so acts import this alias from here.
 */
export type LobbyMember = LobbyPlayer;

export interface TvReactionBurst {
  id: number;
  memberId: string;
  name: string;
  reaction: ShowReaction;
  at: number;
}

export interface TvActProps<P extends ShowStateSnapshot["phase"] = ShowStateSnapshot["phase"]> {
  show: Extract<ShowStateSnapshot, { phase: P }>;
  snapshot: LobbySnapshot;
  membersById: Record<string, LobbyMember>;
  reactions: TvReactionBurst[];
}

export interface PlayActProps<P extends ShowStateSnapshot["phase"] = ShowStateSnapshot["phase"]> {
  show: Extract<ShowStateSnapshot, { phase: P }>;
  snapshot: LobbySnapshot;
  seatId: string;
  simpleMode: boolean;
  /** Latest accepted answer for the active round (if any). */
  acceptedRoundId: string | null;
  /** `false` when the phone is reconnecting and the message was dropped: let the player try again. */
  sendShow: (msg: ShowRoomClientMessage) => boolean;
}

/** Every phase that is an act (the lobby is the shell itself). */
export type ActPhase = Exclude<ShowPhase, "lobby">;

export interface ActModule<P extends ActPhase = ActPhase> {
  phase: P;
  /** TV header and phone banner, e.g. `"Act 1 · Receipts!"`. */
  title: string;
  TvStage: ComponentType<TvActProps<P>>;
  PlayView: ComponentType<PlayActProps<P>>;
  /**
   * Whether the phone needs the whole screen for this act right now. Defaults to the quiz rule: only while a
   * round is open and this seat has not locked in. Everything else shows the Chaos Controller (D-18).
   */
  playFocus?: (props: Omit<PlayActProps<P>, "sendShow" | "simpleMode" | "snapshot">) => boolean;
  /**
   * Optional strip the shell mounts right above the Chaos Controller during a reveal step (e.g. Act 3's
   * 🔥 / 👏 reactions), so reveal-time buttons never cover or replace the controller.
   */
  RevealBar?: ComponentType<PlayActProps<P>>;
  /**
   * This seat's own line on a reveal (e.g. Act 3's "It was Aunt Maya!"). The phone is on the Chaos Controller
   * then, so the shell's status banner says it in place of the generic "Answer's on the TV!".
   */
  revealLine?: (show: Extract<ShowStateSnapshot, { phase: P }>, seatId: string) => string | null;
}

/**
 * Header text for every act, registered or not. Lives here (not in `registry.ts`) so `/gm` can name acts
 * without pulling every act's stage and CSS into its bundle.
 */
export const ACT_TITLES: Record<ActPhase, string> = {
  act1_receipts: "Act 1 · Receipts!",
  act2_freeze_frame: "Act 2 · Freeze Frame!",
  act3_hot_seat: "Act 3 · Hot Seat!",
  act4_save_2026: "Act 4 · Save 2026!",
  act5_wrapped_bingo: "Act 5 · Family Wrapped!",
  finale_awards: "Finale · The 2026 Wrapped Awards!",
};
