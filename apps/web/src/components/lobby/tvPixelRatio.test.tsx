/**
 * The /tv canvas caps the device pixel ratio at 1.5 (fill rate on a 4K TV). The saved TV journeys
 * run at device scale 1, so only this test sees a high-density display. It renders the real
 * `LobbyScene` with R3F's `<Canvas>` replaced by a stand-in that records the props it was given.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LOBBY_CUE } from "../../kit3d/sets/cue";
import LobbyScene, { type LobbyStageProps } from "./LobbyScene";

type Dpr = number | [number, number] | undefined;
const seen: { dpr?: Dpr } = {};

vi.mock("@react-three/fiber", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-three/fiber")>()),
  Canvas: ({ dpr }: { dpr?: Dpr; children?: ReactNode }) => {
    seen.dpr = dpr;
    return null;
  },
}));

/** The pixel ratio R3F renders at for a `dpr` prop on a display with this `devicePixelRatio`. */
function renderedPixelRatio(dpr: Dpr, devicePixelRatio: number): number {
  if (Array.isArray(dpr)) return Math.min(Math.max(dpr[0], devicePixelRatio), dpr[1]);
  return dpr ?? devicePixelRatio;
}

describe("/tv canvas pixel ratio", () => {
  it("renders at no more than 1.5x on a high-density TV, and at 1x on a standard one", () => {
    (globalThis as { window?: unknown }).window ??= {};
    const props = { players: [], cue: LOBBY_CUE, joinUrl: "http://example.test/play" } as unknown as LobbyStageProps;
    renderToStaticMarkup(<LobbyScene {...props} />);
    expect(seen.dpr).toBeDefined();
    for (const display of [2, 3, 4]) expect(renderedPixelRatio(seen.dpr, display)).toBeLessThanOrEqual(1.5);
    expect(renderedPixelRatio(seen.dpr, 1)).toBe(1);
    expect(renderedPixelRatio(seen.dpr, 1.5)).toBe(1.5);
  });
});
