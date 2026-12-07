/** DER-76: the GM Remote's game-show host panel for a Family Feud board. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FeudBoardView, HostCues, ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { FEUD_ANSWERS, feudRevealShow, feudView, feudVoteShow, makeSnapshot, voteShow, WYR_PROMPT } from "../acts/hotSeat/hotSeat.fixtures";
import { FeudHostPanel, feudHostButtons, feudHostLine, feudOf, paceButtons } from "./GmRemote";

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

  it("resolved: only Reveal Remaining (while tiles hide) and the shuffle", () => {
    const feud = feudView({ stage: "resolved", winnerTeam: "gold" }, [0]);
    const b = byId(asShow(feudRevealShow(feud)), feud);
    expect(b["reveal-all"]).toMatchObject({ disabled: false, msg: { type: "show-feud-reveal-all", expectVersion: 7 } });
    expect([b.strike, b["control-gold"], b["control-coral"], b.reopen].every((x) => x.disabled)).toBe(true);
    const all = feudView({ stage: "resolved", winnerTeam: "gold" }, [0, 1, 2, 3, 4]);
    expect(byId(asShow(feudRevealShow(all)), all)["reveal-all"].disabled).toBe(true);
    expect(feudHostLine(feud, nameOf)).toBe("Team Gold banks 38! Reveal the rest, then NEXT.");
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
