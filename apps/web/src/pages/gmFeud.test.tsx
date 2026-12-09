/** DER-76: the GM Remote's game-show host panel for a Family Feud board. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FeudBoardView, HostCues, ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { FEUD_ANSWERS, feudRevealShow, feudView, feudVoteShow, makeSnapshot, SPOT_PROMPT, voteShow, WYR_PROMPT } from "../acts/hotSeat/hotSeat.fixtures";
import { FEUD_SHUFFLE_HINT, FeudHostPanel, feudHostButtons, feudHostLine, feudOf, liveAnswerGroups, paceButtons } from "./GmRemote";

const asShow = (s: unknown) => s as ShowStateSnapshot;
const byId = (show: ShowStateSnapshot, feud: FeudBoardView) => Object.fromEntries(feudHostButtons(show, feud).map((b) => [b.id, b]));
const nameOf = (id: string) => ({ "m-derek": "Derek" })[id] ?? "Someone";

describe("DER-76 GM host panel", () => {
  it("only a Family Feud board has one; REVEAL reads END BOARD there", () => {
    const board = asShow(feudVoteShow(feudView()));
    expect(feudOf(board)?.stage).toBe("faceoff");
    expect(feudOf(asShow(voteShow(WYR_PROMPT)))).toBeNull();
    expect(paceButtons(board)[0]).toMatchObject({ id: "reveal", label: "🏁 END BOARD", msg: { type: "show-reveal", expectVersion: 7 } });
    expect(paceButtons(asShow(voteShow(WYR_PROMPT)))[0].label).toBe("🎉 REVEAL");
  });

  it("faceoff: pick a team by hand or wait for a buzz; no strikes yet", () => {
    const feud = feudView();
    const b = byId(asShow(feudVoteShow(feud)), feud);
    expect(b.strike.disabled).toBe(true);
    expect(b["control-gold"]).toMatchObject({ disabled: false, msg: { type: "show-feud-set-control", team: "gold", expectVersion: 7 } });
    expect(b.reopen.disabled).toBe(true);
    expect(b["reveal-all"].disabled).toBe(true);
    expect(b.shuffle).toMatchObject({ disabled: false, msg: { type: "show-feud-shuffle-teams", expectVersion: 7 } });
    expect(feudHostLine(feud, nameOf)).toMatch(/^Faceoff!/);
  });

  it("playing: STRIKE counts up, the control team's switch is off, the buzzer can re-open", () => {
    const feud = feudView({ stage: "playing", controlTeam: "gold", buzzedSeatId: "m-derek", strikes: 2 }, [0]);
    const b = byId(asShow(feudVoteShow(feud)), feud);
    expect(b.strike).toMatchObject({ label: "✕ STRIKE (2/3)", disabled: false, msg: { type: "show-feud-strike", expectVersion: 7 } });
    expect(b["control-gold"]).toMatchObject({ label: "▶ Gold control", disabled: true });
    expect(b["control-coral"].disabled).toBe(false);
    expect(b.reopen.disabled).toBe(false);
    expect(feudHostLine(feud, nameOf)).toBe("Derek buzzed. Team Gold is guessing: tap the tile they name, or STRIKE.");
  });

  it("steal: the strike becomes STEAL MISSED and control is locked", () => {
    const feud = feudView({ stage: "steal", controlTeam: "gold", strikes: 3 });
    const b = byId(asShow(feudVoteShow(feud)), feud);
    expect(b.strike.label).toBe("✕ STEAL MISSED");
    expect(b["control-coral"].disabled).toBe(true);
    expect(feudHostLine(feud, nameOf)).toMatch(/^Steal! Team Coral gets one guess/);
  });

  it("resolved: only Reveal Remaining (while tiles hide)", () => {
    const feud = feudView({ stage: "resolved", winnerTeam: "gold" }, [0]);
    const b = byId(asShow(feudRevealShow(feud)), feud);
    expect(b["reveal-all"]).toMatchObject({ disabled: false, msg: { type: "show-feud-reveal-all", expectVersion: 7 } });
    expect([b.strike, b["control-gold"], b["control-coral"], b.reopen, b.shuffle].every((x) => x.disabled)).toBe(true);
    const all = feudView({ stage: "resolved", winnerTeam: "gold" }, [0, 1, 2, 3, 4]);
    expect(byId(asShow(feudRevealShow(all)), all)["reveal-all"].disabled).toBe(true);
    expect(feudHostLine(feud, nameOf)).toBe("Team Gold banks 38! Reveal the rest, then NEXT.");
    // PR #164 round 4: a pot split by a control tap names each team's own share.
    const split = feudView({ stage: "resolved", winnerTeam: "gold", potByTeam: { gold: 38, coral: 24 } }, [0, 1]);
    expect(feudHostLine(split, nameOf)).toBe("Team Gold banks 38! Team Coral banks 24. Reveal the rest, then NEXT.");
  });

  it("the host sees every answer as a flip button; flipped tiles and the faceoff can't flip", () => {
    const sent: ShowGmClientMessage[] = [];
    const answers = FEUD_ANSWERS.slice(0, 3);
    const cues = { feudBoard: { answers, flipped: [0] } } as unknown as HostCues;
    const feud = feudView({ stage: "playing", controlTeam: "gold" }, [0], answers);
    const show = asShow(feudVoteShow(feud));
    const html = renderToStaticMarkup(<FeudHostPanel show={show} feud={feud} cues={cues} room={makeSnapshot(show as never)} sendShow={(m) => (sent.push(m), true)} />);
    expect(html).toContain('data-testid="gm-feud" data-stage="playing"');
    expect(html.match(/data-tile="/g)).toHaveLength(3);
    expect(html).toContain("Flip #2: His own folding chair (24)");
    expect(html).toMatch(/is-flipped" data-tile="0" disabled=""/);
    expect(html).not.toMatch(/data-tile="1" disabled=""/);
    expect(html).toContain('data-feud-action="strike"');
    const faceoff = feudView({}, [], answers);
    expect(renderToStaticMarkup(<FeudHostPanel show={show} feud={faceoff} cues={cues} room={makeSnapshot(show as never)} sendShow={() => true} />)).toMatch(/data-tile="1" disabled=""/);
    expect(renderToStaticMarkup(<FeudHostPanel show={show} feud={feud} cues={null} room={makeSnapshot(show as never)} sendShow={() => true} />)).toContain("Syncing the answer key…");
  });
});

describe("PR #156 Codex P2: Shuffle Teams is a Face-off control", () => {
  it("is on at the Face-off and off (with a hint) once a team plays, steals or the board resolves", () => {
    const faceoff = feudView();
    expect(byId(asShow(feudVoteShow(faceoff)), faceoff).shuffle).toMatchObject({ disabled: false, hint: undefined });
    for (const feud of [
      feudView({ stage: "playing", controlTeam: "gold", buzzedSeatId: "m-derek" }, [0]),
      feudView({ stage: "steal", controlTeam: "gold", strikes: 3 }, [0]),
      feudView({ stage: "resolved", winnerTeam: "gold" }, [0]),
    ]) {
      const show = asShow(feud.stage === "resolved" ? feudRevealShow(feud) : feudVoteShow(feud));
      expect(byId(show, feud).shuffle, feud.stage).toMatchObject({ disabled: true, hint: FEUD_SHUFFLE_HINT });
    }
    expect(FEUD_SHUFFLE_HINT).toBe("Available during Face-off");
  });

  it("stays off at a re-opened Face-off that already banked points", () => {
    const reopened = feudView({ stage: "faceoff" }, [0]);
    expect(reopened.roundBank).toBeGreaterThan(0);
    expect(byId(asShow(feudVoteShow(reopened)), reopened).shuffle).toMatchObject({ disabled: true, hint: FEUD_SHUFFLE_HINT });
  });

  it("the panel greys the button out with its tooltip and says why", () => {
    const answers = FEUD_ANSWERS.slice(0, 3);
    const cues = { feudBoard: { answers, flipped: [0] } } as unknown as HostCues;
    const playing = feudView({ stage: "playing", controlTeam: "gold" }, [0], answers);
    const show = asShow(feudVoteShow(playing));
    const html = renderToStaticMarkup(<FeudHostPanel show={show} feud={playing} cues={cues} room={makeSnapshot(show as never)} sendShow={() => true} />);
    const button = html.match(/<button[^>]*data-feud-action="shuffle"[^>]*>/)?.[0] ?? "";
    expect(button).toContain('disabled=""');
    expect(button).toContain(`title="${FEUD_SHUFFLE_HINT}"`);
    expect(html).toContain("Shuffle teams: available during face-off.");
    const faceoff = feudView({}, [], answers);
    const open = renderToStaticMarkup(<FeudHostPanel show={show} feud={faceoff} cues={cues} room={makeSnapshot(show as never)} sendShow={() => true} />);
    const openButton = open.match(/<button[^>]*data-feud-action="shuffle"[^>]*>/)?.[0] ?? "";
    expect(openButton).not.toContain("disabled");
    expect(openButton).not.toContain("title=");
  });
});

describe("PR #156 Codex P2: the GM sees every minority pick as correct", () => {
  it("two secret minority pickers: both live groups are flagged correct, a decoy is not", () => {
    const show = asShow(voteShow(SPOT_PROMPT));
    const room = makeSnapshot(show as never);
    const [p0, p1, p2] = room.players;
    const cues = {
      correctChoiceId: "c0",
      correctChoiceIds: ["c0", "c2"],
      liveAnswers: [
        { seatId: p0!.memberId, answer: { kind: "choice", choiceId: "c0" } },
        { seatId: p1!.memberId, answer: { kind: "choice", choiceId: "c2" } },
        { seatId: p2!.memberId, answer: { kind: "choice", choiceId: "c1" } },
      ],
    } as unknown as HostCues;
    const byKey = Object.fromEntries(liveAnswerGroups(show, cues, room).map((g) => [g.key, g.correct]));
    expect(byKey).toEqual({ "c:c0": true, "c:c2": true, "c:c1": false });
  });

  it("an older server with only correctChoiceId still flags its one answer", () => {
    const show = asShow(voteShow(SPOT_PROMPT));
    const room = makeSnapshot(show as never);
    const cues = {
      correctChoiceId: "c2",
      liveAnswers: [
        { seatId: room.players[0]!.memberId, answer: { kind: "choice", choiceId: "c2" } },
        { seatId: room.players[1]!.memberId, answer: { kind: "choice", choiceId: "c0" } },
      ],
    } as unknown as HostCues;
    const byKey = Object.fromEntries(liveAnswerGroups(show, cues, room).map((g) => [g.key, g.correct]));
    expect(byKey).toEqual({ "c:c2": true, "c:c0": false });
  });
});
