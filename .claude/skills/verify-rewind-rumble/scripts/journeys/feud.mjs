// Journey: D-27 on the GM port — the Cozy/Unhinged spice toggle (GM Studio header → /submit), the Google Forms CSV
// workbench (preview writes nothing, import builds the Feud bank) and the bank's two Act 4 rounds, Who Wrote That?!
// and Survey Says!, plus a DER-76 Family Feud board (faceoff buzzer, host flips, strikes, the steal), DER-77's Face-Off
// reps on the imported Most Likely To board (a non-rep teammate cheers, the GM swaps the rep, only the rep's buzz lands)
// and the Personal Jeopardy board that closes the act (pick, rep buzz, judge, back to the board, end), played on /tv,
// two /play phones, one raw /ws/room seat and the /gm Live Show Producer against the real show engine. DER-79 / PR
// Act 4 plays every round (the default deck's classics and Finish the Sentence starters plus every import), so
// the journey keeps the default deck and opens each round with the GM's `Jump to round` strip (`show-jump-round`).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Proof, checkSceneGpu, gmUrl, guardGpu, http, isHeaded, launchChromium, overview, readDataJson, submitUrl, until, walk, watchGpuContext } from "../lib.mjs";
import { addHostRounds, act3PhaseProblem, act3StripItems, checkAct3Lineup, isRep, paceTap, resetRoom } from "./show.mjs";

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const GUESSER = { id: "cousin-sam", name: "Sam", mode: "Full" };
const OTHER = { id: "grandma-rose", name: "Nana", mode: "Simple" };
const AUTHOR = { id: "mom-claire", name: "Mom (Claire)" };
/** DER-77: a third seat on a raw /ws/room socket, so one phone has a teammate who can hold the buzzer instead. */
const BOT_SEAT = "grandpa-hal";
/** Fictional Google Forms export for the Demo Family (same shape as crates/server/tests/feud.rs `FORM_CSV`). */
const QUOTE = 'Your leftovers have "leftovers" 🍝';
const SURVEY_PROMPT = "Name something you'd pack for a trip";
const ML_PROMPT = "Who is most likely to go MIA for 6 months?";
const TIE_PROMPT = "Name something you'd grab in a fire";
/** Three long answers, each given by exactly two respondents: the family's #1 is a 3-way tie. */
const TIE_ANSWERS = ["My phone and charger", "The family photo albums", "Grandma's handwritten recipe book"];
const LONG_TIE_PROMPT = "What would you save first";
/**
 * Two answers of 88 and 93 characters (the pair in apps/web hotSeat.fixtures.ts `LONG_TIE`),
 * each given by two respondents: a 2-way tie whose line runs past any clamp on a 360px phone.
 */
const LONG_TIE = [
  "The shoebox of birthday cards Grandpa wrote to each of us every year since we were small",
  "Our big squeaky orange rescue dog Biscuit and whichever chewed up tennis balls he grabs first",
];
const FORM_CSV = [
  `Timestamp,Name,Email Address,${ML_PROMPT},${SURVEY_PROMPT},If your refrigerator could talk...,${TIE_PROMPT},${LONG_TIE_PROMPT}`,
  `2026/12/01 9:00,Grandma Rose,rose@example.test,Uncle Leo,"1. Passport\n2. Snacks",Please stop opening me at 2am,"1. ${TIE_ANSWERS[0]} 2. ${TIE_ANSWERS[1]}","1. ${LONG_TIE[0]} 2. ${LONG_TIE[1]}"`,
  `2026/12/01 9:05,Pops,hal@example.test,Leo or Zoe,"passports, toothbrush",,"1. ${TIE_ANSWERS[2]} 2. ${TIE_ANSWERS[0]}",${LONG_TIE[0]}`,
  `2026/12/01 9:10,Claire,claire@example.test,Zoe & Sam,"1. Passport 2. Sunscreen","Your leftovers have ""leftovers"" 🍝","1. ${TIE_ANSWERS[1]} 2. ${TIE_ANSWERS[2]}",${LONG_TIE[1]}`,
  "2026/12/01 9:15,Sam,sam@example.test,Uncle Leo,Snacks,I’m cold and lonely,,",
  "2026/12/01 9:20,grandma rose,rose@example.test,Zoe,,,,",
].join("\r\n");
/** How a phone writes a score (HotSeatPlayView `pointsLabel`): `+1,100 points!`. */
const points = (n) => `+${Number(n).toLocaleString("en-US")} points!`;
/**
 * The phone sizes every reveal line is checked at: a 390×844 phone, a short 360×640 one, and that phone with its
 * browser bar showing (360×560), where the seat's name is also made to wrap onto two lines.
 */
const PHONE_SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 360, height: 560, longName: true },
];
/** A name that wraps onto two lines in Simple Mode's header at 360px (the reviewer's worst case). */
const LONG_NAME = "Great-Grandma Rosemary";
/** Simple Mode's smallest arrow, and Full's smallest ring (the lobby.css ring-wrap floor). */
const SIMPLE_ARROW_MIN = 56;
const FULL_RING_MIN = 114;

/**
 * True when every move-pad arrow holds its icon and label inside its border: no part (a child's box or a line of
 * label text) spills past the border, and nothing inside scrolls (a label clipped by its own box). `buttons` is what
 * the page measured, one `{ box, border, parts: [rect], scrolls: [{ w, h, cw, ch }] }` per arrow.
 */
export function padFits(buttons) {
  if (!Array.isArray(buttons) || buttons.length === 0) return false;
  return buttons.every(({ box, border = 0, parts = [], scrolls = [] }) => {
    const inner = { left: box.left + border - 1, right: box.right - border + 1, top: box.top + border - 1, bottom: box.bottom - border + 1 };
    const inside = (r) => r.left >= inner.left && r.right <= inner.right && r.top >= inner.top && r.bottom <= inner.bottom;
    return parts.every(inside) && scrolls.every((x) => x.w <= x.cw + 1 && x.h <= x.ch + 1);
  });
}

/**
 * Every way one phone's measured reveal screen falls short (empty = it fits). Controls come first: every control on
 * screen with no scroll, Simple's arrows at least 56px and holding their icon and label, Full's ring at least 114px.
 * The reveal line must be exactly `line`, shown whole or, when clamped, with its `lead` (the outcome and the seat's
 * own result) still visible, and the banner must never clip it.
 */
export function phoneFit(seen, { line, lead = null, simple, size = null }) {
  const fails = [];
  const need = (ok, why) => ok || fails.push(why);
  need([].concat(line).includes(seen.text), `line ${JSON.stringify(seen.text)} is not ${[].concat(line).map((x) => JSON.stringify(x)).join(" or ")}`);
  if (size) need(seen.vw === size.width && seen.vh === size.height, `viewport ${seen.vw}x${seen.vh}`);
  need(seen.onScreen, "the reveal line is not on screen");
  need(!seen.cutOff || (!!lead && seen.leadVisible === true), lead ? "the line is clamped and its lead is hidden" : "the line is clamped");
  need(!seen.bannerClips, "the banner clips the reveal line");
  need(seen.reactions === 2, `${seen.reactions} cheer buttons`);
  need(seen.scrollH <= seen.vh, `the page scrolls (${seen.scrollH} > ${seen.vh})`);
  need(seen.controlsOnScreen, `a control is off screen (lowest ${seen.lowest} at ${seen.controlsBottom} of ${seen.vh})`);
  if (simple) {
    need(seen.fontPx >= (seen.vh <= 600 ? 20 : 22), `line font ${seen.fontPx}px`);
    need(seen.arrowPx >= SIMPLE_ARROW_MIN, `arrows ${seen.arrowPx}px < ${SIMPLE_ARROW_MIN}px`);
    need(seen.padFits === true, "an arrow's icon or label spills out of it");
  } else need(seen.ringPx >= FULL_RING_MIN, `ring ${seen.ringPx}px < ${FULL_RING_MIN}px`);
  return fails;
}

/** The CSV above has exactly one Most Likely column, so the import must report exactly one Most Likely question. */
const ML_COLUMNS = 1;
/** The badge the reveal pins on the author's tile (acts/hotSeat/HotSeatTvStage.tsx). */
const AUTHOR_BADGE = "Wrote it!";

/** Fields that give away a Feud round's answer (the author, the right tile, the counts, live picks) before the reveal. */
const SPOILER_KEYS = new Set(["authorMemberId", "decoyMemberIds", "correctChoiceId", "livePicks", "surveyCounts", "surveyTotal"]);
/**
 * Every spoiler in a public payload (JSON text or a parsed value): each spoiler field wherever it sits, and any
 * `Written by …` string. Empty = clean. Walks the parsed JSON, so the field is caught whatever its value or
 * neighbours (a substring test let `"authorMemberId":"dummy-member"` through).
 */
export function spoilerLeaks(payload) {
  const leaks = [];
  const walk = (v, at) => {
    if (typeof v === "string") {
      if (/Written by/i.test(v)) leaks.push(`${at} = ${JSON.stringify(v.slice(0, 60))}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (SPOILER_KEYS.has(k)) leaks.push(`${at}.${k}`);
        walk(x, `${at}.${k}`);
      }
  };
  walk(typeof payload === "string" ? JSON.parse(payload) : payload, "$");
  return leaks;
}

/**
 * DER-76: every answer a Family Feud board leaks before the host flips it (empty = clean). The public board
 * (`showState.feud`) may carry a tile's label and points only once that tile is `revealed`; the answer key lives
 * in the `/ws/gm` host cues alone.
 */
export function feudBoardLeaks(feud) {
  if (!feud) return [];
  return (feud.tiles ?? []).flatMap((t) => (!t.revealed && (t.label !== undefined || t.points !== undefined) ? [`tile ${t.rank}: ${JSON.stringify(t.label ?? t.points)}`] : []));
}

/**
 * The GM producer deck once it has caught up to show `version` (it echoes `data-show-version` as each
 * command's `expectVersion`, so a click before it catches up is a stale command the server drops).
 */
/**
 * The one strip chip `openRound` taps (rule D: found by kind and title, tapped once). `chips` are the strip's
 * `{ index, kind, title }`; `title` picks the round by its question (the server titles a round with its prompt);
 * `skip` are rounds already played or on screen. More than one candidate is fine only when they are the same
 * kind of round (two built-in boards): any of them proves the step. Returns the chip index, or an error string.
 */
export function roundChip(chips, { kind, title = () => true, skip = new Set() }) {
  const hits = chips.filter((c) => c.kind === kind && !skip.has(c.index) && title(c.title));
  return hits.length ? hits[0].index : `no unplayed ${kind} chip matches (strip: ${JSON.stringify(chips.map((c) => [c.kind, c.title]))})`;
}

export const producerAtVersion = (version) => `[data-testid="gm-producer"][data-show-version="${Number(version)}"]`;

/** DER-76: the team a seat plays for on this board, or null. DER-77: the Jeopardy view has the same `teams`. */
export const feudTeamOf = (feud, seat) => (feud?.teams?.gold?.includes(seat) ? "gold" : feud?.teams?.coral?.includes(seat) ? "coral" : null);

/** DER-77: `team`'s rep (the seat at its buzzer) on a Feud board or Jeopardy clue, or null. */
export const repOf = (view, team) => (team === "gold" ? view?.faceoffGoldSeatId : team === "coral" ? view?.faceoffCoralSeatId : null) ?? null;

/** DER-77: the GM's Personal Jeopardy answer key fields; none may reach the room. */
const JEOPARDY_SECRET_KEYS = new Set(["answer", "subjectSeatId", "subjectName", "jeopardyBoard", "activeCategory", "activeRow"]);
/**
 * DER-77: every way the public Personal Jeopardy board (`showState.jeopardy`) gives away the GM's key (empty = clean):
 * any answer-key field anywhere, and `revealedAnswer` before the clue is over (`revealed`).
 */
export function jeopardyLeaks(view) {
  if (!view) return [];
  const leaks = [];
  const walk = (v, at) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (JEOPARDY_SECRET_KEYS.has(k)) leaks.push(`${at}.${k}`);
        walk(x, `${at}.${k}`);
      }
  };
  walk(view, "$");
  if (view.revealedAnswer !== undefined && view.phase !== "revealed") leaks.push(`$.revealedAnswer while ${view.phase}`);
  return leaks;
}

/**
 * DER-77: what one phone must show while the buzzer is live (empty = right). `seen` is what the phone draws
 * (`{ buzzer, enabled, spectator, subject }`): a rep gets a live buzzer and no spectator line; anyone else gets no
 * buzzer at all and a spectator line (or, on Jeopardy, the "That's about you" line when the clue is about them).
 */
export function repPhoneFails(seen, { rep, subject = false }) {
  const fails = [];
  if (rep) {
    if (!seen.buzzer) fails.push("the rep has no buzzer");
    else if (seen.enabled === false) fails.push("the rep's buzzer is disabled");
    if (seen.spectator) fails.push("the rep is told to cheer");
    if (subject && seen.subject) fails.push("a rep is told to sit out (PR #158: a rep always keeps the live buzzer)");
  } else {
    if (seen.buzzer) fails.push("a non-rep has a buzzer");
    if (subject ? !seen.subject : !seen.spectator) fails.push(subject ? "the clue's subject is not told it's about them" : "a non-rep has no spectator line");
  }
  return fails;
}

/**
 * DER-77: End Jeopardy pays every member of each team its team's total (teams on 0 get nothing, nobody else gets
 * anything). `jeopardy` is the board's final view, `points` the reveal's `points`. Empty = right.
 */
export function jeopardyPayoutFails(jeopardy, points = {}) {
  const fails = [];
  const want = {};
  for (const team of ["gold", "coral"]) {
    const total = jeopardy?.teamScores?.[team] ?? 0;
    if (total > 0) for (const seat of jeopardy.teams?.[team] ?? []) want[seat] = total;
  }
  for (const [seat, n] of Object.entries(want)) if (points[seat] !== n) fails.push(`${seat} got ${points[seat] ?? 0}, not ${n}`);
  for (const seat of Object.keys(points)) if (!(seat in want)) fails.push(`${seat} got ${points[seat]} without a winning team`);
  return fails;
}

/** The counts the Forms import summary reports, or null when the sentence isn't there. */
export function importSummaryCounts(text) {
  const m = /Imported (\d+) Survey Says, (\d+) Who Wrote That\?!, (\d+) Most Likely/.exec(String(text ?? ""));
  return m ? { surveySays: +m[1], whoWroteThat: +m[2], mostLikely: +m[3] } : null;
}
/** True when the summary reports exactly `expected` (every count, no more, no less). */
export const summaryMatches = (text, expected) => {
  const got = importSummaryCounts(text);
  return !!got && Object.keys(expected).length === 3 && ["surveySays", "whoWroteThat", "mostLikely"].every((k) => got[k] === expected[k]);
};

/**
 * The reveal's author badge: exactly one badge on the whole TV, on the author's tile, reading `Wrote it!`.
 * `onAuthorTile` / `all` are the badge texts found on the author's tile / anywhere on the TV.
 */
/**
 * The TV reveal shows who picked what. `groups` are the panel's `hotseat-pickers` groups
 * (`{ for, seats, faces, more, onScreen }`); `expected` maps each seat to the option it picked. Returns the
 * failures: a seat missing, shown twice or beside another option, faces past the panel, or a `+N` that
 * doesn't add up.
 */
export function pickerFails(groups, expected) {
  const fails = [];
  const seen = groups.flatMap((g) => g.seats.map((seat) => ({ seat, for: g.for })));
  for (const [seat, want] of Object.entries(expected)) {
    const at = seen.filter((x) => x.seat === seat);
    if (at.length !== 1) fails.push(`${seat} shows ${at.length} times`);
    else if (at[0].for !== want) fails.push(`${seat} sits beside ${at[0].for}, not ${want}`);
  }
  for (const x of seen) if (!(x.seat in expected)) fails.push(`${x.seat} shows but never picked`);
  for (const g of groups) {
    if (g.faces + g.more !== g.seats.length) fails.push(`${g.for}: ${g.faces} faces + ${g.more} ≠ ${g.seats.length} pickers`);
    if (!g.onScreen) fails.push(`${g.for}: a face sits outside the TV panel`);
  }
  return fails;
}

/**
 * DER-77: one Demo Family seat on a raw `/ws/room` socket that only does what the journey tells it (`send`), and keeps
 * every `error` frame it is answered with (`errors`) plus the latest show state.
 */
async function seatBot(s, seat) {
  const ws = new WebSocket(gmUrl(s, "/ws/room").replace("http:", "ws:"));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`${seat}: /ws/room refused`));
  });
  const state = { seated: false, errors: [], show: null };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "seat-assigned") state.seated = true;
    else if (msg.type === "error" || msg.type === "join-rejected") state.errors.push(msg);
    else if (msg.type === "show-state") state.show = msg.show;
  };
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  send({ type: "hello", role: "player" });
  send({ type: "join-seat", memberId: seat });
  return { seat, state, send, close: () => ws.close() };
}

export const authorBadgeOk =({ onAuthorTile, all }) => onAuthorTile.length === 1 && all.length === 1 && onAuthorTile[0].trim() === AUTHOR_BADGE;

/** Every file in the data dir with a hash of its bytes: preview must leave it byte-identical. */
function dataDigest(s) {
  return Object.fromEntries(walk(s.dataDir).map((f) => [f, crypto.createHash("sha256").update(fs.readFileSync(path.join(s.dataDir, f))).digest("hex")]));
}

export default async function feud(s) {
  const proof = new Proof(s, "feud");
  const { browser, executablePath } = await launchChromium();
  proof.note(`browser: ${executablePath} ${browser.version()} (headless=${!isHeaded()})`);
  const errors = [];
  // The bad-CSV step's 400 is the one console error the journey asks for (Chrome logs every 4xx fetch).
  let expected400 = 0;
  const open = async (name, opts) => {
    const page = await (await browser.newContext(opts)).newPage();
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      if (name === "studio" && expected400 > 0 && /status of 400/.test(m.text())) return void expected400--;
      errors.push(`${name}: ${m.text()}`);
    });
    page.on("pageerror", (e) => errors.push(`${name} pageerror: ${e.message}`));
    return page;
  };
  const shot = (page, label) => {
    proof.page = page;
    return proof.capture(label);
  };
  const showOf = async () => (await http(gmUrl(s, "/api/room/info"))).json.showState;
  const roomText = async () => (await http(gmUrl(s, "/api/room/info"))).text;
  let gpuWatch = null;
  let bot = null;

  try {
    const studio = await open("studio", { viewport: { width: 1280, height: 900 } });
    const spiceGroup = () => studio.getByRole("radiogroup", { name: "Show spice" });
    const pill = (page) => page.getByRole("navigation", { name: "Steps" }).getByRole("button", { name: /Survey/ });

    await proof.step("GM Studio loads the Demo Family (Feud rounds need roster authors)", async () => {
      const populated = (await overview(s)).members.length > 0;
      await studio.goto(gmUrl(s, "/gm/studio"));
      const seeded = studio.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/gm/seed-demo", { timeout: 15_000 });
      await studio.getByRole("button", { name: /Load Demo Family/ }).click();
      if (populated) await studio.getByRole("group", { name: "Replace roster with the demo family" }).getByRole("button", { name: "Yes, replace with demo" }).click();
      proof.check("server: POST /api/gm/seed-demo answered 200", (await seeded).status() === 200);
      const ids = (await overview(s)).members.map((m) => m.id);
      proof.check("server: the Demo Family roster holds the author and both phone seats", [AUTHOR.id, GUESSER.id, OTHER.id].every((id) => ids.includes(id)), ids);
      proof.check("data dir: the demo pack ships no Feud bank (feud-rounds.json absent)", readDataJson(s, "feud-rounds.json") === null);
    });

    await proof.step("Spice toggle: Unhinged ↔ Cozy in the GM Studio header, persisted and shown on /submit", async () => {
      // Setup only: an invite for a demo member (the gm-invites journey proves the invite UI itself).
      const rot = await http(gmUrl(s, `/api/gm/members/${OTHER.id}/rotate-token`), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const token = rot.json?.token;
      proof.check("setup: rotated an invite for Grandma Rose", rot.status === 200 && !!token, `HTTP ${rot.status}`);
      await studio.reload();
      await spiceGroup().waitFor();
      const start = (await http(gmUrl(s, "/api/gm/spice"))).json?.spice;
      proof.check("server: a demo pack that names no spice plays Cozy (GET /api/gm/spice)", start === "cozy", start);
      const submit = await open("submit", PHONE);
      for (const [label, spice, pillText] of [
        ["Unhinged", "unhinged", /Unhinged Survey/],
        ["Cozy", "cozy", /Cozy Family Survey/],
      ]) {
        const put = studio.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === "/api/gm/spice");
        await spiceGroup().getByRole("radio", { name: label }).click();
        const res = await put;
        const body = await res.json().catch(() => null);
        await spiceGroup().getByRole("radio", { name: label, checked: true }).waitFor();
        const tone = await studio.getByTestId("gm-spice-toggle").getAttribute("data-spice");
        const api = (await http(gmUrl(s, "/api/gm/spice"))).json;
        const settings = readDataJson(s, "settings.json");
        proof.check(`GM: \`${label}\` is checked, and the server (GET /api/gm/spice) and settings.json both say ${spice}`, res.status() === 200 && tone === spice && api?.spice === spice && settings?.spice === spice, { status: res.status(), tone, api, settings: settings?.spice });
        if (body?.deckSwapped) {
          const q = readDataJson(s, "survey-questions.json") ?? [];
          proof.check(`server: an untouched starter deck swapped to the ${label} deck`, api?.deckMatchesSpice === true && q.length > 0, q.map((x) => x.id));
        } else proof.note(`spice ${spice}: deck kept (deckSwapped=${body?.deckSwapped ?? "?"}, deckMatchesSpice=${api?.deckMatchesSpice}); only an untouched starter deck swaps`);
        await submit.goto(submitUrl(s, `/submit?invite=${token}`));
        await pill(submit).filter({ hasText: pillText }).waitFor();
        proof.check(`/submit (submit port): the survey step pill reads ${pillText}`, true);
        await shot(studio, `spice-${spice}-gm`);
        await shot(submit, `spice-${spice}-submit`);
      }
      const sub = await http(submitUrl(s, "/api/gm/spice"));
      proof.check("submit port: /api/gm/spice is not mounted (404)", sub.status === 404, `HTTP ${sub.status}`);
      await submit.context().close();
    });

    const bench = () => studio.getByTestId("gm-forms-workbench");
    await proof.step("Forms CSV workbench: a broken CSV is refused with its line number", async () => {
      await studio.getByRole("button", { name: "📋 Google Forms" }).click();
      await bench().getByLabel("…or paste the CSV").fill('a,"b');
      const pv = studio.waitForResponse((r) => new URL(r.url()).pathname === "/api/gm/forms-csv/preview");
      expected400 = 1;
      await bench().getByRole("button", { name: "🔍 Preview CSV" }).click();
      proof.check("server: the broken CSV's preview is refused with 400", (await pv).status() === 400);
      const alert = studio.getByRole("alert").filter({ hasText: "Couldn't read that CSV" });
      await alert.waitFor();
      const text = await alert.innerText();
      proof.check("GM: the `Couldn't read that CSV` alert names the unclosed quote on line 1", /Line 1: a quoted cell is never closed/.test(text), text);
      await shot(studio, "forms-bad-csv");
    });

    let bank = null;
    await proof.step("Forms CSV workbench: preview writes nothing and hides contact info; import writes the approved bank", async () => {
      const before = dataDigest(s);
      await bench().getByLabel("…or paste the CSV").fill(FORM_CSV);
      const pv = studio.waitForResponse((r) => new URL(r.url()).pathname === "/api/gm/forms-csv/preview");
      await bench().getByRole("button", { name: "🔍 Preview CSV" }).click();
      proof.check("server: POST /api/gm/forms-csv/preview answered 200", (await pv).status() === 200);
      await bench().getByRole("region", { name: "Loaded CSV" }).getByText("Preview only: nothing saved yet").waitFor();
      const after = dataDigest(s);
      proof.check("data dir: byte-identical after the preview (every file hashed)", JSON.stringify(before) === JSON.stringify(after), { before: Object.keys(before).length, after: Object.keys(after).length });
      const warn = await studio.getByTestId("gm-forms-warnings").innerText();
      proof.check("GM: the preview warns that the Email Address column was skipped as contact info", /Email Address \(skipped: contact info\)/.test(warn), warn);
      proof.check("GM: no respondent email reaches the page", !(await studio.content()).includes("example.test"));
      const nav = bench().getByRole("navigation", { name: "Item types" });
      await nav.getByRole("button", { name: /Who Wrote That\?!/ }).click();
      // Quotes start excluded: approve exactly Claire's.
      const items = studio.getByTestId("gm-forms-whoWroteThat").locator("li.rr-gmx-item");
      let approved = 0;
      for (let i = 0; i < (await items.count()); i++) {
        const quote = await items.nth(i).getByRole("textbox", { name: /^Quote by / }).inputValue();
        const box = items.nth(i).getByRole("checkbox", { name: "Approve for TV" });
        proof.check(`GM: quote ${i + 1} starts unapproved`, !(await box.isChecked()), quote);
        if (quote === QUOTE) {
          await box.check();
          approved++;
        }
      }
      proof.check("GM: Claire's quote was found and approved for TV", approved === 1, { approved });
      await shot(studio, "forms-preview-approved");
      const imp = studio.waitForResponse((r) => new URL(r.url()).pathname === "/api/gm/forms-csv/import");
      await bench().getByRole("button", { name: "✅ Import Approved Items" }).click();
      proof.check("server: POST /api/gm/forms-csv/import answered 200", (await imp).status() === 200);
      const summary = await studio.getByTestId("gm-forms-summary").innerText();
      bank = readDataJson(s, "feud-rounds.json");
      const ss = bank?.surveySays ?? [];
      const ww = bank?.whoWroteThat ?? [];
      const mlOnDisk = (readDataJson(s, "survey-questions.json") ?? []).filter((q) => /^forms-ml-/.test(q.id ?? ""));
      // Exact counts: the Survey Says! rounds on disk, the one approved quote, and one Most Likely per Most Likely column.
      const expected = { surveySays: ss.length, whoWroteThat: 1, mostLikely: ML_COLUMNS };
      proof.check(
        `GM summary reports exactly what was imported: ${ss.length} Survey Says, 1 Who Wrote That?!, ${ML_COLUMNS} Most Likely (matching feud-rounds.json and survey-questions.json)`,
        summaryMatches(summary, expected) && ss.length >= 1 && ww.length === 1 && mlOnDisk.length === ML_COLUMNS,
        { summary, reported: importSummaryCounts(summary), expected, onDisk: { surveySays: ss.length, whoWroteThat: ww.length, mostLikely: mlOnDisk.length } },
      );
      proof.check("feud-rounds.json: only the approved quote, by Claire", ww[0]?.quote === QUOTE && ww[0]?.authorMemberId === AUTHOR.id && !JSON.stringify(bank).includes("Please stop opening me"), ww[0]);
      const pack = ss.find((x) => x.prompt === SURVEY_PROMPT);
      proof.check("feud-rounds.json: the pack-a-bag Survey Says! has Passport as its #1", pack?.answers?.[0]?.label === "Passport" && pack.answers[0].count === 3, pack);
      const ml = (readDataJson(s, "survey-questions.json") ?? []).find((q) => q.prompt === ML_PROMPT);
      proof.check("survey-questions.json: the Most Likely column became a forms-ml-* question", ml?.kind === "most-likely" && /^forms-ml-/.test(ml?.id ?? ""), ml);
      proof.check("data dir: no respondent email was written", !walk(s.dataDir).some((f) => fs.readFileSync(path.join(s.dataDir, f)).includes("example.test")));
      await shot(studio, "forms-imported");
    });
    await proof.step("Act 4 deck (PR #161): the default deck keeps its classics and Finish the Sentence starters next to the imports", async () => {
      await addHostRounds(s, proof);
      // Nothing is trimmed or benched. Every import must still play (checked on the strip below).
      const classics = readDataJson(s, "survey-questions.json") ?? [];
      const listed = (await http(gmUrl(s, "/api/gm/sentence-starters"))).json?.starters ?? [];
      proof.check(
        "server: the survey deck still has the imported Most Likely To and at least one approved Finish the Sentence starter",
        classics.filter((q) => /^forms-ml-/.test(q.id ?? "")).length === ML_COLUMNS && listed.some((x) => x.approved),
        { classics: classics.length, starters: listed.length, approved: listed.filter((x) => x.approved).length },
      );
      const sub = await http(submitUrl(s, "/api/gm/sentence-starters"));
      proof.check("submit port: /api/gm/sentence-starters is not mounted (404)", sub.status === 404, `HTTP ${sub.status}`);
    });
    await studio.context().close();

    // The deck is built when a run starts, so start from an idle lobby after the import.
    await resetRoom(s);
    proof.note("setup: live room reset to an idle lobby via /ws/gm");
    const tv = await open("tv", { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    gpuWatch = await watchGpuContext(tv, "/tv");
    const phones = { [GUESSER.id]: await open("guesser", PHONE), [OTHER.id]: await open("other", PHONE) };
    const gm = await open("gm", { viewport: { width: 1100, height: 1000 }, deviceScaleFactor: 1 });
    const producer = gm.getByTestId("gm-producer");
    const pace = (label) => paceTap(producer, label);
    const hot = () => tv.getByTestId("hotseat-tv");
    const yourAnswer = (page) => page.getByRole("group", { name: "Your answer" });

    /** Act 4's running order, as the GM's strip lists it. */
    let act3Order = [];
    /** DER-79: the Act 4 rounds this journey has opened, so `openRound` takes the next unplayed one of a kind. */
    const opened = new Set();
    /**
     * DER-79: opens the Act 4 round of `kind` titled by `title` (its question; `roundChip`) with ONE tap on the GM's
     * `Jump to round` strip (`show-jump-round`; it bumps the version and opens the round at its vote step), then
     * waits until it is up on every screen. `match` is what the server must then show (the step fails otherwise,
     * rule D: no tapping other chips until one fits). `buzzer`: a DER-76 Family Feud board, where the phones show the
     * buzzer, not the answer pad. `ready`: what each phone shows once the round is up (DER-77: a non-rep's phone has
     * no buzzer; the Jeopardy board has its own card).
     */
    const openRound = async (kind, { buzzer = false, title = () => true, match = () => true, ready = null } = {}) => {
      const wanted = (x) => x.step === "vote" && x.prompt?.kind === kind && match(x) && !opened.has(x.roundIndex);
      const strip = producer.getByTestId("gm-round-jumper");
      await strip.waitFor({ timeout: 10_000 });
      let sh = await showOf();
      if (!(wanted(sh) && title(sh.prompt?.title ?? ""))) {
        const chips = await strip.locator("button[data-jump-round]").evaluateAll((bs) => bs.map((b) => ({ index: Number(b.dataset.jumpRound), kind: b.dataset.kind, title: (b.title ?? "").trim() })));
        // The chip of the round on screen is disabled (it is already open).
        const skip = new Set([...opened, ...(sh.step !== "intro" && sh.roundIndex !== undefined ? [sh.roundIndex] : [])]);
        const i = roundChip(chips, { kind, title, skip });
        if (typeof i === "string") throw new Error(i);
        const v = sh.version;
        await strip.locator(`button[data-jump-round="${i}"]`).click();
        sh = await until(async () => {
          const x = await showOf();
          return x.version > v && x.roundIndex === i && x.step === "vote" ? x : null;
        }, { what: `🎯 Jump to round ${i + 1} opens it` });
      }
      if (!wanted(sh)) throw new Error(`the ${kind} chip opened the wrong round (at ${sh.step} / ${sh.prompt?.kind} #${sh.roundIndex}: ${JSON.stringify(sh.prompt?.title)})`);
      opened.add(sh.roundIndex);
      await tv.locator(`[data-testid="hotseat-tv"][data-step="vote"][data-kind="${kind}"]`).waitFor({ timeout: 15_000 });
      if (sh.roundTimer && !sh.roundTimer.paused) {
        await gm.getByTestId("gm-timer-pause").click();
        await until(async () => ((await showOf()).roundTimer?.paused ? true : null), { what: "countdown paused" });
      }
      for (const p of Object.values(phones)) await (ready ? ready(p) : buzzer ? p.getByTestId("hotseat-buzzer") : yourAnswer(p)).waitFor();
      return sh;
    };
    /**
     * At every reveal the phones hand off to the Chaos Controller (acts/registry.ts phoneHandoff → `reveal`), and
     * the status banner's headline is the seat's own reveal line (HotSeatPlayView `revealLine`). Each phone
     * must show exactly its line with the 🔥 / 👏 cheers, and every arrow and JUMP! / HONK! (and Full's emotes) on
     * screen without scrolling, at 390×844, 360×640 and 360×560 with a two-line name (PR #92 reviews 1 and 2).
     * Controls come first (`phoneFit`): Simple's arrows stay at least 56px with their icon and label inside
     * (`padFits`). A line may be clamped only when `lead` is given, and then that lead must be visible.
     * `expected` maps a seat to its line, or to `{ line, lead }`.
     */
    const revealLines = async (expected) => {
      const out = {};
      for (const [seat, want] of Object.entries(expected)) {
        const { line, lead = null } = typeof want === "string" ? { line: want } : want;
        const page = phones[seat];
        const strong = page.locator('[data-testid="play-show-banner"][data-reason="reveal"] .rr-show-banner-text strong');
        const lineOk = (t) => [].concat(line).includes(t);
        await until(async () => (lineOk((await strong.textContent().catch(() => null))?.trim()) ? true : null), { what: `${seat}'s reveal line`, timeout: 10_000 }).catch(() => null);
        const simple = seat === OTHER.id;
        const sizes = {};
        for (const size of PHONE_SIZES) {
          await page.setViewportSize({ width: size.width, height: size.height });
          const name = size.longName ? await page.getByTestId("play-name").evaluate((n, long) => ((n.dataset.realName = n.textContent), (n.textContent = long), n.dataset.realName), LONG_NAME) : null;
          // Two frames: the resize, then the layout it causes.
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const seen = await page.evaluate((leadText) => {
            const el = document.querySelector('[data-testid="play-show-banner"][data-reason="reveal"] .rr-show-banner-text strong');
            const banner = document.querySelector('[data-testid="play-show-banner"][data-reason="reveal"]');
            const r = el?.getBoundingClientRect();
            const box = (x) => ({ left: x.left, right: x.right, top: x.top, bottom: x.bottom });
            const textRects = (root, upTo = Infinity) => {
              const rects = [];
              const range = document.createRange();
              const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
              let left = upTo;
              for (let t = walker.nextNode(); t && left > 0; t = walker.nextNode()) {
                const n = Math.min(t.length, left);
                range.setStart(t, 0);
                range.setEnd(t, n);
                left -= n;
                for (const x of range.getClientRects()) if (x.width > 0 && x.height > 0) rects.push(box(x));
              }
              return rects;
            };
            // The lead (outcome + own result) is visible when each of its line boxes sits inside the clamped line.
            const lead = el && leadText && el.textContent.trim().startsWith(leadText) ? textRects(el, el.textContent.indexOf(leadText) + leadText.length) : [];
            const leadVisible = !!r && lead.length > 0 && lead.every((x) => x.top >= r.top - 1 && x.bottom <= r.bottom + 1 && x.bottom <= innerHeight);
            const bannerBox = banner?.getBoundingClientRect();
            const bannerClips = !!r && !!bannerBox && r.bottom > bannerBox.bottom - (parseFloat(getComputedStyle(banner).borderBottomWidth) || 0) + 1;
            const nameEl = document.querySelector('[data-testid="play-name"]');
            const nameCs = nameEl && getComputedStyle(nameEl);
            const nameLines = nameEl ? Math.round(nameEl.getBoundingClientRect().height / (parseFloat(nameCs.lineHeight) || parseFloat(nameCs.fontSize) * 1.2)) : 0;
            const controls = [
              ...document.querySelectorAll(
                "[data-testid='hotseat-reactions'] button, .rr-pad-btn, .rr-simple-big, [data-testid='play-honk'], [data-testid='play-jump'], .rr-ring-arrow, .rr-hat-swap, .rr-chaos-bar .rr-btn",
              ),
            ].map((b) => ({ label: (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 16), rect: b.getBoundingClientRect() }));
            const lowest = controls.reduce((a, b) => (!a || b.rect.bottom > a.rect.bottom ? b : a), null);
            const arrows = [...document.querySelectorAll(".rr-pad-btn")].map((b) => b.getBoundingClientRect().height);
            // Each arrow's geometry for `padFits`: its icon, every line of its label text, and anything that scrolls.
            const pad = [...document.querySelectorAll(".rr-pad-btn")].map((b) => ({
              box: box(b.getBoundingClientRect()),
              border: parseFloat(getComputedStyle(b).borderTopWidth) || 0,
              parts: [...[...b.children].map((c) => box(c.getBoundingClientRect())), ...textRects(b)],
              scrolls: [b, ...b.querySelectorAll("*")].filter((x) => x.clientHeight > 0 && !(x instanceof SVGElement)).map((x) => ({ w: x.scrollWidth, h: x.scrollHeight, cw: x.clientWidth, ch: x.clientHeight })),
            }));
            const ring = document.querySelector(".rr-ring")?.getBoundingClientRect();
            return {
              text: el?.textContent?.trim() ?? null,
              onScreen: !!r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight,
              cutOff: !!el && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1),
              lineBox: r ? Math.round(r.height) : 0,
              leadVisible,
              bannerClips,
              nameLines,
              pad,
              fontPx: el ? parseFloat(getComputedStyle(el).fontSize) : 0,
              reactions: document.querySelectorAll('[data-testid="hotseat-reactions"] button').length,
              vw: innerWidth,
              vh: innerHeight,
              scrollH: document.documentElement.scrollHeight,
              controls: controls.length,
              controlsOnScreen: controls.length > 0 && controls.every((c) => c.rect.height > 0 && c.rect.top >= 0 && c.rect.bottom <= innerHeight),
              controlsBottom: lowest ? Math.round(lowest.rect.bottom * 10) / 10 : null,
              lowest: lowest?.label ?? null,
              arrowPx: arrows.length ? Math.round(Math.min(...arrows)) : null,
              ringPx: ring ? Math.round(ring.width) : null,
            };
          }, lead);
          if (name !== null) await page.getByTestId("play-name").evaluate((n) => ((n.textContent = n.dataset.realName), delete n.dataset.realName));
          const { pad, ...rest } = seen;
          const measured = { ...rest, padFits: simple ? padFits(pad) : null };
          const fails = phoneFit(measured, { line, lead, simple, size });
          // The 360×560 case is the reviewer's: Simple's name must really wrap onto two lines there.
          if (size.longName && simple && measured.nameLines < 2) fails.push(`the long name took ${measured.nameLines} line(s), not 2`);
          if (!measured.padFits && simple) measured.pad = pad;
          sizes[`${size.width}x${size.height}`] = { ok: fails.length === 0, fails, ...measured };
        }
        await page.setViewportSize(PHONE.viewport);
        out[seat] = { expected: line, lead, ok: Object.values(sizes).every((x) => x.ok), ...sizes };
      }
      return out;
    };
    /** Both phones at every PHONE_SIZES size (360×560 with the long name), e.g. `<label>-full-360x560`. */
    const phoneShots = async (label) => {
      for (const size of PHONE_SIZES) {
        for (const seat of [GUESSER, OTHER]) {
          const page = phones[seat.id];
          await page.setViewportSize({ width: size.width, height: size.height });
          const nameEl = page.getByTestId("play-name");
          if (size.longName) await nameEl.evaluate((n, long) => ((n.dataset.realName = n.textContent), (n.textContent = long)), LONG_NAME);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          await shot(page, `${label}-${seat.mode.toLowerCase()}-${size.width}x${size.height}`);
          if (size.longName) await nameEl.evaluate((n) => ((n.textContent = n.dataset.realName), delete n.dataset.realName));
        }
      }
      for (const p of Object.values(phones)) await p.setViewportSize(PHONE.viewport);
    };
    /** Every `hotseat-pickers` group on the TV panel, with whether each drawn face is inside the panel. */
    const tvPickers = () =>
      tv.locator('[data-testid="hotseat-pickers"]').evaluateAll((els) =>
        els.map((el) => {
          const panel = el.closest('[data-testid="hotseat-tv"]').getBoundingClientRect();
          const faces = [...el.querySelectorAll(".rr-hs-picker")].map((f) => f.getBoundingClientRect());
          const more = el.querySelector(".rr-hs-pickers-more");
          const bottom = Math.min(panel.bottom, innerHeight) + 1;
          return {
            for: el.dataset.for,
            seats: (el.dataset.pickers || "").split(" ").filter(Boolean),
            faces: faces.length,
            more: more ? Number(more.textContent.replace("+", "")) : 0,
            onScreen: faces.every((r) => r.width > 0 && r.top >= panel.top - 1 && r.bottom <= bottom && r.left >= panel.left - 1 && r.right <= panel.right + 1),
            facePx: faces.length ? Math.round(Math.min(...faces.map((r) => r.height))) : null,
          };
        }),
      );
    /** Check the pickers at the TV's 1280×720, then again at 1920×1080 (with a screenshot), then go back. */
    const checkPickers = async (what, expected, label) => {
      const out = {};
      for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
        await tv.setViewportSize(size);
        await tv.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        // The faces pop in after the bars; wait out the animation before measuring.
        await tv.waitForTimeout(1600);
        const groups = await tvPickers();
        out[`${size.width}x${size.height}`] = { fails: pickerFails(groups, expected), groups };
        if (size.width === 1920) await shot(tv, `${label}-1920x1080`);
      }
      await tv.setViewportSize({ width: 1280, height: 720 });
      proof.check(`TV (1280×720 and 1920×1080): ${what}`, Object.values(out).every((x) => x.fails.length === 0), out);
    };
    // Every board control echoes the producer's `data-show-version` as `expectVersion`; click only
    // once it matches the server's version, or the server drops the click as stale.
    const atVersion = async (control) => {
      const v = (await showOf()).version;
      await gm.locator(producerAtVersion(v)).waitFor({ timeout: 10_000 });
      // Feud and Jeopardy judging shares the #49 pace gate, so a control is held (and shows
      // `data-pace-locked`) for a moment after the show moves; one tap once it reads ready.
      await until(async () => ((await control.getAttribute("data-pace-locked")) === null ? true : null), { what: "the host control is ready (pace gate open)" });
      await control.click();
      return v;
    };
    /** DER-77: what a phone draws for the live buzzer (`repPhoneFails`); `jeopardy` reads the Jeopardy card. */
    const phoneBuzzer = async (page, { jeopardy = false } = {}) => {
      const buzzer = page.getByTestId(jeopardy ? "hotseat-jeopardy-buzzer" : "hotseat-buzzer");
      const n = await buzzer.count();
      return {
        buzzer: n > 0,
        enabled: n > 0 ? await buzzer.first().isEnabled() : null,
        spectator: (await page.getByTestId(jeopardy ? "hotseat-jeopardy-spectator" : "hotseat-feud-spectator").count()) > 0,
        subject: jeopardy ? (await page.getByTestId("hotseat-jeopardy-subject").count()) > 0 : false,
      };
    };
    /** DER-77: the bot's next `error` frame after `from` errors (or null after `timeout`), for a refused buzz. */
    const botRefusal = (bot, from, timeout = 4_000) =>
      until(async () => bot.state.errors[from] ?? null, { what: `${bot.seat}'s buzz is refused`, timeout }).catch(() => null);
    const reveal = async () => {
      const v = (await showOf()).version;
      await pace("🎉 REVEAL");
      await until(async () => ((await showOf()).revealData && (await showOf()).version > v ? true : null), { what: "reveal lands" });
      return showOf();
    };

    await proof.step("/tv, /gm and two phones join, the GM jumps to Act 4", async () => {
      await tv.goto(gmUrl(s, "/tv"));
      await guardGpu(tv.locator('[data-testid="tv-lobby"][data-scene="ready"]').waitFor({ timeout: 45_000 }));
      await checkSceneGpu(proof, tv, "TV");
      await gm.goto(gmUrl(s, "/gm"));
      await gm.getByRole("heading", { name: "GM LIVE REMOTE" }).waitFor();
      for (const seat of [GUESSER, OTHER]) {
        const page = phones[seat.id];
        await page.goto(gmUrl(s, "/play"));
        await page.getByRole("heading", { name: "Tap Your Face to Join!" }).waitFor();
        await page.getByRole("radiogroup", { name: "Buttons:" }).getByRole("radio", { name: seat.mode }).click();
        await page.getByRole("radio", { name: new RegExp(seat.name.replace(/[()]/g, "\\$&")) }).click();
        await page.getByRole("button", { name: `🚀 DROP IN AS ${seat.name.toUpperCase()}!` }).click();
        await page.locator(`[data-testid="play-controller"][data-mode="${seat.mode.toLowerCase()}"]`).waitFor();
      }
      await producer.getByRole("navigation", { name: "Jump to act" }).getByRole("button", { name: "Act 4", exact: true }).click();
      await tv.locator('[data-testid="tv-act-stage"][data-show-phase="act3_hot_seat"]').waitFor({ timeout: 15_000 });
      // D-29: pace by hand, so the 7s post-reveal auto-advance never races the reveal checks.
      const autoSwitch = producer.getByTestId("gm-auto-advance");
      if ((await autoSwitch.getAttribute("data-enabled")) !== "false") await autoSwitch.click();
      await producer.locator('[data-testid="gm-auto-advance"][data-enabled="false"]').waitFor({ timeout: 5_000 });
      proof.check("server: Act 4 is live with auto-advance off", (await showOf()).phase === "act3_hot_seat" && (await showOf()).autoAdvance === false);
      // DER-79: the GM's `Jump to round` strip lists the act's running order, one chip per round.
      const strip = producer.getByTestId("gm-round-jumper");
      await strip.waitFor({ timeout: 10_000 });
      const chipList = await strip.locator("button[data-jump-round]").evaluateAll((bs) => bs.map((b) => ({ kind: b.dataset.kind, title: (b.title ?? "").trim() })));
      const order = chipList.map((c) => c.kind);
      act3Order = order;
      await checkAct3Lineup(s, proof, chipList);
      const CLASSIC_KINDS = ["wyr", "most_likely", "read_the_room", "spot_the_minority", "scenario"];
      const deckQs = readDataJson(s, "survey-questions.json") ?? [];
      const { members, surveyAnswers } = await overview(s);
      const roster = new Set(members.map((m) => m.id));
      const votes = (q) => surveyAnswers.filter((a) => a.questionId === q.id);
      const writers = (q) => new Set(votes(q).filter((a) => roster.has(a.memberId) && a.customAnswer?.trim()).map((a) => a.memberId));
      const board = (q) => q.kind === "most-likely" && new Set(votes(q).map((a) => a.targetMemberId).filter((id) => roster.has(id))).size >= 2;
      const titles = (qs) => qs.map((q) => q.prompt.trim());
      const boardTitles = titles(deckQs.filter(board));
      const walls = titles(deckQs.filter((q) => q.kind === "open" && writers(q).size >= 2));
      const scenarioPrompts = new Set(titles(deckQs.filter((q) => q.kind === "scenario" && writers(q).size)));
      const acts = (await http(gmUrl(s, "/api/gm/lineup"))).json.acts;
      const survey = acts.find((a) => a.title === "Act 2 · Unhinged Survey");
      const moved = (q) => survey && q.kind === "wyr" && votes(q).some((a) => a.selectedChoice != null);
      if (survey) {
        const expected = [...titles(deckQs.filter(moved)), ...walls];
        proof.check("Act 2 has every pre-answered WYR and wall, once and in order",
          JSON.stringify(survey.rounds.map((r) => r.title)) === JSON.stringify(expected), { survey, expected });
      }
      const expectedClassics = titles([
        ...deckQs.filter((q) => (q.kind === "wyr" && !moved(q)) || (q.kind === "scenario" && !writers(q).size && votes(q).some((a) => a.selectedChoice != null))),
        ...deckQs.filter((q) => q.kind === "most-likely" && !board(q)),
      ]);
      const byKind = (kind) => chipList.filter((c) => c.kind === kind).map((c) => c.title);
      proof.check("GM: all answered walls, scenario write-ins and Most Likely boards play in draft order",
        JSON.stringify(byKind("open_wall")) === JSON.stringify(survey ? [] : walls) &&
          JSON.stringify(byKind("family_feud").filter((title) => boardTitles.includes(title))) === JSON.stringify(boardTitles) &&
          JSON.stringify(byKind("who_wrote_that").filter((title) => scenarioPrompts.has(title))) === JSON.stringify([...scenarioPrompts]),
        { walls, boardTitles, written: [...scenarioPrompts] });
      const classicTitles = chipList.filter((c) => CLASSIC_KINDS.includes(c.kind)).map((c) => c.title);
      proof.check(
        "GM: the strip shows every playable classic by name in phase order",
        expectedClassics.length > 0 && JSON.stringify(classicTitles) === JSON.stringify(expectedClassics),
        { classicTitles, expectedClassics, boards: [...boardTitles] },
      );
      const n = (k) => order.filter((x) => x === k).length;
      const imported = { ww: (bank?.whoWroteThat ?? []).length, ss: (bank?.surveySays ?? []).length };
      const importedQuotes = chipList.filter((c) => c.kind === "who_wrote_that" && !scenarioPrompts.has(c.title)).length;
      const phaseProblem = act3PhaseProblem(await act3StripItems(strip));
      proof.check(
        "GM (PR #161, DER-110): the `Jump to round` strip has every imported round (each Who Wrote That?! and Survey Says!, the Most Likely To board) beside the classics and Finish the Sentence, phase by phase, Personal Jeopardy last",
        importedQuotes === imported.ww &&
          n("survey_says") === imported.ss &&
          n("family_feud") >= 2 &&
          n("finish_sentence") >= 1 &&
          order.length === (await showOf()).totalRounds &&
          order.at(-1) === "personal_jeopardy" &&
          n("personal_jeopardy") === 1 &&
          phaseProblem === null,
        { order, imported, importedQuotes, phaseProblem },
      );
      await shot(gm, "gm-round-jumper");
    });

    await proof.step("Act 4 · Who Wrote That?!: an anonymous quote, member tiles, no spoiler until the GM reveals", async () => {
      // DER-109: the imported quote, not a "whose answer is this?" round from a pregame write-in.
      const quotePrompt = (bank?.whoWroteThat ?? []).find((q) => q.quote === QUOTE)?.prompt?.trim();
      if (!quotePrompt) throw new Error("feud-rounds.json has no imported quote to play");
      const sh = await openRound("who_wrote_that", { title: (t) => t === quotePrompt, match: (x) => x.prompt?.quote === QUOTE });
      // The server orders Act 4 itself (every enabled round, Personal Jeopardy last), so the round is found by kind on its strip chip, not by a fixed index.
      proof.check("server: the imported quote is the open Who Wrote That?! round, on its own strip chip", sh.prompt.quote === QUOTE && act3Order[sh.roundIndex] === "who_wrote_that", { roundIndex: sh.roundIndex, chip: act3Order[sh.roundIndex], quote: sh.prompt.quote });
      const quote = await tv.getByTestId("hotseat-quote").innerText();
      proof.check("TV: the quote card shows the quote, credited to `Anonymous family member`", quote.includes("leftovers") && quote.includes("Anonymous family member"), quote);
      const leaks = spoilerLeaks(await roomText());
      proof.check("public room state (/api/room/info) carries no authorMemberId, no `Written by`, no correctChoiceId and no livePicks while open", leaks.length === 0, leaks);
      await gm.getByTestId("gm-cue-answer").filter({ hasText: AUTHOR.name }).waitFor();
      proof.check("GM: the host cue names the author", true);
      const tiles = sh.prompt.choices;
      const authorTile = tiles.find((c) => c.memberId === AUTHOR.id) ?? tiles.find((c) => c.label === AUTHOR.name);
      const wrongTile = tiles.find((c) => c !== authorTile);
      proof.check("phones: 4 family-member tiles, one of them the author", tiles.length === 4 && !!authorTile && !!wrongTile, tiles.map((c) => c.label));
      await yourAnswer(phones[GUESSER.id]).locator(`[data-choice-id="${authorTile.id}"]`).click();
      await yourAnswer(phones[OTHER.id]).locator(`[data-choice-id="${wrongTile.id}"]`).click();
      await until(async () => ((await showOf()).answeredSeatIds?.length >= 2 ? true : null), { what: "both answers in" });
      await shot(tv, "tv-wwt-vote");
      proof.check("TV: while voting, no tile shows who picked it (#111)", (await tvPickers()).length === 0);
      const r = await reveal();
      proof.check("server: the reveal names the author (correctChoiceId + `Written by`) and scores the right guess", r.revealData.correctChoiceId === authorTile.id && r.revealData.note === `Written by ${AUTHOR.name}` && (r.revealData.points?.[GUESSER.id] ?? 0) > 0 && !r.revealData.points?.[OTHER.id], r.revealData);
      // textContent, not innerText: the badge is styled uppercase, and this checks the words the TV says.
      const badges = {
        onAuthorTile: await tv.locator(`[data-testid="hotseat-authors"] li[data-choice-id="${authorTile.id}"] [data-testid="hotseat-author"]`).allTextContents(),
        all: await tv.getByTestId("hotseat-author").allTextContents(),
      };
      proof.check(`TV: one \`${AUTHOR_BADGE}\` badge, on the author's tile only`, authorBadgeOk(badges), badges);
      await checkPickers("each guesser's face sits on the tile they picked, once, inside the panel (#111)", { [GUESSER.id]: authorTile.id, [OTHER.id]: wrongTile.id }, "tv-wwt-reveal");
      const lines = await revealLines({ [GUESSER.id]: `You called it! ${points(r.revealData.points[GUESSER.id])}`, [OTHER.id]: `It was ${AUTHOR.name}!` });
      proof.check("phones (Full + Simple, 390×844, 360×640 and 360×560 with a two-line name): the right guess reads `You called it! +N points!`, the wrong one `It was Mom (Claire)!`, with the cheers and every control on screen (Simple arrows ≥56px, icon and label inside), no scroll", Object.values(lines).every((l) => l.ok), lines);
      await shot(tv, "tv-wwt-reveal");
      await shot(phones[GUESSER.id], "phone-wwt-reveal");
      await shot(phones[OTHER.id], "phone-wwt-reveal-simple");
    });

    await proof.step("Act 4 · Family Feud (DER-76): a custom board, faceoff buzzer, host flips, three strikes, a missed steal, the control team banks it", async () => {
      // A custom board: its title is not a pregame-survey question (those are the Most Likely To boards).
      const surveyPrompts = new Set((readDataJson(s, "survey-questions.json") ?? []).map((q) => q.prompt.trim()));
      const sh = await openRound("family_feud", { buzzer: true, title: (t) => !surveyPrompts.has(t), match: (x) => x.feud?.source !== "most_likely" });
      const feud0 = sh.feud;
      proof.check("server: a custom Family Feud board is open on its strip chip, with no choices and a faceoff", act3Order[sh.roundIndex] === "family_feud" && (sh.prompt.choices ?? []).length === 0 && feud0?.stage === "faceoff" && feud0.tiles.length >= 3, { roundIndex: sh.roundIndex, stage: feud0?.stage, tiles: feud0?.tiles?.length });
      proof.check("public room state: no unflipped tile carries its answer or points", feudBoardLeaks((await showOf()).feud).length === 0, feudBoardLeaks((await showOf()).feud));
      const [mine, theirs] = [feudTeamOf(feud0, GUESSER.id), feudTeamOf(feud0, OTHER.id)];
      proof.check("server: the two phones split into Gold and Coral by join order", !!mine && !!theirs && mine !== theirs, feud0.teams);
      proof.check("server (DER-77): alone on their teams, each phone is its team's Face-Off rep", repOf(feud0, mine) === GUESSER.id && repOf(feud0, theirs) === OTHER.id, { gold: feud0.faceoffGoldSeatId, coral: feud0.faceoffCoralSeatId });
      const bothUp = [...repPhoneFails(await phoneBuzzer(phones[GUESSER.id]), { rep: true }), ...repPhoneFails(await phoneBuzzer(phones[OTHER.id]), { rep: true })];
      proof.check("phones (DER-77): both reps have a live buzzer and no spectator line", bothUp.length === 0, bothUp);
      await tv.locator('[data-testid="hotseat-feudboard"][data-stage="faceoff"]').waitFor({ timeout: 10_000 });
      const repsLine = (await tv.getByTestId("hotseat-feud-reps").textContent())?.trim() ?? "";
      proof.check("TV (DER-77): the faceoff banner names both reps", repsLine.includes(GUESSER.name) && repsLine.includes(OTHER.name), repsLine);
      proof.check("TV: every tile is face down", (await tv.locator('[data-testid="hotseat-feud-tiles"] li[data-revealed="false"]').count()) === feud0.tiles.length);
      const hostPanel = producer.getByTestId("gm-feud");
      await hostPanel.waitFor({ timeout: 10_000 });
      proof.check("GM: the host panel lists every answer", (await hostPanel.locator('[data-testid="gm-feud-tiles"] [data-tile]').count()) === feud0.tiles.length);
      await shot(tv, "tv-feud-faceoff");
      await shot(phones[GUESSER.id], "phone-feud-faceoff");

      const v0 = (await showOf()).version;
      await phones[GUESSER.id].getByTestId("hotseat-buzzer").click();
      await until(async () => ((await showOf()).feud?.stage === "playing" ? true : null), { what: "the buzz gives control" });
      const playing = await showOf();
      proof.check("server: Sam's buzz gives their team control, and room input doesn't bump the version", playing.feud.buzzedSeatId === GUESSER.id && playing.feud.controlTeam === mine && playing.version === v0, { buzzed: playing.feud.buzzedSeatId, control: playing.feud.controlTeam, v0, v: playing.version });
      await phones[OTHER.id].locator('[data-testid="hotseat-feud-play"][data-stage="playing"]').waitFor({ timeout: 10_000 });
      proof.check("phones: the faceoff is over, so the other buzzer is locked", await phones[OTHER.id].getByTestId("hotseat-buzzer").isDisabled());

      await atVersion(hostPanel.locator('[data-testid="gm-feud-tiles"] [data-tile="0"]'));
      await until(async () => ((await showOf()).feud?.tiles?.[0]?.revealed ? true : null), { what: "tile 1 flips" });
      const flipped = (await showOf()).feud;
      await tv.locator('[data-testid="hotseat-feud-tiles"] li[data-rank="1"][data-revealed="true"]').waitFor({ timeout: 10_000 });
      proof.check("server + TV: the host flips #1, its points go in the round bank", flipped.roundBank === flipped.tiles[0].points && flipped.tiles[0].points > 0 && feudBoardLeaks(flipped).length === 0, { bank: flipped.roundBank, tile: flipped.tiles[0] });

      const strike = hostPanel.locator('[data-feud-action="strike"]');
      for (let n = 1; n <= 3; n++) {
        const v = await atVersion(strike);
        await until(async () => {
          const s = await showOf();
          return s.feud?.strikes === n && s.version > v ? true : null;
        }, { what: `strike ${n}` });
      }
      await tv.locator('[data-testid="hotseat-feudboard"][data-stage="steal"][data-strikes="3"]').waitFor({ timeout: 10_000 });
      proof.check("server + TV: three strikes hand the steal to the other team", (await showOf()).feud.stage === "steal");
      await shot(tv, "tv-feud-steal");

      await atVersion(strike); // ✕ STEAL MISSED
      await until(async () => ((await showOf()).step === "reveal" ? true : null), { what: "the board resolves" });
      const r = await showOf();
      proof.check(
        "server: a missed steal resolves the board; the control team banks it and every member scores bank × 10",
        r.feud.stage === "resolved" && r.feud.stealMissed === true && r.feud.winnerTeam === mine && r.revealData.points?.[GUESSER.id] === flipped.roundBank * 10 && !r.revealData.points?.[OTHER.id],
        { feud: r.feud, points: r.revealData.points },
      );
      await atVersion(hostPanel.locator('[data-feud-action="reveal-all"]'));
      await until(async () => ((await showOf()).feud?.tiles?.every((t) => t.revealed) ? true : null), { what: "the rest of the board flips" });
      await tv.locator('[data-testid="hotseat-feud-tiles"] li[data-revealed="false"]').first().waitFor({ state: "detached", timeout: 10_000 });
      const banner = (await tv.getByTestId("hotseat-feud-banner").textContent())?.trim();
      proof.check("TV: Reveal Remaining flips every tile, and the banner names the banking team", /banks \d+ points/i.test(banner ?? ""), banner);
      const lines = await revealLines({ [GUESSER.id]: `Your team banked it! ${points(r.revealData.points[GUESSER.id])}` });
      proof.check("phones: the winning team's phone reads `Your team banked it! +N points!`, every control on screen", Object.values(lines).every((l) => l.ok), lines);
      await shot(tv, "tv-feud-resolved");
      await shot(phones[GUESSER.id], "phone-feud-resolved");
    });

    await proof.step("Act 4 · Survey Says!: hidden counts, phones guess the family's #1, the reveal ranks the board", async () => {
      const sh = await openRound("survey_says", { title: (t) => t.includes(SURVEY_PROMPT), match: (x) => JSON.stringify(x.prompt).includes(SURVEY_PROMPT) });
      const pack = (bank?.surveySays ?? []).find((x) => x.prompt === SURVEY_PROMPT);
      proof.check("server: the imported Survey Says! round is open on its strip chip", JSON.stringify(sh.prompt).includes(SURVEY_PROMPT) && act3Order[sh.roundIndex] === "survey_says", { roundIndex: sh.roundIndex });
      const hidden = await tv.locator('[data-testid="hotseat-feud"][data-revealed="false"] [aria-label="Hidden until the reveal"]').count();
      proof.check("TV: every board row hides its count until the reveal", hidden === sh.prompt.choices.length && hidden >= 2, { hidden, rows: sh.prompt.choices.length });
      const leaks = spoilerLeaks(await roomText());
      proof.check("public room state carries no surveyCounts, surveyTotal, correctChoiceId or livePicks while open", leaks.length === 0, leaks);
      const top = sh.prompt.choices.find((c) => c.label === "Passport");
      const other = sh.prompt.choices.find((c) => c !== top);
      proof.check("phones: Passport is on the board", !!top, sh.prompt.choices.map((c) => c.label));
      await yourAnswer(phones[GUESSER.id]).locator(`[data-choice-id="${top.id}"]`).click();
      await yourAnswer(phones[OTHER.id]).locator(`[data-choice-id="${other.id}"]`).click();
      await until(async () => ((await showOf()).answeredSeatIds?.length >= 2 ? true : null), { what: "both answers in" });
      await shot(tv, "tv-survey-vote");
      proof.check("TV: while voting, no board row shows who picked it (#111)", (await tvPickers()).length === 0);
      const r = await reveal();
      const rd = r.revealData;
      proof.check("server: #1 is Passport with its bank count, and the total equals the bank's respondents", rd.correctChoiceId === top.id && rd.surveyCounts?.[top.id] === 3 && rd.surveyTotal === pack?.respondents, { surveyCounts: rd.surveyCounts, surveyTotal: rd.surveyTotal, respondents: pack?.respondents });
      proof.check("server: only the #1 guess scores", (rd.points?.[GUESSER.id] ?? 0) > 0 && !rd.points?.[OTHER.id], rd.points);
      const callout = await tv.getByTestId("hotseat-callout").innerText();
      const topRow = await tv.locator('[data-testid="hotseat-feud"][data-revealed="true"] li.is-top').first().innerText();
      proof.check("TV: the callout shouts `3 OF N SAID: PASSPORT!` and the top row is Passport", callout === `3 OF ${pack?.respondents} SAID: PASSPORT!` && /Passport/.test(topRow), { callout, topRow });
      await checkPickers("each guesser's face sits on the board row they picked, once, inside the panel (#111)", { [GUESSER.id]: top.id, [OTHER.id]: other.id }, "tv-survey-reveal");
      const lines = await revealLines({ [GUESSER.id]: `You called it! ${points(rd.points[GUESSER.id])}`, [OTHER.id]: "Survey says: Passport!" });
      proof.check("phones (Full + Simple, 390×844, 360×640 and 360×560 with a two-line name): the #1 guess reads `You called it! +N points!`, the other `Survey says: Passport!`, with the cheers and every control on screen (Simple arrows ≥56px, icon and label inside), no scroll", Object.values(lines).every((l) => l.ok), lines);
      await shot(tv, "tv-survey-reveal");
      await shot(phones[OTHER.id], "phone-survey-reveal");
    });

    await proof.step("Act 4 · Survey Says!, a 3-way tie of long answers: both phones keep their line and every control on screen", async () => {
      const sh = await openRound("survey_says", { title: (t) => t.includes(TIE_PROMPT), match: (x) => JSON.stringify(x.prompt).includes(TIE_PROMPT) });
      const tiles = TIE_ANSWERS.map((a) => sh.prompt.choices.find((c) => c.label === a));
      proof.check("server: the open Survey Says! round is the grab-in-a-fire one, with all three tied answers on the board", JSON.stringify(sh.prompt).includes(TIE_PROMPT) && tiles.every(Boolean), sh.prompt.choices.map((c) => c.label));
      await yourAnswer(phones[GUESSER.id]).locator(`[data-choice-id="${tiles[0].id}"]`).click();
      await yourAnswer(phones[OTHER.id]).locator(`[data-choice-id="${tiles[2].id}"]`).click();
      await until(async () => ((await showOf()).answeredSeatIds?.length >= 2 ? true : null), { what: "both answers in" });
      const r = await reveal();
      const rd = r.revealData;
      proof.check(
        "server: all three answers tie for #1, and both picks score",
        tiles.every((t) => rd.majorityChoiceIds?.includes(t.id)) && rd.majorityChoiceIds?.length === 3 && (rd.points?.[GUESSER.id] ?? 0) > 0 && (rd.points?.[OTHER.id] ?? 0) > 0,
        { majorityChoiceIds: rd.majorityChoiceIds, surveyCounts: rd.surveyCounts, points: rd.points },
      );
      const lines = await revealLines({
        [GUESSER.id]: `A 3-way tie! ${points(rd.points[GUESSER.id])}`,
        [OTHER.id]: `A 3-way tie! ${points(rd.points[OTHER.id])}`,
      });
      proof.check(
        "phones (Full + Simple, 390×844, 360×640 and 360×560 with a two-line name): both read `A 3-way tie! +N points!`, with the cheers and every control on screen (Simple arrows ≥56px, icon and label inside), no scroll",
        Object.values(lines).every((l) => l.ok),
        lines,
      );
      await shot(tv, "tv-survey-tie-reveal");
      await phoneShots("phone-survey-tie-reveal");
    });

    await proof.step("Act 4 · Survey Says!, a 2-way tie of 88- and 93-character answers: the tie and each phone's points lead the line", async () => {
      const sh = await openRound("survey_says", { title: (t) => t.includes(LONG_TIE_PROMPT), match: (x) => JSON.stringify(x.prompt).includes(LONG_TIE_PROMPT) });
      const tiles = LONG_TIE.map((a) => sh.prompt.choices.find((c) => c.label === a));
      proof.check("server: the open Survey Says! round is the save-first one, with both long tied answers on the board", JSON.stringify(sh.prompt).includes(LONG_TIE_PROMPT) && tiles.every(Boolean), sh.prompt.choices.map((c) => c.label));
      await yourAnswer(phones[GUESSER.id]).locator(`[data-choice-id="${tiles[0].id}"]`).click();
      await yourAnswer(phones[OTHER.id]).locator(`[data-choice-id="${tiles[1].id}"]`).click();
      await until(async () => ((await showOf()).answeredSeatIds?.length >= 2 ? true : null), { what: "both answers in" });
      const r = await reveal();
      const rd = r.revealData;
      proof.check(
        "server: both long answers tie for #1, and both picks score",
        tiles.every((t) => rd.majorityChoiceIds?.includes(t.id)) && rd.majorityChoiceIds?.length === 2 && (rd.points?.[GUESSER.id] ?? 0) > 0 && (rd.points?.[OTHER.id] ?? 0) > 0,
        { majorityChoiceIds: rd.majorityChoiceIds, surveyCounts: rd.surveyCounts, points: rd.points },
      );
      // The phone lists the tied answers in board order; either order is the same line.
      const tieLine = (seat) => {
        const lead = `Tie! ${points(rd.points[seat])}`;
        return { lead, line: [`${lead} Survey says: ${LONG_TIE[0]} & ${LONG_TIE[1]}!`, `${lead} Survey says: ${LONG_TIE[1]} & ${LONG_TIE[0]}!`] };
      };
      const lines = await revealLines({ [GUESSER.id]: tieLine(GUESSER.id), [OTHER.id]: tieLine(OTHER.id) });
      proof.check(
        "phones (Full + Simple, 390×844, 360×640 and 360×560 with a two-line name): `Tie! +N points! Survey says: … & …!`, with `Tie! +N points!` visible even where the answers are cut short, the cheers and every control on screen (Simple arrows ≥56px, icon and label inside), no scroll",
        Object.values(lines).every((l) => l.ok),
        lines,
      );
      await shot(tv, "tv-survey-long-tie-reveal");
      await phoneShots("phone-survey-long-tie-reveal");
    });

    await proof.step("Act 4 · Most Likely To board (DER-77): Grandpa Hal joins a phone's team, a non-rep cheers, the GM swaps the rep, only the rep's buzz lands", async () => {
      // The other seat on a phone's team: a raw /ws/room player that only buzzes when told.
      bot = await seatBot(s, BOT_SEAT);
      await until(async () => (bot.state.seated ? true : null), { what: `${BOT_SEAT} takes a seat` });
      const sh = await openRound("family_feud", { title: (t) => t.includes(ML_PROMPT), match: (x) => x.feud?.source === "most_likely", ready: (p) => p.getByTestId("hotseat-feud-play") });
      const feud0 = sh.feud;
      proof.check("server: the imported Most Likely To question plays as a Family Feud board of the family's picks (`source: most_likely`, no author, a faceoff)", sh.prompt.title?.includes(ML_PROMPT) && feud0.stage === "faceoff" && !feud0.authorSeatId && feud0.tiles.length >= 2 && feudBoardLeaks(feud0).length === 0, { title: sh.prompt.title, stage: feud0.stage, tiles: feud0.tiles.length });
      await tv.getByTestId("hotseat-feud-source").waitFor({ timeout: 10_000 });
      proof.check("TV: the board is captioned `Most Likely To · Survey Says!`", /Most Likely To/.test((await tv.getByTestId("hotseat-feud-source").textContent()) ?? ""));
      const team = feudTeamOf(feud0, BOT_SEAT);
      const mate = [GUESSER, OTHER].find((x) => feudTeamOf(feud0, x.id) === team);
      const rival = [GUESSER, OTHER].find((x) => x !== mate);
      proof.check(`server: ${BOT_SEAT} is dealt onto a phone's team`, !!team && !!mate && !!rival, feud0.teams);
      const swapTo = async (want) => {
        if (repOf((await showOf()).feud, team) === want) return;
        await atVersion(producer.getByTestId(`gm-feud-swap-${team}`));
        await until(async () => (repOf((await showOf()).feud, team) === want ? true : null), { what: `Swap Rep hands ${team}'s buzzer to ${want}` });
      };
      // 1) The phone holds its team's buzzer; the bot is a non-rep and its buzz changes nothing.
      await swapTo(mate.id);
      const v0 = (await showOf()).version;
      const errs = bot.state.errors.length;
      bot.send({ type: "show-feud-buzz", roundId: sh.prompt.roundId });
      const refused = await botRefusal(bot, errs);
      const still = await showOf();
      proof.check("server: a non-rep's buzz is refused (`not_rep`) and changes nothing (still the faceoff, same version)", refused?.code === "not_rep" && still.feud.stage === "faceoff" && !still.feud.buzzedSeatId && still.version === v0, { refused, stage: still.feud.stage, v0, v: still.version });
      // 2) GM 🔄 Swap Rep: the bot takes the buzzer, the phone becomes a cheering teammate.
      await swapTo(BOT_SEAT);
      // The TV renders the swap a frame after the server applies it; wait for its banner before asserting on it.
      const repsLine = await until(async () => {
        const t = (await tv.getByTestId("hotseat-feud-reps").textContent().catch(() => null))?.trim() ?? "";
        return /Pops/.test(t) ? t : null;
      }, { what: "the TV's faceoff banner names the swapped rep" }).catch(async () => (await tv.getByTestId("hotseat-feud-reps").textContent().catch(() => null))?.trim() ?? "");
      const swapped = await showOf();
      proof.check(`server: 🔄 Swap Rep hands ${team}'s buzzer to ${BOT_SEAT}; the other team's rep stays ${rival.id}`, repOf(swapped.feud, team) === BOT_SEAT && repOf(swapped.feud, feudTeamOf(feud0, rival.id)) === rival.id && swapped.feud.stage === "faceoff", { gold: swapped.feud.faceoffGoldSeatId, coral: swapped.feud.faceoffCoralSeatId });
      await phones[mate.id].getByTestId("hotseat-feud-spectator").waitFor({ timeout: 10_000 });
      const seen = { [mate.id]: await phoneBuzzer(phones[mate.id]), [rival.id]: await phoneBuzzer(phones[rival.id]) };
      const fails = [...repPhoneFails(seen[mate.id], { rep: false }), ...repPhoneFails(seen[rival.id], { rep: true })];
      proof.check(`phones: ${mate.name} (not the rep) has no hotseat-buzzer and cheers (hotseat-feud-spectator); ${rival.name} (the rep) keeps a live buzzer`, fails.length === 0, { fails, seen });
      proof.check("TV: the faceoff banner names the new rep", /Pops/.test(repsLine), repsLine);
      await shot(tv, "tv-feud-most-likely-faceoff");
      await shot(phones[mate.id], "phone-feud-spectator");
      // 3) The rep's buzz lands: their team gets control; room input never bumps the version.
      const v1 = (await showOf()).version;
      bot.send({ type: "show-feud-buzz", roundId: sh.prompt.roundId });
      await until(async () => ((await showOf()).feud?.stage === "playing" ? true : null), { what: "the rep's buzz gives control" });
      const playing = await showOf();
      proof.check(`server: ${BOT_SEAT}'s rep buzz gives ${team} control, and the version doesn't move`, playing.feud.buzzedSeatId === BOT_SEAT && playing.feud.controlTeam === team && playing.version === v1, { buzzed: playing.feud.buzzedSeatId, control: playing.feud.controlTeam, v1, v: playing.version });
    });

    await proof.step("Act 4 · Personal Jeopardy (DER-77): the GM opens a square, a rep buzzes, the GM judges it right, back to the board, End Jeopardy pays the team", async () => {
      const sh = await openRound("personal_jeopardy", { ready: (p) => p.getByTestId("hotseat-jeopardy-play") });
      const j0 = sh.jeopardy;
      const squares = (j0?.categories ?? []).reduce((n, c) => n + c.clues.length, 0);
      proof.check("server: Personal Jeopardy closes Act 4 (the last round), untimed, on the board with 3–4 categories of 200 / 400 / 600 and nothing solved", sh.roundIndex === sh.totalRounds - 1 && !sh.roundTimer && j0?.phase === "board" && j0.categories.length >= 3 && j0.categories.length <= 4 && j0.categories.every((c) => c.clues.map((q) => q.value).join() === "200,400,600" && c.clues.every((q) => !q.solved)) && j0.cluesLeft === squares, { roundIndex: sh.roundIndex, totalRounds: sh.totalRounds, phase: j0?.phase, categories: j0?.categories?.map((c) => c.title), cluesLeft: j0?.cluesLeft });
      proof.check("public room state: no livePicks and none of the GM's Jeopardy key", !sh.livePicks && jeopardyLeaks(j0).length === 0 && !/jeopardyBoard|subjectSeatId|subjectName/.test(await roomText()), jeopardyLeaks(j0));
      await tv.getByTestId("hotseat-jeopardy-board").waitFor({ timeout: 10_000 });
      const tvSquares = tv.getByTestId("hotseat-jeopardy-square");
      proof.check(`TV: the board shows all ${squares} squares, none solved, scores 0 / 0`, (await tvSquares.count()) === squares && (await tv.locator('[data-testid="hotseat-jeopardy-square"][data-solved="true"]').count()) === 0 && (await tv.getByTestId("hotseat-jeopardy-scores").getAttribute("data-gold")) === "0", { squares: await tvSquares.count() });
      const panel = producer.getByTestId("gm-jeopardy-panel");
      await panel.waitFor({ timeout: 10_000 });
      await shot(tv, "tv-jeopardy-board");
      await shot(gm, "gm-jeopardy-board");

      // Open a square about none of the three seats in play when there is one (each subject sits their clue out).
      const players = (await http(gmUrl(s, "/api/room/info"))).json?.players ?? [];
      const nameOf = (id) => players.find((p) => p.memberId === id)?.name ?? id;
      const inPlay = [GUESSER.id, OTHER.id, BOT_SEAT];
      const gmSquares = await panel.getByTestId("gm-jeopardy-square").evaluateAll((els) => els.map((b) => ({ category: Number(b.dataset.category), row: Number(b.dataset.row), about: b.querySelector("small")?.textContent?.trim() ?? null })));
      const pick = gmSquares.find((q) => !inPlay.some((id) => nameOf(id) === q.about)) ?? gmSquares[0];
      proof.check(`GM: the host grid lists every square (${squares})`, gmSquares.length === squares, { pick, squares: gmSquares.length });
      await atVersion(panel.locator(`[data-testid="gm-jeopardy-square"][data-category="${pick.category}"][data-row="${pick.row}"]`));
      await until(async () => ((await showOf()).jeopardy?.phase === "clue" ? true : null), { what: "the clue opens" });
      const clue = await showOf();
      const jc = clue.jeopardy;
      const subject = inPlay.find((id) => nameOf(id) === pick.about) ?? null;
      // The GM's secret answer (host cues; "Syncing the answer key…" until they land).
      const answer = await until(async () => {
        const t = (await panel.getByTestId("gm-jeopardy-answer").locator("b").textContent().catch(() => null))?.trim();
        return t && !/^Syncing/.test(t) ? t : null;
      }, { what: "the GM's answer key for the clue" });
      proof.check("server: the clue is up with no answer, subject or revealed answer in the room state", jc.active?.category === pick.category && jc.active?.row === pick.row && jeopardyLeaks(jc).length === 0 && !/subjectSeatId|subjectName|jeopardyBoard/.test(await roomText()) && (answer.length < 4 || !JSON.stringify(jc).includes(answer)), { active: jc.active, leaks: jeopardyLeaks(jc) });
      await tv.getByTestId("hotseat-jeopardy-clue").waitFor({ timeout: 10_000 });
      await tv.getByTestId("hotseat-jeopardy-reps").waitFor({ timeout: 10_000 });
      const hasPhoto = (await tv.getByTestId("hotseat-jeopardy-clue").getAttribute("data-has-photo")) === "true";
      proof.check("TV: the clue card (photo iff the clue has one), the reps line, and no answer box yet", hasPhoto === !!jc.active?.media && (await tv.getByTestId("hotseat-jeopardy-answer").count()) === 0, { hasPhoto, media: !!jc.active?.media });
      // Each phone: the rep buzzes, everyone else cheers, the subject sits back.
      const reps = [jc.faceoffGoldSeatId, jc.faceoffCoralSeatId].filter(Boolean);
      // The subject sits out only when a teammate can buzz instead; alone on their team, they keep the buzzer.
      const subjectAlone = !!subject && (jc.teams?.[feudTeamOf(jc, subject)]?.length ?? 0) < 2;
      proof.check("server: a rep for each team with an eligible player, never the clue's subject unless they're alone on their team", reps.length >= 1 && (!subject || subjectAlone || !reps.includes(subject)) && reps.every((id) => feudTeamOf(jc, id)), { reps, subject, subjectAlone });
      const seen = {};
      const fails = [];
      for (const p of [GUESSER, OTHER]) {
        await phones[p.id].locator(`[data-testid="hotseat-jeopardy-play"][data-phase="clue"]`).waitFor({ timeout: 10_000 });
        if (p.id === subject) await phones[p.id].getByTestId("hotseat-jeopardy-subject").waitFor({ timeout: 10_000 }).catch(() => null);
        seen[p.id] = await phoneBuzzer(phones[p.id], { jeopardy: true });
        fails.push(...repPhoneFails(seen[p.id], { rep: isRep(jc, p.id), subject: p.id === subject }).map((f) => `${p.name}: ${f}`));
      }
      proof.check("phones: a rep gets hotseat-jeopardy-buzzer; a non-rep has none and cheers (hotseat-jeopardy-spectator), or reads `That's about you` (hotseat-jeopardy-subject)", fails.length === 0, { fails, seen, reps, subject });
      await shot(tv, "tv-jeopardy-clue");
      for (const p of [GUESSER, OTHER]) await shot(phones[p.id], `phone-jeopardy-clue-${p.mode.toLowerCase()}`);
      // The bot, when it isn't a rep, is refused and changes nothing.
      const v0 = clue.version;
      if (!isRep(jc, BOT_SEAT)) {
        const errs = bot.state.errors.length;
        bot.send({ type: "show-jeopardy-buzz", roundId: sh.prompt.roundId, clueSeq: jc.active.clueSeq });
        const refused = await botRefusal(bot, errs);
        const still = await showOf();
        proof.check(`server: ${BOT_SEAT} (not a rep${BOT_SEAT === subject ? ", the subject" : ""}) is refused and nothing moves`, ["not_rep", "author_locked"].includes(refused?.code) && still.jeopardy.phase === "clue" && !still.jeopardy.buzzedSeatId && still.version === v0, { refused, phase: still.jeopardy.phase, v0, v: still.version });
      }
      // A rep buzzes: a phone's buzzer when a phone is up, else the bot's frame.
      const phoneRep = [GUESSER, OTHER].find((p) => isRep(jc, p.id));
      const buzzer = phoneRep?.id ?? reps[0];
      if (phoneRep) await phones[phoneRep.id].getByTestId("hotseat-jeopardy-buzzer").click();
      else bot.send({ type: "show-jeopardy-buzz", roundId: sh.prompt.roundId, clueSeq: jc.active.clueSeq });
      await until(async () => ((await showOf()).jeopardy?.phase === "answering" ? true : null), { what: "the rep's buzz lands" });
      const answering = await showOf();
      const team = feudTeamOf(jc, buzzer);
      proof.check(`server: ${buzzer}'s buzz takes the clue for ${team}, without moving the version or the scores`, answering.jeopardy.buzzedSeatId === buzzer && answering.jeopardy.buzzedTeam === team && answering.version === v0 && answering.jeopardy.teamScores.gold === 0 && answering.jeopardy.teamScores.coral === 0, { buzzed: answering.jeopardy.buzzedSeatId, team: answering.jeopardy.buzzedTeam, v0, v: answering.version });
      // ✅ Correct: the value to that team, the answer goes public.
      await atVersion(panel.getByTestId("gm-jeopardy-correct"));
      await until(async () => ((await showOf()).jeopardy?.phase === "revealed" ? true : null), { what: "the GM judges it right" });
      const judged = (await showOf()).jeopardy;
      const value = jc.active.value;
      proof.check(`server: Correct banks ${value} for ${team} and reveals the answer the GM saw`, judged.teamScores[team] === value && judged.lastResult?.winnerTeam === team && judged.lastResult?.value === value && judged.revealedAnswer?.trim() === answer && jeopardyLeaks(judged).length === 0, { teamScores: judged.teamScores, lastResult: judged.lastResult, revealedAnswer: judged.revealedAnswer, answer });
      await tv.getByTestId("hotseat-jeopardy-answer").waitFor({ timeout: 10_000 });
      await phones[GUESSER.id].getByTestId("hotseat-jeopardy-answer-play").waitFor({ timeout: 10_000 }).catch(() => null);
      proof.check("TV + phones: the answer box shows the answer; the GM can go back to the board or finish the act", ((await tv.getByTestId("hotseat-jeopardy-answer").textContent()) ?? "").includes(answer) && (await panel.getByTestId("gm-jeopardy-back").count()) === 1 && (await panel.getByTestId("gm-jeopardy-finish").count()) === 1 && (await phones[GUESSER.id].getByTestId("hotseat-jeopardy-answer-play").count()) === 1);
      await shot(tv, "tv-jeopardy-answer");
      // Back to the board: the square is solved for that team.
      await atVersion(panel.getByTestId("gm-jeopardy-back"));
      await until(async () => ((await showOf()).jeopardy?.phase === "board" ? true : null), { what: "back to the board" });
      const back = (await showOf()).jeopardy;
      const solved = tv.locator(`[data-testid="hotseat-jeopardy-square"][data-category="${pick.category}"][data-row="${pick.row}"][data-solved="true"]`);
      await solved.waitFor({ timeout: 10_000 });
      proof.check(`server + TV: back on the board, ${squares - 1} clues left, the square is solved for ${team}, and ${team} picks next`, back.cluesLeft === squares - 1 && back.categories[pick.category].clues[pick.row].solved && back.categories[pick.category].clues[pick.row].winnerTeam === team && back.pickingTeam === team && !back.active && (await solved.getAttribute("data-winner")) === team, { cluesLeft: back.cluesLeft, picking: back.pickingTeam });
      // 🏁 End Jeopardy: the board's reveal pays each member of the team its total.
      await atVersion(panel.getByTestId("gm-jeopardy-end"));
      await until(async () => ((await showOf()).step === "reveal" ? true : null), { what: "End Jeopardy reveals the board" });
      const done = await showOf();
      const pays = jeopardyPayoutFails(done.jeopardy, done.revealData?.points);
      proof.check(`server: End Jeopardy reveals the board (phase done) and pays every ${team} member ${value}, nobody else`, done.jeopardy?.phase === "done" && pays.length === 0 && (done.revealData?.points?.[buzzer] ?? 0) === value, { pays, points: done.revealData?.points, teams: done.jeopardy?.teams });
      await tv.getByTestId("hotseat-jeopardy-final").waitFor({ timeout: 10_000 });
      await shot(tv, "tv-jeopardy-final");
    });

    await proof.step("/tv kept its hardware WebGL context, and no page logged an error", async () => {
      proof.check("TV: no WebGL context loss on /tv during the run (issue #58)", !!gpuWatch && !gpuWatch.lost, gpuWatch?.lost);
      proof.check("no console errors or page errors on any page", errors.length === 0, errors.slice(0, 10));
    });
  } finally {
    bot?.close();
    gpuWatch?.dispose();
    await browser.close().catch(() => {});
    await resetRoom(s).catch(() => {});
  }
  return proof.finish({});
}
