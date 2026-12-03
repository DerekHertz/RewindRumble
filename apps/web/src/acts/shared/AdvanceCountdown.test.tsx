import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { HotSeatTvStage } from "../hotSeat/HotSeatTvStage";
import { makeSnapshot, mostLikelyReveal, voteShow, WYR_PROMPT } from "../hotSeat/hotSeat.fixtures";
import { tvStageFor } from "../registry";
import { act1Reveal, room } from "../receipts/testFixtures";
import { AdvanceCountdown, advanceLabel } from "./AdvanceCountdown";

const running = { totalMs: 7_000, remainingMs: 5_200, paused: false };

describe("D-29 AdvanceCountdown", () => {
  it("reads `Next in Ns…` (rounded up, never 0 while running) or `Paused`", () => {
    expect(advanceLabel(running, 5_200)).toBe("Next in 6s…");
    expect(advanceLabel(running, 1)).toBe("Next in 1s…");
    expect(advanceLabel(running, 0)).toBe("Next in 1s…");
    expect(advanceLabel({ ...running, paused: true }, 5_200)).toBe("Paused");
  });

  it("renders nothing without a countdown and a timer role with it", () => {
    expect(renderToStaticMarkup(<AdvanceCountdown timer={undefined} />)).toBe("");
    const html = renderToStaticMarkup(<AdvanceCountdown timer={running} />);
    expect(html).toContain('role="timer"');
    expect(html).toContain('data-testid="advance-countdown"');
    expect(html).toContain("Next in 6s…");
    expect(renderToStaticMarkup(<AdvanceCountdown timer={{ ...running, paused: true }} />)).toContain('data-paused="true"');
  });

  it("sits on the Hot Seat and Receipts TV reveal cards, never on an open vote", () => {
    const reveal = { ...mostLikelyReveal, advanceTimer: running };
    const tv = renderToStaticMarkup(<HotSeatTvStage show={reveal} snapshot={makeSnapshot(reveal)} membersById={{}} reactions={[]} />);
    expect(tv).toContain("Next in 6s…");
    const vote = { ...voteShow(WYR_PROMPT), advanceTimer: running };
    expect(renderToStaticMarkup(<HotSeatTvStage show={vote} snapshot={makeSnapshot(vote)} membersById={{}} reactions={[]} />)).not.toContain("advance-countdown");
    const receipts = { ...act1Reveal(), advanceTimer: running } as ShowStateSnapshot & { phase: "act1_receipts" };
    expect(renderToStaticMarkup(tvStageFor(receipts, { snapshot: room(receipts), membersById: {}, reactions: [] }))).toContain("Next in 6s…");
  });
});
