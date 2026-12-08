/**
 * PR #156 / Codex P1: the Family Feud board's TV geometry (feudFit.ts). Six 60-character `W×59 + digit` answers
 * (feud6) used to be cut by a 3-line clamp at 1280×720 and 1920×1080; now nothing is clamped and the whole panel fits.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FeudBoardView } from "@rewind-rumble/protocol";
import { HotSeatTvStage } from "./HotSeatTvStage";
import {
  FEUD_COMPACT_LH,
  FEUD_NORMAL_LINES,
  FEUD_TILE_LH,
  FEUD_VIEWPORTS,
  FEUD_WORST_BANNER,
  feudCompactFont,
  feudLabelLines,
  feudLabelWidth,
  feudPanelBudget,
  feudPanelFits,
  feudPanelHeight,
  feudPanelInner,
  feudTileCompact,
  feudTileFont,
  feudTilesHeight,
  tvTypeScale,
} from "./feudFit";
import { FIT_CASES, feudView, fitMidAnswer, makeSnapshot, wideAnswer } from "./hotSeat.fixtures";
import { feudBanner } from "./model";
import type { HotSeatRevealShow } from "./types";
import { lineCount, textWidth, type Viewport } from "../shared/roomyFit";

const css = readFileSync(new URL("./hotSeat.css", import.meta.url), "utf8");
/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
}

const P720: Viewport = { w: 1280, h: 720 };
const P1080: Viewport = { w: 1920, h: 1080 };
const P4K: Viewport = { w: 3840, h: 2160 };

const feud6 = FIT_CASES.find((c) => c.id === "feud6")!.show as HotSeatRevealShow;
const board6 = feud6.feud!;
const title6 = feud6.prompt.title;
const banner6 = feudBanner(board6, {});

describe("PR #156 Codex P1: the Feud board fits six 60-character answers on the TV", () => {
  it("feud6 is six revealed `W×59 + digit` answers, each compact", () => {
    expect(board6.tiles).toHaveLength(6);
    for (const t of board6.tiles) {
      expect(t.revealed).toBe(true);
      expect(Array.from(t.label ?? "")).toHaveLength(60);
      expect(feudTileCompact(t.label)).toBe(true);
    }
    // The conservative glyph model gives the label 62.8em; Codex measured ~56.3em in the bundled Fredoka (990px at
    // 17.6px, 1,394px at 24.8px), so the model never undercounts a line.
    expect(textWidth(board6.tiles[0]!.label!, 1)).toBeGreaterThan(56.3);
  });

  it("at 1280×720 every label wraps whole inside its box and the panel fits the 672px zone", () => {
    expect(feudPanelBudget(P720)).toBe(672);
    for (const t of board6.tiles) {
      const lines = feudLabelLines(t.label!, t.points!, P720);
      expect(lines).toBe(4);
      // The 4 compact lines hold the whole 60-character label: no clamp, no overflow.
      expect(lines * feudLabelWidth(t.points!, P720, true) * 0.98).toBeGreaterThanOrEqual(textWidth(t.label!, feudCompactFont(P720)));
    }
    const h = feudPanelHeight(title6, board6, banner6, P720);
    expect(h).toBeLessThanOrEqual(672);
    expect(feudPanelFits(title6, board6, banner6, P720)).toBe(true);
  });

  it("at 1920×1080 every label wraps whole inside its box and the panel fits its 900px budget (1032px zone less the 132px inset)", () => {
    expect(feudPanelBudget(P1080)).toBe(900);
    for (const t of board6.tiles) {
      const lines = feudLabelLines(t.label!, t.points!, P1080);
      expect(lines).toBe(4);
      expect(lines * feudLabelWidth(t.points!, P1080, true) * 0.98).toBeGreaterThanOrEqual(textWidth(t.label!, feudCompactFont(P1080)));
    }
    expect(feudPanelHeight(title6, board6, banner6, P1080)).toBeLessThanOrEqual(900);
    expect(feudPanelFits(title6, board6, banner6, P1080)).toBe(true);
  });

  it("fits at every checked laptop and TV size, 4K included", () => {
    expect(FEUD_VIEWPORTS).toContainEqual(P4K);
    for (const v of FEUD_VIEWPORTS) expect(feudPanelFits(title6, board6, banner6, v), `${v.w}×${v.h}`).toBe(true);
  });

  it("the worst normal-size board (six labels just short of compact) and a mixed board fit too", () => {
    // The longest run of W that still wraps to FEUD_NORMAL_LINES at the normal size.
    let n = 1;
    while (!feudTileCompact("W".repeat(n + 1))) n += 1;
    const normal = "W".repeat(n);
    expect(feudTileCompact(normal)).toBe(false);
    const answers = [30, 22, 18, 14, 10, 6].map((points) => ({ label: normal, points }));
    const all = feudView({ stage: "resolved", winnerTeam: "gold" }, [0, 1, 2, 3, 4, 5], answers);
    const mixed = feudView({ stage: "playing", controlTeam: "gold" }, [0, 3], [answers[0]!, board6.tiles[1]! as { label: string; points: number }, ...answers.slice(2, 3), { label: wideAnswer(59, 9), points: 100 }, answers[4]!, answers[5]!]);
    for (const v of FEUD_VIEWPORTS) {
      for (const t of all.tiles) expect(feudLabelLines(t.label!, t.points!, v)).toBeLessThanOrEqual(FEUD_NORMAL_LINES);
      expect(feudPanelFits(title6, all, feudBanner(all, {}), v), `normal ${v.w}×${v.h}`).toBe(true);
      expect(feudPanelFits(title6, mixed, FEUD_WORST_BANNER, v), `mixed ${v.w}×${v.h}`).toBe(true);
    }
  });

  it("a hidden board is shorter than the revealed one", () => {
    const hidden: FeudBoardView = { ...board6, tiles: board6.tiles.map((t) => ({ rank: t.rank, revealed: false })) };
    for (const v of [P720, P1080]) expect(feudTilesHeight(hidden.tiles, v)).toBeLessThan(feudTilesHeight(board6.tiles, v));
  });

  it("the CSS matches the model: no label clamp, compact tile sizes, normal tile sizes", () => {
    const label = rule(".rr-hs-fb-label");
    expect(label).not.toContain("line-clamp");
    expect(label).not.toContain("overflow: hidden");
    expect(label).toContain("overflow-wrap: anywhere");
    const tile = rule(".rr-hs-fb-tile");
    expect(tile).toContain("padding: 4px 6px 4px 12px;");
    expect(tile).toContain("gap: 8px;");
    expect(tile).toContain("font-size: calc(clamp(15px, 1.25vw, 21px) * var(--tv-type-scale, 1));");
    expect(tile).toContain(`line-height: ${FEUD_TILE_LH};`);
    expect(tile).toContain("min-height: clamp(38px, 5.4vh, 56px);");
    const compact = rule(".rr-hs-fb-tile.is-compact");
    expect(compact).toContain("font-size: clamp(13px, 0.94vw, 18px);");
    expect(compact).toContain(`line-height: ${FEUD_COMPACT_LH};`);
    expect(compact).toContain("padding: 3px 4px 3px 8px;");
    expect(compact).toContain("gap: 6px;");
    expect(rule(".rr-hs-fb-tile.is-compact .rr-hs-fb-points")).toContain("padding: 1px 5px;");
    const points = rule(".rr-hs-fb-points");
    expect(points).toContain("min-width: 2em;");
    expect(points).toContain("padding: 2px 8px;");
    const tiles = rule(".rr-hs-fb-tiles");
    expect(tiles).toContain("padding: 8px;");
    expect(tiles).toContain("gap: 6px 8px;");
    expect(tiles).toContain("border: 4px solid");
    expect(rule(".rr-hs-tv")).toContain("width: clamp(460px, 50vw, 840px);");
    // The model's own numbers at the two measured sizes.
    expect(feudPanelInner(P720)).toBeCloseTo(640 - 8 - 2 * 23.04, 5);
    expect(feudPanelInner(P1080)).toBe(840 - 8 - 56);
    expect(feudTileFont(P720)).toBeCloseTo(16 * tvTypeScale(P720), 5);
    expect(feudTileFont(P1080)).toBeCloseTo(21 * 1.18, 5);
    expect(feudCompactFont(P720)).toBe(13);
    expect(feudCompactFont(P1080)).toBeCloseTo(18, 1);
  });

  it("the TV marks a long revealed answer compact and keeps a short one at the tile size", () => {
    const html = renderToStaticMarkup(<HotSeatTvStage show={feud6} snapshot={makeSnapshot(feud6)} membersById={{}} reactions={[]} />);
    expect(html.match(/rr-hs-fb-tile is-revealed is-compact/g)).toHaveLength(6);
    expect(html).not.toContain("-webkit-line-clamp");
    const short = feudView({ stage: "playing", controlTeam: "gold" }, [0]);
    const shortHtml = renderToStaticMarkup(<HotSeatTvStage show={{ ...feud6, feud: short }} snapshot={makeSnapshot(feud6)} membersById={{}} reactions={[]} />);
    expect(shortHtml).toContain('class="rr-hs-fb-tile is-revealed"');
    expect(shortHtml).not.toContain("is-compact");
  });
});

describe("PR #156: split12's 60-character sides are never cut by the split label's 3-line clamp", () => {
  const split12 = FIT_CASES.find((c) => c.id === "split12")!.show as HotSeatRevealShow;
  const sides = split12.revealData.surveySplit ?? [];

  it("the split label is 0.85em of its head and still clamps at 3 lines", () => {
    const label = rule(".rr-hs-split-label");
    expect(label).toContain("font-size: 0.85em;");
    expect(label).toContain("-webkit-line-clamp: 3;");
    expect(rule(".rr-hs-split-head")).toContain("font-size: calc(clamp(16px, 1.4vw, 21px) * var(--tv-type-scale, 1));");
  });

  it("each side wraps to 3 lines or fewer at 720p, 1080p and 4K", () => {
    expect(sides.map((s) => s.label)).toEqual([fitMidAnswer("Nana"), fitMidAnswer("Tito")]);
    for (const v of [P720, P1080, P4K]) {
      const head = Math.min(21, Math.max(16, v.w * 0.014)) * tvTypeScale(v);
      // A side: two columns 10px apart; 10 / 12px padding, 3.5px border; the 1.7em × 0.85em letter badge, 8px gap.
      const sideW = (feudPanelInner(v) - 10) / 2;
      const labelW = sideW - 24 - 7 - 1.7 * 0.85 * head - 8;
      for (const s of sides) expect(lineCount(s.label, labelW, 0.85 * head), `${v.w}×${v.h}`).toBeLessThanOrEqual(3);
    }
  });
});
