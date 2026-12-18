// Journey (DER-84): the host plays too. The laptop's /gm pairs one phone with a single-use code + QR; that 360×640
// phone joins a seat AND drives the whole of Act 1 from its host bar (start, reveal, next, back, timer), answering
// every round itself, while the bar never covers an answer button. The phone's sockets never carry the GM's cues
// (DER-123: /ws/host may carry `show-host-key`, the Feud/Jeopardy judging slice, and /ws/room never does),
// a tunnel-marked request with the phone's valid cookie is refused, and Revoke on /gm ends it. DER-86 (with
// `launch --lan-gm`): a second device reaching /gm over the Wi-Fi address only gets the pair screen until the laptop's
// "Pair another GM device" code pairs it; Revoke sends it back.
import fs from "node:fs";
import { Proof, decodeQrPng, gmUrl, http, launchChromium, sleep, until } from "../lib.mjs";
import { botPlayer, isRep } from "./show.mjs";
import { producerAtVersion, roundChip } from "./feud.mjs";

const LAPTOP = { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 };
/** The brief's smallest phone. */
const PHONE = { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const HOST_SEAT = { id: "grandma-rose", name: "Grandma Rose" };
const BOT_SEATS = ["grandpa-hal", "mom-claire", "cousin-sam"];
/** Answer keys that only the laptop's /gm may ever receive. */
/** The longest label the host bar's pacing button can carry (paceButtons in GmRemote.tsx). */
const LONGEST_PACE_LABEL = "🏁 FINISH ACT 3 NOW →";
const SECRET_KEYS = ["show-host-cues", "feudBoard", "jeopardyBoard", "sentenceBoard", "liveAnswers", "correctChoiceId"];

const roomInfo = async (s) => (await http(gmUrl(s, "/api/room/info"))).json;
const showOf = async (s) => (await roomInfo(s)).showState;

export default async function hostRemote(s) {
  const proof = new Proof(s, "host-remote");
  const { browser, executablePath } = await launchChromium();
  proof.note(`browser: ${executablePath} ${browser.version()}`);
  const consoleLog = [];
  const bots = [];
  const frames = { host: 0, room: 0, leaks: [], sfx: [], roomText: [], hostText: [] };
  /** The pairing code and the phone's cookie stay in this journey: never in the run state, proof.json or a log. */
  const pair = { code: "", cookie: "" };
  try {
    const laptopCtx = await browser.newContext(LAPTOP);
    const gm = await laptopCtx.newPage();
    const phoneCtx = await browser.newContext(PHONE);
    const phone = await phoneCtx.newPage();
    for (const [name, p] of [
      ["gm", gm],
      ["phone", phone],
    ]) {
      p.on("console", (m) => consoleLog.push(`[${name}:${m.type()}] ${m.text()}`));
      p.on("pageerror", (e) => consoleLog.push(`[${name}:pageerror] ${e.message}`));
    }
    // Every frame either of the phone's sockets receives is checked for an answer key.
    phone.on("websocket", (ws) => {
      const kind = ws.url().includes("/ws/host") ? "host" : ws.url().includes("/ws/room") ? "room" : null;
      if (!kind) return;
      ws.on("framereceived", ({ payload }) => {
        frames[kind]++;
        const text = typeof payload === "string" ? payload : payload.toString("utf8");
        for (const k of SECRET_KEYS) if (text.includes(`"${k}"`)) frames.leaks.push({ kind, key: k, frame: text.slice(0, 200) });
        // DER-123: the judging key is for the host socket only; the phone's player socket never gets it.
        if (kind === "room" && text.includes('"type":"show-host-key"')) frames.leaks.push({ kind, key: "show-host-key", frame: text.slice(0, 200) });
        if (kind === "room" && text.includes('"type":"sfx"')) frames.sfx.push(JSON.parse(text).clip);
        frames[`${kind}Text`].push(text);
      });
    });
    const shot = async (page, name) => page.screenshot({ path: proof.file(`${String(++proof.n).padStart(2, "0")}-${name}.png`), fullPage: false });
    const bar = phone.getByTestId("host-bar");
    const paceBtn = phone.getByTestId("host-pace");

    /** Where the show is: a new phase, step, round or reveal. */
    const where = (v) => `${v.phase}|${v.step}|${v.roundIndex}|${v.revealData ? "r" : ""}`;
    /**
     * One tap per action, never a retry. The bar shows its #49 lockout on every gated button
     * (`data-pace-locked`), and only show commands move `version` (player and bot answers don't), so once the
     * button reads unlocked a single tap must land. A tap the bar swallows fails the journey.
     */
    const tapOnce = async (testId, done, what) => tapSelector(`[data-testid="${testId}"]`, done, what);
    const tapSelector = async (selector, done, what) => {
      await until(async () => ((await phone.locator(`${selector}:not([data-pace-locked]):not([disabled])`).count()) === 1 ? true : null), {
        what: `host bar ${what}: button unlocked`,
      });
      await phone.locator(selector).click();
      await until(async () => ((await done(await showOf(s))) ? true : null), { what: `${what} (one tap)`, timeout: 5_000 });
    };
    const pace = async (what) => {
      const before = where(await showOf(s));
      await tapOnce("host-pace", (v) => where(v) !== before, `${what} moves the show`);
    };

    /** 360×640: the bar sits at the bottom, nothing scrolls sideways, and no answer button is under the bar. */
    const fitCheck = async (label) => {
      const answers = phone.getByRole("group", { name: "Your answer" }).getByRole("button");
      const n = await answers.count();
      const covered = [];
      for (let i = 0; i < n; i++) {
        const b = answers.nth(i);
        await b.scrollIntoViewIfNeeded();
        const r = await b.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const barBox = document.querySelector('[data-testid="host-bar"]').getBoundingClientRect();
          const cx = box.left + box.width / 2;
          const cy = box.top + Math.min(box.height / 2, 20);
          const hit = document.elementFromPoint(cx, cy);
          return { top: box.top, bottom: box.bottom, barTop: barBox.top, onTop: !!hit && (hit === el || el.contains(hit)) };
        });
        if (r.bottom > r.barTop + 0.5 || !r.onTop) covered.push({ i, ...r });
      }
      const page = await phone.evaluate(() => {
        const d = document.documentElement;
        const b = document.querySelector('[data-testid="host-bar"]').getBoundingClientRect();
        return { sw: d.scrollWidth, cw: d.clientWidth, barTop: b.top, barH: b.height, vh: window.innerHeight };
      });
      proof.check(`360×640 ${label}: ${n} answer button(s), none under the host bar, no sideways scroll`, n > 0 && covered.length === 0 && page.sw <= page.cw && page.barTop + page.barH <= page.vh + 1, { n, covered, page });
      // The longest pacing label the bar can show must fit the 360px thumb row without clipping. A clone
      // of the pacing button carries it (React's own nodes stay untouched) and is measured in the button's place.
      const longFit = await phone.evaluate((longest) => {
        const btn = document.querySelector('[data-testid="host-pace"]');
        if (!btn) return null;
        const clone = btn.cloneNode(true);
        clone.removeAttribute("data-testid");
        const face = clone.querySelector(".rr-btn__face") ?? clone;
        face.textContent = longest;
        btn.style.display = "none";
        btn.after(clone);
        const fits = [clone, face].every((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1);
        const box = clone.getBoundingClientRect();
        const r = { fits, width: Math.round(box.width), height: Math.round(box.height), right: Math.round(box.right), vw: window.innerWidth, ellipsis: getComputedStyle(clone).textOverflow };
        clone.remove();
        btn.style.display = "";
        return r;
      }, LONGEST_PACE_LABEL);
      proof.check(`360×640 ${label}: the longest pacing label ("${LONGEST_PACE_LABEL}") wraps inside the bar instead of clipping`, !!longFit && longFit.fits && longFit.right <= longFit.vw && longFit.ellipsis !== "ellipsis", longFit);
      return n;
    };

    await proof.step("the Demo Family is seeded", async () => {
      const r = await http(gmUrl(s, "/api/gm/seed-demo?force=true"), { method: "POST" });
      proof.check("POST /api/gm/seed-demo?force=true: 200", r.status === 200, r.status);
    });

    await proof.step("/gm (laptop): PAIR HOST PHONE shows a code and a QR of <wifi>/play#pair=CODE", async () => {
      await gm.goto(gmUrl(s, "/gm"));
      await gm.getByRole("heading", { name: "GM LIVE REMOTE" }).waitFor();
      await gm.getByTestId("gm-host-unpaired").waitFor();
      await gm.getByTestId("gm-host-pair-start").click();
      await gm.getByTestId("gm-host-code").waitFor();
      const code = (await gm.getByTestId("gm-host-code-value").textContent())?.trim() ?? "";
      const png = await gm.getByTestId("gm-host-qr").screenshot();
      fs.writeFileSync(proof.file("gm-host-qr.png"), png);
      const decoded = await decodeQrPng(gm, png);
      proof.check("the code is 8 characters", /^[0-9A-Z]{8}$/.test(code), code);
      proof.check("jsQR reads the /gm QR as …/play#pair=<code> (a fragment: never sent to the server or logged)", !!decoded && decoded.endsWith(`/play#pair=${code}`) && !decoded.includes("?"), decoded);
      pair.code = code;
      // The run's LAN base URL may name the owner's real port; the phone uses this run's port with the same fragment.
      await shot(gm, "gm-host-pair-code");
    });

    await proof.step("phone (360×640) opens /play#pair=CODE: paired, the code leaves the address bar, then it joins a seat", async () => {
      await phone.goto(gmUrl(s, `/play#pair=${pair.code}`));
      await bar.waitFor({ timeout: 10_000 });
      proof.check("the host bar appears under the controller", await bar.isVisible());
      proof.check("the #pair fragment is wiped from the URL", !(await phone.evaluate(() => window.location.href)).includes("pair"), await phone.evaluate(() => window.location.href));
      const cookies = await phoneCtx.cookies();
      const host = cookies.find((c) => c.name === "rr_host");
      proof.check("the token is an HttpOnly, SameSite=Strict cookie (page script can't read it)", !!host && host.httpOnly && host.sameSite === "Strict" && !(await phone.evaluate(() => document.cookie)).includes("rr_host"), host && { httpOnly: host.httpOnly, sameSite: host.sameSite });
      pair.cookie = host ? `rr_host=${host.value}` : "";
      await phone.getByRole("heading", { name: "Tap Your Face to Join!" }).waitFor();
      await phone.getByRole("radiogroup", { name: "Buttons:" }).getByRole("radio", { name: "Simple" }).click();
      await phone.getByRole("radio", { name: new RegExp(HOST_SEAT.name) }).click();
      await phone.getByRole("button", { name: `🚀 DROP IN AS ${HOST_SEAT.name.toUpperCase()}!` }).click();
      await phone.locator('[data-testid="play-controller"]').waitFor();
      await until(async () => (await roomInfo(s)).players.some((p) => p.memberId === HOST_SEAT.id && p.connected), { what: "host phone seat online" });
      proof.check("the host phone holds a player seat too", true);
      await gm.getByTestId("gm-host-paired").waitFor({ timeout: 10_000 });
      const paired = (await gm.getByTestId("gm-host-paired").textContent()) ?? "";
      proof.check("/gm shows who is paired, online", /Paired:/.test(paired) && /online/.test(paired) && !paired.includes(pair.cookie.slice(8, 20)), paired);
      for (const [i, id] of BOT_SEATS.entries()) bots.push(await botPlayer(s, i, { type: "join-seat", memberId: id }));
      await shot(phone, "phone-paired-lobby");
    });

    await proof.step("the code is single use and the cookie is refused through a tunnel", async () => {
      const again = await http(gmUrl(s, "/api/host/pair"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pair.code }) });
      proof.check("re-using the redeemed code: 403", again.status === 403, again.status);
      const me = await http(gmUrl(s, "/api/host/me"), { headers: { cookie: pair.cookie } });
      proof.check("on the Wi-Fi the cookie is the host", me.status === 200 && me.json?.host === true, me.json);
      const tunnel = await http(gmUrl(s, "/api/host/me"), { headers: { cookie: pair.cookie, "cf-connecting-ip": "203.0.113.9", "cf-ray": "8f00-IAD" } });
      proof.check("the same cookie with tunnel headers: 403", tunnel.status === 403, tunnel.status);
      const guest = await http(`http://127.0.0.1:${s.submitPort}/api/host/me`, { headers: { cookie: pair.cookie } });
      proof.check("the guest (tunnel-safe) port has no host routes: 404", guest.status === 404, guest.status);
    });

    await proof.step("Act 1 from the phone: START, every round answered + revealed + advanced, Back once, timer pause", async () => {
      await phone.getByTestId("host-pace").filter({ hasText: "START SHOW" }).waitFor();
      await pace("START SHOW");
      await until(async () => ((await showOf(s)).phase === "act1_receipts" ? true : null), { what: "Act 1 opens" });
      proof.check("START SHOW on the host bar opens Act 1", true);
      // Pace by hand: the laptop turns the post-reveal auto-advance off (DER-180: the host bar has the same switch).
      const autoSwitch = gm.getByTestId("gm-auto-advance");
      await autoSwitch.waitFor();
      if ((await autoSwitch.getAttribute("data-enabled")) !== "false") await autoSwitch.click();
      await until(async () => ((await showOf(s)).autoAdvance === false ? true : null), { what: "auto-advance off" });
      // The rounds the host answered, by index (a Back re-opens one, so a plain count could double up).
      const answeredRounds = new Set();
      let totalRounds = 0;
      let fits = 0;
      let wentBack = false;
      let timerChecked = false;
      for (let guard = 0; guard < 60; guard++) {
        const show = await showOf(s);
        if (show.phase !== "act1_receipts") break;
        const open = !!show.prompt && !show.revealData && show.step !== "intro";
        if ("totalRounds" in show) totalRounds = show.totalRounds;
        if (open && !(show.answeredSeatIds ?? []).includes(HOST_SEAT.id)) {
          await phone.getByRole("group", { name: "Your answer" }).waitFor({ timeout: 8_000 });
          if (fits < 2) {
            fits++;
            await fitCheck(`Act 1 round ${show.roundIndex + 1} (bar folded)`);
          }
          // The timer check is mandatory: the first open round with a countdown runs it (bar open, then folded again).
          if (!timerChecked && show.roundTimer) {
            timerChecked = true;
            await phone.getByTestId("host-bar-toggle").click();
            await phone.getByTestId("host-bar-panel").waitFor();
            await fitCheck(`Act 1 round ${show.roundIndex + 1} (bar open)`);
            await shot(phone, "phone-act1-bar-open");
            await tapOnce("host-timer-pause", (v) => v.roundTimer?.paused === true, "⏸ Pause timer pauses the countdown");
            await tapOnce("host-timer-pause", (v) => v.roundTimer?.paused === false, "▶ Resume timer resumes it");
            proof.check("⏸ Pause timer / ▶ Resume on the host bar drive the round countdown (one tap each)", true);
            await phone.getByTestId("host-bar-toggle").click();
          }
          await phone.getByRole("group", { name: "Your answer" }).getByRole("button").first().click();
          await until(async () => ((await showOf(s)).answeredSeatIds ?? []).includes(HOST_SEAT.id), { what: "the host's own answer lands" });
          answeredRounds.add(show.roundIndex);
          if (answeredRounds.size === 1) await shot(phone, "phone-act1-answered");
          continue;
        }
        if (open && show.roundIndex >= 1 && !wentBack) {
          wentBack = true;
          const at = show.roundIndex;
          await tapOnce("host-back", (v) => v.roundIndex === at - 1, "⏪ Back re-opens the previous round");
          proof.check("⏪ Back on the host bar re-opens the previous round", true, { from: at + 1, to: at });
          continue;
        }
        const label = (await paceBtn.textContent())?.trim() ?? "";
        await pace(label);
      }
      const after = await showOf(s);
      proof.check("the phone advanced Act 1 to its end (now Act 2)", after.phase === "act2_freeze_frame", { phase: after.phase, step: after.step });
      const rounds = [...answeredRounds].sort((a, b) => a - b);
      proof.check("the host answered every Act 1 round on the same phone (distinct rounds)", totalRounds > 1 && rounds.length === totalRounds, { rounds, totalRounds });
      proof.check("Back was exercised", wentBack);
      proof.check("the timer buttons were exercised (a round countdown was open)", timerChecked);
      await shot(phone, "phone-act2-intro");
    });

    await proof.step("fairness: the phone's sockets never carried an answer key", async () => {
      await sleep(500);
      proof.check("frames seen on /ws/host and /ws/room", frames.host > 5 && frames.room > 5, { host: frames.host, room: frames.room });
      proof.check("no show-host-cues / feudBoard / jeopardyBoard / sentenceBoard / liveAnswers / correctChoiceId (and no show-host-key on /ws/room)", frames.leaks.length === 0, frames.leaks.slice(0, 3));
      const notice = await phone.evaluate(() => document.body.innerText.includes("Host eyes only"));
      proof.note(`fairness notice visible on the closed bar: ${notice} (it is shown when the bar is open)`);
    });

    await proof.step("DER-108: from the host bar's Room section the phone snaps the TV QR, plays a sound, adds a guest, kicks them, and rotates the join code", async () => {
      await phone.getByTestId("host-bar-toggle").click();
      await phone.getByTestId("host-bar-panel").waitFor();
      await phone.getByTestId("host-room-toggle").locator("summary").click();
      await phone.getByTestId("host-room").waitFor();
      const layout = await phone.evaluate(() => ({
        sideways: document.documentElement.scrollWidth > window.innerWidth,
        short: [...document.querySelectorAll('[data-testid="host-room"] [data-room]')].map((el) => [el.getAttribute("data-room"), Math.round(el.getBoundingClientRect().height)]).filter(([, h]) => h < 44),
      }));
      proof.check("360×640: the Room section never scrolls sideways and every room button is a 44px+ tap target", !layout.sideways && layout.short.length === 0, layout);
      await shot(phone, "phone-host-room");

      const snapped = (await roomInfo(s)).qrSnapped === true;
      await phone.getByTestId("host-qr-snap").click();
      await until(async () => ((await roomInfo(s)).qrSnapped === !snapped ? true : null), { what: "the TV QR snap from the phone (one tap)", timeout: 5_000 });
      proof.check("📸 Snap QR flat on the phone flips the room's TV QR (server `qrSnapped`)", true, { from: snapped, to: !snapped });

      await phone.locator('[data-room="sfx"][data-sfx="airhorn"]').click();
      await until(async () => (frames.sfx.includes("airhorn") ? true : null), { what: "the airhorn broadcast (one tap)", timeout: 5_000 });
      proof.check("a soundboard pad on the phone broadcasts that clip to the room (the TV plays it)", true, frames.sfx);

      await phone.getByTestId("host-guest-name").fill("Journey Guest");
      await phone.getByTestId("host-add-guest").click();
      const guest = await until(async () => (await roomInfo(s)).players.find((p) => p.name === "Journey Guest" && p.isGuest), { what: "the guest seat (one tap)", timeout: 5_000 });
      proof.check("+ Guest on the phone adds a guest seat", true, { memberId: guest.memberId });

      // Kick is a deliberate two-tap confirm (UX, not a retry): the first tap only arms it.
      const kick = phone.locator(`[data-kick="${guest.memberId}"]`);
      await kick.click();
      await phone.locator(`[data-kick="${guest.memberId}"]`, { hasText: "Sure?" }).waitFor({ timeout: 2_000 });
      proof.check("the first Kick tap only arms it (`Sure?`), and the guest is still seated", (await roomInfo(s)).players.some((p) => p.memberId === guest.memberId));
      await kick.click();
      await until(async () => ((await roomInfo(s)).players.some((p) => p.memberId === guest.memberId) ? null : true), { what: "the guest removed (confirm tap)", timeout: 5_000 });
      proof.check("the confirm tap removes the guest from the live roster", true);

      const codeBefore = (await http(gmUrl(s, "/api/gm/room-code"))).json?.code;
      await phone.getByTestId("host-rotate-code").click();
      await phone.locator('[data-testid="host-rotate-code"][data-armed]').waitFor({ timeout: 2_000 });
      await phone.getByTestId("host-rotate-code").click();
      const codeAfter = await until(async () => {
        const code = (await http(gmUrl(s, "/api/gm/room-code"))).json?.code;
        return code && code !== codeBefore ? code : null;
      }, { what: "a new join code (confirm tap)", timeout: 5_000 });
      proof.check("🔄 New join code (two taps) rotates the server's join code", /^[0-9A-Z]{8}$/.test(codeAfter), { changed: codeAfter !== codeBefore });
      await phone.getByTestId("host-bar-toggle").click();
    });

    await proof.step("DER-123: in an Act 3 Family Feud the host bar lists every answer with its points; one tap flips the answer named; the player socket never saw them", async () => {
      const producer = gm.getByTestId("gm-producer");
      const v0 = (await showOf(s)).version;
      await gm.locator(producerAtVersion(v0)).waitFor({ timeout: 10_000 });
      await producer.getByRole("navigation", { name: "Jump to act" }).getByRole("button", { name: "Act 3", exact: true }).click();
      await until(async () => ((await showOf(s)).phase === "act3_hot_seat" ? true : null), { what: "the laptop's Act 3 jump (one tap)", timeout: 10_000 });
      // The round is found by kind on the laptop's strip (rule D), then opened from the phone's numbered chip.
      const strip = producer.getByTestId("gm-round-jumper");
      await strip.waitFor({ timeout: 10_000 });
      const chips = await strip.locator("button[data-jump-round]").evaluateAll((bs) => bs.map((b) => ({ index: Number(b.dataset.jumpRound), kind: b.dataset.kind, title: (b.title ?? "").trim() })));
      const idx = roundChip(chips, { kind: "family_feud" });
      if (typeof idx === "string") throw new Error(idx);
      await phone.getByTestId("host-bar-toggle").click();
      await phone.getByTestId("host-bar-panel").waitFor();
      const roomMark = frames.roomText.length;
      await tapSelector(`[data-testid="host-round-jumper"] [data-jump-round="${idx}"]`, (v) => v.roundIndex === idx && v.step === "vote" && !!v.feud, `Jump to the Feud board (round ${idx + 1})`);
      const sh = await showOf(s);
      // The phone's list: every tile, each with an answer and points (the host key for this version).
      const list = phone.getByTestId("host-feud-answers");
      await list.waitFor({ timeout: 5_000 });
      // The bots may buzz the Face-Off before the list is read, so the stage and the rows come from one DOM read.
      const { stage, rows } = await phone.getByTestId("host-feud").evaluate((sec) => ({
        stage: sec.dataset.stage,
        rows: [...sec.querySelectorAll('[data-testid="host-feud-answers"] button[data-tile]')].map((b) => ({ tile: Number(b.dataset.tile), label: b.querySelector("span")?.textContent ?? "", points: Number(b.querySelector("em")?.textContent ?? "NaN"), disabled: b.disabled })),
      }));
      proof.check("phone: one row per tile, each with its answer and points (flippable once a team has control, not in the Face-Off)", rows.length === sh.feud.tiles.length && rows.every((r) => r.label && r.label !== "?" && Number.isFinite(r.points) && r.disabled === (stage === "faceoff")), { stage, rows });
      const laptop = await producer.getByTestId("gm-feud").locator('[data-testid="gm-feud-tiles"] [data-tile]').evaluateAll((bs) => bs.map((b) => `${b.querySelector("span")?.textContent}|${b.querySelector("em")?.textContent}`));
      proof.check("phone and laptop show the same board, in the same order", JSON.stringify(rows.map((r) => `${r.label}|${r.points}`)) === JSON.stringify(laptop), { phone: rows.map((r) => r.label), laptop });
      await shot(phone, "phone-feud-answers");
      // A bot that is a Face-Off rep buzzes the moment the board opens, and its buzz gives its team control; the control
      // button of the team already in control is disabled. So the Face-Off is let settle first (the server's result of
      // the bots' one buzz), then the host hands control to the team that does not hold it (one tap), read from the
      // snapshot, then taps the answer a player named: that tile flips on the TV.
      const botRep = BOT_SEATS.some((id) => isRep(sh.feud, id));
      const settled = botRep
        ? await until(async () => { const v = await showOf(s); return v.feud && v.feud.stage !== "faceoff" ? v : null; }, { what: "a bot rep's Face-Off buzz", timeout: 10_000 })
        : await showOf(s);
      proof.check("server: the Face-Off is settled by a bot rep's buzz, or still open with no bot rep", botRep ? settled.feud.stage === "playing" && !!settled.feud.controlTeam : settled.feud.stage === "faceoff", { stage: settled.feud.stage, control: settled.feud.controlTeam ?? null, botRep });
      const team = settled.feud.controlTeam === "gold" ? "coral" : "gold";
      await tapSelector(`[data-testid="host-feud"] [data-feud-action="control-${team}"]`, (v) => v.feud?.stage === "playing" && v.feud.controlTeam === team, `${team} control`);
      const named = rows[1];
      await tapSelector(`[data-testid="host-feud-answers"] [data-tile="${named.tile}"]`, (v) => v.feud?.tiles?.[named.tile]?.revealed === true, `flip "${named.label}"`);
      const flipped = (await showOf(s)).feud.tiles[named.tile];
      proof.check("server: the tapped answer is the tile flipped, with that label and points", flipped.label === named.label && flipped.points === named.points, flipped);
      await phone.locator(`[data-testid="host-feud-answers"] [data-tile="${named.tile}"][data-revealed]`).waitFor({ timeout: 5_000 });
      proof.check("phone: the flipped answer is marked revealed, the rest still tappable", (await phone.locator('[data-testid="host-feud-answers"] button[data-revealed]').count()) === 1);
      await shot(phone, "phone-feud-answers-flipped");
      await sleep(300);
      const hidden = rows.filter((r) => r.tile !== named.tile).map((r) => r.label);
      const leaked = frames.roomText.slice(roomMark).filter((t) => hidden.some((l) => t.includes(JSON.stringify(l)) || t.includes('"show-host-key"')));
      proof.check("the phone's player socket (/ws/room) never carried an unflipped answer or a host key", leaked.length === 0, leaked.slice(0, 2).map((t) => t.slice(0, 200)));
      proof.check("control: the host socket (/ws/host) did carry the host key", frames.hostText.some((t) => t.includes('"type":"show-host-key"') && hidden.every((l) => frames.hostText.some((h) => h.includes(JSON.stringify(l))))));
      await phone.getByTestId("host-bar-toggle").click();
    });

    await proof.step("Revoke on /gm closes the phone's host bar and kills its token", async () => {
      await gm.getByTestId("gm-host-revoke").click();
      await phone.getByTestId("host-revoked").waitFor({ timeout: 8_000 });
      proof.check("the phone says it is no longer the host; the bar is gone", (await bar.count()) === 0);
      const me = await http(gmUrl(s, "/api/host/me"), { headers: { cookie: pair.cookie } });
      proof.check("the revoked cookie is refused", me.json?.host === false, me.json);
      await gm.getByTestId("gm-host-unpaired").waitFor();
      proof.check("/gm shows no phone paired", true);
      proof.check("the phone still plays (its seat is untouched)", (await roomInfo(s)).players.some((p) => p.memberId === HOST_SEAT.id && p.connected));
      await shot(phone, "phone-revoked");
    });

    await proof.step("DER-86: a second Wi-Fi device gets only the pair screen, pairs from the laptop's code, then Revoke ends it", async () => {
      if (!s.lanHost) {
        proof.note("skipped: launch with --lan-gm so a browser can reach /gm from this machine's Wi-Fi address (a non-loopback peer)");
        return;
      }
      const lan = (p) => `http://${s.lanHost}:${s.gmPort}${p}`;
      const tabletCtx = await browser.newContext(LAPTOP);
      const tablet = await tabletCtx.newPage();
      tablet.on("console", (m) => consoleLog.push(`[tablet:${m.type()}] ${m.text()}`));
      tablet.on("pageerror", (e) => consoleLog.push(`[tablet:pageerror] ${e.message}`));
      const tabletGmFrames = [];
      tablet.on("websocket", (ws) => {
        if (ws.url().includes("/ws/gm")) ws.on("framereceived", ({ payload }) => tabletGmFrames.push(String(payload).slice(0, 80)));
      });

      const first = await tablet.goto(lan("/gm"));
      await tablet.getByTestId("gm-device-pair-page").waitFor();
      const body = await tablet.evaluate(() => document.body.innerText);
      proof.check("unpaired Wi-Fi /gm: 403 pair screen, no GM remote, no SPA", first.status() === 403 && (await tablet.getByRole("heading", { name: "GM LIVE REMOTE" }).count()) === 0 && /Pair this device/i.test(body), { status: first.status() });
      const api = await http(lan("/api/gm/overview"));
      const studio = await http(lan("/gm/studio"));
      proof.check("unpaired Wi-Fi: /api/gm/overview 403, /gm/studio is the pair screen", api.status === 403 && studio.status === 403 && studio.text.includes("gm-device-pair-page") && !studio.text.includes('id="root"'), { api: api.status, studio: studio.status });
      const ownPlay = await http(lan("/play"));
      proof.check("the same device still opens /play (players need no pairing)", ownPlay.status === 200 && ownPlay.text.includes('id="root"'), ownPlay.status);
      await shot(tablet, "tablet-unpaired");

      await gm.getByTestId("gm-device-pair-start").click();
      await gm.getByTestId("gm-device-code-box").waitFor();
      const code = (await gm.getByTestId("gm-device-code-value").textContent())?.trim() ?? "";
      const png = await gm.getByTestId("gm-device-qr").screenshot();
      const decoded = await decodeQrPng(gm, png);
      proof.check("/gm (laptop) shows an 8-character GM device code and a QR of …/gm#pair=<code>", /^[0-9A-Z]{8}$/.test(code) && !!decoded && decoded.endsWith(`/gm#pair=${code}`), decoded);
      await shot(gm, "gm-device-code");

      await tablet.getByTestId("gm-device-code").fill(code);
      await tablet.getByTestId("gm-device-pair").click();
      await tablet.getByRole("heading", { name: "GM LIVE REMOTE" }).waitFor({ timeout: 10_000 });
      const gmCookie = (await tabletCtx.cookies()).find((c) => c.name === "rr_gm");
      proof.check("paired: the tablet runs /gm; rr_gm is HttpOnly + SameSite=Strict", !!gmCookie && gmCookie.httpOnly && gmCookie.sameSite === "Strict" && !(await tablet.evaluate(() => document.cookie)).includes("rr_gm"));
      await tablet.getByTestId("gm-devices-laptop-only").waitFor();
      proof.check("on the tablet, pairing/revoking GM devices is laptop-only", true);
      const reuse = await http(lan("/api/gm-device/pair"), { method: "POST", headers: { "content-type": "application/json", origin: `http://${s.lanHost}:${s.gmPort}` }, body: JSON.stringify({ code }) });
      proof.check("the redeemed code is single use: 403", reuse.status === 403, reuse.status);
      const cookie = `rr_gm=${gmCookie?.value ?? ""}`;
      const tunnel = await http(lan("/api/gm/overview"), { headers: { cookie, "cf-connecting-ip": "203.0.113.9", "cf-ray": "8f00-IAD" } });
      proof.check("the valid GM cookie with tunnel headers: 403", tunnel.status === 403, tunnel.status);
      const hostOnly = await http(lan("/api/gm/overview"), { headers: { cookie: pair.cookie } });
      proof.check("the (revoked) host-bar cookie never opened GM routes: 403", hostOnly.status === 403, hostOnly.status);
      await until(async () => (tabletGmFrames.length > 0 ? true : null), { what: "the tablet's /ws/gm receives frames" });
      await gm.getByTestId("gm-device-row").waitFor();
      proof.check("the laptop lists the paired tablet", (await gm.getByTestId("gm-device-row").count()) === 1, await gm.getByTestId("gm-devices-list").textContent());
      await shot(tablet, "tablet-paired-gm");

      await gm.getByTestId("gm-device-revoke").click();
      await gm.getByTestId("gm-devices-none").waitFor({ timeout: 8_000 });
      const after = await http(lan("/api/gm/overview"), { headers: { cookie } });
      proof.check("Revoke: the tablet's cookie is refused (403) and the laptop lists no device", after.status === 403, after.status);
      // No manual reload; the open GM tab leaves for the pair page by itself.
      await tablet.getByTestId("gm-device-pair-page").waitFor({ timeout: 10_000 });
      proof.check("the revoked tablet's open /gm tab goes back to the pair screen by itself (no reload)", true);
      await shot(tablet, "tablet-revoked");
      await tabletCtx.close();
    });
  } finally {
    for (const b of bots) b.close();
    fs.writeFileSync(proof.file("browser-console.log"), consoleLog.join("\n") + "\n");
    await browser.close().catch(() => {});
  }

  return proof.finish({ frames: { host: frames.host, room: frames.room, leaks: frames.leaks.length } });
}
