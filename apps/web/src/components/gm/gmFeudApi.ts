/**
 * D-27 GM-only endpoints (port 3001): the show's spice level and the Google Forms CSV importer.
 * Kept beside the GM Studio panels that use them; `transport` is the same fetch transport the
 * main API client uses, so errors arrive as `ApiError` and `friendlyError` reads them.
 */
import type {
  FormsAliasOverride,
  FormsCsvImportRequest,
  FormsCsvImportResponse,
  FormsCsvPreview,
  FormsCsvPreviewRequest,
  GmStudioOverview,
  LoadSurveyPresetRequest,
  SpiceLevel,
  SpiceSetting,
  SpiceStatus,
  SurveyPresetConflict,
  SurveyPresetId,
} from "@rewind-rumble/protocol";
import { ApiError, createFetchTransport, friendlyError, type Transport } from "../../api/client";

export const GM_FEUD_PATHS = {
  spice: "/api/gm/spice",
  formsPreview: "/api/gm/forms-csv/preview",
  formsImport: "/api/gm/forms-csv/import",
  surveyPreset: "/api/gm/survey/preset",
} as const;

export interface GmFeudApi {
  getSpice(signal?: AbortSignal): Promise<SpiceStatus>;
  setSpice(spice: SpiceLevel): Promise<SpiceStatus>;
  /** Parses + classifies in memory on the server; never writes. `aliases` are the GM's roster fixes. */
  previewFormsCsv(csv: string, aliases?: FormsAliasOverride[]): Promise<FormsCsvPreview>;
  /** Writes ONLY the GM-approved items into the local (gitignored) data directory. */
  importFormsCsv(req: FormsCsvImportRequest): Promise<FormsCsvImportResponse>;
  /**
   * Loads a starter deck only if at most `expectAnswerCount` answers exist when the server swaps;
   * otherwise 409 `answers_exist` (see {@link presetConflictCount}) and nothing is deleted.
   */
  loadSurveyPreset(preset: SurveyPresetId, expectAnswerCount: number): Promise<GmStudioOverview>;
}

export function createGmFeudApi(transport: Transport = createFetchTransport()): GmFeudApi {
  return {
    getSpice: (signal) => transport<SpiceStatus>({ method: "GET", path: GM_FEUD_PATHS.spice, signal }),
    setSpice: (spice) => transport<SpiceStatus>({ method: "PUT", path: GM_FEUD_PATHS.spice, json: { spice } satisfies SpiceSetting }),
    previewFormsCsv: (csv, aliases = []) =>
      transport({
        method: "POST",
        path: GM_FEUD_PATHS.formsPreview,
        json: (aliases.length > 0 ? { csv, aliases } : { csv }) satisfies FormsCsvPreviewRequest,
      }),
    importFormsCsv: (req) => transport({ method: "POST", path: GM_FEUD_PATHS.formsImport, json: req }),
    loadSurveyPreset: (preset, expectAnswerCount) =>
      transport({ method: "POST", path: GM_FEUD_PATHS.surveyPreset, json: { preset, expectAnswerCount } satisfies LoadSurveyPresetRequest }),
  };
}

/** The live answer count of a refused guarded preset load (409 `answers_exist`), else `null`. */
export function presetConflictCount(e: unknown): number | null {
  if (!(e instanceof ApiError) || e.status !== 409 || e.code !== "answers_exist") return null;
  const count = (e.body as Partial<SurveyPresetConflict> | undefined)?.answerCount;
  return typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : null;
}

export const SPICE_META: Record<SpiceLevel, { label: string; emoji: string; line: string }> = {
  cozy: {
    label: "Cozy",
    emoji: "🧁",
    line: "Grandma-safe: potlucks, pets and sleepovers. Safe for a public demo.",
  },
  unhinged: {
    label: "Unhinged",
    emoji: "🌶️",
    line: "Family Feud after dark: innocent questions, deeply questionable answers.",
  },
};

/** The server's CSV cap (`MAX_CSV_BYTES`): the `csv` string in UTF-8 bytes. */
export const MAX_CSV_BYTES = 2 * 1024 * 1024;

export const CSV_TOO_LARGE = "CSV is too large (max 2 MiB). Trim extra columns or split the file before previewing.";

/** UTF-8 size of a CSV, as the server measures it. */
export function csvBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Friendly message for a CSV preview/import failure: a 413 is about the CSV, never a photo or video. */
export function csvError(e: unknown): string {
  if (e instanceof ApiError && e.status === 413) return CSV_TOO_LARGE;
  return friendlyError(e);
}
