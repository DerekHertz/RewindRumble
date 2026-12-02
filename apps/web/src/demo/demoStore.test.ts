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
    const item = store.uploadMedia("demo-grandma-rose", { file: photo() });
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

  it("moderates and deletes prompts", () => {
    const store = makeStore();
    const p = store.createPrompt("demo-uncle-leo", { category: "brag-or-disaster", promptText: "Brag", answerText: "Ran a 5k" });
    expect(store.moderatePrompt(p.id, { status: "rejected", assignedAct: "awards" })).toMatchObject({ status: "rejected", assignedAct: "awards" });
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
