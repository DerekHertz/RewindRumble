import type { SurveyQuestionInput } from "@rewind-rumble/protocol";
import { describe, expect, it } from "vitest";
import { validateQuestions } from "./survey";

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
