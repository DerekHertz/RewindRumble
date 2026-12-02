/**
 * Finale props, field-for-field with `TvActProps<"finale_awards">` and `PlayActProps<"finale_awards">` from the
 * Wave 2 act-module contract. Declared here (not imported from `../types`) so this folder builds on its own
 * while the shared shell lands in parallel; `registry.ts` registers `finaleModule` without a cast.
 */
import type { LobbyPlayer, LobbySnapshot, ShowReaction, ShowRoomClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";

export type FinaleShow = Extract<ShowStateSnapshot, { phase: "finale_awards" }>;

export interface FinaleReactionBurst {
  id: number;
  memberId: string;
  name: string;
  reaction: ShowReaction;
  at: number;
}

export interface FinaleTvProps {
  show: FinaleShow;
  snapshot: LobbySnapshot;
  membersById: Record<string, LobbyPlayer>;
  reactions: FinaleReactionBurst[];
}

export interface FinalePlayProps {
  show: FinaleShow;
  snapshot: LobbySnapshot;
  seatId: string;
  simpleMode: boolean;
  /** The finale has no answer rounds; kept for the shared contract. */
  acceptedRoundId: string | null;
  /** `false` when the phone is reconnecting and the message was dropped: let the player try again. */
  sendShow: (msg: ShowRoomClientMessage) => boolean;
}

export type FinaleFocusProps = Pick<FinalePlayProps, "show" | "seatId" | "acceptedRoundId">;
