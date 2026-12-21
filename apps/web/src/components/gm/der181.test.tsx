/**
 * DER-181: the built-ins switch and "Clear all", clicked through the real panels. The repo has no DOM test renderer, so
 * a small hook runtime stands in for React's: it calls the panel, keeps its state between calls and clicks the
 * handlers found in the element tree.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeudBoardListItem, GmStudioOverview, SentenceStarterListItem, SurveyAnswer, SurveyQuestion } from "@rewind-rumble/protocol";
import type { ApiClient } from "../../api/client";
import { BuiltinsToggle, keepDraft, type BuiltinsToggleProps } from "./BuiltinsToggle";
import { FeudBoardsPanel, playingBoardIds } from "./FeudBoardsPanel";
import { playingStarterIds, SentenceStartersPanel } from "./SentenceStartersPanel";
import presets from "../../../../../content/survey-presets.json";
import { moderationPlan } from "./ModerationPanel";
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
    expect(playingBoardIds(boards, "cozy")).toEqual(["p", "gm"]);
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
  const over = "Over cap — won't play";
  const needs = "Needs answers to play";
  it("fills six slots from the unanswered Unhinged deck", () => {
    const plan = classifySurvey(presets.unhinged as SurveyQuestion[], [], ids);
    expect(plan.filter((s) => s === play)).toHaveLength(6);
    expect(plan.slice(2, 6)).toEqual(Array(4).fill(needs));
    expect(plan.at(-1)).toBe(over);
  });
  it("keeps a live poll after six unanswered scenarios", () => {
    const scenario = { ...QUESTION, kind: "scenario" as const };
    expect(classifySurvey([...Array(6).fill(scenario), QUESTION], [], ids)).toEqual([...Array(6).fill(needs), play]);
    expect(classifySurvey([scenario], [ANSWER], ids)).toEqual([play]);
    expect(classifySurvey([{ ...scenario, choices: [] }], [{ ...ANSWER, memberId: "1", customAnswer: "pie" }], ids)).toEqual([play]);
  });
  it("does not charge a local slot for a third ML board", () => {
    const ml = ["a", "b", "c"].map((id) => ({ ...QUESTION, kind: "most-likely" as const, id }));
    const votes = ml.flatMap(({ id }) => ["1", "2"].map((memberId) => ({ ...ANSWER, questionId: id, memberId, targetMemberId: memberId })));
    expect(classifySurvey([...ml, ...Array(4).fill(QUESTION)], votes, ids)).toEqual([play, play, "Over 2-board cap — won't play", play, play, play, play]);
  });
  const photo = { status: "approved", kind: "photo", assignedAct: "receipts" } as const;
  it("marks the sixth approved Receipt and fourth Freeze clip over cap", () => {
    const photos = Array.from({ length: 6 }, () => ({ ...photo }));
    const clips = Array.from({ length: 4 }, () => ({ ...photo, kind: "video" as const, assignedAct: "freeze-frame" as const }));
    const plan = moderationPlan([...photos, ...clips], []);
    expect(plan.receipts).toEqual(photos);
    expect(photos.map(plan.label)).toEqual([...Array(5).fill(play), over]);
    expect(clips.map(plan.label)).toEqual([play, play, play, over]);
  });
  it("puts assigned media before pending unassigned media, then prompts", () => {
    const pending = { ...photo, status: "pending", assignedAct: "unassigned" } as const;
    const prompt = { status: "pending", assignedAct: "receipts" } as const;
    const plan = moderationPlan([pending, photo, { ...photo, status: "rejected" }], [prompt]);
    expect(plan.receipts).toEqual([photo, pending, prompt]);
    expect(plan.label(prompt)).toBe(play);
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
  const over = "Over 15-round cap — won't play";
  it("reserves four open walls independently of boards and classic rounds", async () => {
    const ml = Array.from({ length: 7 }, (_, i) => ({ ...boards("ml")[0], id: "ml" + i }));
    const open = Array.from({ length: 8 }, (_, i) => ({ ...QUESTION, id: "o" + i, kind: "open" as const, choices: [] }));
    const qs = [...polls.slice(0, 3), ...ml, ...open];
    const written = votes(open).map((a) => ({ ...a, targetMemberId: null, customAnswer: "yes" }));
    const answers = [...votes(ml), ...written];
    const plan = classifySurvey(qs, answers, ids);
    expect(plan.filter((label) => label === play)).toHaveLength(9);
    expect(plan.slice(-4)).toEqual(Array(4).fill("Over cap — won't play"));
    expect(classifySurvey(qs, answers, ids, 8).slice(0, 3)).toEqual([play, over, over]);
    expect(classifySurvey(open, [written[0], written[0], { ...written[1], customAnswer: " " }], ids)[0]).toBe("Needs answers to play");
    const { s } = await mount(qs, answers, { ids });
    expect(s.text()).toContain("4 open walls (9 of 18 will play)");
  });

  it("reserves both imported boards before allocating the five remaining classic slots", async () => {
    const ml = boards("forms-ml-");
    const qs = [...polls, ...ml];
    expect(classifySurvey(qs, votes(ml), ids).slice(0, 6)).toEqual(Array(6).fill(play));
    expect(classifySurvey(qs, votes(ml), ids, 8).slice(0, 6)).toEqual([...Array(5).fill(play), over]);
    const { s } = await mount(qs, votes(ml), { ids, importedHotSeatRounds: 8 });
    expect(s.text()).toContain("5 of 6 will play");
  });
  it("does not charge local boards twice", () => {
    const ml = boards("local-");
    expect(classifySurvey([...ml, ...polls.slice(0, 4)], votes(ml), ids, 8)).toEqual(Array(6).fill(play));
  });
  it("allocates classic slots to imported live polls in draft order", () => {
    const qs = [...boards("forms-ml-"), ...polls];
    expect(classifySurvey(qs, [], ids, 8)).toEqual([...Array(2).fill("CSV import · separate cap"), ...Array(5).fill(play), over]);
  });

  it("counts only the first six questions in a long draft", async () => {
    const { s } = await mount(Array.from({ length: 7 }, (_, i) => ({ ...QUESTION, id: `q${i}` })));
    expect(s.text()).toContain("6 of 7 will play");
    const mixed = await mount([QUESTION, { ...QUESTION, id: "forms-ml-1", kind: "most-likely" }]);
    expect(mixed.s.text()).toContain("1 of 1 will play");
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
  expect(inputs[0].props).toMatchObject({ "aria-label": "Your answer", maxLength: 140 });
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
