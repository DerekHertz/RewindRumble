/**
 * Local mirrors of the Wave 2 act-module contract (`.agents/contracts/act-modules.md`).
 * PR-C1 owns `apps/web/src/acts/types.ts`; these aliases only *require* the fields Act 3 reads,
 * so the shell's `TvActProps<"act3_hot_seat">` / `PlayActProps<"act3_hot_seat">` are assignable
 * to them field for field and `registry.ts` can register `hotSeatModule` with no casts.
 */
import type {
  LobbyRosterChoice,
  LobbySnapshot,
  ShowReaction,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";

export type HotSeatShow = Extract<ShowStateSnapshot, { phase: "act3_hot_seat" }>;
export type HotSeatOpenShow = Extract<HotSeatShow, { step: "vote" }>;
export type HotSeatRevealShow = Extract<HotSeatShow, { step: "reveal" }>;

/** The slice of a lobby member Act 3 draws: both `LobbyPlayer` and `LobbyRosterChoice` satisfy it. */
export type HotSeatMember = Pick<LobbyRosterChoice, "memberId" | "name" | "avatar">;

/** Same shape as the shell's `TvReactionBurst`. */
export interface HotSeatReactionBurst {
  id: number;
  memberId: string;
  name: string;
  reaction: ShowReaction;
  at: number;
}

export interface HotSeatTvProps {
  show: HotSeatShow;
  snapshot: LobbySnapshot;
  membersById: Record<string, HotSeatMember>;
  reactions: HotSeatReactionBurst[];
}

export interface HotSeatPlayProps {
  show: HotSeatShow;
  snapshot: LobbySnapshot;
  seatId: string;
  simpleMode: boolean;
  /** Latest accepted answer for the active round (if any). */
  acceptedRoundId: string | null;
  /** `false` means the socket dropped the message; a shell that returns nothing is also accepted. */
  sendShow: (msg: ShowRoomClientMessage) => boolean | void;
}
