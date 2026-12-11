import { describe, expect, it } from "vitest";
import type { RoomServerMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { clearsAccepted, FrameGate, keyFor, nextAccepted, type AcceptedAnswer } from "./roomSocket";

const lobby: ShowStateSnapshot = { phase: "lobby", step: "idle", version: 0, scores: {} };
const showState = (rev: number): RoomServerMessage => ({ type: "show-state", show: lobby, rev });
const snapshot = (rev: number) => ({ type: "snapshot", rev, room: {} }) as unknown as RoomServerMessage;
const cues = (rev: number) => ({ type: "show-host-cues", rev, cues: {} }) as unknown as RoomServerMessage;

describe("FrameGate (rev ordering)", () => {
  it("drops a show-state that is not newer than the last one", () => {
    const g = new FrameGate();
    expect(g.admit(showState(5))).toBe(true);
    expect(g.admit(showState(5))).toBe(false);
    expect(g.admit(showState(4))).toBe(false);
    expect(g.admit(showState(6))).toBe(true);
  });

  it("snapshot and show-state share one slot: a snapshot at rev 7 covers a queued show-state at 7 or older", () => {
    const g = new FrameGate();
    expect(g.admit(snapshot(7))).toBe(true);
    expect(g.admit(showState(7))).toBe(false);
    expect(g.admit(showState(6))).toBe(false);
    expect(g.admit(showState(8))).toBe(true);
    expect(g.admit(snapshot(7))).toBe(false);
  });

  it("admits a lag-recovery snapshot at the current rev (it can carry hat swaps that never bump rev)", () => {
    const g = new FrameGate();
    expect(g.admit(showState(8))).toBe(true);
    expect(g.admit(snapshot(8))).toBe(true);
    expect(g.admit(snapshot(8))).toBe(true);
    expect(g.admit(snapshot(7))).toBe(false);
    expect(g.admit(showState(8))).toBe(false);
  });

  it("host cues keep their own slot", () => {
    const g = new FrameGate();
    expect(g.admit(snapshot(9))).toBe(true);
    expect(g.admit(cues(9))).toBe(true);
    expect(g.admit(cues(3))).toBe(false);
  });

  it("DER-123: the host phone's key takes the cues slot (an older key never replaces a newer one)", () => {
    const key = (rev: number) => ({ type: "show-host-key", rev, key: {} }) as unknown as RoomServerMessage;
    const g = new FrameGate();
    expect(g.admit(snapshot(4))).toBe(true);
    expect(g.admit(key(4))).toBe(true);
    expect(g.admit(key(4))).toBe(true);
    expect(g.admit(key(3))).toBe(false);
    expect(g.admit(key(6))).toBe(true);
  });

  it("DER-123: a host key counts only for the show version and phase it describes", () => {
    const show = { version: 5, phase: "act3_hot_seat" } as ShowStateSnapshot;
    const k = { version: 5, phase: "act3_hot_seat" } as const;
    expect(keyFor(show, k)).toBe(k);
    expect(keyFor(show, { ...k, version: 4 })).toBeNull();
    expect(keyFor(show, { ...k, phase: "act1_receipts" })).toBeNull();
    expect(keyFor(null, k)).toBeNull();
    expect(keyFor(show, null)).toBeNull();
  });

  it("host cues admit an equal-rev resend (whole replacement) but never an older one", () => {
    const g = new FrameGate();
    expect(g.admit(cues(12))).toBe(true);
    expect(g.admit(cues(12))).toBe(true);
    expect(g.admit(cues(11))).toBe(false);
    expect(g.admit(showState(12))).toBe(true);
  });

  it("frames without a rev always pass", () => {
    const g = new FrameGate();
    g.admit(showState(50));
    expect(g.admit({ type: "player-jump", memberId: "m" })).toBe(true);
    expect(g.admit({ type: "show-answer-accepted", roundId: "a1-0", answer: { kind: "choice", choiceId: "c0" } })).toBe(true);
  });

  it("a fresh gate (new connection) accepts a restarted server's low revs", () => {
    const old = new FrameGate();
    old.admit(showState(900));
    expect(new FrameGate().admit(snapshot(1))).toBe(true);
  });
});

describe("clearsAccepted", () => {
  it("forgets acks when a new act or run starts", () => {
    expect(clearsAccepted(lobby)).toBe(true);
    expect(clearsAccepted({ phase: "act1_receipts", step: "intro", roundIndex: 0, totalRounds: 3, answeredSeatIds: [], version: 2, scores: {} })).toBe(true);
    expect(
      clearsAccepted({
        phase: "act1_receipts",
        step: "prompt",
        roundIndex: 0,
        totalRounds: 3,
        answeredSeatIds: [],
        prompt: { roundId: "a1-0", kind: "crowd_pick", title: "t", choices: [], allowText: false },
        version: 3,
        scores: {},
      }),
    ).toBe(false);
  });
});

describe("nextAccepted (seat-scoped acks)", () => {
  const prompt = (roundId: string): ShowStateSnapshot => ({
    phase: "act1_receipts",
    step: "prompt",
    roundIndex: 0,
    totalRounds: 3,
    answeredSeatIds: [],
    prompt: { roundId, kind: "crowd_pick", title: "t", choices: [], allowText: false },
    version: 3,
    scores: {},
  });
  const ackSam: AcceptedAnswer = { seatId: "m-sam", roundId: "a1-0", answer: { kind: "choice", choiceId: "c1" } };

  it("tags an ack with the seat that sent it", () => {
    expect(nextAccepted(null, { type: "ack", ...ackSam })).toEqual(ackSam);
  });

  it("switching seats forgets the previous seat's pick and lock", () => {
    expect(nextAccepted(ackSam, { type: "seat", seatId: "m-jo" })).toBeNull();
    expect(nextAccepted(ackSam, { type: "seat", seatId: null })).toBeNull();
  });

  it("re-taking the same seat (reconnect) keeps it", () => {
    expect(nextAccepted(ackSam, { type: "seat", seatId: "m-sam" })).toBe(ackSam);
  });

  it("a new act or the lobby clears it; the same open round keeps it", () => {
    expect(nextAccepted(ackSam, { type: "show", show: prompt("a1-0") })).toBe(ackSam);
    expect(nextAccepted(ackSam, { type: "show", show: lobby })).toBeNull();
  });
});
