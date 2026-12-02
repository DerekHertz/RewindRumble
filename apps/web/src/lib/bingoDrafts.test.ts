import { describe, expect, it } from "vitest";
import { computeBingoFamilyTotals, computeBingoSummary, createEmptyBingoCells, type BingoBoardResponse, type BingoCard } from "@rewind-rumble/protocol";
import {
  BoardSequencer,
  draftOf,
  mergeSnapshot,
  patchDraftMedia,
  pruneDrafts,
  putDraft,
  settleDraft,
  withSaved,
  withoutCard,
  type Drafts,
} from "./bingoDrafts";

function card(memberId: string, text: string, mediaId?: string): BingoCard {
  const cells = createEmptyBingoCells();
  cells[0] = { text, completed: true, ...(mediaId ? { mediaId } : {}) };
  return { memberId, title: `${memberId}'s card`, cells, updatedAt: "2026-12-01T00:00:00Z" };
}

function boardOf(...cards: BingoCard[]): BingoBoardResponse {
  const summaries = Object.fromEntries(cards.map((c) => [c.memberId, computeBingoSummary(c.cells)]));
  return { cards: Object.fromEntries(cards.map((c) => [c.memberId, c])), summaries, familyTotals: computeBingoFamilyTotals(summaries) };
}

const saved = (c: BingoCard) => ({ card: c, summary: computeBingoSummary(c.cells) });

describe("draft revisions", () => {
  it("a save clears the draft only when no edit happened while the PUT was in flight", () => {
    let drafts: Drafts = putDraft({}, "mia", draftOf(card("mia", "Run a 5K")), 1);
    const inFlight = drafts.mia.rev;
    // The GM keeps typing while the save is in flight.
    drafts = putDraft(drafts, "mia", { ...drafts.mia, title: "Mia's revised card" }, 2);
    drafts = settleDraft(drafts, "mia", inFlight);
    expect(drafts.mia?.title).toBe("Mia's revised card");
    // Saving the newest revision does clear it.
    drafts = settleDraft(drafts, "mia", 2);
    expect(drafts.mia).toBeUndefined();
  });

  it("settling leaves other members' drafts and absent drafts alone", () => {
    const drafts = putDraft({}, "sam", draftOf(undefined), 4);
    expect(settleDraft(drafts, "mia", 4)).toBe(drafts);
    expect(settleDraft(drafts, "sam", undefined)).toBe(drafts);
  });

  it("an uploaded proof lands in the open draft so the next save keeps it", () => {
    const base = draftOf(card("mia", "Bake bread", "old-photo"));
    let drafts: Drafts = putDraft({}, "mia", base, 7);
    drafts = patchDraftMedia(drafts, "mia", 0, "new-photo", 8);
    expect(drafts.mia.cells[0]).toEqual({ text: "Bake bread", completed: true, mediaId: "new-photo" });
    expect(drafts.mia.rev).toBe(8);
    // The older in-flight save (rev 7) must not clear the draft that now holds the photo.
    expect(settleDraft(drafts, "mia", 7).mia?.cells[0].mediaId).toBe("new-photo");
    // No open draft → nothing to patch.
    expect(patchDraftMedia({}, "mia", 0, "x", 9)).toEqual({});
  });

  it("drops drafts of members who left the roster", () => {
    const drafts = putDraft(putDraft({}, "mia", draftOf(undefined), 1), "gone", draftOf(undefined), 2);
    expect(Object.keys(pruneDrafts(drafts, ["mia"]))).toEqual(["mia"]);
    expect(pruneDrafts(drafts, ["mia", "gone"])).toBe(drafts);
  });

  it("draftOf copies the saved cells so edits never mutate the board", () => {
    const c = card("mia", "Swim");
    const d = draftOf(c);
    d.cells[0].text = "Changed";
    expect(c.cells[0].text).toBe("Swim");
    expect(draftOf(undefined).cells).toHaveLength(25);
  });
});

describe("BoardSequencer", () => {
  it("drops a stale refresh that a newer refresh superseded", () => {
    const seq = new BoardSequencer();
    const first = seq.beginSnapshot();
    const second = seq.beginSnapshot();
    expect(seq.settleSnapshot(second)).toEqual([]);
    expect(seq.settleSnapshot(first)).toBeNull();
  });

  it("keeps cards saved after a refresh began when that refresh lands late", () => {
    const seq = new BoardSequencer();
    const refresh = seq.beginSnapshot();
    const save = seq.begin();
    expect(seq.claimPatch(save, "mia")).toBe(true);
    const keep = seq.settleSnapshot(refresh);
    expect(keep).toEqual(["mia"]);

    const current = boardOf(card("mia", "New goal"), card("sam", "Sam old"));
    const staleSnapshot = boardOf(card("mia", "Old goal"), card("sam", "Sam newer"));
    const merged = mergeSnapshot(staleSnapshot, current, keep ?? []);
    expect(merged.cards.mia.cells[0].text).toBe("New goal");
    expect(merged.cards.sam.cells[0].text).toBe("Sam newer");
    expect(merged.familyTotals.totalCompleted).toBe(2);
  });

  it("a refresh begun after the save landed is taken as-is", () => {
    const seq = new BoardSequencer();
    expect(seq.claimPatch(seq.begin(), "mia")).toBe(true);
    expect(seq.settleSnapshot(seq.beginSnapshot())).toEqual([]);
  });

  it("an older save response never overwrites a newer one for the same member", () => {
    const seq = new BoardSequencer();
    const older = seq.begin();
    const newer = seq.begin();
    expect(seq.claimPatch(newer, "mia")).toBe(true);
    expect(seq.claimPatch(older, "mia")).toBe(false);
    expect(seq.claimPatch(seq.begin(), "sam")).toBe(true);
  });

  it("latest-wins for one-shot work such as a slow .json FileReader", () => {
    const imports = new BoardSequencer();
    const slowFile = imports.begin();
    const paste = imports.begin();
    expect(imports.isLatest(slowFile)).toBe(false);
    expect(imports.isLatest(paste)).toBe(true);
  });

  it("mergeSnapshot honours a local delete", () => {
    const current = withoutCard(boardOf(card("mia", "x")), "mia");
    const merged = mergeSnapshot(boardOf(card("mia", "x"), card("sam", "y")), current, ["mia"]);
    expect(Object.keys(merged.cards)).toEqual(["sam"]);
    expect(withSaved(current, saved(card("mia", "z"))).cards.mia.cells[0].text).toBe("z");
  });
});
