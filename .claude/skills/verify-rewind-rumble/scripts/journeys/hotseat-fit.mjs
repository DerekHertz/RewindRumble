// #111 fit check (PR #116 fit round): renders every worst-case Hot Seat reveal in apps/web `hotSeat.fixtures.ts`
// `FIT_CASES` through the real `HotSeatTvStage`, CSS and fonts (harness `hotSeatFit.tsx` on a throwaway Vite dev
// server bound to 127.0.0.1), in GPU Chrome at 1280×720 and 1920×1080, and judges the TV panel from real DOM rects:
// nothing in the panel runs past its box, no text is cut, the score chips are on screen, every write-in author shows
// exactly once, RTL answers read right to left, a Survey Says! answer keeps its width beside long picker names, and
// the "Next in Ns" pill sits on the panel (PR #116 merge gate).
// DER-77: it then renders every `JEOPARDY_FIT_CASES` Personal Jeopardy stage (the 4 × 3 grid with the longest
// titles, a 220-character clue card with and without a photo, the revealed answer, the final board) at 1280×720,
// 1920×1080 and 3840×2160 through a harness module this script serves itself, and judges it with `jeopardyFitFails`.
// Needs no rewind-rumble-server: `node scripts/rr-verify.mjs fit [--case id,id] [--size 1280x720,1920x1080]`.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Proof, REPO, isHeaded, launchChromium, newRunId } from "../lib.mjs";

export const FIT_SIZES = [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
];
/** DER-77: the Jeopardy stage is checked at 4K too (its type scales with `--tv-type-scale`). */
export const JEOPARDY_FIT_SIZES = [...FIT_SIZES, { width: 3840, height: 2160 }];
/** Write-in bubbles on the TV at once, "+N more write-ins" included (model.ts `MAX_WRITE_IN_BUBBLES`). */
const MAX_WRITE_IN_BUBBLES = 4;
/** Faces drawn in one write-in bubble before the rest fold into `+k` (HotSeatTvStage `MAX_BUBBLE_FACES`). */
const MAX_BUBBLE_FACES = 4;
/** Faces drawn in the "+N more write-ins" bubble (HotSeatTvStage `MAX_MORE_FACES`). */
const MAX_MORE_FACES = 12;
/** Faces `Pickers` draws for `n` authors under `cap`: all of them when they fit, else `cap − 1` beside the `+k` chip. */
const facesShown = (n, cap) => (n > cap ? cap - 1 : n);
/** Whole long answers at most (model.ts `MAX_LONG_WRITE_INS`), and what counts as long (`LONG_WRITE_IN_CHARS`, code points). */
const MAX_LONG_WRITE_INS = 2;
const LONG_WRITE_IN_CHARS = 60;
/** The rect slack (px) for the bubbles' ±1.5° tilt and sub-pixel rounding. */
const SLACK = 3;
const USER_PORTS = new Set([3001, 3002, 5173]);
const HARNESS = "/src/acts/hotSeat/hotSeatFit.tsx";
/**
 * DER-77: the Jeopardy harness. Never on disk: the Vite plugin below serves it from `JP_HARNESS_CODE` as if it sat next
 * to `hotSeatFit.tsx`, so its relative imports resolve like the real harness's. It renders one `JEOPARDY_FIT_CASES`
 * view through the real `HotSeatTvStage` (a vote step, or the reveal step for `done`) with the case's 24-character
 * names, and puts the case's expectations on `window.__rrFit.jeopardy`.
 */
const JP_HARNESS = "/src/acts/hotSeat/__rrJeopardyFit.js";
const JP_HARNESS_CODE = `
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import "@rewind-rumble/design-system/tokens.css";
import "../../styles.css";
import "../../lobby.css";
import "../acts.css";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { JEOPARDY_FIT_CASES, JEOPARDY_WORST_NOTE, jeopardyRevealShow, jeopardyVoteShow, partySnapshotNamed } from "./hotSeat.fixtures";
const id = new URLSearchParams(location.search).get("case");
const c = JEOPARDY_FIT_CASES.find((x) => x.id === id);
if (!c) {
  window.__rrFit = { error: "unknown case " + JSON.stringify(id) + "; one of " + JEOPARDY_FIT_CASES.map((x) => x.id).join(", ") };
} else {
  const v = c.view;
  const show = v.phase === "done" ? jeopardyRevealShow(v, { note: JEOPARDY_WORST_NOTE }) : jeopardyVoteShow(v);
  window.__rrFit = {
    id: c.id,
    what: c.what,
    jeopardy: {
      phase: v.phase,
      onBoard: v.phase === "board" || v.phase === "done" || !v.active,
      squares: v.categories.reduce((n, cat) => n + cat.clues.length, 0),
      photo: !!(v.active && v.active.media && v.active.media.url),
      answer: v.phase === "revealed",
    },
  };
  createRoot(document.getElementById("root")).render(
    h("div", { className: "rr-tv is-act" }, h("div", { className: "rr-tv-act-zone", "data-testid": "tv-act-stage" }, h(HotSeatTvStage, { show, snapshot: partySnapshotNamed(show, c.names), membersById: {}, reactions: [] }))),
  );
}
`;
/** A tall stand-in photo for `/api/gm/media/*` (the fixtures' Photo Receipts URL): portrait is the worst case. */
const JP_PHOTO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900"><rect width="600" height="900" fill="#7a5cff"/><circle cx="300" cy="360" r="150" fill="#ffd166"/></svg>';
const RTL_STRONG = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/u;
const LTR_STRONG = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ぀-ヿ一-鿿가-힯]/u;
/** True when the first strongly directional character of `text` is right-to-left (what `dir="auto"` resolves). */
export const startsRtl = (text) => {
  for (const ch of text) {
    if (RTL_STRONG.test(ch)) return true;
    if (LTR_STRONG.test(ch)) return false;
  }
  return false;
};
const key = (t) => t.trim().toLowerCase();
const tail = (t) => JSON.stringify(t.length > 18 ? `…${t.slice(-16)}` : t);

/**
 * How far rect `r` runs past the reveal board's clip box `board` (`{ top, bottom, left, right, margin }`, margin =
 * its `overflow-clip-margin`) on its worst side: `{ side, by }`, `by` ≤ 0 when it sits inside. All four sides count:
 * the board clips both axes (#127 `overflow: clip`), so a chip past its right edge is as cut as one past its bottom.
 */
export function boardOverflow(r, board) {
  const m = board.margin ?? 0;
  const over = { top: board.top - m - r.top, bottom: r.bottom - board.bottom - m, left: board.left - m - r.left, right: r.right - board.right - m };
  const [side, by] = Object.entries(over).sort((a, b) => b[1] - a[1])[0];
  return { side, by };
}

/**
 * The board parts its clip cuts (past its box + clip margin + `SLACK`), outermost only: `parts` are
 * `{ what, rect, within }` with `within` the indices of the other parts that contain it. No board (it doesn't clip): none.
 */
export function boardCutOf(board, parts = []) {
  if (!board) return [];
  const cut = parts.map((p, i) => ({ i, what: p.what, within: p.within ?? [], ...boardOverflow(p.rect, board) })).filter((p) => p.by > SLACK);
  const ids = new Set(cut.map((p) => p.i));
  return cut.filter((p) => !p.within.some((j) => ids.has(j))).map(({ what, side, by }) => ({ what, side, by: Math.round(by) }));
}

/**
 * Every way one measured TV panel falls short (empty = it fits). `m` is what the page measured (see `measure`);
 * `fit` the case's expectations from `window.__rrFit` (`writers` seat → text, `anonymous`, `longNames`, and
 * `advance`: the reveal auto-advances, so it must draw the "Next in Ns" pill; every `FIT_CASES` reveal does, and only
 * `advance: false` excuses a missing pill; `scores: false`: a DER-76 Family Feud board scores teams, so it draws no
 * per-player score chips).
 */
export function fitFails(m, fit) {
  if (!m || m.error) return [`not measured: ${m?.error ?? "no panel"}`];
  const fails = [];
  if (m.panelOut > 1) fails.push(`the panel runs ${m.panelOut}px past the stage zone or the screen`);
  for (const c of m.clipped) fails.push(`${c.what} runs ${c.by}px past the panel's ${c.side} edge`);
  for (const c of m.cut) fails.push(`${c.what} is cut off inside its own box`);
  for (const c of boardCutOf(m.board, m.boardParts)) fails.push(`${c.what} is cut ${c.by}px by the reveal board's ${c.side} clip`);
  if ((m.paradeOver ?? 0) > SLACK) fails.push(`the write-in bubbles run ${m.paradeOver}px past the parade's box`);
  if (m.scores.count === 0) {
    if (fit.scores !== false) fails.push("no score chips");
  }
  else if (m.scores.hidden > 0) fails.push(`${m.scores.hidden} of ${m.scores.count} score chips sit off the panel`);
  // PR #116 merge gate: at 1920×1080 the pill sat under the panel and nothing failed.
  // Codex on PR #116 @ b7841ce: a reveal with no pill at all passed too.
  if (!m.countdown) {
    if (fit.advance !== false) fails.push('the "Next in Ns" pill is missing from an auto-advance reveal');
  } else if (m.countdown.visible === false) fails.push(`the "Next in Ns" pill runs ${Math.max(0, m.countdown.bottom - m.countdown.panelBottom)}px past the panel`);

  // The write-in parade: at most 4 bubbles; each author once (whole beside their face, or a face in "+N more").
  const answers = new Map();
  for (const [seat, text] of Object.entries(fit.writers)) {
    const k = key(text);
    if (!answers.has(k)) answers.set(k, { text, seats: [] });
    answers.get(k).seats.push(seat);
  }
  for (const t of fit.anonymous) if (!answers.has(key(t))) answers.set(key(t), { text: t, seats: [] });
  const bubbles = m.bubbles;
  if (answers.size > 0 && bubbles.length === 0) fails.push("the write-in parade is missing");
  if (bubbles.length > MAX_WRITE_IN_BUBBLES) fails.push(`${bubbles.length} bubbles, at most ${MAX_WRITE_IN_BUBBLES}`);
  const full = bubbles.filter((b) => !b.more);
  const more = bubbles.filter((b) => b.more);
  // Option C's ceiling: 4 whole, 3 beside "+N more", 2 when one of them is long.
  const long = full.filter((b) => Array.from(b.text).length > LONG_WRITE_IN_CHARS).length;
  if (long > 0 && full.length > MAX_LONG_WRITE_INS) fails.push(`${full.length} ${long === full.length ? "long " : ""}answers in full${long === full.length ? "" : ` (${long} long)`}, at most ${MAX_LONG_WRITE_INS}`);
  if (more.length > 0 && full.length > MAX_WRITE_IN_BUBBLES - 1) fails.push(`${full.length} whole answers beside a "+N more" bubble, at most ${MAX_WRITE_IN_BUBBLES - 1}`);
  // Each drawn face is one of that bubble's own authors, drawn once.
  for (const b of bubbles) {
    const label = b.more ? JSON.stringify(b.text) : tail(b.text);
    const want = facesShown(b.seats.length, b.more ? MAX_MORE_FACES : MAX_BUBBLE_FACES);
    if (b.faces.length !== want) fails.push(`${label} draws ${b.faces.length} faces, not ${want}`);
    const drawn = new Map();
    for (const f of b.faces) drawn.set(f, (drawn.get(f) ?? 0) + 1);
    for (const [f, n] of drawn) {
      if (!b.seats.includes(f)) fails.push(`${label} draws ${f}'s face, not one of its authors ${JSON.stringify(b.seats)}`);
      else if (n > 1) fails.push(`${label} draws ${f}'s face ${n} times`);
    }
  }
  const seen = new Map();
  for (const b of bubbles) for (const s of b.seats) seen.set(s, (seen.get(s) ?? 0) + 1);
  for (const [s, n] of seen) if (n > 1) fails.push(`${s} shows in ${n} bubbles`);
  for (const b of full) {
    const a = answers.get(key(b.text));
    if (!a) fails.push(`${tail(b.text)} is no one's answer (or shows cut)`);
    else if ([...b.seats].sort().join(" ") !== [...a.seats].sort().join(" ")) fails.push(`${tail(b.text)} stands for ${JSON.stringify(b.seats)}, not its authors ${JSON.stringify(a.seats)}`);
    if (b.faces.length + b.moreFaces !== b.seats.length) fails.push(`${tail(b.text)}: ${b.faces.length} faces + ${b.moreFaces} ≠ ${b.seats.length} authors`);
    if (b.faces.length > MAX_BUBBLE_FACES) fails.push(`${tail(b.text)} draws ${b.faces.length} faces, at most ${MAX_BUBBLE_FACES}`);
    if (b.faceClear === false) fails.push(`${tail(b.text)}: a face covers the text`);
    if (startsRtl(b.text) && b.dir !== "rtl") fails.push(`${tail(b.text)} is right-to-left text laid out ${b.dir}`);
  }
  const rest = [...answers.values()].filter((a) => !full.some((b) => key(b.text) === key(a.text)));
  const restSeats = rest.flatMap((a) => a.seats).sort();
  if (rest.length > 0) {
    if (more.length !== 1) fails.push(`${more.length} "+N more" bubbles for ${rest.length} answers past the room`);
    else {
      const want = `+${rest.length} more write-${rest.length === 1 ? "in" : "ins"}`;
      if (more[0].text !== want) fails.push(`"+N more" reads ${JSON.stringify(more[0].text)}, not ${JSON.stringify(want)}`);
      if ([...more[0].seats].sort().join(" ") !== restSeats.join(" ")) fails.push(`"+N more" stands for ${JSON.stringify(more[0].seats)}, not ${JSON.stringify(restSeats)}`);
      if (more[0].faces.length + more[0].moreFaces !== more[0].seats.length) fails.push(`"+N more": ${more[0].faces.length} faces + ${more[0].moreFaces} ≠ ${more[0].seats.length} authors`);
    }
  } else if (more.length > 0) fails.push('a "+N more" bubble with nothing left over');

  // Survey Says! with long picker names: the answer keeps a readable width and the chips stay in the row.
  for (const r of m.feudRows) {
    if (r.labelWidth + 1 < Math.min(r.labelNatural, r.rowWidth * 0.3)) fails.push(`"${r.label}" is squeezed to ${r.labelWidth}px (needs ${Math.round(Math.min(r.labelNatural, r.rowWidth * 0.3))}px) by ${r.pickers} picker chips`);
    if (r.pickersOut > 1) fails.push(`"${r.label}": picker chips run ${r.pickersOut}px out of the row`);
  }
  return fails;
}

/**
 * DER-77: every way one measured Personal Jeopardy stage falls short (empty = it fits). `m` is the panel measure
 * (`measure`: the panel in its zone, nothing past its box), `jm` the Jeopardy measure (`measureJeopardy`), `want` the
 * case's expectations (`window.__rrFit.jeopardy`: `phase`, `onBoard`, `squares`, `photo`, `answer`).
 */
export function jeopardyFitFails(m, jm, want) {
  if (!m || m.error) return [`not measured: ${m?.error ?? "no panel"}`];
  if (!jm?.stage) return ["no Jeopardy stage on the panel"];
  const fails = [];
  if (m.panelOut > 1) fails.push(`the panel runs ${m.panelOut}px past the stage zone or the screen`);
  for (const c of m.clipped) fails.push(`${c.what} runs ${c.by}px past the panel's ${c.side} edge`);
  for (const c of jm.cut) fails.push(`${c.what} is cut off inside its own box`);
  if (jm.phase !== want.phase) fails.push(`the stage shows phase ${jm.phase}, not ${want.phase}`);
  if (want.onBoard) {
    if (!jm.board) fails.push("the board grid is missing");
    else {
      if (jm.squares !== want.squares) fails.push(`${jm.squares} squares on the grid, not ${want.squares}`);
      if (jm.squaresOut > 0) fails.push(`${jm.squaresOut} square(s) sit outside the grid`);
    }
    if (want.phase === "done" && !jm.final) fails.push("the final note is missing");
  } else if (!jm.clue) fails.push("the clue card is missing");
  else {
    if (jm.clue.hasPhoto !== want.photo) fails.push(`the clue card says data-has-photo=${jm.clue.hasPhoto}, not ${want.photo}`);
    if (want.photo) {
      if (!jm.photo?.loaded) fails.push("the clue's photo is not drawn");
      else if (!jm.photo.inside) fails.push("the photo runs out of the clue card");
    }
    if (want.answer && !jm.answer) fails.push("the revealed answer box is missing");
    if (!want.answer && jm.answer) fails.push("an answer box before the clue is over");
    if (jm.overlap > 1) fails.push(`the clue card overlaps ${want.answer ? "the answer" : "the reps / status footer"} by ${jm.overlap}px`);
  }
  return fails;
}

/** In the page (DER-77): the Personal Jeopardy stage's parts, for `jeopardyFitFails`. */
function measureJeopardy() {
  const jp = document.querySelector('[data-testid="hotseat-jeopardy"]');
  if (!jp) return { stage: false };
  const SL = 3;
  const describe = (el) => {
    const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).join(".")}` : "";
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    return `${el.tagName.toLowerCase()}${cls}${text ? ` "${text.length > 24 ? `${text.slice(0, 22)}…` : text}"` : ""}`;
  };
  const cut = [...jp.querySelectorAll(".rr-hs-jp-cat, .rr-hs-jp-square, .rr-hs-jp-clue-cat, .rr-hs-jp-clue-value, .rr-hs-jp-clue-text, .rr-hs-jp-answer-text, .rr-hs-jp-result, .rr-hs-jp-banner, .rr-hs-jp-reps, .rr-hs-jp-team, .rr-hs-jp-left")]
    .filter((t) => t.getBoundingClientRect().width > 0 && (t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1))
    .map((t) => ({ what: describe(t) }));
  const board = jp.querySelector('[data-testid="hotseat-jeopardy-board"]')?.getBoundingClientRect();
  const squares = [...jp.querySelectorAll('[data-testid="hotseat-jeopardy-square"]')].map((q) => q.getBoundingClientRect());
  const inside = (r, box) => r.width > 0 && r.height > 0 && r.top >= box.top - SL && r.bottom <= box.bottom + SL && r.left >= box.left - SL && r.right <= box.right + SL;
  const clueEl = jp.querySelector('[data-testid="hotseat-jeopardy-clue"]');
  const clue = clueEl?.getBoundingClientRect();
  const img = clueEl?.querySelector('[data-testid="hotseat-jeopardy-photo"] img, [data-testid="hotseat-jeopardy-photo"] video');
  const photo = img ? img.getBoundingClientRect() : null;
  const after = jp.querySelector('[data-testid="hotseat-jeopardy-answer"]') ?? jp.querySelector(".rr-hs-jp-foot");
  const next = after?.getBoundingClientRect();
  return {
    stage: true,
    phase: jp.dataset.phase,
    board: board ? { top: board.top, bottom: board.bottom, left: board.left, right: board.right } : null,
    squares: squares.length,
    squaresOut: board ? squares.filter((r) => !inside(r, board)).length : squares.length,
    cut,
    clue: clueEl ? { hasPhoto: clueEl.dataset.hasPhoto === "true" } : null,
    photo: img ? { loaded: (img.naturalWidth ?? img.videoWidth ?? 0) > 0 && photo.height > 0, inside: inside(photo, clue) } : null,
    answer: !!jp.querySelector('[data-testid="hotseat-jeopardy-answer"]'),
    overlap: clue && next ? Math.max(0, Math.round(clue.bottom - next.top)) : 0,
    final: !!jp.querySelector('[data-testid="hotseat-jeopardy-final"]'),
  };
}

/** In the page: the measurements `fitFails` judges. */
function measure() {
  const panel = document.querySelector('[data-testid="hotseat-tv"]');
  const zone = document.querySelector('[data-testid="tv-act-stage"]');
  if (!panel || !zone) return { error: "no TV panel" };
  const pr = panel.getBoundingClientRect();
  const zr = zone.getBoundingClientRect();
  const cs = getComputedStyle(panel);
  const box = {
    top: pr.top + parseFloat(cs.borderTopWidth),
    bottom: pr.bottom - parseFloat(cs.borderBottomWidth),
    left: pr.left + parseFloat(cs.borderLeftWidth),
    right: pr.right - parseFloat(cs.borderRightWidth),
  };
  const SL = 3;
  const describe = (el) => {
    const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).join(".")}` : "";
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    return `${el.tagName.toLowerCase()}${cls}${text ? ` "${text.length > 24 ? `${text.slice(0, 22)}…` : text}"` : ""}`;
  };
  const clipped = [];
  for (const el of panel.querySelectorAll("*")) {
    if (el.closest(".rr-hs-pops, .rr-advance")) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const over = { bottom: r.bottom - box.bottom, right: r.right - box.right, top: box.top - r.top, left: box.left - r.left };
    const [side, by] = Object.entries(over).sort((a, b) => b[1] - a[1])[0];
    // Report the outermost element only: its children run out with it.
    if (by > SL && !clipped.some((c) => c.el.contains(el))) clipped.push({ el, what: describe(el), side, by: Math.round(by) });
  }
  const cut = [...panel.querySelectorAll(".rr-hs-bubble-text, .rr-hs-feud-label, .rr-hs-fb-label, .rr-hs-split-label")]
    .filter((t) => t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1)
    .map((t) => ({ what: describe(t) }));
  const inside = (r) => r.top >= box.top - SL && r.bottom <= box.bottom + SL && r.left >= box.left - SL && r.right <= box.right + SL;
  // The reveal board clips its own overflow on short screens (#127): a part it cuts is off screen though inside the
  // panel. Its direct children, bubbles and chips must sit inside its box (plus its clip margin).
  // DER-76: a Family Feud round draws its board in place of the reveal board.
  const board = panel.querySelector('[data-testid="hotseat-reveal"], [data-testid="hotseat-feudboard"]');
  const bcs = board && getComputedStyle(board);
  const clips = !!bcs && (bcs.overflowY !== "visible" || bcs.overflowX !== "visible");
  const br = board?.getBoundingClientRect();
  const margin = clips ? parseFloat(bcs.overflowClipMargin) || 0 : 0;
  // Judged in Node (`boardCutOf`, all four sides): the board's clip box and each part's rect.
  const partEls = clips
    ? [...board.querySelectorAll(':scope > *, .rr-hs-bubble, [data-testid="hotseat-scores"] li, [data-testid="hotseat-guessers"] li')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
    : [];
  const rectOf = (r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
  const boardParts = partEls.map((el) => ({
    what: describe(el),
    rect: rectOf(el.getBoundingClientRect()),
    within: partEls.flatMap((o, j) => (o !== el && o.contains(el) ? [j] : [])),
  }));
  // The bubble list against the parade's box (the list's own rect ignores the bubbles' tilt and pop-in transforms).
  const parade = panel.querySelector('[data-testid="hotseat-writeins"]');
  const list = parade?.querySelector(":scope > ul");
  const paradeOver = list ? Math.round(list.getBoundingClientRect().bottom - parade.getBoundingClientRect().bottom) : 0;
  const chips = [...panel.querySelectorAll('[data-testid="hotseat-scores"] li, [data-testid="hotseat-guessers"] li')];
  const bubbles = [...panel.querySelectorAll(".rr-hs-bubble")].map((b) => {
    const t = b.querySelector(".rr-hs-bubble-text");
    const faces = [...b.querySelectorAll(".rr-hs-picker")];
    // Face vs text overlap is judged untilted: the bubble's ±1.5° tilt inflates axis-aligned rects of a wide line.
    const tilt = b.style.transform;
    b.style.transform = "none";
    const faceRects = faces.map((f) => f.getBoundingClientRect());
    const lines = t ? [...t.getClientRects()] : [];
    b.style.transform = tilt;
    const moreChip = b.querySelector(".rr-hs-pickers-more");
    return {
      text: t?.textContent ?? "",
      seats: (b.querySelector('[data-testid="hotseat-pickers"]')?.dataset.pickers || "").split(" ").filter(Boolean),
      faces: faces.map((f) => f.dataset.seat),
      moreFaces: moreChip ? Number(moreChip.textContent.replace("+", "")) : 0,
      more: b.classList.contains("is-more"),
      dir: t ? (t.matches(":dir(rtl)") ? "rtl" : "ltr") : null,
      faceClear: faceRects.every((f) => lines.every((x) => x.right <= f.left + 1 || x.left >= f.right - 1 || x.bottom <= f.top + 1 || x.top >= f.bottom - 1)),
      lines: t ? Math.round(t.getBoundingClientRect().height / (parseFloat(getComputedStyle(t).lineHeight) || 1)) : 0,
      height: Math.round(b.getBoundingClientRect().height),
    };
  });
  const feudRows = [...panel.querySelectorAll(".rr-hs-feud-row")]
    .filter((row) => row.querySelector(".rr-hs-pickers.is-named"))
    .map((row) => {
      const label = row.querySelector(".rr-hs-feud-label");
      const probe = label.cloneNode(true);
      probe.style.cssText = "position:absolute;visibility:hidden;width:max-content;white-space:nowrap;";
      row.appendChild(probe);
      const natural = probe.getBoundingClientRect().width;
      probe.remove();
      const rr = row.getBoundingClientRect();
      const pk = row.querySelector(".rr-hs-pickers").getBoundingClientRect();
      const chipRects = [...row.querySelectorAll(".rr-hs-picker")].map((c) => c.getBoundingClientRect());
      return {
        label: label.textContent,
        labelWidth: Math.round(label.getBoundingClientRect().width),
        labelNatural: Math.round(natural),
        rowWidth: Math.round(rr.width),
        pickers: row.querySelectorAll(".rr-hs-picker").length,
        pickersOut: Math.round(Math.max(0, pk.right - rr.right, ...chipRects.map((c) => c.right - rr.right), rr.left - pk.left)),
      };
    });
  const adv = panel.querySelector(".rr-advance")?.getBoundingClientRect();
  return {
    viewport: [innerWidth, innerHeight],
    panel: [Math.round(pr.top), Math.round(pr.bottom)],
    panelOut: Math.round(Math.max(0, pr.bottom - Math.min(zr.bottom, innerHeight), pr.right - innerWidth)),
    clipped: clipped.slice(0, 10).map(({ what, side, by }) => ({ what, side, by })),
    cut,
    board: clips ? { ...rectOf(br), margin } : null,
    boardParts,
    paradeOver,
    scores: { count: chips.length, hidden: chips.filter((c) => !inside(c.getBoundingClientRect())).length },
    bubbles,
    feudRows,
    countdown: adv ? { visible: inside(adv), bottom: Math.round(adv.bottom), panelBottom: Math.round(box.bottom) } : null,
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** A throwaway Vite dev server on 127.0.0.1 serving the harness at `/__fit`. */
async function startHarness(webRoot = path.join(REPO, "apps", "web")) {
  const req = createRequire(path.join(webRoot, "package.json"));
  const vite = await import(pathToFileURL(req.resolve("vite")).href);
  const jpFile = vite.normalizePath(path.join(webRoot, JP_HARNESS));
  const react = (await import(pathToFileURL(req.resolve("@vitejs/plugin-react")).href)).default;
  let port = await freePort();
  while (USER_PORTS.has(port)) port = await freePort();
  const page = (src) => `<!doctype html><html lang="en"><head><meta charset="UTF-8" /><title>Hot Seat fit</title></head><body><div id="root"></div><script type="module" src="${src}"></script></body></html>`;
  const server = await vite.createServer({
    root: webRoot,
    configFile: false,
    logLevel: "error",
    plugins: [
      react(),
      {
        name: "rr-hotseat-fit",
        // DER-77: the Jeopardy harness module, served from memory at its would-be path beside hotSeatFit.tsx.
        resolveId(id) {
          return id.split("?")[0] === JP_HARNESS ? jpFile : null;
        },
        load(id) {
          return id.split("?")[0] === jpFile ? JP_HARNESS_CODE : null;
        },
        configureServer(s) {
          s.middlewares.use(async (rq, res, next) => {
            if (!rq.url?.startsWith("/__fit")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(await s.transformIndexHtml(rq.url, page(rq.url.startsWith("/__fitjp") ? JP_HARNESS : HARNESS)));
          });
        },
      },
    ],
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false, ws: false },
  });
  await server.listen();
  return { server, url: `http://127.0.0.1:${port}` };
}

const gitHead = () => {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};

/**
 * Runs the fit check; returns the Proof result (`verdict` PASS/FAIL). `cases` picks case ids from either set;
 * `sizes` overrides both size lists (default `FIT_SIZES` for the reveals, `JEOPARDY_FIT_SIZES` for Jeopardy).
 */
export default async function hotseatFit({ cases = null, sizes = null } = {}) {
  const proof = new Proof({ runId: `fit-${newRunId()}`, gitHead: gitHead(), gmPort: 0, submitPort: 0 }, "hotseat-fit");
  const { server, url } = await startHarness();
  let browser = null;
  const report = {};
  try {
    const launched = await launchChromium();
    browser = launched.browser;
    proof.note(`browser: ${launched.executablePath} ${browser.version()} (headless=${!isHeaded()}); harness ${url}`);
    const probe = await browser.newPage();
    const listOf = async (route) => {
      await probe.goto(`${url}/${route}?case=?`);
      await probe.waitForFunction(() => window.__rrFit, null, { timeout: 60_000 });
      return (await probe.evaluate(() => window.__rrFit.error)).replace(/^.*one of /, "").split(", ");
    };
    const all = await listOf("__fit");
    const allJp = await listOf("__fitjp");
    await probe.close();
    const unknown = (cases ?? []).filter((id) => !all.includes(id) && !allJp.includes(id));
    if (unknown.length) proof.check(`fit: every --case is a known case (${[...all, ...allJp].join(", ")})`, false, { unknown });
    const ids = cases ? all.filter((id) => cases.includes(id)) : all;
    const jpIds = cases ? allJp.filter((id) => cases.includes(id)) : allJp;
    for (const size of ids.length ? (sizes ?? FIT_SIZES) : []) {
      const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      // The harness serves no HMR socket (hmr: false), so the Vite client's reconnect noise isn't a page error.
      page.on("console", (msg) => msg.type() === "error" && !/WebSocket|\[vite\]/.test(msg.text()) && errors.push(msg.text()));
      for (const id of ids) {
        const tag = `${id}-${size.width}x${size.height}`;
        await page.goto(`${url}/__fit?case=${encodeURIComponent(id)}`);
        await page.waitForFunction(() => window.__rrFit && document.querySelector('[data-testid="hotseat-tv"]'), null, { timeout: 30_000 });
        const fit = await page.evaluate(() => window.__rrFit);
        // The real TV waits out the pop-ins; finish them (layout never depends on them) once the fonts are in.
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        });
        const m = await page.evaluate(measure);
        const fails = fit.error ? [fit.error] : fitFails(m, fit);
        report[tag] = { fails, m };
        proof.page = page;
        await proof.capture(`fit-${tag}`);
        const full = m.bubbles?.filter((b) => !b.more).length ?? 0;
        const more = m.bubbles?.find((b) => b.more)?.text ?? "";
        proof.check(
          `TV ${size.width}×${size.height} · ${id}: ${fit.what ?? ""} — fits the panel, nothing cut, score chips on screen, every author once`,
          fails.length === 0,
          { fails, full, more, countdown: m.countdown, panel: m.panel, bubbles: m.bubbles?.map((b) => ({ more: b.more, seats: b.seats.length, faces: b.faces.length, lines: b.lines, h: b.height, dir: b.dir })), feudRows: m.feudRows },
        );
      }
      proof.check(`TV ${size.width}×${size.height}: no page errors`, errors.length === 0, errors);
      await context.close();
    }
    // DER-77: the Personal Jeopardy stage (grid, clue card with and without a photo, answer, final board).
    for (const size of jpIds.length ? (sizes ?? JEOPARDY_FIT_SIZES) : []) {
      const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
      await context.route("**/api/gm/media/**", (r) => r.fulfill({ status: 200, contentType: "image/svg+xml", body: JP_PHOTO_SVG }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (msg) => msg.type() === "error" && !/WebSocket|\[vite\]/.test(msg.text()) && errors.push(msg.text()));
      for (const id of jpIds) {
        const tag = `${id}-${size.width}x${size.height}`;
        await page.goto(`${url}/__fitjp?case=${encodeURIComponent(id)}`);
        await page.waitForFunction(() => window.__rrFit && document.querySelector('[data-testid="hotseat-tv"]'), null, { timeout: 30_000 });
        const fit = await page.evaluate(() => window.__rrFit);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => i.addEventListener("load", r, { once: true }) || i.addEventListener("error", r, { once: true })))));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        });
        const m = await page.evaluate(measure);
        const jm = await page.evaluate(measureJeopardy);
        const fails = fit.error ? [fit.error] : jeopardyFitFails(m, jm, fit.jeopardy);
        report[tag] = { fails, m: { panel: m.panel, panelOut: m.panelOut, clipped: m.clipped }, jm };
        proof.page = page;
        await proof.capture(`fit-${tag}`);
        proof.check(`TV ${size.width}×${size.height} · ${id}: Personal Jeopardy ${fit.what ?? ""} — fits the panel, nothing cut, every square on the grid, the photo inside its card`, fails.length === 0, { fails, jm });
      }
      proof.check(`TV ${size.width}×${size.height}: no page errors on the Jeopardy stage`, errors.length === 0, errors);
      await context.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    await server.close();
  }
  proof.writeJson("fit-report.json", report);
  return proof.finish();
}
