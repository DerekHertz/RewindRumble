// Journey: Phase 2B live lobby — /tv (3D island + physical QR slab), two /play phones and the /gm remote,
// all on the GM port against the real Rust server's /ws/room + /ws/gm.
import fs from "node:fs";
import { Proof, decodeQrPng, gmUrl, http, launchChromium, setupMember, sleep, until } from "../lib.mjs";

const TV_VIEWPORT = { width: 1280, height: 720 };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

const roomInfo = async (s) => (await http(gmUrl(s, "/api/room/info"))).json;

/**
 * Journey SETUP only: puts the shared live room back to its default show state (lobby, not paused,
 * TV unmuted, QR in 3D) through `/ws/gm`, so an earlier run's leftovers can't skew the checks.
 */
async function resetRoom(s) {
  const want = { phase: "lobby", paused: false, tvMuted: false, qrSnapped: false };
  const ws = new WebSocket(gmUrl(s, "/ws/gm").replace("http:", "ws:"));
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("setup: /ws/gm reset timed out")), 10_000);
      ws.onerror = () => reject(new Error("setup: /ws/gm refused"));
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: "set-qr-snapped", snapped: false }));
        ws.send(JSON.stringify({ type: "set-phase", phase: "lobby" }));
        ws.send(JSON.stringify({ type: "set-paused", paused: false }));
        ws.send(JSON.stringify({ type: "set-tv-muted", muted: false }));
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === "snapshot" && Object.entries(want).every(([k, v]) => msg.room[k] === v)) {
          clearTimeout(t);
          resolve();
        }
      };
    });
  } finally {
    ws.close();
  }
}
/**
 * A raw `/ws/room` player seat (what a phone's controller sends), steered closed-loop with the TV's read-only
 * `window.__rrLobby.positions` hook. Used to walk a chibi onto the slab — a ring drag can't aim that precisely.
 */
async function rawSeat(s, memberId) {
  const ws = new WebSocket(gmUrl(s, "/ws/room").replace("http:", "ws:"));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("rawSeat: /ws/room refused"));
  });
  const send = (m) => ws.send(JSON.stringify(m));
  send({ type: "hello", role: "player" });
  send({ type: "join-seat", memberId });
  // World direction → stick (x = screen-right, y = away from the camera); mirrors layout.ts GROUND_RIGHT/AWAY.
  const steer = (dx, dz) => {
    const l = Math.hypot(dx, dz) || 1;
    send({ type: "move", x: (0.7071 * dx - 0.7071 * dz) / l, y: (-0.7071 * dx - 0.7071 * dz) / l });
  };
  return { send, steer, close: () => ws.close() };
}

/** Run to the deck's back-right edge and double-jump across to the QR slab. Resolves the landing position. */
async function hopOntoSlab(tv, seat, memberId) {
  const pos = () => tv.evaluate((id) => window.__rrLobby?.positions?.[id] ?? null, memberId);
  for (let i = 0; i < 300; i++) {
    const p = await pos();
    if (p && Math.hypot(3.7 - p[0], -p[2]) < 0.35) break;
    if (p) seat.steer(3.7 - p[0], -p[2]);
    await sleep(40);
  }
  seat.send({ type: "move", x: 0, y: 0 });
  await sleep(500);
  seat.steer(0, -1);
  for (let i = 0; i < 300; i++) {
    const p = await pos();
    if (p && p[2] < -4.3) break;
    await sleep(10);
  }
  seat.send({ type: "jump" });
  await sleep(430);
  seat.send({ type: "jump" });
  await sleep(1000);
  seat.send({ type: "move", x: 0, y: 0 });
  await sleep(1200);
  return pos();
}

const seatOnline = async (s, id) => (await roomInfo(s)).players.find((p) => p.memberId === id)?.connected === true;

export default async function lobby(s) {
  const proof = new Proof(s, "lobby");
  const stamp = Date.now().toString(36);
  const alice = await setupMember(s, `Lobby Lou ${stamp}`, "");
  const bob = await setupMember(s, `Lobby Bea ${stamp}`, "");
  const kai = await setupMember(s, `Lobby Kai ${stamp}`, "");
  const GUEST = `Gus ${stamp}`.slice(0, 24);
  proof.note(`setup: members "${alice.member.name}", "${bob.member.name}" and "${kai.member.name}" created via GM API`);
  await resetRoom(s);
  proof.note("setup: live room reset to lobby / unpaused / TV unmuted / QR in 3D via /ws/gm");

  const { browser, executablePath } = await launchChromium();
  proof.note(`browser: ${executablePath} ${browser.version()} (headless=${!process.env.RR_VERIFY_HEADED})`);
  const logs = { tv: [], phone1: [], phone2: [], gm: [] };
  const errors = [];
  const open = async (name, opts) => {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    page.on("console", (m) => {
      logs[name].push(`[${m.type()}] ${m.text()}`);
      if (m.type() === "error") errors.push(`${name}: ${m.text()}`);
    });
    page.on("pageerror", (e) => {
      logs[name].push(`[pageerror] ${e.message}`);
      errors.push(`${name} pageerror: ${e.message}`);
    });
    return page;
  };
  const tv = await open("tv", { viewport: TV_VIEWPORT, deviceScaleFactor: 1 });
  const phone1 = await open("phone1", PHONE);
  const phone2 = await open("phone2", PHONE);
  const gm = await open("gm", { viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
  const scratch = await (await browser.newContext()).newPage();
  const shot = (page, label, scope) => {
    proof.page = page;
    return proof.capture(label, scope);
  };
  const tvRoot = tv.getByTestId("tv-lobby");
  const tvAttr = (name) => tvRoot.getAttribute(name);
  const waitTv = (selector, timeout = 15_000) => tv.locator(`[data-testid="tv-lobby"]${selector}`).waitFor({ timeout });
  let joinUrl = "";
  let kaiSeat = null;

  try {
    await proof.step("/tv renders the 3D lobby with the live join QR", async () => {
      joinUrl = (await roomInfo(s)).joinUrl;
      proof.check("GET /api/room/info joinUrl is this run's GM port /play", joinUrl === gmUrl(s, "/play"), joinUrl);
      await tv.goto(gmUrl(s, "/tv"));
      await waitTv('[data-scene="ready"]', 45_000);
      proof.check("TV: WebGL scene is up (data-webgl=ok, Rapier physics ready)", (await tvAttr("data-webgl")) === "ok");
      const canvas = await tv.locator(".rr-tv-canvas canvas").boundingBox();
      proof.check("TV: full-screen WebGL canvas", !!canvas && canvas.width >= 1200 && canvas.height >= 680, canvas);
      await waitTv('[data-socket="live"]');
      proof.check("TV: /ws/room socket is live", true);
      const chip = await tv.getByTestId("tv-join-url").innerText();
      proof.check("TV: JOIN chip shows the joinUrl", chip.includes(joinUrl), chip);
      const mini = await decodeQrPng(scratch, await tv.getByTestId("tv-mini-qr").screenshot());
      proof.check("TV: corner mini-QR decodes (jsQR) to the joinUrl", mini === joinUrl, mini);
      proof.check("TV: starts in lobby phase with the QR in 3D chaos mode", (await tvAttr("data-phase")) === "lobby" && (await tvAttr("data-qr-snapped")) === "false" && (await tvAttr("data-qr-morph")) === "chaos");
      await sleep(1500);
      await shot(tv, "tv-lobby-chaos");
    });

    await gm.goto(gmUrl(s, "/gm"));
    await gm.getByRole("heading", { name: "GM LIVE REMOTE" }).waitFor();
    const gmRow = (id, online = "") => gm.locator(`.rr-gm-row[data-member="${id}"]${online && `[data-online="${online}"]`}`);
    const tvSeat = (id, online = "") => tv.locator(`.rr-tv-seat[data-member="${id}"]${online && `[data-online="${online}"]`}`);

    await proof.step("phone 1 joins a roster seat with the 1-tap face picker", async () => {
      const before = Number(await tvAttr("data-connected-count"));
      await phone1.goto(gmUrl(s, "/play"));
      await phone1.getByRole("heading", { name: "Tap Your Face to Join!" }).waitFor();
      await phone1.getByRole("radio", { name: new RegExp(alice.member.name) }).click();
      await shot(phone1, "phone1-face-picker");
      await phone1.getByRole("button", { name: `🚀 DROP IN AS ${alice.member.name.toUpperCase()}!` }).click();
      await phone1.getByTestId("play-controller").waitFor();
      proof.check("phone 1: controller shows the seat name + ● Live", (await phone1.getByTestId("play-name").innerText()) === alice.member.name && (await phone1.getByText("● Live").count()) === 1);
      await tvSeat(alice.member.id, "true").waitFor();
      await until(async () => Number(await tvAttr("data-connected-count")) === before + 1, { what: "TV connected count +1" });
      proof.check("TV: seat shows online in the dock and data-connected-count went up by 1", true, `${before} → ${before + 1}`);
      await gmRow(alice.member.id, "true").waitFor();
      proof.check("GM: roster row shows ● online", (await gmRow(alice.member.id).innerText()).includes("online"));
      proof.check("server: /api/room/info has the seat connected", await seatOnline(s, alice.member.id));
      await shot(phone1, "phone1-controller");
    });

    await proof.step("phone 2 reclaims the same seat; phone 1 is kicked back to the picker", async () => {
      await phone2.goto(gmUrl(s, "/play"));
      const choice = phone2.getByRole("radio", { name: new RegExp(alice.member.name) });
      await choice.getByText("In lobby · reclaim").waitFor();
      proof.check("phone 2: the taken seat is labelled `In lobby · reclaim`", true);
      await choice.click();
      await phone2.getByRole("button", { name: `🚀 DROP IN AS ${alice.member.name.toUpperCase()}!` }).click();
      await phone2.getByTestId("play-controller").waitFor();
      await phone1.getByTestId("play-kicked").waitFor();
      const banner = await phone1.getByTestId("play-kicked").innerText();
      proof.check("phone 1: `kicked` banner explains the seat was picked on another phone", /another phone/.test(banner), banner);
      proof.check("phone 1: back on the face picker", (await phone1.getByRole("heading", { name: "Tap Your Face to Join!" }).count()) === 1);
      await sleep(400);
      proof.check("TV: the seat stays online after the reclaim", (await tvSeat(alice.member.id).getAttribute("data-online")) === "true");
      proof.check("server: seat still connected (new owner)", await seatOnline(s, alice.member.id));
      await shot(phone1, "phone1-kicked");
    });

    await proof.step("phone 1 joins as a guest", async () => {
      await phone1.getByRole("button", { name: "+ Join as Guest" }).click();
      await phone1.getByLabel("Your name").fill(GUEST);
      await phone1.getByRole("radio", { name: "Mint Leaf" }).click();
      await phone1.getByRole("button", { name: "🎉 Join as Guest" }).click();
      await phone1.getByTestId("play-controller").waitFor();
      proof.check("phone 1: controller for the guest seat", (await phone1.getByTestId("play-name").innerText()) === GUEST);
      await tv.locator(".rr-tv-seat.is-guest", { hasText: GUEST }).waitFor();
      await gm.locator(".rr-gm-row.is-guest", { hasText: GUEST }).waitFor();
      proof.check("TV + GM: the guest appears in the roster", true);
    });

    await proof.step("phone 2 drives the avatar: move, JUMP, Swap Hat, TOOT! + cooldown", async () => {
      const ring = await phone2.getByTestId("play-move-ring").boundingBox();
      await phone2.mouse.move(ring.x + ring.width / 2, ring.y + ring.height / 2);
      await phone2.mouse.down();
      await phone2.mouse.move(ring.x + ring.width * 0.9, ring.y + ring.height / 2, { steps: 6 });
      await sleep(300);
      await phone2.mouse.up();
      await phone2.getByRole("button", { name: "Hop up" }).click();
      await phone2.getByRole("button", { name: "🦘 JUMP!" }).click();
      proof.check("phone 2: drag + arrow hop + JUMP sent without errors", true);
      const hatBefore = await phone2.getByTestId("play-hat").innerText();
      await phone2.getByRole("button", { name: "🎩 Swap Hat" }).click();
      await until(async () => (await phone2.getByTestId("play-hat").innerText()) !== hatBefore, { what: "hat label change" });
      const hatAfter = await phone2.getByTestId("play-hat").innerText();
      const serverHat = await until(async () => {
        const hat = (await roomInfo(s)).players.find((x) => x.memberId === alice.member.id)?.avatar.hat;
        return hat && hat !== alice.member.avatar.hat ? hat : null;
      }, { what: "server-side hat swap" });
      proof.check("Swap Hat cycles the hat (phone label + server seat)", hatAfter !== hatBefore, `${hatBefore} → ${hatAfter} (server: ${alice.member.avatar.hat} → ${serverHat})`);
      await phone2.getByTestId("play-toot").click();
      await tv.locator(".rr-tv-toast", { hasText: "tooted" }).waitFor();
      proof.check("TV chaos feed: `💨 … tooted — knockback!`", true);
      await until(async () => /💨 \d+\.\ds/.test(await phone2.getByTestId("play-toot").innerText()), { what: "toot countdown" });
      const label = await phone2.getByTestId("play-toot").innerText();
      proof.check("phone 2: TOOT! button shows the live cooldown countdown", true, label);
      await phone2.getByTestId("play-toot").click();
      const notice = await phone2.getByTestId("play-notice").innerText();
      proof.check("phone 2: second tap during cooldown shows recharging feedback", /recharging/i.test(notice), notice);
      await shot(phone2, "phone2-toot-cooldown");
      await sleep(800);
      await shot(tv, "tv-after-toot");
    });

    await proof.step("phone 2 Simple Mode: big arrow pad walks, giant HONK! honks on the TV, the phone remembers it", async () => {
      await phone2.getByRole("radio", { name: "Simple" }).click();
      const ctl = phone2.getByTestId("play-controller");
      await phone2.locator('[data-testid="play-controller"][data-mode="simple"]').waitFor();
      const hidden = (await phone2.getByRole("button", { name: "🎩 Swap Hat" }).count()) + (await phone2.getByTestId("play-toot").count()) + (await phone2.getByTestId("play-move-ring").count());
      proof.check("phone 2: Simple shows the 4-arrow pad + JUMP! + HONK! and hides Swap Hat, POP, TOOT! and the ring", hidden === 0 && (await phone2.getByTestId("play-simple-pad").getByRole("button").count()) === 4);
      const up = phone2.getByRole("button", { name: "Walk up" });
      const box = await up.boundingBox();
      const font = await up.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      proof.check("phone 2: pad targets ≥ 64 px with ≥ 20 px labels", box.width >= 64 && box.height >= 64 && font >= 20, { w: box.width, h: box.height, font });
      const pos = () => tv.evaluate((id) => window.__rrLobby?.positions?.[id] ?? null, alice.member.id);
      const before = await pos();
      await phone2.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await phone2.mouse.down();
      await sleep(700);
      await phone2.mouse.up();
      await sleep(600);
      const after = await pos();
      const moved = before && after ? Math.hypot(after[0] - before[0], after[2] - before[2]) : 0;
      proof.check("TV: holding UP walks the chibi", moved > 0.5, { moved: +moved.toFixed(2) });
      await phone2.getByRole("button", { name: "📢 HONK!" }).click();
      await tv.locator(".rr-tv-toast", { hasText: "honked" }).waitFor();
      proof.check("TV chaos feed: `📢 … honked!` from the giant HONK! button", true);
      proof.check("phone 2: the choice is stored on the phone", (await phone2.evaluate(() => localStorage.getItem("rr-play-mode"))) === "simple");
      await shot(phone2, "phone2-simple-mode");
      await phone2.getByRole("radio", { name: "Full" }).click();
      await phone2.getByTestId("play-move-ring").waitFor();
      proof.check("phone 2: Full brings back the ring and chaos bar", (await ctl.getAttribute("data-mode")) === "full");
    });

    await proof.step("a chibi double-jumps from the deck onto the QR slab and is crowned 👑 QR Moon Monarch", async () => {
      kaiSeat = await rawSeat(s, kai.member.id);
      await until(() => seatOnline(s, kai.member.id), { what: "Kai's seat online" });
      await until(async () => !!(await tv.evaluate((id) => window.__rrLobby?.positions?.[id], kai.member.id)), { what: "Kai's chibi spawned", timeout: 15_000 });
      let landed = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        landed = await hopOntoSlab(tv, kaiSeat, kai.member.id);
        if ((await tv.getByTestId("tv-monarch").innerText()).includes(kai.member.name)) break;
        await sleep(3500); // a miss falls off the island and respawns on the deck
      }
      const crown = await tv.getByTestId("tv-monarch").innerText();
      proof.check("TV: 👑 QR Moon Monarch names the chibi standing on the slab", crown.includes(kai.member.name), { crown, landed: landed?.map((v) => +v.toFixed(2)) });
      proof.check("the chibi is standing on the slab, well above the deck", !!landed && landed[1] > 2, landed);
      await shot(tv, "tv-qr-moon-monarch");
    });

    await proof.step("GM SNAP QR FLAT → physical slab flies flat and scans; RELEASE restores 3D", async () => {
      const yeetsBefore = Number(await tvAttr("data-yeet-count"));
      await gm.getByRole("button", { name: "📸 SNAP QR FLAT" }).click();
      await waitTv('[data-qr-snapped="true"]');
      await waitTv('[data-qr-morph="flat"]');
      proof.check("TV: data-qr-snapped=true and the slab finished morphing flat", true);
      await until(async () => Number(await tvAttr("data-yeet-count")) === yeetsBefore + 1, { what: "yeet count +1" });
      proof.check("TV: data-yeet-count incremented once", true, `${yeetsBefore} → ${yeetsBefore + 1}`);
      await tv.locator(".rr-tv-toast", { hasText: "YEET!" }).waitFor();
      const yeetText = await tv.locator(".rr-tv-toast", { hasText: "YEET!" }).first().innerText();
      const launched = Number(/YEET! (\d+)/.exec(yeetText)?.[1] ?? 0);
      proof.check("TV chaos feed: `💥 YEET! N players launched!` with the slab rider launched (N ≥ 1)", launched >= 1, yeetText);
      proof.check("TV: corner mini-QR hides while the 3D slab is flat", (await tv.getByTestId("tv-mini-qr").count()) === 0);
      await sleep(300);
      const png = await tv.screenshot();
      fs.writeFileSync(proof.file("tv-snapped-raw.png"), png);
      const decoded = await decodeQrPng(scratch, png);
      proof.check("the snapped 3D slab, read straight off the TV canvas by jsQR, decodes to the joinUrl", decoded === joinUrl, decoded);
      await shot(tv, "tv-qr-snapped-flat");
      await gm.getByRole("button", { name: "🌍 RELEASE 3D QR" }).click();
      await waitTv('[data-qr-snapped="false"]');
      await waitTv('[data-qr-morph="chaos"]');
      proof.check("RELEASE: data-qr-snapped=false and the diorama sprang back (morph=chaos)", true);
      await tv.getByTestId("tv-mini-qr").waitFor();
      proof.check("TV: corner mini-QR is back", true);
      await shot(gm, "gm-remote");
    });

    await proof.step("GM soundboard Rimshot reaches the TV", async () => {
      await gm.getByRole("button", { name: "🥁 Rimshot" }).click();
      await waitTv('[data-last-sfx="rimshot"]');
      proof.check("TV: data-last-sfx=rimshot", true);
      await gm.getByRole("button", { name: "👏 Applause" }).click();
      await waitTv('[data-last-sfx="applause"]');
      proof.check("TV: data-last-sfx=applause (second pad)", true);
    });

    await proof.step("GM show controls: start show, pause, back to lobby, unstick", async () => {
      await gm.getByRole("button", { name: "🚀 START SHOW →" }).click();
      await waitTv('[data-phase="act-1-receipts"]');
      await tv.getByTestId("tv-stage-card").getByText("Act 1: Receipts! — Coming in Phase 3").waitFor();
      proof.check("TV: phase act-1-receipts shows the `🚀 Act 1: Receipts! — Coming in Phase 3` card", true);
      await gm.getByRole("button", { name: "⏸ PAUSE" }).click();
      await tv.getByText("⏸ Paused by the Game Master").waitFor();
      proof.check("TV: paused banner", (await tvAttr("data-paused")) === "true");
      await shot(tv, "tv-stage-paused");
      proof.check("phone 2 stays connected during the show", (await phone2.getByText("● Live").count()) === 1);
      await gm.getByRole("button", { name: "▶️ RESUME" }).click();
      await gm.getByRole("button", { name: "← BACK TO LOBBY" }).click();
      await waitTv('[data-phase="lobby"][data-paused="false"]');
      proof.check("TV: back to lobby, unpaused", (await tv.getByTestId("tv-stage-card").count()) === 0);
      await gm.getByRole("button", { name: "🌀 Unstick All" }).click();
      await tv.locator(".rr-tv-toast", { hasText: "parachutes" }).waitFor();
      proof.check("TV chaos feed: unstick-all parachutes everyone", true);
    });

    await proof.step("GM kicks the guest", async () => {
      const guestId = (await roomInfo(s)).players.find((p) => p.isGuest && p.name === GUEST)?.memberId;
      proof.check("server: guest seat exists before the kick", !!guestId, guestId);
      await gm.getByRole("button", { name: `Kick ${GUEST}` }).click();
      await tv.locator(".rr-tv-seat.is-guest", { hasText: GUEST }).waitFor({ state: "detached" });
      await gm.locator(".rr-gm-row.is-guest", { hasText: GUEST }).waitFor({ state: "detached" });
      proof.check("TV + GM: guest removed from both rosters", true);
      await phone1.getByTestId("play-kicked").waitFor();
      proof.check("phone 1 (the guest): kicked back to the picker by the GM", /Removed by Game Master/.test(await phone1.getByTestId("play-kicked").innerText()));
      proof.check("server: guest seat gone", !(await roomInfo(s)).players.some((p) => p.memberId === guestId));
      await shot(gm, "gm-after-kick");
    });

    await proof.step("walking off the island: fast fall, POOF!, respawn drop onto the deck", async () => {
      const pos = () => tv.evaluate((id) => window.__rrLobby?.positions?.[id] ?? null, kai.member.id);
      const falls = async () => (await tv.evaluate(() => window.__rrLobby?.falls ?? [])).filter((f) => f.id === kai.member.id);
      const before = (await falls()).length;
      // Walk to the front-left deck, then straight off the +z edge (deck ends at z 6.8).
      for (let i = 0; i < 300; i++) {
        const p = await pos();
        if (p && Math.hypot(-2.4 - p[0], 5.2 - p[2]) < 0.5 && p[1] > -0.1) break;
        if (p) kaiSeat.steer(-2.4 - p[0], 5.2 - p[2]);
        await sleep(40);
      }
      kaiSeat.steer(0, 1);
      const fall = await until(async () => ((await falls()).length > before ? (await falls()).at(-1) : null), { what: "POOF! + respawn landing", timeout: 20_000 });
      kaiSeat.send({ type: "move", x: 0, y: 0 });
      const landed = await pos();
      proof.check("TV: the faller POOF!ed and landed back on the deck", !!landed && landed[1] > -0.1 && landed[1] < 1.5 && Math.abs(landed[2]) < 6.8, { fall, landed: landed?.map((v) => +v.toFixed(2)) });
      await shot(tv, "tv-after-poof");
    });

    await proof.step("no console errors or page errors on any page", async () => {
      proof.check("zero console errors / page errors across /tv, both /play phones and /gm", errors.length === 0, errors.slice(0, 5));
    });
  } finally {
    kaiSeat?.close();
    for (const [name, lines] of Object.entries(logs)) fs.writeFileSync(proof.file(`console-${name}.log`), lines.join("\n") + "\n");
    await browser.close();
  }
  return proof.finish({ joinUrl, aliceId: alice.member.id, bobId: bob.member.id });
}
