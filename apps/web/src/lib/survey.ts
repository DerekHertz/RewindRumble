import type {
  SurveyAnswer,
  SurveyPresetId,
  SurveyQuestion,
  SurveyQuestionInput,
  SurveyQuestionKind,
  UpsertSurveyAnswerRequest,
} from "@rewind-rumble/protocol";
import presets from "../../../../content/survey-presets.json";

export const MAX_SURVEY_QUESTIONS = 40;
export const MAX_SURVEY_PROMPT_CHARS = 280;
export const MAX_SURVEY_CHOICE_CHARS = 140;
export const MAX_OPEN_ANSWER_CHARS = 140;
export const MAX_SURVEY_TEXT_CHARS = 280;
export const MAX_SCENARIO_CHOICES = 6;

export const SURVEY_PRESETS: Record<SurveyPresetId, { label: string; emoji: string; blurb: string }> = {
  unhinged: { label: "Unhinged 11-Q Deck", emoji: "🔥", blurb: "Mystery Tupperware, 98 mph, alien abductions and 5 family roasts." },
  clean: { label: "Clean PG Deck", emoji: "🧁", blurb: "6 tamer questions: pet dinosaurs, dessert forever, who gets lost at the grocery store." },
};

export const SURVEY_KIND_META: Record<SurveyQuestionKind, { label: string; emoji: string; short: string }> = {
  open: { label: "Open Write-In", emoji: "✍️", short: "Write-In" },
  wyr: { label: "Would You Rather", emoji: "🤔", short: "WYR" },
  scenario: { label: "Unhinged Scenario", emoji: "🌀", short: "Scenario" },
  "most-likely": { label: "Most Likely To", emoji: "👉", short: "Most Likely" },
};

export function surveyPreset(id: SurveyPresetId): SurveyQuestion[] {
  return structuredClone(presets[id] as SurveyQuestion[]);
}

/** Control characters become spaces, then trim (same as the server). */
export function oneLine(s: string): string {
  return s.replace(/\p{Cc}/gu, " ").trim();
}

export class SurveyRuleError extends Error {
  constructor(
    readonly code: "invalid_question" | "too_many_questions" | "invalid_answer" | "field_too_long",
    message: string,
  ) {
    super(message);
  }
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates a GM deck; questions without an `id` get `newId()`. */
export function validateQuestions(inputs: SurveyQuestionInput[], newId: () => string): SurveyQuestion[] {
  if (inputs.length > MAX_SURVEY_QUESTIONS) {
    throw new SurveyRuleError("too_many_questions", `A survey can have at most ${MAX_SURVEY_QUESTIONS} questions`);
  }
  const seen = new Set<string>();
  return inputs.map((q, i) => {
    const n = i + 1;
    const id = q.id ? q.id : newId();
    if (!SAFE_ID.test(id)) throw new SurveyRuleError("invalid_question", `Question ${n}: bad id`);
    if (seen.has(id)) throw new SurveyRuleError("invalid_question", `Question ${n}: duplicate id ${id}`);
    seen.add(id);
    const bounded = (s: string, max: number, what: string) => {
      const t = oneLine(s ?? "");
      if (!t || [...t].length > max) throw new SurveyRuleError("invalid_question", `${what} must be 1–${max} characters`);
      return t;
    };
    const prompt = bounded(q.prompt, MAX_SURVEY_PROMPT_CHARS, `Question ${n} prompt`);
    const choices = (q.choices ?? []).map((c, ci) => bounded(c, MAX_SURVEY_CHOICE_CHARS, `Question ${n} choice ${ci + 1}`));
    const rule =
      q.kind === "wyr"
        ? choices.length === 2 || "a Would You Rather needs exactly 2 choices"
        : q.kind === "scenario"
          ? (choices.length >= 2 && choices.length <= MAX_SCENARIO_CHOICES) || "a Scenario needs 2–6 choices"
          : q.kind === "most-likely"
            ? choices.length === 0 || "a Most Likely To has no choices"
            : q.kind === "open" ? choices.length === 0 || "an Open Write-In has no choices (players type a short answer)" : "unknown question kind";
    if (rule !== true) throw new SurveyRuleError("invalid_question", `Question ${n}: ${rule}`);
    return { id, kind: q.kind, prompt, choices, allowCustomAnswer: q.kind === "scenario" && Boolean(q.allowCustomAnswer) };
  });
}

/** Trims text, maps empty strings to null and enforces the 280-character bounds. */
export function normalizeAnswer(req: UpsertSurveyAnswerRequest): Required<UpsertSurveyAnswerRequest> {
  const text = (s: string | null | undefined, what: string) => {
    const t = s == null ? "" : oneLine(s);
    if ([...t].length > MAX_SURVEY_TEXT_CHARS) {
      throw new SurveyRuleError("field_too_long", `${what} is limited to ${MAX_SURVEY_TEXT_CHARS} characters`);
    }
    return t || null;
  };
  return {
    selectedChoice: req.selectedChoice ?? null,
    customAnswer: text(req.customAnswer, "customAnswer"),
    targetMemberId: req.targetMemberId || null,
    note: text(req.note, "note"),
  };
}

/** Error message when the answer doesn't fit the question, else null. */
export function answerProblem(
  q: SurveyQuestion,
  a: Pick<SurveyAnswer, "selectedChoice" | "customAnswer" | "targetMemberId">,
  isMember: (id: string) => boolean,
): string | null {
  if (q.kind === "open") {
    const length = [...(a.customAnswer?.trim() ?? "")].length;
    if (a.selectedChoice != null || a.targetMemberId != null || !length) return "Write a short answer";
    return length > MAX_OPEN_ANSWER_CHARS ? "Keep your answer to 140 characters" : null;
  }
  const choiceOk = a.selectedChoice != null && Number.isInteger(a.selectedChoice) && a.selectedChoice >= 0 && a.selectedChoice < q.choices.length;
  if (q.kind === "wyr") {
    return choiceOk && a.customAnswer == null && a.targetMemberId == null ? null : "Pick one of the two choices";
  }
  if (q.kind === "scenario") {
    if (a.targetMemberId != null) return "This question doesn't take a family member";
    if (a.selectedChoice != null && a.customAnswer != null) return "Pick a choice OR write your own, not both";
    if (a.customAnswer != null) return q.allowCustomAnswer ? null : "This question doesn't take a written answer";
    return choiceOk ? null : "Pick a choice or write your own answer";
  }
  if (a.selectedChoice != null || a.customAnswer != null) return "Pick a family member";
  if (a.targetMemberId == null) return "Pick a family member";
  return isMember(a.targetMemberId) ? null : "That family member doesn't exist";
}

export function pruneAnswers(answers: SurveyAnswer[], questions: SurveyQuestion[], isMember: (id: string) => boolean): SurveyAnswer[] {
  return answers.filter((a) => {
    const q = questions.find((x) => x.id === a.questionId);
    return q != null && answerProblem(q, a, isMember) == null;
  });
}

/** Human-readable answer text for GM review. */
export function describeAnswer(q: SurveyQuestion | undefined, a: SurveyAnswer, nameOf: (id: string) => string | undefined): string {
  if (a.customAnswer) return `✏️ “${a.customAnswer}”`;
  if (a.targetMemberId) return `👉 ${nameOf(a.targetMemberId) ?? "someone who left"}`;
  if (a.selectedChoice != null) return q?.choices[a.selectedChoice] ?? `Choice ${a.selectedChoice + 1}`;
  return "—";
}
