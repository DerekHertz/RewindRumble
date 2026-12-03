/**
 * D-27 GM-only endpoints (port 3001): the show's spice level and the Google Forms CSV importer.
 * Kept beside the GM Studio panels that use them; `transport` is the same fetch transport the
 * main API client uses, so errors arrive as `ApiError` and `friendlyError` reads them.
 */
import type {
  FormsCsvImportRequest,
  FormsCsvImportResponse,
  FormsCsvPreview,
  SpiceLevel,
  SpiceSetting,
} from "@rewind-rumble/protocol";
import { createFetchTransport, type Transport } from "../../api/client";

export const GM_FEUD_PATHS = {
  spice: "/api/gm/spice",
  formsPreview: "/api/gm/forms-csv/preview",
  formsImport: "/api/gm/forms-csv/import",
} as const;

export interface GmFeudApi {
  getSpice(): Promise<SpiceLevel>;
  setSpice(spice: SpiceLevel): Promise<SpiceLevel>;
  /** Parses + classifies in memory on the server; never writes. */
  previewFormsCsv(csv: string): Promise<FormsCsvPreview>;
  /** Writes ONLY the GM-approved items into the local (gitignored) data directory. */
  importFormsCsv(req: FormsCsvImportRequest): Promise<FormsCsvImportResponse>;
}

export function createGmFeudApi(transport: Transport = createFetchTransport()): GmFeudApi {
  return {
    getSpice: async () => (await transport<SpiceSetting>({ method: "GET", path: GM_FEUD_PATHS.spice })).spice,
    setSpice: async (spice) =>
      (await transport<SpiceSetting>({ method: "PUT", path: GM_FEUD_PATHS.spice, json: { spice } satisfies SpiceSetting }))
        .spice,
    previewFormsCsv: (csv) => transport({ method: "POST", path: GM_FEUD_PATHS.formsPreview, json: { csv } }),
    importFormsCsv: (req) => transport({ method: "POST", path: GM_FEUD_PATHS.formsImport, json: req }),
  };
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
