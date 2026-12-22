import { describe, expect, it } from "vitest";
import type { FeudBoardListItem } from "@rewind-rumble/protocol";
import { playingBoardIds, SHOW_BOARDS } from "./FeudBoardsPanel";

const b = (id: string, source: FeudBoardListItem["source"], extra: Partial<FeudBoardListItem> = {}): FeudBoardListItem => ({
  id,
  prompt: id,
  answers: [],
  source,
  approved: true,
  updatedAt: "2026-12-24T19:00:00Z",
  ...extra,
});

describe("DER-76 GM Studio: which Family Feud boards play tonight", () => {
  it("approved pitches first, then GM boards, then built-ins of the show's spice, at most 3", () => {
    const boards = [
      b("bi-cozy", "builtin", { spice: "cozy" }),
      b("bi-hot", "builtin", { spice: "unhinged" }),
      b("gm1", "gm"),
      b("p-benched", "player", { approved: false }),
      b("p1", "player"),
    ];
    expect(playingBoardIds(boards.filter((item) => item.source !== "gm"), "unhinged")).toEqual(["p1", "bi-hot"]);
    expect(playingBoardIds(boards.filter((item) => item.source !== "gm"), "cozy")).toEqual(["p1", "bi-cozy"]);
    expect(playingBoardIds([...boards, b("gm2", "gm"), b("gm3", "gm")], "cozy")).toHaveLength(SHOW_BOARDS);
    expect(playingBoardIds([...boards, b("gm2", "gm"), b("gm3", "gm")], "cozy")).toEqual(["p1", "gm1", "gm2"]);
    expect(playingBoardIds([], "cozy")).toEqual([]);
  });
});
