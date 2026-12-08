import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { DemoFeudBoards } from "./demoFeudBoards";

function book() {
  let n = 0;
  return new DemoFeudBoards({ memberName: (id) => ({ "m-nana": "Nana", "m-pops": "Pops" })[id], iso: () => "2026-12-24T19:00:00Z", nextId: (p) => `${p}-${++n}` });
}
const pitch = { prompt: "Name something Uncle Ray brings", answers: ["Pie", "A folding chair", "Opinions"] };
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ApiError ? `${e.status} ${e.code}` : String(e);
  }
  return "ok";
};

describe("DER-76 demo Family Feud boards", () => {
  it("a pitch lands unapproved with ranked points, and only its author sees it", () => {
    const b = book();
    const p = b.pitch("m-nana", pitch);
    expect(p).toMatchObject({ source: "player", authorMemberId: "m-nana", approved: false });
    expect(p.answers.map((a) => a.points)).toEqual([50, 30, 20]);
    expect(b.mine("m-nana").map((x) => x.id)).toEqual([p.id]);
    expect(b.mine("m-pops")).toEqual([]);
    expect(b.list().boards[0]).toMatchObject({ id: p.id, authorName: "Nana" });
  });

  it("only the author can edit or delete a pitch; an edit sends it back for approval", () => {
    const b = book();
    const p = b.pitch("m-nana", pitch);
    b.update(p.id, { approved: true });
    expect(code(() => b.updatePitch("m-pops", p.id, pitch))).toBe("404 not_found");
    expect(code(() => b.deletePitch("m-pops", p.id))).toBe("404 not_found");
    expect(b.updatePitch("m-nana", p.id, { ...pitch, answers: [...pitch.answers, "Gravy"] })).toMatchObject({ approved: false });
    b.deletePitch("m-nana", p.id);
    expect(b.list().boards).toEqual([]);
  });

  it("five pitches each, and a bad pitch or board is refused", () => {
    const b = book();
    for (let i = 0; i < 5; i++) b.pitch("m-nana", { ...pitch, prompt: `${pitch.prompt} ${i}` });
    expect(code(() => b.pitch("m-nana", pitch))).toBe("409 feud_pitch_limit");
    expect(code(() => b.pitch("m-pops", { ...pitch, answers: ["Pie"] }))).toBe("400 invalid_input");
    expect(code(() => b.create({ prompt: "Q", answers: [{ label: "A", points: 50 }, { label: "B", points: 30 }, { label: "C", points: 10 }] }))).toBe("400 invalid_input");
  });

  it("GM boards list after pitches; a removed player's pitches go with them", () => {
    const b = book();
    b.create({ prompt: "Name a pie", answers: [{ label: "Pecan", points: 20 }, { label: "Apple", points: 60 }, { label: "Cherry", points: 20 }] });
    b.pitch("m-nana", pitch);
    expect(b.list().boards.map((x) => x.source)).toEqual(["player", "gm"]);
    expect(b.list().boards[1].answers[0]).toEqual({ label: "Apple", points: 60 });
    b.forgetMember("m-nana");
    expect(b.list().boards.map((x) => x.source)).toEqual(["gm"]);
  });
});
