import type { SurveyQuestionInput } from "@rewind-rumble/protocol";
import { describe, expect, it } from "vitest";
import { answerProblem, normalizeAnswer, pruneAnswers, validateQuestions } from "./survey";

// Demo Mode validates a GM deck with the same limits as the server: 40 questions,
// 280-character prompts, 140-character choices. Literal numbers, so raising a constant fails.
let next = 0;
const newId = () => `q${next++}`;
const wyr = (prompt = "Prompt?", choice = "a"): SurveyQuestionInput => ({ kind: "wyr", prompt, choices: [choice, "b"], allowCustomAnswer: false });
const code = (run: () => unknown) => {
  try {
    run();
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

describe("survey deck limits", () => {
  it("accepts 40 questions and rejects the 41st", () => {
    const deck = (n: number) => Array.from({ length: n }, () => wyr());
    expect(validateQuestions(deck(40), newId)).toHaveLength(40);
    expect(code(() => validateQuestions(deck(41), newId))).toBe("too_many_questions");
  });

  it("accepts a 280-character prompt and rejects 281", () => {
    expect(code(() => validateQuestions([wyr("é".repeat(280))], newId))).toBe("ok");
    expect(code(() => validateQuestions([wyr("é".repeat(281))], newId))).toBe("invalid_question");
  });

  it("accepts a 140-character choice and rejects 141", () => {
    expect(code(() => validateQuestions([wyr("Prompt?", "é".repeat(140))], newId))).toBe("ok");
    expect(code(() => validateQuestions([wyr("Prompt?", "é".repeat(141))], newId))).toBe("invalid_question");
  });
});

it("limits open write-ins independently of scenarios", () => {
  const input = { ...wyr(), kind: "open" as const, allowCustomAnswer: true };
  expect(() => validateQuestions([input], newId)).toThrow();
  const [q] = validateQuestions([{ ...input, choices: [] }], newId);
  expect(q.allowCustomAnswer).toBe(false);
  for (const n of [1, 140]) expect(answerProblem(q, normalizeAnswer({ customAnswer: "😀".repeat(n) }), () => true)).toBeNull();
  for (const a of [{ customAnswer: " " }, { customAnswer: "a".repeat(141) }, { selectedChoice: 0 }, { targetMemberId: "m" }]) {
    expect(answerProblem(q, normalizeAnswer({ customAnswer: "a", ...a }), () => true)).toBeTruthy();
  }
  const rows = [140, 141].map((n) => ({
    ...normalizeAnswer({ customAnswer: "a".repeat(n) }), questionId: q.id, memberId: "m", memberName: "M", updatedAt: "",
  }));
  expect(pruneAnswers(rows, [q], () => true)).toEqual([rows[0]]);
  expect(answerProblem({ ...q, kind: "scenario", allowCustomAnswer: true, choices: input.choices }, normalizeAnswer({ customAnswer: "a".repeat(280) }), () => true)).toBeNull();
});
