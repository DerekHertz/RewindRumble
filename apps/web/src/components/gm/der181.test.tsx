/**
 * DER-181: the built-ins switch and "Clear all", clicked through the real panels. The repo has no DOM test renderer, so
 * a small hook runtime stands in for React's: it calls the panel, keeps its state between calls and clicks the
 * handlers found in the element tree.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeudBoardListItem, GmStudioOverview, SentenceStarterListItem, SurveyAnswer, SurveyQuestion } from "@rewind-rumble/protocol";
import { createDemoClient, DemoStore } from "../../demo/demoStore";
import { ApiError, createApiClient, type ApiClient } from "../../api/client";
import { BuiltinsToggle, keepDraft, type BuiltinsToggleProps } from "./BuiltinsToggle";
import { BoardEditor, ShowPanel, resizeBoard } from "./ShowPanel";
import { FeudBoardsPanel, playingBoardIds } from "./FeudBoardsPanel";
import { playingStarterIds, SentenceStartersPanel } from "./SentenceStartersPanel";
import presets from "../../../../../content/survey-presets.json";
import { PromptTools } from "./PromptTools";
import { moderationPlan, ModerationPanel } from "./ModerationPanel";
import { Portal } from "../../pages/SubmitPortal";
import { PromptsStep } from "../submit/PromptsStep";
import { SurveyStep } from "../submit/SurveyStep";
import { ChoiceGrid } from "@rewind-rumble/design-system";
import { classifySurvey, SurveyPanel } from "./SurveyPanel";

const rt = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, effects: [] as (() => unknown)[], played: [] as string[] }));

vi.mock("../../api/ApiProvider", () => ({ useApi: () => ({ submit: { selfieUrl: () => undefined } }) }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (init: unknown) => {
    const n = rt.at++;
    if (!(n in rt.slots)) rt.slots[n] = typeof init === "function" ? (init as () => unknown)() : init;
    return [rt.slots[n], (v: unknown) => (rt.slots[n] = typeof v === "function" ? (v as (p: unknown) => unknown)(rt.slots[n]) : v)];
  },
  useEffect: (fn: () => unknown, deps: unknown[]) => {
    const n = rt.at++;
    const prev = rt.slots[n] as unknown[] | undefined;
    if (!prev || deps.some((d, i) => !Object.is(d, prev[i]))) rt.effects.push(fn);
    rt.slots[n] = deps;
  },
  useRef: (current: unknown) => ({ current }),
  useMemo: (fn: () => unknown) => fn(),
  useCallback: (fn: unknown) => fn,
}));
vi.mock("@rewind-rumble/design-system", async (original) => ({
  ...(await original<typeof import("@rewind-rumble/design-system")>()),
  useArcadeSfx: () => ({ play: (id: string) => rt.played.push(id) }),
}));

type Props = Record<string, unknown> & { children?: ReactNode };
type El = ReactElement<Props>;

const elements = (node: ReactNode): El[] => {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  if (node.type === BoardEditor) return [node, ...elements(BoardEditor(node.props as unknown as Parameters<typeof BoardEditor>[0]))];
  if (node.type === BuiltinsToggle) return [node, ...elements(BuiltinsToggle(node.props as unknown as BuiltinsToggleProps))];
  return [node, ...elements(node.props.children)];
};
const textOf = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(textOf).join("") : isValidElement<Props>(node) ? textOf(node.props.children) : typeof node === "string" || typeof node === "number" ? String(node) : "";

/** Renders until the effects settle. */
function screen(render: () => ReactElement) {
  const draw = (): El[] => {
    for (let i = 0; i < 10; i++) {
      rt.at = 0;
      const els = elements(render());
      const run = rt.effects.splice(0);
      if (run.length === 0) return els;
      run.forEach((fn) => fn());
    }
    throw new Error("effects never settled");
  };
  const settle = async () => {
    draw();
    await new Promise((r) => setTimeout(r, 0));
  };
  const find = (what: string, nth = 0) => draw().filter((e) => e.props["data-testid"] === what || (e.props.onClick && textOf(e).includes(what)))[nth];
  return {
    settle,
    find,
    draw,
    ids: (attr: string) => draw().flatMap((e) => (e.props[attr] ? [e.props[attr]] : [])),
    heading: () => textOf(draw().find((e) => e.type === "h3")),
    text: () => draw().map((e) => textOf(e)).join("\n"),
    click: async (what: string, nth = 0) => {
      const el = find(what, nth);
      if (!el) throw new Error(`nothing to click: ${what}`);
      if (el.props.disabled) throw new Error(`disabled: ${what}`);
      (el.props.onClick as () => void)();
      await settle();
    },
  };
}

beforeEach(() => {
  rt.slots = [];
  rt.effects = [];
  rt.played = [];
});

const board = (id: string, source: FeudBoardListItem["source"]): FeudBoardListItem => ({
  id,
  prompt: `Name ${id}`,
  answers: [{ label: "A", points: 50 }, { label: "B", points: 30 }, { label: "C", points: 20 }],
  source,
  approved: true,
});
const starter = (id: string, source: SentenceStarterListItem["source"]): SentenceStarterListItem => ({ id, text: `${id} always ____`, source, approved: true, edited: false });

describe("DER-181: which boards and starters play with the built-ins off", () => {
  it("leaves only the GM's and the players'", () => {
    const boards = [board("bi", "builtin"), board("gm", "gm"), board("p", "player")];
    expect(playingBoardIds(boards, "cozy")).toEqual(["p", "gm", "bi"]);
    expect(playingBoardIds(boards.slice(0, 2), "cozy")).toEqual(["gm", "bi"]);
    expect(playingBoardIds(boards.slice(0, 2), "cozy", false)).toEqual(["gm"]);
    expect(playingBoardIds(boards, "cozy", false)).toEqual(["p", "gm"]);
    const starters = [starter("bi", "builtin"), starter("gm", "gm")];
    expect(playingStarterIds(starters, null)).toEqual(["gm", "bi"]);
    expect(playingStarterIds(starters, null, false)).toEqual(["gm"]);
  });

  it("closes only an open edit of a built-in", () => {
    const list = [board("bi", "builtin"), board("gm", "gm")];
    expect(keepDraft({ id: "bi" }, list, false)).toBeNull();
    expect(keepDraft({ id: "bi" }, list, true)).toEqual({ id: "bi" });
    expect(keepDraft({ id: "gm" }, list, false)).toEqual({ id: "gm" });
    expect(keepDraft({ id: null }, list, false)).toEqual({ id: null });
  });
});

describe.each([
  { name: "FeudBoardsPanel", Panel: FeudBoardsPanel, attr: "data-board-id", testId: "gm-feud-builtins-toggle", noun: "boards" },
  { name: "SentenceStartersPanel", Panel: SentenceStartersPanel, attr: "data-starter-id", testId: "gm-sentence-builtins-toggle", noun: "starters" },
])("DER-181: $name built-ins switch", ({ Panel, attr, testId, noun }) => {
  const mount = async (start = true) => {
    let includeBuiltins = start;
    const sent: boolean[] = [];
    const boards = () => Promise.resolve({ boards: [board("gm-1", "gm"), board("bi-1", "builtin"), board("bi-2", "builtin")], includeBuiltins });
    const starters = () => Promise.resolve({ starters: [starter("gm-1", "gm"), starter("bi-1", "builtin"), starter("bi-2", "builtin")], includeBuiltins });
    const set = <T,>(list: () => T) => (on: boolean) => {
      sent.push(on);
      includeBuiltins = on;
      return list();
    };
    const api = {
      gm: { listFeudBoards: boards, listSentenceStarters: starters, setFeudBuiltins: set(boards), setSentenceStarterBuiltins: set(starters) },
    } as unknown as ApiClient;
    const s = screen(() => Panel({ api, spice: "cozy" }));
    await s.settle();
    return { s, sent };
  };

  it("lists everything while on, and one click hides the built-ins and their count", async () => {
    const { s, sent } = await mount();
    expect(s.ids(attr)).toEqual(["gm-1", "bi-1", "bi-2"]);
    expect(s.heading()).toContain("(3)");
    expect(s.draw().filter((e) => e.props["data-playing"]).map((e) => e.props[attr])).toEqual(["gm-1"]);
    expect(s.find(testId)?.props).toMatchObject({ role: "switch", "aria-checked": true, "aria-label": `Include built-in demo ${noun}` });
    await s.click(testId);
    expect(sent).toEqual([false]);
    expect(s.ids(attr)).toEqual(["gm-1"]);
    expect(s.heading()).toContain("(1)");
    expect(s.find(testId)?.props["aria-checked"]).toBe(false);
    expect(s.text()).toContain(`Built-in demo ${noun} are off (2 hidden). Add your own below or let players pitch from /submit.`);
    await s.click(testId);
    expect(sent).toEqual([false, true]);
    expect(s.ids(attr)).toHaveLength(3);
  });

  it("starts from the server's saved switch", async () => {
    const { s } = await mount(false);
    expect(s.ids(attr)).toEqual(["gm-1"]);
  });

  it("closes an open edit of a built-in, so it can't lock the other cards", async () => {
    const { s } = await mount();
    await s.click("✏️ Edit", 1);
    expect(s.ids(attr), "the editor replaced the built-in's card").toEqual(["gm-1", "bi-2"]);
    expect(s.find("✏️ Edit")?.props.disabled).toBe(true);
    await s.click(testId);
    expect(s.find("✏️ Edit")?.props.disabled).toBe(false);
    await s.click(testId);
    expect(s.ids(attr)).toEqual(["gm-1", "bi-1", "bi-2"]);
  });

  it("keeps an open edit of the GM's own", async () => {
    const { s } = await mount();
    await s.click("✏️ Edit", 0);
    await s.click(testId);
    expect(s.ids(attr), "still in the editor").toEqual([]);
  });
});

const QUESTION: SurveyQuestion = { id: "q1", kind: "wyr", prompt: "Pie OR cake?", choices: ["Pie", "Cake"], allowCustomAnswer: false };
const ANSWER = { questionId: "q1", memberId: "d-rose", memberName: "Grandma Rose", selectedChoice: 0 } as unknown as SurveyAnswer;

describe("DER-183: tonight's lineup", () => {
  const ids = Array.from({ length: 10 }, (_, i) => String(i));
  const play = "▶ Plays tonight";
  const boardLabel = "▶ Plays as Feud board";
  const needs = "Needs answers to play";
  it("fills seven slots from the unanswered Unhinged deck", () => {
    const plan = classifySurvey(presets.unhinged as SurveyQuestion[], [], ids);
    expect(plan.filter((s) => s === play)).toHaveLength(7);
    expect(plan.slice(2, 6)).toEqual(Array(4).fill(needs));
    expect(plan.every((s) => s === play || s === needs)).toBe(true);
  });
  it("keeps a live poll after six unanswered scenarios", () => {
    const scenario = { ...QUESTION, kind: "scenario" as const };
    expect(classifySurvey([...Array(6).fill(scenario), QUESTION], [], ids)).toEqual([...Array(6).fill(needs), play]);
    expect(classifySurvey([scenario], [ANSWER], ids)).toEqual([play]);
    expect(classifySurvey([{ ...scenario, choices: [] }], [{ ...ANSWER, memberId: "1", customAnswer: "pie" }], ids)).toEqual([play]);
  });
  it("plays every answered board alongside all local questions", () => {
    const ml = ["a", "b", "c", "d", "e"].map((id) => ({ ...QUESTION, kind: "most-likely" as const, id }));
    const votes = ml.flatMap(({ id }) => ["1", "2"].map((memberId) => ({ ...ANSWER, questionId: id, memberId, targetMemberId: memberId })));
    expect(classifySurvey([...ml, ...Array(4).fill(QUESTION)], votes, ids)).toEqual([...Array(5).fill(boardLabel), ...Array(4).fill(play)]);
  });
  const photo = { memberId: "1", status: "approved", kind: "photo", assignedAct: "receipts" } as const;
  const prompt = { memberId: "1", category: "quote", answerText: "Hi", status: "pending", assignedAct: "receipts" } as const;
  it("plays the eleventh receipt and sixth freeze clip", () => {
    const photos = Array.from({ length: 11 }, () => ({ ...photo }));
    const clips = Array.from({ length: 6 }, () => ({ ...photo, kind: "video" as const, assignedAct: "freeze-frame" as const }));
    const plan = moderationPlan([...photos, ...clips], []);
    expect(plan.receipts).toEqual(photos);
    expect(photos.map(plan.label)).toEqual(Array(11).fill("▶ Plays in Act 1"));
    expect(clips.map(plan.label)).toEqual(Array(6).fill("▶ Plays in Act 2"));
    expect(plan.scrapbook).toEqual([]);
  });
  it("reserves explicit prompts before rotating auto photos and includes non-player Hot Seat prompts", () => {
    const pending = { ...photo, status: "pending", assignedAct: "unassigned" } as const;
    const next = { ...pending, memberId: "2" };
    const hot = Array.from({ length: 9 }, () => ({ ...prompt, assignedAct: "hot-seat" as const }));
    const plan = moderationPlan([pending, photo, { ...photo, status: "rejected" }, pending, next],
      [prompt, ...hot, { ...hot[0], memberId: "gone", aboutName: "Sky" }], [{ id: "1" }]);
    expect(plan.receipts).toEqual([photo, prompt, pending, next, pending]);
    expect(plan.label(prompt)).toBe("▶ Plays in Act 1");
    expect(plan.hot).toHaveLength(10);
    expect(hot.map(plan.label)).toEqual(Array(9).fill("▶ Plays in Hot Seat"));
    const auto = { ...prompt, assignedAct: "unassigned" as const };
    expect(moderationPlan([pending], [auto]).receipts).toEqual([pending]);
    expect(moderationPlan([], [prompt, auto]).receipts).toEqual([prompt]);
    expect(moderationPlan([{ ...pending, status: "rejected" }], [auto]).receipts).toEqual([auto]);
  });
});

describe("DER-181: SurveyPanel Clear all", () => {
  const mount = async (surveyQuestions: SurveyQuestion[], surveyAnswers: SurveyAnswer[] = [], { blindBoxMode = false, importedHotSeatRounds = 0, ids = [] as string[] } = {}) => {
    let overview = { importedHotSeatRounds, members: ids.map((id) => ({ id, name: id, avatar: { bodyColor: "lavender" } })), surveyQuestions, surveyAnswers, blindBoxMode } as unknown as GmStudioOverview;
    const saved: { questions: SurveyQuestion[] }[] = [];
    /** What the next save waits on; a throw fails it. */
    const net = { gate: async () => {} };
    const api = {
      gm: {
        memberSelfieUrl: () => undefined,
        saveSurveyQuestions: async (req: { questions: SurveyQuestion[] }) => {
          saved.push(req);
          await net.gate();
          return { ...overview, surveyQuestions: req.questions, surveyAnswers: req.questions.length ? surveyAnswers : [] };
        },
        loadSurveyPreset: async () => ({ ...overview, surveyQuestions, surveyAnswers }),
      },
    } as unknown as ApiClient;
    const s = screen(() => SurveyPanel({ api, overview, setOverview: (o: GmStudioOverview) => void (overview = o), refresh: async () => {} } as unknown as Parameters<typeof SurveyPanel>[0]));
    await s.settle();
    return { s, saved, net, questions: () => overview.surveyQuestions };
  };

  const ids = Array.from({ length: 10 }, (_, i) => String(i));
  const polls = Array.from({ length: 6 }, (_, i) => ({ ...QUESTION, id: `w${i}` }));
  const boards = (prefix: string) => [1, 2].map((i) => ({ ...QUESTION, id: prefix + i, kind: "most-likely" as const, choices: [] }));
  const votes = (qs: SurveyQuestion[]) => qs.flatMap(({ id }) => ids.slice(0, 2).map((memberId) =>
    ({ ...ANSWER, questionId: id, memberId, targetMemberId: memberId, selectedChoice: null })));
  const play = "▶ Plays tonight";
  const boardLabel = "▶ Plays as Feud board";
  it("plays all open walls alongside boards and classic rounds", async () => {
    const ml = Array.from({ length: 7 }, (_, i) => ({ ...boards("ml")[0], id: "ml" + i }));
    const open = Array.from({ length: 8 }, (_, i) => ({ ...QUESTION, id: "o" + i, kind: "open" as const, choices: [] }));
    const qs = [...polls.slice(0, 3), ...ml, ...open];
    const written = votes(open).map((a) => ({ ...a, targetMemberId: null, customAnswer: "yes" }));
    const answers = [...votes(ml), ...written];
    const plan = classifySurvey(qs, answers, ids);
    expect(plan).toEqual([...Array(3).fill(play), ...Array(7).fill(boardLabel), ...Array(8).fill("▶ Plays as Open Wall")]);
    expect(classifySurvey(open, [written[0], written[0], { ...written[1], customAnswer: " " }], ids)[0]).toBe("Needs answers to play");
    const { s } = await mount(qs, answers, { ids });
    expect(s.text()).toContain("18 of 18 will play");
  });

  it("keeps all six classic slots behind two imported boards", async () => {
    const ml = boards("forms-ml-");
    const qs = [...polls, ...ml];
    expect(classifySurvey(qs, votes(ml), ids).slice(0, 6)).toEqual(Array(6).fill(play));
    expect(classifySurvey(qs, votes(ml), ids).slice(6)).toEqual([boardLabel, boardLabel]);
    const { s } = await mount(qs, votes(ml), { ids, importedHotSeatRounds: 8 });
    expect(s.text()).toContain("8 of 8 will play");
  });
  it("does not charge local boards twice", () => {
    const ml = boards("local-");
    expect(classifySurvey([...ml, ...polls.slice(0, 4)], votes(ml), ids)).toEqual([boardLabel, boardLabel, ...Array(4).fill(play)]);
  });
  it("allocates classic slots to imported live polls in draft order", () => {
    const qs = [...boards("forms-ml-"), ...polls];
    expect(classifySurvey(qs, [], ids)).toEqual(Array(8).fill(play));
  });

  it("counts every eligible question in a long draft", async () => {
    const { s } = await mount(Array.from({ length: 9 }, (_, i) => ({ ...QUESTION, id: `q${i}` })));
    expect(s.text()).toContain("9 of 9 will play");
    const mixed = await mount([QUESTION, { ...QUESTION, id: "forms-ml-1", kind: "most-likely" }]);
    expect(mixed.s.text()).toContain("1 of 2 will play");
  });

  it("asks before clearing a saved deck, then saves an empty one", async () => {
    const { s, saved, questions } = await mount([QUESTION], [ANSWER]);
    await s.click("gm-survey-clear-all");
    expect(saved).toEqual([]);
    expect(s.text()).toContain("Their answers (1) will be deleted");
    await s.click("Keep my questions");
    expect(s.find("gm-survey-clear-confirm")).toBeUndefined();
    expect(questions()).toHaveLength(1);

    await s.click("gm-survey-clear-all");
    await s.click("Yes, clear all");
    expect(saved).toEqual([{ questions: [] }]);
    expect(questions()).toEqual([]);
    expect(s.text()).toContain("Question editor (0)");
    expect(s.find("💾 Save questions")?.props.disabled, "nothing left unsaved").toBe(true);
    expect(s.find("gm-survey-clear-all")?.props.disabled).toBe(true);
    expect(rt.played).toEqual(["success"]);
    expect(s.find("gm-survey-clear-confirm")).toBeUndefined();
  });

  it("swaps places with the starter deck confirm, never both at once", async () => {
    const { s } = await mount([QUESTION], [ANSWER]);
    await s.click("gm-survey-clear-all");
    await s.click("Load Cozy Deck");
    expect(s.find("gm-survey-clear-confirm")).toBeUndefined();
    expect(s.find("Yes, load it")).toBeDefined();
    await s.click("gm-survey-clear-all");
    expect(s.find("Yes, load it")).toBeUndefined();
    expect(s.find("Yes, clear all")).toBeDefined();
  });

  it("drops an unsaved deck at once, without a confirm or a save", async () => {
    const { s, saved } = await mount([]);
    expect(s.find("gm-survey-clear-all")?.props.disabled, "nothing to clear").toBe(true);
    await s.click("Would You Rather");
    expect(s.text()).toContain("Question editor (1)");
    await s.click("gm-survey-clear-all");
    expect(s.text()).toContain("Question editor (0)");
    expect(s.find("gm-survey-clear-confirm")).toBeUndefined();
    expect(saved).toEqual([]);
  });

  it("keeps the deck when the save fails", async () => {
    const { s, net, questions } = await mount([QUESTION]);
    net.gate = () => Promise.reject(new Error("offline"));
    await s.click("gm-survey-clear-all");
    await s.click("Yes, clear all");
    expect(questions()).toHaveLength(1);
    expect(s.text()).toContain("Question editor (1)");
    expect(rt.played).toEqual([]);
  });

  it("closes an open confirm when a save starts, and locks one opened during the save", async () => {
    const { s, saved, net } = await mount([QUESTION], [ANSWER]);
    await s.click("Would You Rather");
    let finish = () => {};
    net.gate = () => new Promise<void>((r) => (finish = r));
    await s.click("gm-survey-clear-all");
    // Taps that were already on their way when the save started.
    const lateClear = s.find("gm-survey-clear-all")?.props.onClick as () => void;
    const latePreset = s.find("Load Cozy Deck")?.props.onClick as () => void;
    await s.click("💾 Save questions");
    expect(s.find("gm-survey-clear-confirm")).toBeUndefined();
    lateClear();
    for (const button of ["Yes, clear all", "Keep my questions"]) expect(s.find(button)?.props.disabled, button).toBe(true);
    latePreset();
    for (const button of ["Yes, load it", "Keep my deck"]) expect(s.find(button)?.props.disabled, button).toBe(true);
    finish();
    await s.settle();
    expect(s.find("Yes, load it")?.props.disabled).toBe(false);
    expect(saved).toHaveLength(1);
  });

  it("dropping an unsaved deck closes the starter deck confirm too", async () => {
    const { s } = await mount([]);
    await s.click("Would You Rather");
    await s.click("Load Cozy Deck");
    expect(s.find("Yes, load it")).toBeDefined();
    await s.click("gm-survey-clear-all");
    expect(s.find("Yes, load it")).toBeUndefined();
  });

  it("a failed clear replaces an earlier save's success toast with the error", async () => {
    const { s, net } = await mount([QUESTION]);
    const banners = () => s.ids("tone");
    await s.click("Would You Rather");
    await s.click("💾 Save questions");
    expect(banners()).toEqual(["success"]);
    net.gate = () => Promise.reject(new Error("offline"));
    await s.click("gm-survey-clear-all");
    await s.click("Yes, clear all");
    expect(banners()).toEqual(["error"]);
  });

  it("hides peeked answers again once the deck is cleared and reloaded", async () => {
    const { s } = await mount([QUESTION], [ANSWER], { blindBoxMode: true });
    await s.click("👀 Peek");
    expect(s.ids("data-blurred")).toEqual(["false"]);
    await s.click("gm-survey-clear-all");
    await s.click("Yes, clear all");
    await s.click("Load Cozy Deck");
    expect(s.ids("data-blurred")).toEqual(["true"]);
  });
});

it("keeps Quick Prompts as the only Step 3 card", async () => {
  vi.stubGlobal("window", { scrollTo: vi.fn() });
  try {
    const initial = {
      member: { name: "Sam", avatar: {} }, myMedia: [], myPrompts: [], mySurveyAnswers: [], surveyQuestions: [],
    } as unknown as Parameters<typeof Portal>[0]["initial"];
    const s = screen(() => Portal({ token: "demo", initial }));
    await s.click("Quick Prompts");
    const section = s.draw().find((e) => e.type === "section");
    expect(elements(section?.props.children).map((e) => e.type)).toEqual([PromptsStep]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("saves and clears one open answer with no choices or note", async () => {
  const question = { ...QUESTION, kind: "open", choices: [] };
  const upsertSurveyAnswer = vi.fn(async () => ({ ...ANSWER, selectedChoice: null, customAnswer: "pie", note: null }));
  const deleteSurveyAnswer = vi.fn(async () => undefined);
  let answers: SurveyAnswer[] = [];
  const s = screen(() => {
    const step = SurveyStep({
      token: "demo", api: { upsertSurveyAnswer, deleteSurveyAnswer } as unknown as ApiClient["submit"],
      session: { surveyQuestions: [question], familyChoices: [] } as unknown as Parameters<typeof SurveyStep>[0]["session"],
      answers, onAnswersChange: (next) => { answers = next; },
    });
    const card = elements(step).find((el) => el.props.question === question)!;
    const renderCard = card.type as (props: Props) => ReactElement;
    return <>{step}{renderCard(card.props)}</>;
  });
  const inputs = s.draw().filter((e) => e.type === "input");
  expect(inputs).toHaveLength(1);
  expect(inputs[0].props["aria-label"]).toBe("Your answer");
  expect(inputs[0].props.maxLength).toBeUndefined();
  const full = "\u{1f680}".repeat(140);
  (inputs[0].props.onChange as (e: unknown) => void)({ target: { value: full + "extra" } });
  expect(s.draw().find((e) => e.type === "input")!.props.value).toBe(full);
  expect(s.text()).toContain("140 / 140");
  expect(s.draw().some((e) => e.type === ChoiceGrid || e.props.className === "rr-survey-note")).toBe(false);
  (inputs[0].props.onChange as (e: unknown) => void)({ target: { value: " pie " } });
  expect(s.text()).toContain("5 / 140");
  (s.draw().find((e) => e.type === "form")!.props.onSubmit as (e: unknown) => void)({ preventDefault: vi.fn() });
  await s.settle();
  expect(upsertSurveyAnswer).toHaveBeenCalledWith("demo", question.id, { customAnswer: "pie", note: null });
  expect(s.text()).toContain("1 / 1 answered");
  await s.click("Clear my answer");
  expect(deleteSurveyAnswer).toHaveBeenCalledWith("demo", question.id);
  expect(s.text()).toContain("0 / 1 answered");
});

describe("D-35 prompt actions", () => {
  const prompt = { id: "p", promptText: "Where were we ____", answerText: "Camping", status: "pending", category: "quote",
    assignedAct: "unassigned", memberId: "ann", memberName: "Ann", createdAt: "" } as const;
  const mountTools = () => {
    const gm = {
      moderatePrompt: vi.fn().mockResolvedValue(prompt),
      createSentenceStarter: vi.fn(),
      listFeudBoards: vi.fn().mockResolvedValue({ boards: [board("trip", "gm")] }),
      updateFeudBoard: vi.fn().mockResolvedValue({ boards: [] }),
      appendFeudBoardAnswer: vi.fn().mockResolvedValue({ boards: [] }),
      createFeudBoard: vi.fn(),
    };
    const api = { gm } as unknown as ApiClient;
    const onSaved = vi.fn();
    const s = screen(() => PromptTools({ prompt, api, members: [], onSaved }));
    return { s, gm, onSaved };
  };

  it("mounts no editor or promotion tools behind Blind Box until Peek", async () => {
    const overview = { prompts: [{ ...prompt, aboutName: "Sky" }], media: [], members: [], blindBoxMode: true } as unknown as GmStudioOverview;
    const s = screen(() => ModerationPanel({ overview, api: {} as ApiClient, setOverview: vi.fn(), refresh: vi.fn() }));
    await s.click("Prompt Answers");
    expect(s.draw().some((e) => e.type === PromptTools)).toBe(false);
    expect(s.text()).not.toContain("Camping");
    expect(s.text()).not.toContain("Sky");
    await s.click("Peek");
    expect(s.text()).toContain("about Sky");
    expect(s.draw().some((e) => e.type === PromptTools)).toBe(true);
    expect(s.text()).toContain("Camping");
  });

  it("switches between a roster member and a non-player without saving both", async () => {
    const { s, gm } = mountTools();
    await s.click("✏️ Edit");
    const field = (type: string) => s.draw().find((e) => e.type === type)!.props;
    const change = (type: string, value: string) => (field(type).onChange as (e: unknown) => void)({ target: { value } });
    expect(s.text()).toContain("Or non-player name");
    expect(field("input").maxLength).toBe(80);
    change("input", "Lee");
    change("select", "ann");
    expect(field("input").value).toBe("");
    change("input", " Sky ");
    expect(field("select").value).toBe("");
    await s.click("Save");
    expect(gm.moderatePrompt).toHaveBeenCalledWith("p", expect.objectContaining({ aboutName: "Sky", aboutMemberId: null }));
  });

  it("saves edits and creates a starter from the submitted question", async () => {
    const { s, gm, onSaved } = mountTools();
    await s.click("✏️ Edit");
    await s.click("Save");
    expect(gm.moderatePrompt).toHaveBeenCalledWith("p", { promptText: prompt.promptText, answerText: "Camping", aboutMemberId: null, aboutName: null });
    expect(onSaved).toHaveBeenCalledWith(prompt);
    await s.click("Make Sentence Starter");
    await s.click("Save");
    expect(gm.createSentenceStarter).toHaveBeenCalledWith({ text: prompt.promptText });
    expect(s.text()).toContain("Added to Sentence Starters");
  });

  it.each(["sequential", "overlapping"])("keeps both promotions after %s saves to the same board", async (timing) => {
    const store = new DemoStore({ seed: false });
    const laptop = createDemoClient(store);
    const tablet = createDemoClient(store);
    const { prompt: question, answers } = board("trip", "gm");
    await laptop.gm.createFeudBoard({ prompt: question, answers });
    const card = (api: ApiClient, answerText: string) => PromptTools({ api, members: [], prompt: { ...prompt, id: answerText, answerText }, onSaved: vi.fn() });
    const s = screen(() => <>{card(laptop, "Camping")}{card(tablet, "Hiking")}</>);
    for (const n of [0, 1]) {
      await s.click("Send to Family Feud");
      await s.click("Add to existing board", n);
    }
    const saves = s.draw().filter((e) => e.props.onClick && textOf(e) === "Save").map((e) => e.props.onClick as () => Promise<void>);
    expect(saves).toHaveLength(2);
    if (timing === "overlapping") await Promise.all(saves.map((save) => save()));
    else for (const save of saves) await save();
    expect(s.draw().filter((e) => typeof e.props.children === "string" && e.props.children.includes("Added to Family Feud"))).toHaveLength(2);
    const [current] = (await laptop.gm.listFeudBoards()).boards;
    expect(current.answers.map((a) => a.label)).toEqual(["A", "B", "C", "Camping", "Hiking"]);
    expect(current.answers.every((a) => a.points >= 1)).toBe(true);
    expect(current.answers.reduce((sum, a) => sum + a.points, 0)).toBe(100);
  });

  it("uses one GM POST carrying only the promoted answer", async () => {
    const transport = vi.fn().mockResolvedValue({ boards: [] });
    const gm = createApiClient(transport).gm;
    await gm.appendFeudBoardAnswer("trip 1", { label: "Camping", points: 1 });
    expect(transport).toHaveBeenCalledExactlyOnceWith({
      method: "POST", path: "/api/gm/feud-boards/trip%201/answers", json: { label: "Camping", points: 1 },
    });
  });

  it("mirrors server validation, ranking and point transfer in demo mode", async () => {
    const gm = createDemoClient(new DemoStore({ seed: false })).gm;
    const { prompt, answers } = board("trip", "gm");
    const { boards: [trip] } = await gm.createFeudBoard({ prompt, answers });
    for (const label of [" a ", " ", "x".repeat(61)]) {
      await expect(gm.appendFeudBoardAnswer(trip.id, { label, points: 1 })).rejects.toMatchObject({ status: 400 });
    }
    for (const points of [0, 98, 1.5]) {
      await expect(gm.appendFeudBoardAnswer(trip.id, { label: "Camping", points })).rejects.toMatchObject({ status: 400 });
    }
    const list = await gm.appendFeudBoardAnswer(trip.id, { label: " Summer\n camp ", points: 97 });
    expect(list.boards[0].answers).toEqual([
      { label: "Summer camp", points: 97 }, { label: "A", points: 1 }, { label: "B", points: 1 }, { label: "C", points: 1 },
    ]);
    for (const label of ["D", "E"]) await gm.appendFeudBoardAnswer(trip.id, { label, points: 1 });
    await expect(gm.appendFeudBoardAnswer(trip.id, { label: "F", points: 1 })).rejects.toMatchObject({ code: "board_full" });
    await expect(gm.appendFeudBoardAnswer("missing", { label: "F", points: 1 })).rejects.toMatchObject({ status: 404 });
  });

  it("sends the requested points with the new answer", async () => {
    const { s, gm } = mountTools();
    await s.click("Send to Family Feud");
    await s.click("Add to existing board");
    const points = s.draw().find((e) => e.props["aria-label"] === "Points 4")!;
    (points.props.onChange as (e: unknown) => void)({ target: { value: "97" } });
    await s.click("Save");
    expect(gm.appendFeudBoardAnswer).toHaveBeenCalledWith("trip", { label: "Camping", points: 97 });
  });

  it.each([400, 404])("keeps the draft and explains a rejected promotion (%i)", async (status) => {
    const { s, gm } = mountTools();
    await s.click("Send to Family Feud");
    await s.click("Add to existing board");
    const label = s.draw().find((e) => e.props["aria-label"] === "Answer 4")!;
    (label.props.onChange as (e: unknown) => void)({ target: { value: "Hiking" } });
    gm.appendFeudBoardAnswer.mockRejectedValueOnce(new ApiError(status, status === 400 ? "board_full" : "not_found", "This board is full."));
    await s.click("Save");
    expect(gm.appendFeudBoardAnswer).toHaveBeenCalledExactlyOnceWith("trip", { label: "Hiking", points: 1 });
    expect(gm.listFeudBoards).toHaveBeenCalledTimes(1);
    expect(gm.updateFeudBoard).not.toHaveBeenCalled();
    const alert = s.draw().find((e) => e.props.role === "alert");
    expect(textOf(alert)).toContain(status === 400 ? "This board is full" : "removed");
    expect(s.draw().find((e) => e.props["aria-label"] === "Answer 4")?.props.value).toBe("Hiking");
    expect(s.text()).not.toContain("Added to Family Feud");
  });

  it("keeps Blind Box enabled when an earlier prompt edit completes", async () => {
    let overview = { prompts: [prompt, { ...prompt, id: "other", answerText: "Hiking" }], media: [], members: [],
      blindBoxMode: false } as unknown as GmStudioOverview;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const api = { gm: {
      moderatePrompt: async (_id: string, patch: { answerText: string }) => {
        await pending;
        return { ...prompt, answerText: patch.answerText };
      },
      updateSettings: async () => ({ ...overview, blindBoxMode: true }),
    } } as unknown as ApiClient;
    const setOverview = (next: GmStudioOverview | ((prev: GmStudioOverview) => GmStudioOverview)) => {
      overview = typeof next === "function" ? next(overview) : next;
    };
    const s = screen(() => {
      const panel = ModerationPanel({ overview, api, setOverview, refresh: vi.fn() });
      const tools = elements(panel).find((e) => e.type === PromptTools);
      return <>{panel}{tools && PromptTools(tools.props as unknown as Parameters<typeof PromptTools>[0])}</>;
    });
    await s.click("Prompt Answers");
    await s.click("✏️ Edit");
    const answer = s.draw().find((e) => e.type === "textarea" && e.props.value === "Camping")!;
    (answer.props.onChange as (e: unknown) => void)({ target: { value: "Cabin" } });
    await s.click("Save");
    const toggle = s.draw().find((e) => e.props.role === "switch")!;
    await (toggle.props.onClick as () => Promise<void>)();
    expect(s.text()).not.toContain("Hiking");
    release();
    await s.settle();
    expect(overview.prompts[0].answerText).toBe("Cabin");
    expect(overview.blindBoxMode).toBe(true);
    expect(s.text()).not.toContain("Hiking");
  });

  it("adds an answer while preserving the existing board total", async () => {
    const { s, gm } = mountTools();
    await s.click("Send to Family Feud");
    await s.click("Add to existing board");
    await s.click("Save");
    expect(gm.appendFeudBoardAnswer).toHaveBeenCalledExactlyOnceWith("trip", { label: "Camping", points: 1 });
    expect(gm.listFeudBoards).toHaveBeenCalledTimes(1);
    expect(gm.updateFeudBoard).not.toHaveBeenCalled();
    expect(s.text()).toContain("Added to Family Feud");
  });

  it("prefills a new board with the prompt and answer and four point values totaling 100", async () => {
    const { s, gm } = mountTools();
    await s.click("Send to Family Feud");
    for (const n of [2, 3, 4]) {
      const row = s.draw().find((e) => e.props["aria-label"] === "Answer " + n)!;
      (row.props.onChange as (e: unknown) => void)({ target: { value: "Trip " + n } });
    }
    await s.click("Save");
    expect(gm.createFeudBoard).toHaveBeenCalledWith({ prompt: prompt.promptText, answers: [
      { label: "Camping", points: 40 }, { label: "Trip 2", points: 30 }, { label: "Trip 3", points: 20 }, { label: "Trip 4", points: 10 },
    ] });
  });
});


it("D-38 loads the lineup in Blind Box and reads and saves a board only after explicit editing", async () => {
  const api = createDemoClient(new DemoStore({ seed: false }));
  const overview = { blindBoxMode: true, members: [], media: [], prompts: [] } as unknown as GmStudioOverview;
  const board = resizeBoard({ categories: [] }, 4, 4);
  for (const category of board.categories) {
    for (const clue of category.clues) Object.assign(clue, { clue: "Which relative?", answer: "Secret answer" });
  }
  const lineup = vi.fn(async () => ({ acts: [] }));
  const load = vi.fn(async () => board);
  const save = vi.fn(async (draft: typeof board) => draft);
  Object.assign(api.gm, { lineup, jeopardyBoard: load, saveJeopardyBoard: save });
  const s = screen(() => ShowPanel({ api, overview, setOverview: () => {}, refresh: async () => {} }));
  await s.settle();
  expect(lineup).toHaveBeenCalledOnce();
  expect(s.find("Edit board and answers")).toBeUndefined();
  expect(s.text()).not.toContain("Secret answer");
  overview.blindBoxMode = false;
  expect(s.find("Edit board and answers")).toBeDefined();
  expect(load).not.toHaveBeenCalled();
  await s.click("Edit board and answers");
  expect(load).toHaveBeenCalledOnce();
  const clues = s.draw().filter((e) => e.type === "textarea");
  expect(clues).toHaveLength(16);
  (clues[15].props.onChange as (e: unknown) => void)({ target: { value: "A revised clue" } });
  const form = s.draw().find((e) => e.type === "form")!;
  await (form.props.onSubmit as (e: unknown) => Promise<void>)({ preventDefault: () => {} });
  expect(save.mock.calls[0][0].categories[3].clues[3]).toEqual({ clue: "A revised clue", answer: "Secret answer" });
  expect(s.text()).toContain("Saved for the next show.");
});
