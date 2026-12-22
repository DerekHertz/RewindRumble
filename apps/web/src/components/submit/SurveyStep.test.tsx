import { describe, expect, it } from "vitest";
import type { SurveyAnswer, UpsertSurveyAnswerRequest } from "@rewind-rumble/protocol";
import { applySavedAnswer, notePick, clipOpenAnswer } from "./SurveyStep";

it("clips an open survey answer at 140 Unicode code points, preserving whole emoji", () => {
  const full = "a" + "\u{1f680}".repeat(139);
  expect(clipOpenAnswer(full)).toBe(full);
  expect(clipOpenAnswer(full + "extra")).toBe(full);
});

// Fictional Demo Family only.
const vote = (target: string, note: string | null = null): SurveyAnswer => ({
  questionId: "forms-ml-1",
  memberId: "d-zoe",
  memberName: "Cousin Zoe",
  selectedChoice: null,
  customAnswer: null,
  targetMemberId: target,
  note,
  updatedAt: "2026-12-01T00:00:00Z",
});
const other: SurveyAnswer = { ...vote("d-rose"), questionId: "wyr-1", targetMemberId: null, selectedChoice: 1 };

/** The server's upsert rule (crates/server/src/submit.rs): same pick as the first row = note only. */
function serverUpsert(rows: SurveyAnswer[], questionId: string, req: UpsertSurveyAnswerRequest, now: string): SurveyAnswer[] {
  const mine = rows.filter((a) => a.questionId === questionId);
  const first = mine[0];
  const same =
    first &&
    first.selectedChoice === (req.selectedChoice ?? null) &&
    first.customAnswer === (req.customAnswer ?? null) &&
    first.targetMemberId === (req.targetMemberId ?? null);
  if (same) return rows.map((a) => (a.questionId === questionId ? { ...a, note: req.note ?? null, updatedAt: now } : a));
  return [...rows.filter((a) => a.questionId !== questionId), { ...vote(req.targetMemberId ?? ""), note: req.note ?? null, updatedAt: now }];
}

describe("PR43 edge #7: Save note on an imported multi-target Most Likely answer", () => {
  it('"Alex or Jordan" -> Save note keeps BOTH votes, each with the new note', () => {
    const answers = [other, vote("d-alex"), vote("d-jordan")];
    // Save note re-sends exactly the shown (first) pick plus the note.
    const req = { ...notePick(answers[1]), note: "they both nap" };
    expect(req).toEqual({ selectedChoice: null, customAnswer: null, targetMemberId: "d-alex", note: "they both nap" });

    const server = serverUpsert(answers, "forms-ml-1", req, "2026-12-02T00:00:00Z");
    const saved = server.find((a) => a.questionId === "forms-ml-1")!;
    const next = applySavedAnswer(answers, "forms-ml-1", saved, true);
    const ml = next.filter((a) => a.questionId === "forms-ml-1");
    expect(ml.map((a) => [a.targetMemberId, a.note])).toEqual([
      ["d-alex", "they both nap"],
      ["d-jordan", "they both nap"],
    ]);
    expect(next).toContainEqual(other);
    expect(next).toEqual(server);
  });

  it("a new pick still replaces every saved vote; clearing drops them all", () => {
    const answers = [vote("d-alex"), vote("d-jordan"), other];
    const picked = { ...vote("d-rose"), updatedAt: "2026-12-02T00:00:00Z" };
    expect(applySavedAnswer(answers, "forms-ml-1", picked, false)).toEqual([other, picked]);
    // A "note only" reply that doesn't match the shown pick (the server replaced) is a replace too.
    expect(applySavedAnswer(answers, "forms-ml-1", picked, true)).toEqual([other, picked]);
    expect(applySavedAnswer(answers, "forms-ml-1", null, false)).toEqual([other]);
  });
});
