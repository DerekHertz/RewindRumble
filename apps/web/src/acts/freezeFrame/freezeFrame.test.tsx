import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlayActProps, TvActProps } from "../types";
import { act2Frozen, act2Reveal, room } from "../receipts/testFixtures";
import { clipPaused, formatFreezeAt, FreezeFramePlayView, FreezeFrameTvStage } from "./index";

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
    expect(html).toContain('data-answered="0" data-total="3"');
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

  it("unfrozen reveal: says ROLLING! only once the clip plays, and shows the winner, vote bars and write-ins", () => {
    const html = tv(asAct2(act2Reveal({ media: clip })));
    expect(html).toContain('data-playing="true"');
    expect(html).toContain("UNFREEZING…");
    expect(html).not.toContain("ROLLING!");
    expect(html).toMatch(/data-choice="c0" data-winner="true" data-votes="1"/);
    expect(html).toContain("The crowd called it");
    expect(html).toContain("The dog steals the cake");
  });
});

describe("Freeze Frame phone view", () => {
  const phone = (simpleMode: boolean) => {
    const show = asAct2(act2Frozen()) as PlayActProps<"act2_freeze_frame">["show"];
    return renderToStaticMarkup(<FreezeFramePlayView show={show} snapshot={room(show)} seatId="m-sam" simpleMode={simpleMode} acceptedRoundId={null} sendShow={() => true} />);
  };

  it("takes a choice or a write-in, in either mode", () => {
    for (const simple of [true, false]) {
      const html = phone(simple);
      expect(html).toContain(`data-simple="${simple}"`);
      expect(html).toContain("rr-quiz-text");
      expect(html.match(/rr-choices__cell/g)).toHaveLength(3);
    }
  });
});

describe("Freeze Frame clip → 3D stage freeze signal", () => {
  it("only a clip really holding its freeze frame counts as paused", () => {
    expect(clipPaused("loading", false)).toBe(false);
    expect(clipPaused("lead-in", false)).toBe(false);
    expect(clipPaused("frozen", false)).toBe(true);
    expect(clipPaused("blocked", false)).toBe(true);
    expect(clipPaused("broken", false)).toBe(true);
    expect(clipPaused("rolling", true)).toBe(false);
    expect(clipPaused("frozen", true)).toBe(false);
  });
});
