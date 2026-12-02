/**
 * Act 5 props, field-for-field with `TvActProps<"act5_wrapped_bingo">` and `PlayActProps<"act5_wrapped_bingo">`
 * from the Wave 2 act-module contract. Declared here (not imported from `../types`) so this folder builds on
 * its own while the shared shell lands in parallel; `registry.ts` registers `wrappedBingoModule` without a cast.
 */
import type { LobbyPlayer, LobbySnapshot, ShowReaction, ShowRoomClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";

export type WrappedBingoShow = Extract<ShowStateSnapshot, { phase: "act5_wrapped_bingo" }>;
export type WrappedBingoStep = WrappedBingoShow["step"];
export type OverUnderShow = Exclude<WrappedBingoShow, { step: "bingo_spotlight" }>;
export type SpotlightShow = Extract<WrappedBingoShow, { step: "bingo_spotlight" }>;

export interface WrappedBingoReactionBurst {
  id: number;
  memberId: string;
  name: string;
  reaction: ShowReaction;
  at: number;
}

export interface WrappedBingoTvProps {
  show: WrappedBingoShow;
  snapshot: LobbySnapshot;
  membersById: Record<string, LobbyPlayer>;
  reactions: WrappedBingoReactionBurst[];
}

export interface WrappedBingoPlayProps {
  show: WrappedBingoShow;
  snapshot: LobbySnapshot;
  seatId: string;
  simpleMode: boolean;
  /** Latest accepted answer for the active round (if any). */
  acceptedRoundId: string | null;
  sendShow: (msg: ShowRoomClientMessage) => void;
}

/** What the shell's `playFocus` hook is handed (`PlayActProps` minus `sendShow`, `simpleMode`, `snapshot`). */
export type WrappedBingoFocusProps = Pick<WrappedBingoPlayProps, "show" | "seatId" | "acceptedRoundId">;
