import { describe, expect, it } from "vitest";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Award, LobbyPlayer, LobbySnapshot, ShowReaction, ShowRoomClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { finaleModule, FinalePlayView, FinaleTvStage } from "./index";
import { APPLAUSE, championAward, finalePlayFocus, finalRank, keepsakeFor, medalFor, ordinal, podiumSlots, rankedWinners, superlatives } from "./model";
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
    joinUrl: "http://10.0.0.2:3001/play",
    players: PLAYERS,
    rosterChoices: [],
    showState: show,
  };
}

const tv = (show: FinaleShow) => renderToStaticMarkup(<FinaleTvStage show={show} snapshot={snapshot(show)} membersById={{}} reactions={[]} />);

function play(show: FinaleShow, seatId: string, simpleMode = false, sent: ShowRoomClientMessage[] = []) {
  return renderToStaticMarkup(<FinalePlayView show={show} snapshot={snapshot(show)} seatId={seatId} simpleMode={simpleMode} acceptedRoundId={null} sendShow={(m) => sent.push(m)} />);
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
  sendShow: (msg: ShowRoomClientMessage) => void;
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

describe("finale rules", () => {
  it("splits the champion from the superlatives and drops empty boards", () => {
    expect(championAward(AWARDS)?.id).toBe("champion");
    expect(superlatives(AWARDS).map((a) => a.id)).toEqual(["receipts_detective", "toot_monarch"]);
    expect(championAward([])).toBeUndefined();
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
    expect(html.match(/data-medal="gold"/g)).toHaveLength(3);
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

  it("sends applause as a show reaction", () => {
    expect(APPLAUSE).toEqual({ type: "show-react", reaction: "applause" });
  });
});
