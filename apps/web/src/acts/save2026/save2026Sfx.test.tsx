/**
 * DER-74: a nailed Sync Squad task chimes a short synth fuel-up, never the recorded applause clip (Derek found the
 * clapping on every 1/6, 2/6, 3/6… grating). The TV's effects can't run under `renderToStaticMarkup`, so this file
 * swaps in a `useEffect` that runs at render and a `useRef` that persists across renders by call order: two renders
 * of the same tree then behave like one mounted TV seeing the task count tick up.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoopState, LobbySnapshot } from "@rewind-rumble/protocol";
import { SFX_NAMES, sfxEngine } from "@rewind-rumble/design-system";
import { Save2026TvStage } from "./index";
import type { Save2026Show } from "./types";

const hooks = vi.hoisted(() => ({ refs: [] as Array<{ current: unknown }>, i: 0 }));

vi.mock("react", async (orig) => {
  const R = await orig<typeof import("react")>();
  const useRef = (init: unknown) => (hooks.refs[hooks.i++] ??= { current: init });
  const useEffect = (fn: () => void) => void fn();
  return { ...R, default: { ...R, useRef, useEffect }, useRef, useEffect };
});

function coop(over: Partial<CoopState>): CoopState {
  return {
    orders: [],
    missionVisit: 1,
    fuel: 0,
    fuelTarget: 100,
    tasksDone: 0,
    tasksMissed: 0,
    tasksToFill: 6,
    tank: "filling",
    power: 0,
    stability: 0,
    switchboardCleared: false,
    switchboardForced: false,
    vaultCharge: 0,
    vaultTarget: 60,
    vaultCharged: false,
    launched: false,
    launchForced: false,
    contributorSeatIds: [],
    ...over,
  };
}

function render(state: Partial<CoopState>) {
  const show: Save2026Show = { phase: "act4_save_2026", step: "stage1_switchboard", coopState: coop(state), version: 7, scores: {} };
  const snapshot = { eventTitle: "Rewind Rumble", year: 2026, phase: "act-4-coop", paused: false, tvMuted: false, qrSnapped: false, joinUrl: "", players: [], rosterChoices: [], showState: show } as unknown as LobbySnapshot;
  hooks.i = 0;
  renderToStaticMarkup(<Save2026TvStage show={show} snapshot={snapshot} membersById={{}} reactions={[]} />);
}

describe("DER-74: Act 4 Shared Orders fuel-up chime", () => {
  const played: string[] = [];
  beforeEach(() => {
    hooks.refs = [];
    played.length = 0;
    vi.spyOn(sfxEngine, "play").mockImplementation((name) => void played.push(name));
  });
  afterEach(() => vi.restoreAllMocks());

  it("each nailed task (1/6, 2/6, 3/6…) plays the fuel-up chime, never applause", () => {
    render({ tasksDone: 0 });
    expect(played).toEqual([]); // never on mount
    for (const done of [1, 2, 3]) render({ tasksDone: done, fuel: done * 16 });
    expect(played).toEqual(["fuelUp", "fuelUp", "fuelUp"]);
    expect(played).not.toContain("applause");
  });

  it("a re-render with no new task stays quiet; a sputter still toots", () => {
    render({ tasksDone: 2 });
    render({ tasksDone: 2 });
    expect(played).toEqual([]);
    render({ tasksDone: 2, tasksMissed: 1 });
    expect(played).toEqual(["toot"]);
  });

  it("fuelUp is a synth UI voice in the shared engine (no recorded clip, no clapping)", () => {
    expect(SFX_NAMES).toContain("fuelUp");
  });
});
