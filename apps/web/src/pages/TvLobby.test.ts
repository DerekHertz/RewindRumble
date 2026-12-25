import { LobbyScrapbook, loadScrapbook } from "../components/lobby/LobbyScrapbook";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SceneRecovery, tvFallbackMode, TomatoGlass, allCredits, DOCK_COLUMNS, MusicCredits, playTvSfx, TvMuteGate, dockSeats, DOCK_MAX_CHIPS, expectedPlayers, livePickCount, MAX_SPLATS, shortCredit, SPLAT_MS, SplatGag, splatsFor, type ScreenSplat, tvChrome, tvCreditMood, tvMusicMood } from "./TvLobby";
import { listenForWebGLContext } from "../components/lobby/LobbyScene";
import { deckScaleFor } from "../kit3d/Island";
import { cardGeometry, FLAT_FILL, FRAME_DECOR_PIVOT, moonFrameDecorGeometry, SLAB } from "../kit3d/QrSlab";
import { frameDecorScale } from "../kit3d/qrCity";
import { YEET_WINDUP_MS, YeetRouter } from "../components/lobby/yeetWindup";

describe("D-41 TV fallback", () => {
  it("keeps play and recovery clear, preserving the lobby and explicit QR snap after failure", () => {
    expect(tvFallbackMode({ inAct: true, qrSnapped: false, recovering: false })).toBe("backdrop");
    expect(tvFallbackMode({ inAct: false, qrSnapped: false, recovering: true })).toBe("backdrop");
    expect(tvFallbackMode({ inAct: true, qrSnapped: true, recovering: true })).toBe("backdrop");
    expect(tvFallbackMode({ inAct: false, qrSnapped: false, recovering: false })).toBe("qr");
    expect(tvFallbackMode({ inAct: true, qrSnapped: true, recovering: false })).toBe("qr");
  });

  it("allows browser restoration and detaches both canvas listeners on cleanup", () => {
    const canvas = new EventTarget();
    const lost = vi.fn(), restored = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cleanup = listenForWebGLContext(canvas, lost, restored);
      const event = new Event("webglcontextlost", { cancelable: true });
      canvas.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(warn).toHaveBeenCalledOnce();
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(lost).toHaveBeenCalledOnce();
      expect(restored).toHaveBeenCalledOnce();
      cleanup();
      canvas.dispatchEvent(new Event("webglcontextlost"));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      expect(lost).toHaveBeenCalledOnce();
      expect(restored).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("D-41 scene recovery", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup(supported = true) {
    const remount = vi.fn(), fallback = vi.fn();
    const recovery = new SceneRecovery({ supported: () => supported, remount, fallback }, { now: Date.now, setTimeout, clearTimeout });
    return { recovery, remount, fallback };
  }

  it("waits 350ms per error, stops on the fourth and frees attempts on a rolling minute", () => {
    const { recovery, remount, fallback } = setup();
    for (let i = 0; i < 3; i++) {
      recovery.sceneError();
      expect(fallback).toHaveBeenLastCalledWith(true);
      vi.advanceTimersByTime(349);
      expect(remount).toHaveBeenCalledTimes(i);
      vi.advanceTimersByTime(1);
      expect(remount).toHaveBeenCalledTimes(i + 1);
    }
    recovery.sceneError();
    expect(fallback).toHaveBeenLastCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000 - 3 * 350);
    expect(remount).toHaveBeenCalledTimes(3);
    recovery.sceneError();
    vi.advanceTimersByTime(350);
    expect(remount).toHaveBeenCalledTimes(4);
  });

  it("stays in fallback without WebGL", () => {
    const { recovery, fallback, remount } = setup(false);
    recovery.sceneError();
    expect(fallback).toHaveBeenCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(remount).not.toHaveBeenCalled();
  });

  it("lets the browser restore in place without spending any of the three remounts", () => {
    const { recovery, remount, fallback } = setup();
    recovery.contextLost();
    vi.advanceTimersByTime(1799);
    recovery.contextRestored();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1800);
    expect(remount).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) {
      recovery.contextLost();
      vi.advanceTimersByTime(1799);
      expect(remount).toHaveBeenCalledTimes(i);
      vi.advanceTimersByTime(1);
      expect(remount).toHaveBeenCalledTimes(i + 1);
    }
    recovery.sceneError();
    expect(fallback).toHaveBeenLastCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a boundary error supersedes context loss even if the old canvas reports restoration", () => {
    const { recovery, remount } = setup();
    recovery.contextLost();
    recovery.sceneError();
    recovery.contextRestored();
    vi.advanceTimersByTime(350);
    expect(remount).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["sceneError", "contextLost"] as const)("cancels %s on dispose", (event) => {
    const { recovery, remount } = setup();
    recovery[event]();
    recovery.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.runAllTimers();
    expect(remount).not.toHaveBeenCalled();
  });
});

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
  let sceneYeet: ((onLaunch: (n: number, ids: string[]) => void) => void) | null = null;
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
    const sceneCalls: ((n: number, ids: string[]) => void)[] = [];
    sceneYeet = (cb) => void sceneCalls.push(cb);
    const r = make();
    r.qrSnapped(true, true);
    vi.advanceTimersByTime(5000);
    expect(launches).toEqual([]);
    expect(sceneCalls).toHaveLength(1);
    sceneCalls[0]!(3, ["a", "b", "c"]);
    expect(launches).toEqual([3]);
  });

  it("a snapped state without the yeet flag (already snapped) launches nothing", () => {
    const r = make();
    r.qrSnapped(true, false);
    vi.advanceTimersByTime(5000);
    expect(launches).toEqual([]);
  });
});

describe("D-25 /tv music", () => {
  it("follows the phase and falls silent while the GM mutes the TV", () => {
    const act4 = { phase: "act4_save_2026", step: "intro" } as unknown as ShowStateSnapshot;
    expect(tvMusicMood(null, false)).toBe("lobby");
    expect(tvMusicMood(act4, false)).toBe("mission");
    expect(tvMusicMood(act4, true)).toBeNull();
  });

  it("muting the TV during the Finale still credits “Winner Winner!”, and the lobby credits “Local Forecast”", () => {
    const finale = { phase: "finale_awards", step: "awards" } as unknown as ShowStateSnapshot;
    expect(tvMusicMood(finale, true)).toBeNull();
    expect(tvCreditMood(finale)).toBe("finale");
    expect(shortCredit(tvCreditMood(finale))).toContain("Winner Winner!");
    expect(shortCredit(tvCreditMood(null))).toContain("Local Forecast");
    const lobby = { phase: "lobby", step: "idle" } as unknown as ShowStateSnapshot;
    expect(shortCredit(tvCreditMood(lobby))).toContain("Local Forecast");
  });

  it("credits every track with title, author, source and the CC BY 4.0 link", () => {
    expect(shortCredit("finale")).toBe("“Winner Winner!” — Kevin MacLeod (incompetech.com) · CC BY 4.0");
    const all = allCredits();
    for (const t of ["Local Forecast", "Funkorama", "Electro Cabello", "Winner Winner!", "Kevin MacLeod", "incompetech.com", "creativecommons.org/licenses/by/4.0/"]) expect(all).toContain(t);
    expect(all).not.toMatch(/mixkit/i);
  });

  it("credits the CC BY 4.0 sound effects on screen too (issue #54)", () => {
    const all = allCredits();
    for (const t of ["Sound effects:", "“Danse Macabre - Big Hit 1”", "“Der Kleber Sting”", "Kevin MacLeod (incompetech.com)", "creativecommons.org/licenses/by/4.0/"]) expect(all).toContain(t);
    // CC0 clips need no on-screen credit, and none of them is named as if it were CC BY.
    expect(all).not.toMatch(/Truck Horn|Flatulence|Gastric/);
  });
});

describe("/tv live Hot Seat picks (D-26)", () => {
  it("counts the live picks the server sends during an open Hot Seat vote, and nothing otherwise", () => {
    expect(livePickCount(null)).toBe(0);
    expect(livePickCount({ phase: "lobby", step: "idle", version: 0, scores: {} })).toBe(0);
    const vote = {
      phase: "act3_hot_seat",
      step: "vote",
      version: 4,
      scores: {},
      livePicks: { ann: { kind: "choice", choiceId: "c0" }, bob: { kind: "choice", choiceId: "c1" } },
    } as unknown as ShowStateSnapshot;
    expect(livePickCount(vote)).toBe(2);
  });
});

describe("/tv deck tier from the expected roster (D-26 expectedPlayers)", () => {
  const seat = (memberId: string, isGuest = false) => ({ memberId, isGuest });
  const roster = (n: number) => Array.from({ length: n }, (_, i) => ({ memberId: `m${i}` }));

  it("a 28-person roster with only 2 phones in picks the grand deck tier, not the base one", () => {
    const room = { rosterChoices: roster(28), players: [seat("m0"), seat("m1")] } as unknown as Parameters<typeof expectedPlayers>[0];
    const expected = expectedPlayers(room);
    expect(expected).toBe(28);
    expect(deckScaleFor(Math.max(2, expected ?? 0))).toBe(deckScaleFor(28));
    expect(deckScaleFor(28)).toBeGreaterThan(deckScaleFor(2));
  });

  it("counts seated guests on top of the roster, and nothing before the first snapshot", () => {
    const room = { rosterChoices: roster(8), players: [seat("m0"), seat("g1", true), seat("g2", true)] } as unknown as Parameters<typeof expectedPlayers>[0];
    expect(expectedPlayers(room)).toBe(10);
    expect(expectedPlayers(null)).toBeUndefined();
  });
});

describe("/tv lobby roster dock compaction (dockSeats)", () => {
  const seats = (n: number, online: (i: number) => boolean) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, connected: online(i) }));

  it("a roster that fits keeps every chip in roster order and no badge", () => {
    const all = seats(DOCK_MAX_CHIPS, (i) => i % 2 === 0);
    expect(dockSeats(all)).toEqual({ shown: all, extra: 0 });
  });

  it("28 seats: at most 8 chips, who is here first, and the rest in the +N more badge", () => {
    const all = seats(28, (i) => i === 3 || i === 20 || i === 27);
    const { shown, extra } = dockSeats(all);
    expect(shown).toHaveLength(DOCK_MAX_CHIPS);
    expect(extra).toBe(20);
    expect(shown.slice(0, 3).map((s) => s.id)).toEqual(["m3", "m20", "m27"]);
    expect(shown.slice(3).every((s) => !s.connected)).toBe(true);
    expect(shown.length + extra).toBe(all.length);
  });
});

describe("/tv compact roster dock layout (TvLobby.css)", () => {
  const css = readFileSync(new URL("./TvLobby.css", import.meta.url), "utf8");
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };

  it("lays the 8 chips out as exactly two rows of shrinkable columns", () => {
    expect(DOCK_MAX_CHIPS / DOCK_COLUMNS).toBe(2);
    const grid = rule(".rr-tv-dock.is-compact .rr-tv-dock-chips");
    expect(grid).toContain("display: grid");
    expect(grid).toContain(`grid-template-columns: repeat(${DOCK_COLUMNS}, minmax(0, max-content))`);
    expect(grid).toContain("min-width: 0");
  });

  it("ellipsizes long names on one line instead of wrapping a chip", () => {
    const chip = rule(".rr-tv-dock.is-compact .rr-tv-seat");
    expect(chip).toContain("min-width: 0");
    expect(chip).toContain("max-width: 100%");
    const name = rule(".rr-tv-dock.is-compact .rr-tv-seat-name");
    for (const d of ["min-width: 0", "overflow: hidden", "text-overflow: ellipsis", "white-space: nowrap"]) expect(name).toContain(d);
  });

  it("keeps `+N more` outside every clip: the dock never wraps, caps its height or hides overflow, and the badge never shrinks", () => {
    const dock = rule(".rr-tv-dock.is-compact");
    expect(dock).toContain("flex-wrap: nowrap");
    expect(dock).not.toMatch(/max-height|overflow/);
    expect(rule(".rr-tv-dock-more")).toContain("flex: none");
  });
});

describe("D-28 screen splat (splatsFor + TvLobby.css)", () => {
  const player = (memberId: string, name: string) =>
    ({ memberId, name, connected: true, isGuest: false, avatar: { bodyColor: "coral", hat: "none" } }) as unknown as import("@rewind-rumble/protocol").LobbyPlayer;
  const players = [player("a", "Grandma Rose"), player("b", "Sam"), player("c", "Uncle Leo")];

  it("splats at most two launched faces, in launch order, skipping seats the room no longer has", () => {
    expect(MAX_SPLATS).toBe(2);
    expect(splatsFor(["c", "gone", "a", "b"], players, 1).map((s) => s.name)).toEqual(["Uncle Leo", "Grandma Rose"]);
    expect(splatsFor([], players, 2)).toEqual([]);
    const keys = [...splatsFor(["a", "b"], players, 3), ...splatsFor(["a", "b"], players, 4)].map((s) => s.key);
    expect(new Set(keys).size).toBe(4);
  });

  it("the splats live on the left / bottom-left glass", () => {
    const css = readFileSync(new URL("./TvLobby.css", import.meta.url), "utf8");
    const rule = (sel: string) => new RegExp(`${sel.replace(/[.]/g, "\.")} \{([^}]*)\}`).exec(css)?.[1] ?? "";
    for (const sel of [".rr-tv-splat.is-0", ".rr-tv-splat.is-1"]) {
      expect(rule(sel)).toMatch(/left:/);
      expect(rule(sel)).not.toMatch(/right:/);
      expect(rule(sel)).toMatch(/bottom:/);
    }
    expect(rule(".rr-tv-splats")).toMatch(/pointer-events: none/);
  });
});

describe("D-28 SPLAT! under prefers-reduced-motion is a still, fully opaque sticker (TvLobby.css)", () => {
  const css = readFileSync(new URL("./TvLobby.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const SPLAT_PARTS = [".rr-tv-splat", ".rr-tv-splat-burst", ".rr-tv-splat-word", ".rr-tv-splat-face", ".rr-tv-splat-dizzy"];

  /** Declarations each splat part gets inside `@media (prefers-reduced-motion: reduce)` blocks (later wins). */
  function reducedMotionDecls(part: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const media of css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{\n([\s\S]*?)\n\}/g)) {
      for (const r of media[1]!.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const selectors = r[1]!.split(",").map((x) => x.trim());
        if (!selectors.includes(part)) continue;
        for (const d of r[2]!.matchAll(/([\w-]+):\s*([^;]+);/g)) out.set(d[1]!, d[2]!.trim());
      }
    }
    return out;
  }

  /** Opacity of a keyframes block's `100%` (or `to`) frame, 1 when it sets none. */
  function finalOpacity(name: string): number {
    const kf = new RegExp(String.raw`@keyframes ${name} \{([\s\S]*?)\n\}`).exec(css)?.[1];
    expect(kf, `@keyframes ${name}`).toBeDefined();
    let opacity = 1;
    for (const f of kf!.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const stops = f[1]!.split(",").map((x) => x.trim());
      const o = /opacity:\s*([\d.]+)/.exec(f[2]!)?.[1];
      if (o !== undefined && (stops.includes("100%") || stops.includes("to"))) opacity = Number(o);
    }
    return opacity;
  }

  it("the design system still collapses every rr-* animation to 1ms, so a keyframed fade would sit on its last frame", () => {
    const ds = readFileSync(new URL("../../../../packages/design-system/src/components.css", import.meta.url), "utf8");
    expect(ds).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\[class\*=" rr-"\][\s\S]*?animation-duration: 1ms !important/);
  });

  for (const part of SPLAT_PARTS) {
    it(`${part}: no animation and opacity 1, so it is visible for the whole time SplatGag keeps it mounted`, () => {
      const d = reducedMotionDecls(part);
      expect(d.get("animation"), `${part} animation`).toBe("none");
      expect(d.get("opacity"), `${part} opacity`).toBe("1");
      for (const prop of d.keys()) expect(prop, `${part} sets no animation-* longhand`).not.toMatch(/^animation-/);
      // What the viewer actually sees once the global 1ms rule has run: the last keyframe of whatever animation is
      // left, or the declared opacity when there is none. Must be fully opaque.
      const name = d.get("animation")!.split(/\s+/)[0]!;
      const shown = name === "none" ? Number(d.get("opacity")) : finalOpacity(name);
      expect(shown, `${part} resting opacity under reduced motion`).toBe(1);
    });
  }

  it("nothing moves or scales: the slide, squish and burst transforms are reset", () => {
    for (const part of [".rr-tv-splat", ".rr-tv-splat-burst", ".rr-tv-splat-face"]) expect(reducedMotionDecls(part).get("transform"), part).toBe("none");
  });

  it("the old fade-only keyframes are gone (rr-splat-still faded to 0 at 100%)", () => {
    expect(css).not.toMatch(/rr-splat-still/);
  });
});

describe("D-28 SPLAT! clears the moment the QR is released (SplatGag)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const face = (key: number): ScreenSplat => ({ key, memberId: `m${key}`, name: `P${key}`, avatar: { bodyColor: "coral", hat: "none" } as ScreenSplat["avatar"] });

  it("releasing right after a launch wipes the glass at once and cancels the pending clear", () => {
    const shown: ScreenSplat[][] = [];
    const gag = new SplatGag((s) => void shown.push(s));
    gag.qrSnapped(true);
    gag.show([face(1)]);
    expect(shown.at(-1)).toHaveLength(1);
    vi.advanceTimersByTime(120);
    gag.qrSnapped(false);
    expect(shown.at(-1)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    // Snap again: nothing stale comes back, and the old timer never fires into the new snap.
    gag.qrSnapped(true);
    const before = shown.length;
    vi.advanceTimersByTime(SPLAT_MS * 2);
    expect(shown.length).toBe(before);
  });

  it("the next snap's launch shows only its own faces, for its own full run", () => {
    const shown: ScreenSplat[][] = [];
    const gag = new SplatGag((s) => void shown.push(s));
    gag.qrSnapped(true);
    gag.show([face(1)]);
    gag.qrSnapped(false);
    gag.qrSnapped(true);
    gag.show([face(2)]);
    expect(shown.at(-1)!.map((s) => s.key)).toEqual([2]);
    vi.advanceTimersByTime(SPLAT_MS - 1);
    expect(shown.at(-1)!.map((s) => s.key)).toEqual([2]);
    vi.advanceTimersByTime(1);
    expect(shown.at(-1)).toEqual([]);
  });

  it("a launch reported after the release splats nobody", () => {
    const shown: ScreenSplat[][] = [];
    const gag = new SplatGag((s) => void shown.push(s));
    gag.qrSnapped(true);
    gag.qrSnapped(false);
    gag.show([face(3)]);
    expect(shown).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("D-28 SPLAT! layout: never over the snapped QR card or its quiet zone, at any TV size (TvLobby.css)", () => {
  const rawCss = readFileSync(new URL("./TvLobby.css", import.meta.url), "utf8");
  const css = rawCss.replace(/\r\n/g, "\n");
  const body = (sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/[.]/g, "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const decl = (sel: string, prop: string) => new RegExp(`(?:^|;|\\n)\\s*${prop}:\\s*([^;]+);`).exec(body(sel))?.[1]?.trim() ?? "";
  const vars: Record<string, string> = {};
  for (const m of body(".rr-tv-splats").matchAll(/(--[\w-]+):\s*([^;]+);/g)) vars[m[1]!] = m[2]!.trim();

  /** Evaluates a CSS length (calc / min / max / clamp / var, px and viewport units) to px at a W x H viewport. */
  function px(expr: string, W: number, H: number): number {
    let e = expr;
    for (let i = 0; i < 8 && e.includes("var("); i++) e = e.replace(/var\((--[\w-]+)\)/g, (_, n: string) => `(${vars[n]})`);
    const unit = { px: 1, vw: W / 100, vh: H / 100, vmin: Math.min(W, H) / 100 } as const;
    e = e
      .replace(/(\d*\.?\d+)(px|vmin|vw|vh)/g, (_, n: string, u: keyof typeof unit) => `(${n}*${unit[u]})`)
      .replace(/calc\(/g, "(")
      .replace(/(?<![\w.])min\(/g, "M.min(")
      .replace(/(?<![\w.])max\(/g, "M.max(")
      .replace(/(?<![\w.])clamp\(/g, "C(");
    expect(e).toMatch(/^[\d\s.()*/+\-,MCminax]+$/);
    return new Function("M", "C", `return ${e};`)(Math, (lo: number, v: number, hi: number) => Math.max(lo, Math.min(v, hi))) as number;
  }

  /** Viewports the gag shows on: square (640x640) and every common TV / desktop shape. */
  const LAYOUTS = [
    [640, 640],
    [800, 600],
    [1024, 768],
    [1280, 720],
    [1366, 768],
    [1920, 1080],
    [3840, 2160],
  ] as const;

  /**
   * How far left of centre the snapped Moon medallion reaches, as a share of the shorter view side: its leftmost
   * vertex (the card's ink outline, or a rim decor star if one reached further) at the flat pose's scale, where
   * the SLAB-wide card fills FLAT_FILL of the shorter side. The decor springs in with an easeOutBack overshoot.
   */
  const medallionReach = (() => {
    const card = cardGeometry();
    card.computeBoundingBox();
    const decor = moonFrameDecorGeometry();
    decor.computeBoundingBox();
    const overshoot = Math.max(...Array.from({ length: 101 }, (_, i) => frameDecorScale(i / 100)));
    const left = Math.min(card.boundingBox!.min.x, decor.boundingBox!.min.x * overshoot + FRAME_DECOR_PIVOT[0]);
    return (-left / SLAB) * FLAT_FILL;
  })();

  it("the shape the splats avoid is the real snapped Moon medallion (rim and ink outline), not just the QR card", () => {
    expect(medallionReach).toBeGreaterThan(FLAT_FILL / 2);
    expect(Number(/^([\d.]+)vmin$/.exec(vars["--rr-moon-half"]!)?.[1]) / 100).toBeGreaterThanOrEqual(medallionReach);
    expect(vars["--rr-splat-gutter"]).toBe("calc(50vw - var(--rr-moon-half))");
  });

  it("art is clipped to each splat's box and tilts at most 8deg, so the box plus 7% a side bounds everything drawn", () => {
    expect(decl(".rr-tv-splat", "contain")).toBe("paint");
    const slide = /@keyframes rr-splat-slide \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    const tilts = [...slide.matchAll(/rotate\((-?[\d.]+)deg\)/g)].map((m) => Math.abs(Number(m[1])));
    expect(tilts.length).toBeGreaterThan(0);
    expect(Math.max(...tilts)).toBeLessThanOrEqual(8);
    // A square tilted 8deg spans side * (cos 8 + sin 8) = 1.129 side: 0.065 side beyond each edge.
    expect(Math.cos(Math.PI / 22.5) + Math.sin(Math.PI / 22.5)).toBeLessThan(1.14);
  });

  for (const [W, H] of LAYOUTS) {
    it(`${W}x${H}: both splats sit wholly in the left gutter, clear of the Moon medallion`, () => {
      const moonLeft = W / 2 - medallionReach * Math.min(W, H);
      expect(px(vars["--rr-splat-gutter"]!, W, H)).toBeLessThanOrEqual(moonLeft);
      const side = px(vars["--rr-splat"]!, W, H);
      expect(side).toBeGreaterThanOrEqual(60);
      for (const sel of [".rr-tv-splat.is-0", ".rr-tv-splat.is-1"]) {
        const left = px(decl(sel, "left"), W, H);
        const [x0, x1] = [left - side * 0.07, left + side * 1.07];
        expect(x0).toBeGreaterThanOrEqual(0);
        expect(x1, `${sel} right edge ${x1.toFixed(1)}px vs medallion ${moonLeft.toFixed(1)}px`).toBeLessThan(moonLeft - 6);
      }
    });
  }

  /** The splat gag's hide rule (`display: none` on `.rr-tv-splats`), evaluated at a W x H viewport. */
  const hide = /@media \(aspect-ratio < (\d+)\) \{\s*\.rr-tv-splats \{\s*display: none;/.exec(css);
  const hidden = (W: number, H: number) => W / H < Number(hide?.[1]);

  it("on any portrait screen (taller than wide: no room beside the card) the gag is skipped", () => {
    expect(hide).not.toBeNull();
    for (const [W, H] of [[512, 640], [1079, 1080], [600, 800], [360, 640], [720, 1280], [639, 640]] as const) expect(hidden(W, H), `${W}x${H}`).toBe(true);
  });

  it("a square or wider screen keeps the gag (and the layout checks above cover each of those sizes)", () => {
    for (const [W, H] of LAYOUTS) expect(hidden(W, H), `${W}x${H}`).toBe(false);
  });
});

describe("/tv room mute reaches comedy presses still waiting to sound (Codex #60 edge review)", () => {
  const recorder = () => {
    const calls: Array<[string, () => boolean]> = [];
    const play = (name: string, opts?: { canSound?: () => boolean }) => void calls.push([name, opts?.canSound ?? (() => true)]);
    return { calls, play };
  };

  it("skips a press while the room is muted, and hands the engine a gate it re-checks at start time", () => {
    const mute = new TvMuteGate();
    const { calls, play } = recorder();
    mute.observe(true);
    playTvSfx("airhorn", mute, play);
    expect(calls).toEqual([]);
    mute.observe(false);
    playTvSfx("airhorn", mute, play);
    expect(calls).toHaveLength(1);
    const gate = calls[0]![1];
    expect(gate()).toBe(true);
    // The GM mutes before the Air Horn's clip has decoded: the held press must not sound.
    mute.observe(true);
    expect(gate()).toBe(false);
  });

  it("keeps a press cancelled once the GM muted, even if they unmute before its clip decodes (Codex #60 round 3)", () => {
    const mute = new TvMuteGate();
    const { calls, play } = recorder();
    mute.observe(false);
    playTvSfx("airhorn", mute, play);
    mute.observe(true);
    mute.observe(false);
    // Repeated snapshots with the same state change nothing.
    mute.observe(false);
    playTvSfx("rimshot", mute, play);
    // Both clips decode now: only the press made after the unmute may sound (and duck the music).
    expect(calls.map(([name, canSound]) => [name, canSound()])).toEqual([
      ["airhorn", false],
      ["rimshot", true],
    ]);
  });
});

describe("DER-111: the Goal Bingo row boom names its take and still obeys the TV mute", () => {
  it("passes the take through, and a muted TV plays nothing", () => {
    const calls: Array<[string, { canSound?: () => boolean; take?: string } | undefined]> = [];
    const play = (name: string, opts?: { canSound?: () => boolean; take?: string }) => void calls.push([name, opts]);
    const mute = new TvMuteGate();
    mute.observe(false);
    playTvSfx("boom", mute, play, { take: "boom-redlib-r09-53", volume: 0.35 });
    expect(calls.map(([n, o]) => [n, o?.take, (o as { volume?: number })?.volume, o?.canSound?.()])).toEqual([["boom", "boom-redlib-r09-53", 0.35, true]]);
    mute.observe(true);
    playTvSfx("boom", mute, play, { take: "boom-redlib-r09-53" });
    expect(calls).toHaveLength(1);
  });
});

describe("/tv join QR (#131)", () => {
  it("every QR and join line encodes the server's joinUrl verbatim (the public link + room code when set), never a URL the TV builds", () => {
    const tv = readFileSync(new URL("./TvLobby.tsx", import.meta.url), "utf8");
    const qrInputs = [...tv.matchAll(/<MiniQr text=\{([^}]+)\}/g)].map((m) => m[1]);
    expect(qrInputs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(qrInputs)).toEqual(new Set(["room.joinUrl"]));
    expect([...tv.matchAll(/joinUrl=\{([^}]+)\}/g)].map((m) => m[1])).toEqual(["room.joinUrl"]);
    expect(tv).not.toMatch(/location\.(host|origin).*play/);
  });
});

describe("DER-16 lobby music credits: a slim collapsible line, not a heavy block", () => {
  const html = renderToStaticMarkup(createElement(MusicCredits));
  const css = readFileSync(new URL("./TvLobby.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const body = (sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/[.[\]]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";

  it("starts collapsed: a <details> whose summary keeps the CC BY 4.0 attribution on screen", () => {
    expect(html).toMatch(/^<details class="rr-tv-music-credits-all" data-testid="tv-music-credits-all">/);
    expect(html).not.toMatch(/<details[^>]* open/);
    const summary = /<summary[^>]*>([\s\S]*?)<\/summary>/.exec(html)?.[1] ?? "";
    expect(summary).toContain("CC BY 4.0");
    expect(summary).toContain("Kevin MacLeod");
  });

  it("still carries every track's full TASL attribution (one click away)", () => {
    for (const t of ["Local Forecast", "Funkorama", "Electro Cabello", "Winner Winner!", "creativecommons.org/licenses/by/4.0"]) expect(html).toContain(t);
  });

  it("the collapsed pill is slim solid paper (art bible: no translucency), the summary a pointer", () => {
    const pill = body(".rr-tv-music-credits-all");
    expect(pill).toMatch(/background: var\(--tv-cream, #fff8ee\)/);
    expect(pill).toMatch(/padding: 2px 10px/);
    expect(pill).toMatch(/border-radius: 999px/);
    expect(body(".rr-tv-music-credits-all > summary")).toMatch(/cursor: pointer/);
    expect(body(".rr-tv-music-credits-all[open]")).toMatch(/border-radius: 12px/);
  });
});

it("caps and expires glass splats and cancels in-flight impacts on snap", () => {
  vi.useFakeTimers();
  try {
    const render = vi.fn(), impact = vi.fn();
    const glass = new TomatoGlass(render);
    glass.lob("Maya", false, impact);
    vi.advanceTimersByTime(319);
    expect(impact).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(impact).toHaveBeenCalledOnce();
    for (let i = 0; i < 9; i++) glass.lob(String(i), true, impact);
    expect(render.mock.lastCall![0]).toHaveLength(8);
    vi.advanceTimersByTime(3200);
    expect(render).toHaveBeenLastCalledWith([]);
    glass.lob("pending", false, impact);
    glass.snap(true);
    expect(glass.lob("blocked", true, impact)).toBe(false);
    glass.snap(false);
    vi.runAllTimers();
    expect(impact).toHaveBeenCalledTimes(10);
  } finally {
    vi.useRealTimers();
  }
});

describe("TV lobby scrapbook", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders an empty reel as nothing and shows the first dated photo with controls", () => {
    const photo = { id: "one", url: "/api/room/media/one/file", caption: "Snow day", happenedAt: "2026-01-01" };
    expect(renderToStaticMarkup(createElement(LobbyScrapbook, { photos: [] }))).toBe("");
    const html = renderToStaticMarkup(createElement(LobbyScrapbook, { photos: [photo, { ...photo, id: "two" }] }));
    for (const text of [photo.url, photo.caption, "Jan 2026", "2026 Scrapbook · 1 / 2", "Prev", "Pause", "Next"]) expect(html).toContain(text);
  });

  it("skips demo requests, silently handles failures and retries on a fresh load", async () => {
    const location = { search: "?demo=1" };
    vi.stubGlobal("window", { location, sessionStorage: null });
    const request = vi.fn().mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ photos: [{ id: "new" }] }) });
    vi.stubGlobal("fetch", request);
    const { signal } = new AbortController();
    expect(await loadScrapbook(signal)).toEqual([]);
    expect(request).not.toHaveBeenCalled();
    location.search = "";
    expect(await loadScrapbook(signal)).toEqual([]);
    expect(await loadScrapbook(signal)).toEqual([{ id: "new" }]);
    expect(request).toHaveBeenCalledWith("/api/room/scrapbook", { signal, cache: "no-store" });
  });
});
