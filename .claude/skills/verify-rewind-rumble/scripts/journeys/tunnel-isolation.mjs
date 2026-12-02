// Journey: dual-port security & tunnel isolation (GM port vs submit port + scripts/share-submit.mjs).
import { spawnSync } from "node:child_process";
import path from "node:path";
import { Proof, REPO, countProcesses, gmUrl, http, openBrowser, setupMember, submitUrl, wsProbe } from "../lib.mjs";

/** Headers a tunnel/CDN adds; each must make /api/gm/* answer 403 on the GM port. */
const TUNNEL_CASES = [
  ["cf-connecting-ip", { "cf-connecting-ip": "203.0.113.9" }],
  ["x-forwarded-for public", { "x-forwarded-for": "203.0.113.9" }],
  ["x-forwarded-host trycloudflare", { "x-forwarded-host": "fam.trycloudflare.com" }],
  ["Host trycloudflare", { host: "my-family.trycloudflare.com" }],
  ["Host ts.net", { host: "pc.tail1234.ts.net" }],
  ["tailscale-funnel-request", { "tailscale-funnel-request": "?1" }],
  ["forwarded for=public", { forwarded: "for=203.0.113.9;host=abc.example.com" }],
];

function shareSubmit(args) {
  const r = spawnSync(process.execPath, [path.join(REPO, "scripts", "share-submit.mjs"), ...args], { cwd: REPO, encoding: "utf8", timeout: 15_000 });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

export default async function tunnelIsolation(s) {
  const proof = new Proof(s, "tunnel-isolation");
  const me = await setupMember(s, `Tunnel Tom ${Date.now().toString(36)}`, "");
  proof.note(`setup: member "${me.member.name}" created via GM API`);
  const http_log = [];
  const probe = async (label, url, init) => {
    const r = await http(url, init);
    http_log.push({ label, url, method: init?.method ?? "GET", requestHeaders: init?.headers ?? {}, status: r.status, body: r.text.slice(0, 300) });
    return r;
  };

  await proof.step("listener identities", async () => {
    const g = await probe("gm health", gmUrl(s, "/api/health"));
    const sub = await probe("submit health", submitUrl(s, "/api/health"));
    proof.check("GM port reports mode=gm, submit port reports mode=submit-only", g.json?.mode === "gm" && sub.json?.mode === "submit-only");
  });

  await proof.step("GM API is absent from the submit port", async () => {
    for (const [method, p] of [["GET", "/api/gm/overview"], ["POST", "/api/gm/settings"], ["POST", "/api/gm/seed-demo"], ["DELETE", `/api/gm/members/${me.member.id}`]]) {
      const r = await probe(`submit ${method} ${p}`, submitUrl(s, p), { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
      proof.check(`submit port ${method} ${p} → 404`, r.status === 404, `HTTP ${r.status}`);
    }
    const still = await probe("member still exists", gmUrl(s, "/api/gm/overview"));
    proof.check("the DELETE attempt via the submit port changed nothing", still.json.members.some((m) => m.id === me.member.id));
  });

  await proof.step("live room is absent from the submit port", async () => {
    for (const p of ["/api/room/info", "/ws/room", "/ws/gm"]) {
      const r = await probe(`submit GET ${p}`, submitUrl(s, p));
      proof.check(`submit port GET ${p} → 404`, r.status === 404, `HTTP ${r.status}`);
    }
    for (const p of ["/ws/room", "/ws/gm"]) {
      const res = await wsProbe(submitUrl(s, p).replace("http:", "ws:"));
      proof.check(`WebSocket upgrade to submit-port ${p} is refused`, res === "refused", res);
    }
    const control = await wsProbe(gmUrl(s, "/ws/room").replace("http:", "ws:"));
    proof.check("control: the same WebSocket upgrade on the GM port opens", control === "open", control);
    const info = await probe("gm room info", gmUrl(s, "/api/room/info"));
    proof.check("GM port /api/room/info → 200 from loopback", info.status === 200 && typeof info.json?.joinUrl === "string", `HTTP ${info.status}`);
    const tunnelled = await probe("gm room info via tunnel", gmUrl(s, "/api/room/info"), { headers: { "cf-connecting-ip": "203.0.113.9" } });
    proof.check("GM port /api/room/info with cf-connecting-ip → 403", tunnelled.status === 403, `HTTP ${tunnelled.status}`);
  });

  await proof.step("submit port serves only the portal", async () => {
    const portal = await probe("submit /submit", submitUrl(s, "/submit"));
    proof.check("submit port serves the /submit SPA shell (200 html)", portal.status === 200 && portal.text.includes('id="root"'));
    for (const p of ["/", "/gm/studio", "/index.html", "/tv", "/play", "/gm"]) {
      const r = await probe(`submit ${p}`, submitUrl(s, p));
      proof.check(`submit port ${p} → 404 (no GM Studio page)`, r.status === 404, `HTTP ${r.status}`);
    }
    const sess = await probe("submit session headers", submitUrl(s, `/api/submit/${me.token}/session`));
    proof.check(
      "token responses carry no-store, no-referrer, nosniff, noindex",
      sess.status === 200 && sess.headers["cache-control"] === "no-store" && sess.headers["referrer-policy"] === "no-referrer" && sess.headers["x-content-type-options"] === "nosniff" && /noindex/.test(sess.headers["x-robots-tag"] ?? ""),
    );
  });

  await proof.step("GM guard refuses tunnel/proxy traffic", async () => {
    const ok = await probe("gm loopback", gmUrl(s, "/api/gm/overview"));
    proof.check("plain loopback request to /api/gm/overview → 200", ok.status === 200);
    for (const [label, headers] of TUNNEL_CASES) {
      const r = await probe(`gm with ${label}`, gmUrl(s, "/api/gm/overview"), { headers });
      proof.check(`GM API with ${label} → 403`, r.status === 403, `HTTP ${r.status}`);
    }
    const write = await probe("gm settings via tunnel", gmUrl(s, "/api/gm/settings"), { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ eventTitle: "pwned" }) });
    const title = (await http(gmUrl(s, "/api/gm/overview"))).json.eventTitle;
    proof.check("tunnelled settings write → 403 and title unchanged", write.status === 403 && title !== "pwned", `HTTP ${write.status}, title "${title}"`);
  });

  const { page, close } = await openBrowser(proof);
  try {
    await proof.step("browser view of the isolation", async () => {
      await page.goto(submitUrl(s, "/gm/studio"));
      proof.check("browser: /gm/studio on the submit port is a bare 404", !(await page.content()).includes('id="root"'));
      await proof.capture("submit-port-gm-studio-404");
      await page.setExtraHTTPHeaders({ "cf-connecting-ip": "203.0.113.9" });
      await page.goto(gmUrl(s, "/gm/studio"));
      await page.getByRole("heading", { name: "GM Studio couldn't load" }).waitFor();
      await page.getByText("never through the public tunnel").waitFor();
      proof.check("browser: GM Studio with a Cloudflare header shows \"GM Studio couldn't load\"", true);
      await proof.capture("gm-studio-via-tunnel-header");
    });
  } finally {
    await close();
  }

  await proof.step("share-submit.mjs only ever targets the submit port", async () => {
    const before = countProcesses(/^(cloudflared|tailscale)(\.exe)?$/i);
    const help = shareSubmit(["--help"]);
    proof.check("share-submit --help exits 0", help.code === 0, help.out.trim());
    const dry = shareSubmit(["--dry-run"]);
    proof.writeJson("share-submit-dry-run.json", dry);
    proof.check(
      "--dry-run plans cloudflared → 127.0.0.1:3002 and tailscale funnel 3002, never 3001",
      dry.code === 0 && dry.out.includes("cloudflared tunnel --no-autoupdate --url http://127.0.0.1:3002") && dry.out.includes("tailscale funnel 3002") && !dry.out.includes("3001"),
      dry.out.trim(),
    );
    const bad = shareSubmit(["--provider", "ngrok", "--dry-run"]);
    proof.check("unknown provider is refused (exit 1)", bad.code === 1, bad.out.trim().replace(/\x1b\[[0-9;]*m/g, ""));
    const after = countProcesses(/^(cloudflared|tailscale)(\.exe)?$/i);
    proof.check("dry-run spawned no tunnel process", after === before, `cloudflared/tailscale processes ${before} → ${after}`);
    proof.note("share-submit.mjs hard-wires 127.0.0.1:3002/3001, so a LIVE tunnel cannot target this isolated run; never run it without --dry-run during verification.");
  });

  proof.writeJson("http-probes.json", http_log);
  return proof.finish();
}
