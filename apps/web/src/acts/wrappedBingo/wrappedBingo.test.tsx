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
import { SFX_CLIPS, SFX_SOURCES } from "@rewind-rumble/design-system";
import { BingoCheerBar, wrappedBingoModule, WrappedBingoPlayView, WrappedBingoTvStage } from "./index";
import { BingoBoard } from "./WrappedBingoTvStage";
import {
  bracketCounts,
  bracketLetter,
  bracketVerdict,
  cellTone,
  completeLines,
  followRowHit,
  goalTotal,
  guessAnswer,
  lineCellSet,
  placeGuess,
  pointRows,
  reactInput,
  recentBursts,
  DUD_THUD,
  ROW_BOOM_TAKE,
  ROW_BOOM_VOLUME,
  ROW_AIRHORN_VOLUME,
  rowHit,
  rowHitSfx,
  sendCheer,
  spotlitCell,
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
    occupant: 1,
  };
}

const PLAYERS = [player("nana", "Nana"), player("bob", "Grandpa Bob"), player("cy", "Cousin Cy"), player("dee", "Aunt Dee", false)];
const MEMBERS = Object.fromEntries(PLAYERS.map((p) => [p.memberId, p]));

/** DER-78: Nana's Goal Count Guess. She crushed 9 of 24 (bracket B); A and C are close. */
const PROMPT: ShowPrompt = {
  roundId: "r1-a5-0",
  kind: "goal_guess",
  title: "How many 2026 goals did Nana crush?",
  body: "Lock in your guess before we stamp their live card!",
  choices: [
    { id: "c0", label: "0–6 goals" },
    { id: "c1", label: "7–12 goals" },
    { id: "c2", label: "13–18 goals" },
    { id: "c3", label: "19–24 goals" },
  ],
  allowText: false,
};

function reveal(over: Partial<RevealData> = {}): RevealData {
  return {
    correctChoiceId: "c1",
    actualValue: 9,
    tally: [
      { choiceId: "c0", label: "0–6 goals", count: 0 },
      { choiceId: "c1", label: "7–12 goals", count: 2 },
      { choiceId: "c2", label: "13–18 goals", count: 1 },
      { choiceId: "c3", label: "19–24 goals", count: 1 },
    ],
    customAnswers: [],
    textAnswers: [],
    majorityChoiceIds: [],
    winnerSeatIds: ["nana", "bob"],
    points: { nana: 600, bob: 500, cy: 200, dee: 0 },
    seatPicks: {
      nana: { kind: "choice", choiceId: "c1" },
      bob: { kind: "choice", choiceId: "c1" },
      cy: { kind: "choice", choiceId: "c2" },
      dee: { kind: "choice", choiceId: "c3" },
    },
    note: "Nana crushed 9 of 24 goals!",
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
  intro: { phase: "act5_wrapped_bingo", step: "intro", roundIndex: 0, totalRounds: 4, bingoCards: 4, answeredSeatIds: [], ...base },
  open: { phase: "act5_wrapped_bingo", step: "goal_guess", roundIndex: 0, totalRounds: 4, bingoCards: 4, prompt: PROMPT, answeredSeatIds: ["bob"], ...base },
  reveal: { phase: "act5_wrapped_bingo", step: "goal_guess_reveal", roundIndex: 0, totalRounds: 4, bingoCards: 4, prompt: PROMPT, answeredSeatIds: ["nana", "bob", "cy"], revealData: reveal(), ...base },
  spot: { phase: "act5_wrapped_bingo", step: "bingo_spotlight", bingoSpotlight: spotlight({ spotlightCell: 7 }), ...base },
} satisfies Record<string, WrappedBingoShow>;

function snapshot(show: WrappedBingoShow): LobbySnapshot {
  return {
    eventTitle: "Rewind Rumble",
    year: 2026,
    phase: "act-5-goal-bingo",
    paused: false,
    tvMuted: false,
    qrSnapped: false,
    roomVersion: 0,
    pauseVersion: 0,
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
    expect(wrappedBingoModule.title).toBe("2026 Goal Bingo");
    expect(wrappedBingoModule.TvStage).toBe(WrappedBingoTvStage);
    expect(wrappedBingoModule.PlayView).toBe(WrappedBingoPlayView);
  });

  it("leaves the Goal Count Guess handoff to the shell, so a placed guess keeps \"Locked in\" + \"Change\"", () => {
    // `registry.ts` `phoneHandoff`: any `playFocus` replaces the quiz flow with a bare "watch" banner
    // (`canChange: false`). Without one, `goal_guess` (a `prompt` with no `revealData`) is a regular open round.
    expect("playFocus" in wrappedBingoModule).toBe(false);
    expect(asContract.playFocus).toBeUndefined();
    expect("prompt" in shows.open && !("revealData" in shows.open)).toBe(true);
  });

  it("exports the Goal Bingo cheer bar as the shell's RevealBar, live only during the spotlight", () => {
    expect(asContract.RevealBar).toBe(BingoCheerBar);
    const bar = (show: WrappedBingoShow, simpleMode = false) => renderToStaticMarkup(<BingoCheerBar show={show} seatId="nana" simpleMode={simpleMode} sendShow={() => true} />);
    expect(bar(shows.spot)).toContain('data-testid="wrapped-bingo-cheerbar"');
    expect(bar(shows.spot)).toContain("Cheer for Nana!");
    expect(bar(shows.spot, true).match(/data-size="xl"/g)).toHaveLength(2);
    for (const step of [shows.intro, shows.open]) expect(bar(step)).toBe("");
  });

  it("PR #160: on the live controller the RevealBar carries the guess reveal (Close! and the real count)", () => {
    const bar = (seatId: string) => renderToStaticMarkup(<BingoCheerBar show={shows.reveal} seatId={seatId} simpleMode={false} sendShow={() => true} />);
    expect(bar("cy")).toContain("Close!");
    expect(bar("cy")).toMatch(/Crushed <b class="rr-numeral">9<\/b> of 24 goals/);
    expect(bar("nana")).toContain("Nailed it!");
  });
});

describe("goal count guess rules (DER-78)", () => {
  it("builds the exact choice payload the server accepts", () => {
    expect(guessAnswer("r1-a5-0", "c1")).toEqual({ type: "show-submit-answer", roundId: "r1-a5-0", choiceId: "c1" });
    expect(guessAnswer("r1-a5-0#v2", "c3")).toEqual({ type: "show-submit-answer", roundId: "r1-a5-0#v2", choiceId: "c3" });
  });

  it("reads the card's goal count off the top bracket, and letters brackets like the rugs", () => {
    expect(goalTotal(PROMPT)).toBe(24);
    expect(goalTotal({ choices: [{ id: "c0", label: "0 goals" }, { id: "c1", label: "1 goal" }, { id: "c2", label: "2 goals" }] })).toBe(2);
    expect(goalTotal({ choices: [] })).toBeUndefined();
    expect([0, 1, 2, 3].map(bracketLetter)).toEqual(["A", "B", "C", "D"]);
  });

  it("the exact bracket wins, its neighbours are close, the rest miss", () => {
    expect(PROMPT.choices.map((c) => bracketVerdict(PROMPT, "c1", c.id))).toEqual(["close", "won", "close", "lost"]);
    expect(PROMPT.choices.map((c) => bracketVerdict(PROMPT, "c3", c.id))).toEqual(["lost", "lost", "close", "won"]);
    expect(bracketVerdict(PROMPT, undefined, "c1")).toBeUndefined();
    expect(bracketVerdict(PROMPT, "c1", "c9")).toBeUndefined();
  });

  it("counts bets per bracket from the reveal tally", () => {
    expect(bracketCounts(reveal())).toEqual({ c0: 0, c1: 2, c2: 1, c3: 1 });
    expect(bracketCounts(reveal({ tally: [] }))).toEqual({});
  });

  it("lists only positive point deltas, biggest first", () => {
    expect(pointRows({ a: 50, b: 0, c: 100 })).toEqual([
      { seatId: "c", points: 100 },
      { seatId: "a", points: 50 },
    ]);
  });

  it("marks a guess picked only once the socket took it", () => {
    const sent: ShowRoomClientMessage[] = [];
    expect(placeGuess((m) => (sent.push(m), true), "r1-a5-0", "c2", null)).toEqual({ picked: "c2", dropped: false });
    expect(sent).toEqual([guessAnswer("r1-a5-0", "c2")]);
  });

  it("a guess dropped while reconnecting keeps the old pick and asks for a retry", () => {
    const tried: ShowRoomClientMessage[] = [];
    const offline = (m: ShowRoomClientMessage) => (tried.push(m), false);
    expect(placeGuess(offline, "r1-a5-0", "c0", null)).toEqual({ picked: null, dropped: true });
    expect(placeGuess(offline, "r1-a5-0", "c0", "c1")).toEqual({ picked: "c1", dropped: true });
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
  it("intro (DER-78): the How to Play steps, then Goal Count Guess + Live Goal Bingo (no Over / Under)", () => {
    const html = tv(shows.intro);
    expect(html).toContain('data-testid="wrapped-bingo-tv-intro"');
    expect(html).toContain('data-howto="act5_wrapped_bingo"');
    expect(html).toContain("Act 5 — 2026 Goal Bingo");
    for (const step of ["Guess the count", "Stamp the card live", "Heckle from the couch"]) expect(html).toContain(step);
    expect(html.match(/class="rr-howto-step"/g)).toHaveLength(3);
    expect(html).toContain('data-testid="wrapped-bingo-intro-guess"');
    expect(html).toContain('data-testid="wrapped-bingo-intro-bingo"');
    expect(html).toContain("4 goal cards");
    expect(html).not.toMatch(/over ?\/ ?under/i);
  });

  it("#113 intro: with no goal cards it says the act skips straight to the Finale", () => {
    const none = tv({ ...shows.intro, totalRounds: 0, bingoCards: 0 });
    expect(none).toContain('data-testid="wrapped-bingo-intro-skip"');
    expect(none).toContain("straight to the Finale");
    expect(none).not.toContain("wrapped-bingo-intro-guess");
    expect(none).not.toContain("data-bingo");
    expect(tv({ ...shows.intro, bingoCards: 1 })).toContain("1 goal card<");
  });

  it("goal_guess: question, body, four lettered brackets, live lock-in count, no spoilers", () => {
    const html = tv(shows.open);
    expect(html).toContain("How many 2026 goals did Nana crush?");
    expect(html).toContain("Lock in your guess before we stamp their live card!");
    expect(html).toContain("Card 1 of 4");
    expect(html.match(/class="wb-bracket"/g)).toHaveLength(4);
    expect(html).toMatch(/data-testid="wrapped-bingo-bracket-c0".*>A<.*0–6 goals/);
    expect(html).toMatch(/data-testid="wrapped-bingo-bracket-c3".*>D<.*19–24 goals/);
    // Connected seats (3) plus anyone who already guessed; the disconnected aunt has not.
    expect(html).toMatch(/1 \/ 3<\/b>\s*locked in/);
    expect(html).not.toContain("data-verdict");
    expect(html).not.toContain("wrapped-bingo-actual");
    expect(html).not.toMatch(/Crushed|Exact!|Close!/);
  });

  it("PR #160: the lock-in count leaves out the card's owner, who sits out their own guess", () => {
    const own = { ...shows.open, prompt: { ...PROMPT, cardOwnerSeatId: "nana" }, answeredSeatIds: ["bob", "cy"] };
    const html = tv(own);
    expect(html).toMatch(/2 \/ 2<\/b>\s*locked in/);
    expect(html.match(/data-status="(ready|thinking)"/g)).toEqual(['data-status="ready"', 'data-status="ready"']);
  });

  it("goal_guess_reveal: crushed N of 24, the exact bracket glows, neighbours say Close!, bets per bracket", () => {
    const html = tv(shows.reveal);
    expect(html).toMatch(/data-testid="wrapped-bingo-actual".*aria-label="Crushed 9 of 24 goals"/);
    expect(html).toMatch(/<b class="rr-numeral">9<\/b><span>of 24 goals<\/span>/);
    expect(html).toMatch(/data-testid="wrapped-bingo-bracket-c1"[^>]*data-verdict="won"|data-verdict="won"[^>]*data-testid="wrapped-bingo-bracket-c1"/);
    expect(html.match(/data-verdict="close"/g)).toHaveLength(2);
    expect(html.match(/data-verdict="lost"/g)).toHaveLength(1);
    expect(html).toContain(">Exact!<");
    expect(html).toMatch(/2 bets.*Exact!/);
    expect(html).toContain("0 bets");
  });

  it("goal_guess_reveal: points for the exact pickers and, tagged Close!, the neighbour", () => {
    const html = tv(shows.reveal);
    expect(html).toMatch(/data-testid="wrapped-bingo-points"/);
    expect(html).toContain("+600");
    expect(html).toContain("+500");
    expect(html).toMatch(/data-member="cy" data-close="true".*Close!.*\+200/);
    expect(html).not.toMatch(/data-member="nana" data-close/);
    expect(html).not.toContain('data-member="dee"');
  });

  it("goal_guess_reveal: nobody guessed, nobody scores", () => {
    const html = tv({ ...shows.reveal, revealData: reveal({ tally: PROMPT.choices.map((c) => ({ choiceId: c.id, label: c.label, count: 0 })), winnerSeatIds: [], points: {}, seatPicks: {} }) });
    expect(html).toContain("Nobody guessed. Bold.");
    expect(html).toContain('data-testid="wrapped-bingo-no-points"');
    expect(html).toMatch(/data-verdict="won"/);
  });

  it("goal_guess_reveal: a replayed round says it was already scored", () => {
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
  it("goal_guess: four giant bracket buttons lettered A–D, each sending its choice, and no lock-in overlay", () => {
    const html = play(shows.open);
    expect(html.match(/data-testid="wrapped-bingo-guess-c\d"[^>]*data-size="xl"|data-size="xl"[^>]*data-testid="wrapped-bingo-guess-c\d"/g)).toHaveLength(4);
    expect(html).toContain("How many 2026 goals did Nana crush?");
    for (const [i, c] of PROMPT.choices.entries()) expect(html).toContain(`aria-label="Guess ${"ABCD"[i]}: ${c.label}"`);
    expect(html).not.toMatch(/over|under/i);
    expect(html).not.toMatch(/locked in/i);
    const sent: ShowRoomClientMessage[] = [];
    const tree = <WrappedBingoPlayView show={shows.open} snapshot={snapshot(shows.open)} seatId="nana" simpleMode={false} acceptedRoundId={null} sendShow={(m) => (sent.push(m), true)} />;
    expect(renderToStaticMarkup(tree)).toContain('data-testid="wrapped-bingo-guess-pad"');
  });

  it("goal_guess: Simple Mode flags the 112px / 30px giant layout", () => {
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

  it("PR #160: the card's owner sits their own guess out: a watch note, no bracket buttons", () => {
    const own = { ...shows.open, prompt: { ...PROMPT, cardOwnerSeatId: "nana" } } satisfies WrappedBingoShow;
    const html = play(own, { seatId: "nana" });
    expect(html).toContain('data-testid="wrapped-bingo-own-card"');
    expect(html).toContain("This one&#x27;s about you — sit back &amp; watch 👀");
    expect(html).not.toContain('data-testid="wrapped-bingo-guess-');
    expect(play(own, { seatId: "bob" })).toContain('data-testid="wrapped-bingo-guess-c0"');
  });

  it("intro is the How to Play card; the reveal says the count and how this seat did (exact, Close!, or not)", () => {
    const intro = play(shows.intro);
    expect(intro).toContain('data-testid="wrapped-bingo-play-intro"');
    expect(intro).toContain('data-testid="play-howto"');
    expect(intro).toContain("Waiting for host to start...");
    const won = play(shows.reveal);
    expect(won).toContain("Nailed it!");
    expect(won).toMatch(/Crushed <b class="rr-numeral">9<\/b> of 24 goals/);
    expect(won).toContain("+600 points!");
    const close = play(shows.reveal, { seatId: "cy" });
    expect(close).toContain("Close!");
    expect(close).toContain("+200 points!");
    expect(play(shows.reveal, { seatId: "dee" })).toContain("Not this time");
    expect(play(shows.reveal, { seatId: "dee" })).toContain("It was 7–12 goals!");
  });

  it("PR #160: a replayed guess (no repeat points) still says Nailed it / Close! from the pick vs the real bracket", () => {
    const replay = { ...shows.reveal, revealData: reveal({ points: {}, alreadyScored: true }) };
    expect(play(replay, { seatId: "cy" })).toContain("Close!");
    expect(play(replay, { seatId: "cy" })).not.toContain("Not this time");
    expect(play(replay, { seatId: "bob" })).toContain("Nailed it!");
    expect(play(replay, { seatId: "dee" })).toContain("Not this time");
  });
});

describe("DER-111: each row the goal walk reveals lands with a hit on the TV", () => {
  /** The fixture card with row 1 (cells 5–9) flipped: 5 and 6 crushed, 8 and 9 not (7 was already "Next year!"). */
  const before = spotlight();
  const row1 = spotlight({ cells: cells({ 5: "done", 6: "done", 8: "not_done", 9: "not_done" }) });

  it("a row with crushed goals booms; only the cells that just flipped count", () => {
    expect(rowHit(before, row1)).toEqual({ key: "0:5,6,8,9", row: 1, cells: [5, 6, 8, 9], crushed: 2, kind: "boom", line: false });
  });

  it("a row with nothing crushed is a dud, and a new bingo line rides along with the row that made it", () => {
    const dud = spotlight({ cells: cells({ 15: "not_done", 16: "not_done", 17: "not_done", 18: "not_done", 19: "not_done" }) });
    expect(rowHit(before, dud)).toMatchObject({ row: 3, crushed: 0, kind: "dud", line: false });
    const line = spotlight({ cells: cells({ 10: "done", 11: "done", 13: "done", 14: "done" }), revealedLines: 2 });
    expect(rowHit(before, line)).toMatchObject({ row: 2, cells: [10, 11, 13, 14], kind: "boom", line: true });
  });

  it("fix round 1: a row of free spaces only gets its beat as a dud puff; a free space in a goal row is never crushed", () => {
    const free = (cs: BingoSpotlight["cells"]) => cs.map((c) => (c.index >= 15 && c.index < 20 ? { ...c, freeSpace: true as const } : c));
    const was = spotlight({ cells: free(cells()) });
    const freeRow = spotlight({ cells: free(cells({ 15: "done", 16: "done", 17: "done", 18: "done", 19: "done" })) });
    expect(rowHit(was, freeRow)).toEqual({ key: "0:15,16,17,18,19", row: 3, cells: [15, 16, 17, 18, 19], crushed: 0, kind: "dud", line: false });
    // DER-124: like any dud, the free row's puff comes with the quiet thud.
    expect(rowHitSfx(rowHit(was, freeRow))).toEqual([{ name: "boom", opts: { take: ROW_BOOM_TAKE, ...DUD_THUD } }]);
    const middle = spotlight({ cells: cells({ 10: "not_done", 11: "not_done", 12: "done", 13: "done", 14: "not_done" }) });
    expect(rowHit(before, middle)).toMatchObject({ row: 2, cells: [10, 11, 12, 13, 14], crushed: 1, kind: "boom" });
  });

  it("fix round 2: a mixed row whose goals were all shown by hand gets no beat for its FREE square", () => {
    const byHand = spotlight({ cells: cells({ 10: "done", 11: "not_done", 13: "done", 14: "done" }) });
    const walked = spotlight({ cells: cells({ 10: "done", 11: "not_done", 12: "done", 13: "done", 14: "done" }) });
    expect(rowHit(byHand, walked)).toBeNull();
    // Stamp All with only the free square left hidden: nothing visible flips.
    const allButFree = cells(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i, i === 12 ? "hidden" : "done"])));
    const allDone = cells(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i, "done"])));
    expect(rowHit(spotlight({ cells: allButFree }), spotlight({ cells: allDone }))).toBeNull();
  });

  it("Stamp All lands every row at once (no single row); the GM's spotlit square, a reaction or a new card is no hit", () => {
    const all = spotlight({ cells: cells(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i, i === 7 ? "not_done" : "done"]))), revealedLines: 12 });
    expect(rowHit(before, all)).toMatchObject({ row: null, kind: "boom", line: true });
    const spotlit = spotlight({ cells: cells({ 20: "done" }), spotlightCell: 20 });
    expect(rowHit(before, spotlit)).toBeNull();
    expect(rowHit(before, { ...spotlit, spotlightCell: undefined })).toMatchObject({ row: 4, cells: [20] });
    expect(rowHit(before, spotlight({ reactions: { applause: 9 } }))).toBeNull();
    expect(rowHit(before, { ...row1, memberIndex: 1, memberId: "bob" })).toBeNull();
    expect(rowHit(null, row1)).toBeNull();
  });

  it("the board keeps a hit through reaction snapshots, flips its beat on the next row, and clears on the next card", () => {
    const first = followRowHit({ spot: before, hit: null }, row1);
    expect(first.hit).toMatchObject({ row: 1, beat: "a" });
    const cheer = followRowHit(first, { ...row1, reactions: { applause: 3 } });
    expect(cheer.hit).toBe(first.hit);
    const row2 = { ...row1, cells: cells({ 5: "done", 6: "done", 8: "not_done", 9: "not_done", 10: "not_done", 11: "not_done", 13: "not_done", 14: "not_done" }) };
    expect(followRowHit(cheer, row2).hit).toMatchObject({ row: 2, kind: "dud", beat: "b" });
    // DER-124 review: the last row's burst rides along (its own key) so its dust and ring finish under the next row.
    expect(first.hit!.trail).toBeNull();
    const next = followRowHit(cheer, row2).hit!;
    expect(next.trail).toEqual({ key: first.hit!.key, row: 1, cells: first.hit!.cells, crushed: first.hit!.crushed, kind: "boom", line: first.hit!.line });
    const bursts = renderToStaticMarkup(<BingoBoard spotlight={row2} glow={new Set()} hit={next} />);
    expect(bursts.match(/data-testid="wrapped-bingo-hit"/g)).toHaveLength(2);
    expect(bursts.indexOf('data-kind="boom"')).toBeLessThan(bursts.indexOf('data-kind="dud"'));
    expect(followRowHit(cheer, { ...row1, memberIndex: 1, memberId: "bob" }).hit).toBeNull();
  });

  it("DER-124 sound: a boom is the recorded explosion (the airhorn joins on a bingo line); a dud is the same recording as a quiet, deeper thud", () => {
    const boom = rowHit(before, row1);
    expect([ROW_BOOM_VOLUME, DUD_THUD.volume, ROW_AIRHORN_VOLUME]).toEqual([0.35, 0.2, 0.55]);
    expect(rowHitSfx(boom)).toEqual([{ name: "boom", opts: { take: ROW_BOOM_TAKE, volume: ROW_BOOM_VOLUME } }]);
    expect(rowHitSfx(boom && { ...boom, line: true })).toEqual([{ name: "boom", opts: { take: ROW_BOOM_TAKE, volume: ROW_BOOM_VOLUME } }, { name: "airhorn", opts: { volume: ROW_AIRHORN_VOLUME } }]);
    const thud = rowHitSfx(boom && { ...boom, kind: "dud" });
    expect(thud).toEqual([{ name: "boom", opts: { take: ROW_BOOM_TAKE, ...DUD_THUD } }]);
    expect(thud[0]!.opts!.volume!).toBeLessThan(0.5);
    expect(thud[0]!.opts!.detune!).toBeLessThan(0);
    expect(rowHitSfx(null)).toEqual([]);
    // A real recording (not a synth voice), credited, from the CC0 Red Library.
    const take = SFX_CLIPS.boom.find((c) => c.id === ROW_BOOM_TAKE);
    expect(SFX_SOURCES[take!.source]).toMatchObject({ title: "Huge Explosion (R09-53)", license: "CC0 1.0" });
  });

  it("the board rumbles on the row, its fresh stamps wait for the boom, and the burst sits on that row", () => {
    const hit = followRowHit({ spot: before, hit: null }, row1).hit;
    const html = renderToStaticMarkup(<BingoBoard spotlight={row1} glow={new Set()} hit={hit} />);
    expect(html).toMatch(/data-testid="wrapped-bingo-board" data-hit="boom" data-hit-row="1" data-beat="a"/);
    expect(html.match(/data-fresh="true"/g)).toHaveLength(4);
    expect(html).toContain('data-testid="wrapped-bingo-hit" data-kind="boom"');
    expect(html).toContain("--wb-hit-row:1");
    expect(html.match(/class="wb-hit-spark"/g)).toHaveLength(10);
    expect(html.match(/class="wb-hit-dust"/g)).toHaveLength(6);
    expect(html).not.toContain("pfft");
    const dud = renderToStaticMarkup(<BingoBoard spotlight={row1} glow={new Set()} hit={hit && { ...hit, kind: "dud" }} />);
    expect(dud).toContain('data-kind="dud"');
    expect(dud).toContain("pfft");
    expect(dud).not.toContain("wb-hit-spark");
    expect(dud).not.toContain("wb-hit-dust");
    const line = renderToStaticMarkup(<BingoBoard spotlight={row1} glow={new Set()} hit={hit && { ...hit, line: true }} />);
    expect(line).toContain('data-kind="boom" data-line="true"');
    expect(renderToStaticMarkup(<BingoBoard spotlight={row1} glow={new Set()} hit={null} />)).not.toContain("data-hit");
  });

  describe("CSS", () => {
    const css = readFileSync(resolve(__dirname, "wrappedBingo.css"), "utf8");
    const keyframes = (name: string) => {
      const at = css.indexOf(`@keyframes ${name} {`);
      expect(at, name).toBeGreaterThanOrEqual(0);
      let depth = 0;
      for (let i = css.indexOf("{", at); i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) return css.slice(at, i);
      }
      return "";
    };

    it("animates transform and opacity only (the TV's GPU budget), and the stamps of a hit row wait for the rumble", () => {
      for (const name of ["wb-rumble-a", "wb-rumble-b", "wb-hit-ring", "wb-hit-ring-line", "wb-hit-puff", "wb-hit-spark", "wb-hit-spark-line", "wb-hit-pfft", "wb-hit-dust"]) {
        const props = [...keyframes(name).matchAll(/\n\s*([a-z-]+):/g)].map((m) => m[1]);
        expect(props.length, name).toBeGreaterThan(0);
        for (const p of props) expect(["transform", "opacity"], `${name}: ${p}`).toContain(p);
      }
      expect(css).toMatch(/\.wb-board\[data-hit\] \.wb-cell\[data-fresh\] \.wb-stamp \{\s*animation-delay: calc\(120ms/);
    });

    it("DER-124: a row's rumble, ring and sparks finish inside the 0.7 s row (GOAL_WALK_ROW_MS); dust and a bingo line's bigger moment finish before the row after next drops them", () => {
      const ROW_MS = 700;
      const block = (selector: string) => {
        const at = css.indexOf(`\n${selector} {`);
        expect(at, selector).toBeGreaterThanOrEqual(0);
        return css.slice(at, css.indexOf("}", at));
      };
      const base = (selector: string) => {
        const m = block(selector).match(/animation: [\w-]+ (\d+)ms [^;]*?(?:(\d+)ms )?both;/);
        expect(m, selector).not.toBeNull();
        return { duration: Number(m![1]), delay: Number(m![2] ?? 0) };
      };
      const ends = (selector: string, override?: string) => {
        const { duration, delay } = base(selector);
        const longer = override ? block(override).match(/animation-duration: (\d+)ms;/) : null;
        expect(!override || longer, override).toBeTruthy();
        return delay + (longer ? Number(longer[1]) : duration);
      };
      for (const s of ['.wb-board[data-beat="a"]', ".wb-hit-ring", ".wb-hit-spark", ".wb-hit-puff"]) expect(ends(s), s).toBeLessThanOrEqual(ROW_MS);
      // These outlive their row, so the board keeps the last burst mounted (`trail`) for one more row.
      const outlive: Array<[string, string?]> = [[".wb-hit-dust"], [".wb-hit-dust", ".wb-hit[data-line] .wb-hit-dust"], [".wb-hit-ring", ".wb-hit[data-line] .wb-hit-ring"], [".wb-hit-spark", ".wb-hit[data-line] .wb-hit-spark"]];
      for (const [s, o] of outlive) expect(ends(s, o), o ?? s).toBeLessThanOrEqual(2 * ROW_MS);
    });

    it("prefers-reduced-motion drops the rumble and the burst", () => {
      const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
      expect(reduced).toMatch(/\.wb-board\[data-beat\] \{\s*animation: none !important;/);
      expect(reduced).toMatch(/\.wb-hit \{\s*display: none;/);
    });
  });
});
