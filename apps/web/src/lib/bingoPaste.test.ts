import { describe, expect, it } from "vitest";
import type { BingoCell } from "@rewind-rumble/protocol";
import { isShadedColor, parseBingoClipboard, parseBingoFromHtml, parseBingoFromJson, parseBingoFromText, type BingoImport } from "./bingoPaste";

// ---------------------------------------------------------------------------
// Realistic Google Docs clipboard HTML
// ---------------------------------------------------------------------------

const LAVENDER = "#d9d2e9";
const MINT = "#d9ead3";

const span = (text: string, strike = false) =>
  `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;font-style:normal;font-variant:normal;text-decoration:${strike ? "line-through" : "none"};-webkit-text-decoration-skip:none;text-decoration-skip-ink:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">${text}</span>`;
const p = (...spans: string[]) => `<p dir="ltr" style="line-height:1.2;margin-top:0pt;margin-bottom:0pt;">${spans.join("")}</p>`;
const td = (bg: string, ...paras: string[]) =>
  `<td style="border-left:solid #000000 1pt;border-right:solid #000000 1pt;border-bottom:solid #000000 1pt;border-top:solid #000000 1pt;vertical-align:top;background-color:${bg};padding:5pt 5pt 5pt 5pt;overflow:hidden;overflow-wrap:break-word;">${paras.join("")}</td>`;
const docsTable = (rows: string[][]) =>
  `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-4f1c2d3e-7fff-8a9b-0c1d-2e3f4a5b6c7d"><div dir="ltr" style="margin-left:0pt;" align="left"><table style="border:none;border-collapse:collapse;"><colgroup>${'<col width="125" />'.repeat(5)}</colgroup><tbody>${rows
    .map((r) => `<tr style="height:42pt">${r.join("")}</tr>`)
    .join("\n")}</tbody></table></div><br /></b>`;

function ok(r: BingoImport): BingoCell[] {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.cells;
}

function nanaCard(): string[][] {
  const rows: string[][] = [];
  for (let r = 0; r < 5; r++) {
    const row: string[] = [];
    for (let c = 0; c < 5; c++) row.push(td(r === 0 ? LAVENDER : "#ffffff", p(span(`Goal ${r * 5 + c + 1}`))));
    rows.push(row);
  }
  rows[1][1] = td(LAVENDER, p(span("Run a marathon", true)), p(span("Walk to the mailbox, briskly")));
  rows[1][2] = td("#ffffff", p(span("Read 12 books")), p(span("Count: 12")));
  rows[1][3] = td(MINT, p(span("Bake bread from scratch")), p(span("Done: Focaccia, Cookies, Sourdough")));
  rows[1][4] = td("transparent", p(span("Stop forwarding chain emails")));
  rows[2][2] = td("#ffffff", p(span("Optional Freebie")));
  rows[2][3] = td("rgb(255, 242, 204)", p(span("Name the squirrel &amp; feed him")));
  rows[2][4] = td("rgba(0, 0, 0, 0)", p(span("Repaint the porch")));
  rows[3][0] = td("rgb(255, 255, 255)", p(span("Try sushi"), span(" (raw)")));
  return rows;
}

describe("parseBingoFromHtml (Google Docs)", () => {
  const cells = ok(parseBingoFromHtml(docsTable(nanaCard())));

  it("reads a 5×5 table row-major", () => {
    expect(cells).toHaveLength(25);
    expect(cells[0].text).toBe("Goal 1");
    expect(cells[24].text).toBe("Goal 25");
  });

  it("marks lavender, mint and yellow shading as done and white/transparent as open", () => {
    expect(cells.slice(0, 5).every((c) => c.completed)).toBe(true);
    expect(cells[6].completed).toBe(true); // lavender
    expect(cells[8].completed).toBe(true); // mint
    expect(cells[13].completed).toBe(true); // rgb yellow
    expect(cells[7].completed).toBe(false); // #ffffff
    expect(cells[9].completed).toBe(false); // transparent
    expect(cells[14].completed).toBe(false); // rgba(0,0,0,0)
    expect(cells[15].completed).toBe(false); // rgb(255,255,255)
  });

  it("splits struck-through text into revisedFrom", () => {
    expect(cells[6]).toEqual({ text: "Walk to the mailbox, briskly", completed: true, revisedFrom: "Run a marathon" });
  });

  it("pulls Count: / Done: lines into progressNote", () => {
    expect(cells[7]).toEqual({ text: "Read 12 books", completed: false, progressNote: "Count: 12" });
    expect(cells[8]).toEqual({ text: "Bake bread from scratch", completed: true, progressNote: "Done: Focaccia, Cookies, Sourdough" });
  });

  it("recognises the centre freebie and decodes entities and split spans", () => {
    expect(cells[12]).toEqual({ text: "Optional Freebie", completed: false, freeSpace: true });
    expect(cells[13].text).toBe("Name the squirrel & feed him");
    expect(cells[15].text).toBe("Try sushi (raw)");
    expect(cells.filter((c) => c.freeSpace)).toHaveLength(1);
  });

  it("handles the Windows clipboard fragment wrapper", () => {
    const html = `<html><body>\r\n<!--StartFragment-->${docsTable(nanaCard())}<!--EndFragment-->\r\n</body></html>`;
    expect(ok(parseBingoFromHtml(html))).toEqual(cells);
  });

  it("understands <s>, <del>, <strike>, bgcolor and <br>", () => {
    const rows = nanaCard();
    rows[4][0] = `<td bgcolor="#fce5cd"><s>Sell the boat</s> Sell the canoe<br>Count: 0 canoes</td>`;
    rows[4][1] = `<td><del>Learn Italian</del><br><strike>Learn Spanish</strike><br>Learn to say ciao</td>`;
    rows[4][2] = `<td style="background:#ffffff"><span style="text-decoration-line: line-through">Old</span>New</td>`;
    const out = ok(parseBingoFromHtml(docsTable(rows)));
    expect(out[20]).toEqual({ text: "Sell the canoe", completed: true, progressNote: "Count: 0 canoes", revisedFrom: "Sell the boat" });
    expect(out[21]).toEqual({ text: "Learn to say ciao", completed: false, revisedFrom: "Learn Italian Learn Spanish" });
    expect(out[22]).toEqual({ text: "New", completed: false, revisedFrom: "Old" });
  });

  it("skips a B-I-N-G-O header row", () => {
    const header = ["B", "I", "N", "G", "O"].map((l) => td("#ffffff", p(span(l))));
    const out = ok(parseBingoFromHtml(docsTable([header, ...nanaCard()])));
    expect(out[0].text).toBe("Goal 1");
    expect(out).toHaveLength(25);
  });

  it("finds the card inside a layout table", () => {
    const inner = docsTable(nanaCard()).replace(/<\/?b[^>]*>|<meta[^>]*>/g, "");
    const out = ok(parseBingoFromHtml(`<table><tr><td>${inner}</td><td>Sidebar</td></tr></table>`));
    expect(out[6].revisedFrom).toBe("Run a marathon");
  });

  it("explains a table that isn't 5×5", () => {
    const r = parseBingoFromHtml(docsTable(nanaCard().slice(0, 3)));
    expect(r).toEqual({ ok: false, error: "Found 3 rows and 15 squares — a bingo card needs 5 rows of 5." });
    expect(parseBingoFromHtml("<p>Just some words</p>").ok).toBe(false);
  });
});

describe("isShadedColor", () => {
  it.each([
    ["#d9d2e9", true],
    ["#D9EAD3", true],
    ["#ff0", true],
    ["rgb(217, 210, 233)", true],
    ["rgba(217,210,233,0.6)", true],
    ["yellow", true],
    ["lavender", true],
    ["#fff", false],
    ["#ffffff", false],
    ["#FFFFFF", false],
    ["#fefefe", false],
    ["rgb(255, 255, 255)", false],
    ["rgba(255,255,255,1)", false],
    ["transparent", false],
    ["rgba(0, 0, 0, 0)", false],
    ["#ffffff00", false],
    ["white", false],
    ["", false],
  ])("%s → %s", (color, shaded) => {
    expect(isShadedColor(color)).toBe(shaded);
  });
  it("treats a missing colour as unshaded", () => {
    expect(isShadedColor(null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Plain text fallbacks
// ---------------------------------------------------------------------------

const goals = Array.from({ length: 25 }, (_, i) => `Goal ${i + 1}`);

describe("parseBingoFromText", () => {
  it("reads a tab-separated 5×5 table with done markers", () => {
    const rows = [0, 1, 2, 3, 4].map((r) => goals.slice(r * 5, r * 5 + 5));
    rows[0][0] = "[x] Read 12 books";
    rows[0][1] = "✅ Run a 10K";
    rows[2][2] = "Free space";
    rows[3][3] = '"Bake bread\nDone: Focaccia, Cookies"';
    const cells = ok(parseBingoFromText(rows.map((r) => r.join("\t")).join("\r\n")));
    expect(cells).toHaveLength(25);
    expect(cells[0]).toEqual({ text: "Read 12 books", completed: true });
    expect(cells[1]).toEqual({ text: "Run a 10K", completed: true });
    expect(cells[2]).toEqual({ text: "Goal 3", completed: false });
    expect(cells[12]).toEqual({ text: "Free space", completed: false, freeSpace: true });
    expect(cells[18]).toEqual({ text: "Bake bread", completed: false, progressNote: "Done: Focaccia, Cookies" });
  });

  it("reads a Markdown pipe table with ~~strikethrough~~", () => {
    const rows = [0, 1, 2, 3, 4].map((r) => goals.slice(r * 5, r * 5 + 5));
    rows[1][0] = "✓ ~~Run a marathon~~ Walk a 5K";
    rows[4][4] = "Read 50 books (Count: 38)";
    const md = ["| B | I | N | G | O |", "|---|---|:-:|---|---|", ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
    const cells = ok(parseBingoFromText(md));
    expect(cells[0].text).toBe("Goal 1");
    expect(cells[5]).toEqual({ text: "Walk a 5K", completed: true, revisedFrom: "Run a marathon" });
    expect(cells[24]).toEqual({ text: "Read 50 books", completed: false, progressNote: "Count: 38" });
  });

  it("reads 25 bulleted / numbered lines and attaches note lines to the goal above", () => {
    const lines = goals.map((g, i) => (i % 3 === 0 ? `- ${g}` : `${i + 1}. ${g}`));
    lines[0] = "- [x] Learn a dance";
    lines[1] = "2. DONE: Beat Pops at Scrabble";
    lines[2] = "3. [ ] Bake bread";
    lines[3] = "• ✔ Visit the library\n    - Count: 3 visits";
    lines[12] = "13. Optional Freebie";
    const cells = ok(parseBingoFromText(`\n${lines.join("\n")}\n\n`));
    expect(cells[0]).toEqual({ text: "Learn a dance", completed: true });
    expect(cells[1]).toEqual({ text: "Beat Pops at Scrabble", completed: true });
    expect(cells[2]).toEqual({ text: "Bake bread", completed: false });
    expect(cells[3]).toEqual({ text: "Visit the library", completed: true, progressNote: "Count: 3 visits" });
    expect(cells[12].freeSpace).toBe(true);
    expect(cells[24].text).toBe("Goal 25");
  });

  it("counts goals when the list is the wrong length", () => {
    expect(parseBingoFromText(goals.slice(0, 24).join("\n"))).toEqual({
      ok: false,
      error: "Found 24 goals — a bingo card needs exactly 25 (one per line).",
    });
    expect(parseBingoFromText("   ").ok).toBe(false);
  });

  it("hands JSON-looking text to the JSON parser", () => {
    expect(ok(parseBingoFromText(JSON.stringify(goals)))[24].text).toBe("Goal 25");
  });
});

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

describe("parseBingoFromJson", () => {
  it("round-trips our BingoCard shape and drops server-only media ids", () => {
    const cells: BingoCell[] = goals.map((text, i) => ({ text, completed: i < 5 }));
    cells[3] = { text: "Walk a 5K", completed: true, revisedFrom: "Run a marathon", progressNote: "Count: 1", highlight: true, mediaId: "abc" };
    cells[12] = { text: "Optional Freebie", completed: true, freeSpace: true };
    const card = { memberId: "m1", title: "Mia's 2026 Bingo", cells, updatedAt: "2026-12-01T00:00:00Z" };
    const r = parseBingoFromJson(JSON.stringify(card));
    expect(r.ok && r.title).toBe("Mia's 2026 Bingo");
    const out = ok(r);
    expect(out[3]).toEqual({ text: "Walk a 5K", completed: true, revisedFrom: "Run a marathon", progressNote: "Count: 1", highlight: true });
    expect(out[12]).toEqual({ text: "Optional Freebie", completed: true, freeSpace: true });
    expect(out.filter((c) => c.completed)).toHaveLength(6);
    // The PUT response shape works too.
    expect(ok(parseBingoFromJson(JSON.stringify({ card, summary: {} })))).toEqual(out);
  });

  it("accepts a plain array of strings and a 5×5 nested array", () => {
    expect(ok(parseBingoFromJson(JSON.stringify(goals)))[0]).toEqual({ text: "Goal 1", completed: false });
    const nested = [0, 1, 2, 3, 4].map((r) => goals.slice(r * 5, r * 5 + 5));
    expect(ok(parseBingoFromJson(JSON.stringify(nested)))[7].text).toBe("Goal 8");
  });

  it("accepts generic goal objects from other bingo apps", () => {
    const items = goals.map((g, i) =>
      i % 3 === 0 ? { goal: g, done: true } : i % 3 === 1 ? { label: g, checked: "yes" } : { text: g, completed: false, note: "Count: 2" },
    );
    const out = ok(parseBingoFromJson(JSON.stringify({ title: "From my app", goals: items })));
    expect(out[0]).toEqual({ text: "Goal 1", completed: true });
    expect(out[1]).toEqual({ text: "Goal 2", completed: true });
    expect(out[2]).toEqual({ text: "Goal 3", completed: false, progressNote: "Count: 2" });
  });

  it("explains what's wrong", () => {
    expect(parseBingoFromJson("{nope")).toEqual({ ok: false, error: "That file isn't valid JSON." });
    expect(parseBingoFromJson(JSON.stringify(goals.slice(1)))).toEqual({ ok: false, error: "Found 24 goals — a bingo card needs exactly 25." });
    expect(parseBingoFromJson(JSON.stringify({ hello: 1 })).ok).toBe(false);
    const missing = [...goals.slice(0, 24), { completed: true }];
    expect(parseBingoFromJson(JSON.stringify(missing))).toEqual({ ok: false, error: 'Goal 25 has no text (use "text", "goal" or "label").' });
  });
});

describe("parseBingoClipboard", () => {
  it("prefers rich HTML so shading and strikethrough survive", () => {
    const r = parseBingoClipboard({ html: docsTable(nanaCard()), text: goals.join("\n") });
    expect(r.ok && r.source).toBe("html");
    expect(ok(r)[6].revisedFrom).toBe("Run a marathon");
  });

  it("falls back to plain text when there's no table", () => {
    const r = parseBingoClipboard({ html: "<p>hi</p>", text: goals.join("\n") });
    expect(r.ok && r.source).toBe("text");
  });

  it("reports the HTML problem when the text fallback also fails", () => {
    const r = parseBingoClipboard({ html: docsTable(nanaCard().slice(0, 4)), text: "a\nb" });
    expect(r).toEqual({ ok: false, error: "Found 4 rows and 20 squares — a bingo card needs 5 rows of 5." });
    expect(parseBingoClipboard({}).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// PR #15 review fixes
// ---------------------------------------------------------------------------

describe("Google Docs shading beyond the <td>", () => {
  const plainTd = (...paras: string[]) => `<td style="vertical-align:top;padding:5pt;">${paras.join("")}</td>`;
  const grid = () => [0, 1, 2, 3, 4].map((r) => [0, 1, 2, 3, 4].map((c) => plainTd(p(span(`Goal ${r * 5 + c + 1}`)))));

  it("inherits a shaded <tr> unless the cell paints its own background", () => {
    const rows = grid();
    rows[1][4] = td("#ffffff", p(span("White override")));
    const html = docsTable(rows).replace(/<tr style="height:42pt">/g, (m, offset: number, all: string) =>
      all.slice(0, offset).split("<tr").length - 1 === 1 ? `<tr style="height:42pt;background-color:${MINT}">` : m,
    );
    const out = ok(parseBingoFromHtml(html));
    expect(out.slice(5, 9).every((c) => c.completed)).toBe(true);
    expect(out[9].completed).toBe(false);
    expect(out[0].completed).toBe(false);
    expect(out[10].completed).toBe(false);
  });

  it("counts a cell whose text is fully covered by a shaded <p>/<span>/<div>", () => {
    const rows = grid();
    rows[0][0] = plainTd(`<p style="background-color:${LAVENDER}">${span("Shaded paragraph")}</p>`);
    rows[0][1] = plainTd(p(`<span style="background-color:#fce5cd">Highlighted span</span>`));
    rows[0][2] = plainTd(`<div style="background:rgb(255, 242, 204)"><p>${span("Line one")}</p><p>${span("Count: 2")}</p></div>`);
    rows[0][3] = plainTd(p(`<span style="background-color:#fce5cd">Half</span>`, span(" not highlighted")));
    rows[0][4] = plainTd(`<p style="background-color:#ffffff">${span("White paragraph")}</p>`);
    const out = ok(parseBingoFromHtml(docsTable(rows)));
    expect(out[0]).toEqual({ text: "Shaded paragraph", completed: true });
    expect(out[1].completed).toBe(true);
    expect(out[2]).toEqual({ text: "Line one", completed: true, progressNote: "Count: 2" });
    expect(out[3].completed).toBe(false);
    expect(out[4].completed).toBe(false);
  });
});

describe("isShadedColor edge cases", () => {
  it.each([
    ["rgba(217, 210, 233, 0.1%)", false], // 0.001 alpha, not 0.255
    ["rgba(217 210 233 / 0.1%)", false],
    ["rgba(217 210 233 / 10%)", true],
    ["rgba(217, 210, 233, 50%)", true],
    ["rgb(100%, 100%, 100%)", false],
    ["rgb(85%, 82%, 91%)", true],
    ["white", false],
    ["snow", false], // #fffafa
    ["#fffafa", false],
    ["ivory", true], // #fffff0, same as its hex
    ["#fffff0", true],
    ["WHITE !important", false],
    ["hsl(0, 0%, 100%)", false],
    ["hsl(260 40% 87%)", true],
    ["#ff", false],
  ])("%s → %s", (color, shaded) => {
    expect(isShadedColor(color)).toBe(shaded);
  });
});

describe("centre free-space detection", () => {
  const withCentre = (text: string) => {
    const rows = [0, 1, 2, 3, 4].map((r) => goals.slice(r * 5, r * 5 + 5));
    rows[2][2] = text;
    return ok(parseBingoFromText(rows.map((r) => r.join("\t")).join("\n")))[12];
  };

  it.each(["Free", "FREE SPACE", "Free square!", "Freebie", "Optional Freebie", "optional free space"])("%s is a free space", (label) => {
    expect(withCentre(label).freeSpace).toBe(true);
  });

  it.each(["Get a free library card", "Free solo a climbing wall", "Freedom 10K", "Sugar-free February"])("%s is an ordinary goal", (goal) => {
    expect(withCentre(goal)).toEqual({ text: goal, completed: false });
  });
});

describe("bad paste safety", () => {
  const tsv = (rows: string[][]) => rows.map((r) => r.join("\t")).join("\n");
  const five = () => [0, 1, 2, 3, 4].map((r) => goals.slice(r * 5, r * 5 + 5));

  it("rejects a 6-row table instead of truncating it", () => {
    const rows = five();
    rows.push(["Extra 1", "Extra 2", "Extra 3", "Extra 4", "Extra 5"]);
    expect(parseBingoFromText(tsv(rows))).toEqual({
      ok: false,
      error: "Found 6 rows of 5 — a bingo card needs exactly 5. Copy just the 5×5 grid (or delete the extra rows) and paste again.",
    });
    const htmlRows = [...nanaCard(), nanaCard()[0]];
    expect(parseBingoFromHtml(docsTable(htmlRows)).ok).toBe(false);
  });

  it("rejects a ragged table instead of flattening shifted goals", () => {
    const rows = five();
    rows[2] = rows[2].slice(0, 4);
    rows[3] = [...rows[3], "Shifted"];
    const r = parseBingoFromText(tsv(rows));
    expect(r).toEqual({
      ok: false,
      error: "Row 3 has 4 squares — every row of a bingo card needs exactly 5. Unmerge or fix that row, then copy the table again.",
    });
    const htmlRows = nanaCard();
    htmlRows[1] = htmlRows[1].slice(0, 4);
    htmlRows[2] = [...htmlRows[2], td("#ffffff", p(span("Shifted")))];
    expect(parseBingoFromHtml(docsTable(htmlRows)).ok).toBe(false);
  });

  it("still drops a title row, a B-I-N-G-O header and blank padding rows", () => {
    const rows: string[][] = [["Mia's 2026 Bingo"], ["B", "I", "N", "G", "O"], ...five(), ["", "", "", "", ""]];
    expect(ok(parseBingoFromText(tsv(rows)))[0].text).toBe("Goal 1");
  });

  it("accepts a structurally valid 5×5 TSV with an empty row and empty cells", () => {
    const rows = five();
    rows[2] = ["", "", "", "", ""];
    rows[4][1] = "";
    const cells = ok(parseBingoFromText(tsv(rows)));
    expect(cells).toHaveLength(25);
    expect(cells.slice(10, 15).every((c) => c.text === "")).toBe(true);
    expect(cells[21].text).toBe("");
    expect(cells[24].text).toBe("Goal 25");
  });

  it.each(["&#x110000;", "&#1114112;", "&#xD800;", "&#99999999999999999999;", "&#0;"])("decodes the invalid entity %s without throwing", (entity) => {
    const rows = nanaCard();
    rows[0][0] = td("#ffffff", p(span(`Bad ${entity} entity`)));
    let out: BingoCell[] = [];
    expect(() => {
      out = ok(parseBingoFromHtml(docsTable(rows)));
    }).not.toThrow();
    expect(out[0].text).toBe("Bad \uFFFD entity");
  });

  it("keeps a Count:/Done: note after a struck-out goal as the progress note", () => {
    const rows = nanaCard();
    rows[0][1] = td("#ffffff", p(span("Run a marathon", true)), p(span("Count: 3 miles")));
    rows[0][2] = td("#ffffff", p(span("Learn Italian", true), span("Done: ciao, grazie")));
    const out = ok(parseBingoFromHtml(docsTable(rows)));
    expect(out[1]).toEqual({ text: "", completed: false, revisedFrom: "Run a marathon", progressNote: "Count: 3 miles" });
    expect(out[2]).toEqual({ text: "", completed: false, revisedFrom: "Learn Italian", progressNote: "Done: ciao, grazie" });
    expect(ok(parseBingoFromText(tsv([["~~Old goal~~\nCount: 4", ...goals.slice(1, 5)], ...five().slice(1)]).replace("~~Old goal~~\nCount: 4", '"~~Old goal~~\nCount: 4"')))[0]).toEqual({
      text: "",
      completed: false,
      revisedFrom: "Old goal",
      progressNote: "Count: 4",
    });
  });
});
