/**
 * Turns a pasted 5×5 goal-bingo card into `BingoCell[]`.
 *
 * - `parseBingoFromHtml`: Google Docs clipboard HTML (`<table>`): shaded cells are done,
 *   struck-through text is the original goal (`revisedFrom`), trailing `Count:` / `Done:` lines
 *   become `progressNote`, and a centre "free"/"freebie" square is the free space.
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

/** One run of text inside a cell line; `struck` when drawn with a line through it. */
interface Segment {
  text: string;
  struck: boolean;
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
const FREE_TEXT = /\bfree(?:bie)?\b/i;

const collapse = (s: string) => s.replace(/[\s ]+/g, " ").trim();
const clamp = (s: string, max = BINGO_MAX_TEXT_CHARS) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Strips a leading done/open marker; returns the remaining text and whether it marked the goal done. */
function readMarker(text: string): { text: string; done: boolean } {
  const done = DONE_MARKER.exec(text);
  if (done) return { text: text.slice(done[0].length), done: true };
  const open = OPEN_MARKER.exec(text);
  return { text: open ? text.slice(open[0].length) : text, done: false };
}

function buildCell(raw: RawCell, index: number): BingoCell {
  const struck: string[] = [];
  const goalLines: string[] = [];
  const notes: string[] = [];
  for (const line of raw.lines) {
    const gone = collapse(line.filter((s) => s.struck).map((s) => s.text).join(" "));
    const kept = collapse(line.filter((s) => !s.struck).map((s) => s.text).join(" "));
    if (gone) struck.push(gone);
    if (!kept) continue;
    if (NOTE_LINE.test(kept) && goalLines.length > 0) notes.push(kept);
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
  const cell: BingoCell = { text: clamp(text), completed: raw.shaded || done };
  if (index === BINGO_CENTER_INDEX && (FREE_TEXT.test(text) || (!text && FREE_TEXT.test(revisedFrom)))) {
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

function fromGrid(rows: RawCell[][]): BingoCell[] | null {
  const fives = rows.filter((r) => r.length === BINGO_SIZE);
  const flat = rows.flat();
  let cells: RawCell[];
  if (fives.length >= BINGO_SIZE) {
    // A header row like "B I N G O" sits above the goals: drop short leading rows.
    const body = fives.length > BINGO_SIZE && fives[0].every((c) => rawText(c).length <= 3) ? fives.slice(1) : fives;
    cells = body.slice(0, BINGO_SIZE).flat();
  } else if (flat.length === BINGO_CELL_COUNT) {
    cells = flat;
  } else {
    return null;
  }
  return cells.map(buildCell);
}

const rawText = (c: RawCell) => collapse(c.lines.flat().map((s) => s.text).join(" "));

function gridError(rows: RawCell[][] | string[][]): string {
  const count = rows.flat().length;
  return `Found ${rows.length} row${rows.length === 1 ? "" : "s"} and ${count} square${count === 1 ? "" : "s"} — a bingo card needs 5 rows of 5.`;
}

// ---------------------------------------------------------------------------
// HTML (Google Docs clipboard)
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    const lower = e.toLowerCase();
    if (lower.startsWith("#x")) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16) || 32);
    if (lower.startsWith("#")) return String.fromCodePoint(Number(lower.slice(1)) || 32);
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

const NAMED_CLEAR = new Set(["", "white", "transparent", "none", "inherit", "initial", "unset", "currentcolor", "#fff0", "#ffffff00"]);

/** True for any visible, non-white background colour. */
export function isShadedColor(raw: string | null): boolean {
  if (raw == null) return false;
  const v = raw.trim().toLowerCase().replace(/\s*!important$/, "");
  if (NAMED_CLEAR.has(v)) return false;
  let rgba: number[] | null = null;
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    const h = hex[1];
    const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
    if (full.length !== 6 && full.length !== 8) return false;
    rgba = [0, 2, 4, 6].map((i) => (i < full.length ? Number.parseInt(full.slice(i, i + 2), 16) : 255));
    rgba[3] /= 255;
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(v);
  if (fn) {
    const parts = fn[1].split(/[\s,/]+/).filter(Boolean).map((p) => (p.endsWith("%") ? (Number.parseFloat(p) / 100) * 255 : Number.parseFloat(p)));
    if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return false;
    const alpha = parts[3] === undefined ? 1 : fn[1].includes("%") && parts[3] > 1 ? parts[3] / 255 : parts[3];
    rgba = [parts[0], parts[1], parts[2], alpha];
  }
  if (rgba) return rgba[3] > 0.05 && !(rgba[0] >= 250 && rgba[1] >= 250 && rgba[2] >= 250);
  // Any other named colour (yellow, lavender…) or a gradient counts as shading.
  return /^[a-z]+$/.test(v) || v.includes("gradient");
}

function cellBackground(attrs: string): string | null {
  const style = attr(attrs, "style") ?? "";
  const bg = styleProp(style, "background-color") ?? styleProp(style, "background");
  return bg ?? attr(attrs, "bgcolor");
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
}

/** Every `<table>` in the HTML, innermost first, as rows of raw cells. */
function readTables(html: string): RawCell[][][] {
  const done: RawCell[][][] = [];
  const tables: TableDraft[] = [];
  const stack: { tag: string; strike: boolean }[] = [];
  const struckNow = () => stack.some((e) => e.strike);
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
        if (text) table.cell.lines[table.cell.lines.length - 1].push({ text, struck: struckNow() });
      }
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrs = m[3] ?? "";
    if (!closing) {
      if (tag === "table") tables.push({ rows: [], cell: null });
      else if (tag === "tr" && table) table.rows.push([]);
      else if ((tag === "td" || tag === "th") && table) {
        if (table.rows.length === 0) table.rows.push([]);
        table.cell = { lines: [[]], shaded: isShadedColor(cellBackground(attrs)) };
        table.rows[table.rows.length - 1].push(table.cell);
      } else if (tag === "br") newLine(table);
      if (!VOID.has(tag) && !attrs.trimEnd().endsWith("/")) stack.push({ tag, strike: isStrikeElement(tag, attrs) });
      continue;
    }
    const at = stack.map((e) => e.tag).lastIndexOf(tag);
    if (at >= 0) stack.length = at;
    if (tag === "table" && table) {
      tables.pop();
      done.push(table.rows.filter((r) => r.length > 0));
    } else if ((tag === "td" || tag === "th") && table) {
      table.cell = null;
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
  for (const rows of tables) {
    const cells = fromGrid(rows);
    if (cells) return { ok: true, source: "html", cells };
  }
  return fail(gridError(tables[tables.length - 1]));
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
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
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
    if (NOTE_LINE.test(line) && items.length > 0 && !line.startsWith("DONE")) {
      items[items.length - 1] += `\n${line}`;
    } else {
      items.push(line);
    }
  }
  if (items.length !== BINGO_CELL_COUNT) return `Found ${items.length} goals — a bingo card needs exactly 25 (one per line).`;
  return items;
}

function textGrid(rows: string[][]): BingoCell[] | null {
  const raw: RawCell[][] = rows.map((r) => r.map((t) => ({ lines: t.split("\n").map(strikeMarkdown), shaded: false })));
  return fromGrid(raw);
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
    const rows = readMarkdownTable(lines);
    const cells = textGrid(rows);
    return cells ? { ok: true, source: "text", cells } : fail(gridError(rows));
  }
  if (normalized.includes("\t")) {
    const rows = readTsv(normalized);
    const cells = textGrid(rows);
    return cells ? { ok: true, source: "text", cells } : fail(gridError(rows));
  }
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
