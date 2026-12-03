import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { allCredits, DOCK_COLUMNS, dockSeats, DOCK_MAX_CHIPS, expectedPlayers, livePickCount, MAX_SPLATS, shortCredit, splatsFor, tvChrome, tvCreditMood, tvMusicMood } from "./TvLobby";
import { deckScaleFor } from "../kit3d/Island";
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

  it("the splats live on the left / bottom-left glass and respect prefers-reduced-motion", () => {
    const css = readFileSync(new URL("./TvLobby.css", import.meta.url), "utf8");
    const rule = (sel: string) => new RegExp(`${sel.replace(/[.]/g, "\.")} \{([^}]*)\}`).exec(css)?.[1] ?? "";
    for (const sel of [".rr-tv-splat.is-0", ".rr-tv-splat.is-1"]) {
      expect(rule(sel)).toMatch(/left:/);
      expect(rule(sel)).not.toMatch(/right:/);
      expect(rule(sel)).toMatch(/bottom:/);
    }
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.rr-tv-splat/);
    expect(rule(".rr-tv-splats")).toMatch(/pointer-events: none/);
  });
});
