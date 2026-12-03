import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { YeetWindup } from "./yeetWindup";

const WINDUP = 330;
let holds: boolean[] = [];
let launches = 0;
let snapped = true;
const make = () =>
  new YeetWindup({
    setHold: (h) => void holds.push(h),
    launch: () => void launches++,
    snapped: () => snapped,
    windupMs: WINDUP,
  });

beforeEach(() => {
  vi.useFakeTimers();
  holds = [];
  launches = 0;
  snapped = true;
});
afterEach(() => vi.useRealTimers());

describe("QR slab yeet wind-up (YeetWindup)", () => {
  it("a snap with riders rumbles for the wind-up, then launches once and releases the slab", () => {
    const w = make();
    w.start(); // room state: qrSnapped turned on with riders aboard
    w.arm(); // the yeet message
    expect(holds).toEqual([true]);
    vi.advanceTimersByTime(WINDUP - 1);
    expect(launches).toBe(0);
    vi.advanceTimersByTime(1);
    expect(launches).toBe(1);
    expect(holds).toEqual([true, false]);
    expect(w.holding).toBe(false);
  });

  it("Snap QR Flat released before the wind-up ends: no launch, rumble stops at once", () => {
    const w = make();
    w.arm();
    vi.advanceTimersByTime(200);
    snapped = false;
    w.abort(); // qrSnapped true → false
    expect(holds).toEqual([true, false]);
    vi.advanceTimersByTime(5000);
    expect(launches).toBe(0);
    expect(holds).toEqual([true, false]);
  });

  it("even if the on/off states were batched (no abort seen), an unsnapped slab never launches", () => {
    const w = make();
    w.arm();
    snapped = false;
    vi.advanceTimersByTime(WINDUP);
    expect(launches).toBe(0);
    expect(holds).toEqual([true, false]);
  });

  it("a fresh snap after an aborted one winds up again and launches only for its own yeet", () => {
    const w = make();
    w.arm();
    w.abort();
    w.start(); // snapped again, riders aboard, yeet not yet arrived
    vi.advanceTimersByTime(WINDUP);
    expect(launches).toBe(0); // the aborted yeet stays cancelled
    w.arm();
    vi.advanceTimersByTime(WINDUP);
    expect(launches).toBe(1);
  });

  it("unmount (abort) with nothing running is a no-op", () => {
    const w = make();
    w.abort();
    expect(holds).toEqual([]);
  });
});

describe("D-28 post-launch hang (YeetWindup hangMs)", () => {
  const HANG = 450;
  const phases: Array<string | undefined> = [];
  const hung = () =>
    new YeetWindup({
      setHold: (h, phase) => {
        holds.push(h);
        phases.push(h ? phase : undefined);
      },
      launch: () => void launches++,
      snapped: () => snapped,
      windupMs: WINDUP,
      hangMs: HANG,
    });
  beforeEach(() => void (phases.length = 0));

  it("holds the slab still after the launch so the flight reads, then lets it fly flat", () => {
    const w = hung();
    w.arm();
    vi.advanceTimersByTime(WINDUP);
    expect(launches).toBe(1);
    expect(phases).toEqual(["windup", "hang"]);
    expect(w.holding).toBe(true);
    vi.advanceTimersByTime(HANG - 1);
    expect(holds[holds.length - 1]).toBe(true);
    vi.advanceTimersByTime(1);
    expect(holds[holds.length - 1]).toBe(false);
    expect(w.holding).toBe(false);
    expect(launches).toBe(1);
  });

  it("no hang without a launch (wind-up with no yeet message), and a release mid-hang lets go at once", () => {
    const w = hung();
    w.start();
    vi.advanceTimersByTime(WINDUP);
    expect(phases).toEqual(["windup", undefined]);
    w.arm();
    vi.advanceTimersByTime(WINDUP + 100);
    expect(w.holding).toBe(true);
    w.abort();
    expect(holds[holds.length - 1]).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(launches).toBe(1);
  });
});
