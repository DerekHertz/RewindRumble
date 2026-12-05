// Journey: #110 — Act 4's Mission Control phone screen fits (`act4Fit`) with EVERY gadget kind in every card slot, in
// Full and Simple Mode, at every ACT4_PHONE_SIZES size. The server deals kinds from a random nonce, so the show
// journey only measures whatever one run happened to deal (a Simple phone dealt no dial hid a 65px knob in #98's
// gate). Here the real built /play page gets its room frames from a mocked /ws/room instead, one forced deal at a
// time, so the coverage never depends on luck. No server state is touched; the run's server only serves the SPA.
import { Proof, gmUrl, launchChromium } from "../lib.mjs";
import { ACT4_PHONE_SIZES, ACT4_TOY_SELECTOR, act4Fit, measureAct4Screen } from "./show.mjs";
import { withWebModules } from "./stage-geometry.mjs";

/**
 * The phone's seat and the seat its orders go to and come from: the show journey's Demo Family seats
 * (content/demo/family.json), so this measures the same content the live run does, with every kind.
 */
export const FIT_SEAT = { id: "grandma-rose", name: "Grandma Rose" };
const OTHER = { id: "grandpa-hal", name: "Grandpa Hal" };
/**
 * The longest gadget names the Cozy bank makes (crates/server/src/show.rs COZY_ADJ + COZY_NOUN; Load Demo Family
 * picks Cozy). A name that wraps costs its card a row, so the longest ones leave the toy the least room.
 */
const LABELS = ["Grandma's Thingamajig", "Sparkly Doohickey", "Snuggly Thingamajig", "Squishy Doohickey"];
/** The server deals 3 or 4 gadgets per phone (`gadgets_per_seat` in crates/server/src/show.rs). */
export const FULL_COUNTS = [3, 4];
/** The server targets at most 2 of a phone's gadgets at once (`wantedGadgetIds`). */
const MAX_WANTED = 2;

/**
 * Every deal to measure: each kind fills every card of a Full phone dealt 3 or 4 gadgets and of a Simple phone
 * showing 1 to `simpleMax` (model.ts SIMPLE_GADGETS), so each kind sits in every slot (the spanning third card too).
 */
export function act4FitLayouts(kinds, simpleMax) {
  const out = [];
  for (const kind of kinds) {
    for (const count of FULL_COUNTS) out.push({ simple: false, kind, count });
    for (let count = 1; count <= simpleMax; count += 1) out.push({ simple: true, kind, count });
  }
  return out;
}

/**
 * The room the mocked server sends for one deal, as the real one would during Mission Control: the phone holds a
 * long order for someone else's gadget, its first gadgets are wanted (the NEEDED! tag), the rocket still needs it
 * (the nudge line), so the gadgets get the least room they ever get. `visit` remounts the gadgets for each deal.
 */
export function act4FitRoom({ kind, count }, visit) {
  const gadgets = LABELS.slice(0, count).map((label, i) => ({
    id: `g${i + 1}`,
    seatId: FIT_SEAT.id,
    kind,
    label,
    ...(kind === "dial" ? { dialValue: 5, dialAck: 0 } : {}),
    ...(kind === "wire" ? { wireColors: ["red", "blue", "yellow", "green"] } : {}),
  }));
  const wanted = gadgets.slice(0, MAX_WANTED).map((g, i) => ({ id: `o-mine-${i}`, gadgetId: g.id, ownerSeatId: FIT_SEAT.id, shownToSeatId: OTHER.id, totalMs: 12_000, remainingMs: 9_000 }));
  const held = {
    id: "o-held",
    gadgetId: "g-other",
    ownerSeatId: OTHER.id,
    shownToSeatId: FIT_SEAT.id,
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
    waitingOn: [{ seatId: FIT_SEAT.id, name: FIT_SEAT.name, needsShout: true, needsWork: true }],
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
    players: [player(FIT_SEAT), player(OTHER)],
    rosterChoices: [],
    showState: { phase: "act4_save_2026", step: "stage1_switchboard", coopState, version: visit, scores: {} },
  };
}

/** Loads the app's own list of gadget kinds and Simple Mode's gadget cap (model.ts). */
export async function loadAct4Model() {
  return withWebModules(async (load) => {
    const { GADGET_KINDS, SIMPLE_GADGETS } = await load("/src/acts/save2026/model.ts");
    if (!Array.isArray(GADGET_KINDS) || !Number.isInteger(SIMPLE_GADGETS)) throw new Error("act4-fit: model.ts no longer exports GADGET_KINDS / SIMPLE_GADGETS");
    return { kinds: GADGET_KINDS, simpleMax: SIMPLE_GADGETS };
  });
}

const PHONE = { hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" };

export default async function act4FitJourney(s) {
  const proof = new Proof(s, "act4-fit");
  const { kinds, simpleMax } = await loadAct4Model();
  proof.check("#110 every gadget kind the app knows has a toy to measure", kinds.length > 0 && kinds.every((k) => ACT4_TOY_SELECTOR[k]), { kinds, toys: Object.keys(ACT4_TOY_SELECTOR) });
  const layouts = act4FitLayouts(kinds, simpleMax);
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
        [FIT_SEAT.id, mode],
      );
      let rev = 1;
      let current = act4FitRoom(layouts.find((l) => l.simple === simple), 1);
      let socket = null;
      const push = () => socket?.send(JSON.stringify({ type: "snapshot", room: current, rev: (rev += 1) }));
      await ctx.route("**/api/room/info", (route) => route.fulfill({ json: current }));
      await ctx.routeWebSocket(/\/ws\/room$/, (ws) => {
        socket = ws;
        ws.onMessage(() => {});
        ws.send(JSON.stringify({ type: "seat-assigned", memberId: FIT_SEAT.id, name: FIT_SEAT.name, isGuest: false }));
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
      for (const layout of layouts.filter((l) => l.simple === simple)) {
        const label = `${simple ? "Simple" : "Full"} · ${layout.kind} ×${layout.count}`;
        await proof.step(label, async () => {
          current = act4FitRoom(layout, (visit += 1));
          push();
          await page.waitForFunction(
            ([kind, count]) => {
              const els = [...document.querySelectorAll('[data-testid^="save2026-gadget-"]')];
              return els.length === count && els.every((el) => el.dataset.kind === kind);
            },
            [layout.kind, layout.count],
            { timeout: 10_000 },
          );
          const sizes = {};
          for (const size of ACT4_PHONE_SIZES) {
            await page.setViewportSize(size);
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            const seen = await page.evaluate(measureAct4Screen, ACT4_TOY_SELECTOR);
            const fails = act4Fit(seen, { simple, size, minGadgets: layout.count });
            if (seen.gadgets.some((g) => g.kind !== layout.kind)) fails.push(`dealt ${layout.kind} but measured ${seen.gadgets.map((g) => g.kind).join(",")}`);
            const key = `${size.width}x${size.height}`;
            sizes[key] = { ok: fails.length === 0, toys: seen.gadgets.map((g) => g.toyPx), taps: Math.min(...seen.gadgets.flatMap((g) => g.taps), Infinity), fails };
            if (size.height === 560 && layout.count === (simple ? simpleMax : FULL_COUNTS[0])) await page.screenshot({ path: proof.file(`act4-fit-${mode}-${layout.kind}-${key}.png`) });
          }
          results.push({ mode, kind: layout.kind, count: layout.count, sizes });
          proof.check(`#110 ${label}: fits at ${Object.keys(sizes).join(", ")}`, Object.values(sizes).every((x) => x.ok), sizes);
        });
      }
      await page.setViewportSize(ACT4_PHONE_SIZES[0]);
      await ctx.close();
    }
    proof.check(
      "#110 every kind was measured in every slot of both modes at every size",
      kinds.every((k) => results.filter((r) => r.kind === k).length === FULL_COUNTS.length + simpleMax) && results.every((r) => Object.keys(r.sizes).length === ACT4_PHONE_SIZES.length),
      { layouts: results.length },
    );
    proof.check("no console errors or page errors", errors.length === 0, errors.slice(0, 5));
  } finally {
    proof.writeJson("act4-fit.json", results);
    await browser.close();
  }
  return proof.finish({ layouts: results.length });
}
