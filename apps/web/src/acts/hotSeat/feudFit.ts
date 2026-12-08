/**
 * PR #156 / Codex P1: browser-free geometry for the DER-76 Family Feud board on the /tv Hot Seat panel (hotSeat.css
 * "DER-76 Family Feud board"). The board keeps the standard (non-roomy) panel, so every size here is the CSS's own
 * `clamp(min, vw|vh, max) × --tv-type-scale`. Text widths use the conservative glyph model (`shared/roomyFit.ts`
 * `lineCount`), so a real line holds at least as many characters as the model assumes.
 *
 * An answer tile goes compact (`feudTileCompact`: smaller type, tighter padding) when its label would need more than
 * `FEUD_NORMAL_LINES` lines at the normal tile size; nothing on the board is line-clamped, and `feudBoardHeight`
 * proves a six-tile board of 60-character `W×59 + digit` answers fits the panel at 720p, 1080p and 4K.
 * der76.test.tsx pins these numbers to the CSS.
 */
import type { FeudBoardView } from "@rewind-rumble/protocol";
import { lineCount, textWidth, type Viewport } from "../shared/roomyFit";

/** Body line-height (styles.css `body`): what the marquee's sign, mode pill and round counter inherit. */
const LH_INHERIT = 1.45;

const clamp = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value));
const vw = (v: Viewport, n: number) => (v.w * n) / 100;
const vh = (v: Viewport, n: number) => (v.h * n) / 100;

/** acts.css `.rr-tv-act-zone`: every act card's type is multiplied by this (gentler at ≤ 800px tall). */
export const tvTypeScale = (v: Viewport) => (v.h <= 800 ? 1.1 : 1.18);
const short = (v: Viewport) => v.h <= 800;

/** The act zone's height (acts.css: 24px from the top and the bottom). */
const zoneHeight = (v: Viewport) => v.h - 48;

/** The tallest the panel may be (hotSeat.css `.rr-hs-tv`): the zone, less its 13vh top inset on screens past 800px. */
export function feudPanelBudget(v: Viewport): number {
  return short(v) ? zoneHeight(v) : zoneHeight(v) - clamp(84, vh(v, 13), 132);
}

/** The panel's width: clamp(460px, 50vw, 840px). */
export const feudPanelWidth = (v: Viewport) => clamp(460, vw(v, 50), 840);
/** The panel's content width: its width less 4px borders and its clamp(18px, 1.8vw, 28px) side padding. */
export const feudPanelInner = (v: Viewport) => feudPanelWidth(v) - 8 - 2 * clamp(18, vw(v, 1.8), 28);

/** A normal tile's font: clamp(15px, 1.25vw, 21px) × the TV type scale; line-height 1.1. */
export const feudTileFont = (v: Viewport) => clamp(15, vw(v, 1.25), 21) * tvTypeScale(v);
/** A compact tile's font: clamp(13px, 0.94vw, 18px), unscaled; line-height 1.08. */
export const feudCompactFont = (v: Viewport) => clamp(13, vw(v, 0.94), 18);
export const FEUD_TILE_LH = 1.1;
export const FEUD_COMPACT_LH = 1.08;

/** The most lines a normal tile's label may take; a label that needs more goes compact. */
export const FEUD_NORMAL_LINES = 3;

/** The tile grid: 8px padding, 4px border, 6px row gap, 8px column gap, two columns. */
const TILES_PAD = 8;
const TILES_BORDER = 4;
const TILES_ROW_GAP = 6;
const TILES_COL_GAP = 8;
/** One tile's width at `v` (two columns). */
export const feudTileWidth = (v: Viewport) => (feudPanelInner(v) - 2 * TILES_PAD - 2 * TILES_BORDER - TILES_COL_GAP) / 2;

/**
 * A tile's box (border-box): 3px border, padding 4 / 6 / 4 / 12px (compact 3 / 4 / 3 / 8px), 8px (compact 6px) between
 * the label and the points chip; the chip is at least 2em wide with 8px (compact 5px) side padding and a 3px border.
 */
const TILE = {
  normal: { padY: 4, padL: 12, padR: 6, gap: 8, chipPadX: 8, chipPadY: 2 },
  compact: { padY: 3, padL: 8, padR: 4, gap: 6, chipPadX: 5, chipPadY: 1 },
} as const;
const TILE_BORDER = 3;
const CHIP_BORDER = 3;

const tileFont = (v: Viewport, compact: boolean) => (compact ? feudCompactFont(v) : feudTileFont(v));
const tileLh = (compact: boolean) => (compact ? FEUD_COMPACT_LH : FEUD_TILE_LH);

/** The points chip's width at `v`: max(2em, its text + padding + border). */
function chipWidth(points: number, v: Viewport, compact: boolean): number {
  const f = tileFont(v, compact);
  const t = compact ? TILE.compact : TILE.normal;
  return Math.max(2 * f, textWidth(String(points), f) + 2 * t.chipPadX + 2 * CHIP_BORDER);
}

/** The label's box width in a revealed tile at `v`. */
export function feudLabelWidth(points: number, v: Viewport, compact: boolean): number {
  const t = compact ? TILE.compact : TILE.normal;
  return feudTileWidth(v) - 2 * TILE_BORDER - t.padL - t.padR - t.gap - chipWidth(points, v, compact);
}

/**
 * The screens the board is held to: 1280×720 (the tightest laptop), 1366×768, and 16:9 TVs at 1080p, 1440p and 4K
 * (the hotseat-fit journey measures 1280×720 and 1920×1080 in Chrome).
 */
export const FEUD_VIEWPORTS: readonly Viewport[] = [
  { w: 1280, h: 720 },
  { w: 1366, h: 768 },
  { w: 1920, h: 1080 },
  { w: 2560, h: 1440 },
  { w: 3840, h: 2160 },
];

/** The widest points chip a tile can carry (3 digits: a 100-point answer). */
const WORST_POINTS = 100;

/**
 * True when a revealed label goes compact: at the normal size it would need more than `FEUD_NORMAL_LINES` lines in the
 * narrowest label box of any `FEUD_VIEWPORTS` size (in em, so one test holds everywhere).
 */
export function feudTileCompact(label: string | undefined): boolean {
  if (!label) return false;
  return lineCount(label, FEUD_NORMAL_LABEL_EM, 1) > FEUD_NORMAL_LINES;
}
/** The narrowest normal label box in em across `FEUD_VIEWPORTS` (a 3-digit chip). */
export const FEUD_NORMAL_LABEL_EM = Math.min(...FEUD_VIEWPORTS.map((v) => feudLabelWidth(WORST_POINTS, v, false) / feudTileFont(v)));

/** Lines a revealed tile's label takes at `v`. */
export function feudLabelLines(label: string, points: number, v: Viewport): number {
  const compact = feudTileCompact(label);
  return lineCount(label, feudLabelWidth(points, v, compact), tileFont(v, compact));
}

/** A tile's height at `v`: its min-height clamp(38px, 5.4vh, 56px), or its label / chip / rank pill plus its box. */
export function feudTileHeight(tile: FeudBoardView["tiles"][number], v: Viewport): number {
  const minH = clamp(38, vh(v, 5.4), 56);
  if (!tile.revealed || !tile.label) {
    // The hidden tile's rank pill: 1.6em tall (border-box) at the normal tile font.
    return Math.max(minH, 2 * TILE_BORDER + 2 * TILE.normal.padY + 1.6 * feudTileFont(v));
  }
  const compact = feudTileCompact(tile.label);
  const t = compact ? TILE.compact : TILE.normal;
  const f = tileFont(v, compact);
  const lines = lineCount(tile.label, feudLabelWidth(tile.points ?? 0, v, compact), f);
  const chip = f * tileLh(compact) + 2 * t.chipPadY + 2 * CHIP_BORDER;
  return Math.max(minH, 2 * TILE_BORDER + 2 * t.padY + Math.max(lines * f * tileLh(compact), chip));
}

/** The tile grid's height at `v`: ranks 1–3 down the left column, 4–6 down the right; a row is its taller tile. */
export function feudTilesHeight(tiles: FeudBoardView["tiles"], v: Viewport): number {
  const rows = Math.max(1, Math.ceil(tiles.length / 2));
  const heights = tiles.map((t) => feudTileHeight(t, v));
  let sum = 0;
  for (let r = 0; r < rows; r += 1) sum += Math.max(heights[r] ?? 0, heights[r + rows] ?? 0);
  return 2 * TILES_PAD + 2 * TILES_BORDER + sum + (rows - 1) * TILES_ROW_GAP;
}

/**
 * The worst-case banner (`feudBanner`): a 24-character name buzzing in, "… buzzed in! Team Coral has control".
 * `feudBoardHeight` sizes the footer for whichever of this and the board's own banner is taller.
 */
export const FEUD_WORST_BANNER = `${"W".repeat(24)} buzzed in! Team Coral has control`;
/** DER-77: the worst Face-Off reps banner (`model.ts` `repLabel` shortens each name to 12 characters). */
export const FEUD_WORST_REPS_BANNER = `📣 FACE-OFF: ${"W".repeat(11)}… vs ${"W".repeat(11)}…`;

/** The footer at `v`: the banner (6 / 7px padding, 3.5px border, line-height 1.15) beside three strike squares. */
export function feudFootHeight(banner: string, v: Viewport): number {
  const s = tvTypeScale(v);
  const sq = clamp(32, vw(v, 2.6), 42);
  const strikes = 3 * sq + 2 * 6;
  const f = clamp(15, vw(v, 1.3), 20) * s;
  const width = feudPanelInner(v) - strikes - 10 - 28 - 7;
  const lines = Math.max(...[banner, FEUD_WORST_BANNER, FEUD_WORST_REPS_BANNER].map((b) => lineCount(b, width, f)));
  return Math.max(sq, 13 + 7 + lines * f * 1.15);
}

/** The team row: a team card (6 / 8px padding, 3.5px border; name and score header, 4px gap, 28px faces). */
export function feudTeamsHeight(v: Viewport): number {
  const s = tvTypeScale(v);
  const name = clamp(16, vw(v, 1.3), 20) * s;
  const score = clamp(22, vw(v, 2), 30) * s;
  // Line-height 1, baseline-aligned: allow a quarter of the name's em below the score's baseline.
  const header = score + 0.25 * name;
  const team = 6 + 8 + 7 + header + 4 + 28;
  const bank = 8 + 7 + 12 * s + clamp(26, vw(v, 2.4), 38) * s;
  return Math.max(team, bank);
}

/** The Feud stage (`.rr-hs-fb`): the author line, the team row, the tiles and the footer, clamp(6px, 1vh, 10px) apart. */
export function feudStageHeight(feud: FeudBoardView, banner: string, v: Viewport): number {
  const s = tvTypeScale(v);
  const parts = [feudTeamsHeight(v), feudTilesHeight(feud.tiles, v), feudFootHeight(banner, v)];
  if (feud.authorName) parts.unshift(clamp(14, vw(v, 1.1), 17) * s * 1.2);
  // DER-77: a Most Likely board's "Most Likely To · Survey Says!" badge (line-height 1.2, 2px padding, 2.5px border).
  if (feud.source) parts.unshift(feudSourceHeight(v));
  return parts.reduce((a, b) => a + b, 0) + (parts.length - 1) * clamp(6, vh(v, 1), 10);
}

/**
 * The whole panel at `v` (border, padding, then marquee · question · Feud stage · the reveal's "Next in Ns" pill, the
 * panel's gap apart). The question is clamped to 2 lines on short screens (hotSeat.css), so it never counts more.
 */
export function feudPanelHeight(title: string, feud: FeudBoardView, banner: string, v: Viewport, advance = true): number {
  const s = tvTypeScale(v);
  const inner = feudPanelInner(v);
  const q = clamp(19, vw(v, 1.9), 28) * s;
  const qLines = short(v) ? Math.min(2, lineCount(title, inner, q)) : lineCount(title, inner, q);
  const question = 2 + qLines * q * 1.15;
  return hsPanelHeight([hsMarqueeHeight(v), question, feudStageHeight(feud, banner, v)], v, advance);
}

/** The Most Likely source badge (DER-77): clamp(13px, 1vw, 16px) × scale, line-height 1.2, 2px padding, 2.5px border. */
export const feudSourceHeight = (v: Viewport) => clamp(13, vw(v, 1), 16) * tvTypeScale(v) * 1.2 + 4 + 5;

/** The panel's marquee row (sign, mode pill and round counter, inheriting the body line-height). */
export function hsMarqueeHeight(v: Viewport): number {
  const s = tvTypeScale(v);
  const sign = clamp(15, vw(v, 1.3), 19) * s * LH_INHERIT + 13 + 7;
  const kind = clamp(14, vw(v, 1.15), 17) * s * LH_INHERIT + 10;
  const round = clamp(15, vw(v, 1.25), 19) * s * LH_INHERIT;
  return Math.max(sign, kind, round);
}

/** The reveal's "Next in Ns" pill. */
export const hsAdvanceHeight = (v: Viewport) => Math.max(clamp(14, vw(v, 1.1), 19) * tvTypeScale(v) * 1.1, 12) + 8 + 5;

/** The whole standard panel around `parts` (stacked the panel's gap apart): its 4px borders and padding, plus the pill. */
export function hsPanelHeight(parts: number[], v: Viewport, advance: boolean): number {
  const all = advance ? [...parts, hsAdvanceHeight(v)] : parts;
  const gap = short(v) ? 8 : clamp(10, vh(v, 1.4), 16);
  const padY = clamp(16, vh(v, 2.2), 24) + clamp(18, vh(v, 2.4), 26);
  return 8 + padY + all.reduce((a, b) => a + b, 0) + (all.length - 1) * gap;
}

/** True when every revealed label sits inside its own box: no word is wider than it (each breaks anywhere anyway). */
export function feudLabelsFitWidth(feud: FeudBoardView, v: Viewport): boolean {
  return feud.tiles.every((t) => {
    if (!t.revealed || !t.label) return true;
    const compact = feudTileCompact(t.label);
    return feudLabelWidth(t.points ?? 0, v, compact) > 2 * tileFont(v, compact);
  });
}

/** True when the whole Feud panel (no clamp, no clip) fits the panel's height budget at `v`. */
export function feudPanelFits(title: string, feud: FeudBoardView, banner: string, v: Viewport): boolean {
  return feudPanelHeight(title, feud, banner, v) <= feudPanelBudget(v) && feudLabelsFitWidth(feud, v);
}
