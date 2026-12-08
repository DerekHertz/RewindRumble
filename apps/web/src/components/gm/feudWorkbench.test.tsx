import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FamilyMember, FormsCsvImportResponse, FormsCsvPreview, SpiceLevel, SpiceStatus, SurveyQuestion } from "@rewind-rumble/protocol";
import { ApiError, createFetchTransport, type ApiRequest, type Transport } from "../../api/client";
import { surveyStepMeta } from "../../pages/SubmitPortal";
import { surveyHeading } from "../submit/SurveyStep";
import { KEEP_MOUNTED, KeptTab, keepOpened, type Tab } from "../../pages/GmStudio";
import { WorkbenchPreview, csvSizeProblem, importEnabled, type WorkbenchPreviewProps } from "./FormsCsvWorkbench";
import {
  EMPTY_WORKBENCH,
  aliasPayload,
  buildImportRequest,
  canImport,
  draftFromPreview,
  draftProblems,
  importSummary,
  mergeDraft,
  overrideGroups,
  overrideRespondent,
  undoOverride,
  workbenchReducer,
  workbenchSession,
  type WorkbenchAction,
  type WorkbenchDraft,
  type WorkbenchState,
} from "./formsWorkbench";
import { CSV_TOO_LARGE, GM_FEUD_PATHS, MAX_CSV_BYTES, createGmFeudApi, csvBytes, csvError } from "./gmFeudApi";
import {
  PresetOfferRow,
  SpiceSwitch,
  createSpiceSync,
  deckAnswerCount,
  deckMatchesPreset,
  isCustomDeck,
  loadPresetChecked,
  presetLoadDeps,
  type SpiceView,
} from "./SpiceToggle";
import { presetForSpice } from "./SurveyPanel";
import { surveyPreset } from "../../lib/survey";
import type { GmStudioOverview } from "@rewind-rumble/protocol";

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
    { rawName: "Grandma Rose", rawNames: ["Grandma Rose"], matchedMemberId: "d-rose", confidence: 1, submissions: 1, ignored: false },
    { rawName: "Maya B", rawNames: ["Maya B", "Auntie M"], matchedMemberId: "d-maya", confidence: 0.5, submissions: 2, ignored: false },
    { rawName: "Sammy", rawNames: ["Sammy"], confidence: 0, submissions: 1, ignored: false },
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
    const { transport, calls } = recordingTransport((req) => ({
      spice: req.method === "PUT" ? (req.json as { spice: string }).spice : "unhinged",
      deckMatchesSpice: true,
      deckAnswers: 0,
    }));
    const api = createGmFeudApi(transport);
    expect((await api.getSpice()).spice).toBe("unhinged");
    expect((await api.setSpice("cozy")).spice).toBe("cozy");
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

  it("PR43 #11: a slow initial GET never overwrites the GM's click, and only the newest PUT lands", async () => {
    const status = (spice: SpiceLevel, extra: Partial<SpiceStatus> = {}): SpiceStatus => ({ spice, deckMatchesSpice: true, deckAnswers: 0, ...extra });
    const deferred = <T,>() => {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    const gets: Array<ReturnType<typeof deferred<SpiceStatus>>> = [];
    const puts: Array<ReturnType<typeof deferred<SpiceStatus>>> = [];
    const views: SpiceView[] = [];
    const sync = createSpiceSync(
      {
        getSpice: () => {
          gets.push(deferred<SpiceStatus>());
          return gets[gets.length - 1].promise;
        },
        setSpice: () => {
          puts.push(deferred<SpiceStatus>());
          return puts[puts.length - 1].promise;
        },
      },
      (v) => views.push(v),
    );

    // GET is in flight; the GM clicks Cozy; the old GET ("unhinged") arrives late and is dropped.
    const load = sync.load(new AbortController().signal);
    const change = sync.change("cozy");
    expect(sync.view()).toMatchObject({ spice: "cozy", busy: true });
    gets[0].resolve(status("unhinged"));
    await load;
    expect(sync.view().spice).toBe("cozy");
    puts[0].resolve(status("cozy"));
    await change;
    expect(sync.view()).toMatchObject({ spice: "cozy", busy: false, error: null });

    // Two rapid PUTs: the first answers last and is ignored.
    const a = sync.change("unhinged");
    const b = sync.change("cozy");
    puts[2].resolve(status("cozy"));
    await b;
    puts[1].resolve(status("unhinged"));
    await a;
    expect(sync.view().spice).toBe("cozy");

    // A failed PUT rolls back to the last confirmed level.
    const c = sync.change("unhinged");
    puts[3].reject(new ApiError(403, "gm_only", "GM Studio only works on the host computer"));
    await c;
    expect(sync.view()).toMatchObject({ spice: "cozy", busy: false, error: "GM Studio only works on the host computer" });

    // An aborted (unmounted) GET is ignored too.
    const ctl = new AbortController();
    const late = sync.load(ctl.signal);
    ctl.abort();
    gets[1].resolve(status("unhinged"));
    await late;
    expect(sync.view().spice).toBe("cozy");
    expect(views.every((v) => v.spice !== "unhinged" || v.busy)).toBe(true);
  });

  it("PR43 #7: the spice drives /submit's survey label + heading; the header offers the matching preset", () => {
    expect(presetForSpice("cozy")).toBe("clean");
    expect(presetForSpice("unhinged")).toBe("unhinged");
    // The server's spice is authoritative, whatever the deck is made of.
    expect(surveyStepMeta({ spice: "cozy", surveyQuestions: [{ id: "forms-ml-1" }] }).label).toBe("Cozy Family Survey");
    expect(surveyStepMeta({ spice: "unhinged", surveyQuestions: [{ id: "feud-cozy-01" }] }).label).toBe("Unhinged Survey");
    expect(surveyHeading({ spice: "cozy", surveyQuestions: [] })).toBe("🧁 Cozy Family Survey");
    expect(surveyHeading({ spice: "unhinged", surveyQuestions: [] })).toBe("🔥 The Unhinged Survey");
    // Demo Mode (no spice on the session): a deck of only Cozy starter questions reads as Cozy.
    expect(surveyStepMeta({ surveyQuestions: [{ id: "feud-cozy-01" }, { id: "clean-06" }] }).label).toBe("Cozy Family Survey");
    expect(surveyStepMeta({ surveyQuestions: [{ id: "feud-cozy-01" }, { id: "forms-ml-1" }] }).label).toBe("Unhinged Survey");
    expect(surveyStepMeta({ surveyQuestions: [] }).label).toBe("Unhinged Survey");

    const cozyDeck = surveyPreset("clean");
    expect(deckMatchesPreset(cozyDeck, "clean")).toBe(true);
    expect(deckMatchesPreset(cozyDeck, "unhinged")).toBe(false);
    expect(deckMatchesPreset([{ ...cozyDeck[0], prompt: "edited" }, ...cozyDeck.slice(1)], "clean")).toBe(false);
    const answers = [
      { questionId: cozyDeck[0].id, memberId: "d-rose" },
      { questionId: "gone", memberId: "d-rose" },
    ] as GmStudioOverview["surveyAnswers"];
    expect(deckAnswerCount({ surveyQuestions: cozyDeck, surveyAnswers: answers })).toBe(1);

    const loads: string[] = [];
    const offer = { preset: "clean" as const, answers: 1, confirming: false, busy: false, onLoad: () => loads.push("load"), onCancel: () => {} };
    const html = renderToStaticMarkup(<SpiceSwitch value="cozy" offer={offer} onChange={() => {}} />);
    expect(html).toContain('data-testid="gm-spice-preset"');
    expect(html).toContain("Load Cozy preset");
    const confirm = renderToStaticMarkup(<SpiceSwitch value="cozy" offer={{ ...offer, confirming: true }} onChange={() => {}} />);
    expect(confirm).toContain("1 answer to the current questions will be dropped");
    const offerButtons = buttons(PresetOfferRow(offer));
    offerButtons[0].props.onClick?.();
    expect(loads).toEqual(["load"]);
    // Demo Mode never offers a server-side swap.
    expect(renderToStaticMarkup(<SpiceSwitch value="cozy" unavailable="Demo Mode" offer={offer} onChange={() => {}} />)).not.toContain("gm-spice-preset");
  });
});

describe("PR43 edge #6: Load preset checks the LIVE answer count", () => {
  const overviewAfterLoad = { surveyQuestions: surveyPreset("clean"), surveyAnswers: [] } as unknown as GmStudioOverview;

  it("Studio opened at 0 answers, a player answered since: Load preset asks first and deletes nothing", async () => {
    // What Studio saw when it opened: the Unhinged starter deck, no answers.
    const stale = { surveyQuestions: surveyPreset("unhinged"), surveyAnswers: [] };
    expect(deckAnswerCount(stale)).toBe(0);
    let live = 1; // the server now has one answer
    const loads: string[] = [];
    const { transport, calls } = recordingTransport(() => ({ spice: "cozy", deckMatchesSpice: false, deckAnswers: live }));
    const api = createGmFeudApi(transport);
    const deps = {
      liveAnswers: async () => (await api.getSpice()).deckAnswers,
      load: async () => {
        loads.push("POST /api/gm/survey/preset");
        return overviewAfterLoad;
      },
    };
    const custom = isCustomDeck(stale.surveyQuestions);
    expect(custom).toBe(false);

    // First click: a fresh GET, and a confirmation with the LIVE count instead of a silent wipe.
    const first = await loadPresetChecked(deps, custom, null);
    expect(first).toEqual({ kind: "confirm", answers: 1 });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET ${GM_FEUD_PATHS.spice}`]);
    expect(loads).toEqual([]);
    const confirm = renderToStaticMarkup(
      <PresetOfferRow preset="clean" answers={first.kind === "confirm" ? first.answers : 0} confirming busy={false} onLoad={() => {}} onCancel={() => {}} />,
    );
    expect(confirm).toContain("1 answer to the current questions will be dropped");

    // Another answer lands while the confirmation is up: the GM is asked again with the new count.
    live = 2;
    expect(await loadPresetChecked(deps, custom, 1)).toEqual({ kind: "confirm", answers: 2 });
    expect(loads).toEqual([]);

    // Confirmed at the live count: now it loads.
    expect(await loadPresetChecked(deps, custom, 2)).toEqual({ kind: "loaded", overview: overviewAfterLoad });
    expect(loads).toEqual(["POST /api/gm/survey/preset"]);
    expect(calls).toHaveLength(3);
  });

  it("an answer landing between the GET and the POST: 409 → confirm with the live count → retry carries it", async () => {
    // A tiny fake server behind the real fetch transport: GET /api/gm/spice + guarded POST /api/gm/survey/preset.
    let answers = 0;
    const posts: unknown[] = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const fetchImpl = async (input: string, init?: RequestInit) => {
      if (input === GM_FEUD_PATHS.spice) {
        const reply = json(200, { spice: "cozy", deckMatchesSpice: false, deckAnswers: answers });
        answers = 1; // a player submits right after the GET answered 0
        return reply;
      }
      const body = JSON.parse(String(init?.body)) as { preset: string; expectAnswerCount?: number };
      posts.push(body);
      if (body.expectAnswerCount !== undefined && answers > body.expectAnswerCount) {
        return json(409, { error: `${answers} answer would be dropped; confirm again`, code: "answers_exist", answerCount: answers });
      }
      answers = 0;
      return json(200, overviewAfterLoad);
    };
    const api = createGmFeudApi(createFetchTransport("", fetchImpl));
    const deps = presetLoadDeps(api, "clean");

    // Unconfirmed click: GET says 0, so the POST asks for 0 and the server refuses (nothing deleted).
    const first = await loadPresetChecked(deps, false, null);
    expect(first).toEqual({ kind: "confirm", answers: 1 });
    expect(posts).toEqual([{ preset: "clean", expectAnswerCount: 0 }]);
    expect(answers).toBe(1);
    const prompt = renderToStaticMarkup(
      <PresetOfferRow preset="clean" answers={first.kind === "confirm" ? first.answers : -1} confirming busy={false} onLoad={() => {}} onCancel={() => {}} />,
    );
    expect(prompt).toContain("1 answer to the current questions will be dropped");

    // The GM confirms the live count: the retry carries exactly that count and loads.
    expect(await loadPresetChecked(deps, false, 1)).toEqual({ kind: "loaded", overview: overviewAfterLoad });
    expect(posts).toEqual([
      { preset: "clean", expectAnswerCount: 0 },
      { preset: "clean", expectAnswerCount: 1 },
    ]);
    expect(answers).toBe(0);
  });

  it("other preset failures still surface as errors", async () => {
    const boom = new ApiError(500, "internal", "Internal server error");
    await expect(loadPresetChecked({ liveAnswers: async () => 0, load: async () => Promise.reject(boom) }, false, null)).rejects.toBe(boom);
    const stray = new ApiError(409, "something_else", "nope", { answerCount: 3 });
    await expect(loadPresetChecked({ liveAnswers: async () => 0, load: async () => Promise.reject(stray) }, false, null)).rejects.toBe(stray);
  });

  it("an untouched, unanswered starter deck loads in one click; a custom deck always asks", async () => {
    const load = async () => overviewAfterLoad;
    expect(await loadPresetChecked({ liveAnswers: async () => 0, load }, false, null)).toEqual({ kind: "loaded", overview: overviewAfterLoad });
    const custom = [{ id: "q-1", kind: "wyr", prompt: "Cake or pie?", choices: ["Cake", "Pie"], allowCustomAnswer: false }] as SurveyQuestion[];
    expect(isCustomDeck(custom)).toBe(true);
    expect(await loadPresetChecked({ liveAnswers: async () => 0, load }, true, null)).toEqual({ kind: "confirm", answers: 0 });
    expect(await loadPresetChecked({ liveAnswers: async () => 0, load }, true, 0)).toEqual({ kind: "loaded", overview: overviewAfterLoad });
    const html = renderToStaticMarkup(<PresetOfferRow preset="clean" answers={0} confirming busy={false} onLoad={() => {}} onCancel={() => {}} />);
    expect(html).toContain("Your custom questions will be replaced.");
  });
});

describe("Google Forms CSV workbench", () => {
  it("preview → toggle/edit → import sends ONLY the checked, edited items", async () => {
    const response: FormsCsvImportResponse = { mostLikely: 0, mostLikelyVotes: 0, surveySays: 1, whoWroteThat: 1, capped: [] };
    const { transport, calls } = recordingTransport((req) => (req.path === GM_FEUD_PATHS.formsPreview ? PREVIEW : response));
    const api = createGmFeudApi(transport);

    const csv = "Timestamp,Name\r\n2026-12-01,Grandma Rose\r\n";
    let draft = draftFromPreview(await api.previewFormsCsv(csv));
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/gm/forms-csv/preview", json: { csv } });
    expect(calls[0].json).not.toHaveProperty("aliases");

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

  function previewProps(draft: WorkbenchDraft, extra: Partial<WorkbenchPreviewProps> = {}): WorkbenchPreviewProps {
    return {
      preview: PREVIEW,
      draft,
      members: MEMBERS,
      overrides: {},
      section: "whoWroteThat",
      busy: false,
      summary: null,
      canImport: true,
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
    // Quotes: an opt-in checkbox plus a wrapping prompt editor and a quote editor each.
    expect(html.match(/Approve for TV/g)).toHaveLength(2);
    expect(html.match(/<textarea/g)).toHaveLength(4);
    expect(html.match(/<textarea class="rr-gmx-input rr-gmx-prompt" rows="2"/g)).toHaveLength(2);
    // Merged aliases are listed under the respondent.
    expect(html).toContain("also: Auntie M");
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

  it("PR43 #4: a remap / ignore covers EVERY alias of a merged respondent and undoes as one", async () => {
    const maya = PREVIEW.respondents[1];
    let aliases = overrideRespondent({}, maya, null);
    expect(aliases).toEqual({ "Maya B": { memberId: null, group: "Maya B" }, "Auntie M": { memberId: null, group: "Maya B" } });
    aliases = overrideRespondent(aliases, PREVIEW.respondents[2], "d-sam");
    expect(overrideGroups(aliases)).toEqual([
      { group: "Maya B", names: ["Maya B", "Auntie M"], memberId: null },
      { group: "Sammy", names: ["Sammy"], memberId: "d-sam" },
    ]);
    // The server gets every alias, grouped, so it can't split or half-ignore the respondent.
    const { transport, calls } = recordingTransport(() => PREVIEW);
    await createGmFeudApi(transport).previewFormsCsv("csv", aliasPayload(aliases));
    expect(calls[0].json).toEqual({
      csv: "csv",
      aliases: [
        { rawName: "Maya B", memberId: null, group: "Maya B" },
        { rawName: "Auntie M", memberId: null, group: "Maya B" },
        { rawName: "Sammy", memberId: "d-sam", group: "Sammy" },
      ],
    });
    expect(Object.keys(undoOverride(aliases, "Maya B"))).toEqual(["Sammy"]);

    // The dropdown reports the whole respondent; an ignored one shows "Ignore" selected.
    const picked: Array<[string[], string | null]> = [];
    const ignored = { ...PREVIEW, respondents: [{ ...maya, matchedMemberId: undefined, ignored: true }, ...PREVIEW.respondents.slice(2)] };
    const tree = WorkbenchPreview(
      previewProps(draftFromPreview(PREVIEW), { preview: ignored, overrides: aliases, onAlias: (r, id) => picked.push([r.rawNames, id]) }),
    );
    const selects: Array<ReactElement<{ value: string; onChange: (e: { target: { value: string } }) => void }>> = [];
    const walk = (n: ReactNode) => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!isValidElement<{ children?: ReactNode }>(n)) return;
      if (n.type === "select") selects.push(n as (typeof selects)[number]);
      walk(n.props.children);
    };
    walk(tree);
    expect(selects[0].props.value).toBe("__ignore");
    selects[0].props.onChange({ target: { value: "d-maya" } });
    selects[1].props.onChange({ target: { value: "__ignore" } });
    expect(picked).toEqual([
      [["Maya B", "Auntie M"], "d-maya"],
      [["Sammy"], null],
    ]);
    const html = renderToStaticMarkup(<WorkbenchPreview {...previewProps(draftFromPreview(PREVIEW), { preview: ignored, overrides: aliases })} />);
    expect(html).toContain('data-state="ignored"');
    expect(html).toContain("“Maya B / Auntie M” → ignored ✕");
    expect(html).toContain("“Sammy” → Cousin Sam ✕");
  });

  it("PR43 #12: two names sharing their first 80 chars ignore and undo as separate respondents", () => {
    const pad = "-".repeat(81);
    const shown = "-".repeat(80); // the server's 80-char display cut: identical for both
    const alex = { rawName: shown, rawNames: [`${pad} Alex`], confidence: 0, ignored: false, submissions: 1 };
    const sam = { rawName: shown, rawNames: [`${pad} Sam`], confidence: 0, ignored: false, submissions: 1 };
    let aliases = overrideRespondent(overrideRespondent({}, alex, null), sam, null);
    const groups = overrideGroups(aliases);
    expect(groups).toEqual([
      { group: `${pad} Alex`, names: [`${pad} Alex`], memberId: null },
      { group: `${pad} Sam`, names: [`${pad} Sam`], memberId: null },
    ]);

    // Two distinct chips; clicking the first undoes ONLY Alex.
    const undone: string[] = [];
    const preview = { ...PREVIEW, respondents: [{ ...alex, ignored: true }, { ...sam, ignored: true }] };
    const chips: Clickable[] = [];
    const walk = (n: ReactNode) => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!isValidElement<{ children?: ReactNode; className?: string }>(n)) return;
      if (n.type === "button" && n.props.className === "rr-chip") chips.push(n as Clickable);
      walk(n.props.children);
    };
    walk(WorkbenchPreview(previewProps(draftFromPreview(PREVIEW), { preview, overrides: aliases, onUndoAlias: (g) => undone.push(g) })));
    expect(chips).toHaveLength(2);
    expect(chips[0].key).not.toBe(chips[1].key);
    chips[0].props.onClick?.();
    expect(undone).toEqual([`${pad} Alex`]);
    aliases = undoOverride(aliases, undone[0]);
    expect(aliases).toEqual({ [`${pad} Sam`]: { memberId: null, group: `${pad} Sam` } });
  });

  it("PR43 #2: a remap re-preview keeps the GM's moderation edits, keyed by stable ids", () => {
    let st: WorkbenchState = workbenchSession(EMPTY_WORKBENCH, { type: "csv", csv: "a,b", fileName: null });
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: {} });
    const edits: WorkbenchAction[] = [
      { type: "toggle", section: "whoWroteThat", id: "wwt-3-1" },
      { type: "edit", section: "whoWroteThat", id: "wwt-3-1", field: "quote", value: "the GOOD tupperware" },
      { type: "edit", section: "surveySays", id: "ss-3", field: "prompt", value: "Grab one thing: fire!" },
      { type: "toggle-answer", id: "ss-3", index: 1 },
      { type: "edit-answer", id: "ss-3", index: 0, value: "PASSPORT" },
      { type: "toggle", section: "mostLikely", id: "ml-4" },
    ];
    for (const action of edits) st = workbenchSession(st, { type: "draft", action });

    // Sammy is remapped to Cousin Sam: counts move, the passport cluster reorders, a new quote appears.
    const remapped: FormsCsvPreview = {
      ...PREVIEW,
      surveySays: [
        {
          ...PREVIEW.surveySays[0],
          answers: [
            { label: "The dog", count: 2, variants: ["The dog", "dog"] },
            { label: "Passport", count: 7, variants: ["passport!!", "Passport"] },
            { label: "My phone", count: 1, variants: ["My phone"] },
          ],
        },
      ],
      whoWroteThat: [
        { ...PREVIEW.whoWroteThat[1] },
        { ...PREVIEW.whoWroteThat[0] },
        { id: "wwt-3-0000abcd", prompt: "p", quote: "a kayak", authorMemberId: "d-sam", authorName: "Cousin Sam", decoyMemberIds: [] },
      ],
    };
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: remapped, aliases: { Sammy: { memberId: "d-sam", group: "Sammy" } } });
    const d = st.draft!;
    expect(d.surveySays[0].prompt).toBe("Grab one thing: fire!");
    expect(d.surveySays[0].answers.map((a) => [a.label, a.count, a.include])).toEqual([
      ["The dog", 2, true],
      ["PASSPORT", 7, true],
      ["My phone", 1, false],
    ]);
    const quote = d.whoWroteThat.find((w) => w.id === "wwt-3-1")!;
    expect([quote.include, quote.quote]).toEqual([true, "the GOOD tupperware"]);
    expect(d.whoWroteThat.find((w) => w.id === "wwt-3-0000abcd")!.include).toBe(false);
    expect(d.mostLikely[0].include).toBe(false);
    expect(st.aliases).toEqual({ Sammy: { memberId: "d-sam", group: "Sammy" } });
    // mergeDraft with no earlier draft is the fresh draft.
    expect(mergeDraft(null, draftFromPreview(PREVIEW))).toEqual(draftFromPreview(PREVIEW));
  });

  it("PR43 #9: a CSV change or failed preview drops the stale preview and locks Import", () => {
    let st = workbenchSession(EMPTY_WORKBENCH, { type: "csv", csv: "v1", fileName: "family.csv" });
    const v1 = st.csvVersion;
    st = workbenchSession(st, { type: "preview-ok", csvVersion: v1, preview: PREVIEW, aliases: {} });
    expect(canImport(st)).toBe(true);

    // Editing the CSV: the preview and decisions belong to the old text.
    st = workbenchSession(st, { type: "csv", csv: "v2", fileName: null });
    expect([st.preview, st.draft, canImport(st)]).toEqual([null, null, false]);
    // A late reply for the old text is ignored.
    st = workbenchSession(st, { type: "preview-ok", csvVersion: v1, preview: PREVIEW, aliases: {} });
    expect(canImport(st)).toBe(false);

    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: {} });
    expect(canImport(st)).toBe(true);
    // Re-previewing (the Preview button) and failing drops the old preview too.
    const failed = workbenchSession(st, { type: "preview-failed", csvVersion: st.csvVersion, mode: "load", error: "bad CSV", aliases: {} });
    expect([failed.preview, failed.draft, failed.error, canImport(failed)]).toEqual([null, null, "bad CSV", false]);
    // A failed roster remap keeps the preview on screen (to undo it) but it shows the OLD mapping: locked.
    const remapFailed = workbenchSession(st, { type: "preview-failed", csvVersion: st.csvVersion, mode: "remap", error: "x", aliases: {} });
    expect([remapFailed.draft === st.draft, canImport(remapFailed)]).toEqual([true, false]);

    expect(importEnabled({ busy: false, canImport: false, total: 3, problems: [] })).toBe(false);
    expect(importEnabled({ busy: false, canImport: true, total: 3, problems: [] })).toBe(true);
    expect(importEnabled({ busy: true, canImport: true, total: 3, problems: [] })).toBe(false);
  });

  it("PR43 edge #1: a failed remap re-preview locks Import until a fresh preview succeeds", () => {
    let st = workbenchSession(EMPTY_WORKBENCH, { type: "csv", csv: "v1", fileName: "family.csv" });
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: {} });
    expect(canImport(st)).toBe(true);

    // The GM ignores Maya; the re-preview with the alias map answers 413.
    const attempted = overrideRespondent(st.aliases, PREVIEW.respondents[1], null);
    st = workbenchSession(st, { type: "preview-failed", csvVersion: st.csvVersion, mode: "remap", error: CSV_TOO_LARGE, aliases: attempted });
    expect(canImport(st)).toBe(false);
    expect(st.previewStale).toBe(true);
    expect(st.error).toBe(CSV_TOO_LARGE);
    // The old preview stays visible, with the attempted override's chip so it can be undone.
    expect(st.preview).toBe(PREVIEW);
    expect(overrideGroups(st.aliases).map((g) => g.group)).toEqual(["Maya B"]);
    // Draft edits don't unlock it.
    st = workbenchSession(st, { type: "draft", action: { type: "toggle", section: "whoWroteThat", id: "wwt-3-1" } });
    expect(canImport(st)).toBe(false);

    // The preview UI shows why and keeps Import disabled.
    const onImport = () => {};
    const found: Clickable[] = [];
    const walk = (n: ReactNode) => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!isValidElement<{ children?: ReactNode; onClick?: unknown }>(n)) return;
      if (n.props.onClick === onImport) found.push(n as Clickable);
      walk(n.props.children);
    };
    const props = previewProps(st.draft!, { canImport: canImport(st), stale: st.previewStale, overrides: st.aliases, onImport });
    walk(WorkbenchPreview(props));
    expect(found[0].props.disabled).toBe(true);
    const html = renderToStaticMarkup(<WorkbenchPreview {...props} />);
    expect(html).toContain('data-testid="gm-forms-stale"');
    expect(html).toContain("“Maya B / Auntie M” → ignored ✕");

    // Undo the remap (a fresh preview succeeds): Import comes back, the GM's work intact.
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: undoOverride(st.aliases, "Maya B") });
    expect([canImport(st), st.previewStale, st.error]).toEqual([true, false, null]);
    expect(st.draft!.whoWroteThat.find((w) => w.id === "wwt-3-1")!.include).toBe(true);

    // Loading a smaller CSV also clears it.
    const stale = workbenchSession(st, { type: "preview-failed", csvVersion: st.csvVersion, mode: "remap", error: "x", aliases: {} });
    expect(workbenchSession(stale, { type: "csv", csv: "small", fileName: null }).previewStale).toBe(false);
  });

  it("PR43 edge #2: exclusions and edits stick across a round vanishing and coming back", () => {
    let st = workbenchSession(EMPTY_WORKBENCH, { type: "csv", csv: "a,b", fileName: null });
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: {} });
    st = workbenchSession(st, { type: "draft", action: { type: "toggle", section: "mostLikely", id: "ml-4" } });
    st = workbenchSession(st, { type: "draft", action: { type: "edit", section: "mostLikely", id: "ml-4", field: "prompt", value: "Who ghosts us next?" } });
    st = workbenchSession(st, { type: "draft", action: { type: "toggle-answer", id: "ss-3", index: 2 } });

    // Ignoring the round's sole voter makes ml-4 (and the dog answer) vanish from the preview.
    const ignoredMaya = overrideRespondent({}, PREVIEW.respondents[1], null);
    const vanished: FormsCsvPreview = {
      ...PREVIEW,
      mostLikely: [],
      surveySays: [{ ...PREVIEW.surveySays[0], answers: PREVIEW.surveySays[0].answers.slice(0, 2) }],
    };
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: vanished, aliases: ignoredMaya });
    expect(st.draft!.mostLikely).toEqual([]);

    // Undo the ignore: the round is back, STILL excluded, with its edited prompt.
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: {} });
    expect(st.draft!.mostLikely.map((m) => [m.id, m.include, m.prompt])).toEqual([["ml-4", false, "Who ghosts us next?"]]);
    expect(st.draft!.surveySays[0].answers.map((a) => a.include)).toEqual([true, true, false]);
    expect(buildImportRequest(st.draft!).mostLikely).toEqual([]);

    // Even after a failed load in between (same CSV), the sticky decisions hold.
    st = workbenchSession(st, { type: "preview-failed", csvVersion: st.csvVersion, mode: "load", error: "x", aliases: {} });
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: {} });
    expect(st.draft!.mostLikely[0].include).toBe(false);

    // A different CSV starts clean.
    st = workbenchSession(st, { type: "csv", csv: "other", fileName: null });
    st = workbenchSession(st, { type: "preview-ok", csvVersion: st.csvVersion, preview: PREVIEW, aliases: {} });
    expect(st.draft!.mostLikely.map((m) => [m.include, m.prompt])).toEqual([[true, PREVIEW.mostLikely[0].prompt]]);
  });

  it("PR43 #10: an oversized CSV gets a CSV-specific message (client gate and server 413)", () => {
    expect(csvError(new ApiError(413, "payload_too_large", "That photo or video is too big"))).toBe(CSV_TOO_LARGE);
    expect(CSV_TOO_LARGE).toContain("CSV is too large (max 2 MiB)");
    expect(csvError(new ApiError(400, "bad_csv", "That CSV has no header row"))).toBe("That CSV has no header row");
    expect(csvSizeProblem(MAX_CSV_BYTES)).toBeNull();
    expect(csvSizeProblem(MAX_CSV_BYTES + 1)).toBe(CSV_TOO_LARGE);
    // Bytes, as the server counts them: a multi-byte name costs more than its length.
    expect(csvBytes("Zoë")).toBe(4);
  });

  it("PR43 #8: Most Likely imports every pick of a multi-select answer", () => {
    const multi: FormsCsvPreview = {
      ...PREVIEW,
      mostLikely: [
        {
          id: "ml-4",
          prompt: "Who is most likely to go MIA for 6 months?",
          tally: [
            { memberId: "d-sam", name: "Cousin Sam", count: 2 },
            { memberId: "d-hal", name: "Grandpa Hal", count: 1 },
          ],
          votes: [
            { voterMemberId: "d-rose", targetMemberId: "d-sam" },
            { voterMemberId: "d-rose", targetMemberId: "d-hal" },
            { voterMemberId: "d-maya", targetMemberId: "d-sam" },
          ],
          unmatched: [],
        },
      ],
    };
    const body = buildImportRequest(draftFromPreview(multi));
    expect(body.mostLikely?.[0]?.votes).toEqual(multi.mostLikely[0].votes);
    // The tally the GM approves sums to exactly the votes sent.
    expect(multi.mostLikely[0]!.tally.reduce((n, t) => n + t.count, 0)).toBe(body.mostLikely![0]!.votes!.length);
    const html = renderToStaticMarkup(<WorkbenchPreview {...previewProps(draftFromPreview(multi), { section: "mostLikely" })} />);
    expect(html).toContain("3 votes");
  });

  it("PR43 #3: the Google Forms tab stays mounted (hidden) after its first visit", () => {
    expect(KEEP_MOUNTED).toContain("forms");
    const child = <p>workbench</p>;
    const render = (tab: Tab, opened: ReadonlySet<Tab>) => KeptTab({ id: "forms", tab, opened, children: child });
    expect(render("roster", new Set())).toBeNull();
    let opened: ReadonlySet<Tab> = new Set();
    opened = keepOpened(opened, "forms");
    expect(keepOpened(opened, "forms")).toBe(opened);
    const active = render("forms", opened)!;
    const away = render("roster", opened)!;
    expect(active.props.hidden).toBe(false);
    expect(away.props.hidden).toBe(true);
    // Same element, same position: React keeps the workbench's state across the switch.
    expect(away.type).toBe(active.type);
    expect(away.props.children).toBe(child);
  });
});
