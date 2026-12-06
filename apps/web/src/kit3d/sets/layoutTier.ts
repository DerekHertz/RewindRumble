/**
 * #99 fix round 2: which deck tier a set's furniture and answer rugs are laid out for.
 *
 * The deck grows the moment a guest joins (`LobbyScene`), but a set keeps the layout it loaded with until the
 * next set swap, as on master: furniture never moves under a crowd standing on, in or beside it. A layout made for
 * a smaller tier stays valid on a bigger deck, because decks only grow outward from the fixed back-right corner.
 */
import { deckLayout, type DeckLayout } from "../Island";
import type { StageSetId } from "./cue";

/** The set on screen and the tier its layout was made for. */
export interface SetTier {
  readonly set: StageSetId;
  readonly scale: number;
}

/** `prev` while the same set stays up; a new set takes the deck tier on screen as it loads. */
export function setTier(prev: SetTier | null, set: StageSetId, scale: number): SetTier {
  return prev && prev.set === set ? prev : { set, scale };
}

/**
 * The two decks a mounted set uses: `deck` is the live deck (planks, posts, island colliders, camera bounds) with
 * the lobby living room still where `tier` put it; `layout` is the tier every act set's props and rugs are built on.
 */
export function stageDecks(tier: SetTier, scale: number): { deck: DeckLayout; layout: DeckLayout } {
  return { deck: deckLayout(scale, tier.scale), layout: deckLayout(tier.scale) };
}
