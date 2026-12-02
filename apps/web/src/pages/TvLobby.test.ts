import { describe, expect, it } from "vitest";
import { tvChrome } from "./TvLobby";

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
