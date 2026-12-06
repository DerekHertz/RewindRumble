#!/usr/bin/env node
// Rewind Rumble — share the *submission-only* port through an ephemeral HTTPS tunnel.
//
//   node scripts/share-submit.mjs [--provider cloudflared|tailscale] [--apply] [--dry-run]
//
// Safety rails:
//   * The tunnel target is hard-wired to http://127.0.0.1:3002 (write-only submit API).
//     Port 3001 (GM Studio) is NEVER tunneled; there is no flag to change this.
//   * Before launching, we confirm 127.0.0.1:3002/api/health reports mode "submit-only".
//   * After launching, we confirm the public URL serves /api/health as "submit-only"
//     and that /api/gm/overview is 404 through the tunnel.
//
// --apply   also saves the tunnel URL into GM Studio settings (POST to the local GM API)
//           and clears it again when you stop the tunnel with Ctrl+C, unless GM Studio
//           saved a different base meanwhile.
// --dry-run print what would run without checking or launching anything.

import { spawn, spawnSync } from "node:child_process";
import process from "node:process";
import { createInviteBaseApplier } from "./share-submit-lib.mjs";

const SUBMIT_PORT = 3002; // write-only listener — the only port that may be exposed
const GM_PORT = 3001; // GM Studio — must never be tunneled
const TARGET = `http://127.0.0.1:${SUBMIT_PORT}`;
const GM_API = `http://127.0.0.1:${GM_PORT}`;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (flag("--help") || flag("-h")) {
  console.log(
    "Usage: node scripts/share-submit.mjs [--provider cloudflared|tailscale] [--apply] [--dry-run]",
  );
  process.exit(0);
}

const c = {
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
};

function has(cmd, versionArgs) {
  const r = spawnSync(cmd, versionArgs, { stdio: "ignore", shell: false });
  return r.status === 0;
}

const PROVIDERS = {
  cloudflared: {
    detect: () => has("cloudflared", ["--version"]),
    cmd: "cloudflared",
    args: ["tunnel", "--no-autoupdate", "--url", TARGET],
    urlPattern: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
    install: "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/",
  },
  tailscale: {
    detect: () => has("tailscale", ["version"]),
    cmd: "tailscale",
    // `tailscale funnel <port>` proxies https://<machine>.ts.net → http://127.0.0.1:<port>
    args: ["funnel", String(SUBMIT_PORT)],
    urlPattern: /https:\/\/[a-z0-9.-]+\.ts\.net\/?/i,
    install: "https://tailscale.com/kb/1223/funnel",
  },
};

async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body };
}

async function preflight() {
  try {
    const { body } = await getJson(`${TARGET}/api/health`);
    if (body?.mode !== "submit-only") {
      console.error(
        c.red(`✖ ${TARGET} answered as mode "${body?.mode}", not "submit-only". Refusing to tunnel it.`),
      );
      process.exit(1);
    }
  } catch {
    console.error(c.red(`✖ Nothing is listening on ${TARGET}.`));
    console.error(`  Start the server first:  ${c.bold("cargo run -p rewind-rumble-server")}`);
    process.exit(1);
  }
  console.log(c.green(`✔ ${TARGET} is the submission-only listener.`));
}

async function verifyPublic(url) {
  for (let attempt = 1; attempt <= 12; attempt++) {
    try {
      const health = await getJson(`${url}/api/health`);
      if (health.body?.mode === "submit-only") {
        const gm = await getJson(`${url}/api/gm/overview`);
        if (gm.status === 404) {
          console.log(c.green("✔ Tunnel verified: submit-only, and /api/gm/* is 404 from the internet."));
          return true;
        }
        console.error(c.red(`✖ DANGER: /api/gm/overview returned ${gm.status} through the tunnel. Stopping.`));
        return false;
      }
    } catch {
      /* DNS for fresh quick tunnels can take a few seconds */
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  console.log(c.yellow("⚠ Couldn't verify the public URL yet (DNS may still be propagating). Try it in a browser."));
  return true;
}

async function postInviteBase(url) {
  try {
    const { status } = await getJson(`${GM_API}/api/gm/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tunnelSubmitBaseUrl: url }),
    });
    if (status === 200) {
      console.log(c.green(url ? "✔ Saved tunnel URL in GM Studio settings." : "✔ Cleared tunnel URL in GM Studio."));
    } else {
      console.log(c.yellow(`⚠ GM Studio settings update returned HTTP ${status}.`));
    }
    return status;
  } catch (e) {
    console.log(c.yellow(`⚠ Couldn't reach GM Studio at ${GM_API} to update settings.`));
    throw e;
  }
}

async function currentInviteBase() {
  const { status, body } = await getJson(`${GM_API}/api/gm/overview`);
  if (status !== 200) throw new Error(`GM overview answered HTTP ${status}`);
  return body?.tunnelSubmitBaseUrl ?? null;
}

// #133: a trycloudflare.com quick-tunnel URL changes every restart, so it is never saved as the invite base
// (invites stay on the Wi-Fi link; permanent named-tunnel invites are #134). Ctrl+C clears the base only
// if THIS run asked to save it AND the GM server still holds exactly that base, so a skipped or failed save,
// or a base the GM saved in GM Studio meanwhile, is never wiped.
const inviteBase = createInviteBaseApplier(postInviteBase, currentInviteBase);

async function applyToGm(url) {
  if ((await inviteBase.apply(url)) === "skipped-quick-tunnel") {
    console.log(c.yellow("⚠ Not saving a temporary trycloudflare.com link as the invite base (it changes every restart)."));
  }
}

function banner(url) {
  const line = "─".repeat(64);
  console.log(`\n${line}`);
  console.log(c.bold("  Rewind Rumble submissions are live over HTTPS"));
  console.log(`  Public URL:  ${c.bold(c.green(url))}`);
  console.log(`  Tunnels to:  ${TARGET}  ${c.dim("(write-only; GM Studio is not reachable)")}`);
  console.log("");
  console.log("  Next steps:");
  console.log(`   1. Open GM Studio on THIS computer (http://127.0.0.1:${GM_PORT} or the Vite dev URL).`);
  console.log("   2. Settings → “Tunnel submit URL” → paste the Public URL above → Save.");
  console.log("   3. Copy each family member's invite link and send it privately.");
  console.log("");
  console.log(c.dim("  Press Ctrl+C to close the tunnel. Links stop working immediately."));
  console.log(`${line}\n`);
}

async function main() {
  const requested = option("--provider");
  if (requested && !PROVIDERS[requested]) {
    console.error(c.red(`Unknown provider "${requested}". Use cloudflared or tailscale.`));
    process.exit(1);
  }
  const dryRun = flag("--dry-run");
  const candidates = requested ? [requested] : ["cloudflared", "tailscale"];

  if (dryRun) {
    for (const name of candidates) {
      const p = PROVIDERS[name];
      console.log(`${name}: ${p.cmd} ${p.args.join(" ")}`);
    }
    return;
  }

  const name = candidates.find((n) => PROVIDERS[n].detect());
  if (!name) {
    console.error(c.red("✖ Neither cloudflared nor tailscale is installed."));
    console.error(`  • cloudflared (no account needed): ${PROVIDERS.cloudflared.install}`);
    console.error(`  • Tailscale Funnel:                ${PROVIDERS.tailscale.install}`);
    console.error(`  Then run: ${c.bold(`cloudflared tunnel --url ${TARGET}`)}   ${c.dim("(never port " + GM_PORT + ")")}`);
    process.exit(1);
  }

  await preflight();
  const provider = PROVIDERS[name];
  console.log(c.dim(`$ ${provider.cmd} ${provider.args.join(" ")}`));
  const child = spawn(provider.cmd, provider.args, { stdio: ["ignore", "pipe", "pipe"] });

  let publicUrl = null;
  const onOutput = async (chunk) => {
    const text = chunk.toString();
    if (flag("--verbose")) process.stderr.write(c.dim(text));
    if (publicUrl) return;
    const m = text.match(provider.urlPattern);
    if (!m) return;
    publicUrl = m[0].replace(/\/$/, "");
    banner(publicUrl);
    const ok = await verifyPublic(publicUrl);
    if (!ok) {
      child.kill();
      process.exit(1);
    }
    if (flag("--apply")) await applyToGm(publicUrl);
  };
  child.stdout.on("data", onOutput);
  child.stderr.on("data", onOutput);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log("\nClosing tunnel…");
    child.kill();
    if (flag("--apply")) {
      const cleared = await inviteBase.clear();
      if (cleared === "changed-by-gm") console.log(c.dim("GM Studio has a different invite base now; left it alone."));
      if (cleared === "unreachable") console.log(c.yellow(`⚠ Couldn't read GM Studio's invite base at ${GM_API}; left it alone.`));
    }
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  child.on("exit", (code) => {
    if (!stopping) {
      console.error(c.red(`${provider.cmd} exited with code ${code}. Run with --verbose to see its output.`));
      process.exit(code ?? 1);
    }
  });
}

main();
