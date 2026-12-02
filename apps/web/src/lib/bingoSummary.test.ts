/** Tests for the shared `@rewind-rumble/protocol` bingo helpers (the protocol package has no test runner). */
import { describe, expect, it } from "vitest";
import {
  BINGO_LINES,
  computeBingoFamilyTotals,
  computeBingoSummary,
  createEmptyBingoCells,
  isBingoTextBlank,
  type BingoCell,
} from "@rewind-rumble/protocol";

function marked(indices: number[]): BingoCell[] {
  return createEmptyBingoCells().map((c, i) => ({ ...c, completed: indices.includes(i) }));
}

const lines = (cells: BingoCell[]) => computeBingoSummary(cells).bingoLines.map((l) => [l.kind, l.index, l.cells]);

describe("createEmptyBingoCells", () => {
  it("makes 25 independent open squares", () => {
    const cells = createEmptyBingoCells();
    expect(cells).toHaveLength(25);
    expect(cells.every((c) => c.text === "" && !c.completed)).toBe(true);
    cells[0].text = "x";
    expect(cells[1].text).toBe("");
  });
});

describe("computeBingoSummary", () => {
  it("lists the 12 possible lines", () => {
    expect(BINGO_LINES).toHaveLength(12);
    expect(BINGO_LINES[10].cells).toEqual([0, 6, 12, 18, 24]);
    expect(BINGO_LINES[11].cells).toEqual([4, 8, 12, 16, 20]);
  });

  it("detects a row, a column and both diagonals with exact cells", () => {
    expect(lines(marked([5, 6, 7, 8, 9]))).toEqual([["row", 1, [5, 6, 7, 8, 9]]]);
    expect(lines(marked([4, 9, 14, 19, 24]))).toEqual([["column", 4, [4, 9, 14, 19, 24]]]);
    expect(lines(marked([0, 6, 12, 18, 24]))).toEqual([["diagonal", 0, [0, 6, 12, 18, 24]]]);
    expect(lines(marked([4, 8, 12, 16, 20]))).toEqual([["anti-diagonal", 0, [4, 8, 12, 16, 20]]]);
    expect(lines(marked([0, 1, 2, 3, 5]))).toEqual([]);
  });

  it("reports several bingos at once", () => {
    const s = computeBingoSummary(marked([0, 1, 2, 3, 4, 5, 10, 15, 20, 6, 12, 18, 24]));
    expect(s.bingoLines.map((l) => l.kind)).toEqual(["row", "column", "diagonal"]);
    expect(s.completedCount).toBe(13);
    expect(computeBingoSummary(marked([...Array(25).keys()])).bingoLines).toHaveLength(12);
  });

  it("lets a free space complete lines but only counts it when it is checked", () => {
    const cells = marked([10, 11, 13, 14]);
    cells[12] = { text: "Optional Freebie", completed: false, freeSpace: true };
    expect(computeBingoSummary(cells)).toMatchObject({ completedCount: 4, bingoLines: [{ kind: "row", index: 2 }] });
    cells[12].completed = true;
    expect(computeBingoSummary(cells).completedCount).toBe(5);
  });

  it("counts goalpost moves, ignoring blank revisions", () => {
    const cells = marked([]);
    cells[2].revisedFrom = "Run a marathon";
    cells[3].revisedFrom = "  ";
    expect(computeBingoSummary(cells).revisedCount).toBe(1);
  });

  // Parity with `zero_width_and_bom_never_count_as_a_revision` in crates/server/src/bingo.rs.
  it("treats BOM / zero-width-only revisions as blank, exactly like the server", () => {
    const cells = marked([]);
    cells[0].revisedFrom = "﻿";
    cells[1].revisedFrom = " ​﻿\t⁠";
    cells[2].revisedFrom = "﻿Run a marathon​";
    cells[3].revisedFrom = "\u0007\u0085";
    expect(computeBingoSummary(cells).revisedCount).toBe(1);
    expect(isBingoTextBlank("﻿\u0085　")).toBe(true);
    expect(isBingoTextBlank("﻿x")).toBe(false);
    expect(isBingoTextBlank(undefined)).toBe(true);
  });
});

describe("computeBingoFamilyTotals", () => {
  it("sums the family and ranks leaders by bingos, then squares", () => {
    const totals = computeBingoFamilyTotals({
      zoe: computeBingoSummary(marked([0, 1, 2, 3, 4])),
      sam: computeBingoSummary(marked([0, 1, 2, 3, 5, 6, 7, 8, 9])),
      mia: computeBingoSummary(marked([0, 1, 2, 3, 4])),
    });
    expect(totals).toEqual({ totalCompleted: 19, totalBingos: 3, totalCards: 3, leaderMemberIds: ["sam"] });
  });

  it("has no leader while nobody has progress", () => {
    expect(computeBingoFamilyTotals({ a: computeBingoSummary(marked([])) }).leaderMemberIds).toEqual([]);
    expect(computeBingoFamilyTotals({})).toEqual({ totalCompleted: 0, totalBingos: 0, totalCards: 0, leaderMemberIds: [] });
  });
});
