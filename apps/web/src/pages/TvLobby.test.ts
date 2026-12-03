import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tvChrome } from "./TvLobby";
import { YEET_WINDUP_MS, YeetRouter } from "../components/lobby/yeetWindup";

describe("/tv chrome around the snapped QR (tvChrome)", () => {
  it("lobby: the HUD shows in 3D chaos and steps aside while snapped", () => {
    expect(tvChrome({ qrSnapped: false, morph: "chaos", inAct: false })).toEqual({ lobbyHud: true, actAside: false });
    expect(tvChrome({ qrSnapped: true, morph: "flat", inAct: false })).toEqual({ lobbyHud: false, actAside: false });
  });

  it("act: the act shell shows over the chaos island", () => {
    expect(tvChrome({ qrSnapped: false, morph: "chaos", inAct: true })).toEqual({ lobbyHud: false, actAside: false });
  });

  it("act + snapped, including a /tv reload into an already-snapped room (morph still `chaos` on mount): act shell steps aside", () => {
    expect(tvChrome({ qrSnapped: true, morph: "chaos", inAct: true }).actAside).toBe(true);
    expect(tvChrome({ qrSnapped: true, morph: "morphing", inAct: true }).actAside).toBe(true);
    expect(tvChrome({ qrSnapped: true, morph: "flat", inAct: true }).actAside).toBe(true);
  });

  it("act: stays aside while the released slab morphs back, and returns once it is 3D again", () => {
    expect(tvChrome({ qrSnapped: false, morph: "morphing", inAct: true }).actAside).toBe(true);
    expect(tvChrome({ qrSnapped: false, morph: "chaos", inAct: true }).actAside).toBe(false);
  });
});

describe("/tv yeet routing when the 3D scene handle is absent (WebGL off / bundle loading)", () => {
  let launches: number[] = [];
  let whooshes = 0;
  let sceneYeet: ((onLaunch: (n: number) => void) => void) | null = null;
  const make = () =>
    new YeetRouter({ sceneYeet: () => sceneYeet, onLaunch: (n) => void launches.push(n), whoosh: () => void whooshes++ });

  beforeEach(() => {
    vi.useFakeTimers();
    launches = [];
    whooshes = 0;
    sceneYeet = null;
  });
  afterEach(() => vi.useRealTimers());

  it("snap ON then OFF at 120 ms: no toast, no yeet count, no whoosh — even long after", () => {
    const r = make();
    r.qrSnapped(true, true);
    vi.advanceTimersByTime(120);
    r.qrSnapped(false, false);
    vi.advanceTimersByTime(5000);
    expect(launches).toEqual([]);
    expect(whooshes).toBe(0);
  });

  it("snap held for the wind-up: exactly one 0-player yeet at 330 ms, not before", () => {
    const r = make();
    r.qrSnapped(true, true);
    vi.advanceTimersByTime(YEET_WINDUP_MS - 1);
    expect(launches).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(launches).toEqual([0]);
    expect(whooshes).toBe(1);
    vi.advanceTimersByTime(5000);
    expect(launches).toEqual([0]);
  });

  it("/tv unmounting mid wind-up cancels the yeet", () => {
    const r = make();
    r.qrSnapped(true, true);
    vi.advanceTimersByTime(120);
    r.dispose();
    vi.advanceTimersByTime(5000);
    expect(launches).toEqual([]);
  });

  it("a scene mounting mid wind-up does not double-fire: the started fallback yeets once", () => {
    const sceneCalls: unknown[] = [];
    const r = make();
    r.qrSnapped(true, true);
    vi.advanceTimersByTime(120);
    sceneYeet = (cb) => void sceneCalls.push(cb);
    vi.advanceTimersByTime(YEET_WINDUP_MS);
    expect(launches).toEqual([0]);
    expect(sceneCalls).toEqual([]);
  });

  it("with a scene handle the scene's own wind-up owns the yeet (no fallback timer)", () => {
    const sceneCalls: ((n: number) => void)[] = [];
    sceneYeet = (cb) => void sceneCalls.push(cb);
    const r = make();
    r.qrSnapped(true, true);
    vi.advanceTimersByTime(5000);
    expect(launches).toEqual([]);
    expect(sceneCalls).toHaveLength(1);
    sceneCalls[0]!(3);
    expect(launches).toEqual([3]);
  });

  it("a snapped state without the yeet flag (already snapped) launches nothing", () => {
    const r = make();
    r.qrSnapped(true, false);
    vi.advanceTimersByTime(5000);
    expect(launches).toEqual([]);
  });
});
