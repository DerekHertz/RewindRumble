/** DER-77: the GM Remote's Personal Jeopardy host panel, the Face-Off rep swaps and the pacing labels around them. */
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostCues, JeopardyPublicState, ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { ArcadeButton } from "@rewind-rumble/design-system";
import {
  JEOPARDY_ACTIVE_PHOTO,
  JEOPARDY_ACTIVE_QUOTE,
  JEOPARDY_REPS,
  feudView,
  feudVoteShow,
  jeopardyHostBoard,
  jeopardyRevealShow,
  jeopardyView,
  jeopardyVoteShow,
  makeSnapshot,
} from "../acts/hotSeat/hotSeat.fixtures";
import { FeudHostPanel, JeopardyHostPanel, jeopardyHostButtons, jeopardyHostLine, jeopardyOf, paceButtons, swapRepMessage } from "./GmRemote";

const asShow = (s: unknown) => s as ShowStateSnapshot;
const nameOf = (id: string) => ({ "m-nana": "Nana", "m-jess": "Jess" })[id] ?? "Someone";

/** Every element in a rendered (not mounted) tree with this `data-testid`; hook-free function components expand. */
// A click event as the panels read it (the pace gate takes `timeStamp`; 0 means "now").
const TAP = { timeStamp: 0 };

function findAll(node: ReactNode, testId: string): Array<{ onClick: (e: { timeStamp: number }) => void; disabled?: boolean; children?: ReactNode }> {
  const out: Array<{ onClick: (e: { timeStamp: number }) => void; disabled?: boolean }> = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<{ children?: ReactNode; "data-testid"?: string }>(n)) return;
    if (n.props["data-testid"] === testId) out.push(n.props as never);
    if (typeof n.type === "function" && n.type !== ArcadeButton) return walk((n.type as (p: unknown) => ReactNode)(n.props));
    walk(n.props.children);
  };
  walk(node);
  return out;
}

function panel(view: JeopardyPublicState, cues: HostCues | null = { jeopardyBoard: jeopardyHostBoard(view) } as unknown as HostCues, reveal = false) {
  const sent: ShowGmClientMessage[] = [];
  const show = asShow(reveal ? jeopardyRevealShow(view) : jeopardyVoteShow(view));
  const props = { show, jeopardy: view, cues, room: makeSnapshot(show as never), sendShow: (m: ShowGmClientMessage) => (sent.push(m), true) };
  const tree = JeopardyHostPanel(props);
  return { html: renderToStaticMarkup(<JeopardyHostPanel {...props} />), tree, sent, tap: (testId: string, i = 0) => findAll(tree, testId)[i]!.onClick(TAP) };
}

/** The rendered `<button>` with this `data-testid`. */
const btn = (html: string, testId: string) => html.match(new RegExp(`<button[^>]*data-testid="${testId}"[\\s\\S]*?</button>`))?.[0] ?? "";

const testIds = (view: JeopardyPublicState) => jeopardyHostButtons(asShow(jeopardyVoteShow(view)), view).map((b) => b.testId);

describe("DER-77 GM pacing around Personal Jeopardy", () => {
  it("REVEAL reads END JEOPARDY on the open board; the board's reveal finishes Act 3", () => {
    const open = asShow(jeopardyVoteShow(jeopardyView()));
    expect(jeopardyOf(open)?.phase).toBe("board");
    expect(paceButtons(open)[0]).toMatchObject({ id: "reveal", label: "🏁 END JEOPARDY", msg: { type: "show-reveal", expectVersion: 7 } });
    const done = jeopardyRevealShow(jeopardyView({ phase: "done" }));
    expect(paceButtons(asShow({ ...done, totalRounds: 11 }))[0]).toMatchObject({ id: "next", label: "🏁 FINISH ACT 3 →", msg: { type: "show-next", expectVersion: 7 } });
    const counting = { ...done, totalRounds: 11, advanceTimer: { totalMs: 7000, remainingMs: 4000, paused: false } };
    expect(paceButtons(asShow(counting))[0].label).toBe("🏁 FINISH ACT 3 NOW →");
    expect(jeopardyOf(asShow(feudVoteShow(feudView())))).toBeNull();
  });
});

describe("DER-77 GM Jeopardy host panel", () => {
  it("board: a square per clue (category / row, solved ones off) that opens it; End Jeopardy", () => {
    const view = jeopardyView({
      categories: jeopardyView().categories.map((c, ci) => (ci === 2 ? { ...c, clues: c.clues.map((q, r) => (r === 1 ? { ...q, solved: true, winnerTeam: "gold" as const } : q)) } : c)),
    });
    const p = panel(view);
    expect(p.html).toContain('data-testid="gm-jeopardy-panel" data-phase="board"');
    expect(p.html.match(/data-testid="gm-jeopardy-square"/g)).toHaveLength(12);
    expect(p.html).toMatch(/data-testid="gm-jeopardy-square" data-category="2" data-row="1" data-value="400" disabled=""/);
    expect(p.html).not.toMatch(/data-category="0" data-row="0" data-value="200" disabled=""/);
    expect(p.html).toContain("Team Gold&#x27;s pick");
    expect(p.html).toContain("Photo Receipts");
    findAll(p.tree, "gm-jeopardy-square")[5]!.onClick(TAP);
    expect(p.sent).toEqual([{ type: "show-jeopardy-pick", category: 1, row: 2, expectVersion: 7 }]);
    p.tap("gm-jeopardy-end");
    expect(p.sent[1]).toEqual({ type: "show-next", expectVersion: 7 });
    expect(btn(p.html, "gm-jeopardy-end")).toContain("🏁 End Jeopardy");
  });

  it("clue: the clue, the secret answer, who it's about, rep swaps and Reveal & Skip", () => {
    const view = jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_PHOTO, ...JEOPARDY_REPS });
    const p = panel(view);
    expect(p.html).toContain(JEOPARDY_ACTIVE_PHOTO.clue.replace(/'/g, "&#x27;"));
    expect(p.html).toMatch(/data-testid="gm-jeopardy-answer"[\s\S]*Pops: “Caught the biggest bass at the lake”/);
    expect(p.html).toContain('data-testid="gm-jeopardy-subject"');
    expect(p.html).toContain("About Pops");
    expect(p.html).toContain("Nana</b>");
    expect(p.html).toContain("Jess</b>");
    expect(p.html).not.toContain("gm-jeopardy-square");
    p.tap("gm-jeopardy-swap-gold");
    p.tap("gm-jeopardy-swap-coral");
    p.tap("gm-jeopardy-skip");
    expect(p.sent).toEqual([
      { type: "show-feud-swap-rep", team: "gold", expectVersion: 7 },
      { type: "show-feud-swap-rep", team: "coral", expectVersion: 7 },
      { type: "show-jeopardy-skip", expectVersion: 7 },
    ]);
    expect(btn(p.html, "gm-jeopardy-skip")).toContain("⏭️ Reveal &amp; Skip");
    expect(jeopardyHostLine(view, nameOf)).toBe("Read the clue out loud. The two reps race to buzz.");
  });

  it("answering: Correct (+value) / Wrong; no swaps once someone buzzed", () => {
    const view = jeopardyView({ phase: "answering", active: JEOPARDY_ACTIVE_QUOTE, ...JEOPARDY_REPS, buzzedSeatId: "m-nana", buzzedTeam: "gold" });
    const p = panel(view);
    expect(btn(p.html, "gm-jeopardy-correct")).toContain("✅ Correct (+200)");
    expect(btn(p.html, "gm-jeopardy-wrong")).toContain("❌ Wrong");
    expect(p.html).not.toContain("gm-jeopardy-swap-gold");
    p.tap("gm-jeopardy-correct");
    p.tap("gm-jeopardy-wrong");
    expect(p.sent).toEqual([
      { type: "show-jeopardy-judge", correct: true, expectVersion: 7 },
      { type: "show-jeopardy-judge", correct: false, expectVersion: 7 },
    ]);
    expect(jeopardyHostLine(view, nameOf)).toBe("Nana buzzed for Team Gold. Right or wrong?");
  });

  it("rebound: Rebound Correct / No One Got It", () => {
    const view = jeopardyView({ phase: "rebound", active: JEOPARDY_ACTIVE_QUOTE, ...JEOPARDY_REPS, buzzedSeatId: "m-jess", buzzedTeam: "coral", triedTeams: ["gold"] });
    const p = panel(view);
    expect(btn(p.html, "gm-jeopardy-correct")).toContain("✅ Rebound Correct");
    expect(btn(p.html, "gm-jeopardy-wrong")).toContain("❌ No One Got It");
    expect(testIds(view)).toEqual(["gm-jeopardy-correct", "gm-jeopardy-wrong"]);
    expect(jeopardyHostLine(view, nameOf)).toMatch(/^Rebound! Jess answers for Team Coral/);
  });

  it("revealed: Back to Board or Finish Act 3", () => {
    const view = jeopardyView({ phase: "revealed", active: JEOPARDY_ACTIVE_QUOTE, revealedAnswer: "Pops", lastResult: { winnerTeam: "coral", seatId: "m-jess", value: 200 }, cluesLeft: 11 });
    const p = panel(view);
    expect(btn(p.html, "gm-jeopardy-back")).toContain("Back to Board");
    expect(btn(p.html, "gm-jeopardy-finish")).toContain("🏁 Finish Act 3");
    p.tap("gm-jeopardy-back");
    p.tap("gm-jeopardy-finish");
    expect(p.sent).toEqual([
      { type: "show-jeopardy-back", expectVersion: 7 },
      { type: "show-next", expectVersion: 7 },
    ]);
    expect(jeopardyHostLine(view, nameOf)).toBe("Team Coral +200. Back to the board, or finish the act.");
    expect(jeopardyHostButtons(asShow(jeopardyVoteShow({ ...view, cluesLeft: 0 })), { ...view, cluesLeft: 0 })[0]!.label).toMatch(/^Back to Board/);
  });

  it("done: no controls (NEXT moves on); no key yet: the answer is still syncing", () => {
    const done = panel(jeopardyView({ phase: "done", cluesLeft: 0 }), null, true);
    expect(done.html).toContain("That&#x27;s the board! NEXT moves on.");
    expect(done.html).not.toContain("rr-gm-feud-actions");
    const syncing = panel(jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_QUOTE }), null);
    expect(syncing.html).toContain("Syncing the answer key…");
  });
});

describe("DER-77 GM Feud Face-Off reps", () => {
  it("the faceoff shows both reps with 🔄 Swap Rep buttons; later stages don't", () => {
    const sent: ShowGmClientMessage[] = [];
    const feud = feudView({ faceoffGoldSeatId: "m-nana", faceoffCoralSeatId: "m-jess" });
    const show = asShow(feudVoteShow(feud));
    const props = { show, feud, cues: null, room: makeSnapshot(show as never), sendShow: (m: ShowGmClientMessage) => (sent.push(m), true) };
    const html = renderToStaticMarkup(<FeudHostPanel {...props} />);
    expect(html).toContain('data-testid="gm-feud-reps"');
    expect(html).toMatch(/data-testid="gm-feud-swap-gold"/);
    expect(html).toMatch(/data-testid="gm-feud-swap-coral"/);
    expect(html).toContain("Nana</b>");
    const tree = FeudHostPanel(props);
    findAll(tree, "gm-feud-swap-coral")[0]!.onClick(TAP);
    expect(sent).toEqual([{ type: "show-feud-swap-rep", team: "coral", expectVersion: 7 }]);
    expect(swapRepMessage(show, "gold")).toEqual({ type: "show-feud-swap-rep", team: "gold", expectVersion: 7 });
    const playing = feudView({ stage: "playing", controlTeam: "gold", faceoffGoldSeatId: "m-nana" }, [0]);
    expect(renderToStaticMarkup(<FeudHostPanel {...props} feud={playing} />)).not.toContain("gm-feud-swap-gold");
  });

  it("a team with nobody eligible can't swap", () => {
    const feud = feudView({ faceoffGoldSeatId: "m-nana" });
    const show = asShow(feudVoteShow(feud));
    const html = renderToStaticMarkup(<FeudHostPanel show={show} feud={feud} cues={null} room={makeSnapshot(show as never)} sendShow={() => true} />);
    expect(html).toMatch(/<button[^>]*data-testid="gm-feud-swap-coral"[^>]*disabled=""/);
    expect(html).toContain("nobody eligible");
  });
});
