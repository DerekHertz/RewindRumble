import { Proof, gmUrl, launchChromium } from "../lib.mjs";
import { ACT4_PHONE_SIZES, act4Fit, measureAct4Screen } from "./show.mjs";

export const DIAL_SEAT = { id: "grandma-rose", name: "Grandma Rose" };
const OTHER = { id: "grandpa-hal", name: "Grandpa Hal" };
const LABELS = ["Grandma's Thingamajig", "Sparkly Doohickey", "Snuggly Thingamajig", "Squishy Doohickey"];

const OTHER_KINDS = ["big_button", "crank", "lever", "squeeze", "wire"];

export const DIAL_LAYOUTS = [
  { simple: false, kinds: ["dial", "dial", "dial"] },
  { simple: false, kinds: ["dial", "dial", "dial", "dial"] },
  { simple: true, kinds: ["dial"] },
  { simple: true, kinds: ["dial", "dial"] },
  ...OTHER_KINDS.flatMap((k) => [
    { simple: true, kinds: ["dial", k] },
    { simple: true, kinds: [k, "dial"] },
  ]),
];

export function dialRoom({ kinds }, visit) {
  const gadgets = kinds.map((kind, i) => ({
    id: `g${i + 1}`,
    seatId: DIAL_SEAT.id,
    kind,
    label: LABELS[i],
    ...(kind === "dial" ? { dialValue: 5, dialAck: 0 } : {}),
    ...(kind === "wire" ? { wireColors: ["red", "blue", "yellow", "green"] } : {}),
  }));
  const wanted = gadgets.slice(0, 2).map((g, i) => ({ id: `o-mine-${i}`, gadgetId: g.id, ownerSeatId: DIAL_SEAT.id, shownToSeatId: OTHER.id, totalMs: 12_000, remainingMs: 9_000 }));
  const held = {
    id: "o-held",
    gadgetId: "g-other",
    ownerSeatId: OTHER.id,
    shownToSeatId: DIAL_SEAT.id,
    text: `${OTHER.name}: PLUG THE GRANDMA'S THINGAMAJIG INTO YELLOW!`,
    want: { kind: "wire", color: "yellow" },
    totalMs: 12_000,
    remainingMs: 9_000,
  };
  const coopState = {
    gadgets,
    orders: [held, ...wanted],
    missionVisit: visit,
    fuel: 42,
    fuelTarget: 100,
    ordersDone: 5,
    ordersMissed: 1,
    ordersToFill: 12,
    tank: "filling",
    recentOrders: [],
    waitingOn: [{ seatId: DIAL_SEAT.id, name: DIAL_SEAT.name, needsShout: true, needsWork: true }],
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
    players: [player(DIAL_SEAT), player(OTHER)],
    rosterChoices: [],
    showState: { phase: "act4_save_2026", step: "stage1_switchboard", coopState, version: visit, scores: {} },
  };
}

const PHONE = { hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" };

export default async function act4DialJourney(s) {
  const proof = new Proof(s, "act4-dial");
  const { browser, executablePath } = await launchChromium();
  proof.note(`browser: ${executablePath} ${browser.version()}`);
  const errors = [];
  const results = [];
  try {
    for (const simple of [false, true]) {
      const mode = simple ? "simple" : "full";
      const ctx = await browser.newContext({ ...PHONE, viewport: ACT4_PHONE_SIZES[0] });
      await ctx.addInitScript(
        ([seat, m]) => {
          localStorage.setItem("rr-play-seat", seat);
          localStorage.setItem("rr-play-mode", m);
        },
        [DIAL_SEAT.id, mode],
      );
      let rev = 1;
      let current = dialRoom(DIAL_LAYOUTS.find((l) => l.simple === simple), 1);
      let socket = null;
      const push = () => socket?.send(JSON.stringify({ type: "snapshot", room: current, rev: (rev += 1) }));
      await ctx.route("**/api/room/info", (route) => route.fulfill({ json: current }));
      await ctx.routeWebSocket(/\/ws\/room$/, (ws) => {
        socket = ws;
        ws.onMessage(() => {});
        ws.send(JSON.stringify({ type: "seat-assigned", memberId: DIAL_SEAT.id, name: DIAL_SEAT.name, isGuest: false }));
        push();
      });
      const page = await ctx.newPage();
      page.on("console", (m) => m.type() === "error" && errors.push(`${mode}: ${m.text()}`));
      page.on("pageerror", (e) => errors.push(`${mode} pageerror: ${e.message}`));
      proof.page = page;
      await proof.step(`${mode} phone opens Mission Control from the mocked room`, async () => {
        await page.goto(gmUrl(s, "/play"));
        await page.locator('[data-testid^="save2026-gadget-"]').first().waitFor({ timeout: 15_000 });
      });
      let visit = 1;
      for (const layout of DIAL_LAYOUTS.filter((l) => l.simple === simple)) {
        const label = `${simple ? "Simple" : "Full"} · ${layout.kinds.join(" + ")}`;
        await proof.step(label, async () => {
          current = dialRoom(layout, (visit += 1));
          push();
          await page.waitForFunction(
            (kinds) => {
              const els = [...document.querySelectorAll('[data-testid^="save2026-gadget-"]')];
              return els.length === kinds.length && els.every((el, i) => el.dataset.kind === kinds[i]);
            },
            layout.kinds,
            { timeout: 10_000 },
          );
          const sizes = {};
          for (const size of ACT4_PHONE_SIZES) {
            await page.setViewportSize(size);
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            const seen = await page.evaluate(measureAct4Screen);
            const fails = act4Fit(seen, { simple, size, minGadgets: layout.kinds.length });
            const dials = seen.gadgets.filter((g) => g.kind === "dial");
            if (seen.gadgets.map((g) => g.kind).join() !== layout.kinds.join()) fails.push(`dealt ${layout.kinds.join(",")} but measured ${seen.gadgets.map((g) => g.kind).join(",")}`);
            if (dials.some((g) => (g.taps ?? []).length !== 2)) fails.push(`a dial is missing a − or + step: ${dials.map((g) => g.taps.length).join(",")}`);
            const key = `${size.width}x${size.height}`;
            sizes[key] = { ok: fails.length === 0, knobs: dials.map((g) => g.toyPx), steps: dials.flatMap((g) => g.taps), toys: seen.gadgets.map((g) => `${g.kind}:${g.toyPx}`), fails };
            await page.screenshot({ path: proof.file(`act4-dial-${mode}-${layout.kinds.join("-")}-${key}.png`) });
          }
          results.push({ mode, kinds: layout.kinds, sizes });
          proof.check(`#110 ${label}: knob and steps keep their floors at ${Object.keys(sizes).join(", ")}`, Object.values(sizes).every((x) => x.ok), sizes);
        });
      }
      await ctx.close();
    }
    proof.check("#110 every dial layout was measured at every size", results.length === DIAL_LAYOUTS.length && results.every((r) => Object.keys(r.sizes).length === ACT4_PHONE_SIZES.length), { layouts: results.length });
    proof.check("no console errors or page errors", errors.length === 0, errors.slice(0, 5));
  } finally {
    proof.writeJson("act4-dial.json", results);
    await browser.close();
  }
  return proof.finish({ layouts: results.length });
}
