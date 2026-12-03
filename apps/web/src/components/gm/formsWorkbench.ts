/**
 * Pure state for the Google Forms CSV moderation workbench (D-27). The server parses and
 * classifies (`POST /api/gm/forms-csv/preview`); this module only holds the GM's decisions:
 * what is included, what was edited, and which roster member each responder really is.
 * Nothing reaches `POST /api/gm/forms-csv/import` unless it is checked here.
 */
import type {
  FormsCsvImportRequest,
  FormsCsvImportResponse,
  FormsCsvPreview,
  FormsMostLikelyCandidate,
  FormsWhoWroteThatCandidate,
  MostLikelyVote,
} from "@rewind-rumble/protocol";

export type WorkbenchSection = "surveySays" | "whoWroteThat" | "mostLikely";

export interface DraftAnswer {
  label: string;
  count: number;
  variants: string[];
  include: boolean;
}

export interface DraftSurveySays {
  id: string;
  include: boolean;
  prompt: string;
  respondents: number;
  answers: DraftAnswer[];
}

export interface DraftWhoWroteThat extends Pick<FormsWhoWroteThatCandidate, "id" | "authorMemberId" | "authorName" | "decoyMemberIds"> {
  include: boolean;
  prompt: string;
  quote: string;
}

export interface DraftMostLikely extends Pick<FormsMostLikelyCandidate, "id" | "tally" | "unmatched"> {
  include: boolean;
  prompt: string;
  votes: MostLikelyVote[];
}

export interface WorkbenchDraft {
  surveySays: DraftSurveySays[];
  whoWroteThat: DraftWhoWroteThat[];
  mostLikely: DraftMostLikely[];
}

/**
 * Starting decisions: Survey Says! clusters and Most Likely To tallies are aggregate, so they
 * start included; every Who Wrote That?! quote is one person's words and starts EXCLUDED until
 * the GM reads and approves it.
 */
export function draftFromPreview(preview: FormsCsvPreview): WorkbenchDraft {
  return {
    surveySays: preview.surveySays.map((s) => ({
      id: s.id,
      include: true,
      prompt: s.prompt,
      respondents: s.respondents,
      answers: s.answers.map((a, i) => ({ label: a.label, count: a.count, variants: a.variants, include: i < 8 })),
    })),
    whoWroteThat: preview.whoWroteThat.map((w) => ({ ...w, include: false })),
    mostLikely: preview.mostLikely.map((m) => ({ ...m, include: true })),
  };
}

export type WorkbenchAction =
  | { type: "toggle"; section: WorkbenchSection; id: string }
  | { type: "edit"; section: WorkbenchSection; id: string; field: "prompt" | "quote"; value: string }
  | { type: "toggle-answer"; id: string; index: number }
  | { type: "edit-answer"; id: string; index: number; value: string }
  | { type: "set-all"; section: WorkbenchSection; include: boolean };

function patch<T extends { id: string }>(items: T[], id: string, f: (item: T) => T): T[] {
  return items.map((item) => (item.id === id ? f(item) : item));
}

export function workbenchReducer(draft: WorkbenchDraft, action: WorkbenchAction): WorkbenchDraft {
  switch (action.type) {
    case "toggle":
      return { ...draft, [action.section]: patch<{ id: string; include: boolean }>(draft[action.section], action.id, (x) => ({ ...x, include: !x.include })) };
    case "set-all":
      return { ...draft, [action.section]: draft[action.section].map((x) => ({ ...x, include: action.include })) };
    case "edit":
      if (action.field === "quote") {
        return { ...draft, whoWroteThat: patch(draft.whoWroteThat, action.id, (w) => ({ ...w, quote: action.value })) };
      }
      return { ...draft, [action.section]: patch<{ id: string; prompt: string }>(draft[action.section], action.id, (x) => ({ ...x, prompt: action.value })) };
    case "toggle-answer":
    case "edit-answer":
      return {
        ...draft,
        surveySays: patch(draft.surveySays, action.id, (s) => ({
          ...s,
          answers: s.answers.map((a, i) =>
            i !== action.index ? a : action.type === "toggle-answer" ? { ...a, include: !a.include } : { ...a, label: action.value },
          ),
        })),
      };
  }
}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/** Why the current decisions can't be imported yet (empty = ready). Only checked items are judged. */
export function draftProblems(draft: WorkbenchDraft): string[] {
  const out: string[] = [];
  for (const s of draft.surveySays.filter((x) => x.include)) {
    const name = tidy(s.prompt) || "A Survey Says! round";
    if (!tidy(s.prompt)) out.push("A Survey Says! round has an empty prompt.");
    const kept = s.answers.filter((a) => a.include);
    if (kept.length < 2) out.push(`${name}: keep at least 2 answers.`);
    if (kept.some((a) => !tidy(a.label))) out.push(`${name}: an answer is empty.`);
    if (kept.length > 0 && kept.every((a) => a.count === 0)) out.push(`${name}: nobody gave those answers.`);
  }
  for (const w of draft.whoWroteThat.filter((x) => x.include)) {
    if (!tidy(w.quote)) out.push(`A Who Wrote That?! quote (${w.authorName}) is empty.`);
    if (!tidy(w.prompt)) out.push(`A Who Wrote That?! prompt (${w.authorName}) is empty.`);
  }
  for (const m of draft.mostLikely.filter((x) => x.include)) {
    if (!tidy(m.prompt)) out.push("A Most Likely To prompt is empty.");
  }
  return out;
}

/** The import body: ONLY checked items, with the GM's edits, trimmed. */
export function buildImportRequest(draft: WorkbenchDraft): FormsCsvImportRequest {
  return {
    surveySays: draft.surveySays
      .filter((s) => s.include)
      .map((s) => {
        const answers = s.answers
          .filter((a) => a.include)
          .map((a) => ({ label: tidy(a.label), count: a.count }))
          .sort((a, b) => b.count - a.count);
        return { prompt: tidy(s.prompt), respondents: Math.max(s.respondents, answers[0]?.count ?? 0), answers };
      }),
    whoWroteThat: draft.whoWroteThat
      .filter((w) => w.include)
      .map((w) => ({ prompt: tidy(w.prompt), quote: tidy(w.quote), authorMemberId: w.authorMemberId, decoyMemberIds: w.decoyMemberIds })),
    mostLikely: draft.mostLikely.filter((m) => m.include).map((m) => ({ prompt: tidy(m.prompt), votes: m.votes })),
  };
}

export function includedCounts(draft: WorkbenchDraft): Record<WorkbenchSection, number> {
  return {
    surveySays: draft.surveySays.filter((x) => x.include).length,
    whoWroteThat: draft.whoWroteThat.filter((x) => x.include).length,
    mostLikely: draft.mostLikely.filter((x) => x.include).length,
  };
}

export function importSummary(res: FormsCsvImportResponse): string {
  return `Imported ${res.surveySays} Survey Says, ${res.whoWroteThat} Who Wrote That?!, ${res.mostLikely} Most Likely rounds into local pack!`;
}

// ---------------------------------------------------------------------------
// Roster alias overrides: rewrite the Name column, then let the server re-preview.
// ---------------------------------------------------------------------------

/** RFC-4180 rows (quoted fields, `""` escapes, CRLF/LF, BOM). Enough to rewrite one column faithfully. */
export function parseCsvRows(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function toCsv(rows: string[][]): string {
  const field = (s: string) => (/[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return rows.map((r) => r.map(field).join(",")).join("\r\n") + "\r\n";
}

/** Same normalisation the server applies to a raw name before echoing it (`one_line` + 80 chars). */
export function displayName(raw: string): string {
  return Array.from(tidy(raw.replace(/\p{Cc}/gu, " "))).slice(0, 80).join("");
}

/** `memberName`: the roster name to write; `""` ignores the responder (their answers stay anonymous). */
export type AliasOverrides = Record<string, string>;

/**
 * Rewrites every Name-column cell whose responder name is overridden, so the next preview matches
 * that roster member exactly (or nobody, for an ignored responder). Other columns are untouched.
 */
export function applyAliasOverrides(csv: string, nameColumn: number, overrides: AliasOverrides): string {
  if (Object.keys(overrides).length === 0) return csv;
  const rows = parseCsvRows(csv);
  for (const row of rows.slice(1)) {
    const raw = row[nameColumn];
    if (raw === undefined) continue;
    const key = displayName(raw);
    if (Object.prototype.hasOwnProperty.call(overrides, key)) row[nameColumn] = overrides[key];
  }
  return toCsv(rows);
}
