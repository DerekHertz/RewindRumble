import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FamilyMember, FormsCsvImportResponse, FormsCsvPreview } from "@rewind-rumble/protocol";
import { ApiError, type ApiRequest, type Transport } from "../../api/client";
import { surveyStepMeta } from "../../pages/SubmitPortal";
import { WorkbenchPreview, type WorkbenchPreviewProps } from "./FormsCsvWorkbench";
import {
  applyAliasOverrides,
  buildImportRequest,
  draftFromPreview,
  draftProblems,
  importSummary,
  parseCsvRows,
  workbenchReducer,
  type WorkbenchAction,
  type WorkbenchDraft,
} from "./formsWorkbench";
import { GM_FEUD_PATHS, createGmFeudApi } from "./gmFeudApi";
import { SpiceSwitch, changeSpice } from "./SpiceToggle";
import { presetForSpice } from "./SurveyPanel";

// Strictly fictional Demo Family + synthetic answers (no real names, emails or responses).
const MEMBERS: FamilyMember[] = [
  ["d-rose", "Grandma Rose"],
  ["d-hal", "Grandpa Hal"],
  ["d-maya", "Aunt Maya"],
  ["d-sam", "Cousin Sam"],
].map(([id, name]) => ({ id, name, avatar: { bodyColor: "mint", hat: "none", selfieUrl: null }, createdAt: "2026-12-01T00:00:00Z" }));

const PREVIEW: FormsCsvPreview = {
  columns: [
    { index: 0, header: "Timestamp", kind: "timestamp" },
    { index: 1, header: "Email Address", kind: "contact" },
    { index: 2, header: "What's your name?", kind: "name" },
    { index: 3, header: "Name something you'd grab if the house was on fire", kind: "free_text" },
    { index: 4, header: "Who is most likely to go MIA for 6 months?", kind: "most_likely" },
  ],
  respondents: [
    { rawName: "Grandma Rose", matchedMemberId: "d-rose", confidence: 1, submissions: 1 },
    { rawName: "Maya B", matchedMemberId: "d-maya", confidence: 0.5, submissions: 2 },
    { rawName: "Sammy", confidence: 0, submissions: 1 },
  ],
  mostLikely: [
    {
      id: "ml-4",
      prompt: "Who is most likely to go MIA for 6 months?",
      tally: [{ memberId: "d-sam", name: "Cousin Sam", count: 3 }],
      votes: [
        { voterMemberId: "d-rose", targetMemberId: "d-sam" },
        { voterMemberId: "d-maya", targetMemberId: "d-sam" },
      ],
      unmatched: ["the cat"],
    },
  ],
  surveySays: [
    {
      id: "ss-3",
      prompt: "Name something you'd grab if the house was on fire",
      respondents: 9,
      answers: [
        { label: "Passport", count: 7, variants: ["Passport", "passport!!"] },
        { label: "My phone", count: 1, variants: ["My phone"] },
        { label: "The dog", count: 1, variants: ["The dog"] },
      ],
    },
  ],
  whoWroteThat: [
    {
      id: "wwt-3-1",
      prompt: "Name something you'd grab if the house was on fire",
      quote: "the good tupperware, obviously",
      authorMemberId: "d-maya",
      authorName: "Aunt Maya",
      decoyMemberIds: ["d-rose", "d-hal", "d-sam"],
    },
    {
      id: "wwt-3-2",
      prompt: "Name something you'd grab if the house was on fire",
      quote: "grandpa's secret chili recipe",
      authorMemberId: "d-rose",
      authorName: "Grandma Rose",
      decoyMemberIds: ["d-maya", "d-hal", "d-sam"],
    },
  ],
  warnings: ['"Sammy" matched nobody on the roster; pick them by hand', 'Merged 2 submissions from "Maya B" (latest answers win)'],
};

function recordingTransport(reply: (req: ApiRequest) => unknown): { transport: Transport; calls: ApiRequest[] } {
  const calls: ApiRequest[] = [];
  const transport = (async (req: ApiRequest) => {
    calls.push(req);
    return reply(req);
  }) as Transport;
  return { transport, calls };
}

type Clickable = ReactElement<{ onClick?: () => void; disabled?: boolean; [k: string]: unknown }>;
function buttons(node: ReactNode): Clickable[] {
  const out: Clickable[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<{ children?: ReactNode }>(n)) return;
    if (n.type === "button") out.push(n as Clickable);
    walk(n.props.children);
  };
  walk(node);
  return out;
}

describe("GM spice API + switch", () => {
  it("GET / PUT /api/gm/spice", async () => {
    const { transport, calls } = recordingTransport((req) => ({ spice: req.method === "PUT" ? (req.json as { spice: string }).spice : "unhinged" }));
    const api = createGmFeudApi(transport);
    expect(await api.getSpice()).toBe("unhinged");
    expect(await api.setSpice("cozy")).toBe("cozy");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET ${GM_FEUD_PATHS.spice}`, `PUT ${GM_FEUD_PATHS.spice}`]);
    expect(calls[1].json).toEqual({ spice: "cozy" });
  });

  it("renders a segmented radio switch with the active mode's one-liner", () => {
    const html = renderToStaticMarkup(<SpiceSwitch value="cozy" onChange={() => {}} />);
    expect(html).toContain('data-testid="gm-spice-toggle"');
    expect(html).toContain('data-spice="cozy"');
    expect(html).toMatch(/aria-checked="true"[^>]*data-level="cozy"/);
    expect(html).toMatch(/aria-checked="false"[^>]*data-level="unhinged"/);
    expect(html.match(/role="radio"/g)).toHaveLength(2);
    expect(html).toContain("Grandma-safe");
    const unhinged = renderToStaticMarkup(<SpiceSwitch value="unhinged" onChange={() => {}} />);
    expect(unhinged).toContain("Family Feud after dark");
  });

  it("only a different level calls onChange; unavailable disables both", () => {
    const seen: string[] = [];
    const [cozy, unhinged] = buttons(SpiceSwitch({ value: "cozy", onChange: (s) => seen.push(s) }));
    cozy.props.onClick?.();
    unhinged.props.onClick?.();
    expect(seen).toEqual(["unhinged"]);
    const off = buttons(SpiceSwitch({ value: "cozy", unavailable: "Demo Mode", onChange: () => {} }));
    expect(off.every((b) => b.props.disabled)).toBe(true);
  });

  it("changeSpice is optimistic and rolls back on a server error", async () => {
    const states: Array<string | null> = [];
    const ok = await changeSpice({ setSpice: async (s) => s }, "cozy", "unhinged", (s) => states.push(s));
    expect(ok).toBeNull();
    expect(states).toEqual(["cozy", "cozy"]);
    states.length = 0;
    const err = await changeSpice(
      {
        setSpice: async () => {
          throw new ApiError(403, "gm_only", "GM Studio only works on the host computer");
        },
      },
      "cozy",
      "unhinged",
      (s) => states.push(s),
    );
    expect(err).toBe("GM Studio only works on the host computer");
    expect(states).toEqual(["cozy", "unhinged"]);
  });

  it("the Survey tab's matching starter deck and /submit's step label follow the spice", () => {
    expect(presetForSpice("cozy")).toBe("clean");
    expect(presetForSpice("unhinged")).toBe("unhinged");
    expect(surveyStepMeta([{ id: "clean-01" }, { id: "clean-05" }]).label).toBe("Cozy Family Survey");
    expect(surveyStepMeta([{ id: "clean-01" }, { id: "forms-ml-1" }]).label).toBe("Unhinged Survey");
    expect(surveyStepMeta([]).label).toBe("Unhinged Survey");
  });
});

describe("Google Forms CSV workbench", () => {
  it("preview → toggle/edit → import sends ONLY the checked, edited items", async () => {
    const response: FormsCsvImportResponse = { mostLikely: 0, mostLikelyVotes: 0, surveySays: 1, whoWroteThat: 1 };
    const { transport, calls } = recordingTransport((req) => (req.path === GM_FEUD_PATHS.formsPreview ? PREVIEW : response));
    const api = createGmFeudApi(transport);

    const csv = "Timestamp,Name\r\n2026-12-01,Grandma Rose\r\n";
    let draft = draftFromPreview(await api.previewFormsCsv(csv));
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/gm/forms-csv/preview", json: { csv } });

    // Quotes are opt-in; aggregates start included.
    expect(draft.whoWroteThat.map((w) => w.include)).toEqual([false, false]);
    expect(draft.surveySays[0].include).toBe(true);
    expect(draft.mostLikely[0].include).toBe(true);

    const steps: WorkbenchAction[] = [
      { type: "toggle", section: "whoWroteThat", id: "wwt-3-1" },
      { type: "edit", section: "whoWroteThat", id: "wwt-3-1", field: "quote", value: "  The good Tupperware,   obviously " },
      { type: "toggle-answer", id: "ss-3", index: 2 },
      { type: "edit-answer", id: "ss-3", index: 0, value: "PASSPORT" },
      { type: "edit", section: "surveySays", id: "ss-3", field: "prompt", value: "Name something you'd grab first in a fire" },
      { type: "toggle", section: "mostLikely", id: "ml-4" },
    ];
    draft = steps.reduce(workbenchReducer, draft);
    expect(draftProblems(draft)).toEqual([]);

    const body = buildImportRequest(draft);
    expect(body).toEqual({
      surveySays: [
        {
          prompt: "Name something you'd grab first in a fire",
          respondents: 9,
          answers: [
            { label: "PASSPORT", count: 7 },
            { label: "My phone", count: 1 },
          ],
        },
      ],
      whoWroteThat: [
        {
          prompt: "Name something you'd grab if the house was on fire",
          quote: "The good Tupperware, obviously",
          authorMemberId: "d-maya",
          decoyMemberIds: ["d-rose", "d-hal", "d-sam"],
        },
      ],
      mostLikely: [],
    });
    // The unapproved quote never leaves the GM's screen.
    expect(JSON.stringify(body)).not.toContain("chili");

    const res = await api.importFormsCsv(body);
    expect(calls[1]).toMatchObject({ method: "POST", path: "/api/gm/forms-csv/import", json: body });
    expect(importSummary(res)).toBe("Imported 1 Survey Says, 1 Who Wrote That?!, 0 Most Likely rounds into local pack!");
  });

  it("flags checked items that can't be imported", () => {
    let draft = draftFromPreview(PREVIEW);
    draft = workbenchReducer(draft, { type: "toggle-answer", id: "ss-3", index: 1 });
    draft = workbenchReducer(draft, { type: "toggle-answer", id: "ss-3", index: 2 });
    draft = workbenchReducer(draft, { type: "set-all", section: "whoWroteThat", include: true });
    draft = workbenchReducer(draft, { type: "edit", section: "whoWroteThat", id: "wwt-3-2", field: "quote", value: "   " });
    expect(draftProblems(draft)).toEqual([
      "Name something you'd grab if the house was on fire: keep at least 2 answers.",
      "A Who Wrote That?! quote (Grandma Rose) is empty.",
    ]);
    // Excluding the broken items clears the problems.
    draft = workbenchReducer(draft, { type: "toggle", section: "surveySays", id: "ss-3" });
    draft = workbenchReducer(draft, { type: "toggle", section: "whoWroteThat", id: "wwt-3-2" });
    expect(draftProblems(draft)).toEqual([]);
  });

  it("alias overrides rewrite only the Name column (RFC-4180 quoting survives)", () => {
    const csv =
      '﻿Timestamp,"What\'s your name?",Answer\r\n' +
      '2026-12-01,Sammy,"line one\nline ""two"""\r\n' +
      "2026-12-02,Maya B,passport\r\n" +
      "2026-12-03,  Sammy ,dog\r\n";
    const out = applyAliasOverrides(csv, 1, { Sammy: "Cousin Sam", "Maya B": "" });
    expect(parseCsvRows(out)).toEqual([
      ["Timestamp", "What's your name?", "Answer"],
      ["2026-12-01", "Cousin Sam", 'line one\nline "two"'],
      ["2026-12-02", "", "passport"],
      ["2026-12-03", "Cousin Sam", "dog"],
    ]);
    expect(applyAliasOverrides(csv, 1, {})).toBe(csv);
  });

  function previewProps(draft: WorkbenchDraft, extra: Partial<WorkbenchPreviewProps> = {}): WorkbenchPreviewProps {
    return {
      preview: PREVIEW,
      draft,
      members: MEMBERS,
      overrides: {},
      section: "whoWroteThat",
      busy: false,
      summary: null,
      onSection: () => {},
      dispatch: () => {},
      onAlias: () => {},
      onUndoAlias: () => {},
      onImport: () => {},
      ...extra,
    };
  }

  it("moderation preview: warnings, roster dropdowns, per-item checkboxes and inline editors", () => {
    const draft = draftFromPreview(PREVIEW);
    const html = renderToStaticMarkup(<WorkbenchPreview {...previewProps(draft)} />);
    expect(html).toContain('data-testid="gm-forms-warnings"');
    expect(html).toContain("Email Address (skipped: contact info)");
    expect(html).toContain("matched nobody on the roster");
    // One roster dropdown per responder, with every member plus Ignore.
    expect(html.match(/<select/g)).toHaveLength(3);
    expect(html.match(/<option value="d-sam"/g)).toHaveLength(3);
    expect(html).toContain("Ignore (keep anonymous)");
    expect(html).toContain('data-matched="false"');
    // Quotes: an opt-in checkbox and an editable textarea each.
    expect(html.match(/Approve for TV/g)).toHaveLength(2);
    expect(html.match(/<textarea/g)).toHaveLength(2);
    expect(html).toContain("the good tupperware, obviously</textarea>");
    expect(html).toContain("Survey Says! <span class=\"rr-gmx-count\">1/1</span>");
    expect(html).toContain("Who Wrote That?! <span class=\"rr-gmx-count\">0/2</span>");
  });

  it("Survey Says! section shows every answer cluster with its own checkbox and inline edit", () => {
    const html = renderToStaticMarkup(<WorkbenchPreview {...previewProps(draftFromPreview(PREVIEW), { section: "surveySays" })} />);
    expect(html.match(/type="checkbox"/g)).toHaveLength(4);
    expect(html).toContain('value="Passport"');
    expect(html).toContain("also: passport!!");
    expect(html).toContain("9 answered");
  });

  it("the Import button is wired to onImport and locked while problems remain", () => {
    const onImport = () => {};
    const importButton = (draft: WorkbenchDraft) => {
      const found: Clickable[] = [];
      const walk = (n: ReactNode) => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (!isValidElement<{ children?: ReactNode; onClick?: unknown }>(n)) return;
        if (n.props.onClick === onImport) found.push(n as Clickable);
        walk(n.props.children);
      };
      walk(WorkbenchPreview(previewProps(draft, { onImport })));
      expect(found).toHaveLength(1);
      return found[0];
    };
    expect(importButton(draftFromPreview(PREVIEW)).props.disabled).toBe(false);
    const broken = workbenchReducer(draftFromPreview(PREVIEW), { type: "edit", section: "mostLikely", id: "ml-4", field: "prompt", value: "" });
    expect(importButton(broken).props.disabled).toBe(true);
    expect(renderToStaticMarkup(<WorkbenchPreview {...previewProps(broken)} />)).toContain("A Most Likely To prompt is empty.");
    const nothing = workbenchReducer(
      workbenchReducer(draftFromPreview(PREVIEW), { type: "set-all", section: "surveySays", include: false }),
      { type: "set-all", section: "mostLikely", include: false },
    );
    expect(importButton(nothing).props.disabled).toBe(true);
  });
});
