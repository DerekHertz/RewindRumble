import { clipEnding } from "../hotSeat/model";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlayActProps, TvActProps } from "../types";
import { act2Frozen, act2Reveal, room } from "../receipts/testFixtures";
import { CLIP_SIGNAL_EVENT, type ClipSignal } from "../../kit3d/sets/cue";
import { clipAudible, clipPaused, clipStopHandler, clipStopped, type ClipState, type ClipVideo, formatFreezeAt, FreezeFramePlayView, FreezeFrameTvStage, runLeadIn, signalClip } from "./index";

type Show = TvActProps<"act2_freeze_frame">["show"];
const asAct2 = <S,>(s: S) => s as unknown as Show;
const tv = (show: Show) => renderToStaticMarkup(<FreezeFrameTvStage show={show} snapshot={room(show)} membersById={{}} reactions={[]} />);
const clip = { mediaId: "v", kind: "video" as const, url: "/api/gm/media/v/file", freezeAtSec: 4.5 };

describe("formatFreezeAt", () => {
  it("reads like a timestamp", () => {
    expect(formatFreezeAt(4.5)).toBe("4.5s");
    expect(formatFreezeAt(12)).toBe("12s");
    expect(formatFreezeAt(65)).toBe("1:05");
  });
});

describe("Freeze Frame TV stage", () => {
  it("frozen: loads the clip paused at freezeAtSec with the badge", () => {
    const html = tv(asAct2(act2Frozen({ media: clip })));
    expect(html).toMatch(/<video[^>]*src="\/api\/gm\/media\/v\/file"/);
    expect(html).toContain('data-playing="false"');
    expect(html).toContain("PAUSED AT 4.5s — WHAT HAPPENS NEXT?");
    expect(html).toContain('Write what happens next on your phone!');
  });

  it("frozen: a photo or a built-in scene still gets a frame and a badge", () => {
    const still = tv(asAct2(act2Frozen({ media: { mediaId: "p", kind: "photo", url: "/api/gm/media/p/file" } })));
    expect(still).toContain('class="rr-cinema-still"');
    expect(still).toContain("PAUSED — WHAT HAPPENS NEXT?");
    const tape = tv(asAct2(act2Frozen({ body: "Grandpa reaches for the last slice…" })));
    expect(tape).toContain('data-media="tape"');
    expect(tape).toContain("Grandpa reaches for the last slice…");
  });

  it("frozen: never claims the clip is rolling before playback starts", () => {
    const html = tv(asAct2(act2Frozen({ media: clip })));
    expect(html).toContain('data-clip-state="loading"');
    expect(html).not.toContain("ROLLING!");
  });

  it("unfrozen reveal: says ROLLING! only once the clip plays, and shows the winner, authors and votes", () => {
    const html = tv(asAct2(act2Reveal({ media: clip })));
    expect(html).toContain('data-playing="true"');
    expect(html).toContain("UNFREEZING…");
    expect(html).not.toContain("ROLLING!");
    expect(html).toContain('data-crowned="true"');
    expect(html).toContain("1 vote");
    expect(html).toContain("Clip from Jo");
    expect(html).toContain("The dog steals the cake");
  });
});

describe("Freeze Frame phone view", () => {
  const phone = (simpleMode: boolean) => {
    const show = asAct2(act2Frozen()) as PlayActProps<"act2_freeze_frame">["show"];
    return renderToStaticMarkup(<FreezeFramePlayView show={show} snapshot={room(show)} seatId="m-sam" simpleMode={simpleMode} acceptedRoundId={null} sendShow={() => true} />);
  };

  it("takes only predictions, in either mode", () => {
    for (const simple of [true, false]) {
      const html = phone(simple);
      expect(html).toContain(`data-simple="${simple}"`);
      expect(html).toMatch(/<input[^>]*id="rr-hsp-fs-text"/);
      expect(html).not.toMatch(/<input[^>]*maxLength/i);
      const full = "\u{1f602}".repeat(140);
      expect(clipEnding(full + "!", 140)).toBe(full);
      expect(html).not.toContain("rr-choices__cell");
      expect(html).toContain("0 / 140");
    }
  });
});

describe("Freeze Frame clip → show music duck (D-25)", () => {
  it("the duck holds only while the clip is audible", () => {
    expect(clipAudible("lead-in")).toBe(true);
    expect(clipAudible("rolling")).toBe(true);
    for (const s of ["loading", "frozen", "blocked", "broken", "ended", "stopped"] as ClipState[]) expect(clipAudible(s)).toBe(false);
  });

  it("a reveal roll that ends or pauses is no longer audible, so the music swells back", () => {
    expect(clipStopped("rolling", true)).toBe("ended");
    expect(clipStopped("rolling", false)).toBe("stopped");
    expect(clipAudible(clipStopped("rolling", true))).toBe(false);
    expect(clipAudible(clipStopped("rolling", false))).toBe(false);
  });

  it("the lead-in's own pause on the freeze frame (and every other state) is left to its guard", () => {
    for (const s of ["loading", "lead-in", "frozen", "blocked", "broken", "ended", "stopped"] as ClipState[]) {
      expect(clipStopped(s, false)).toBe(s);
      expect(clipStopped(s, true)).toBe(s);
    }
  });

  it("the pause/ended handler reads `ended` before React nulls `currentTarget` and the queued updater runs", () => {
    for (const [ended, next] of [[false, "stopped"], [true, "ended"]] as const) {
      const queued: ((s: ClipState) => ClipState)[] = [];
      const e = { currentTarget: { ended } as { ended: boolean } | null };
      clipStopHandler((u) => queued.push(u))(e as { currentTarget: { ended: boolean } });
      e.currentTarget = null;
      expect(queued).toHaveLength(1);
      const after = queued[0]("rolling");
      expect(after).toBe(next);
      expect(clipAudible(after)).toBe(false);
    }
  });
});

describe("Freeze Frame clip → 3D stage freeze signal", () => {
  it("only a clip really holding its freeze frame counts as paused", () => {
    expect(clipPaused("loading", false)).toBe(false);
    expect(clipPaused("lead-in", false)).toBe(false);
    expect(clipPaused("frozen", false)).toBe(true);
    expect(clipPaused("blocked", false)).toBe(false);
    expect(clipPaused("broken", false)).toBe(true);
    expect(clipPaused("rolling", true)).toBe(false);
    expect(clipPaused("frozen", true)).toBe(false);
  });

  it("a refused autoplay on a 5s lead-in never freezes the reel; the tapped lead-in freezes it at freezeAtSec", async () => {
    const g = globalThis as { window?: unknown };
    const prevWindow = g.window;
    const win = new EventTarget();
    g.window = win;
    const signals: ClipSignal[] = [];
    win.addEventListener(CLIP_SIGNAL_EVENT, (e) => signals.push((e as CustomEvent<ClipSignal>).detail));
    try {
      // The Clip's signal effect: one CLIP_SIGNAL_EVENT per change of `clipPaused(state, playing)` (frozen step).
      const states: ClipState[] = [];
      let last: boolean | undefined;
      const setState = (st: ClipState) => {
        states.push(st);
        const paused = clipPaused(st, false);
        if (paused !== last) signalClip({ roundId: "r-lead", paused });
        last = paused;
      };
      const v: ClipVideo & { paused: boolean } = { currentTime: 0, duration: 12, ended: false, paused: true, pause: () => void (v.paused = true) };
      const queued: (() => void)[] = [];
      const frames = { request: (cb: () => void) => queued.push(cb), cancel: () => {} };
      const tick = (to: number) => {
        v.currentTime = to;
        queued.splice(0).forEach((cb) => cb());
      };
      const settle = () => new Promise((r) => setTimeout(r, 0));

      // The TV has no user gesture yet: play() rejects (`tryPlay` resolves false).
      const stop = runLeadIn(v, 5, () => Promise.resolve(false), setState, frames);
      await settle();
      expect(states).toEqual(["loading", "blocked"]);
      expect(signals.some((x) => x.paused)).toBe(false);
      stop();

      // A tap on the cue re-runs the lead-in, which plays up to (and holds on) freezeAtSec.
      runLeadIn(v, 5, () => ((v.paused = false), Promise.resolve(true)), setState, frames);
      await settle();
      expect(states.at(-1)).toBe("lead-in");
      tick(2.5);
      tick(4.9);
      expect(signals.some((x) => x.paused)).toBe(false);
      tick(5);
      expect(states.at(-1)).toBe("frozen");
      expect(v.paused).toBe(true);
      expect(v.currentTime).toBe(5);
      expect(signals).toEqual([
        { roundId: "r-lead", paused: false },
        { roundId: "r-lead", paused: true },
      ]);
    } finally {
      g.window = prevWindow;
    }
  });
});
