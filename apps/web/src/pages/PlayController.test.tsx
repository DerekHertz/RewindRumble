import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoveVec } from "../lib/lobbyMath";
import { ARROW_HOP_MS } from "../lib/lobbyMath";
import { Joystick, JOYSTICK_DEADZONE, JOYSTICK_KEEPALIVE_MS, JOYSTICK_SEND_MS, joystickVector } from "./PlayController";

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

  it("sends a sharp turn immediately, even inside the throttle window", () => {
    const { stick, sent } = rig();
    stick.down(touch(1), { x: 1, y: 0 });
    vi.advanceTimersByTime(5);
    stick.slide(touch(1), { x: -1, y: 0 });
    expect(sent).toEqual([{ x: 1, y: 0 }, { x: -1, y: 0 }]);
    vi.advanceTimersByTime(5);
    stick.slide(touch(1), { x: -0.3, y: 0 }); // big change in push
    expect(sent.at(-1)).toEqual({ x: -0.3, y: 0 });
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
