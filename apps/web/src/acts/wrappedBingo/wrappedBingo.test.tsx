import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  BingoCellState,
  BingoSpotlight,
  LobbyPlayer,
  LobbySnapshot,
  RevealData,
  ShowPrompt,
  ShowReaction,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";
import { BingoCheerBar, wrappedBingoModule, WrappedBingoPlayView, WrappedBingoTvStage } from "./index";
import {
  cellTone,
  completeLines,
  formatStat,
  lineCellSet,
  overUnderAnswer,
  placeBet,
  pointRows,
  reactInput,
  recentBursts,
  sendCheer,
  sidePercents,
  spotlitCell,
  winningSide,
} from "./model";
import { RetryNote } from "./WrappedBingoPlayView";
import type { WrappedBingoReactionBurst, WrappedBingoShow } from "./types";

function player(memberId: string, name: string, connected = true): LobbyPlayer {
  return {
    memberId,
    name,
    isGuest: false,
    avatar: { bodyColor: "sky", hat: "none", selfieUrl: null },
    connected,
    connectedAt: connected ? "2026-12-31T20:00:00Z" : null,
    tootCooldownUntilMs: 0,
  };
}

const PLAYERS = [player("nana", "Nana"), player("bob", "Grandpa Bob"), player("cy", "Cousin Cy"), player("dee", "Aunt Dee", false)];
const MEMBERS = Object.fromEntries(PLAYERS.map((p) => [p.memberId, p]));

const PROMPT: ShowPrompt = {
  roundId: "ou-1",
  kind: "over_under",
  title: "How many messages did Nana send in the family chat?",
  choices: [],
  allowText: false,
  line: 142.5,
  unit: "messages",
};

function reveal(over: Partial<RevealData> = {}): RevealData {
  return {
    correctSide: "over",
    actualValue: 157,
    tally: [],
    sideTally: { over: 3, under: 1 },
    customAnswers: [],
    textAnswers: [],
    majorityChoiceIds: [],
    winnerSeatIds: ["nana", "bob", "cy"],
    points: { nana: 100, bob: 100, cy: 100, dee: 0 },
    seatPicks: {
      nana: { kind: "over_under", side: "over" },
      bob: { kind: "over_under", side: "over" },
      cy: { kind: "over_under", side: "over" },
      dee: { kind: "over_under", side: "under" },
    },
    ...over,
  };
}

/** 25 cells: row 0 all done (a line), center free, a not-done and some hidden. */
function cells(overrides: Record<number, BingoCellState> = {}): BingoSpotlight["cells"] {
  return Array.from({ length: 25 }, (_, index) => {
    const base: BingoCellState = index < 5 ? "done" : index === 7 ? "not_done" : "hidden";
    const cell: BingoSpotlight["cells"][number] = { index, text: `Goal ${index + 1}`, state: overrides[index] ?? base };
    return index === 12 ? { ...cell, text: "Optional Freebie", freeSpace: true } : cell;
  });
}

function spotlight(over: Partial<BingoSpotlight> = {}): BingoSpotlight {
  return {
    memberIndex: 0,
    totalMembers: 4,
    memberId: "nana",
    memberName: "Nana",
    cells: cells(),
    revealedLines: 1,
    reactions: { crushed_it: 4, applause: 2 },
    ...over,
  };
}

const base = { version: 9, scores: { nana: 300, bob: 200 } };
const shows = {
  intro: { phase: "act5_wrapped_bingo", step: "intro", roundIndex: 0, totalRounds: 3, answeredSeatIds: [], ...base },
  open: { phase: "act5_wrapped_bingo", step: "over_under", roundIndex: 0, totalRounds: 3, prompt: PROMPT, answeredSeatIds: ["bob"], ...base },
  reveal: { phase: "act5_wrapped_bingo", step: "over_under_reveal", roundIndex: 0, totalRounds: 3, prompt: PROMPT, answeredSeatIds: ["nana", "bob", "cy"], revealData: reveal(), ...base },
  spot: { phase: "act5_wrapped_bingo", step: "bingo_spotlight", bingoSpotlight: spotlight({ spotlightCell: 7 }), ...base },
} satisfies Record<string, WrappedBingoShow>;

function snapshot(show: WrappedBingoShow): LobbySnapshot {
  return {
    eventTitle: "Rewind Rumble",
    year: 2026,
    phase: "act-5-over-under",
    paused: false,
    tvMuted: false,
    qrSnapped: false,
    joinUrl: "http://10.0.0.2:3001/play",
    players: PLAYERS,
    rosterChoices: [],
    showState: show,
  };
}

const BURSTS: WrappedBingoReactionBurst[] = [
  { id: 1, memberId: "bob", name: "Grandpa Bob", reaction: "crushed_it", at: 1000 },
  { id: 2, memberId: "cy", name: "Cousin Cy", reaction: "goalpost_move", at: 2000 },
];

function tv(show: WrappedBingoShow, reactions: WrappedBingoReactionBurst[] = []): string {
  return renderToStaticMarkup(<WrappedBingoTvStage show={show} snapshot={snapshot(show)} membersById={MEMBERS} reactions={reactions} />);
}

function play(show: WrappedBingoShow, { simpleMode = false, seatId = "nana" } = {}): string {
  return renderToStaticMarkup(<WrappedBingoPlayView show={show} snapshot={snapshot(show)} seatId={seatId} simpleMode={simpleMode} acceptedRoundId={null} sendShow={() => true} />);
}

/** The shell's contract, verbatim from PR-C1's `acts/types.ts` (`ActModule`, `TvActProps`, `PlayActProps`). */
type Phase = "act5_wrapped_bingo";
interface ContractTvActProps {
  show: Extract<ShowStateSnapshot, { phase: Phase }>;
  snapshot: LobbySnapshot;
  membersById: Record<string, LobbyPlayer>;
  reactions: Array<{ id: number; memberId: string; name: string; reaction: ShowReaction; at: number }>;
}
interface ContractPlayActProps {
  show: Extract<ShowStateSnapshot, { phase: Phase }>;
  snapshot: LobbySnapshot;
  seatId: string;
  simpleMode: boolean;
  acceptedRoundId: string | null;
  sendShow: (msg: ShowRoomClientMessage) => boolean;
}
interface ContractActModule {
  phase: Phase;
  title: string;
  TvStage: ComponentType<ContractTvActProps>;
  PlayView: ComponentType<ContractPlayActProps>;
  playFocus?: (props: Omit<ContractPlayActProps, "sendShow" | "simpleMode" | "snapshot">) => boolean;
  /** Mounted by the shell above the Chaos Controller (PR-C2's `hotSeatModule.RevealBar` pattern). */
  RevealBar?: ComponentType<ContractPlayActProps>;
}
// Compile-time: `registry.ts` can register the module with one line and no cast.
const asContract: ContractActModule = wrappedBingoModule;

describe("wrappedBingoModule", () => {
  it("registers Act 5 with a title and both views", () => {
    expect(asContract.phase).toBe("act5_wrapped_bingo");
    expect(wrappedBingoModule.title).toBe("Family Wrapped & Goal Bingo");
    expect(wrappedBingoModule.TvStage).toBe(WrappedBingoTvStage);
    expect(wrappedBingoModule.PlayView).toBe(WrappedBingoPlayView);
  });

  it("leaves the Over/Under handoff to the shell, so a placed bet keeps \"Locked in\" + \"Change\"", () => {
    // `registry.ts` `phoneHandoff`: any `playFocus` replaces the quiz flow with a bare "watch" banner
    // (`canChange: false`). Without one, `over_under` (a `prompt` with no `revealData`) is a regular open round.
    expect("playFocus" in wrappedBingoModule).toBe(false);
    expect(asContract.playFocus).toBeUndefined();
    expect("prompt" in shows.open && !("revealData" in shows.open)).toBe(true);
  });

  it("exports the Goal Bingo cheer bar as the shell's RevealBar, live only during the spotlight", () => {
    expect(asContract.RevealBar).toBe(BingoCheerBar);
    const bar = (show: WrappedBingoShow, simpleMode = false) => renderToStaticMarkup(<BingoCheerBar show={show} simpleMode={simpleMode} sendShow={() => true} />);
    expect(bar(shows.spot)).toContain('data-testid="wrapped-bingo-cheerbar"');
    expect(bar(shows.spot)).toContain("Cheer for Nana!");
    expect(bar(shows.spot, true).match(/data-size="xl"/g)).toHaveLength(2);
    for (const step of [shows.intro, shows.open, shows.reveal]) expect(bar(step)).toBe("");
  });
});

describe("over/under rules", () => {
  it("builds the exact answer payload the server accepts", () => {
    expect(overUnderAnswer("ou-1", "over")).toEqual({ type: "show-submit-answer", roundId: "ou-1", overUnder: "over" });
    expect(overUnderAnswer("ou-1#v2", "under")).toEqual({ type: "show-submit-answer", roundId: "ou-1#v2", overUnder: "under" });
  });

  it("formats stats with at most one decimal and thousands separators", () => {
    expect(formatStat(142.5)).toBe("142.5");
    expect(formatStat(1500.5)).toBe("1,500.5");
    expect(formatStat(157)).toBe("157");
    expect(formatStat(undefined)).toBe("?");
  });

  it("splits the room's bets into whole percents", () => {
    expect(sidePercents({ over: 3, under: 1 })).toEqual({ over: 75, under: 25, total: 4 });
    expect(sidePercents({ over: 1, under: 2 })).toEqual({ over: 33, under: 67, total: 3 });
    expect(sidePercents(undefined)).toEqual({ over: 0, under: 0, total: 0 });
  });

  it("reads the winning side from the key, else from the actual value", () => {
    expect(winningSide(reveal({ correctSide: "under" }), 142.5)).toBe("under");
    expect(winningSide(reveal({ correctSide: undefined, actualValue: 100 }), 142.5)).toBe("under");
    expect(winningSide(reveal({ correctSide: undefined, actualValue: 200 }), 142.5)).toBe("over");
    expect(winningSide(reveal({ correctSide: undefined, actualValue: undefined }), 142.5)).toBeUndefined();
  });

  it("lists only positive point deltas, biggest first", () => {
    expect(pointRows({ a: 50, b: 0, c: 100 })).toEqual([
      { seatId: "c", points: 100 },
      { seatId: "a", points: 50 },
    ]);
  });

  it("marks a bet picked only once the socket took it", () => {
    const sent: ShowRoomClientMessage[] = [];
    expect(placeBet((m) => (sent.push(m), true), "ou-1", "over", null)).toEqual({ picked: "over", dropped: false });
    expect(sent).toEqual([overUnderAnswer("ou-1", "over")]);
  });

  it("a bet dropped while reconnecting keeps the old pick and asks for a retry", () => {
    const tried: ShowRoomClientMessage[] = [];
    const offline = (m: ShowRoomClientMessage) => (tried.push(m), false);
    expect(placeBet(offline, "ou-1", "under", null)).toEqual({ picked: null, dropped: true });
    expect(placeBet(offline, "ou-1", "under", "over")).toEqual({ picked: "over", dropped: true });
    expect(tried).toHaveLength(2);
  });
});

describe("dropped sends", () => {
  it("a cheer only counts +1 when the socket took it", () => {
    expect(sendCheer(() => true, "applause", { applause: 2 })).toEqual({ taps: { applause: 3 }, dropped: false });
    expect(sendCheer(() => true, "crushed_it", {})).toEqual({ taps: { crushed_it: 1 }, dropped: false });
  });

  it("a cheer dropped while reconnecting keeps the count and asks for a retry", () => {
    const taps = { applause: 2 };
    const out = sendCheer(() => false, "applause", taps);
    expect(out).toEqual({ taps: { applause: 2 }, dropped: true });
    expect(out.taps).toBe(taps);
  });

  it("the retry prompt is a crisp status line", () => {
    expect(renderToStaticMarkup(<RetryNote />)).toBe('<p class="wb-retry" role="status" data-testid="wrapped-bingo-retry">Reconnecting — tap again!</p>');
  });
});

describe("goal bingo rules", () => {
  it("maps every cell state, with free space always FREE", () => {
    const c = cells();
    expect(cellTone(c[0]!)).toBe("done");
    expect(cellTone(c[7]!)).toBe("not_done");
    expect(cellTone(c[20]!)).toBe("hidden");
    expect(cellTone(c[12]!)).toBe("free");
    expect(cellTone({ index: 12, text: "", state: "done", freeSpace: true })).toBe("free");
  });

  it("finds complete lines with free space counting, matching the server's revealedLines", () => {
    expect(completeLines(cells()).map((l) => `${l.kind}${l.index}`)).toEqual(["row0"]);
    // Column 2 through the free center: 2, 7, 12, 17, 22.
    const col = cells({ 7: "done", 17: "done", 22: "done" });
    expect(completeLines(col).map((l) => `${l.kind}${l.index}`)).toEqual(["row0", "column2"]);
    // Main diagonal: 0, 6, 12 (free), 18, 24.
    const diag = cells({ 6: "done", 18: "done", 24: "done" });
    expect(completeLines(diag).map((l) => l.kind)).toContain("diagonal");
    expect(completeLines(cells({ 0: "hidden" }))).toEqual([]);
    expect(completeLines(cells({ 4: "not_done" }))).toEqual([]);
    expect([...lineCellSet(completeLines(cells()))].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  it("resolves the spotlit cell only when it exists", () => {
    expect(spotlitCell(spotlight({ spotlightCell: 7 }))?.text).toBe("Goal 8");
    expect(spotlitCell(spotlight({ spotlightCell: undefined }))).toBeUndefined();
    expect(spotlitCell(spotlight({ spotlightCell: 99 }))).toBeUndefined();
  });

  it("builds react payloads and keeps the newest bursts", () => {
    expect(reactInput("goalpost_move")).toEqual({ type: "show-react", reaction: "goalpost_move" });
    expect(recentBursts(BURSTS, 1).map((b) => b.id)).toEqual([2]);
  });
});

describe("WrappedBingoTvStage", () => {
  it("intro: punchy title card", () => {
    const html = tv(shows.intro);
    expect(html).toContain('data-testid="wrapped-bingo-tv-intro"');
    expect(html).toContain("FAMILY WRAPPED");
    expect(html).toContain("2026 GOAL BINGO");
  });

  it("#113 intro: with no goal cards it promises Over/Under only, never Goal Bingo", () => {
    const none = tv({ ...shows.intro, bingoCards: 0 });
    expect(none).toContain("FAMILY WRAPPED");
    expect(none).toContain("Over / Under");
    expect(none).not.toMatch(/goal bingo|goals get graded/i);
    expect(none.match(/<li>/g)).toHaveLength(1);
    const some = tv({ ...shows.intro, bingoCards: 2 });
    expect(some).toContain("2026 GOAL BINGO");
    expect(some).toContain("<strong>Goal Bingo</strong>");
    expect(some.match(/<li>/g)).toHaveLength(2);
  });

  it("over_under: question, betting line, live bet count, no spoilers", () => {
    const html = tv(shows.open);
    expect(html).toContain(PROMPT.title);
    expect(html).toMatch(/data-testid="wrapped-bingo-line".*OVER \/ UNDER.*142\.5.*messages/);
    // Connected seats (3) plus anyone who already bet; the disconnected aunt has not.
    expect(html).toMatch(/1 \/ 3<\/b>\s*bet/);
    expect(html).toContain('data-tilt="level"');
    expect(html).not.toContain("wrapped-bingo-actual");
    expect(html).not.toContain("WINS!");
  });

  it("over_under_reveal: actual value, winner badge, split bars and point deltas", () => {
    const html = tv(shows.reveal);
    expect(html).toMatch(/data-testid="wrapped-bingo-actual".*157/);
    expect(html).toMatch(/data-testid="wrapped-bingo-winner"[^>]*>.*OVER WINS!/);
    expect(html).toContain('data-tilt="over"');
    expect(html).toContain("UNDER <b class=\"rr-numeral\">25%</b>");
    expect(html).toContain("OVER <b class=\"rr-numeral\">75%</b>");
    expect(html).toMatch(/data-testid="wrapped-bingo-pan-over"[^>]*>3 bets/);
    expect(html).toMatch(/data-testid="wrapped-bingo-points"/);
    expect(html).toContain("+100");
    expect(html).not.toContain('data-member="dee"');
  });

  it("over_under_reveal: a replayed round says it was already scored", () => {
    const html = tv({ ...shows.reveal, revealData: reveal({ alreadyScored: true, points: {} }) });
    expect(html).toContain('data-testid="wrapped-bingo-already-scored"');
    expect(html).not.toContain('data-testid="wrapped-bingo-points"');
  });

  it("bingo_spotlight: 25 cells with every state, glowing line, BINGO badge and spotlight callout", () => {
    const html = tv(shows.spot, BURSTS);
    expect(html.match(/class="wb-cell"/g)).toHaveLength(25);
    expect(html.match(/data-tone="done"/g)).toHaveLength(5);
    expect(html.match(/data-tone="free"/g)).toHaveLength(1);
    expect(html).toContain(">FREE<");
    expect(html).toContain(">Next year!<");
    expect(html.match(/class="wb-stamp"/g)).toHaveLength(5);
    expect(html.match(/data-line="true"/g)).toHaveLength(5);
    expect(html).toContain('data-testid="wrapped-bingo-badge"');
    expect(html).toMatch(/data-index="7"[^>]*data-spot="true"/);
    expect(html).toMatch(/data-testid="wrapped-bingo-callout"[^>]*>.*Row 2 · Col 3.*Goal 8.*Next year!/);
    expect(html).toContain("Nana&#x27;s 2026 Goal Bingo");
  });

  it("bingo_spotlight: crowd counters and recent bursts", () => {
    const html = tv(shows.spot, BURSTS);
    expect(html).toMatch(/data-reaction="crushed_it"[^>]*>.*Crushed it.*>4<\/b>/);
    expect(html).toMatch(/data-reaction="next_year".*>0<\/b>/);
    expect(html).toContain("🥅 Cousin Cy");
    expect(html).toContain("🔥 Grandpa Bob");
  });

  it("bingo_spotlight: no line, no badge, no callout before anything is stamped", () => {
    const fresh = spotlight({ cells: cells(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i, "hidden" as const]))), revealedLines: 0, reactions: {} });
    const html = tv({ ...shows.spot, bingoSpotlight: fresh });
    expect(html).not.toContain("data-line");
    expect(html).not.toContain("wrapped-bingo-badge");
    expect(html).not.toContain("wrapped-bingo-callout");
    expect(html.match(/data-tone="hidden"/g)).toHaveLength(24);
  });
});

describe("DER-74: crushed Goal Bingo squares pop on the TV, Next year! squares recede", () => {
  const css = readFileSync(resolve(__dirname, "wrappedBingo.css"), "utf8");
  const rule = (sel: string) => {
    const at = css.indexOf(`\n${sel} {`);
    expect(at, sel).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };
  const token = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css)?.[1] ?? "";
  const hex = (v: string) => (v.startsWith("var(") ? token(v.slice(6, -1)) : v);
  const prop = (sel: string, p: string) => new RegExp(`\\n\\s*${p}:\\s*([^;]+);`).exec(rule(sel))?.[1]?.trim() ?? "";
  const lum = (h: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [lum(hex(a)), lum(hex(b))].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };
  const DONE = '.wb-cell[data-tone="done"]';
  const TODO = '.wb-cell[data-tone="not_done"]';

  it("a crushed square: bold mint tile, solid 3px ink border, dark-green 900-weight text (≥ 7:1)", () => {
    expect(hex(prop(DONE, "background"))).toBe("#b8f2d0");
    expect(prop(DONE, "border")).toBe("3px solid var(--wb-ink)");
    expect(hex(prop(`${DONE} .wb-cell-text`, "color"))).toBe("#0f4a31");
    expect(prop(`${DONE} .wb-cell-text`, "font-weight")).toBe("900");
    expect(contrast(prop(`${DONE} .wb-cell-text`, "color"), prop(DONE, "background"))).toBeGreaterThanOrEqual(7);
  });

  it("its check badge is a big emerald circle with a white check, ink-ringed (≥ 3:1 graphic contrast both ways)", () => {
    const badge = prop(".wb-stamp", "background");
    expect(hex(badge)).toBe("#11804f");
    expect(prop(".wb-stamp", "color")).toBe("var(--wb-paper)");
    expect(prop(".wb-stamp", "border")).toBe("3px solid var(--wb-ink)");
    expect(parseFloat(prop(".wb-stamp", "width"))).toBeGreaterThanOrEqual(1.9);
    expect(contrast("#ffffff", badge)).toBeGreaterThanOrEqual(3);
    expect(contrast(badge, prop(DONE, "background"))).toBeGreaterThanOrEqual(3);
  });

  it("a Next year! square recedes: warm-grey tile, dashed muted border, softer text, clearly unlike a crushed one", () => {
    expect(hex(prop(TODO, "background"))).toBe("#eeeae4");
    expect(prop(TODO, "border-style")).toBe("dashed");
    expect(hex(prop(TODO, "border-color"))).toBe("#a9a4b8");
    // Softer via a solid muted-slate ink, never sub-1 opacity: the composited text must clear WCAG AA (≥ 4.5:1).
    expect(prop(`${TODO} .wb-cell-text`, "opacity")).toBe("");
    expect(hex(prop(`${TODO} .wb-cell-text`, "color"))).toBe("#57536b");
    expect(contrast(prop(`${TODO} .wb-cell-text`, "color"), prop(TODO, "background"))).toBeGreaterThanOrEqual(4.5);
    // The two tiles differ in hue and lightness, not just a hair of cream (the old #fff5d7 vs #fbefdd).
    expect(hex(prop(DONE, "background"))).not.toBe(hex(prop(TODO, "background")));
    expect(Math.abs(lum(hex(prop(DONE, "background"))) - lum(hex(prop(TODO, "background"))))).toBeGreaterThan(0.02);
  });

  it("the spotlit square stays unmistakable whatever its tone: solid ink border, thick gold ring, full-strength text", () => {
    expect(prop(".wb-cell[data-spot]", "border-style")).toBe("solid");
    expect(prop(".wb-cell[data-spot]", "transform")).toBe("scale(1.1)");
    expect(rule(".wb-cell[data-spot]")).toContain("0 0 0 5px var(--wb-gold)");
    expect(prop(".wb-cell[data-spot] .wb-cell-text", "opacity")).toBe("1");
    // The spotlight lands on a Next year! square here; crushed squares still carry their check badge.
    const html = tv(shows.spot, BURSTS);
    expect(html).toMatch(/class="wb-cell" data-tone="not_done"[^>]*data-spot="true"/);
    expect(html).toMatch(/data-tone="done"[^>]*>(?:(?!<\/li>).)*class="wb-stamp" aria-label="Done"/);
  });
});

describe("WrappedBingoPlayView", () => {
  it("over_under: two giant OVER / UNDER bet buttons with the line, and no lock-in overlay", () => {
    const html = play(shows.open);
    expect(html).toMatch(/data-testid="wrapped-bingo-bet-over"[^>]*data-size="xl"/);
    expect(html).toMatch(/data-testid="wrapped-bingo-bet-under"[^>]*data-size="xl"/);
    expect(html).toContain("lucide-arrow-up");
    expect(html).toContain("lucide-arrow-down");
    expect(html).not.toMatch(/⬆️|⬇️/);
    expect(html).toMatch(/OVER <span class="rr-numeral">142\.5<\/span>/);
    expect(html).toMatch(/UNDER <span class="rr-numeral">142\.5<\/span>/);
    expect(html).not.toMatch(/locked in/i);
  });

  it("over_under: Simple Mode flags the 112px / 30px giant layout", () => {
    expect(play(shows.open, { simpleMode: true })).toMatch(/class="wb wb-play"[^>]*data-simple="true"/);
    expect(play(shows.open)).not.toContain("data-simple");
  });

  it("bingo_spotlight: Simple Mode shows exactly the two giant cheers", () => {
    const html = play(shows.spot, { simpleMode: true });
    expect(html).toContain('data-testid="wrapped-bingo-react-crushed_it"');
    expect(html).toContain('data-testid="wrapped-bingo-react-applause"');
    expect(html).not.toContain("wrapped-bingo-react-next_year");
    expect(html).not.toContain("wrapped-bingo-react-goalpost_move");
    expect(html.match(/data-size="xl"/g)).toHaveLength(2);
  });

  it("bingo_spotlight: Full Mode shows all four cheers and the spotlit goal", () => {
    const html = play(shows.spot);
    for (const r of ["crushed_it", "next_year", "goalpost_move", "applause"]) expect(html).toContain(`wrapped-bingo-react-${r}`);
    expect(html).toContain("Cheer for Nana!");
    expect(html).toMatch(/data-testid="wrapped-bingo-play-focus"[^>]*>.*Goal 8/);
  });

  it("intro and reveal render a calm card (the shell shows the Chaos Controller)", () => {
    expect(play(shows.intro)).toContain('data-testid="wrapped-bingo-play-intro"');
    const won = play(shows.reveal);
    expect(won).toContain("OVER wins!");
    expect(won).toContain("You called it! +100");
    expect(play(shows.reveal, { seatId: "dee" })).toContain("Not this time");
  });
});
