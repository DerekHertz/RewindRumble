import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { feudView, feudVoteShow, introShow, jeopardyView, makeSnapshot, voteShow, WYR_PROMPT } from "../acts/hotSeat/hotSeat.fixtures";
import { isHostCommand } from "../lib/hostPair";
import { backMessage, feudFlipButtons, HostBarView, hostPaceButtons, jumpChips, PairCard } from "./HostBar";
import { HostPairView } from "../components/gm/HostPairPanel";

const vote = voteShow(WYR_PROMPT) as ShowStateSnapshot;
const lobby = { ...introShow, phase: "lobby", step: "lobby" } as unknown as ShowStateSnapshot;
const feudShow = feudVoteShow(feudView({ stage: "playing", controlTeam: "gold", strikes: 1 }, [0])) as ShowStateSnapshot;
const jeopardyShow = { ...voteShow(WYR_PROMPT, []), jeopardy: jeopardyView() } as unknown as ShowStateSnapshot;
const noop = () => true;

function bar(show: ShowStateSnapshot, open = true) {
  return renderToStaticMarkup(<HostBarView show={show} room={makeSnapshot(show as never)} online send={noop} open={open} onToggle={() => {}} />);
}

describe("DER-84 host bar", () => {
  it("Back re-opens the previous round of Acts 1–3, never on round 1 or an intro", () => {
    expect(backMessage(vote)).toEqual({ type: "show-jump-round", roundIndex: 1, expectVersion: vote.version });
    expect(backMessage(introShow as ShowStateSnapshot)).toBeNull();
    expect(backMessage({ ...vote, roundIndex: 0 } as ShowStateSnapshot)).toBeNull();
    expect(backMessage(lobby)).toBeNull();
  });

  it("jump chips are numbered only (round kinds and titles stay with the laptop's cues)", () => {
    const chips = jumpChips(vote);
    expect(chips.map((c) => c.label)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]);
    expect(chips.filter((c) => c.current).map((c) => c.index)).toEqual([2]);
    expect(chips.every((c) => isHostCommand(c.msg))).toBe(true);
    expect(jumpChips(lobby)).toEqual([]);
  });

  it("flips Feud tiles by number: the hidden answers never appear on the phone", () => {
    const tiles = feudFlipButtons(feudShow);
    expect(tiles.map((t) => t.label)).toEqual(tiles.map((_, i) => (i === 0 ? "✓1" : `#${i + 1}`)));
    expect(tiles[0].disabled).toBe(true);
    expect(tiles[1].msg).toEqual({ type: "show-feud-reveal", tile: 1, expectVersion: feudShow.version });
    const html = bar(feudShow);
    expect(html).toContain('data-testid="host-feud"');
    // Shuffle teams is a laptop-only command; it is not offered here.
    expect(html).not.toContain('data-feud-action="shuffle"');
    expect(html).toContain('data-feud-action="strike"');
  });

  it("every button the bar can press is on the server's host whitelist", () => {
    const sent: ShowGmClientMessage[] = [];
    for (const show of [lobby, introShow as ShowStateSnapshot, vote, feudShow, jeopardyShow]) {
      for (const b of hostPaceButtons(show)) sent.push(b.msg);
      for (const c of jumpChips(show)) sent.push(c.msg);
      for (const t of feudFlipButtons(show)) sent.push(t.msg);
    }
    expect(sent.length).toBeGreaterThan(10);
    expect(sent.filter((m) => !isHostCommand(m))).toEqual([]);
  });

  it("folded: back, the pacing button, skip and the toggle in one thumb row", () => {
    const html = bar(vote, false);
    for (const id of ["host-back", "host-pace", "host-skip", "host-bar-toggle"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).not.toContain('data-testid="host-bar-panel"');
    expect(html).toContain("REVEAL");
  });

  it("open: states the fairness rule, offers Jeopardy squares by value, and shows no answer", () => {
    const html = bar(jeopardyShow);
    expect(html).toContain('data-testid="host-fairness"');
    expect(html).toContain("never gets answer keys");
    expect(html).toContain('data-testid="host-jeopardy-square"');
    expect(html).not.toContain("Answer (only you see this)");
  });

  it("the pairing card asks for the laptop's code; /gm shows the code, its QR, who is paired, and Revoke", () => {
    const card = renderToStaticMarkup(<PairCard busy={false} error={null} onPair={() => {}} onCancel={() => {}} />);
    expect(card).toContain('data-testid="host-pair-code"');
    const gm = renderToStaticMarkup(
      <HostPairView
        status={{ pendingMs: 90_000, paired: { label: "iPhone", address: "192.168.1.50", pairedAt: "2026-12-24T18:00:00Z", online: 1 } }}
        code={{ code: "7K3M9QA2", pairUrl: "http://192.168.1.10:3001/play#pair=7K3M9QA2", expiresInMs: 120_000 }}
        onStart={() => {}}
        onRevoke={() => {}}
      />,
    );
    expect(gm).toContain("7K3M9QA2");
    expect(gm).toContain('data-testid="gm-host-qr"');
    expect(gm).toContain("iPhone");
    expect(gm).toContain("192.168.1.50");
    expect(gm).toContain('data-testid="gm-host-revoke"');
    const none = renderToStaticMarkup(<HostPairView status={{}} code={null} onStart={() => {}} onRevoke={() => {}} />);
    expect(none).toContain("No phone is paired");
    expect(none).not.toContain("gm-host-revoke");
  });
});
