// The set geometry the show journey steers by and judges landings against, read from the sets' own exports
// (components/lobby/layout.ts ACT_LEDGE, kit3d/sets/defs.ts SHUTTER, kit3d/sets/rocket.ts ROCKET, and the D-29
// Hot Seat answer pads: kit3d/sets/pads.ts markerPlan, cue.ts stageCueFor, choreo.ts landingSpots), so moving a
// set or its pads moves the journey's targets with it instead of leaving them on stale literals (PR #79, #56).
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../lib.mjs";

/**
 * Loads the exported set positions from the web app's TypeScript sources through Vite's SSR loader (the same
 * module graph `vite build` bundles for `/tv`). `webRoot` defaults to this checkout's `apps/web`.
 */
export async function loadStageGeometry(webRoot = path.join(REPO, "apps", "web")) {
  const req = createRequire(path.join(webRoot, "package.json"));
  const vite = await import(pathToFileURL(req.resolve("vite")).href);
  const server = await vite.createServer({
    root: webRoot,
    configFile: false,
    logLevel: "error",
    appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { ACT_LEDGE, CHIBI_RADIUS } = await server.ssrLoadModule("/src/components/lobby/layout.ts");
    const { footprintRadius } = await server.ssrLoadModule("/src/kit3d/props.ts");
    const { SHUTTER, SET_DEFS } = await server.ssrLoadModule("/src/kit3d/sets/defs.ts");
    const { ROCKET, FIN_Z0, FIN_Z1 } = await server.ssrLoadModule("/src/kit3d/sets/rocket.ts");
    const { markerPlan } = await server.ssrLoadModule("/src/kit3d/sets/pads.ts");
    const { stageCueFor } = await server.ssrLoadModule("/src/kit3d/sets/cue.ts");
    const { landingSpots } = await server.ssrLoadModule("/src/kit3d/sets/choreo.ts");
    const { deckLayout } = await server.ssrLoadModule("/src/kit3d/Island.tsx");
    const textSpot = SET_DEFS?.act3_hot_seat?.textSpot;
    const exports = { ACT_LEDGE, CHIBI_RADIUS, footprintRadius, SHUTTER, ROCKET, FIN_Z0, FIN_Z1, markerPlan, stageCueFor, landingSpots, deckLayout, "SET_DEFS.act3_hot_seat.textSpot": textSpot };
    for (const [name, v] of Object.entries(exports)) {
      if (v === undefined) throw new Error(`stage geometry: ${name} is no longer exported where the show journey reads it (layout.ts / defs.ts / rocket.ts / pads.ts / cue.ts / choreo.ts / Island.tsx)`);
    }
    return {
      ...actTargets({ ledge: ACT_LEDGE, shutter: SHUTTER, rocket: ROCKET, finZ0: FIN_Z0, finZ1: FIN_Z1 }),
      hotSeat: hotSeatTargets({ markerPlan, stageCueFor, landingSpots, textSpot, deckLayout }),
      // #121: walkers judge a run-up lane by each body's real footprint (a chibi's capsule, each toy's collider).
      chibiR: CHIBI_RADIUS,
      toyRadii: (setId) => (SET_DEFS[setId]?.toys?.props ?? []).map((p) => footprintRadius(p.collider)),
    };
  } finally {
    await server.close();
  }
}

/** Grounded and at rest vertically, as `AutoRun` judges arrival: gap under the feet <= 0.12 and |vy| <= 0.8. */
const settled = (ws) => Number.isFinite(ws?.air) && ws.air <= 0.12 && Number.isFinite(ws?.vy) && Math.abs(ws.vy) <= 0.8;

/**
 * The journey's targets and predicates for one set layout: the near fin (rider boarding), the foreground cloud
 * (rider landing) and the Finale shutter pad (steering target). Pure, so a moved set can be checked without a
 * browser. `where` names the source of each piece for failure messages.
 */
export function actTargets({ ledge, shutter, rocket, finZ0, finZ1 }) {
  const fin = { x: rocket.x, z0: finZ0, z1: finZ1, top: rocket.finTop, halfX: rocket.finHalfX };
  const cloud = { x: ledge.x, z: ledge.z, top: ledge.top, hx: ledge.hx, hz: ledge.hz };
  const pad = { x: shutter.x, z: shutter.z, r: shutter.r, top: shutter.top };
  const overCloud = (p) => !!p && Math.abs(p[0] - cloud.x) < cloud.hx + 0.3 && Math.abs(p[2] - cloud.z) < cloud.hz + 0.3;
  return {
    fin,
    cloud,
    shutter: pad,
    // Standing on the fin: feet over it and under finTop + 0.6 (TV ridingRocket), and settled there (`ws` is the TV's
    // `air` and `vy` for that chibi, the AutoRun arrival bound), so a rider in mid-hop over the fin never counts.
    onFin: (p, ws) =>
      !!p &&
      Math.abs(p[0] - fin.x) < fin.halfX + 0.3 &&
      p[2] > fin.z0 - 0.1 &&
      p[2] < fin.z1 + 0.15 &&
      p[1] > fin.top - 0.25 &&
      p[1] < fin.top + 0.6 &&
      settled(ws),
    overCloud,
    onCloud: (p) => overCloud(p) && Math.abs(p[1] - cloud.top) < 0.5,
    where: `foreground cloud (components/lobby/layout.ts ACT_LEDGE) at x=${round(cloud.x)} z=${round(cloud.z)} top=${round(cloud.top)}, shutter pad (kit3d/sets/defs.ts SHUTTER) at x=${round(pad.x)} z=${round(pad.z)}`,
  };
}

const round = (n) => +Number(n).toFixed(2);

/**
 * D-26 / D-29 Hot Seat: `hotSeat(show, choiceId, scale)` gives the tapped choice's pad on the TV's own floor plan for
 * that show snapshot and deck tier (`stageCueFor` markers → `markerPlan` with the set's write-in spot on
 * `deckLayout(scale)`, the TV's `__rrLobby.deck.scale`: #96 rugs grow with the deck), and `isLandingSpot(xz)`,
 * true only for a spot the director can hand that choice's live pick (choreo.ts `landingSpots`, the very list
 * `assignLiveSpots` tries): one of the pad's slots, a ring / spill spot around its own pad, or an overflow spot
 * off every other choice's pad.
 */
export function hotSeatTargets({ markerPlan, stageCueFor, landingSpots, textSpot, deckLayout }) {
  return (show, choiceId, scale = 1) => {
    const cue = stageCueFor(show);
    const plan = markerPlan(cue.markers, textSpot, deckLayout(scale));
    const key = `choice:${choiceId}`;
    const center = plan.centers[key];
    if (!center) throw new Error(`stage geometry: no Hot Seat pad for choice "${choiceId}" (markers: ${cue.markers.map((m) => m.key).join(", ") || "none"})`);
    const slots = plan.slots[key] ?? [];
    const spots = landingSpots(center, slots, plan.pads, key);
    const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
    return {
      key,
      center,
      slots,
      pad: plan.pads[key] ?? null,
      centers: plan.centers,
      isLandingSpot: (xz) => !!xz && spots.some((s) => same(s, xz)),
    };
  };
}
