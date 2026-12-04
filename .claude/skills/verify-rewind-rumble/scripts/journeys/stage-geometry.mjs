// The Act 4 / Finale set geometry the show journey steers by and judges landings against, read from the sets'
// own exports (components/lobby/layout.ts ACT_LEDGE, kit3d/sets/defs.ts SHUTTER, kit3d/sets/rocket.ts ROCKET),
// so moving a set moves the journey's targets with it instead of leaving them on stale literals (PR #79 review).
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
    const { ACT_LEDGE } = await server.ssrLoadModule("/src/components/lobby/layout.ts");
    const { SHUTTER } = await server.ssrLoadModule("/src/kit3d/sets/defs.ts");
    const { ROCKET, FIN_Z0, FIN_Z1 } = await server.ssrLoadModule("/src/kit3d/sets/rocket.ts");
    for (const [name, v] of Object.entries({ ACT_LEDGE, SHUTTER, ROCKET, FIN_Z0, FIN_Z1 })) {
      if (v === undefined) throw new Error(`stage geometry: ${name} is no longer exported where the show journey reads it (layout.ts / defs.ts / rocket.ts)`);
    }
    return actTargets({ ledge: ACT_LEDGE, shutter: SHUTTER, rocket: ROCKET, finZ0: FIN_Z0, finZ1: FIN_Z1 });
  } finally {
    await server.close();
  }
}

/**
 * The journey's targets and predicates for one set layout: the near fin (rider boarding), the foreground cloud
 * (rider landing) and the Finale shutter pad (steering target). Pure, so a moved set can be checked without a
 * browser. `where` names the source of each piece for failure messages.
 */
export function actTargets({ ledge, shutter, rocket, finZ0, finZ1 }) {
  const fin = { x: rocket.x, z0: finZ0, z1: finZ1, top: rocket.finTop, halfX: rocket.finHalfX };
  const cloud = { x: ledge.x, z: ledge.z, top: ledge.top, hx: ledge.hx, hz: ledge.hz };
  const pad = { x: shutter.x, z: shutter.z, r: shutter.r };
  const overCloud = (p) => !!p && Math.abs(p[0] - cloud.x) < cloud.hx + 0.3 && Math.abs(p[2] - cloud.z) < cloud.hz + 0.3;
  return {
    fin,
    cloud,
    shutter: pad,
    onFin: (p) => !!p && Math.abs(p[0] - fin.x) < fin.halfX + 0.3 && p[2] > fin.z0 - 0.1 && p[2] < fin.z1 + 0.15 && p[1] > fin.top - 0.25,
    overCloud,
    onCloud: (p) => overCloud(p) && Math.abs(p[1] - cloud.top) < 0.5,
    where: `foreground cloud (components/lobby/layout.ts ACT_LEDGE) at x=${round(cloud.x)} z=${round(cloud.z)} top=${round(cloud.top)}, shutter pad (kit3d/sets/defs.ts SHUTTER) at x=${round(pad.x)} z=${round(pad.z)}`,
  };
}

const round = (n) => +Number(n).toFixed(2);
