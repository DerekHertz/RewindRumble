import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient, createFetchTransport, paths, type ApiRequest, type Transport } from "./client";

function recordingClient(response: unknown = {}) {
  const calls: ApiRequest[] = [];
  const transport: Transport = async <T,>(req: ApiRequest) => {
    calls.push(req);
    return response as T;
  };
  return { client: createApiClient(transport), calls };
}

const formEntries = (form: FormData | undefined) =>
  Object.fromEntries([...(form?.entries() ?? [])].map(([k, v]) => [k, typeof v === "string" ? v : `file:${(v as File).name}`]));

describe("submit endpoints", () => {
  it("formats session/avatar/prompt URLs and JSON payloads", async () => {
    const { client, calls } = recordingClient();
    await client.submit.getSession("tok123");
    await client.submit.updateAvatar("tok123", { bodyColor: "mint", hat: "crown", cropCenter: { x: 0.5, y: 0.4, zoom: 1.5 } });
    await client.submit.createPrompt("tok123", {
      category: "quote",
      promptText: "Funny Quote Someone Said",
      answerText: "I have instincts",
      aboutMemberId: "grandpa-hal",
    });
    await client.submit.deletePrompt("tok123", "p1");
    await client.submit.deleteMedia("tok123", "m1");
    await client.submit.upsertSurveyAnswer("tok123", "unhinged-03", { customAnswer: "Floor it", note: "obviously" });
    await client.submit.deleteSurveyAnswer("tok123", "unhinged-03");

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/submit/tok123/session",
      "PUT /api/submit/tok123/avatar",
      "POST /api/submit/tok123/prompts",
      "DELETE /api/submit/tok123/prompts/p1",
      "DELETE /api/submit/tok123/media/m1",
      "PUT /api/submit/tok123/survey/unhinged-03",
      "DELETE /api/submit/tok123/survey/unhinged-03",
    ]);
    expect(calls[5].json).toEqual({ customAnswer: "Floor it", note: "obviously" });
    expect(calls[1].json).toEqual({ bodyColor: "mint", hat: "crown", cropCenter: { x: 0.5, y: 0.4, zoom: 1.5 } });
    expect(calls[2].json).toMatchObject({ category: "quote", aboutMemberId: "grandpa-hal" });
  });

  it("DER-76: routes Feud pitches through the player's token and GM boards through /api/gm", async () => {
    const { client, calls } = recordingClient();
    const req = { prompt: "Name a pie", answers: ["Apple", "Pecan", "Cherry"] };
    await client.submit.pitchFeudBoard("t/1", req);
    await client.submit.updateFeudPitch("t/1", "b 1", req);
    await client.submit.deleteFeudPitch("t/1", "b 1");
    await client.gm.listFeudBoards();
    await client.gm.updateFeudBoard("builtin-u1", { approved: false });
    await client.gm.deleteFeudBoard("builtin-u1");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /api/submit/t%2F1/feud-boards",
      "PUT /api/submit/t%2F1/feud-boards/b%201",
      "DELETE /api/submit/t%2F1/feud-boards/b%201",
      "GET /api/gm/feud-boards",
      "PUT /api/gm/feud-boards/builtin-u1",
      "DELETE /api/gm/feud-boards/builtin-u1",
    ]);
    expect(calls[0].json).toEqual(req);
  });

  it("DER-181: switches the built-in boards and starters through /api/gm", async () => {
    const { client, calls } = recordingClient();
    await client.gm.setFeudBuiltins(false);
    await client.gm.setSentenceStarterBuiltins(true);
    expect(calls.map((c) => [c.method, c.path, c.json])).toEqual([
      ["PUT", "/api/gm/feud-boards/builtins", { includeBuiltins: false }],
      ["PUT", "/api/gm/sentence-starters/builtins", { includeBuiltins: true }],
    ]);
  });

  it("URL-encodes tokens and ids", () => {
    expect(paths.submit.session("a/b?c")).toBe("/api/submit/a%2Fb%3Fc/session");
    expect(paths.submit.mediaFile("t", "x y")).toBe("/api/submit/t/media/x%20y/file");
  });

  it("sends selfie and media as multipart with the contract field names", async () => {
    const { client, calls } = recordingClient();
    const photo = new File([new Uint8Array([1, 2, 3])], "beach.jpg", { type: "image/jpeg" });
    await client.submit.uploadSelfie("tok", new Blob([new Uint8Array([9])], { type: "image/jpeg" }), "selfie.jpg");
    const onProgress = vi.fn();
    await client.submit.uploadMedia("tok", { file: photo, happenedAt: "2026-07-03", caption: "  Beach day  ", triviaPrompt: "Where?" }, onProgress);
    await client.submit.uploadMedia("tok", { file: photo, happenedAt: " ", caption: "", triviaPrompt: "   " });

    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/submit/tok/avatar/selfie" });
    expect(formEntries(calls[0].form)).toEqual({ file: "file:selfie.jpg" });
    expect(calls[1]).toMatchObject({ method: "POST", path: "/api/submit/tok/media" });
    expect(calls[1].onUploadProgress).toBe(onProgress);
    expect(formEntries(calls[1].form)).toEqual({ file: "file:beach.jpg", happenedAt: "2026-07-03", caption: "Beach day", triviaPrompt: "Where?" });
    // Empty optional fields are omitted entirely.
    expect(formEntries(calls[2].form)).toEqual({ file: "file:beach.jpg" });
  });

  it("builds token-scoped file URLs", () => {
    const { client } = recordingClient();
    const member = { id: "m", name: "M", createdAt: "", avatar: { bodyColor: "coral" as const, hat: "none" as const, selfieUrl: "x" } };
    expect(client.submit.selfieUrl("tok", member)).toBe("/api/submit/tok/avatar/selfie");
    expect(client.submit.selfieUrl("tok", { ...member, avatar: { ...member.avatar, selfieUrl: null } })).toBeNull();
  });
});

describe("gm endpoints", () => {
  it("formats every GM request", async () => {
    const { client, calls } = recordingClient();
    await client.gm.getOverview();
    await client.gm.updateSettings({ blindBoxMode: true, tunnelSubmitBaseUrl: "https://t.example" });
    await client.gm.createMember({ name: "Grandma Rose", nickname: "Nana" });
    await client.gm.rotateToken("grandma-rose");
    await client.gm.deleteMember("grandma-rose");
    await client.gm.moderateMedia("m1", { status: "approved", assignedAct: "freeze-frame", freezeAtSec: 3.4 });
    await client.gm.deleteMedia("m1");
    await client.gm.moderatePrompt("p1", { status: "rejected" });
    await client.gm.deletePrompt("p1");
    await client.gm.seedDemo();
    await client.gm.seedDemo({ force: true });
    await client.gm.parseChatStats({ file: new Blob(["hi"]), fileName: "chat.txt", format: "whatsapp", year: 2026 });
    await client.gm.saveSurveyQuestions({ questions: [{ kind: "wyr", prompt: "A or B?", choices: ["A", "B"], allowCustomAnswer: false }] });
    await client.gm.loadSurveyPreset("clean");

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/gm/overview",
      "POST /api/gm/settings",
      "POST /api/gm/members",
      "POST /api/gm/members/grandma-rose/rotate-token",
      "DELETE /api/gm/members/grandma-rose",
      "PATCH /api/gm/media/m1",
      "DELETE /api/gm/media/m1",
      "PATCH /api/gm/prompts/p1",
      "DELETE /api/gm/prompts/p1",
      "POST /api/gm/seed-demo",
      "POST /api/gm/seed-demo?force=true",
      "POST /api/gm/chat-stats/parse",
      "PUT /api/gm/survey/questions",
      "POST /api/gm/survey/preset",
    ]);
    expect(calls[13].json).toEqual({ preset: "clean" });
    expect(calls[1].json).toEqual({ blindBoxMode: true, tunnelSubmitBaseUrl: "https://t.example" });
    expect(calls[2].json).toEqual({ name: "Grandma Rose", nickname: "Nana" });
    expect(calls[5].json).toEqual({ status: "approved", assignedAct: "freeze-frame", freezeAtSec: 3.4 });
    expect(formEntries(calls[11].form)).toEqual({ file: "file:chat.txt", format: "whatsapp", year: "2026" });
  });

  it("formats the 2026 Goal Bingo calls", async () => {
    const { client, calls } = recordingClient();
    const cells = Array.from({ length: 25 }, () => ({ text: "", completed: false }));
    await client.gm.getBingo();
    await client.gm.saveBingoCard("mia/1", { title: "Mia's 2026 Bingo", cells });
    await client.gm.deleteBingoCard("mia");
    await client.gm.uploadBingoProof({ memberId: "mia", index: 12, file: new Blob(["x"]), fileName: "proof.png" });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/gm/bingo",
      "PUT /api/gm/bingo/mia%2F1",
      "DELETE /api/gm/bingo/mia",
      "POST /api/gm/bingo/mia/cell/12/media",
    ]);
    expect(calls[1].json).toEqual({ title: "Mia's 2026 Bingo", cells });
    expect(formEntries(calls[3].form)).toEqual({ file: "file:proof.png" });
    expect(client.gm.bingoMediaUrl("abc")).toBe("/api/gm/media/abc/file");
  });

  it("omits the year field when no year filter is set", async () => {
    const { client, calls } = recordingClient();
    await client.gm.parseChatStats({ file: new Blob(["x"]), fileName: "c.csv", format: "generic-csv", year: null });
    expect(formEntries(calls[0].form)).toEqual({ file: "file:c.csv", format: "generic-csv" });
  });

  it("uses localhost-only GM file URLs", () => {
    const { client } = recordingClient();
    expect(client.gm.mediaFileUrl({ id: "m1" } as never)).toBe("/api/gm/media/m1/file");
    expect(
      client.gm.memberSelfieUrl({ id: "zoe", name: "Zoe", createdAt: "", avatar: { bodyColor: "peach", hat: "crown", selfieUrl: "s" } }),
    ).toBe("/api/gm/members/zoe/selfie");
  });
});

describe("fetch transport", () => {
  it("joins base URL, sets JSON headers and parses JSON", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    const t = createFetchTransport("http://127.0.0.1:3001/", fetchImpl);
    const out = await t<{ ok: number }>({ method: "PATCH", path: "/api/gm/media/x", json: { status: "approved" } });
    expect(out).toEqual({ ok: 1 });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:3001/api/gm/media/x");
    expect(init?.method).toBe("PATCH");
    expect(init?.body).toBe('{"status":"approved"}');
    expect((init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("passes FormData through untouched (browser sets the multipart boundary)", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    const form = new FormData();
    form.append("format", "whatsapp");
    const out = await createFetchTransport("", fetchImpl)({ method: "DELETE", path: "/x", form });
    expect(out).toBeUndefined();
    const init = fetchImpl.mock.calls[0][1];
    expect(init?.body).toBe(form);
    expect((init?.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
  });

  it("turns error bodies into ApiError with status and code", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ error: "Not found", code: "not_found" }), { status: 404 });
    const err = await createFetchTransport("", fetchImpl)({ method: "GET", path: "/api/submit/bad/session" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: "not_found", message: "Not found" });
  });

  it("reports network failures as status 0", async () => {
    const fetchImpl = async () => {
      throw new TypeError("Failed to fetch");
    };
    const err = await createFetchTransport("", fetchImpl)({ method: "GET", path: "/api/health" }).catch((e) => e);
    expect(err).toMatchObject({ status: 0, code: "network" });
  });
});
