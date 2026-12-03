/**
 * Act 4 props, field-for-field with `TvActProps<"act4_save_2026">` and `PlayActProps<"act4_save_2026">`
 * from the Wave 2 act-module contract. They are declared here (not imported from `../types`) so this
 * folder builds on its own while the shared shell lands in parallel; `registry.ts` can register
 * `save2026Module` against the shared types without a cast.
 *
 * `membersById` is typed by the one field this act reads, so it accepts whatever member record the
 * shell passes (a wider record is assignable to a narrower prop under strict function types).
 */
import type { LobbySnapshot, ShowReaction, ShowRoomClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";

export type Save2026Show = Extract<ShowStateSnapshot, { phase: "act4_save_2026" }>;
export type Save2026Step = Save2026Show["step"];

export interface Save2026ReactionBurst {
  id: number;
  memberId: string;
  name: string;
  reaction: ShowReaction;
  at: number;
}

export interface Save2026TvProps {
  show: Save2026Show;
  snapshot: LobbySnapshot;
  membersById: Record<string, { name: string }>;
  reactions: Save2026ReactionBurst[];
}

export interface Save2026PlayProps {
  show: Save2026Show;
  snapshot: LobbySnapshot;
  seatId: string;
  simpleMode: boolean;
  /** Act 4 has no answer rounds; kept for the shared contract. */
  acceptedRoundId: string | null;
  /** Returns `false` when the socket is down and the message was dropped. */
  sendShow: (msg: ShowRoomClientMessage) => boolean | void;
}
