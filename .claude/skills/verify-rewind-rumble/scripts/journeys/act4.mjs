// Journey: Act 4 Shared Orders.
// 1. Fit: `/play` alone, its `/ws/room` mocked by Playwright (no server state read or written). Deals each control
//    kind (lever, button, crank, hold, pump, switches, slider) into a squad of 3 with long names and a running window, in Full and Simple,
//    and runs `act4Fit` at 390×844, 360×640 and 360×560; then shows the sputter and cheer beats.
// 2. Live: the real server with 3, 6 and 12 raw `/ws/room` bots and `/tv` watching. The 3-bot run forces a miss
//    (one member presses after the window) and must see sputter → the same squad retries → success, with no fuel
//    lost, and saves the TV as a frame sequence (`act4-frames/`, ~0.7 s apart). Each run must fill the tank with every seat in a success, squads sized and reshuffled per the
//    server's rules, and a Simple phone's squad on the long window (12 bots).
import fs from "node:fs";
import { Proof, gmUrl, guardGpu, http, launchChromium, sleep, until, watchGpuContext } from "../lib.mjs";
import { ACT4_PHONE_SIZES, act4Fit, botPlayer, measureAct4Screen, newSquadLedger, recordCoop, resetRoom } from "./show.mjs";

export const ME = { id: "grandma-rose", name: "Grandma Rose" };
/** The longest names a squad line has to hold (24 characters is the name cap). */
const MATES = [
  { id: "great-grandma-rosalind", name: "Great-Grandma Rosalind" },
  { id: "uncle-bartholomew", name: "Uncle Bartholomew Jr." },
];
/** Mirrors `CONTROL_KINDS` in crates/server/src/show.rs and apps/web/src/acts/save2026/model.ts. */
export const CONTROL_KINDS = ["lever", "button", "crank", "hold", "pump", "switches", "slider"];
const TV_SIZES = [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
];

/** Mirrors `squad_size` / `squad_count` / `tasks_to_fill` in crates/server/src/show.rs. */
export const squadSize = (n) => Math.min(n, 4);
export const squadCount = (n) => Number(n > 0);
export const tasksToFill = () => 6;

/** The mocked room: this phone in a squad of 3 working `kind`, a mate already in, the window running. */
export function squadRoom({ kind, simple, phase = "open" }, visit) {
  const windowMs = simple ? 3_500 : 2_500;
  const members = [
    { seatId: ME.id, name: ME.name, acted: phase !== "open" },
    { seatId: MATES[0].id, name: MATES[0].name, acted: true },
    { seatId: MATES[1].id, name: MATES[1].name, acted: phase === "success" },
  ];
  const coopState = {
    orders: [{ id: `q${visit}`, control: kind, orderKind: "sequence", holdingLost: false, members: members.map(m => ({...m, control: kind, holder: false})), attempt: 1, phase, windowMs, ...(phase === "open" ? { windowLeftMs: Math.round(windowMs * 0.6) } : {}) }],
    missionVisit: visit,
    fuel: 42,
    fuelTarget: 100,
    tasksDone: 5,
    tasksMissed: 1,
    tasksToFill: 6,
    tank: "filling",
    waitingOn: [{ seatId: ME.id, name: ME.name }],
    power: 42,
    stability: 42,
    switchboardCleared: false,
    switchboardForced: false,
    vaultCharge: 0,
    vaultTarget: 60,
    vaultCharged: false,
    launched: false,
    launchForced: false,
    contributorSeatIds: [],
  };
  const player = (p) => ({ memberId: p.id, name: p.name, isGuest: false, avatar: { bodyColor: "sky", hat: "none" }, connected: true, connectedAt: "2026-12-31T20:00:00Z", tootCooldownUntilMs: 0 });
  return {
    eventTitle: "Rewind Rumble",
    year: 2026,
    phase: "act-4-coop",
    paused: false,
    tvMuted: false,
    qrSnapped: false,
    joinUrl: "http://127.0.0.1/play",
    players: [player(ME), ...MATES.map(player)],
    rosterChoices: [],
    showState: { phase: "act4_save_2026", step: "stage1_switchboard", coopState, version: visit, scores: {} },
  };
}

const PHONE = { hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" };
const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

async function fitPart(proof, browser, s, errors, results) {
  for (const simple of [false, true]) {
    const mode = simple ? "simple" : "full";
    const ctx = await browser.newContext({ ...PHONE, viewport: ACT4_PHONE_SIZES[0] });
    await ctx.addInitScript(
      ([seat, m]) => {
        localStorage.setItem("rr-play-seat", seat);
        localStorage.setItem("rr-play-mode", m);
      },
      [ME.id, mode],
    );
    let rev = 1;
    let visit = 1;
    let current = squadRoom({ kind: "lever", simple }, visit);
    let socket = null;
    const push = () => socket?.send(JSON.stringify({ type: "snapshot", room: current, rev: (rev += 1) }));
    await ctx.route("**/api/room/info", (route) => route.fulfill({ json: current }));
    await ctx.routeWebSocket(/\/ws\/room$/, (ws) => {
      socket = ws;
      ws.onMessage(() => {});
      ws.send(JSON.stringify({ type: "seat-assigned", memberId: ME.id, name: ME.name, isGuest: false }));
      push();
    });
    const page = await ctx.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(`${mode}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${mode} pageerror: ${e.message}`));
    proof.page = page;
    await proof.step(`${mode} phone opens Shared Orders from the mocked room`, async () => {
      await page.goto(gmUrl(s, "/play"));
      await page.getByTestId("save2026-control").waitFor({ timeout: 15_000 });
    });
    for (const kind of CONTROL_KINDS) {
      const label = `${simple ? "Simple" : "Full"} · ${kind}`;
      await proof.step(label, async () => {
        current = squadRoom({ kind, simple }, (visit += 1));
        push();
        await page.locator(`[data-testid="save2026-control"][data-kind="${kind}"][data-live]`).waitFor({ timeout: 10_000 });
        const sizes = {};
        for (const size of ACT4_PHONE_SIZES) {
          await page.setViewportSize(size);
          await page.evaluate(frame);
          const seen = await page.evaluate(measureAct4Screen);
          const fails = act4Fit(seen, { simple, size, kind });
          const key = `${size.width}x${size.height}`;
          sizes[key] = { ok: fails.length === 0, px: seen.control?.px ?? 0, fails };
          if (fails.length) sizes[key].seen = seen;
          await page.screenshot({ path: proof.file(`act4-fit-${mode}-${kind}-${key}.png`) });
        }
        results.push({ mode, kind, sizes });
        proof.check(`#112 ${label}: the one control (≥ ${simple ? 72 : 64}px) and squad line fit with no scroll at ${Object.keys(sizes).join(", ")}`, Object.values(sizes).every((x) => x.ok), sizes);
      });
    }
    await proof.step(`${mode} phone: the miss and the cheer`, async () => {
      await page.setViewportSize(ACT4_PHONE_SIZES[1]);
      const beats = {};
      for (const phase of ["sputter", "success"]) {
        current = squadRoom({ kind: "crank", simple, phase }, (visit += 1));
        push();
        const control = page.locator(`[data-testid="save2026-control"][data-phase="${phase}"]`);
        await control.waitFor({ timeout: 10_000 });
        beats[phase] = { word: (await control.locator(".s26-control-label").innerText()).trim(), live: (await control.getAttribute("data-live")) !== null };
        await page.screenshot({ path: proof.file(`act4-beat-${mode}-${phase}-360x640.png`) });
      }
      proof.check(`#112 ${mode} phone: a sputter says PFFT! and a cheer YES!, the control dead during both`, beats.sputter.word === "PFFT!" && beats.success.word === "YES!" && !beats.sputter.live && !beats.success.live, beats);
    });
    await ctx.close();
  }
}

/** A `/ws/gm` socket for the host commands the live runs need. */
async function gmSocket(s) {
  const ws = new WebSocket(gmUrl(s, "/ws/gm").replace("http:", "ws:"));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("/ws/gm refused"));
  });
  return { send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close() };
}

const showOf = async (s) => (await http(gmUrl(s, "/api/room/info"))).json.showState;
const getSpice = async (s) => (await http(gmUrl(s, "/api/gm/spice"))).json?.spice;
async function setSpice(s, spice) {
  const r = await http(gmUrl(s, "/api/gm/spice"), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ spice }) });
  if (r.status !== 200 || r.json?.spice !== spice) throw new Error(`PUT /api/gm/spice ${spice}: ${r.status}`);
}
const MASH = { type: "show-coop-input", stage: "vault", controlId: "mash", value: true };

/**
 * After TANK FULL: wait for the server's own auto-advance to the vault, mash it to its target from every bot in
 * turn, then wait for the server's own launch (no GM click). Throws when the vault never opens or never launches.
 */
export async function chargeAndLaunch({ show, bots, wait, pause = sleep, timeout = 20_000 }) {
  await wait(async () => (await show()).step === "stage2_vault_launch", { what: "the vault opening after TANK FULL", timeout });
  const vault = (await show()).coopState;
  const mashes = Math.max(0, (vault?.vaultTarget ?? 0) - (vault?.vaultCharge ?? 0));
  for (let k = 0; k < mashes; k++) {
    bots[k % bots.length].send(MASH);
    if (k % 25 === 24) await pause(30);
  }
  const end = await wait(async () => {
    const st = await show();
    return st.step === "launched" && st;
  }, { what: "the rocket launched after the vault charge", timeout });
  return { vault, done: end.coopState, mashes };
}

/** An earned launch: the vault charged to its target, launched by the server, nothing forced by the GM. */
export const launchedOk = (c) =>
  !!c && c.launched === true && c.vaultCharged === true && c.vaultCharge >= c.vaultTarget && !c.launchForced && !c.switchboardForced;

/** Each live run: its bots, its spice (Cozy widens every window) and whether it forces a miss or seats a Simple bot. */
export const LIVE_RUNS = [
  { n: 3, spice: "unhinged", forced: true, simpleBot: -1 },
  { n: 6, spice: "cozy", forced: false, simpleBot: -1 },
  { n: 12, spice: "unhinged", forced: false, simpleBot: 0 },
];

/**
 * Runs `body`, then ALWAYS puts the room back in the lobby and restores the spice it started with, even when the
 * body throws mid-run (GPU lost with Shared Orders open). A failing cleanup never hides the body's own error; after a
 * clean body it fails the run.
 */
export async function withRoomRestored(room, body) {
  const startSpice = await room.getSpice();
  let failed = false;
  try {
    return await body();
  } catch (e) {
    failed = true;
    throw e;
  } finally {
    const cleanup = [];
    for (const step of [() => room.resetRoom(), () => (startSpice ? room.setSpice(startSpice) : null)]) {
      try {
        await step();
      } catch (e) {
        cleanup.push(e);
      }
    }
    if (cleanup.length && failed) console.warn(`act4 cleanup after an aborted run: ${cleanup.map((e) => (e instanceof Error ? e.message : String(e))).join("; ")}`);
    if (cleanup.length && !failed) throw cleanup[0];
  }
}

async function livePart(proof, browser, s, errors, runs) {
  await withRoomRestored({ getSpice: () => getSpice(s), setSpice: (v) => setSpice(s, v), resetRoom: () => resetRoom(s) }, () => liveRuns(proof, browser, s, errors, runs));
}

async function liveRuns(proof, browser, s, errors, runs) {
  for (const { n, spice, forced, simpleBot } of LIVE_RUNS) {
    const run = { n, spice };
    runs.push(run);
    const ctx = await browser.newContext({ viewport: TV_SIZES[0] });
    const tv = await ctx.newPage();
    await watchGpuContext(tv, "/tv");
    tv.on("console", (m) => m.type() === "error" && errors.push(`tv(${n}): ${m.text()}`));
    tv.on("pageerror", (e) => errors.push(`tv(${n}) pageerror: ${e.message}`));
    proof.page = tv;
    const bots = [];
    const gm = await gmSocket(s);
    try {
      await proof.step(`${n} bots: seat, start the show and open Shared Orders`, async () => {
        await resetRoom(s);
        await setSpice(s, spice);
        await tv.goto(gmUrl(s, "/tv"));
        await guardGpu(tv.locator('[data-testid="tv-lobby"][data-scene="ready"]').waitFor({ timeout: 45_000 }));
        const ledger = newSquadLedger();
        run.ledger = ledger;
        let forcedKey = null;
        // The forced miss: the first squad attempt anyone is dealt; its last member presses after the window.
        const delayMs = (move, me) => {
          if (!forced) return 0;
          if (forcedKey === null && move.squad.attempt === 1) forcedKey = move.key;
          if (move.key === forcedKey) return me === move.squad.members.at(-1).seatId ? move.squad.windowMs + 900 : 0;
          // The retry (same squad, attempt 2) waits a beat so the TV's "try again" frame is caught before the cheer.
          const [visit, id] = forcedKey?.split(":") ?? [];
          return move.key === `${visit}:${id}:2` ? 1800 : 0;
        };
        run.forcedKey = () => forcedKey;
        for (let i = 0; i < n; i++) bots.push(await botPlayer(s, i, { type: "join-guest", name: `Cousin ${String.fromCharCode(65 + i)}` }, ledger, { delayMs }));
        await until(() => bots.every((b) => b.stats.me), { what: `${n} bots seated`, timeout: 10_000 });
        if (simpleBot >= 0) bots[simpleBot].send({ type: "show-play-mode", simple: true });
        gm.send({ type: "show-start", expectVersion: (await showOf(s)).version });
        await until(async () => (await showOf(s)).phase !== "lobby", { what: "show started", timeout: 10_000 });
        gm.send({ type: "show-jump-act", phase: "act4_save_2026" });
        await until(async () => (await showOf(s)).phase === "act4_save_2026", { what: "Act 4", timeout: 10_000 });
        gm.send({ type: "show-next", expectVersion: (await showOf(s)).version });
        await until(async () => (await showOf(s)).step === "stage1_switchboard", { what: "Shared Orders open", timeout: 10_000 });
        await tv.getByTestId("save2026-tv-switchboard").waitFor({ timeout: 10_000 });
      });
      await proof.step(`${n} bots: squads fill the tank`, async () => {
        const ledger = run.ledger;
        const t0 = Date.now();
        const fuels = [];
        const shapes = new Set();
        const memberSets = new Set();
        const ids = new Set();
        let maxSquads = 0;
        const seq = [];
        let last = null;
        // The forced-miss run keeps a TV frame every ~0.7 s (a flip-book of the whole fill, sputter and retry included).
        const framesDir = proof.file("act4-frames");
        if (forced) fs.mkdirSync(framesDir, { recursive: true });
        let lastFrame = 0;
        run.frames = 0;
        while (Date.now() - t0 < 90_000) {
          const show = await showOf(s);
          last = show;
          const coop = show.coopState;
          recordCoop(ledger, coop, "poll");
          if (show.step !== "stage1_switchboard" || coop?.tank === "full") break;
          fuels.push(coop.fuel);
          maxSquads = Math.max(maxSquads, coop.orders.length);
          for (const q of coop.orders) {
            shapes.add(q.orderKind === "all_hands" && q.members.length === n ? "all" : q.members.length);
            ids.add(q.id);
            memberSets.add(q.members.map((m) => m.seatId).sort().join("+"));
          }
          // The forced miss on the TV, beat by beat: one in, the sputter, the retry, the cheer.
          const fk = forced ? run.forcedKey() : null;
          if (fk) {
            const [, id] = fk.split(":");
            const q = coop.orders.find((x) => x.id === id);
            const step = !q ? null : q.attempt === 1 && q.phase === "open" && q.members.some((m) => m.acted) ? "1-one-in" : q.attempt === 1 && q.phase === "sputter" ? "2-sputter" : q.attempt === 2 && q.phase === "open" ? "3-retry" : q.attempt === 2 && q.phase === "success" ? "4-cheer" : null;
            if (step && !seq.some((x) => x.step === step)) {
              seq.push({ step, attempt: q.attempt, phase: q.phase, fuel: coop.fuel, missed: coop.tasksMissed, members: q.members.map((m) => `${m.seatId}${m.acted ? "✓" : ""}`) });
              await tv.screenshot({ path: proof.file(`act4-miss-${step}.png`) });
            }
          }
          if (forced && Date.now() - lastFrame >= 700 && run.frames < 80) {
            lastFrame = Date.now();
            await tv.screenshot({ path: `${framesDir}/f${String((run.frames += 1)).padStart(3, "0")}.png` });
          }
          if (!run.shot && coop.orders.length) {
            run.shot = true;
            await tv.screenshot({ path: proof.file(`act4-tv-${n}bots-1280x720.png`) });
            if (n === 12) {
              await tv.setViewportSize(TV_SIZES[1]);
              await tv.evaluate(frame);
              await tv.screenshot({ path: proof.file(`act4-tv-${n}bots-1920x1080.png`) });
              await tv.setViewportSize(TV_SIZES[0]);
            }
          }
          await sleep(100);
        }
        await until(async () => (await showOf(s)).coopState?.tank === "full", { what: "tank full", timeout: 5_000 }).catch(() => null);
        const end = (await showOf(s)).coopState;
        recordCoop(ledger, end, "poll");
        await tv.screenshot({ path: proof.file(`act4-tv-${n}bots-full.png`) });
        const outcomes = [...ledger.outcomes.entries()].map(([key, o]) => ({ key, ...o }));
        const seats = bots.map((b) => b.stats.me);
        const inSuccess = new Set(outcomes.filter((o) => o.phase === "success").flatMap((o) => o.members));
        const trail = ledger.tanks.get(`poll|${end?.missionVisit}`)?.trail ?? [];
        run.summary = { ms: Date.now() - t0, tasksDone: end?.tasksDone, tasksMissed: end?.tasksMissed, tasksToFill: end?.tasksToFill, orders: ids.size, memberSets: memberSets.size, maxSquads, shapes: [...shapes] };
        proof.check(
          `#112 ${n} bots: squads of ${squadSize(n)}, ${squadCount(n)} at once, reshuffled after each task (${ids.size} squads, ${memberSets.size} different line-ups)`,
          maxSquads === squadCount(n) && [...shapes].every((k) => k === squadSize(n) || k === "all") && ids.size > squadCount(n) && memberSets.size >= (n > 4 ? 2 : 1),
          run.summary,
        );
        proof.check(
          `#112 ${n} bots: ${tasksToFill(n)} successes fill the tank (filling → full), every seat in at least one success, nobody left waiting (#95/#98)`,
          end?.tank === "full" && end.fuel === 100 && end.tasksToFill === tasksToFill(n) && end.tasksDone >= tasksToFill(n) && (end.waitingOn ?? []).length === 0 && seats.every((id) => inSuccess.has(id)) && ledger.tankErrors.length === 0 && trail[0] === "filling" && trail.at(-1) === "full",
          { tank: end?.tank, fuel: end?.fuel, tasksDone: end?.tasksDone, tasksToFill: end?.tasksToFill, waitingOn: end?.waitingOn, notInASuccess: seats.filter((id) => !inSuccess.has(id)), trail, tankErrors: ledger.tankErrors.slice(0, 3) },
        );
        const simpleSeat = simpleBot >= 0 ? bots[simpleBot].stats.me : null;
        const fullWindow = spice === "cozy" ? 3_500 : 2_500;
        const wrongWindow = outcomes.filter((o) => o.windowMs !== (simpleSeat && o.members.includes(simpleSeat) ? 3_500 : fullWindow));
        proof.check(
          simpleSeat
            ? `#112 ${n} bots (${spice}): the Simple phone's squads get the 3.5 s window, every other squad ${fullWindow / 1000} s`
            : `#112 ${n} bots (${spice}): every squad of Full phones gets the ${fullWindow / 1000} s window`,
          wrongWindow.length === 0 && (!simpleSeat || outcomes.some((o) => o.members.includes(simpleSeat))),
          { wrongWindow, simpleSquads: simpleSeat ? outcomes.filter((o) => o.members.includes(simpleSeat)).map((o) => o.windowMs) : null },
        );
        proof.check(
          `#112 ${n} bots: fuel never drops (a miss costs nothing), and no bot's press was refused`,
          fuels.every((f, i) => i === 0 || f >= fuels[i - 1]) && bots.every((b) => b.stats.errors.length === 0),
          { errors: bots.flatMap((b) => b.stats.errors).slice(0, 3) },
        );
        if (forced) {
          const fk = run.forcedKey();
          const [visit, id] = (fk ?? "::").split(":");
          const miss = ledger.outcomes.get(fk ?? "");
          const retry = ledger.outcomes.get(`${visit}:${id}:2`);
          run.sequence = seq;
          proof.check(
            "#112 forced miss: a press after the window sputters, then the SAME squad retries (attempt 2, same members) and succeeds, the miss counted and no fuel lost",
            miss?.phase === "sputter" && retry?.phase === "success" && retry.members.join() === miss.members.join() && (end?.tasksMissed ?? 0) >= 1 && seq.map((x) => x.step).join() === "1-one-in,2-sputter,3-retry,4-cheer" && seq[1].fuel === seq[0].fuel,
            { forcedKey: fk, miss, retry, sequence: seq },
          );
        }
      });
      await proof.step(`${n} bots: the vault charges and the rocket launches`, async () => {
        const { vault, done, mashes } = await chargeAndLaunch({ show: () => showOf(s), bots, wait: until });
        await tv.getByTestId("save2026-tv-launched").waitFor({ timeout: 10_000 });
        await tv.screenshot({ path: proof.file(`act4-tv-${n}bots-launched.png`) });
        run.launch = { mashes, vaultTarget: vault?.vaultTarget, vaultCharge: done?.vaultCharge, launchForced: done?.launchForced, switchboardForced: done?.switchboardForced };
        proof.check(
          `#112 ${n} bots: after TANK FULL the vault opens by itself, the bots mash it to ${vault?.vaultTarget} and the server launches with no GM click (nothing forced)`,
          launchedOk(done) && bots.every((b) => b.stats.errors.length === 0),
          { ...run.launch, errors: bots.flatMap((b) => b.stats.errors).slice(0, 3) },
        );
      });
    } finally {
      // Already-closed sockets and a context lost with the GPU must not skip the next run's (or the room's) cleanup.
      for (const close of [...bots.map((b) => () => b.close()), () => gm.close()]) {
        try {
          close();
        } catch {
          /* already closed */
        }
      }
      await ctx.close().catch(() => {});
    }
  }
}

export default async function act4Journey(s) {
  const proof = new Proof(s, "act4");
  const { browser, executablePath } = await launchChromium();
  proof.note(`browser: ${executablePath} ${browser.version()}`);
  const errors = [];
  const fits = [];
  const runs = [];
  try {
    await fitPart(proof, browser, s, errors, fits);
    proof.check(
      "#112 every control kind was measured in Full and Simple at every size",
      fits.length === CONTROL_KINDS.length * 2 && fits.every((r) => Object.keys(r.sizes).length === ACT4_PHONE_SIZES.length),
      { measured: fits.length },
    );
    await livePart(proof, browser, s, errors, runs);
    proof.check("#112 the forced-miss run saved a TV frame sequence", (runs[0]?.frames ?? 0) >= 10, { frames: runs[0]?.frames ?? 0 });
    proof.check("no console errors or page errors", errors.length === 0, errors.slice(0, 5));
  } finally {
    proof.writeJson("act4.json", { fits, runs: runs.map(({ ledger, forcedKey, ...r }) => r) });
    await browser.close();
  }
  return proof.finish({ fits: fits.length, runs: runs.map((r) => r.n) });
}
