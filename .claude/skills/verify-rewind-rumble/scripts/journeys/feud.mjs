// Journey: D-27 on the GM port — the Cozy/Unhinged spice toggle (GM Studio header → /submit), the Google Forms CSV
// workbench (preview writes nothing, import builds the Feud bank) and the bank's two Act 3 rounds, Who Wrote That?!
// and Survey Says!, played on /tv, two /play phones and the /gm Live Show Producer against the real show engine.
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
const FORM_CSV = [
  `Timestamp,Name,Email Address,${ML_PROMPT},${SURVEY_PROMPT},If your refrigerator could talk...,${TIE_PROMPT}`,
  `2026/12/01 9:00,Grandma Rose,rose@example.test,Uncle Leo,"1. Passport\n2. Snacks",Please stop opening me at 2am,"1. ${TIE_ANSWERS[0]} 2. ${TIE_ANSWERS[1]}"`,
  `2026/12/01 9:05,Pops,hal@example.test,Leo or Zoe,"passports, toothbrush",,"1. ${TIE_ANSWERS[2]} 2. ${TIE_ANSWERS[0]}"`,
  `2026/12/01 9:10,Claire,claire@example.test,Zoe & Sam,"1. Passport 2. Sunscreen","Your leftovers have ""leftovers"" 🍝","1. ${TIE_ANSWERS[1]} 2. ${TIE_ANSWERS[2]}"`,
  "2026/12/01 9:15,Sam,sam@example.test,Uncle Leo,Snacks,I’m cold and lonely,",
  "2026/12/01 9:20,grandma rose,rose@example.test,Zoe,,,",
].join("\r\n");
/** How a phone writes a score (HotSeatPlayView `pointsLabel`): `+1,100 points!`. */
const points = (n) => `+${Number(n).toLocaleString("en-US")} points!`;
/** The two phone sizes every reveal line is checked at: a 390×844 phone and a short 360×640 one. */
const PHONE_SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
];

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
export const authorBadgeOk = ({ onAuthorTile, all }) => onAuthorTile.length === 1 && all.length === 1 && onAuthorTile[0].trim() === AUTHOR_BADGE;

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

    /** Paces Act 3 (SKIP over other rounds' votes, NEXT elsewhere) until a `kind` round is open on every screen. */
    const openRound = async (kind) => {
      for (let i = 0; i < 12; i++) {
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
      for (const p of Object.values(phones)) await yourAnswer(p).waitFor();
      return sh;
    };
    /**
     * At every reveal the phones hand off to the Chaos Controller (acts/registry.ts phoneHandoff → `reveal`), and
     * the status banner's headline is the seat's own reveal line (HotSeatPlayView `revealLine`, #78). Each phone
     * must show exactly its line, whole and not cut off, with the 🔥 / 👏 cheers, every arrow and JUMP! / HONK!
     * (and Full's emotes) on screen without scrolling, on a 390×844 phone and on a short 360×640 one (PR #92
     * review). Simple Mode keeps its 22px line and arrows of at least 60px.
     */
    const revealLines = async (expected) => {
      const out = {};
      for (const [seat, line] of Object.entries(expected)) {
        const page = phones[seat];
        const strong = page.locator('[data-testid="play-show-banner"][data-reason="reveal"] .rr-show-banner-text strong');
        await until(async () => ((await strong.textContent().catch(() => null))?.trim() === line ? true : null), { what: `${seat}'s reveal line`, timeout: 10_000 }).catch(() => null);
        const simple = seat === OTHER.id;
        const sizes = {};
        for (const size of PHONE_SIZES) {
          await page.setViewportSize(size);
          // Two frames: the resize, then the layout it causes.
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const seen = await page.evaluate(() => {
            const el = document.querySelector('[data-testid="play-show-banner"][data-reason="reveal"] .rr-show-banner-text strong');
            const r = el?.getBoundingClientRect();
            const controls = [
              ...document.querySelectorAll(
                "[data-testid='hotseat-reactions'] button, .rr-pad-btn, .rr-simple-big, [data-testid='play-honk'], [data-testid='play-jump'], .rr-ring-arrow, .rr-hat-swap, .rr-chaos-bar .rr-btn",
              ),
            ].map((b) => ({ label: (b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 16), rect: b.getBoundingClientRect() }));
            const lowest = controls.reduce((a, b) => (!a || b.rect.bottom > a.rect.bottom ? b : a), null);
            const arrows = [...document.querySelectorAll(".rr-pad-btn")].map((b) => b.getBoundingClientRect().height);
            // A shrunk pad keeps each arrow's icon and label inside its border (none spills or is clipped).
            const padFits = [...document.querySelectorAll(".rr-pad-btn")].every((b) => {
              const box = b.getBoundingClientRect();
              const border = parseFloat(getComputedStyle(b).borderTopWidth) || 0;
              return [...b.children].every((c) => {
                const r = c.getBoundingClientRect();
                return r.left >= box.left + border - 1 && r.right <= box.right - border + 1 && r.top >= box.top + border - 1 && r.bottom <= box.bottom - border + 1;
              });
            });
            const ring = document.querySelector(".rr-ring")?.getBoundingClientRect();
            return {
              text: el?.textContent?.trim() ?? null,
              onScreen: !!r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight,
              cutOff: !!el && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1),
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
              padFits,
              ringPx: ring ? Math.round(ring.width) : null,
            };
          });
          sizes[`${size.width}x${size.height}`] = {
            ok:
              seen.text === line &&
              seen.vw === size.width &&
              seen.vh === size.height &&
              seen.onScreen &&
              !seen.cutOff &&
              seen.reactions === 2 &&
              seen.scrollH <= seen.vh &&
              seen.controlsOnScreen &&
              (simple ? seen.fontPx >= 22 && seen.arrowPx >= 60 && seen.padFits : seen.ringPx > 0),
            ...seen,
          };
        }
        await page.setViewportSize(PHONE.viewport);
        out[seat] = { expected: line, ok: Object.values(sizes).every((x) => x.ok), ...sizes };
      }
      return out;
    };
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
      const r = await reveal();
      proof.check("server: the reveal names the author (correctChoiceId + `Written by`) and scores the right guess", r.revealData.correctChoiceId === authorTile.id && r.revealData.note === `Written by ${AUTHOR.name}` && (r.revealData.points?.[GUESSER.id] ?? 0) > 0 && !r.revealData.points?.[OTHER.id], r.revealData);
      // textContent, not innerText: the badge is styled uppercase, and this checks the words the TV says.
      const badges = {
        onAuthorTile: await tv.locator(`[data-testid="hotseat-authors"] li[data-choice-id="${authorTile.id}"] [data-testid="hotseat-author"]`).allTextContents(),
        all: await tv.getByTestId("hotseat-author").allTextContents(),
      };
      proof.check(`TV: one \`${AUTHOR_BADGE}\` badge, on the author's tile only`, authorBadgeOk(badges), badges);
      const lines = await revealLines({ [GUESSER.id]: `${points(r.revealData.points[GUESSER.id])} You called it.`, [OTHER.id]: `It was ${AUTHOR.name}!` });
      proof.check("phones (Full + Simple, 390×844 and 360×640): the right guess reads `+N points! You called it.`, the wrong one `It was Mom (Claire)!`, with the cheers and every control on screen, no scroll", Object.values(lines).every((l) => l.ok), lines);
      await shot(tv, "tv-wwt-reveal");
      await shot(phones[GUESSER.id], "phone-wwt-reveal");
      await shot(phones[OTHER.id], "phone-wwt-reveal-simple");
    });

    await proof.step("Act 3 · Survey Says!: hidden counts, phones guess the family's #1, the reveal ranks the board", async () => {
      const sh = await openRound("survey_says");
      const pack = (bank?.surveySays ?? []).find((x) => x.prompt === SURVEY_PROMPT);
      proof.check("server: the imported Survey Says! round is open (index 3)", sh.prompt.title?.includes(SURVEY_PROMPT) || sh.prompt.question?.includes?.(SURVEY_PROMPT) || JSON.stringify(sh.prompt).includes(SURVEY_PROMPT), { roundIndex: sh.roundIndex });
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
      const r = await reveal();
      const rd = r.revealData;
      proof.check("server: #1 is Passport with its bank count, and the total equals the bank's respondents", rd.correctChoiceId === top.id && rd.surveyCounts?.[top.id] === 3 && rd.surveyTotal === pack?.respondents, { surveyCounts: rd.surveyCounts, surveyTotal: rd.surveyTotal, respondents: pack?.respondents });
      proof.check("server: only the #1 guess scores", (rd.points?.[GUESSER.id] ?? 0) > 0 && !rd.points?.[OTHER.id], rd.points);
      const callout = await tv.getByTestId("hotseat-callout").innerText();
      const topRow = await tv.locator('[data-testid="hotseat-feud"][data-revealed="true"] li.is-top').first().innerText();
      proof.check("TV: the callout shouts `3 OF N SAID: PASSPORT!` and the top row is Passport", callout === `3 OF ${pack?.respondents} SAID: PASSPORT!` && /Passport/.test(topRow), { callout, topRow });
      const lines = await revealLines({ [GUESSER.id]: `${points(rd.points[GUESSER.id])} You called it.`, [OTHER.id]: "Survey says: Passport!" });
      proof.check("phones (Full + Simple, 390×844 and 360×640): the #1 guess reads `+N points! You called it.`, the other `Survey says: Passport!`, with the cheers and every control on screen, no scroll", Object.values(lines).every((l) => l.ok), lines);
      await shot(tv, "tv-survey-reveal");
      await shot(phones[OTHER.id], "phone-survey-reveal");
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
        [GUESSER.id]: `${points(rd.points[GUESSER.id])} You called it. A 3-way tie!`,
        [OTHER.id]: `${points(rd.points[OTHER.id])} You called it. A 3-way tie!`,
      });
      proof.check("phones (Full + Simple, 390×844 and 360×640): both read `+N points! You called it. A 3-way tie!`, with the cheers and every control on screen, no scroll", Object.values(lines).every((l) => l.ok), lines);
      await shot(tv, "tv-survey-tie-reveal");
      await shot(phones[GUESSER.id], "phone-survey-tie-reveal");
      await shot(phones[OTHER.id], "phone-survey-tie-reveal-simple");
      for (const p of Object.values(phones)) await p.setViewportSize(PHONE_SIZES[1]);
      await shot(phones[GUESSER.id], "phone-survey-tie-reveal-360x640");
      await shot(phones[OTHER.id], "phone-survey-tie-reveal-simple-360x640");
      for (const p of Object.values(phones)) await p.setViewportSize(PHONE.viewport);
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
