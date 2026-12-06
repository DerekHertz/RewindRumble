// Journey: dual-port security & tunnel isolation (GM port vs submit/guest port + scripts/share-submit.mjs).
// #131: the submit port is also the guest port: /play, /api/room/info and /ws/room open there ONLY with
// the room join code (?room=); /ws/gm, /api/gm/*, /tv and /gm/studio never; GM pages refuse tunnel headers.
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
  // #137 round 1: a proxy on the same PC (cloudflared/ngrok pointed at :3001 by mistake) stamps a loopback XFF.
  ["x-forwarded-for loopback (same-host proxy)", { "x-forwarded-for": "127.0.0.1" }],
];

/**
 * #137 round 1: `http-probes.json` ends up in proof folders that get attached to PRs, so it never keeps the
 * live room join code, an invite token, a join URL (LAN address) or a cookie. `secrets` are literal values to
 * cut wherever they appear; `?room=` / `?invite=` values are cut even when they are wrong codes.
 */
export function redactProbe(entry, secrets) {
  const cut = (t) => secrets.filter(Boolean).reduce((o, v) => o.split(v).join("<redacted>"), String(t));
  const out = { ...entry };
  if (typeof out.url === "string") out.url = cut(out.url).replace(/([?&](?:room|invite)=)[^&#]*/g, "$1<redacted>");
  if (typeof out.body === "string") out.body = cut(out.body).replace(/("(?:code|joinUrl)"\s*:\s*")[^"]+(")/g, "$1<redacted>$2");
  if (out.requestHeaders && typeof out.requestHeaders === "object") {
    out.requestHeaders = Object.fromEntries(Object.entries(out.requestHeaders).map(([k, v]) => [k, k.toLowerCase() === "cookie" ? "<redacted>" : cut(v)]));
  }
  return out;
}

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
    // Redacted (and cut to 300 chars) only when written, once the join code is known.
    http_log.push({ label, url, method: init?.method ?? "GET", requestHeaders: init?.headers ?? {}, status: r.status, body: r.text.slice(0, 4000) });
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

  // #131: the GM reads the room join code on the GM port only.
  const codeInfo = await probe("gm room code", gmUrl(s, "/api/gm/room-code"));
  const code = codeInfo.json?.code ?? "";
  const wrong = code.startsWith("0") ? "11111111" : "00000000";
  proof.check("GM port /api/gm/room-code → 200 with an 8-character code", codeInfo.status === 200 && /^[0-9A-Z]{8}$/.test(code), `HTTP ${codeInfo.status}`);
  const codeViaTunnel = await probe("gm room code via tunnel", gmUrl(s, "/api/gm/room-code"), { headers: { "cf-connecting-ip": "203.0.113.9" } });
  proof.check("GM port /api/gm/room-code with cf-connecting-ip → 403", codeViaTunnel.status === 403, `HTTP ${codeViaTunnel.status}`);
  const codeOnGuest = await probe("guest room code", submitUrl(s, "/api/gm/room-code"));
  proof.check("guest port /api/gm/room-code → 404", codeOnGuest.status === 404, `HTTP ${codeOnGuest.status}`);
  const q = (c) => `?room=${c}`;

  await proof.step("live room on the guest port needs the join code; /ws/gm is never there", async () => {
    for (const p of ["/api/room/info", "/ws/room"]) {
      for (const [label, suffix] of [["no code", ""], ["a wrong code", q(wrong)]]) {
        const r = await probe(`guest GET ${p} with ${label}`, submitUrl(s, p + suffix));
        proof.check(`guest port GET ${p} with ${label} → 403`, r.status === 403, `HTTP ${r.status}`);
      }
    }
    for (const suffix of ["", q(code)]) {
      const r = await probe(`guest GET /ws/gm${suffix ? " with the code" : ""}`, submitUrl(s, "/ws/gm" + suffix));
      proof.check(`guest port GET /ws/gm${suffix ? " WITH the right code" : ""} → 404`, r.status === 404, `HTTP ${r.status}`);
    }
    for (const [p, suffix, label] of [["/ws/room", "", "no code"], ["/ws/room", q(wrong), "a wrong code"], ["/ws/gm", "", "no code"], ["/ws/gm", q(code), "the right code"]]) {
      const res = await wsProbe(submitUrl(s, p + suffix).replace("http:", "ws:"));
      proof.check(`WebSocket upgrade to guest-port ${p} with ${label} is refused`, res === "refused", res);
    }
    const guestInfo = await probe("guest room info with code", submitUrl(s, "/api/room/info" + q(code)));
    proof.check(
      "guest port /api/room/info with the right code → 200, roster, no invite token, blank joinUrl (no LAN address, no code)",
      guestInfo.status === 200 && guestInfo.json?.joinUrl === "" && !guestInfo.text.includes(me.token) && !guestInfo.text.includes(code),
      `HTTP ${guestInfo.status}`,
    );
    const guestWs = await wsProbe(submitUrl(s, "/ws/room" + q(code)).replace("http:", "ws:"));
    proof.check("guest port /ws/room with the right code opens", guestWs === "open", guestWs);
    const control = await wsProbe(gmUrl(s, "/ws/room").replace("http:", "ws:"));
    proof.check("control: the same WebSocket upgrade on the GM port opens", control === "open", control);
    const info = await probe("gm room info", gmUrl(s, "/api/room/info"));
    proof.check("GM port /api/room/info → 200 from loopback", info.status === 200 && typeof info.json?.joinUrl === "string", `HTTP ${info.status}`);
    const tunnelled = await probe("gm room info via tunnel", gmUrl(s, "/api/room/info"), { headers: { "cf-connecting-ip": "203.0.113.9" } });
    proof.check("GM port /api/room/info with cf-connecting-ip → 403", tunnelled.status === 403, `HTTP ${tunnelled.status}`);
  });

  await proof.step("guest port serves only the portal and /play behind the code", async () => {
    // #137 round 1: the SPA shell and its bundle need a live invite or the join code.
    const bare = await probe("submit /submit with no invite", submitUrl(s, "/submit"));
    proof.check("guest port /submit with no invite → 400 refusal page (no SPA)", bare.status === 400 && !bare.text.includes('id="root"') && bare.text.includes("missing a piece"), `HTTP ${bare.status}`);
    const portal = await probe("submit /submit with the invite", submitUrl(s, `/submit?invite=${me.token}`));
    const submitCookie = portal.headers["set-cookie"] ?? "";
    proof.check(
      "guest port /submit?invite=<live token> → 200 SPA shell + an HttpOnly, SameSite=Lax rr_submit asset cookie",
      portal.status === 200 && portal.text.includes('id="root"') && /^rr_submit=[^;]+;/.test(submitCookie) && /HttpOnly/i.test(submitCookie) && /SameSite=Lax/i.test(submitCookie),
      `HTTP ${portal.status}`,
    );
    const play = await probe("guest /play with code", submitUrl(s, "/play" + q(code)));
    // #137 round 2: a CDN in front of the tunnel must never store or replay a gated guest answer.
    const privateNoStore = (r) => r.headers["cache-control"] === "private, no-store" && /(^|,)\s*cookie\s*(,|$)/i.test(r.headers.vary ?? "");
    proof.check("guest port /play with the right code → 200 SPA shell, private no-store, Vary: Cookie", play.status === 200 && play.text.includes('id="root"') && privateNoStore(play));
    const bundle = play.text.match(/\/assets\/[^"'?]+\.js/)?.[0];
    const playCookie = (play.headers["set-cookie"] ?? "").split(";")[0];
    proof.check("the /play shell links a bundle under /assets and sets an rr_play cookie", !!bundle && playCookie.startsWith("rr_play="), bundle ?? "no bundle");
    if (bundle) {
      for (const [label, url, headers, want] of [
        ["no session", submitUrl(s, bundle), {}, 403],
        ["a wrong ?room=", submitUrl(s, bundle + q(wrong)), {}, 403],
        ["the /play cookie", submitUrl(s, bundle), { cookie: playCookie }, 200],
        ["the /submit cookie", submitUrl(s, bundle), { cookie: submitCookie.split(";")[0] }, 200],
      ]) {
        const r = await probe(`guest bundle with ${label}`, url, { headers });
        proof.check(`guest port ${bundle} with ${label} → ${want}, private no-store, Vary: Cookie`, r.status === want && privateNoStore(r), `HTTP ${r.status} cache-control=${r.headers["cache-control"]} vary=${r.headers.vary}`);
      }
    }
    for (const [label, suffix] of [["no code", ""], ["a wrong code", q(wrong)]]) {
      const r = await probe(`guest /play with ${label}`, submitUrl(s, "/play" + suffix));
      proof.check(`guest port /play with ${label} → 403 page (no SPA)`, r.status === 403 && !r.text.includes('id="root"'), `HTTP ${r.status}`);
    }
    for (const p of ["/", "/gm/studio", "/index.html", "/tv", "/gm"]) {
      for (const suffix of ["", q(code)]) {
        const r = await probe(`submit ${p}${suffix ? " with code" : ""}`, submitUrl(s, p + suffix));
        proof.check(`guest port ${p}${suffix ? " WITH the right code" : ""} → 404 (no GM page)`, r.status === 404, `HTTP ${r.status}`);
      }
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
    for (const p of ["/gm/studio", "/tv", "/gm", "/"]) {
      const r = await probe(`gm page ${p} via tunnel`, gmUrl(s, p), { headers: { "cf-connecting-ip": "203.0.113.9" } });
      proof.check(`GM port page ${p} with cf-connecting-ip → 403 (no SPA served)`, r.status === 403 && !r.text.includes('id="root"'), `HTTP ${r.status}`);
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
      // #131: the guest page itself, as a phone that scanned the QR sees it (same-origin socket + code).
      await page.goto(submitUrl(s, "/play" + q(code)));
      await page.locator('[data-testid="play-picker"][data-socket="live"]').waitFor({ timeout: 15_000 });
      await page.getByRole("heading", { name: "Tap Your Face to Join!" }).waitFor();
      const faces = await page.locator(".rr-face-choice").count();
      proof.check("browser: /play?room=<code> on the guest port goes live and lists the roster", faces > 0, `${faces} faces`);
      await proof.capture("guest-play-with-code");
      await page.goto(submitUrl(s, "/play" + q(wrong)));
      await page.getByRole("heading", { name: "Join link out of date" }).waitFor();
      proof.check("browser: a wrong join code gets the 'Join link out of date' page", !(await page.content()).includes('id="root"'));
      await page.setExtraHTTPHeaders({ "cf-connecting-ip": "203.0.113.9" });
      const resp = await page.goto(gmUrl(s, "/gm/studio"));
      const html = await page.content();
      proof.check(
        "browser: GM Studio with a Cloudflare header is refused before any page loads (403, no SPA)",
        resp?.status() === 403 && !html.includes('id="root"') && html.includes("only available from this computer"),
        `HTTP ${resp?.status()}`,
      );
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

  proof.writeJson(
    "http-probes.json",
    http_log.map((e) => {
      const red = redactProbe(e, [code, me.token]);
      return { ...red, body: red.body.slice(0, 300) };
    }),
  );
  return proof.finish();
}
