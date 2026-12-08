import { describe, expect, it } from "vitest";
import { boardPointsTotal, boardProblem, pitchAnswers, pitchPoints, pitchProblem, rankBoard } from "./feudBoards";

const board = (...points: number[]) => points.map((p, i) => ({ label: `Answer ${i + 1}`, points: p }));

describe("DER-76 Family Feud board rules (mirror the server)", () => {
  it("a pitch's points rank its 3, 4 or 5 answers and always add to 100", () => {
    for (const n of [3, 4, 5]) {
      const pts = pitchPoints(n);
      expect(pts).toHaveLength(n);
      expect(pts.reduce((a, b) => a + b, 0)).toBe(100);
      expect([...pts].sort((a, b) => b - a)).toEqual(pts);
    }
  });

  it("a pitch needs a question and 3–5 distinct answers; blanks don't count", () => {
    expect(pitchProblem("Name a pie", ["Apple", "Pumpkin", "Pecan"])).toBeNull();
    expect(pitchProblem("Name a pie", ["Apple", "Pumpkin", "", "  "])).toBe("Add 3–5 answers");
    expect(pitchProblem("Name a pie", ["A", "B", "C", "D", "E", "F"])).toBe("Add 3–5 answers");
    expect(pitchProblem("   ", ["A", "B", "C"])).toBe("Write the survey question");
    expect(pitchProblem("Name a pie", ["Apple", "apple", "Pecan"])).toBe("Two answers are the same");
    expect(pitchProblem("Name a pie", ["Apple", "x".repeat(61), "Pecan"])).toBe("Keep each answer to 60 characters");
    expect(pitchProblem("q".repeat(201), ["A", "B", "C"])).toBe("Keep the question to 200 characters");
    expect(pitchAnswers([" Apple  pie ", "", "Pecan"])).toEqual(["Apple pie", "Pecan"]);
  });

  it("a GM board has 3–6 answers of 1–100 points summing to exactly 100", () => {
    expect(boardProblem("Name a pie", board(50, 30, 20))).toBeNull();
    expect(boardProblem("Name a pie", board(30, 20, 15, 15, 10, 10))).toBeNull();
    expect(boardProblem("Name a pie", board(60, 40))).toBe("A board has 3–6 answers");
    expect(boardProblem("Name a pie", board(20, 20, 20, 10, 10, 10, 10))).toBe("A board has 3–6 answers");
    expect(boardProblem("Name a pie", board(50, 30, 10))).toBe("Points add up to 90, not 100");
    expect(boardProblem("Name a pie", board(101, -1, 0))).toBe("Every answer is worth 1–100 points");
    expect(boardProblem("Name a pie", board(50, 30, Number.NaN))).toBe("Every answer is worth 1–100 points");
    expect(boardPointsTotal(board(50, 30, Number.NaN))).toBe(80);
  });

  it("a saved board is trimmed and ranked by points, ties in their order", () => {
    expect(rankBoard([{ label: " B ", points: 20 }, { label: "A", points: 60 }, { label: "C", points: 20 }])).toEqual([
      { label: "A", points: 60 },
      { label: "B", points: 20 },
      { label: "C", points: 20 },
    ]);
  });
});
