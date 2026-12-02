/**
 * GM Studio → 2026 Bingo: unsaved-draft bookkeeping and async ordering, kept pure so the
 * race rules are unit-tested rather than buried in the component.
 *
 * - Every edit stamps its member's draft with a fresh revision; a save only clears the
 *   draft when no newer edit happened while the `PUT` was in flight.
 * - Responses are applied through a {@link BoardSequencer}: a stale full refresh can never
 *   overwrite a newer card, and an older save can never overwrite a newer one.
 */
import {
  computeBingoFamilyTotals,
  createEmptyBingoCells,
  type BingoBoardResponse,
  type BingoCard,
  type BingoCell,
  type SaveBingoCardResponse,
} from "@rewind-rumble/protocol";

export interface DraftContent {
  title: string;
  cells: BingoCell[];
}

/** An unsaved card; `rev` is unique per edit (from one monotonic counter). */
export interface Draft extends DraftContent {
  rev: number;
}

export type Drafts = Readonly<Record<string, Draft>>;

export function draftOf(card: BingoCard | undefined): DraftContent {
  return card ? { title: card.title, cells: structuredClone(card.cells) } : { title: "", cells: createEmptyBingoCells() };
}

export function putDraft(drafts: Drafts, memberId: string, content: DraftContent, rev: number): Drafts {
  return { ...drafts, [memberId]: { title: content.title, cells: content.cells, rev } };
}

function without(drafts: Drafts, memberId: string): Drafts {
  if (!(memberId in drafts)) return drafts;
  const { [memberId]: _gone, ...rest } = drafts;
  return rest;
}

/** After saving revision `savedRev`: drop the draft only if nothing was edited since. */
export function settleDraft(drafts: Drafts, memberId: string, savedRev: number | undefined): Drafts {
  return drafts[memberId] !== undefined && drafts[memberId].rev === savedRev ? without(drafts, memberId) : drafts;
}

/**
 * A proof upload succeeded: carry the new `mediaId` into the member's open draft (if any) so
 * the next save neither drops the photo nor trips `unknown_media`. Re-stamped with `rev` so an
 * older in-flight save can't clear the draft that now holds the photo.
 */
export function patchDraftMedia(drafts: Drafts, memberId: string, index: number, mediaId: string | undefined, rev: number): Drafts {
  const draft = drafts[memberId];
  if (!draft) return drafts;
  const cells = draft.cells.map((c, i) => {
    if (i !== index) return c;
    const { mediaId: _old, ...rest } = c;
    return mediaId ? { ...rest, mediaId } : rest;
  });
  return { ...drafts, [memberId]: { ...draft, cells, rev } };
}

/** Drafts of members who left the roster go too. Returns `drafts` itself when nothing changed. */
export function pruneDrafts(drafts: Drafts, memberIds: readonly string[]): Drafts {
  const keep = new Set(memberIds);
  const gone = Object.keys(drafts).filter((id) => !keep.has(id));
  return gone.reduce(without, drafts);
}

export function withSaved(board: BingoBoardResponse, res: SaveBingoCardResponse): BingoBoardResponse {
  const summaries = { ...board.summaries, [res.card.memberId]: res.summary };
  return { cards: { ...board.cards, [res.card.memberId]: res.card }, summaries, familyTotals: computeBingoFamilyTotals(summaries) };
}

export function withoutCard(board: BingoBoardResponse, memberId: string): BingoBoardResponse {
  const { [memberId]: _card, ...cards } = board.cards;
  const { [memberId]: _summary, ...summaries } = board.summaries;
  return { cards, summaries, familyTotals: computeBingoFamilyTotals(summaries) };
}

/**
 * A fresh board snapshot, except for the members in `keep`: their cards changed locally after
 * the snapshot was requested, so the current (newer) version wins.
 */
export function mergeSnapshot(snapshot: BingoBoardResponse, current: BingoBoardResponse | null, keep: readonly string[]): BingoBoardResponse {
  if (!current || keep.length === 0) return snapshot;
  const cards = { ...snapshot.cards };
  const summaries = { ...snapshot.summaries };
  for (const id of keep) {
    const card = current.cards[id];
    const summary = current.summaries[id];
    if (card && summary) {
      cards[id] = card;
      summaries[id] = summary;
    } else {
      delete cards[id];
      delete summaries[id];
    }
  }
  return { cards, summaries, familyTotals: computeBingoFamilyTotals(summaries) };
}

/** Opaque ticket from {@link BoardSequencer.begin}. */
export interface Ticket {
  readonly seq: number;
  /** How many patches had been applied when the request began. */
  readonly applied: number;
}

/** Orders board requests by a monotonic sequence number taken when each request begins. */
export class BoardSequencer {
  private seq = 0;
  private applied = 0;
  private latestSnapshot = 0;
  /** Per member: the seq of the newest patch applied, and the `applied` tick it landed at. */
  private patches = new Map<string, { seq: number; tick: number }>();

  begin(): Ticket {
    return { seq: ++this.seq, applied: this.applied };
  }

  /** Marks `ticket` as the newest full refresh (older ones in flight become stale). */
  beginSnapshot(): Ticket {
    const t = this.begin();
    this.latestSnapshot = t.seq;
    return t;
  }

  /**
   * A full refresh resolved. Null when a newer refresh was started (drop it); otherwise the
   * member ids patched since it began, whose current cards must survive the merge.
   */
  settleSnapshot(ticket: Ticket): string[] | null {
    if (ticket.seq !== this.latestSnapshot) return null;
    return [...this.patches].filter(([, p]) => p.tick > ticket.applied).map(([id]) => id);
  }

  /** A save / upload / delete for `memberId` resolved: apply it unless a newer one already was. */
  claimPatch(ticket: Ticket, memberId: string): boolean {
    const last = this.patches.get(memberId);
    if (last && last.seq > ticket.seq) return false;
    this.patches.set(memberId, { seq: ticket.seq, tick: ++this.applied });
    return true;
  }

  /** True while no request has begun after `ticket` (latest-wins for one-shot async work). */
  isLatest(ticket: Ticket): boolean {
    return ticket.seq === this.seq;
  }
}
