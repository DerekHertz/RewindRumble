/**
 * Act 5 props, field-for-field with `TvActProps<"act5_wrapped_bingo">` and `PlayActProps<"act5_wrapped_bingo">`
 * from the Wave 2 act-module contract. Declared here (not imported from `../types`) so this folder builds on
 * its own while the shared shell lands in parallel; `registry.ts` registers `wrappedBingoModule` without a cast.
 */
import type { LobbyPlayer, LobbySnapshot, ShowReaction, ShowRoomClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";

export type WrappedBingoShow = Extract<ShowStateSnapshot, { phase: "act5_wrapped_bingo" }>;
export type WrappedBingoStep = WrappedBingoShow["step"];
/** Act 5's intro and its Goal Count Guess steps (DER-78): everything but the Bingo spotlight. */
export type GoalGuessShow = Exclude<WrappedBingoShow, { step: "bingo_spotlight" }>;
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
  /** `false` when the phone is reconnecting and the message was dropped: let the player try again. */
  sendShow: (msg: ShowRoomClientMessage) => boolean;
}

/** What the shell hands the Goal Bingo cheer bar it mounts above the Chaos Controller. */
export type BingoCheerBarProps = Pick<WrappedBingoPlayProps, "show" | "seatId" | "simpleMode" | "sendShow">;
