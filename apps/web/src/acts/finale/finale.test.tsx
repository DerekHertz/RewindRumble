import { describe, expect, it } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Award, LobbyPlayer, LobbySnapshot, ShowReaction, ShowRoomClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { finaleModule, FinalePlayView, FinaleTvStage } from "./index";
import { FinaleApplause } from "./FinalePlayView";
import { readFileSync } from "node:fs";
import {
  APPLAUSE,
  autoAdvances,
  AWARDS_PER_PAGE,
  championAward,
  clap,
  finalePlayFocus,
  finalRank,
  keepsakeFor,
  medalFor,
  ordinal,
  pageCount,
  pageItems,
  placeRows,
  podiumSlots,
  rankedWinners,
  superlatives,
  TIE_AVATARS,
  capTie,
  tieNames,
  wrapPage,
} from "./model";
import { reducedMotionStore } from "./reducedMotion";
import { phoneHandoff, type ActShow } from "../registry";
import { playScreen } from "../../pages/PlayController";
import type { FinaleShow } from "./types";

function player(memberId: string, name: string): LobbyPlayer {
  return {
    memberId,
    name,
    isGuest: false,
    avatar: { bodyColor: "berry", hat: "crown", selfieUrl: null },
    connected: true,
    connectedAt: "2026-12-31T20:00:00Z",
    tootCooldownUntilMs: 0,
    occupant: 1,
  };
}
const PLAYERS = [player("nana", "Nana"), player("bob", "Grandpa Bob"), player("cy", "Cousin Cy"), player("dee", "Aunt Dee")];

const AWARDS: Award[] = [
  {
    id: "champion",
    title: "Overall Champion",
    blurb: "Most points in the whole show.",
    winners: [
      { seatId: "bob", name: "Grandpa Bob", value: 980, place: 2 },
      { seatId: "nana", name: "Nana", value: 1250, place: 1 },
      { seatId: "cy", name: "Cousin Cy", value: 700, place: 3 },
      { seatId: "dee", name: "Aunt Dee", value: 300, place: 4 },
    ],
  },
  { id: "receipts_detective", title: "Receipts Detective", blurb: "Spotted who sent it.", winners: [{ seatId: "cy", name: "Cousin Cy", value: 4, place: 1 }] },
  {
    id: "toot_monarch",
    title: "Toot Monarch",
    blurb: "Most toots on the island.",
    winners: [
      { seatId: "bob", name: "Grandpa Bob", value: 41, place: 1 },
      { seatId: "nana", name: "Nana", value: 41, place: 1 },
      { name: "Uncle Chat", value: 12, place: 3 },
    ],
  },
  { id: "night_owl", title: "Night Owl", blurb: "Latest messages.", winners: [] },
];

function finale(over: Partial<FinaleShow> = {}): FinaleShow {
  return {
    phase: "finale_awards",
    step: "podium",
    awards: AWARDS,
    personalAwards: { nana: { awardId: "toot_monarch", title: "Toot Monarch", blurb: "Most toots on the island." } },
    version: 30,
    scores: { nana: 1250, bob: 980, cy: 700, dee: 300 },
    ...over,
  };
}

function snapshot(show: FinaleShow): LobbySnapshot {
  return {
    eventTitle: "Rewind Rumble",
    year: 2026,
    phase: "finale-awards",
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

const tv = (show: FinaleShow) => renderToStaticMarkup(<FinaleTvStage show={show} snapshot={snapshot(show)} membersById={{}} reactions={[]} />);

function play(show: FinaleShow, seatId: string, simpleMode = false, sent: ShowRoomClientMessage[] = []) {
  return renderToStaticMarkup(<FinalePlayView show={show} snapshot={snapshot(show)} seatId={seatId} simpleMode={simpleMode} acceptedRoundId={null} sendShow={(m) => (sent.push(m), true)} />);
}

/** The shell's contract, verbatim from PR-C1's `acts/types.ts`. */
type Phase = "finale_awards";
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
}
const asContract: ContractActModule = finaleModule;

describe("finaleModule", () => {
  it("registers the finale with a title, both views, and the phone focus", () => {
    expect(asContract.phase).toBe("finale_awards");
    expect(finaleModule.title).toBe("2026 Wrapped Awards");
    expect(finaleModule.TvStage).toBe(FinaleTvStage);
    expect(finaleModule.PlayView).toBe(FinalePlayView);
    expect(finalePlayFocus()).toBe(true);
  });
});

describe("finale movement on /play (D-26)", () => {
  it("keeps the live controller (move / jump / emote) during finale_awards, keepsake above it", () => {
    const show = finale();
    const handoff = phoneHandoff(show, "nana", null, null);
    // The registry contract still hands the finale its play view…
    expect(handoff).toEqual({ mode: "answer", changing: false });
    // …but /play renders it on the live controller, so chibis can still walk to the podium.
    expect(playScreen(show, handoff)).toBe("live");
  });

  it("still gives a real open round the full-screen answer view", () => {
    const quiz = { phase: "act1_receipts", step: "prompt" } as unknown as ActShow;
    expect(playScreen(quiz, { mode: "answer", changing: false })).toBe("act");
    expect(playScreen(quiz, { mode: "chaos", reason: "locked", canChange: true })).toBe("live");
    expect(playScreen(null, null)).toBe("live");
  });
});

describe("finale rules", () => {
  it("splits the champion from the superlatives and drops empty boards", () => {
    expect(championAward(AWARDS)?.id).toBe("champion");
    expect(superlatives(AWARDS).map((a) => a.id)).toEqual(["receipts_detective", "toot_monarch"]);
    expect(championAward([])).toBeUndefined();
  });

  it("treats a champion board with no winners as no champion", () => {
    const blank: Award = { id: "champion", title: "Overall Champion", blurb: "Most points.", winners: [] };
    expect(championAward([blank])).toBeUndefined();
    expect(superlatives([blank])).toEqual([]);
  });

  it("orders a 2-1-3 podium from the top three", () => {
    expect(podiumSlots(AWARDS[0]!.winners).map((s) => [s.winner.name, s.step])).toEqual([
      ["Grandpa Bob", 2],
      ["Nana", 1],
      ["Cousin Cy", 3],
    ]);
    expect(podiumSlots([{ name: "Solo", value: 1, place: 1 }]).map((s) => s.step)).toEqual([1]);
    expect(podiumSlots([])).toEqual([]);
  });

  it("ranks winners by place, keeps ties, caps at three", () => {
    expect(rankedWinners(AWARDS[0]!.winners).map((w) => w.place)).toEqual([1, 2, 3]);
    expect(rankedWinners(AWARDS[2]!.winners).map((w) => w.name)).toEqual(["Grandpa Bob", "Nana", "Uncle Chat"]);
  });

  it("keeps every tied winner: a 4-way tie for 1st shows all four names on one gold line", () => {
    const winners = [
      { seatId: "nana", name: "Nana", value: 9, place: 1 },
      { seatId: "bob", name: "Grandpa Bob", value: 9, place: 1 },
      { seatId: "cy", name: "Cousin Cy", value: 9, place: 1 },
      { seatId: "dee", name: "Aunt Dee", value: 9, place: 1 },
      { name: "Uncle Chat", value: 2, place: 5 },
    ];
    expect(placeRows(winners)).toEqual([{ place: 1, value: 9, winners: winners.slice(0, 4) }]);
    expect(placeRows(AWARDS[0]!.winners).map((r) => [r.place, r.winners.map((w) => w.name)])).toEqual([
      [1, ["Nana"]],
      [2, ["Grandpa Bob"]],
      [3, ["Cousin Cy"]],
    ]);

    const html = tv(finale({ awards: [{ id: "fastest_finger", title: "Fastest Finger", blurb: "First to lock in.", winners }] }));
    expect(html).toMatch(/data-medal="gold" data-tied="true"/);
    expect(html).toContain("Nana, Grandpa Bob, Cousin Cy, Aunt Dee");
    expect(html).not.toContain("Uncle Chat");
  });

  it("caps a 28-way tie at five avatars plus a +N pill and four names (no runaway row)", () => {
    const winners = Array.from({ length: 28 }, (_, i) => ({ seatId: `p${i}`, name: `Player ${i + 1}`, value: 7, place: 1 }));
    expect(capTie(winners, TIE_AVATARS)).toEqual({ shown: winners.slice(0, TIE_AVATARS), extra: 28 - TIE_AVATARS });
    expect(capTie(winners.slice(0, 3), TIE_AVATARS)).toEqual({ shown: winners.slice(0, 3), extra: 0 });
    expect(tieNames(winners.map((w) => w.name))).toBe("Player 1, Player 2, Player 3, Player 4 +24 more");

    const html = tv(finale({ awards: [{ id: "fastest_finger", title: "Fastest Finger", blurb: "First to lock in.", winners }] }));
    expect(html).toContain('data-extra="23"');
    expect(html).toMatch(/fin-avatars-more[^>]*>\+(<!-- -->)?23</);
    expect(html.match(/class="rr-avatar"/g)?.length).toBe(TIE_AVATARS);
    expect(html).toContain("Player 1, Player 2, Player 3, Player 4 +24 more");
    expect(html).not.toContain("Player 28");
  });

  it("pages superlatives six at a time and wraps around", () => {
    expect(AWARDS_PER_PAGE).toBe(6);
    expect([0, 1, 6, 7, 12, 13].map((n) => pageCount(n))).toEqual([1, 1, 1, 2, 2, 3]);
    expect([-1, 0, 1, 2, 5].map((p) => wrapPage(p, 2))).toEqual([1, 0, 1, 0, 1]);
    const nine = Array.from({ length: 9 }, (_, i) => i);
    expect(pageItems(nine, 0)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(pageItems(nine, 1)).toEqual([6, 7, 8]);
    expect(pageItems(nine, 2)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("auto-flips only with motion allowed and more than one page", () => {
    expect(autoAdvances(false, 2)).toBe(true);
    expect(autoAdvances(true, 2)).toBe(false);
    expect(autoAdvances(false, 1)).toBe(false);
  });

  it("follows prefers-reduced-motion live, including a mid-finale toggle", () => {
    const listeners = new Set<() => void>();
    const query = {
      matches: false,
      addEventListener: (_: "change", fn: () => void) => void listeners.add(fn),
      removeEventListener: (_: "change", fn: () => void) => void listeners.delete(fn),
    };
    const asked: string[] = [];
    const store = reducedMotionStore((q) => (asked.push(q), query as unknown as MediaQueryList));
    expect(asked).toEqual(["(prefers-reduced-motion: reduce)"]);
    let changes = 0;
    const stop = store.subscribe(() => changes++);
    expect(store.getSnapshot()).toBe(false);
    query.matches = true;
    for (const fn of listeners) fn();
    expect(changes).toBe(1);
    expect(store.getSnapshot()).toBe(true);
    expect(autoAdvances(store.getSnapshot(), 2)).toBe(false);
    stop();
    expect(listeners.size).toBe(0);
    expect(reducedMotionStore(undefined).getSnapshot()).toBe(false);
  });

  it("names medals and ordinals", () => {
    expect([1, 2, 3, 4].map(medalFor)).toEqual(["gold", "silver", "bronze", undefined]);
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd"]);
  });

  it("ranks final scores with shared ties", () => {
    expect(finalRank({ a: 10, b: 10, c: 5 }, "c")).toEqual({ rank: 3, of: 3 });
    expect(finalRank({ a: 10, b: 10, c: 5 }, "b")).toEqual({ rank: 1, of: 3 });
    expect(finalRank({ a: 10 }, "z")).toBeUndefined();
  });

  it("picks the personal award, else the best placed board, else the Family Legend fallback", () => {
    const personal = finale().personalAwards;
    expect(keepsakeFor("nana", personal, AWARDS)).toEqual({ kind: "personal", award: personal.nana });
    expect(keepsakeFor("cy", personal, AWARDS)).toEqual({
      kind: "personal",
      award: { awardId: "receipts_detective", title: "Receipts Detective", blurb: "Spotted who sent it." },
    });
    expect(keepsakeFor("ghost", personal, AWARDS)).toMatchObject({ kind: "fallback", title: "2026 Family Legend" });
    expect(keepsakeFor("nana", {}, [])).toMatchObject({ kind: "fallback" });
  });
});

describe("FinaleTvStage", () => {
  it("shows the gold champion trophy card and the podium", () => {
    const html = tv(finale());
    expect(html).toContain('data-testid="finale-champion"');
    expect(html).toMatch(/data-testid="finale-champion-name"[^>]*>Nana</);
    expect(html).toContain("1,250 pts");
    expect(html.match(/class="fin-step"/g)).toHaveLength(3);
    expect(html).toMatch(/data-step="1".*Nana/);
  });

  it("lists superlatives with gold/silver/bronze place pills and skips empty boards", () => {
    const html = tv(finale());
    expect(html).toContain('data-award="receipts_detective"');
    expect(html).toContain('data-award="toot_monarch"');
    expect(html).not.toContain('data-award="night_owl"');
    // Receipts' gold, plus Toot Monarch's Bob & Nana tie sharing one gold line.
    expect(html.match(/data-medal="gold"/g)).toHaveLength(2);
    expect(html).toContain("Grandpa Bob, Nana");
    expect(html).toContain('data-medal="bronze"');
    expect(html).toContain("Uncle Chat");
  });

  it("degrades gracefully with only superlatives, or nothing at all", () => {
    const noChamp = tv(finale({ awards: AWARDS.slice(1) }));
    expect(noChamp).not.toContain("finale-champion");
    expect(noChamp).toContain("finale-awards");
    const none = tv(finale({ awards: [] }));
    expect(none).toContain('data-testid="finale-empty"');
    expect(none).not.toContain("finale-awards");
  });

  it("a champion board with no winners renders no podium, and nothing else means the empty card", () => {
    const blank: Award = { id: "champion", title: "Overall Champion", blurb: "Most points.", winners: [] };
    const onlyBlank = tv(finale({ awards: [blank] }));
    expect(onlyBlank).toContain('data-testid="finale-empty"');
    expect(onlyBlank).not.toContain("finale-champion");
    const withRest = tv(finale({ awards: [blank, ...AWARDS.slice(1)] }));
    expect(withRest).not.toContain("finale-champion");
    expect(withRest).toContain("2 trophies");
  });

  it("splits many superlatives into crisp 3x2 pages with a Page 1 / 2 badge and pager controls (no fade mask)", () => {
    const ids = ["receipts_detective", "fastest_finger", "hive_mind", "hot_seat_magnet", "button_masher", "toot_monarch", "crown_keeper", "chatterbox", "night_owl"] as const;
    const many: Award[] = [
      AWARDS[0]!,
      ...ids.map((id, i) => ({ id, title: `Award ${i + 1}`, blurb: "Blurb.", winners: [{ seatId: "nana", name: "Nana", value: i + 1, place: 1 }] })),
    ];
    const html = tv(finale({ awards: many }));
    const badge = html.match(/data-testid="finale-page-badge">(.*?)<\/span>/)?.[1]?.replace(/<!-- -->/g, "");
    expect(badge).toBe("Page 1 / 2");
    expect(html.match(/class="fin-award"/g)).toHaveLength(6);
    expect(html).toContain('data-award="hot_seat_magnet"');
    expect(html).not.toContain('data-award="crown_keeper"');
    for (const id of ["finale-page-prev", "finale-page-next", "finale-page-dot-1", "finale-page-dot-2"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toMatch(/data-testid="finale-page-dot-1"[^>]*aria-current="page"/);
    expect(html).not.toContain("data-overflow");
    // Six or fewer fit one page: no pager at all.
    expect(tv(finale())).not.toContain("finale-page-badge");
  });
});

describe("FinalePlayView", () => {
  it("shows this seat's badge with score, rank and an Applause button", () => {
    const html = play(finale(), "nana");
    expect(html).toMatch(/data-testid="finale-badge"[^>]*data-kind="personal"[^>]*data-award="toot_monarch"/);
    expect(html).toMatch(/data-testid="finale-badge-title"[^>]*>Toot Monarch</);
    expect(html).toContain("Most toots on the island.");
    expect(html).toMatch(/data-testid="finale-badge-score".*1,250.*1st of 4/);
    expect(html).toMatch(/data-testid="finale-applause"[^>]*data-size="xl"/);
    expect(html).toContain("Applause!");
  });

  it("falls back to a placed board, then to the Family Legend badge", () => {
    expect(play(finale(), "cy")).toContain("Receipts Detective");
    const ghost = play(finale({ scores: {} }), "ghost");
    expect(ghost).toContain('data-kind="fallback"');
    expect(ghost).toContain("2026 Family Legend");
    expect(ghost).not.toContain("finale-badge-score");
  });

  it("Simple Mode flags the giant layout", () => {
    expect(play(finale(), "nana", true)).toMatch(/class="fin fin-play"[^>]*data-simple="true"/);
  });

  it("sends applause as a show reaction and counts +1 only when the socket took it", () => {
    expect(APPLAUSE).toEqual({ type: "show-react", reaction: "applause" });
    const sent: ShowRoomClientMessage[] = [];
    expect(clap((m) => (sent.push(m), true), 2)).toEqual({ claps: 3, dropped: false });
    expect(sent).toEqual([APPLAUSE]);
  });

  it("an applause dropped while reconnecting keeps the count and asks for a retry", () => {
    expect(clap(() => false, 2)).toEqual({ claps: 2, dropped: true });
  });

  it("a dropped clap on the live /play controller stays inside the Applause button (no extra row below the fold)", () => {
    const html = renderToStaticMarkup(<FinaleApplause claps={2} dropped onClap={() => {}} />);
    // The retry copy rides inside the button...
    expect(html).toMatch(/<button[^>]*data-testid="finale-applause"[^>]*data-dropped="true"[\s\S]*finale-applause-retry[\s\S]*Tap again![\s\S]*<\/button>/);
    // ...and the status line stays for screen readers.
    expect(html).toContain('role="status" data-testid="finale-retry"');
    expect(renderToStaticMarkup(<FinaleApplause claps={0} dropped={false} onClap={() => {}} />)).not.toMatch(/finale-retry|finale-applause-retry/);
    // In the /play layout the status line takes no layout space (no grid row) and the in-button copy shows.
    const css = readFileSync(new URL("./finale.css", import.meta.url), "utf8");
    const live = /\.rr-play-live \.fin-retry \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(live).toMatch(/position:\s*absolute/);
    expect(live).toMatch(/height:\s*1px/);
    expect(live).not.toMatch(/grid-column/);
    expect(css).toMatch(/\.fin-applause-retry \{\s*display:\s*none;/);
    expect(css).toMatch(/\.rr-play-live \.fin-applause-retry \{\s*display:\s*block;/);
  });
});
