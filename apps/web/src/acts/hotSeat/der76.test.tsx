/**
 * DER-76: Read the Room / Spot the Minority (WYR built from the pre-game survey) and the Family Feud board, on the
 * TV, the phone and in the model helpers both read.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowRoomClientMessage } from "@rewind-rumble/protocol";
import { FeudBuzzer, HotSeatPlayView, revealLine } from "./HotSeatPlayView";
import { HotSeatTvStage } from "./HotSeatTvStage";
import {
  FEUD_PROMPT,
  FIT_CASES,
  MOST_LIKELY_PROMPT,
  READ_ROOM_PROMPT,
  SPOT_PROMPT,
  WYR_PROMPT,
  feudRevealShow,
  feudView,
  feudVoteShow,
  makeSnapshot,
  readRoomReveal,
  readRoomRevealShow,
  spotRevealShow,
  voteShow,
} from "./hotSeat.fixtures";
import {
  feudBanner,
  feudBuzzMessage,
  feudCue,
  feudPhoneStatus,
  feudSfx,
  feudTeamOf,
  isNomineeVote,
  isReadRoomKind,
  isTwoSided,
  memberIndex,
  picksMember,
  splitCallers,
  splitMajority,
} from "./model";
import { roomyVoteScale } from "./roomyFit";
import type { HotSeatOpenShow, HotSeatRevealShow, HotSeatShow } from "./types";

const members = memberIndex(makeSnapshot(voteShow(WYR_PROMPT)));

const tv = (show: HotSeatShow) => renderToStaticMarkup(<HotSeatTvStage show={show} snapshot={makeSnapshot(show)} membersById={{}} reactions={[]} />);

const play = (show: HotSeatShow, seatId: string) =>
  renderToStaticMarkup(<HotSeatPlayView show={show} snapshot={makeSnapshot(show)} seatId={seatId} simpleMode={false} acceptedRoundId={null} sendShow={() => {}} />);

/** The buzzer's own `<button>` in the rendered (not mounted) buzzer card, so its handler can fire without a DOM. */
function buzzerOf(node: ReactNode): ReactElement<{ onClick: () => void; disabled: boolean }> {
  let found: ReactElement<{ onClick: () => void; disabled: boolean }> | null = null;
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement<{ children?: ReactNode; "data-testid"?: string }>(n)) return;
    if (n.type === "button" && n.props["data-testid"] === "hotseat-buzzer") found = n as never;
    walk(n.props.children);
  };
  walk(node);
  if (!found) throw new Error("no buzzer");
  return found;
}

function buzzer(show: HotSeatShow, seatId: string) {
  const sent: ShowRoomClientMessage[] = [];
  const open = show as HotSeatOpenShow;
  const tree = FeudBuzzer({ show: open, feud: open.feud!, snapshot: makeSnapshot(show), seatId, simpleMode: false, acceptedRoundId: null, sendShow: (m) => void sent.push(m as ShowRoomClientMessage) });
  return { button: buzzerOf(tree), sent };
}

describe("DER-76 kinds", () => {
  it("Read the Room is a two-sided vote; Spot the Minority picks members like Most Likely", () => {
    expect(isReadRoomKind("read_the_room")).toBe(true);
    expect(isReadRoomKind("spot_the_minority")).toBe(true);
    expect(isReadRoomKind("wyr")).toBe(false);
    expect(isTwoSided(READ_ROOM_PROMPT)).toBe(true);
    expect(isTwoSided(WYR_PROMPT)).toBe(true);
    expect(isTwoSided(SPOT_PROMPT)).toBe(false);
    expect(picksMember("spot_the_minority")).toBe(true);
    expect(isNomineeVote("spot_the_minority")).toBe(true);
    expect(isNomineeVote(MOST_LIKELY_PROMPT.kind)).toBe(true);
    expect(isNomineeVote("read_the_room")).toBe(false);
    expect(isNomineeVote("family_feud")).toBe(false);
  });

  it("the roomy TV scale treats Read the Room like WYR and Spot the Minority like Most Likely; a Feud board stays standard", () => {
    expect(roomyVoteScale(READ_ROOM_PROMPT)).toEqual(roomyVoteScale({ ...READ_ROOM_PROMPT, kind: "wyr" }));
    expect(roomyVoteScale(SPOT_PROMPT)).toEqual(roomyVoteScale({ ...SPOT_PROMPT, kind: "most_likely" }));
    expect(roomyVoteScale(FEUD_PROMPT)).toBeNull();
  });
});

describe("DER-76 Read the Room / Spot the Minority reveal", () => {
  it("the majority side, or null on a 50/50 split (both sides pay)", () => {
    expect(splitMajority(asReveal(readRoomRevealShow).revealData)).toBe(0);
    expect(splitMajority(asReveal(readRoomReveal(["m-nana"], ["m-pops", "m-jess"], [])).revealData)).toBe(1);
    expect(splitMajority(asReveal(readRoomReveal(["m-nana", "m-pops"], ["m-jess", "m-tio"], [])).revealData)).toBeNull();
    expect(splitMajority({ ...asReveal(readRoomRevealShow).revealData, surveySplit: undefined })).toBeNull();
    expect(splitCallers({ ...asReveal(readRoomRevealShow).revealData, winnerSeatIds: ["m-jess", "m-nana", "m-jess"] })).toEqual(["m-jess", "m-nana"]);
  });

  it("TV: the exact % split with each side's faces, the majority marked, and who read the room", () => {
    const html = tv(readRoomRevealShow);
    expect(html).toContain('data-testid="hotseat-survey-split"');
    expect(html).toContain('data-side="0" data-count="3" data-percent="60"');
    expect(html).toContain('data-side="1" data-count="2" data-percent="40"');
    expect(html).toMatch(/class="rr-hs-split-side is-majority"[^>]*data-side="0"/);
    expect(html).toContain("60%");
    expect(html).toContain("3 people");
    expect(html).toContain("Read the room");
    expect(html).toContain('data-testid="hotseat-guessers" data-count="2"');
    expect(html).not.toContain('data-tie="true"');
  });

  it("TV: a 50/50 split marks no side and says so", () => {
    const html = tv(readRoomReveal(["m-nana", "m-pops"], ["m-jess", "m-tio"], ["m-nana"]));
    expect(html).toContain('data-tie="true"');
    expect(html).not.toContain("is-majority");
  });

  it("TV: Spot the Minority reveals the secret side and who spotted them", () => {
    const html = tv(spotRevealShow);
    expect(html).toContain('data-kind="spot_the_minority"');
    expect(html).toContain("Spot the Minority!");
    expect(html).toContain('data-count="2" data-percent="40"');
    expect(html).toContain("Spotted them");
  });

  it("phone: the spotter scores, the secret minority is told, everyone else reads the TV", () => {
    const show = asReveal(spotRevealShow);
    expect(revealLine(show, "m-jess")).toBe("You spotted them! +500 points!");
    expect(revealLine(show, "m-derek")).toBe("You were the secret minority! 🤫");
    expect(revealLine(show, "m-pops")).toBe("Results are on the TV!");
    expect(revealLine(asReveal(readRoomRevealShow), "m-nana")).toBe("You read the room! +500 points!");
  });

  it("the 12-player split and the 6-tile Feud board are #111 fit cases (the Feud board draws no score chips)", () => {
    const ids = FIT_CASES.map((c) => c.id);
    expect(ids).toContain("split12");
    expect(ids).toContain("feud6");
    expect(FIT_CASES.find((c) => c.id === "feud6")?.scores).toBe(false);
    expect(FIT_CASES.find((c) => c.id === "split12")?.scores).toBeUndefined();
    const feud6 = FIT_CASES.find((c) => c.id === "feud6")!.show as HotSeatRevealShow;
    expect(feud6.feud?.tiles).toHaveLength(6);
    expect(feud6.feud?.tiles.every((t) => t.revealed && [...(t.label ?? "")].length === 60)).toBe(true);
  });
});

describe("DER-76 Family Feud model", () => {
  const faceoff = feudView();
  const PLAYING = { stage: "playing", controlTeam: "gold", buzzedSeatId: "m-derek" } as const;
  const STEAL = { stage: "steal", controlTeam: "gold", strikes: 3 } as const;
  const playing = feudView(PLAYING, [0]);
  const steal = feudView(STEAL, [0]);

  it("teams by seat, and the buzz message", () => {
    expect(feudTeamOf(faceoff, "m-nana")).toBe("gold");
    expect(feudTeamOf(faceoff, "m-jess")).toBe("coral");
    expect(feudTeamOf(faceoff, "m-ghost")).toBeNull();
    expect(feudBuzzMessage("r1-a3-2")).toEqual({ type: "show-feud-buzz", roundId: "r1-a3-2" });
  });

  it("the TV banner at every stage", () => {
    expect(feudBanner(faceoff, members)).toBe("FACEOFF! First to buzz wins control!");
    expect(feudBanner(playing, members)).toBe("Derek buzzed in! Team Gold has control");
    expect(feudBanner(steal, members)).toBe("STEAL! Team Coral, one guess!");
    expect(feudBanner(feudView({ stage: "resolved", winnerTeam: "coral" }, [0, 1]), members)).toBe("Team Coral banks 62 points!");
    expect(feudBanner(feudView({ stage: "resolved", controlTeam: "gold", stealMissed: true }), members)).toBe("Steal missed! Nobody banks this board");
    expect(feudBanner(feudView({ stage: "resolved" }), members)).toBe("Nobody banked this board");
    // PR #164 round 4: each team keeps the tiles it flipped; the larger share wins the board.
    const split = feudView({ stage: "resolved", winnerTeam: "gold", potByTeam: { gold: 38, coral: 24 } }, [0, 1]);
    expect(feudBanner(split, members)).toBe("Team Gold banks 38 points! Team Coral banks 24.");
    expect(feudPhoneStatus(split, "m-jess", members)).toBe("Your team banks 24! 🎉");
    expect(feudPhoneStatus(split, "m-nana", members)).toBe("Your team banks 38! 🎉");
  });

  it("the phone status line for each team and the author", () => {
    expect(feudPhoneStatus(faceoff, "m-jess", members)).toBe("Buzz in to win control for your team!");
    expect(feudPhoneStatus(feudView({ authorSeatId: "m-jess" }), "m-jess", members)).toBe("Your board is up! Watch the faceoff…");
    expect(feudPhoneStatus(playing, "m-derek", members)).toBe("You buzzed first! Shout your answer!");
    expect(feudPhoneStatus(playing, "m-nana", members)).toBe("Your team has control: name the answers!");
    expect(feudPhoneStatus(playing, "m-jess", members)).toBe("Team Gold has control");
    expect(feudPhoneStatus(steal, "m-jess", members)).toBe("STEAL! Huddle up: one guess for the bank!");
    expect(feudPhoneStatus(steal, "m-nana", members)).toBe("3 strikes! The other team can steal…");
    const won = feudView({ stage: "resolved", winnerTeam: "gold" }, [0]);
    expect(feudPhoneStatus(won, "m-nana", members)).toBe("Your team banks 38! 🎉");
    expect(feudPhoneStatus(won, "m-jess", members)).toBe("Team Gold banks 38");
  });

  it("TV sounds: a buzz, each flip, each strike and a missed steal; a new board or its first snapshot is silent", () => {
    const cue = (view: typeof faceoff, roundId = "a3-2") => feudCue(feudVoteShow(view, { ...FEUD_PROMPT, roundId }) as never);
    expect(feudCue(voteShow(WYR_PROMPT) as never)).toBeNull();
    expect(feudSfx(null, cue(faceoff))).toEqual([]);
    expect(feudSfx(cue(faceoff), cue(feudView({ stage: "playing", buzzedSeatId: "m-derek", controlTeam: "gold" })))).toEqual(["feudBuzz"]);
    expect(feudSfx(cue(playing), cue(feudView({ ...PLAYING, strikes: 1 }, [0, 1])))).toEqual(["feudFlip", "feudStrike"]);
    expect(feudSfx(cue(steal), cue(feudView({ ...STEAL, stage: "resolved", stealMissed: true }, [0])))).toEqual(["feudStrike"]);
    expect(feudSfx(cue(playing), cue(playing))).toEqual([]);
    expect(feudSfx(cue(playing, "a3-2"), cue(feudView(PLAYING, [0, 1, 2]), "a3-7"))).toEqual([]);
  });
});

describe("DER-76 Family Feud TV board", () => {
  it("faceoff: every tile face down with its rank, both teams, an empty bank and no strikes", () => {
    const html = tv(feudVoteShow(feudView()));
    expect(html).toContain('data-kind="family_feud"');
    expect(html).toContain('data-feud-stage="faceoff"');
    expect(html).toContain('data-testid="hotseat-feudboard" data-stage="faceoff" data-strikes="0"');
    expect(html.match(/data-revealed="false"/g)).toHaveLength(5);
    expect(html).not.toContain("store-bought pie");
    expect(html).toContain('data-testid="hotseat-feud-team-gold"');
    expect(html).toContain('data-testid="hotseat-feud-team-coral"');
    expect(html).toContain("FACEOFF! First to buzz wins control!");
    expect(html).not.toContain("hotseat-feud-xflash");
    expect(html).not.toContain("hotseat-feud-author");
    // A board is untimed: no answer pips, no "answered" counter.
    expect(html).not.toContain("hotseat-voters");
  });

  it("playing: flipped tiles show their answer and points, the control team wears the badge", () => {
    const html = tv(feudVoteShow(feudView({ stage: "playing", controlTeam: "gold", buzzedSeatId: "m-derek", strikes: 1 }, [0, 2])));
    expect(html).toContain('data-rank="1" data-revealed="true"');
    expect(html).toContain("A store-bought pie");
    expect(html).toContain("A conspiracy theory");
    expect(html).not.toContain("His own folding chair");
    expect(html).toMatch(/rr-hs-fb-team is-gold has-control/);
    expect(html).toContain(">Control<");
    expect(html).toContain('data-testid="hotseat-feud-xflash">✕<');
    expect(html.match(/class="is-struck"/g)).toHaveLength(1);
  });

  it("steal: three strikes, the other team steals", () => {
    const html = tv(feudVoteShow(feudView({ stage: "steal", controlTeam: "gold", strikes: 3 }, [0])));
    expect(html).toContain('data-stage="steal" data-strikes="3"');
    expect(html).toMatch(/rr-hs-fb-team is-coral is-stealing/);
    expect(html).toContain("STEAL! Team Coral, one guess!");
    expect(html).toContain('data-testid="hotseat-feud-xflash">✕✕✕<');
  });

  it("resolved: the winner's card shows the bank; a pitched board names its locked-out author", () => {
    const show = feudRevealShow(feudView({ stage: "resolved", controlTeam: "gold", winnerTeam: "gold", authorSeatId: "m-ava", authorName: "Ava", teamScores: { gold: 80, coral: 0 } }, [0, 1, 2, 3, 4]), {
      points: { "m-nana": 800, "m-pops": 800, "m-derek": 800 },
    });
    const html = tv(show);
    expect(html).toMatch(/rr-hs-fb-team is-gold is-winner/);
    expect(html).toContain(">+100<");
    expect(html).toContain("Team Gold banks 100 points!");
    expect(html).toContain("Pitched by <b>Ava</b> · their buzzer is locked 🔒");
    expect(html.match(/data-revealed="true"/g)).toHaveLength(5);
  });

  it("PR #164 round 4: a resolved card shows the players its share is paid to, departed earners included", () => {
    // Nana banked it and left; Jess moved to Gold on another board's shuffle since. Coral flipped 24 after a control tap.
    const feud = feudView(
      {
        stage: "resolved",
        winnerTeam: "gold",
        teams: { gold: ["m-pops", "m-jess"], coral: ["m-derek", "m-tio", "m-ava"] },
        potByTeam: { gold: 38, coral: 24 },
        earners: { gold: ["m-gone", "m-pops", "m-derek"], coral: ["m-tio"] },
      },
      [0, 1],
    );
    const html = tv(
      feudRevealShow(feud, {
        points: { "m-gone": 380, "m-pops": 380, "m-derek": 380, "m-tio": 240 },
        departedSeats: { "m-gone": { name: "Cousin Gone", avatar: { bodyColor: "sky", hat: "crown", selfieUrl: null } } },
      }),
    );
    const card = (team: string) => html.split(`data-testid="hotseat-feud-team-${team}"`)[1]!.split("</section>")[0]!;
    expect(card("gold")).toContain('data-pickers="m-gone m-pops m-derek"');
    expect(card("gold")).not.toContain('data-seat="m-jess"');
    expect(card("gold")).toContain(">+38<");
    expect(card("coral")).toContain('data-pickers="m-tio"');
    expect(card("coral")).toContain(">+24<");
    expect(html).toMatch(/rr-hs-fb-team is-gold is-winner/);
    expect(html).not.toMatch(/rr-hs-fb-team is-coral[^"]*is-winner/);
    expect(html).toContain("Team Gold banks 38 points! Team Coral banks 24.");
  });
});

describe("DER-76 Family Feud phone", () => {
  it("faceoff: the team pill, a live BUZZ! that sends the buzz", () => {
    const show = feudVoteShow(feudView());
    const html = play(show, "m-jess");
    expect(html).toContain('data-testid="hotseat-feud-play" data-stage="faceoff" data-team="coral"');
    expect(html).toContain("Team Coral");
    expect(html).toContain(">BUZZ!<");
    expect(html).not.toContain("Your answer");
    const { button, sent } = buzzer(show, "m-jess");
    expect(button.props.disabled).toBe(false);
    button.props.onClick();
    expect(sent).toEqual([{ type: "show-feud-buzz", roundId: FEUD_PROMPT.roundId }]);
  });

  it("the author's buzzer is grayed with the lock note, and pressing it sends nothing", () => {
    const show = feudVoteShow(feudView({ authorSeatId: "m-jess", authorName: "Jess" }));
    const html = play(show, "m-jess");
    expect(html).toContain('data-author="true"');
    expect(html).toContain("You wrote this one — sit back &amp; watch 👀");
    expect(html).toContain("Buzzer locked: you wrote this board");
    const { button, sent } = buzzer(show, "m-jess");
    expect(button.props.disabled).toBe(true);
    button.props.onClick();
    expect(sent).toEqual([]);
  });

  it("after the faceoff the buzzer locks: FIRST! for the seat that buzzed, ⏳ for everyone else", () => {
    const show = feudVoteShow(feudView({ stage: "playing", controlTeam: "gold", buzzedSeatId: "m-derek" }));
    expect(play(show, "m-derek")).toContain(">FIRST!<");
    expect(play(show, "m-jess")).toContain(">⏳<");
    expect(buzzer(show, "m-jess").button.props.disabled).toBe(true);
    expect(play(show, "m-jess")).toContain("Gold 0");
  });

  it("reveal: the winning team's line carries their points; the rest read the note", () => {
    const show = asReveal(feudRevealShow(feudView({ stage: "resolved", winnerTeam: "gold" }, [0]), { points: { "m-nana": 380 }, note: "Team Gold banks 38!" }));
    expect(revealLine(show, "m-nana")).toBe("Your team banked it! +380 points!");
    expect(revealLine(show, "m-jess")).toBe("Team Gold banks 38!");
    expect(revealLine({ ...show, revealData: { ...show.revealData, alreadyScored: true, points: {} } }, "m-nana")).toBe("Replay: points already counted.");
  });
});

function asReveal(s: HotSeatShow): HotSeatRevealShow {
  return s as HotSeatRevealShow;
}
