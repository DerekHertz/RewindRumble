import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { createDemoClient, DemoStore, DEMO_LIMITS } from "./demoStore";

function makeStore(sampleContent = false) {
  let n = 0;
  let t = 0;
  return new DemoStore({
    now: () => new Date(Date.UTC(2026, 11, 1, 12, 0, t++)),
    objectUrl: () => `blob:test/${++n}`,
    randomToken: () => `rand-${++n}`,
    lanSubmitBaseUrl: "http://lan:3002",
    sampleContent,
  });
}

const photo = (name = "pic.jpg", size = 10) => new File([new Uint8Array(size)], name, { type: "image/jpeg" });

function expectNotFound(fn: () => unknown) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(404);
    return;
  }
  throw new Error("expected a 404");
}

it("saves, preserves and clears a TV nickname and rejects invalid edits atomically", () => {
  const store = makeStore();
  const id = "demo-grandma-rose";
  const avatar = store.getSession(id).member.avatar;
  const nickname = "\u{1f389}".repeat(30);
  expect(store.updateAvatar(id, { ...avatar, nickname: " " + nickname + " " }).nickname).toBe(nickname);
  for (const bad of [nickname + "x", "a\u0080b"]) {
    expect(() => store.updateAvatar(id, { ...avatar, nickname: bad })).toThrow(ApiError);
  }
  expect(store.updateAvatar(id, avatar).nickname).toBe(nickname);
  expect(store.updateAvatar(id, { ...avatar, nickname: "  " }).nickname).toBeUndefined();
});

describe("seeding", () => {
  it("loads the fictional demo family with deterministic tokens", () => {
    const store = makeStore();
    const o = store.getOverview();
    expect(o.members).toHaveLength(8);
    expect(o.invites.map((i) => i.token)).toContain("demo-grandma-rose");
    expect(store.getSession("demo-grandma-rose").member.name).toBe("Grandma Rose");
  });

  it("never overwrites a non-empty roster unless forced", () => {
    const store = makeStore();
    store.createMember({ name: "Real Person" });
    store.seedDemo();
    expect(store.getOverview().members.some((m) => m.name === "Real Person")).toBe(true);
    store.seedDemo(true);
    expect(store.getOverview().members.some((m) => m.name === "Real Person")).toBe(false);
  });
});

describe("blind-drop isolation", () => {
  it("each session only sees its own media and prompts", () => {
    const store = makeStore();
    store.uploadMedia("demo-grandma-rose", { file: photo(), caption: "Rose's secret" });
    store.createPrompt("demo-grandma-rose", { category: "inside-joke", promptText: "Inside Joke", answerText: "Lasagna" });
    store.uploadMedia("demo-cousin-sam", { file: photo(), caption: "Sam's secret" });

    const rose = store.getSession("demo-grandma-rose");
    const sam = store.getSession("demo-cousin-sam");
    expect(rose.myMedia.map((m) => m.caption)).toEqual(["Rose's secret"]);
    expect(rose.myPrompts).toHaveLength(1);
    expect(sam.myMedia.map((m) => m.caption)).toEqual(["Sam's secret"]);
    expect(sam.myPrompts).toHaveLength(0);
    // Roster for dropdowns is names/ids only.
    expect(Object.keys(sam.familyChoices[0]).sort()).toEqual(["id", "name"]);
  });

  it("returns 404 when deleting someone else's drop, and for unknown tokens", () => {
    const store = makeStore();
    const item = store.uploadMedia("demo-grandma-rose", { file: photo(), happenedAt: "2026-03-05" });
    expect(item.happenedAt).toBe("2026-03-05");
    expect(store.moderateMedia(item.id, { caption: "New" }).happenedAt).toBe("2026-03-05");
    expect(store.moderateMedia(item.id, { happenedAt: "2026-04-04" }).happenedAt).toBe("2026-04-04");
    expect(store.moderateMedia(item.id, { happenedAt: null }).happenedAt).toBeUndefined();
    const prompt = store.createPrompt("demo-grandma-rose", { category: "quote", promptText: "Q", answerText: "A" });
    expectNotFound(() => store.deleteOwnMedia("demo-cousin-sam", item.id));
    expectNotFound(() => store.deleteOwnPrompt("demo-cousin-sam", prompt.id));
    expectNotFound(() => store.getSession("not-a-real-token"));
    expect(store.getSession("demo-grandma-rose").myMedia).toHaveLength(1);

    store.deleteOwnMedia("demo-grandma-rose", item.id);
    expect(store.getSession("demo-grandma-rose").myMedia).toHaveLength(0);
  });

  it("returned objects are copies, so UI mutations can't leak into the store", () => {
    const store = makeStore();
    const s = store.getSession("demo-grandma-rose");
    s.member.name = "Hacked";
    expect(store.getSession("demo-grandma-rose").member.name).toBe("Grandma Rose");
  });

  it("rotating a token revokes the old link", () => {
    const store = makeStore();
    const invite = store.rotateToken("grandma-rose");
    expect(invite.token).not.toBe("demo-grandma-rose");
    expectNotFound(() => store.getSession("demo-grandma-rose"));
    expect(store.getSession(invite.token).member.id).toBe("grandma-rose");
  });

  it("enforces file type and the per-member quota", () => {
    const store = makeStore();
    expect(() => store.uploadMedia("demo-dad-dave", { file: new File(["x"], "notes.txt", { type: "text/plain" }) })).toThrow(ApiError);
    for (let i = 0; i < DEMO_LIMITS.maxItemsPerMember; i++) store.uploadMedia("demo-dad-dave", { file: photo(`p${i}.jpg`) });
    try {
      store.uploadMedia("demo-dad-dave", { file: photo() });
      throw new Error("expected quota error");
    } catch (e) {
      expect((e as ApiError).status).toBe(429);
    }
  });
});

describe("moderation", () => {
  it("updates status, act, caption and freeze point", () => {
    const store = makeStore();
    const video = store.uploadMedia("demo-aunt-maya", { file: new File(["v"], "clip.mp4", { type: "video/mp4" }) });
    expect(video.kind).toBe("video");
    expect(video.status).toBe("pending");

    const updated = store.moderateMedia(video.id, { status: "approved", assignedAct: "freeze-frame", freezeAtSec: 4.2, caption: "Splash!" });
    expect(updated).toMatchObject({ status: "approved", assignedAct: "freeze-frame", freezeAtSec: 4.2, caption: "Splash!" });
    expect(store.getOverview().media[0]).toMatchObject({ status: "approved", freezeAtSec: 4.2 });

    store.moderateMedia(video.id, { freezeAtSec: null });
    expect(store.getOverview().media[0].freezeAtSec).toBeNull();

    // The submitter sees their own item's moderation state too.
    expect(store.getSession("demo-aunt-maya").myMedia[0].status).toBe("approved");
  });

  it("switches between a roster speaker and a non-player in demo moderation", () => {
    const store = makeStore();
    const aboutMemberId = store.getOverview().members[0].id;
    const { id } = store.createPrompt("demo-uncle-leo", { category: "quote", promptText: "Who?", answerText: "Pie!", aboutMemberId });
    expect(store.moderatePrompt(id, { aboutName: "  Sky\nHigh " })).toMatchObject({ aboutMemberId: null, aboutName: "Sky High" });
    expect(() => store.moderatePrompt(id, { aboutName: "💫".repeat(81) })).toThrow();
    expect(() => store.moderatePrompt(id, { aboutName: "Sky", aboutMemberId })).toThrow();
    expect(store.moderatePrompt(id, {})).toMatchObject({ aboutName: "Sky High" });
    expect(store.moderatePrompt(id, { aboutMemberId })).toMatchObject({ aboutName: null, aboutMemberId });
    expect(store.moderatePrompt(id, { aboutName: "💫".repeat(80) }).aboutName).toBe("💫".repeat(80));
    expect(store.moderatePrompt(id, { aboutName: null }).aboutName).toBeNull();
  });

  it("moderates and deletes prompts", () => {
    const store = makeStore();
    const p = store.createPrompt("demo-uncle-leo", { category: "brag-or-disaster", promptText: "Brag", answerText: "Ran a 5k" });
    const aboutMemberId = store.getOverview().members[0].id;
    expect(store.moderatePrompt(p.id, { promptText: "  Race? ", answerText: " 5k ", aboutMemberId, assignedAct: "hot-seat" }))
      .toMatchObject({ promptText: "Race?", answerText: "5k", aboutMemberId, assignedAct: "hot-seat" });
    for (const patch of [{ promptText: " " }, { answerText: "a".repeat(1001) }, { aboutMemberId: "unknown" }]) {
      expect(() => store.moderatePrompt(p.id, { status: "rejected", ...patch })).toThrow();
    }
    expect(store.moderatePrompt(p.id, { aboutMemberId: " " })).toMatchObject({ status: "pending", aboutMemberId: null });
    expect(store.moderatePrompt(p.id, { status: "rejected", assignedAct: "jeopardy" })).toMatchObject({ status: "rejected", assignedAct: "jeopardy" });
    store.deletePrompt(p.id);
    expect(store.getOverview().prompts).toHaveLength(0);
  });

  it("toggles blind box mode and the tunnel URL via settings", () => {
    const store = makeStore();
    expect(store.updateSettings({ blindBoxMode: true }).blindBoxMode).toBe(true);
    expect(store.updateSettings({ tunnelSubmitBaseUrl: "https://t.example" }).tunnelSubmitBaseUrl).toBe("https://t.example");
    expect(store.updateSettings({ tunnelSubmitBaseUrl: "  " }).tunnelSubmitBaseUrl).toBeNull();
  });
});

describe("prompt creation", () => {
  it("creates prompts, bumps invite stats, and validates input", () => {
    const store = makeStore();
    const p = store.createPrompt("demo-cousin-zoe", {
      category: "award-nomination",
      promptText: "Nominate Someone for a Goofy Award",
      answerText: "  Most Likely to Nap  ",
      aboutMemberId: "grandpa-hal",
    });
    expect(p).toMatchObject({
      memberId: "cousin-zoe",
      memberName: "Zoe",
      answerText: "Most Likely to Nap",
      aboutMemberId: "grandpa-hal",
      status: "pending",
      assignedAct: "unassigned",
    });
    const invite = store.getOverview().invites.find((i) => i.memberId === "cousin-zoe")!;
    expect(invite.submissionCount).toBe(1);
    expect(invite.lastSubmittedAt).not.toBeNull();

    expect(() => store.createPrompt("demo-cousin-zoe", { category: "quote", promptText: "Q", answerText: "   " })).toThrow(ApiError);
    expect(() =>
      store.createPrompt("demo-cousin-zoe", { category: "quote", promptText: "Q", answerText: "hi", aboutMemberId: "nobody" }),
    ).toThrow(ApiError);
  });
});

describe("demo client (async ApiClient wrapper)", () => {
  it("round-trips through the same interface pages use", async () => {
    const client = createDemoClient(makeStore(true));
    expect(client.kind).toBe("demo");
    const { member, invite } = await client.gm.createMember({ name: "New Cousin" });
    expect(member.id).toBe("new-cousin");
    const progress: number[] = [];
    const item = await client.submit.uploadMedia(invite.token, { file: photo(), caption: "hello" }, (f) => progress.push(f));
    expect(progress.at(-1)).toBe(1);
    expect(client.submit.mediaFileUrl(invite.token, item)).toMatch(/^blob:test\//);
    const overview = await client.gm.getOverview();
    expect(overview.media.some((m) => m.id === item.id)).toBe(true);
    // Sample content gives the moderation queue something to show.
    expect(overview.media.length).toBeGreaterThan(1);
  });

  it("parses a chat export into aggregate-only stats", async () => {
    const client = createDemoClient(makeStore());
    const text = [
      "[1/2/26, 9:41:03 PM] Nana: Happy new year 🎉🎉",
      "[1/2/26, 9:42:00 PM] Pops: Thanks! 😂",
      "[1/3/26, 1:15:00 AM] Pops: can't sleep 😂",
      "[1/3/26, 8:00:00 AM] Nana: <Media omitted>",
      "[5/3/25, 8:00:00 AM] Nana: last year",
    ].join("\n");
    const stats = await client.gm.parseChatStats({ file: new Blob([text]), format: "whatsapp", year: 2026 });
    expect(stats.totalMessages).toBe(4);
    expect(stats.totalMediaMentions).toBe(1);
    expect(stats.participants.map((p) => p.name)).toEqual(["Nana", "Pops"]);
    expect(stats.participants.find((p) => p.name === "Pops")?.nightOwlMessages).toBe(1);
    expect(stats.topEmojis[0]).toEqual({ emoji: "🎉", count: 2 });
    expect(stats.busiestDay).toEqual({ date: "2026-01-02", count: 2 });
    expect(stats.suggestedOverUnder.length).toBeGreaterThan(0);
    expect(JSON.stringify(stats)).not.toContain("can't sleep");
  });
});

describe("unhinged survey", () => {
  it("starts with the 11-question Unhinged deck in every session", () => {
    const store = makeStore();
    const s = store.getSession("demo-grandma-rose");
    expect(s.surveyQuestions).toHaveLength(11);
    expect(s.surveyQuestions.map((q) => q.kind)).toEqual([
      "wyr", "wyr", "scenario", "scenario", "scenario", "scenario",
      "most-likely", "most-likely", "most-likely", "most-likely", "most-likely",
    ]);
    expect(s.mySurveyAnswers).toEqual([]);
  });

  it("upserts answers and keeps them blind-dropped per member", () => {
    const store = makeStore();
    store.upsertSurveyAnswer("demo-grandma-rose", "unhinged-01", { selectedChoice: 1, note: " brave " });
    store.upsertSurveyAnswer("demo-grandma-rose", "unhinged-03", { selectedChoice: 0 });
    const custom = store.upsertSurveyAnswer("demo-grandma-rose", "unhinged-03", { customAnswer: "Rose's secret move" });
    expect(custom).toMatchObject({ selectedChoice: null, customAnswer: "Rose's secret move" });
    store.upsertSurveyAnswer("demo-grandma-rose", "unhinged-07", { targetMemberId: "cousin-sam" });

    const rose = store.getSession("demo-grandma-rose").mySurveyAnswers;
    expect(rose).toHaveLength(3);
    expect(rose[0].note).toBe("brave");
    const sam = store.getSession("demo-cousin-sam");
    expect(sam.mySurveyAnswers).toEqual([]);
    expect(JSON.stringify(sam)).not.toContain("Rose's secret move");
    expect(store.getOverview().surveyAnswers).toHaveLength(3);
    expectNotFound(() => store.deleteOwnSurveyAnswer("demo-cousin-sam", "unhinged-03"));
    store.deleteOwnSurveyAnswer("demo-grandma-rose", "unhinged-03");
    expect(store.getSession("demo-grandma-rose").mySurveyAnswers).toHaveLength(2);
  });

  it("rejects answers that don't fit the question", () => {
    const store = makeStore();
    const bad = (q: string, body: object, code: string) => {
      try {
        store.upsertSurveyAnswer("demo-grandma-rose", q, body);
      } catch (e) {
        expect((e as ApiError).status).toBe(400);
        expect((e as ApiError).code).toBe(code);
        return;
      }
      throw new Error(`expected 400 for ${q}`);
    };
    bad("unhinged-01", { selectedChoice: 2 }, "invalid_answer");
    bad("unhinged-03", { selectedChoice: 0, customAnswer: "both" }, "invalid_answer");
    bad("unhinged-03", { customAnswer: "x".repeat(281) }, "field_too_long");
    bad("unhinged-07", { targetMemberId: "ghost" }, "invalid_answer");
    expectNotFound(() => store.upsertSurveyAnswer("demo-grandma-rose", "nope", { selectedChoice: 0 }));
    expectNotFound(() => store.upsertSurveyAnswer("not-a-token", "unhinged-01", { selectedChoice: 0 }));
  });

  it("GM edits, presets and member deletion prune stale answers", () => {
    const store = makeStore();
    store.upsertSurveyAnswer("demo-grandma-rose", "unhinged-01", { selectedChoice: 1 });
    store.upsertSurveyAnswer("demo-grandma-rose", "feud-unhinged-02", { selectedChoice: 1 });
    store.upsertSurveyAnswer("demo-cousin-sam", "unhinged-07", { targetMemberId: "grandma-rose" });
    const qs = store.getOverview().surveyQuestions;
    const edited = store.saveSurveyQuestions({
      questions: [
        { ...qs[0], prompt: "Edited?" },
        ...qs.slice(2),
        { kind: "wyr", prompt: "Brand new?", choices: ["Yes", "No"], allowCustomAnswer: false },
      ],
    });
    expect(edited.surveyQuestions).toHaveLength(11);
    expect(edited.surveyQuestions[10].id).toBeTruthy();
    expect(store.getSession("demo-cousin-sam").surveyQuestions[0].prompt).toBe("Edited?");
    expect(edited.surveyAnswers.map((a) => a.questionId).sort()).toEqual(["unhinged-01", "unhinged-07"]);

    store.deleteMember("grandma-rose");
    expect(store.getOverview().surveyAnswers).toEqual([]);

    expect(store.loadSurveyPreset("clean").surveyQuestions).toHaveLength(6);
    expect(store.loadSurveyPreset("unhinged").surveyQuestions).toHaveLength(11);
    expect(() => store.saveSurveyQuestions({ questions: [{ kind: "wyr", prompt: "x", choices: ["a"], allowCustomAnswer: false }] })).toThrow(ApiError);
  });
});

describe("DER-181: the demo backend's built-ins switch", () => {
  it("is on by default, switches both books, and Load Demo Family turns it back on", async () => {
    const api = createDemoClient(makeStore());
    const state = async () => [(await api.gm.listFeudBoards()).includeBuiltins, (await api.gm.listSentenceStarters()).includeBuiltins];
    expect(await state()).toEqual([true, true]);
    const listed = (await api.gm.listSentenceStarters()).starters.length;
    expect((await api.gm.setFeudBuiltins(false)).includeBuiltins).toBe(false);
    expect((await api.gm.setSentenceStarterBuiltins(false)).starters).toHaveLength(listed);
    expect(await state()).toEqual([false, false]);
    await api.gm.seedDemo({ force: true });
    expect(await state()).toEqual([true, true]);
  });
});

describe("PR #156 Codex P2: seedDemo reseeds the demo Family Feud boards", () => {
  const zoe = "cousin-zoe";

  it("a fresh demo boot seeds Zoe's approved sample pitch for the demo roster", () => {
    const store = makeStore();
    const boards = store.feud.list().boards;
    expect(boards.map((b) => b.id)).toEqual(["demo-pitch-zoe"]);
    expect(boards[0]).toMatchObject({ source: "player", authorMemberId: zoe, authorName: "Zoe", approved: true });
    expect(boards[0]!.answers.reduce((n, a) => n + a.points, 0)).toBe(100);
    expect(store.feud.mine(zoe).map((b) => b.id)).toEqual(["demo-pitch-zoe"]);
  });

  it("a forced reset clears old custom boards and pitches and brings Zoe's pitch back", () => {
    const store = makeStore();
    store.feud.create({ prompt: "Name a GM board", answers: [{ label: "A", points: 50 }, { label: "B", points: 30 }, { label: "C", points: 20 }] });
    store.feud.pitch("grandma-rose", { prompt: "Name something Rose pitched", answers: ["One", "Two", "Three"] });
    store.feud.deletePitch(zoe, "demo-pitch-zoe");
    // An old roster's pitch: its author is gone after the reset.
    const { member } = store.createMember({ name: "Old Cousin" });
    store.feud.pitch(member.id, { prompt: "Name a stale pitch", answers: ["X", "Y", "Z"] });
    expect(store.feud.list().boards).toHaveLength(3);
    store.seedDemo(true);
    const boards = store.feud.list().boards;
    expect(boards.map((b) => b.id)).toEqual(["demo-pitch-zoe"]);
    expect(boards[0]!.authorName).toBe("Zoe");
    expect(store.feud.mine(member.id)).toEqual([]);
    expect(store.feud.mine("grandma-rose")).toEqual([]);
  });

  it("an unforced seed on a non-empty roster leaves the boards alone", () => {
    const store = makeStore();
    store.feud.pitch("grandma-rose", { prompt: "Name something Rose pitched", answers: ["One", "Two", "Three"] });
    store.seedDemo(false);
    expect(store.feud.list().boards).toHaveLength(2);
  });

  it("the demo client's seedDemo resets the boards too", async () => {
    const store = makeStore();
    const api = createDemoClient(store);
    await api.gm.createFeudBoard({ prompt: "Name a GM board", answers: [{ label: "A", points: 50 }, { label: "B", points: 30 }, { label: "C", points: 20 }] });
    expect((await api.gm.listFeudBoards()).boards).toHaveLength(2);
    await api.gm.seedDemo({ force: true });
    expect((await api.gm.listFeudBoards()).boards.map((b) => b.id)).toEqual(["demo-pitch-zoe"]);
  });
});
