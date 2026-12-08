// Journey: D-27 on the GM port — the Cozy/Unhinged spice toggle (GM Studio header → /submit), the Google Forms CSV
// workbench (preview writes nothing, import builds the Feud bank) and the bank's two Act 3 rounds, Who Wrote That?!
// and Survey Says!, plus a DER-76 Family Feud board (faceoff buzzer, host flips, strikes, the steal), played on /tv,
// two /play phones and the /gm Live Show Producer against the real show engine.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Proof, checkSceneGpu, gmUrl, guardGpu, http, isHeaded, launchChromium, overview, readDataJson, submitUrl, until, walk, watchGpuContext } from "../lib.mjs";
import { paceTap, resetRoom } from "./show.mjs";

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const GUESSER = { id: "cousin-sam", name: "Sam", mode: "Full" };
const OTHER = { id: "grandma-rose", name: "Grandma Rose", mode: "Simple" };
const AUTHOR = { id: "mom-claire", name: "Mom (Claire)" };
/** Fictional Google Forms export for the Demo Family (same shape as crates/server/tests/feud.rs `FORM_CSV`). */
const QUOTE = 'Your leftovers have "leftovers" 🍝';
const SURVEY_PROMPT = "Name something you'd pack for a trip";
const ML_PROMPT = "Who is most likely to go MIA for 6 months?";
const TIE_PROMPT = "Name something you'd grab in a fire";
/** Three long answers, each given by exactly two respondents: the family's #1 is a 3-way tie. */
const TIE_ANSWERS = ["My phone and charger", "The family photo albums", "Grandma's handwritten recipe book"];
const LONG_TIE_PROMPT = "What would you save first";
/**
 * PR #92 review 2: two answers of 88 and 93 characters (the pair in apps/web hotSeat.fixtures.ts `LONG_TIE`),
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
 * browser bar showing (360×560, PR #92 review 2), where the seat's name is also made to wrap onto two lines.
 */
const PHONE_SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 360, height: 560, longName: true },
];
/** A name that wraps onto two lines in Simple Mode's header at 360px (the reviewer's worst case). */
const LONG_NAME = "Great-Grandma Rosemary";
/** Simple Mode's smallest arrow (PR #92 review 2), and Full's smallest ring (the lobby.css ring-wrap floor). */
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
 * neighbours (PR #79 review: a substring test let `"authorMemberId":"dummy-member"` through).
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
 * PR #156 Codex P2: the GM producer deck once it has caught up to show `version` (it echoes `data-show-version` as each
 * command's `expectVersion`, so a click before it catches up is a stale command the server drops).
 */
export const producerAtVersion = (version) => `[data-testid="gm-producer"][data-show-version="${Number(version)}"]`;

/** DER-76: the team a seat plays for on this board, or null. */
export const feudTeamOf = (feud, seat) => (feud?.teams?.gold?.includes(seat) ? "gold" : feud?.teams?.coral?.includes(seat) ? "coral" : null);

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
 * #111: the TV reveal shows who picked what. `groups` are the panel's `hotseat-pickers` groups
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

/** #111 option C: the Demo Family seats that type the Wild Scenario's write-ins (everyone but the two phones). */
const WRITE_IN_SEATS = ["grandpa-hal", "mom-claire", "dad-dave", "aunt-maya", "uncle-leo", "cousin-zoe"];
const WRITE_IN_LAST_WORDS = ["Nana", "Tita", "Lolo", "Pops", "Mimi", "Abby"];
const WRITE_IN_LEAD = "When the in-laws show up unannounced on Christmas Eve, the move is to hide in the garage pretending to fix the furnace then blame it on";
/** A 140-character answer (the phone's cap) that differs from its siblings only in its last word. */
export const longWriteIn = (word) => `${WRITE_IN_LEAD.slice(0, 139 - word.length)} ${word}`;
/**
 * A 140-character answer with no spaces (the PR #116 P3: it must wrap inside its bubble). Typed by aunt-maya. It is
 * set in narrow glyphs so it ranks narrowest of the six (model.ts keeps the narrowest answers whole, #136), so it is
 * the answer the TV keeps whole even when it only has room for one (PR #116 merge gate: "Aaaaargh…h" ranked widest
 * and always folded, so this check could never pass).
 */
export const UNBROKEN_WRITE_IN = "Lol".padEnd(140, "l");
const UNBROKEN_SEAT = "aunt-maya";
/** Write-in bubbles on the TV at once, "+N more write-ins" included (acts/hotSeat/model.ts `MAX_WRITE_IN_BUBBLES`). */
const MAX_WRITE_IN_BUBBLES = 4;
/** Answers shown in full when they are long (model.ts `MAX_LONG_WRITE_INS`). */
const MAX_LONG_WRITE_INS = 2;
/** D-29: the server's post-reveal auto-advance (crates/server/src/show.rs `auto_advance_ms`). */
export const AUTO_ADVANCE_MS = 7_000;
/** The TV size of the auto-advance write-in reveal: `RR_FEUD_TV=1920x1080` (default 1280×720). */
export function feudTvSize(env = process.env.RR_FEUD_TV) {
  const m = /^(\d{3,4})x(\d{3,4})$/.exec(env ?? "");
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1280, height: 720 };
}

/**
 * #111 option C: every way the TV's write-in parade falls short (empty = it fits). `bubbles` are the parade's
 * bubbles as measured on screen (`{ text, seats, faces, more, inside, clipped, facesInside, faceClear }`), `hidden`
 * the number of hidden bubble lists (pages). `writers` maps each seat to its long answer; `anonymous` = the pre-game
 * survey's answers that reach the parade.
 */
export function paradeFails({ bubbles, hidden = 0 }, writers, anonymous = 0) {
  const fails = [];
  if (hidden > 0) fails.push(`${hidden} hidden bubble list(s): the parade pages`);
  if (bubbles.length > MAX_WRITE_IN_BUBBLES) fails.push(`${bubbles.length} bubbles on screen, at most ${MAX_WRITE_IN_BUBBLES}`);
  const full = bubbles.filter((b) => !b.more);
  const more = bubbles.filter((b) => b.more);
  if (full.length > MAX_LONG_WRITE_INS) fails.push(`${full.length} long answers in full, at most ${MAX_LONG_WRITE_INS}`);
  // An author's answer shows whole once: the same seat in two whole bubbles is a duplicate, not two answers.
  const wholeSeats = full.flatMap((b) => b.seats);
  for (const seat of new Set(wholeSeats.filter((s, i) => wholeSeats.indexOf(s) !== i))) fails.push(`${seat} shows whole in ${wholeSeats.filter((s) => s === seat).length} bubbles`);
  for (const b of full) {
    if (b.seats.length !== 1 || writers[b.seats[0]] !== b.text) fails.push(`"…${b.text.slice(-14)}" sits beside ${JSON.stringify(b.seats)}, not its author`);
    else if (b.faces.join(" ") !== b.seats.join(" ")) fails.push(`"…${b.text.slice(-14)}" draws faces ${JSON.stringify(b.faces)}`);
  }
  const rest = Object.keys(writers).filter((seat) => !full.some((b) => b.seats.includes(seat))).sort();
  const n = rest.length + anonymous - full.filter((b) => b.seats.length === 0).length;
  if (n > 0) {
    if (more.length !== 1) fails.push(`${more.length} "+N more" bubbles for ${n} answers past the room`);
    else {
      const want = `+${n} more write-${n === 1 ? "in" : "ins"}`;
      if (more[0].text !== want) fails.push(`the "+N more" bubble reads ${JSON.stringify(more[0].text)}, not ${JSON.stringify(want)}`);
      if (more[0].seats.join(" ") !== rest.join(" ")) fails.push(`the "+N more" bubble stands for ${JSON.stringify(more[0].seats)}, not ${JSON.stringify(rest)}`);
      if ([...more[0].faces].sort().join(" ") !== rest.join(" ")) fails.push(`the "+N more" bubble draws faces ${JSON.stringify(more[0].faces)}, not ${JSON.stringify(rest)}`);
    }
  } else if (more.length > 0) fails.push(`a "+N more" bubble with nothing left over`);
  for (const b of bubbles) {
    const tag = `"…${b.text.slice(-14)}"`;
    if (!b.inside) fails.push(`${tag} sits outside the TV panel`);
    if (b.clipped) fails.push(`${tag} is cut off`);
    if (!b.facesInside) fails.push(`${tag}: a face sits outside its bubble`);
    if (b.faceClear === false) fails.push(`${tag}: a face covers the text`);
  }
  return fails;
}

/**
 * The scoreboard and each of its chips (`scores`, rects) sit on the panel (`panel` rect, `bottom` = where the panel or
 * the screen ends) and, when the reveal board clips (`clip` rect + `clipMargin`), inside its clip on all four sides:
 * the board clips both axes (#127), so a chip past its right edge is cut (Codex on PR #116 @ b7841ce).
 */
export function scoresInsideOf({ panel, bottom, clip = null, clipMargin = 0, scores = [] }) {
  const m = clipMargin + 1;
  return scores.every(
    (r) =>
      r.top >= panel.top - 1 &&
      r.bottom <= bottom &&
      r.left >= panel.left - 1 &&
      r.right <= panel.right + 1 &&
      (!clip || (r.top >= clip.top - m && r.bottom <= clip.bottom + m && r.left >= clip.left - m && r.right <= clip.right + m)),
  );
}

/** The auto-advance reveal's "Next in Ns" pill (`advance` rect) is drawn and on the panel; no pill fails (Codex on PR #116 @ b7841ce). */
export function advanceInsideOf({ panel, bottom, advance = null }) {
  return !!advance && advance.top >= panel.top - 1 && advance.bottom <= bottom;
}

/**
 * The rest of the write-in reveal's layout (empty = it fits): the scoreboard and the "Next in Ns" pill on the panel
 * (and inside the reveal board's clip), and the bubbles inside the parade's box (PR #116 merge gate).
 */
export function revealLayoutFails({ scoresInside, advanceInside, paradeOver = 0 }) {
  const fails = [];
  if (!scoresInside) fails.push("the scoreboard runs off the panel");
  if (advanceInside === false) fails.push('the "Next in Ns" pill runs off the panel');
  if (paradeOver > 3) fails.push(`the write-in bubbles run ${paradeOver}px past the parade's box`);
  return fails;
}

/**
 * One Demo Family seat on a raw `/ws/room` socket that types `text` into round `roundId` and nothing else
 * (re-sent every 700ms until the server accepts it).
 */
async function writeInBot(s, seat, roundId, text) {
  const ws = new WebSocket(gmUrl(s, "/ws/room").replace("http:", "ws:"));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`${seat}: /ws/room refused`));
  });
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  const state = { seated: false, accepted: false, errors: [] };
  const answer = () => state.seated && !state.accepted && send({ type: "show-submit-answer", roundId, text });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "seat-assigned") state.seated = true;
    else if (msg.type === "show-answer-accepted" && msg.roundId === roundId) state.accepted = true;
    else if (msg.type === "error" || msg.type === "join-rejected") state.errors.push(msg);
    answer();
  };
  const timer = setInterval(answer, 700);
  send({ type: "hello", role: "player" });
  send({ type: "join-seat", memberId: seat });
  return { state, close: () => (clearInterval(timer), ws.close()) };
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

    /**
     * Paces Act 3 (SKIP over other rounds' votes, NEXT elsewhere) until a `kind` round is open on every screen.
     * `buzzer`: a DER-76 Family Feud board, where the phones show the buzzer, not the answer pad.
     */
    const openRound = async (kind, { buzzer = false } = {}) => {
      for (let i = 0; i < 20; i++) {
        const sh = await showOf();
        if (sh.step === "vote" && sh.prompt?.kind === kind) break;
        const v = sh.version;
        await pace(sh.step === "vote" ? "SKIP ⏭" : "NEXT →");
        await until(async () => ((await showOf()).version > v ? true : null), { what: `show moves past v${v}` });
      }
      const sh = await showOf();
      if (sh.step !== "vote" || sh.prompt?.kind !== kind) throw new Error(`no ${kind} round opened in Act 3 (at ${sh.step} / ${sh.prompt?.kind})`);
      await tv.locator(`[data-testid="hotseat-tv"][data-step="vote"][data-kind="${kind}"]`).waitFor({ timeout: 15_000 });
      if (sh.roundTimer && !sh.roundTimer.paused) {
        await gm.getByTestId("gm-timer-pause").click();
        await until(async () => ((await showOf()).roundTimer?.paused ? true : null), { what: "countdown paused" });
      }
      for (const p of Object.values(phones)) await (buzzer ? p.getByTestId("hotseat-buzzer") : yourAnswer(p)).waitFor();
      return sh;
    };
    /**
     * At every reveal the phones hand off to the Chaos Controller (acts/registry.ts phoneHandoff → `reveal`), and
     * the status banner's headline is the seat's own reveal line (HotSeatPlayView `revealLine`, #78). Each phone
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
    /** #111: every `hotseat-pickers` group on the TV panel, with whether each drawn face is inside the panel. */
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
    /** #111: check the pickers at the TV's 1280×720, then again at 1920×1080 (with a screenshot), then go back. */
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
    /**
     * #111 option C: the TV's write-in parade as it stands on screen, for `paradeFails`: each bubble's text, seats
     * and drawn faces, whether it sits inside the panel uncut with its faces inside and clear of the text, plus
     * `settled` once every finite animation on the panel has finished (the bubbles and faces have popped in).
     */
    const readParade = () =>
      tv.evaluate(() => {
        const panelEl = document.querySelector('[data-testid="hotseat-tv"]');
        const parade = document.querySelector('[data-testid="hotseat-writeins"]');
        if (!panelEl || !parade) return null;
        const panel = panelEl.getBoundingClientRect();
        const bottom = Math.min(panel.bottom, innerHeight) + 1;
        const bubbles = [...parade.querySelectorAll(".rr-hs-bubble")].map((b) => {
          const t = b.querySelector(".rr-hs-bubble-text");
          const r = b.getBoundingClientRect();
          const faceEls = [...b.querySelectorAll(".rr-hs-picker")];
          const faces = faceEls.map((f) => f.getBoundingClientRect());
          return {
            text: t?.textContent ?? "",
            seats: (b.querySelector('[data-testid="hotseat-pickers"]')?.dataset.pickers || "").split(" ").filter(Boolean),
            faces: faceEls.map((f) => f.dataset.seat),
            more: b.classList.contains("is-more"),
            inside: r.width > 0 && r.top >= panel.top - 1 && r.bottom <= bottom && r.left >= panel.left - 1 && r.right <= panel.right + 1,
            clipped: !!t && (t.scrollHeight > t.clientHeight + 1 || t.scrollWidth > t.clientWidth + 1 || t.getBoundingClientRect().right > r.right + 1),
            facesInside: faces.every((f) => f.width > 0 && f.top >= r.top - 4 && f.bottom <= r.bottom + 4 && f.left >= r.left - 4 && f.right <= r.right + 4),
            // Every line box of the text clears every face (a face shrunk to 0 width overlaps the text).
            faceClear: !t || faces.every((f) => [...t.getClientRects()].every((x) => x.right <= f.left + 1 || x.left >= f.right - 1 || x.bottom <= f.top + 1 || x.top >= f.bottom - 1)),
            lines: t ? Math.round(t.getBoundingClientRect().height / (parseFloat(getComputedStyle(t).lineHeight) || 1)) : 0,
          };
        });
        const rect = (el) => {
          const x = el?.getBoundingClientRect();
          return x ? { top: x.top, bottom: x.bottom, left: x.left, right: x.right } : null;
        };
        const scoresEl = document.querySelector('[data-testid="hotseat-scores"]');
        const scores = scoresEl ? [scoresEl, ...scoresEl.querySelectorAll("li")].map(rect) : [];
        // The reveal board clips its own overflow on short screens (#127), so the scoreboard must sit inside it too.
        const boardEl = document.querySelector('[data-testid="hotseat-reveal"]');
        const bcs = boardEl && getComputedStyle(boardEl);
        const clip = bcs && (bcs.overflowY !== "visible" || bcs.overflowX !== "visible") ? rect(boardEl) : null;
        const clipMargin = clip ? parseFloat(bcs.overflowClipMargin) || 0 : 0;
        const list = parade.querySelector(":scope > ul");
        const px = (el) => {
          const x = el?.getBoundingClientRect();
          return x ? [Math.round(x.top), Math.round(x.bottom)] : null;
        };
        return {
          bubbles,
          hidden: parade.querySelectorAll("ul[hidden]").length,
          // Where the panel, each of its parts and the viewport end (px, [top, bottom]), to see what pushed what.
          layout: { innerHeight, panel: px(panelEl), parts: [...panelEl.children].map((c) => [c.className.split(" ")[0], px(c)]), board: [...(document.querySelector('[data-testid="hotseat-reveal"]')?.children ?? [])].map((c) => [c.className.split(" ")[0] || c.tagName, px(c)]) },
          // The scoreboard under the parade and the "Next in Ns" pill under the board stay on screen too (PR #116 merge
          // gate: at 1080p the pill didn't); judged in Node by `scoresInsideOf` / `advanceInsideOf`.
          geo: { panel: rect(panelEl), bottom, clip, clipMargin, scores, advance: rect(panelEl.querySelector(".rr-advance")) },
          // The bubble list against the parade's box (the list's rect ignores the bubbles' transforms).
          paradeOver: list ? Math.round(list.getBoundingClientRect().bottom - parade.getBoundingClientRect().bottom) : 0,
          // The reveal board's pop-ins are done (the auto-advance countdown ring runs the full 7 s, so it doesn't count).
          running: (document.querySelector('[data-testid="hotseat-reveal"]')?.getAnimations({ subtree: true }) ?? [])
            .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().endTime !== Infinity)
            .map((a) => a.animationName ?? "?"),
          settled: (document.querySelector('[data-testid="hotseat-reveal"]')?.getAnimations({ subtree: true }) ?? []).every(
            (a) => a.playState !== "running" || a.effect?.getComputedTiming().endTime === Infinity,
          ),
        };
      }).then((seen) => seen && { ...seen, scoresInside: scoresInsideOf(seen.geo), advanceInside: advanceInsideOf(seen.geo) });
    const reveal = async () => {
      const v = (await showOf()).version;
      await pace("🎉 REVEAL");
      await until(async () => ((await showOf()).revealData && (await showOf()).version > v ? true : null), { what: "reveal lands" });
      return showOf();
    };

    await proof.step("/tv, /gm and two phones join, the GM jumps to Act 3", async () => {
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
      await producer.getByRole("navigation", { name: "Jump to act" }).getByRole("button", { name: "Act 3", exact: true }).click();
      await tv.locator('[data-testid="tv-act-stage"][data-show-phase="act3_hot_seat"]').waitFor({ timeout: 15_000 });
      // D-29: pace by hand, so the 7s post-reveal auto-advance never races the reveal checks.
      const autoSwitch = producer.getByTestId("gm-auto-advance");
      if ((await autoSwitch.getAttribute("data-enabled")) !== "false") await autoSwitch.click();
      await producer.locator('[data-testid="gm-auto-advance"][data-enabled="false"]').waitFor({ timeout: 5_000 });
      proof.check("server: Act 3 is live with auto-advance off", (await showOf()).phase === "act3_hot_seat" && (await showOf()).autoAdvance === false);
    });

    await proof.step("Act 3 · Who Wrote That?!: an anonymous quote, member tiles, no spoiler until the GM reveals", async () => {
      const sh = await openRound("who_wrote_that");
      proof.check("server: the imported quote is the open Who Wrote That?! round (index 1, after the first survey round)", sh.prompt.quote === QUOTE && sh.roundIndex === 1, { roundIndex: sh.roundIndex, quote: sh.prompt.quote });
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

    await proof.step("Act 3 · Family Feud (DER-76): a built-in board, faceoff buzzer, host flips, three strikes, a missed steal, the control team banks it", async () => {
      const sh = await openRound("family_feud", { buzzer: true });
      const feud0 = sh.feud;
      proof.check("server: the first Family Feud board is open at index 2 (3rd round), with no choices and a faceoff", sh.roundIndex === 2 && (sh.prompt.choices ?? []).length === 0 && feud0?.stage === "faceoff" && feud0.tiles.length >= 3, { roundIndex: sh.roundIndex, stage: feud0?.stage, tiles: feud0?.tiles?.length });
      proof.check("public room state: no unflipped tile carries its answer or points", feudBoardLeaks((await showOf()).feud).length === 0, feudBoardLeaks((await showOf()).feud));
      const [mine, theirs] = [feudTeamOf(feud0, GUESSER.id), feudTeamOf(feud0, OTHER.id)];
      proof.check("server: the two phones split into Gold and Coral by join order", !!mine && !!theirs && mine !== theirs, feud0.teams);
      await tv.locator('[data-testid="hotseat-feudboard"][data-stage="faceoff"]').waitFor({ timeout: 10_000 });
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

      // PR #156 Codex P2: every board control echoes the producer's `data-show-version` as `expectVersion`; click only
      // once it matches the server's version, or the server drops the click as stale.
      const atVersion = async (control) => {
        const v = (await showOf()).version;
        await gm.locator(producerAtVersion(v)).waitFor({ timeout: 10_000 });
        await control.click();
        return v;
      };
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

    await proof.step("Act 3 · Survey Says!: hidden counts, phones guess the family's #1, the reveal ranks the board", async () => {
      const sh = await openRound("survey_says");
      const pack = (bank?.surveySays ?? []).find((x) => x.prompt === SURVEY_PROMPT);
      proof.check("server: the imported Survey Says! round is open (index 4, after the Family Feud board)", sh.prompt.title?.includes(SURVEY_PROMPT) || sh.prompt.question?.includes?.(SURVEY_PROMPT) || JSON.stringify(sh.prompt).includes(SURVEY_PROMPT), { roundIndex: sh.roundIndex });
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

    /** D-29: flips the GM's auto-advance switch to `on` and waits until the server agrees. */
    const setAutoAdvance = async (on) => {
      const sw = producer.getByTestId("gm-auto-advance");
      if ((await sw.getAttribute("data-enabled")) !== String(on)) await sw.click();
      await producer.locator(`[data-testid="gm-auto-advance"][data-enabled="${on}"]`).waitFor({ timeout: 5_000 });
      await until(async () => ((await showOf()).autoAdvance === on ? true : null), { what: `auto-advance ${on ? "on" : "off"}` });
    };
    const TV_SIZE = feudTvSize();
    const tvTag = `${TV_SIZE.width}x${TV_SIZE.height}`;
    await proof.step(`Act 3 · Wild Scenario at ${TV_SIZE.width}×${TV_SIZE.height} with auto-advance ON: six 140-character write-ins show as 2 whole bubbles beside their authors plus one "+N more write-ins" wearing the rest's faces, inside the 7 s reveal (#111 option C)`, async () => {
      const sh = await openRound("scenario");
      // DER-76: the first Family Feud board sits at index 2, so the 4th survey round is the 5th round.
      proof.check("server: the write-in Wild Scenario round after the first Survey Says! is open (index 5, after the Family Feud board)", sh.roundIndex === 5 && sh.prompt.allowText === true && sh.prompt.choices?.length >= 2, { roundIndex: sh.roundIndex, allowText: sh.prompt.allowText });
      // The rest of the Demo Family take their seats as raw /ws/room players and type this round's answers.
      const writers = Object.fromEntries(WRITE_IN_SEATS.map((seat, i) => [seat, seat === UNBROKEN_SEAT ? UNBROKEN_WRITE_IN : longWriteIn(WRITE_IN_LAST_WORDS[i])]));
      const bots = [];
      try {
        for (const [seat, text] of Object.entries(writers)) bots.push(await writeInBot(s, seat, sh.prompt.roundId, text));
        const picks = { [GUESSER.id]: sh.prompt.choices[0].id, [OTHER.id]: sh.prompt.choices[1].id };
        for (const [seat, choiceId] of Object.entries(picks)) await yourAnswer(phones[seat]).locator(`[data-choice-id="${choiceId}"]`).click();
        await until(async () => ((await showOf()).answeredSeatIds?.length >= 2 + WRITE_IN_SEATS.length ? true : null), { what: "every answer in", timeout: 15_000 });
        proof.check("TV: while voting, no write-in or face shows who answered what (#111)", (await tvPickers()).length === 0 && (await tv.getByTestId("hotseat-writeins").count()) === 0);
        await tv.setViewportSize(TV_SIZE);
        // D-29's default: the reveal holds for 7 s and then the show moves on by itself.
        await setAutoAdvance(true);
        proof.check("server: auto-advance is ON for this reveal", (await showOf()).autoAdvance === true);
        const t0 = Date.now();
        const r = await reveal();
        const typed = Object.fromEntries((r.revealData.textAnswers ?? []).map((t) => [t.seatId, t.text]));
        proof.check(`server: the reveal carries all ${WRITE_IN_SEATS.length} typed answers, whole, one per seat`, WRITE_IN_SEATS.every((seat) => typed[seat] === writers[seat]), typed);
        // The pre-game survey's own write-ins join the parade, anonymous (de-duplicated against tonight's).
        const typedKeys = new Set(Object.values(writers).map((t) => t.trim().toLowerCase()));
        const anonymous = new Set((r.revealData.customAnswers ?? []).map((t) => t.trim().toLowerCase()).filter((k) => k && !typedKeys.has(k))).size;
        // Watch the TV from the REVEAL tap until the whole reveal is up and right, or the show leaves this reveal.
        let seen = null;
        let fails = ["the parade was never measured"];
        let pf = [];
        let at = null;
        let shotTaken = false;
        for (;;) {
          const now = await showOf();
          if (now.step !== "reveal" || now.roundIndex !== sh.roundIndex || Date.now() - t0 > AUTO_ADVANCE_MS + 3_000) break;
          seen = await readParade();
          if (seen?.settled) {
            // One look at the settled reveal, right or wrong (it doesn't move once settled).
            if (!shotTaken) {
              shotTaken = true;
              await shot(tv, `tv-scenario-writeins-${tvTag}`);
            }
            fails = paradeFails(seen, writers, anonymous);
            fails.push(...revealLayoutFails(seen));
            pf = pickerFails((await tvPickers()).filter((g) => !g.for.startsWith("write-in")), picks);
            if (fails.length === 0 && pf.length === 0) {
              at = Date.now() - t0;
              break;
            }
          }
          await tv.waitForTimeout(100);
        }
        const summary = seen?.bubbles.map((b) => ({ more: b.more, seats: b.seats, faces: b.faces.length, tail: b.text.slice(-16), lines: b.lines }));
        proof.check(
          `TV (${TV_SIZE.width}×${TV_SIZE.height}): the whole reveal is up inside the ${AUTO_ADVANCE_MS / 1000} s auto-advance: both phones' faces beside their picks, at most 2 whole write-ins each beside its author, one "+N more write-ins" wearing exactly the other authors' faces (N counts the anonymous survey answers too), at most 4 bubbles, all inside the panel, uncut, faces clear of the text, inside the parade's box, and the scoreboard and the "Next in Ns" pill on screen`,
          at !== null && at < AUTO_ADVANCE_MS,
          { ms: at, fails, pf, anonymous, running: seen?.running, bubbles: summary, layout: seen?.layout },
        );
        const unbroken = seen?.bubbles.find((b) => !b.more && b.text === UNBROKEN_WRITE_IN);
        proof.check(`TV (${TV_SIZE.width}×${TV_SIZE.height}): the unbroken 140-character answer shows whole and wraps inside its bubble`, !!unbroken && unbroken.inside && !unbroken.clipped && unbroken.lines > 1, unbroken);
        // Auto-advance really was on: the show leaves this reveal by itself.
        await until(async () => {
          const now = await showOf();
          return now.step !== "reveal" || now.roundIndex !== sh.roundIndex ? true : null;
        }, { what: "auto-advance moves past the reveal", timeout: AUTO_ADVANCE_MS + 10_000 });
        const movedMs = Date.now() - t0;
        proof.check(`server: auto-advance moved the show past the reveal by itself, ${movedMs} ms after REVEAL`, movedMs >= AUTO_ADVANCE_MS - 500, { movedMs });
      } finally {
        for (const b of bots) b.close();
        await setAutoAdvance(false).catch(() => {});
        await tv.setViewportSize({ width: 1280, height: 720 });
        // The server ignores pacing taps for 3 s after an auto-advance (AUTO_ADVANCE_GRACE_MS).
        await tv.waitForTimeout(3_200);
      }
    });

    await proof.step("Act 3 · Survey Says!, a 3-way tie of long answers: both phones keep their line and every control on screen", async () => {
      const sh = await openRound("survey_says");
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

    await proof.step("Act 3 · Survey Says!, a 2-way tie of 88- and 93-character answers: the tie and each phone's points lead the line", async () => {
      const sh = await openRound("survey_says");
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

    await proof.step("/tv kept its hardware WebGL context, and no page logged an error", async () => {
      proof.check("TV: no WebGL context loss on /tv during the run (issue #58)", !!gpuWatch && !gpuWatch.lost, gpuWatch?.lost);
      proof.check("no console errors or page errors on any page", errors.length === 0, errors.slice(0, 10));
    });
  } finally {
    gpuWatch?.dispose();
    await browser.close().catch(() => {});
    await resetRoom(s).catch(() => {});
  }
  return proof.finish({});
}
