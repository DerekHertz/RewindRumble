/**
 * Turns a pasted 5×5 goal-bingo card into `BingoCell[]`.
 *
 * - `parseBingoFromHtml`: Google Docs clipboard HTML (`<table>`): shaded cells are done,
 *   struck-through text is the original goal (`revisedFrom`), trailing `Count:` / `Done:` lines
 *   become `progressNote`, and a centre free-space label ("Free", "Free Space", "Optional Freebie") is the free space.
 *   Anything but exactly 5 rows of 5 is reported, never truncated.
 * - `parseBingoFromText`: TSV (Sheets/Docs plain text), Markdown pipe tables, or 25 lines.
 * - `parseBingoFromJson`: our `BingoCard`, or any 25-item array of strings / `{ text|goal|label, completed|done|checked }`.
 *
 * Pure (no DOM), so it runs the same in the browser and in Vitest.
 */
import {
  BINGO_CELL_COUNT,
  BINGO_CENTER_INDEX,
  BINGO_MAX_TEXT_CHARS,
  BINGO_MAX_TITLE_CHARS,
  BINGO_SIZE,
  type BingoCell,
} from "@rewind-rumble/protocol";

export type BingoImportSource = "html" | "text" | "json";

export type BingoImport =
  | { ok: true; source: BingoImportSource; cells: BingoCell[]; title?: string }
  | { ok: false; error: string };

/**
 * One run of text inside a cell line; `struck` when drawn with a line through it, `shaded` when
 * an inner element (`p`/`span`/`div`…) paints a background behind it.
 */
interface Segment {
  text: string;
  struck: boolean;
  shaded?: boolean;
}

/** A cell before cleanup: its lines of segments, plus whether its background was shaded. */
interface RawCell {
  lines: Segment[][];
  shaded: boolean;
}

const fail = (error: string): BingoImport => ({ ok: false, error });

// ---------------------------------------------------------------------------
// Cell cleanup shared by every format
// ---------------------------------------------------------------------------

const NOTE_LINE = /^(count|done|progress|tally)\s*:/i;
const INLINE_NOTE = /\s+[(\[]?((?:count|progress|tally)\s*:.*?)[)\]]?$/i;
const DONE_MARKER = /^\s*(?:\[[xX✓✔]\]|[✓✔✅☑]️?|DONE\s*[:\-–]|\(done\))\s*/u;
const OPEN_MARKER = /^\s*(?:\[\s?\]|☐)\s*/u;
/** Only an actual freebie label — "Get a free library card" in the centre is an ordinary goal. */
const FREE_LABEL = /^(?:optional\s+)?(?:free(?:\s*(?:space|square|bie))?|freebie)\s*[!.]?$/i;

const collapse = (s: string) => s.replace(/[\s ]+/g, " ").trim();
const clamp = (s: string, max = BINGO_MAX_TEXT_CHARS) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Strips a leading done/open marker; returns the remaining text and whether it marked the goal done. */
function readMarker(text: string): { text: string; done: boolean } {
  const done = DONE_MARKER.exec(text);
  if (done) return { text: text.slice(done[0].length), done: true };
  const open = OPEN_MARKER.exec(text);
  return { text: open ? text.slice(open[0].length) : text, done: false };
}

/** `Count: 3` / `Done: Focaccia` — but not an all-caps `DONE: goal` done-marker. */
const isNoteLine = (line: string) => NOTE_LINE.test(line) && !line.startsWith("DONE");

/** True when every visible character of the cell sits on an inner shaded background. */
function textFullyShaded(raw: RawCell): boolean {
  const visible = raw.lines.flat().filter((s) => s.text.trim() !== "");
  return visible.length > 0 && visible.every((s) => s.shaded === true);
}

function buildCell(raw: RawCell, index: number): BingoCell {
  const struck: string[] = [];
  const goalLines: string[] = [];
  const notes: string[] = [];
  // A struck-out original anchors the cell, so a lone `Count:` line after it stays a note.
  const hasStruck = raw.lines.some((line) => line.some((s) => s.struck && s.text.trim() !== ""));
  for (const line of raw.lines) {
    const gone = collapse(line.filter((s) => s.struck).map((s) => s.text).join(" "));
    const kept = collapse(line.filter((s) => !s.struck).map((s) => s.text).join(" "));
    if (gone) struck.push(gone);
    if (!kept) continue;
    if (isNoteLine(kept) && (goalLines.length > 0 || hasStruck)) notes.push(kept);
    else goalLines.push(kept);
  }
  let { text, done } = readMarker(goalLines.join(" "));
  const inline = INLINE_NOTE.exec(text);
  if (inline && inline.index > 0) {
    notes.unshift(inline[1]);
    text = text.slice(0, inline.index);
  }
  text = collapse(text);
  const revisedFrom = collapse(struck.join(" "));
  const cell: BingoCell = { text: clamp(text), completed: raw.shaded || textFullyShaded(raw) || done };
  if (index === BINGO_CENTER_INDEX && (FREE_LABEL.test(text) || (!text && FREE_LABEL.test(revisedFrom)))) {
    cell.freeSpace = true;
  }
  if (notes.length > 0) cell.progressNote = clamp(notes.join(" · "));
  if (revisedFrom) cell.revisedFrom = clamp(revisedFrom);
  return cell;
}

function plainCell(text: string, index: number): BingoCell {
  return buildCell({ lines: text.split("\n").map(strikeMarkdown), shaded: false }, index);
}

/** `~~old~~ new` → struck + kept segments. */
function strikeMarkdown(line: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of line.matchAll(/~~(.+?)~~/g)) {
    if (m.index > last) out.push({ text: line.slice(last, m.index), struck: false });
    out.push({ text: m[1], struck: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last), struck: false });
  return out;
}

type GridResult = { ok: true; cells: BingoCell[] } | { ok: false; error: string };

const rawText = (c: RawCell) => collapse(c.lines.flat().map((s) => s.text).join(" "));
const isBlankRow = (r: RawCell[]) => r.every((c) => rawText(c) === "");
/** A merged title cell ("Mia's 2026 Bingo") or a "B I N G O" header above the goals. */
const isHeaderRow = (r: RawCell[]) => r.length === 1 || (r.length === BINGO_SIZE && r.every((c) => rawText(c).length <= 3));

function gridError(rows: RawCell[][]): string {
  const count = rows.flat().length;
  return `Found ${rows.length} row${rows.length === 1 ? "" : "s"} and ${count} square${count === 1 ? "" : "s"} — a bingo card needs 5 rows of 5.`;
}

/**
 * Exactly 5 rows of 5 (after dropping a title/header row and blank padding rows), or one row /
 * one column of 25. Anything else is reported, never truncated or re-flowed into shifted goals.
 */
function fromGrid(input: RawCell[][]): GridResult {
  let rows = input;
  while (rows.length > BINGO_SIZE && rows[1]?.length === BINGO_SIZE && isHeaderRow(rows[0])) rows = rows.slice(1);
  // Blank padding rows at the edges only; an empty row inside the 5×5 is a real (empty) row.
  while (rows.length > BINGO_SIZE && isBlankRow(rows[rows.length - 1])) rows = rows.slice(0, -1);
  while (rows.length > BINGO_SIZE && isBlankRow(rows[0])) rows = rows.slice(1);

  const flat = rows.flat();
  const singleLine = (rows.length === 1 || rows.every((r) => r.length === 1)) && flat.length === BINGO_CELL_COUNT;
  if (singleLine) return { ok: true, cells: flat.map(buildCell) };
  if (rows.length < BINGO_SIZE) return { ok: false, error: gridError(rows) };
  const ragged = rows.findIndex((r) => r.length !== BINGO_SIZE);
  if (ragged >= 0) {
    const n = rows[ragged].length;
    return {
      ok: false,
      error: `Row ${ragged + 1} has ${n} square${n === 1 ? "" : "s"} — every row of a bingo card needs exactly 5. Unmerge or fix that row, then copy the table again.`,
    };
  }
  if (rows.length > BINGO_SIZE) {
    return {
      ok: false,
      error: `Found ${rows.length} rows of 5 — a bingo card needs exactly 5. Copy just the 5×5 grid (or delete the extra rows) and paste again.`,
    };
  }
  return { ok: true, cells: flat.map(buildCell) };
}

// ---------------------------------------------------------------------------
// HTML (Google Docs clipboard)
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** A numeric character reference's code point, or U+FFFD when it can't be a real character. */
function codePointText(n: number): string {
  const valid = Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff);
  return String.fromCodePoint(valid ? n : 0xfffd);
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    const lower = e.toLowerCase();
    if (lower.startsWith("#x")) return codePointText(Number.parseInt(lower.slice(2), 16));
    if (lower.startsWith("#")) return codePointText(Number(lower.slice(1)));
    return ENTITIES[lower] ?? m;
  });
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function styleProp(style: string, prop: string): string | null {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i").exec(style);
  return m ? m[1].trim() : null;
}

/** "No colour of its own" — the parent's background shows through. */
const SEE_THROUGH = new Set(["", "transparent", "none", "inherit", "initial", "unset", "currentcolor", "#fff0", "#ffffff00"]);

/** Light named colours resolve to hex so they're judged exactly like `#fffafa`, `#f0fff0`… */
const NAMED_LIGHT: Record<string, string> = {
  white: "#ffffff",
  snow: "#fffafa",
  ghostwhite: "#f8f8ff",
  whitesmoke: "#f5f5f5",
  floralwhite: "#fffaf0",
  ivory: "#fffff0",
  mintcream: "#f5fffa",
  azure: "#f0ffff",
  aliceblue: "#f0f8ff",
  seashell: "#fff5ee",
  honeydew: "#f0fff0",
  lavenderblush: "#fff0f5",
  linen: "#faf0e6",
  oldlace: "#fdf5e6",
  cornsilk: "#fff8dc",
};

function hexRgba(h: string): number[] | null {
  const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
  if (full.length !== 6 && full.length !== 8) return null;
  const out = [0, 2, 4, 6].map((i) => (i < full.length ? Number.parseInt(full.slice(i, i + 2), 16) : 255));
  out[3] /= 255;
  return out;
}

/** `50%` → 0.5 of `max`; a bare number stays as-is. */
const component = (p: string, max: number) => (p.endsWith("%") ? (Number.parseFloat(p) / 100) * max : Number.parseFloat(p));

function fnRgba(v: string): number[] | null {
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(v);
  if (!fn) return null;
  const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const alpha = parts[3] === undefined ? 1 : component(parts[3], 1);
  if (fn[1].startsWith("hsl")) {
    // Only lightness matters for "is this white?": ≥ 98% reads as white paper.
    const l = Number.parseFloat(parts[2]);
    return Number.isNaN(l) || Number.isNaN(alpha) ? null : [l >= 98 ? 255 : 0, l >= 98 ? 255 : 0, l >= 98 ? 255 : 0, alpha];
  }
  const rgba = [component(parts[0], 255), component(parts[1], 255), component(parts[2], 255), alpha];
  return rgba.some((n) => Number.isNaN(n)) ? null : rgba;
}

/** True for any visible, non-white background colour. */
export function isShadedColor(raw: string | null): boolean {
  if (raw == null) return false;
  const v = raw.trim().toLowerCase().replace(/\s*!important$/, "");
  if (SEE_THROUGH.has(v)) return false;
  const hex = /^#([0-9a-f]{3,8})$/.exec(NAMED_LIGHT[v] ?? v);
  const rgba = hex ? hexRgba(hex[1]) : fnRgba(v);
  if (rgba) return rgba[3] > 0.05 && !(rgba[0] >= 250 && rgba[1] >= 250 && rgba[2] >= 250);
  if (hex) return false;
  // Any other named colour (yellow, lavender…) or a gradient counts as shading.
  return /^[a-z]+$/.test(v) || v.includes("gradient");
}

/** The element's own background: `"shaded"`, `"clear"` (an opaque white), or null when it has none. */
type Paint = "shaded" | "clear" | null;

function backgroundOf(attrs: string): Paint {
  const style = attr(attrs, "style") ?? "";
  const raw = styleProp(style, "background-color") ?? styleProp(style, "background") ?? attr(attrs, "bgcolor");
  if (raw == null) return null;
  const v = raw.trim().toLowerCase().replace(/\s*!important$/, "");
  if (SEE_THROUGH.has(v)) return null;
  return isShadedColor(v) ? "shaded" : "clear";
}

function isStrikeElement(tag: string, attrs: string): boolean {
  if (tag === "s" || tag === "del" || tag === "strike") return true;
  const style = attr(attrs, "style") ?? "";
  const deco = styleProp(style, "text-decoration") ?? styleProp(style, "text-decoration-line") ?? "";
  return /line-through/i.test(deco);
}

const VOID = new Set(["br", "img", "col", "meta", "hr", "input", "wbr", "link", "source"]);
const BLOCK_END = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr"]);

interface TableDraft {
  rows: RawCell[][];
  cell: RawCell | null;
  /** The current `<tr>`'s own background, shown through cells that have none. */
  rowPaint: Paint;
}

interface OpenElement {
  tag: string;
  strike: boolean;
  paint: Paint;
}

/** Every `<table>` in the HTML, innermost first, as rows of raw cells. */
function readTables(html: string): RawCell[][][] {
  const done: RawCell[][][] = [];
  const tables: TableDraft[] = [];
  const stack: OpenElement[] = [];
  const struckNow = () => stack.some((e) => e.strike);
  /** Whether the innermost painted element between the text and its `<td>` is shaded. */
  const innerShadedNow = () => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const e = stack[i];
      if (e.tag === "td" || e.tag === "th") return false;
      if (e.paint) return e.paint === "shaded";
    }
    return false;
  };
  const newLine = (t: TableDraft | undefined) => {
    const lines = t?.cell?.lines;
    if (lines && lines[lines.length - 1].length > 0) lines.push([]);
  };
  const source = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  for (const m of source.matchAll(/<(\/?)([a-zA-Z][\w:-]*)([^>]*)>|([^<]+)/g)) {
    const table = tables[tables.length - 1];
    if (m[4] !== undefined) {
      if (table?.cell) {
        const text = decodeEntities(m[4]);
        if (text) table.cell.lines[table.cell.lines.length - 1].push({ text, struck: struckNow(), shaded: innerShadedNow() });
      }
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrs = m[3] ?? "";
    if (!closing) {
      const paint = backgroundOf(attrs);
      if (tag === "table") tables.push({ rows: [], cell: null, rowPaint: null });
      else if (tag === "tr" && table) {
        table.rows.push([]);
        table.rowPaint = paint;
      } else if ((tag === "td" || tag === "th") && table) {
        if (table.rows.length === 0) table.rows.push([]);
        table.cell = { lines: [[]], shaded: (paint ?? table.rowPaint) === "shaded" };
        table.rows[table.rows.length - 1].push(table.cell);
      } else if (tag === "br") newLine(table);
      if (!VOID.has(tag) && !attrs.trimEnd().endsWith("/")) stack.push({ tag, strike: isStrikeElement(tag, attrs), paint });
      continue;
    }
    const at = stack.map((e) => e.tag).lastIndexOf(tag);
    if (at >= 0) stack.length = at;
    if (tag === "table" && table) {
      tables.pop();
      done.push(table.rows.filter((r) => r.length > 0));
    } else if ((tag === "td" || tag === "th") && table) {
      table.cell = null;
    } else if (tag === "tr" && table) {
      table.rowPaint = null;
      newLine(table);
    } else if (BLOCK_END.has(tag)) {
      newLine(table);
    }
  }
  // Unclosed tables (a truncated clipboard) still count.
  for (const t of tables.reverse()) done.push(t.rows.filter((r) => r.length > 0));
  return done;
}

export function parseBingoFromHtml(html: string): BingoImport {
  const tables = readTables(html);
  if (tables.length === 0) return fail("No table found — copy the whole 5×5 table from Google Docs.");
  let firstError: string | null = null;
  let biggest = -1;
  for (const rows of tables) {
    const grid = fromGrid(rows);
    if (grid.ok) return { ok: true, source: "html", cells: grid.cells };
    // Explain the most card-like table (the most squares), not a layout wrapper.
    const size = rows.flat().length;
    if (size > biggest) {
      biggest = size;
      firstError = grid.error;
    }
  }
  return fail(firstError ?? gridError(tables[tables.length - 1]));
}

// ---------------------------------------------------------------------------
// Plain text: TSV, Markdown tables, or 25 lines
// ---------------------------------------------------------------------------

/** Tab-separated rows; a field in double quotes may hold newlines (Google Sheets copies). */
function readTsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === "\t") {
      rows[rows.length - 1].push(field);
      field = "";
    } else if (ch === "\n") {
      rows[rows.length - 1].push(field);
      rows.push([]);
      field = "";
    } else field += ch;
  }
  rows[rows.length - 1].push(field);
  // Drop blank lines, but keep a tab-structured row even when every square in it is empty.
  return rows.filter((r) => r.length > 1 || r[0].trim() !== "");
}

function readMarkdownTable(lines: string[]): string[][] {
  return lines
    .filter((l) => l.trim().startsWith("|"))
    .map((l) =>
      l
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.replace(/<br\s*\/?>/gi, "\n").trim()),
    )
    .filter((cells) => !cells.every((c) => /^:?-+:?$/.test(c)));
}

const BULLET = /^\s*(?:[-*•·◦▪]|\d{1,2}[.)]|[a-z][.)])\s+/i;

function readList(lines: string[]): string[] | string {
  const items: string[] = [];
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const line = raw.replace(BULLET, "").trim();
    if (isNoteLine(line) && items.length > 0) {
      items[items.length - 1] += `\n${line}`;
    } else {
      items.push(line);
    }
  }
  if (items.length !== BINGO_CELL_COUNT) return `Found ${items.length} goals — a bingo card needs exactly 25 (one per line).`;
  return items;
}

function textGrid(rows: string[][]): BingoImport {
  const grid = fromGrid(rows.map((r) => r.map((t) => ({ lines: t.split("\n").map(strikeMarkdown), shaded: false }))));
  return grid.ok ? { ok: true, source: "text", cells: grid.cells } : fail(grid.error);
}

export function parseBingoFromText(text: string): BingoImport {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/^﻿/, "");
  if (!normalized.trim()) return fail("The clipboard is empty — copy your bingo card first.");
  const trimmed = normalized.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const json = parseBingoFromJson(trimmed);
    if (json.ok) return json;
  }
  const lines = normalized.split("\n");
  if (lines.filter((l) => l.trim().startsWith("|")).length >= BINGO_SIZE) {
    return textGrid(readMarkdownTable(lines));
  }
  if (normalized.includes("\t")) return textGrid(readTsv(normalized));
  const items = readList(lines);
  if (typeof items === "string") return fail(items);
  return { ok: true, source: "text", cells: items.map(plainCell) };
}

// ---------------------------------------------------------------------------
// JSON: our BingoCard or a generic 25-item array
// ---------------------------------------------------------------------------

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const isRecord = (v: Json | undefined): v is { [k: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);

function pickString(o: { [k: string]: Json }, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string") return v;
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

function pickFlag(o: { [k: string]: Json }, keys: string[]): boolean {
  return keys.some((k) => {
    const v = o[k];
    return v === true || v === 1 || (typeof v === "string" && /^(true|yes|y|done|x|1)$/i.test(v.trim()));
  });
}

function jsonCell(item: Json, index: number): BingoCell | null {
  if (typeof item === "string") return plainCell(item, index);
  if (!isRecord(item)) return null;
  const text = pickString(item, ["text", "goal", "label", "title", "name", "value"]);
  if (text === undefined) return null;
  const base = plainCell(text, index);
  const note = pickString(item, ["progressNote", "progress", "note", "notes"]);
  const revised = pickString(item, ["revisedFrom", "original", "originalGoal", "was"]);
  const cell: BingoCell = {
    ...base,
    completed: base.completed || pickFlag(item, ["completed", "done", "checked", "complete", "isDone", "marked"]),
  };
  if (pickFlag(item, ["freeSpace", "free", "isFree"])) cell.freeSpace = true;
  if (pickFlag(item, ["highlight", "starred", "star"])) cell.highlight = true;
  if (note?.trim()) cell.progressNote = clamp(collapse(note));
  if (revised?.trim()) cell.revisedFrom = clamp(collapse(revised));
  return cell;
}

function itemsOf(data: Json): { items: Json[]; title?: string } | null {
  if (Array.isArray(data)) {
    const items: Json[] = data.length === BINGO_SIZE && data.every((r) => Array.isArray(r)) ? data.flat() : data;
    return { items };
  }
  if (!isRecord(data)) return null;
  if (isRecord(data.card)) return itemsOf(data.card);
  const title = typeof data.title === "string" ? data.title : undefined;
  for (const key of ["cells", "goals", "squares", "items", "board", "grid"]) {
    const v = data[key];
    if (Array.isArray(v)) {
      const inner = itemsOf(v);
      return inner ? { items: inner.items, title } : null;
    }
  }
  return null;
}

export function parseBingoFromJson(jsonText: string): BingoImport {
  let data: Json;
  try {
    data = JSON.parse(jsonText.replace(/^﻿/, ""));
  } catch {
    return fail("That file isn't valid JSON.");
  }
  const found = itemsOf(data);
  if (!found) return fail("No goals found — expected a `cells` array or a list of 25 goals.");
  if (found.items.length !== BINGO_CELL_COUNT) return fail(`Found ${found.items.length} goals — a bingo card needs exactly 25.`);
  const cells: BingoCell[] = [];
  for (const [i, item] of found.items.entries()) {
    const cell = jsonCell(item, i);
    if (!cell) return fail(`Goal ${i + 1} has no text (use "text", "goal" or "label").`);
    cells.push(cell);
  }
  const title = found.title?.trim();
  return title ? { ok: true, source: "json", cells, title: clamp(collapse(title), BINGO_MAX_TITLE_CHARS) } : { ok: true, source: "json", cells };
}

/** What the paste box calls: rich HTML first (keeps shading + strikethrough), then plain text. */
export function parseBingoClipboard(data: { html?: string | null; text?: string | null }): BingoImport {
  let htmlError: string | null = null;
  if (data.html && /<t[dh][\s>]/i.test(data.html)) {
    const fromHtml = parseBingoFromHtml(data.html);
    if (fromHtml.ok) return fromHtml;
    htmlError = fromHtml.error;
  }
  if (data.text?.trim()) {
    const fromText = parseBingoFromText(data.text);
    return fromText.ok || !htmlError ? fromText : fail(htmlError);
  }
  return fail(htmlError ?? "Nothing to import — copy a 5×5 table or a list of 25 goals first.");
}
