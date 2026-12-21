import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoveVec } from "../lib/lobbyMath";
import { ARROW_HOP_MS, LONG_PRESS_MS } from "../lib/lobbyMath";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { TomatoButton, Joystick, JOYSTICK_DEADZONE, JOYSTICK_KEEPALIVE_MS, JOYSTICK_SEND_MS, joystickVector, pressHandlers, quietStaleError, TootPress } from "./PlayController";

it("fires a tomato on pointer down and labels the reload", () => {
  const emote = vi.fn();
  const button = TomatoButton({ left: 0, emote });
  expect(button.props["data-testid"]).toBe("play-tomato");
  button.props.onPointerDown(touch(2));
  expect(emote).toHaveBeenCalledWith("tomato");
  expect(TomatoButton({ left: 1400, emote }).props.children).toBe("⏳ 1.4s");
});

const ZERO = { x: 0, y: 0 };
const touch = (pointerId: number) => ({ pointerId, pointerType: "touch", button: 0 });

function rig() {
  const sent: MoveVec[] = [];
  const knob: { v: MoveVec; dragging: boolean }[] = [];
  const stick = new Joystick({ move: (v) => sent.push(v), knob: (v, dragging) => knob.push({ v, dragging }), now: () => Date.now() });
  const puck = () => knob.at(-1)!;
  return { stick, sent, knob, puck };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("joystickVector (dead zone + radial clamp)", () => {
  it("reads a resting thumb inside 0.12 of the radius as centred", () => {
    expect(JOYSTICK_DEADZONE).toBe(0.12);
    expect(joystickVector(11, 0, 100)).toEqual(ZERO);
    expect(joystickVector(8, -8, 100)).toEqual(ZERO); // |v| ≈ 0.113
    expect(joystickVector(13, 0, 100)).toEqual({ x: 0.13, y: 0 });
  });

  it("clamps to length 1 in every direction and flips screen y to world y", () => {
    expect(joystickVector(500, 0, 100)).toEqual({ x: 1, y: 0 });
    expect(joystickVector(0, -500, 100)).toEqual({ x: 0, y: 1 });
    const diag = joystickVector(300, 300, 100);
    expect(diag).toEqual({ x: 0.71, y: -0.71 });
    expect(Math.hypot(diag.x, diag.y)).toBeLessThanOrEqual(1.01);
    expect(joystickVector(40, 30, 100)).toEqual({ x: 0.4, y: -0.3 });
    expect(joystickVector(10, 10, 0)).toEqual(ZERO);
  });
});

describe("Joystick (Full Mode move ring)", () => {
  it("sends on grab at once, throttles slides to ~40ms, and always lands the final position", () => {
    const { stick, sent } = rig();
    expect(stick.down(touch(1), { x: 0.5, y: 0 })).toBe(true);
    expect(sent).toEqual([{ x: 0.5, y: 0 }]);
    // A small nudge inside the window waits for the trailing send...
    vi.advanceTimersByTime(10);
    stick.slide(touch(1), { x: 0.55, y: 0.05 });
    stick.slide(touch(1), { x: 0.6, y: 0.1 });
    expect(sent).toHaveLength(1);
    // ...and then lands even though the thumb now holds still (the stale-vector bug).
    vi.advanceTimersByTime(JOYSTICK_SEND_MS);
    expect(sent.at(-1)).toEqual({ x: 0.6, y: 0.1 });
    expect(sent).toHaveLength(2);
    // Past the window, a slide goes straight out.
    vi.advanceTimersByTime(JOYSTICK_SEND_MS);
    stick.slide(touch(1), { x: 0.7, y: 0.1 });
    expect(sent.at(-1)).toEqual({ x: 0.7, y: 0.1 });
  });

  it("a burst of sharp reversals stays within the throttle rate, yet the final vector and the (0, 0) still land", () => {
    // Perf: sharp turns used to bypass the throttle, so a wiggling thumb sent ~62 moves/s per phone
    // (28 phones -> ~1,650 moves/s into the server, 48k fan-out frames/s). Replays perf3's 60 Hz reversal stream.
    const sent: [number, MoveVec][] = [];
    const stick = new Joystick({ move: (v) => sent.push([Date.now(), v]), now: () => Date.now() });
    const t0 = Date.now();
    stick.down(touch(1), { x: 0.55, y: 0.15 });
    let last: MoveVec = ZERO;
    for (let i = 0; i < 180; i++) {
      vi.advanceTimersByTime(17);
      last = { x: i % 2 ? 0.73 : -0.73, y: ((i % 39) - 19) * 0.02 };
      stick.slide(touch(1), last);
    }
    const burstMs = Date.now() - t0;
    // Never two slide sends inside one window, and at most one send per window overall (≤ 1000 / 50 = 20/s).
    const gaps = sent.slice(1).map(([t], k) => t - sent[k][0]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(JOYSTICK_SEND_MS);
    expect(sent.length).toBeLessThanOrEqual(Math.ceil(burstMs / JOYSTICK_SEND_MS) + 1);
    expect((sent.length * 1000) / burstMs).toBeLessThanOrEqual(25);
    // The thumb then holds still: the trailing send lands the exact final vector...
    vi.advanceTimersByTime(JOYSTICK_SEND_MS);
    expect(sent.at(-1)![1]).toEqual(last);
    // ...and lifting sends (0, 0) at once, with nothing after it.
    stick.end(touch(1));
    expect(sent.at(-1)![1]).toEqual(ZERO);
    const n = sent.length;
    vi.advanceTimersByTime(JOYSTICK_KEEPALIVE_MS * 4);
    expect(sent).toHaveLength(n);
  });

  it("releasing mid-burst sends (0, 0) at once and drops the pending trailing vector", () => {
    const { stick, sent } = rig();
    stick.down(touch(1), { x: 1, y: 0 });
    vi.advanceTimersByTime(5);
    stick.slide(touch(1), { x: -1, y: 0 }); // reversal inside the window: waits for the trailing send
    expect(sent).toEqual([{ x: 1, y: 0 }]);
    stick.end(touch(1));
    expect(sent).toEqual([{ x: 1, y: 0 }, ZERO]);
    vi.advanceTimersByTime(JOYSTICK_SEND_MS * 2);
    expect(sent.at(-1)).toEqual(ZERO);
  });

  it("the keepalive only fires after the stick goes quiet, so it adds nothing while sliding", () => {
    const { stick, sent } = rig();
    stick.down(touch(1), { x: 0.5, y: 0 });
    // Slide every 60ms (past the throttle) for 1.2s: each slide sends once, the keepalive never does.
    for (let i = 1; i <= 20; i++) {
      vi.advanceTimersByTime(60);
      stick.slide(touch(1), { x: 0.5, y: i / 40 });
    }
    expect(sent).toHaveLength(21);
    // Held still: one re-send per JOYSTICK_KEEPALIVE_MS of silence.
    vi.advanceTimersByTime(JOYSTICK_KEEPALIVE_MS - 1);
    expect(sent).toHaveLength(21);
    vi.advanceTimersByTime(1);
    expect(sent).toHaveLength(22);
    expect(sent.at(-1)).toEqual({ x: 0.5, y: 0.5 });
  });

  it("keeps re-sending the held vector so a dropped frame never strands the chibi", () => {
    const { stick, sent } = rig();
    stick.down(touch(1), { x: 0, y: 1 });
    vi.advanceTimersByTime(JOYSTICK_KEEPALIVE_MS * 3 + 1);
    expect(sent).toEqual([{ x: 0, y: 1 }, { x: 0, y: 1 }, { x: 0, y: 1 }, { x: 0, y: 1 }]);
    stick.end(touch(1));
    const n = sent.length;
    vi.advanceTimersByTime(JOYSTICK_KEEPALIVE_MS * 4);
    expect(sent).toHaveLength(n);
    expect(sent.at(-1)).toEqual(ZERO);
  });

  it("multi-touch: a second thumb tapping JUMP/HONK/TOOT! never steals, warps or cancels the stick", () => {
    const { stick, sent, puck } = rig();
    stick.down(touch(1), { x: 0.8, y: 0.2 });
    // Thumb 2 lands on the ring (or anywhere) and lifts / is cancelled / loses capture.
    expect(stick.down(touch(2), { x: -1, y: 0 })).toBe(false);
    stick.slide(touch(2), { x: -1, y: 0 });
    expect(stick.end(touch(2))).toBe(false);
    expect(stick.end({ pointerId: 2, pointerType: "touch" })).toBe(false);
    vi.advanceTimersByTime(JOYSTICK_SEND_MS * 2);
    expect(stick.activePointer).toBe(1);
    expect(sent.every((v) => v.x === 0.8 && v.y === 0.2)).toBe(true);
    expect(puck()).toEqual({ v: { x: 0.8, y: 0.2 }, dragging: true });
    // Thumb 1 keeps steering.
    stick.slide(touch(1), { x: 0.1, y: 1 });
    expect(sent.at(-1)).toEqual({ x: 0.1, y: 1 });
  });

  it("ignores right / middle mouse buttons", () => {
    const { stick, sent } = rig();
    expect(stick.down({ pointerId: 1, pointerType: "mouse", button: 2 }, { x: 1, y: 0 })).toBe(false);
    expect(stick.activePointer).toBeNull();
    expect(sent).toEqual([]);
    expect(stick.down({ pointerId: 1, pointerType: "mouse", button: 0 }, { x: 1, y: 0 })).toBe(true);
  });

  for (const how of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    it(`${how} resets the puck and sends (0, 0) at once, dropping any pending trailing send`, () => {
      const { stick, sent, puck } = rig();
      stick.down(touch(7), { x: 1, y: 0 });
      vi.advanceTimersByTime(5);
      stick.slide(touch(7), { x: 0.95, y: 0.1 }); // pending trailing send
      expect(stick.end(touch(7))).toBe(true);
      expect(sent.at(-1)).toEqual(ZERO);
      expect(puck()).toEqual({ v: ZERO, dragging: false });
      vi.advanceTimersByTime(JOYSTICK_KEEPALIVE_MS * 2);
      expect(sent.at(-1)).toEqual(ZERO);
      expect(stick.activePointer).toBeNull();
      // The capture-release echo after a normal pointerup is a no-op.
      expect(stick.end(touch(7))).toBe(false);
    });
  }

  it("window blur (releaseAll) zeroes a live drag even if the thumb is still on the glass", () => {
    const { stick, sent, puck } = rig();
    stick.down(touch(3), { x: 0, y: -1 });
    expect(stick.releaseAll()).toBe(3);
    expect(sent.at(-1)).toEqual(ZERO);
    expect(puck()).toEqual({ v: ZERO, dragging: false });
    // The dropped finger can't keep steering by sliding; a fresh pointerdown can.
    stick.slide(touch(3), { x: 1, y: 0 });
    expect(sent.at(-1)).toEqual(ZERO);
    expect(stick.down(touch(3), { x: 1, y: 0 })).toBe(true);
    expect(sent.at(-1)).toEqual({ x: 1, y: 0 });
  });

  it("releases with (0, 0) even when the drag never left the dead zone", () => {
    const { stick, sent } = rig();
    stick.down(touch(1), ZERO);
    stick.end(touch(1));
    expect(sent).toEqual([ZERO, ZERO]);
  });

  it("rapid repeated drags with alternating pointer ids never get stuck", () => {
    const { stick, sent } = rig();
    for (let i = 0; i < 50; i++) {
      const id = 100 + i;
      expect(stick.down(touch(id), { x: i % 2 ? 1 : -1, y: 0.5 })).toBe(true);
      vi.advanceTimersByTime(3);
      stick.slide(touch(id), { x: i % 2 ? 0.9 : -0.9, y: 0.6 });
      vi.advanceTimersByTime(i % 3);
      const ended = i % 3 === 0 ? stick.end(touch(id)) : i % 3 === 1 ? stick.end({ pointerId: id }) : stick.releaseAll() === id;
      expect(ended).toBe(true);
      expect(sent.at(-1)).toEqual(ZERO);
      expect(stick.activePointer).toBeNull();
    }
    vi.advanceTimersByTime(1_000);
    expect(sent.at(-1)).toEqual(ZERO);
  });

  it("an arrow hop walks for ARROW_HOP_MS then stops, and never interrupts a drag", () => {
    const { stick, sent } = rig();
    expect(stick.hop("E")).toBe(true);
    expect(sent.at(-1)).toEqual({ x: 1, y: 0 });
    vi.advanceTimersByTime(ARROW_HOP_MS);
    expect(sent.at(-1)).toEqual(ZERO);
    stick.down(touch(1), { x: 0, y: 1 });
    expect(stick.hop("W")).toBe(false);
    expect(sent.at(-1)).toEqual({ x: 0, y: 1 });
    // A grab mid-hop cancels the hop's stop timer: the drag is not cut short.
    stick.end(touch(1));
    stick.hop("N");
    stick.down(touch(2), { x: 0.5, y: 0.5 });
    vi.advanceTimersByTime(ARROW_HOP_MS + 10);
    expect(sent.at(-1)).toEqual({ x: 0.5, y: 0.5 });
  });
});

/**
 * In Chromium touch emulation a second finger's tap never produces a `click` while the first finger
 * holds the (pointer-captured) stick, so HONK / POP / TOOT! / MEGA RIP fire on pointer events, like JUMP!.
 */
describe("Full Mode chaos buttons during a held joystick (multi-touch)", () => {
  type Msg = { type: "move"; x: number; y: number } | { type: "emote"; kind: string };
  function wired() {
    const out: Msg[] = [];
    const stick = new Joystick({ move: (v) => out.push({ type: "move", ...v }), knob: () => {}, now: () => Date.now() });
    const emote = (kind: string) => out.push({ type: "emote", kind });
    return { out, stick, emote, moves: () => out.filter((m) => m.type === "move"), emotes: () => out.filter((m) => m.type === "emote") };
  }

  it("finger 1 holds the stick, finger 2 taps HONK (pointerdown, no click): both the move and the honk go out", () => {
    const { stick, emote, moves, emotes } = wired();
    const honk = pressHandlers(() => emote("honk"));
    expect(stick.down(touch(1), { x: 0.9, y: 0 })).toBe(true);
    honk.onPointerDown(touch(2)); // the browser never follows this tap with a click
    expect(emotes()).toEqual([{ type: "emote", kind: "honk" }]);
    // The stick never noticed finger 2: still held by finger 1, still steering.
    expect(stick.activePointer).toBe(1);
    vi.advanceTimersByTime(JOYSTICK_SEND_MS * 2);
    stick.slide(touch(1), { x: 0, y: 1 });
    expect(moves()[0]).toEqual({ type: "move", x: 0.9, y: 0 });
    expect(moves().at(-1)).toEqual({ type: "move", x: 0, y: 1 });
    expect(moves().some((m) => m.x === 0 && m.y === 0)).toBe(false);
  });

  it("a tap that DOES get its click fires once; a keyboard click (detail 0) still fires; right-click never", () => {
    const fired: string[] = [];
    const pop = pressHandlers(() => fired.push("confetti"));
    pop.onPointerDown(touch(3));
    pop.onClick({ detail: 1 });
    expect(fired).toEqual(["confetti"]);
    pop.onClick({ detail: 0 });
    expect(fired).toEqual(["confetti", "confetti"]);
    pop.onPointerDown({ pointerType: "mouse", button: 2 });
    expect(fired).toHaveLength(2);
  });

  it("TOOT! / MEGA RIP fire on finger 2's pointerup while finger 1 keeps steering, never twice", () => {
    const { stick, emote, moves, emotes } = wired();
    const toot = new TootPress(emote, () => Date.now());
    stick.down(touch(1), { x: -0.7, y: 0.3 });
    // Quick tap -> toot, with no click from the browser.
    expect(toot.down(touch(2))).toBe(true);
    vi.advanceTimersByTime(80);
    expect(toot.up(touch(2))).toBe(true);
    toot.click({ detail: 1 }); // a trailing synthetic click (if any) never re-fires
    // Hold past the long-press -> MEGA RIP.
    toot.down(touch(4));
    vi.advanceTimersByTime(LONG_PRESS_MS + 10);
    expect(toot.up({ pointerId: 1 })).toBe(false); // finger 1 lifting elsewhere is not this press
    expect(toot.up(touch(4))).toBe(true);
    // A cancelled press fires nothing; the keyboard (Enter) still toots.
    toot.down(touch(5));
    toot.cancel(touch(5));
    expect(toot.up(touch(5))).toBe(false);
    toot.click({ detail: 0 });
    expect(emotes().map((m) => m.kind)).toEqual(["toot", "mega-rip", "toot"]);
    expect(stick.activePointer).toBe(1);
    expect(moves().every((m) => m.x === -0.7 && m.y === 0.3)).toBe(true);
  });
});

describe("quietStaleError (D-30/#112: a late squad press after the GM reopened Mission Control)", () => {
  const act4 = (step: "stage1_switchboard" | "stage2_vault_launch"): ShowStateSnapshot => ({
    phase: "act4_save_2026",
    step,
    coopState: {
      orders: [],
      fuel: 0,
      fuelTarget: 100,
      tasksDone: 0,
      tasksMissed: 0,
      tasksToFill: 6,
      tank: "filling",
      power: 40,
      stability: 40,
      switchboardCleared: false,
      switchboardForced: false,
      vaultCharge: 0,
      vaultTarget: 40,
      vaultCharged: false,
      launched: false,
      launchForced: false,
      contributorSeatIds: [],
      missionVisit: 1_764_000_000_000,
    },
    version: 20,
    scores: {},
  });
  const mission = (visit: number): ShowStateSnapshot => {
    const show = act4("stage1_switchboard");
    if (show.phase !== "act4_save_2026") throw new Error("act4 fixture");
    Object.assign(show.coopState, { missionVisit: visit });
    return show;
  };

  it("swallows stale_round while the phone already shows a live Mission Control visit", () => {
    expect(quietStaleError("stale_round", mission(1_764_000_000_000))).toBe(true);
  });

  it("still toasts every other error, and stale_round anywhere else", () => {
    expect(quietStaleError("not_your_control", mission(1_764_000_000_000))).toBe(false);
    expect(quietStaleError("stale_round", mission(0))).toBe(false);
    expect(quietStaleError("stale_round", act4("stage2_vault_launch"))).toBe(false);
    expect(quietStaleError("stale_round", null)).toBe(false);
  });

  it("PR #61 re-check 4: drops an error about an earlier visit even before the reopened stage's frame lands", () => {
    const old = 1_764_000_000_000;
    const reopened = old + 60_000;
    // The rejection beat the reopened stage's broadcast: the phone still shows the vault, or the old visit.
    expect(quietStaleError("stale_round", act4("stage2_vault_launch"), old)).toBe(true);
    expect(quietStaleError("stale_round", mission(old), old)).toBe(true);
    expect(quietStaleError("stale_round", null, old)).toBe(true);
    // The new frame came first: anything about the old visit is moot.
    expect(quietStaleError("not_your_control", mission(reopened), old)).toBe(true);
  });

  it("PR #61 re-check 4: still toasts an error about the visit on screen", () => {
    const now = 1_764_000_060_000;
    expect(quietStaleError("invalid_input", mission(now), now)).toBe(false);
    expect(quietStaleError("not_your_control", mission(now), now)).toBe(false);
  });
});
