/**
 * Pure state for the Google Forms CSV moderation workbench (D-27). The server parses and
 * classifies (`POST /api/gm/forms-csv/preview`); this module only holds the GM's decisions:
 * what is included, what was edited, and which roster member each responder really is.
 * Nothing reaches `POST /api/gm/forms-csv/import` unless it is checked here.
 */
import type {
  FormsAliasOverride,
  FormsCsvImportRequest,
  FormsCsvImportResponse,
  FormsCsvPreview,
  FormsRespondentPreview,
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

/** The show's caps (`MAX_FEUD_HOT_SEAT_ROUNDS` / `MAX_HOT_SEAT_ROUNDS` in `crates/server/src/show.rs`). */
export const MAX_IMPORTED_FEUD_ROUNDS = 8;
export const MAX_OPINION_ROUNDS = 15;

/** What the import added and, when the show's caps leave some out, how many of them will play. */
export function importSummary(res: FormsCsvImportResponse): string {
  const base = `Imported ${res.surveySays} Survey Says, ${res.whoWroteThat} Who Wrote That?!, ${res.mostLikely} Most Likely rounds into local pack!`;
  const feud = res.surveySays + res.whoWroteThat;
  const playing = Math.min(feud, MAX_IMPORTED_FEUD_ROUNDS);
  const notes: string[] = [];
  if (feud > playing) notes.push(`${playing} of ${feud} Survey Says / Who Wrote That?! rounds will play (the show's cap).`);
  const room = MAX_OPINION_ROUNDS - playing;
  if (res.mostLikely > room) notes.push(`At most ${room} of ${res.mostLikely} Most Likely rounds will play.`);
  return notes.length ? `${base} ${notes.join(" ")}` : base;
}

// ---------------------------------------------------------------------------
// Re-preview without losing the GM's work
// ---------------------------------------------------------------------------

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The earlier answer cluster a re-previewed one came from: same spellings folded in. */
function earlierAnswer(old: DraftAnswer[], next: DraftAnswer): DraftAnswer | undefined {
  return old.find((a) => a.variants.some((v) => next.variants.some((n) => sameText(v, n)))) ?? old.find((a) => sameText(a.label, next.label));
}

/**
 * A fresh draft for a re-preview (e.g. after a roster remap) that keeps every decision the GM
 * already made, keyed by stable identity: column ids (`ss-3`, `ml-4`), quote ids (column + quote
 * text) and answer spellings. Include/exclude toggles, prompt / quote / answer edits all survive;
 * counts, votes, authors and decoys come from the new preview. Items new to this preview start
 * with the defaults. `prev` is usually the session's sticky {@link rememberDraft} memory, so an
 * item that vanished from one preview (its only voter ignored) comes back as the GM left it.
 */
export function mergeDraft(prev: WorkbenchDraft | null, next: WorkbenchDraft): WorkbenchDraft {
  if (!prev) return next;
  const byId = <T extends { id: string }>(xs: T[]) => new Map(xs.map((x) => [x.id, x]));
  const ss = byId(prev.surveySays);
  const ww = byId(prev.whoWroteThat);
  const ml = byId(prev.mostLikely);
  return {
    surveySays: next.surveySays.map((s) => {
      const o = ss.get(s.id);
      if (!o) return s;
      return {
        ...s,
        include: o.include,
        prompt: o.prompt,
        answers: s.answers.map((a) => {
          const oa = earlierAnswer(o.answers, a);
          return oa ? { ...a, include: oa.include, label: oa.label } : a;
        }),
      };
    }),
    whoWroteThat: next.whoWroteThat.map((w) => {
      const o = ww.get(w.id);
      return o ? { ...w, include: o.include, prompt: o.prompt, quote: o.quote } : w;
    }),
    mostLikely: next.mostLikely.map((m) => {
      const o = ml.get(m.id);
      return o ? { ...m, include: o.include, prompt: o.prompt } : m;
    }),
  };
}

/**
 * Sticky moderation memory for one CSV: every item (and answer cluster) the GM has ever seen,
 * as last left. `draft`'s items win; items missing from it (transiently gone after a remap) are
 * kept, so undoing the remap brings them back with their toggles and edits.
 */
export function rememberDraft(memory: WorkbenchDraft | null, draft: WorkbenchDraft): WorkbenchDraft {
  if (!memory) return draft;
  const keep = <T extends { id: string }>(old: T[], cur: T[], combine: (o: T, c: T) => T = (_, c) => c): T[] => {
    const seen = new Map(old.map((x) => [x.id, x]));
    const out = cur.map((c) => {
      const o = seen.get(c.id);
      return o ? combine(o, c) : c;
    });
    const ids = new Set(cur.map((c) => c.id));
    return [...out, ...old.filter((o) => !ids.has(o.id))];
  };
  return {
    surveySays: keep(memory.surveySays, draft.surveySays, (o, c) => ({
      ...c,
      answers: [...c.answers, ...o.answers.filter((oa) => !earlierAnswer(c.answers, oa))],
    })),
    whoWroteThat: keep(memory.whoWroteThat, draft.whoWroteThat),
    mostLikely: keep(memory.mostLikely, draft.mostLikely),
  };
}

// ---------------------------------------------------------------------------
// Roster alias overrides (applied by the server on every re-preview)
// ---------------------------------------------------------------------------

/** One written name's override: a roster member id, or `null` to ignore; `group` = the respondent it came from. */
export interface AliasChoice {
  memberId: string | null;
  group: string;
}

/** Written name → override. */
export type AliasOverrides = Record<string, AliasChoice>;

/** Every name a respondent wrote (merged submissions), primary first. */
export function aliasesOf(r: Pick<FormsRespondentPreview, "rawName" | "rawNames">): string[] {
  const names = r.rawNames?.length ? r.rawNames : [r.rawName];
  return names.filter((n) => n !== "");
}

/**
 * Overrides EVERY alias of a (possibly merged) respondent at once, so a second submission under a
 * different spelling can't stay matched (and quoted) or split off into a second Survey Says! voter.
 */
export function overrideRespondent(
  current: AliasOverrides,
  r: Pick<FormsRespondentPreview, "rawName" | "rawNames">,
  memberId: string | null,
): AliasOverrides {
  const next = { ...current };
  const aliases = aliasesOf(r);
  // Keyed by the full primary alias: `rawName` is cut at 80 chars, so two long names could share it.
  const group = aliases[0] ?? r.rawName;
  for (const name of aliases) next[name] = { memberId, group };
  return next;
}

/** Drops every override made together (one respondent's aliases). */
export function undoOverride(current: AliasOverrides, group: string): AliasOverrides {
  return Object.fromEntries(Object.entries(current).filter(([, c]) => c.group !== group));
}

/** One chip per override group: `{ group, names, memberId }`. */
export function overrideGroups(current: AliasOverrides): Array<{ group: string; names: string[]; memberId: string | null }> {
  const out = new Map<string, { group: string; names: string[]; memberId: string | null }>();
  for (const [name, c] of Object.entries(current)) {
    const g = out.get(c.group) ?? { group: c.group, names: [], memberId: c.memberId };
    g.names.push(name);
    out.set(c.group, g);
  }
  return [...out.values()];
}

export function aliasPayload(current: AliasOverrides): FormsAliasOverride[] {
  return Object.entries(current).map(([rawName, c]) => ({ rawName, memberId: c.memberId, group: c.group }));
}

// ---------------------------------------------------------------------------
// The workbench session: which CSV is loaded, and the preview that belongs to it
// ---------------------------------------------------------------------------

export interface WorkbenchState {
  csv: string;
  fileName: string | null;
  /** Bumps on every CSV change; a preview only counts for the version it was made from. */
  csvVersion: number;
  aliases: AliasOverrides;
  preview: FormsCsvPreview | null;
  /** The `csvVersion` the preview (and draft) belong to. */
  previewVersion: number | null;
  draft: WorkbenchDraft | null;
  /** Sticky moderation decisions for this CSV ({@link rememberDraft}); cleared only by a new CSV. */
  memory: WorkbenchDraft | null;
  /**
   * The last re-preview (a roster remap) failed: `preview` / `draft` still show the OLD roster
   * mapping, so they're kept for the GM to undo the remap, but can't be imported.
   */
  previewStale: boolean;
  error: string | null;
}

export const EMPTY_WORKBENCH: WorkbenchState = {
  csv: "",
  fileName: null,
  csvVersion: 0,
  aliases: {},
  preview: null,
  previewVersion: null,
  draft: null,
  memory: null,
  previewStale: false,
  error: null,
};

export type WorkbenchEvent =
  | { type: "csv"; csv: string; fileName: string | null }
  | { type: "preview-ok"; csvVersion: number; preview: FormsCsvPreview; aliases: AliasOverrides }
  /** `load`: the Preview CSV button; `remap`: a roster fix re-preview of the same text. */
  | { type: "preview-failed"; csvVersion: number; mode: "load" | "remap"; error: string; aliases: AliasOverrides }
  | { type: "draft"; action: WorkbenchAction }
  | { type: "error"; error: string | null };

export function workbenchSession(state: WorkbenchState, ev: WorkbenchEvent): WorkbenchState {
  switch (ev.type) {
    case "csv":
      if (ev.csv === state.csv && ev.fileName === state.fileName) return state;
      // New text: the old preview describes a different CSV, so it (and its decisions) is gone.
      return { ...EMPTY_WORKBENCH, csv: ev.csv, fileName: ev.fileName, csvVersion: state.csvVersion + 1 };
    case "preview-ok": {
      if (ev.csvVersion !== state.csvVersion) return state;
      // Same CSV re-previewed (a remap): keep the GM's moderation work, even for items that
      // dropped out of an earlier preview and are back now.
      const draft = mergeDraft(state.memory, draftFromPreview(ev.preview));
      return {
        ...state,
        preview: ev.preview,
        previewVersion: ev.csvVersion,
        draft,
        memory: rememberDraft(state.memory, draft),
        previewStale: false,
        aliases: ev.aliases,
        error: null,
      };
    }
    case "preview-failed":
      if (ev.csvVersion !== state.csvVersion) return state;
      if (ev.mode === "load") {
        return { ...state, preview: null, previewVersion: null, draft: null, previewStale: false, aliases: {}, error: ev.error };
      }
      // The roster fix never reached a preview: what's on screen is the OLD mapping. Keep it on
      // screen (with the attempted override, so its chip can undo it) but lock Import until a
      // fresh preview succeeds.
      return { ...state, aliases: ev.aliases, previewStale: state.preview !== null, error: ev.error };
    case "draft": {
      if (!state.draft) return state;
      const draft = workbenchReducer(state.draft, ev.action);
      return { ...state, draft, memory: rememberDraft(state.memory, draft) };
    }
    case "error":
      return { ...state, error: ev.error };
  }
}

/** A preview (and draft) of exactly the CSV in the box is on screen, possibly stale after a failed remap. */
export function hasCurrentPreview(state: WorkbenchState): boolean {
  return state.preview !== null && state.draft !== null && state.previewVersion === state.csvVersion;
}

/** Import is only possible for a fresh preview of exactly the CSV in the box and its roster mapping. */
export function canImport(state: WorkbenchState): boolean {
  return hasCurrentPreview(state) && !state.previewStale;
}
