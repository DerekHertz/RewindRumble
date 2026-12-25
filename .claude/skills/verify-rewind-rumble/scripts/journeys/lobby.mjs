// Journey: Phase 2B live lobby — /tv (3D island + physical QR slab), two /play phones and the /gm remote,
// all on the GM port against the real Rust server's /ws/room + /ws/gm.
import fs from "node:fs";
import { loadStageGeometry } from "./stage-geometry.mjs";
import { clearLanes, worldBodies } from "./walker.mjs";
import { Proof, checkSceneGpu, decodeQrPng, gmUrl, GpuFailure, guardGpu, http, isHeaded, launchChromium, renderImage, setupMember, sleep, submitUrl, until, watchGpuContext } from "../lib.mjs";

const TV_VIEWPORT = { width: 1280, height: 720 };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

const roomInfo = async (s) => (await http(gmUrl(s, "/api/room/info"))).json;
/**
 * The phone's connection pill (`LiveBadge`, `[data-testid="play-net"]`) reads `● Live` until the first heartbeat
 * pong, then `📶 NN ms`; `○ Reconnecting` (class `is-off`) means the socket is down. Connected = either live label, not off.
 */
const phoneConnected = async (phone) => {
  const badge = phone.getByTestId("play-net");
  if ((await badge.count()) !== 1) return false;
  const off = ((await badge.getAttribute("class")) ?? "").split(/\s+/).includes("is-off");
  const text = (await badge.innerText()).trim();
  return !off && (/^● Live$/.test(text) || /^📶 \d+ ms(\s|$)/.test(text));
};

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
        ws.send(JSON.stringify({ type: "set-phase", phase: "lobby" }));
        ws.send(JSON.stringify({ type: "set-paused", paused: false }));
        ws.send(JSON.stringify({ type: "set-tv-muted", muted: false }));
      };
      let unsnapped = false;
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        // The QR snap carries the room version it is made against (the opening snapshot's).
        if (msg.type === "snapshot" && msg.room.qrSnapped && !unsnapped) {
          unsnapped = true;
          ws.send(JSON.stringify({ type: "set-qr-snapped", snapped: false, expectVersion: msg.room.roomVersion }));
        }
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

/**
 * Closed-loop walk of `seat` to world (x, z) within `tol`; stops the stick on arrival, or as soon as `stop(p)`
 * holds (e.g. the jump pad threw the chibi into the air: its arc is solved, steering would only bend it).
 */
async function walkTo(tv, seat, memberId, x, z, tol = 0.35, stop = () => false) {
  const pos = () => tv.evaluate((id) => window.__rrLobby?.positions?.[id] ?? null, memberId);
  for (let i = 0; i < 300; i++) {
    const p = await pos();
    if (p && (Math.hypot(x - p[0], z - p[2]) < tol || stop(p))) break;
    if (p) seat.steer(x - p[0], z - p[2]);
    await sleep(40);
  }
  seat.send({ type: "move", x: 0, y: 0 });
  return pos();
}

/**
 * Walk onto the deck's back-right jump pad (layout.ts JUMP_PAD, 4.05, −4.05): it BOINGs the chibi onto the QR slab.
 * Steering stops at take-off, then this waits on state, not a timer: `hopOutcome` "aboard" or "missed".
 */
async function hopOntoSlab(tv, seat, memberId) {
  await walkTo(tv, seat, memberId, 2.6, -2.6);
  await walkTo(tv, seat, memberId, 4.05, -4.05, 0.4, (p) => p[1] > 2);
  let sample = null;
  const outcome = await until(async () => hopOutcome((sample = await sampleSlab(tv, memberId)), memberId), { what: "the hop lands on the slab or settles back on the deck", timeout: 15_000, interval: 100 }).catch((e) => {
    if (e instanceof GpuFailure) throw e;
    return "unsettled";
  });
  return { outcome, sample };
}

/**
 * One TV frame, read in ONE `page.evaluate`: the 👑 crown's text, the member it names (`data-monarch`) and the
 * rider set it was picked from (`data-slab-riders`, same React render), the scene's latest rider decision with the
 * positions it judged (`__rrLobby.slab`, the TV's own rule with the slab's live bob), and `memberId`'s body: position,
 * ground gap (`air`), velocity and POOF! count. Every verdict below reads one sample, never two reads stitched.
 */
export const sampleSlab = (tv, memberId) =>
  tv.evaluate((id) => {
    const el = document.querySelector('[data-testid="tv-monarch"]');
    const hook = window.__rrLobby;
    const me = hook?.inspect?.(id) ?? null;
    const p = hook?.positions?.[id];
    return {
      crown: el?.textContent ?? "",
      monarch: el?.getAttribute("data-monarch") ?? "",
      riders: (el?.getAttribute("data-slab-riders") ?? "").split(" ").filter(Boolean),
      judged: hook?.slab ? JSON.parse(JSON.stringify(hook.slab)) : null,
      me: p && me ? { p: [...p], air: me.air, vel: me.vel ?? [0, 0, 0] } : null,
      falls: (hook?.falls ?? []).filter((f) => f.id === id).length,
    };
  }, memberId);

/** Standing on something and not going anywhere (the slab's bob moves a rider ≤ 0.16 u/s). */
export const settled = (me) => !!me && me.air < 0.1 && Math.hypot(...me.vel) < 0.3;

/**
 * Where a hop onto the slab ended, from one sample: "aboard" once the newcomer stands still and the TV counts it a
 * rider (its scene decision AND the crown's rider set); "missed" once it stands still somewhere the TV judged, at that
 * very spot, not riding (a miss falls off, POOF!s and lands back on the deck); null while it is still in the air.
 */
export function hopOutcome(sample, memberId) {
  const { me, judged, riders } = sample;
  if (!settled(me) || !judged) return null;
  if (judged.riders.includes(memberId)) return riders.includes(memberId) ? "aboard" : null;
  const at = judged.positions[memberId];
  return at && Math.hypot(at[0] - me.p[0], at[1] - me.p[1], at[2] - me.p[2]) < 0.05 ? "missed" : null;
}

/**
 * The 👑 crown goes to the slab's LONGEST rider, so a chibi aboard before the newcomer may legitimately keep it.
 * "On the slab" is the TV's own decision, never re-derived here: the crown's rider set (`data-slab-riders`), current
 * with the scene's latest decision. Passes when the newcomer rides and the crown names a rider; a crown naming anyone
 * the TV does not count aboard, a name that is not its `data-monarch`, or nobody, fails. `names`: memberId → name.
 */
export function monarchVerdict(sample, { names, newcomerId }) {
  const { crown, monarch, riders, judged } = sample;
  const crowned = /Monarch:\s*(.+?)\s*$/s.exec(crown)?.[1] ?? null;
  const current = !!judged && judged.riders.length === riders.length && judged.riders.every((id) => riders.includes(id));
  const ok = current && riders.includes(newcomerId) && riders.includes(monarch) && crowned !== null && crowned === names[monarch];
  const at = (id) => judged?.positions[id]?.map((v) => +v.toFixed(2)) ?? null;
  return { ok, key: `${riders.join(",")}>${monarch}`, crowned, riders: riders.map((id) => names[id] ?? id), at: Object.fromEntries(riders.map((id) => [names[id] ?? id, at(id)])) };
}

/**
 * Polls `read()` (one atomic sample each) until `judge` passes on two samples in a row with the same decision, or
 * the deadline; returns the last verdict, `ok` only when it was steady (a GPU loss still aborts the journey).
 */
export async function steadyVerdict(read, judge, { timeout = 5000, interval = 150, what = "a steady verdict" } = {}) {
  let prev = null;
  let last = null;
  const steady = await until(
    async () => {
      last = judge(await read());
      const agreed = last.ok && !!prev?.ok && prev.key === last.key;
      prev = last;
      return agreed;
    },
    { timeout, interval, what },
  ).catch((e) => {
    if (e instanceof GpuFailure) throw e;
    return false;
  });
  return { ...last, ok: steady };
}

/**
 * The east-lip run-up lanes (world z), all landing on the cloud ledge (layout.ts CLOUD_LEDGE z −2.3 ± 1.4) and clear
 * of the jump pad. Another chibi or a toy left in a lane is a wall: footing.ts plants a body a walker shoves toward
 * the deck's brink, so the run-up must pick a lane nothing stands in (walker.mjs `clearLanes`).
 */
export const LIP_LANES = [-2.3, -1.3, -3.2];

const seatOnline = async (s, id) => (await roomInfo(s)).players.find((p) => p.memberId === id)?.connected === true;

export default async function lobby(s) {
  const proof = new Proof(s, "lobby");
  const gpuMemory = {};
  const stamp = Date.now().toString(36);
  const alice = await setupMember(s, `Lobby Lou ${stamp}`, "");
  const bob = await setupMember(s, `Lobby Bea ${stamp}`, "");
  const kai = await setupMember(s, `Lobby Kai ${stamp}`, "");
  const GUEST = `Gus ${stamp}`.slice(0, 24);
  proof.note(`setup: members "${alice.member.name}", "${bob.member.name}" and "${kai.member.name}" created via GM API`);
  await resetRoom(s);
  proof.note("setup: live room reset to lobby / unpaused / TV unmuted / QR in 3D via /ws/gm");

  // Chibi and toy footprints for the east-lip run-up lanes, read from the sets' own exports.
  const geo = await loadStageGeometry();
  const lobbyToyRadii = geo.toyRadii("lobby");
  const { browser, executablePath } = await launchChromium();
  proof.note(`browser: ${executablePath} ${browser.version()} (headless=${!isHeaded()})`);
  const logs = { tv: [], phone1: [], phone2: [], gm: [] };
  const errors = [];
  /** Every room message each page sent over its sockets, in order (what the phone really told the server). */
  const sent = { tv: [], phone1: [], phone2: [], gm: [] };
  /** The /tv page's WebGL-loss watcher, scoped to this journey's TV page. */
  let gpuWatch = null;
  const open = async (name, opts) => {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    if (name === "tv") gpuWatch = await watchGpuContext(page, "/tv");
    page.on("websocket", (ws) =>
      ws.on("framesent", (f) => {
        try {
          sent[name].push(JSON.parse(typeof f.payload === "string" ? f.payload : f.payload.toString()));
        } catch {}
      }),
    );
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
  // Count buffer sources that start a *decoded* clip (recorded SFX), not the synth's noise buffers.
  await tv.addInitScript(() => {
    const decoded = new WeakSet();
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = function (...args) {
      return decode.apply(this, args).then((b) => (decoded.add(b), b));
    };
    const start = AudioBufferSourceNode.prototype.start;
    window.__rrClipStarts = [];
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer && decoded.has(this.buffer)) window.__rrClipStarts.push(Math.round(this.buffer.duration * 1000));
      return start.apply(this, args);
    };
  });
  const tvClipFiles = [];
  tv.on("response", (r) => {
    if (/\/assets\/(toot|rip|honk|rimshot|airhorn|dramatic|applause)-.*\.mp3$/.test(r.url())) tvClipFiles.push(r.status());
  });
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
  const waitTv = (selector, timeout = 15_000) => guardGpu(tv.locator(`[data-testid="tv-lobby"]${selector}`).waitFor({ timeout }));
  let joinUrl = "";
  let kaiSeat = null;

  try {
    await proof.step("/tv renders the 3D lobby with the live join QR", async () => {
      joinUrl = (await roomInfo(s)).joinUrl;
      proof.check("GET /api/room/info joinUrl is this run's GM port /play", joinUrl === gmUrl(s, "/play"), joinUrl);
      // `?verify=1`: the TV publishes its test-only slab rider snapshot (`__rrLobby.slab`) only when asked.
      await tv.goto(gmUrl(s, "/tv?verify=1"));
      await waitTv('[data-scene="ready"]', 45_000);
      proof.check("TV: WebGL scene is up (data-webgl=ok, Rapier physics ready)", (await tvAttr("data-webgl")) === "ok");
      await checkSceneGpu(proof, tv, "TV");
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

    await proof.step("all thirteen loose props rest on the deck at load; the party die sits front-right in view", async () => {
      const props = await tv.evaluate(() => window.__rrLobby?.props ?? []);
      const onDeck = props.filter((p) => p && p[1] > 0 && p[1] < 4.2 && p[0] > -6.3 && p[0] < 5.3 && p[2] > -5.3 && p[2] < 8.5);
      proof.check("TV: 13 prop bodies, all resting on the deck", props.length === 13 && onDeck.length === 13, props.map((p) => p?.map((v) => +v.toFixed(2))));
      const die = props[4];
      proof.check("TV: the party die rests front-right of the open deck (≈ 4.15, 2.75), not behind the crowd", !!die && die[0] > 3 && die[2] > 1.8, die?.map((v) => +v.toFixed(2)));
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
      const bar = phone1.getByTestId("play-drop-bar");
      const barStyle = await bar.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { position: cs.position, bottom: cs.bottom, bg: cs.backgroundColor, borderTop: cs.borderTopWidth };
      });
      proof.check(
        "phone 1: DROP IN sits in an opaque paper bar stuck to the bottom of the screen",
        barStyle.position === "sticky" && barStyle.bottom === "0px" && barStyle.bg === "rgb(255, 248, 238)" && barStyle.borderTop === "3px",
        barStyle,
      );
      // Every point across the bar hits the bar itself: no face card shows through or around the CTA.
      const covered = await bar.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const pts = [];
        for (let i = 0; i <= 10; i++) for (const y of [r.top + 1, r.top + r.height / 2, r.bottom - 1]) pts.push([r.left + 1 + ((r.width - 2) * i) / 10, y]);
        return pts.filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).length;
      });
      proof.check("phone 1: nothing peeks out behind the DROP IN bar (33 hit-test points)", covered === 0, { uncovered: covered });
      await phone1.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const clearance = await phone1.evaluate(() => {
        const bottoms = [...document.querySelectorAll(".rr-face-choice")].map((c) => c.getBoundingClientRect().bottom);
        return document.querySelector('[data-testid="play-drop-bar"]').getBoundingClientRect().top - Math.max(...bottoms);
      });
      proof.check("phone 1: scrolled to the end, the last row of faces sits fully above the bar", clearance > 0, { clearancePx: +clearance.toFixed(1) });
      await phone1.evaluate(() => window.scrollTo(0, 0));
      await shot(phone1, "phone1-face-picker");
      await phone1.getByRole("button", { name: `🚀 DROP IN AS ${alice.member.name.toUpperCase()}!` }).click();
      await phone1.getByTestId("play-controller").waitFor();
      proof.check("phone 1: controller shows the seat name + a live connection badge", (await phone1.getByTestId("play-name").innerText()) === alice.member.name && (await phoneConnected(phone1)));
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

    const alicePos = () => tv.evaluate((id) => window.__rrLobby?.positions?.[id] ?? null, alice.member.id);
    const dist = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[2] - b[2]) : Infinity);
    // Aim at the lower-right plaza lane, away from the drum, stairs and turntable.
    const towardLane = (p) => p ? [1.8 - p[0], 5.0 - p[2]] : [0, -1];
    // A running jump coasts after release. Measure uninterrupted flat ground along each unit direction.
    const safeRunway = (from, [dx, dz]) => {
      if (!from) return 0;
      for (let distance = 0.25; distance <= 6; distance += 0.25) {
        const x = from[0] + dx * distance;
        const z = from[2] + dz * distance;
        if (
          Math.hypot(x + 1.7, z - 2.8) > 6.6 || // plaza rim
          Math.hypot(x - 0.35, z - 1.95) <= 1.5 || // drum
          Math.hypot(x + 2.9, z - 8.1) <= 2.2 || // turntable
          Math.hypot(x + 0.35, z + 3.55) <= 1.6 || // cannon
          Math.hypot(x - 0.95, z + 3.15) <= 1.6 || // button
          Math.hypot(x - 4.05, z + 4.05) <= 2 || // jump pad
          (x < 0.9 && z < 4.5 && z > -4.6) // veranda and stairs
        ) return distance - 0.25;
      }
      return 6;
    };
    const rankDirections = (directions, [dx, dz]) => {
      const score = ([x, z]) => x * dx + z * dz;
      return Object.keys(directions).sort((a, b) => score(directions[b]) - score(directions[a]));
    };
    // The pad's screen axes run diagonally in world (x, z).
    const arrows = { up: [-1, -1], down: [1, 1], left: [-1, 1], right: [1, -1] };
    /** Chibi drift over `ms`, sampled after the stop has had `settle` ms to bleed off the run speed. */
    const drift = async (settle = 450, ms = 700) => {
      await sleep(settle);
      const driftFrom = await alicePos();
      await sleep(ms);
      const driftTo = await alicePos();
      return { d: dist(driftFrom, driftTo), driftFrom, driftTo };
    };

    await proof.step("the Simple | Full pill: exactly two radios, `Buttons:` outside it, arrow keys switch, dark focus ring", async () => {
      const group = phone2.getByRole("radiogroup", { name: "Buttons:" });
      proof.check("phone 2: radiogroup named by the `Buttons:` caption holds exactly two radios", (await group.getByRole("radio").count()) === 2);
      const inside = await group.evaluate((el) => el.textContent.includes("Buttons"));
      const caption = await phone2.locator(".rr-mode-row > .rr-mode-label").boundingBox();
      const pill = await group.boundingBox();
      proof.check("phone 2: `Buttons:` sits outside the pill border, to its left", !inside && !!caption && !!pill && caption.x + caption.width <= pill.x, { caption, pill });
      await group.getByRole("radio", { name: "Full", checked: true }).focus();
      await phone2.keyboard.press("ArrowLeft");
      await phone2.locator('[data-testid="play-controller"][data-mode="simple"]').waitFor();
      const focused = await phone2.evaluate(() => ({ label: document.activeElement?.textContent, outline: getComputedStyle(document.activeElement).outlineColor, width: getComputedStyle(document.activeElement).outlineWidth }));
      proof.check("phone 2: ArrowLeft switches Full → Simple and moves focus to Simple", focused.label === "Simple");
      proof.check("phone 2: keyboard focus ring is deep royal blue #1E4578 (9.6:1 on white), 4 px", focused.outline === "rgb(30, 69, 120)" && focused.width === "4px", focused);
      await shot(phone2, "phone2-mode-focus");
      await phone2.keyboard.press("ArrowRight");
      await phone2.getByTestId("play-move-ring").waitFor();
      proof.check("phone 2: ArrowRight switches back to Full", (await phone2.evaluate(() => document.activeElement?.textContent)) === "Full");
    });

    await proof.step("switching Full → Simple mid-drag stops the chibi at once (no stale steering)", async () => {
      const ring = await phone2.getByTestId("play-move-ring").boundingBox();
      const cx = ring.x + ring.width / 2;
      const cy = ring.y + ring.height / 2;
      const pre = await alicePos();
      const [dx, dz] = towardLane(pre);
      const sx = dx - dz;
      const sy = -dx - dz;
      const l = Math.hypot(sx, sy);
      await phone2.mouse.move(cx, cy);
      await phone2.mouse.down();
      await phone2.mouse.move(cx + (l ? sx / l : 1) * ring.width * 0.4, cy - (l ? sy / l : 0) * ring.height * 0.4, { steps: 4 });
      await sleep(250);
      const start = await alicePos();
      // The finger is still on the ring when the controller flips (a second finger taps Simple).
      await phone2.evaluate(() => document.querySelector('[data-mode-option="simple"]').click());
      await phone2.locator('[data-testid="play-controller"][data-mode="simple"]').waitFor();
      const { d, driftFrom, driftTo } = await drift();
      await phone2.mouse.up();
      proof.check("TV: the ring drag was steering the chibi before the switch", dist(pre, start) > 0.2, { ranBeforeSwitch: +dist(pre, start).toFixed(2) });
      proof.check("TV: after the mid-drag switch the chibi stands still while the old finger is still down", d < 0.2, { driftFrom, driftTo, driftOver700ms: +d.toFixed(3) });
      await phone2.getByRole("radio", { name: "Full" }).click();
      await phone2.getByTestId("play-move-ring").waitFor();
    });

    await proof.step("phone 2 Simple Mode: big arrow pad walks, giant HONK! honks on the TV, the phone remembers it", async () => {
      await phone2.getByRole("radio", { name: "Simple" }).click();
      const ctl = phone2.getByTestId("play-controller");
      await phone2.locator('[data-testid="play-controller"][data-mode="simple"]').waitFor();
      const hidden = (await phone2.getByRole("button", { name: "🎩 Swap Hat" }).count()) + (await phone2.getByTestId("play-toot").count()) + (await phone2.getByTestId("play-move-ring").count());
      proof.check("phone 2: Simple shows the 4-arrow pad + JUMP! + HONK! and hides Swap Hat, POP, TOOT! and the ring", hidden === 0 && (await phone2.getByTestId("play-simple-pad").getByRole("button").count()) === 4);
      const up = phone2.getByRole("button", { name: "Walk up" });
      const font = await up.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      const upBox = await up.boundingBox();
      proof.check("phone 2: pad targets ≥ 64 px with ≥ 20 px labels", upBox.width >= 64 && upBox.height >= 64 && font >= 20, { w: upBox.width, h: upBox.height, font });
      const before = await alicePos();
      const ranked = rankDirections(arrows, towardLane(before)).slice(0, 2);
      let arrow, after, moved = 0;
      const tried = [];
      for (arrow of ranked) {
        const from = await alicePos();
        const box = await phone2.getByRole("button", { name: `Walk ${arrow}` }).boundingBox();
        await phone2.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await phone2.mouse.down();
        // Stop short of the drum if the preceding drag already reached the lane.
        await sleep(Math.hypot(...towardLane(from)) < 1 ? 250 : 700);
        await phone2.mouse.up();
        await sleep(600);
        after = await alicePos();
        moved = from && after ? Math.hypot(after[0] - from[0], after[2] - from[2]) : 0;
        tried.push({ arrow, moved: +moved.toFixed(2) });
        if (moved > 0.5) break;
      }
      proof.check("TV: holding an arrow on the pad walks the chibi", moved > 0.5, { tried, before: before?.map((v) => +v.toFixed(2)), after: after?.map((v) => +v.toFixed(2)) });
      // Interruptions that never deliver a pointerup: the window blurs, then the tab is hidden.
      for (const [what, interrupt] of [
        ["window blur", () => phone2.evaluate(() => window.dispatchEvent(new Event("blur")))],
        [
          "visibilitychange → hidden",
          () =>
            phone2.evaluate(() => {
              Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
              document.dispatchEvent(new Event("visibilitychange"));
              delete document.visibilityState;
            }),
        ],
      ]) {
        const [direction] = rankDirections(arrows, towardLane(await alicePos()));
        const dbox = await phone2.getByRole("button", { name: `Walk ${direction}` }).boundingBox();
        await phone2.mouse.move(dbox.x + dbox.width / 2, dbox.y + dbox.height / 2);
        await phone2.mouse.down();
        await sleep(250);
        await interrupt();
        const { d, driftFrom, driftTo } = await drift();
        const lit = await phone2.locator(".rr-pad-btn.is-held").count();
        await phone2.mouse.up();
        proof.check(`TV: ${what} mid-hold releases steering: the chibi stops while the finger is still down`, d < 0.2 && lit === 0, { driftFrom, driftTo, driftOver700ms: +d.toFixed(3), heldArrowsLit: lit });
      }
      await phone2.getByRole("button", { name: "📢 HONK!" }).click();
      await tv.locator(".rr-tv-toast", { hasText: "honked" }).waitFor();
      proof.check("TV chaos feed: `📢 … honked!` from the giant HONK! button", true);
      proof.check("phone 2: the choice is stored on the phone", (await phone2.evaluate(() => localStorage.getItem("rr-play-mode"))) === "simple");
      await shot(phone2, "phone2-simple-mode");
      const previous = phone2.viewportSize();
      const fit = async mode => {
        for (const height of [560, 640]) {
          await phone2.setViewportSize({ width: 360, height });
          const ok = await ctl.evaluate(el => {
            const buttons = el.querySelectorAll(".rr-simple-actions button, .rr-chaos-bar button");
            return el.scrollHeight <= el.clientHeight && el.getBoundingClientRect().bottom <= innerHeight &&
              [...buttons].every(b => b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight &&
                (!b.closest(".rr-simple-actions") || (b.offsetHeight >= 64 && b.offsetWidth >= 100)));
          });
          proof.check(`${mode} actions fit 360x${height}`, ok);
        }
      };
      await fit("Simple");
      const lobby = tv.getByTestId("tv-lobby");
      const count = Number(await lobby.getAttribute("data-tomato-count"));
      await phone2.getByTestId("play-tomato").click();
      await tv.locator(".rr-tv-toast", { hasText: "threw a tomato!" }).waitFor();
      proof.check("TV received the tomato and toasted it", Number(await lobby.getAttribute("data-tomato-count")) > count);
      await phone2.getByRole("radio", { name: "Full" }).click();
      await phone2.getByTestId("play-move-ring").waitFor();
      await fit("Full");
      if (previous) await phone2.setViewportSize(previous);
      proof.check("phone 2: Full brings back the ring and chaos bar", (await ctl.getAttribute("data-mode")) === "full");
    });

    await proof.step("phone 2 keyboard: a WASD pair walks the chibi, Space jumps, releasing the keys stops it", async () => {
      // The preceding tomato can still be knocking the player across the veranda.
      const atRest = async () => {
        const { me } = await sampleSlab(tv, alice.member.id);
        return settled(me) ? me.p : null;
      };
      const before = await until(atRest, { what: "the player settles before keyboard input", interval: 40, timeout: 4000 });
      const pairs = { "KeyW+KeyD": [0, -1], "KeyS+KeyA": [0, 1], "KeyW+KeyA": [-1, 0], "KeyS+KeyD": [1, 0] };
      // Inside the veranda every runway scores zero. Break ties toward the open plaza, away from the furniture.
      const ranked = rankDirections(pairs, towardLane(before)).map((pair) => ({ pair, runway: safeRunway(before, pairs[pair]) }));
      ranked.sort((a, b) => b.runway - a.runway);
      const keys = ranked[0].pair.split("+");
      // Nothing interactive focused (the Full pill was just clicked): Space is the controller's jump.
      await phone2.evaluate(() => document.activeElement?.blur());
      for (const k of keys) await phone2.keyboard.down(k);
      await sleep(250);
      await phone2.keyboard.press("Space");
      for (const k of keys) await phone2.keyboard.up(k);
      let peak = before?.[1] ?? 0;
      for (let i = 0; i < 10; i++) {
        peak = Math.max(peak, (await alicePos())?.[1] ?? 0);
        await sleep(40);
      }
      const after = await alicePos();
      const moved = before && after ? Math.hypot(after[0] - before[0], after[2] - before[2]) : 0;
      proof.check("TV: holding a WASD pair on the phone walks the chibi", moved > 0.5, { keys, moved: +moved.toFixed(2), before: before?.map((v) => +v.toFixed(2)), after: after?.map((v) => +v.toFixed(2)) });
      proof.check("TV: Space on the phone makes the chibi jump", peak - (before?.[1] ?? 0) > 0.6, { rise: +(peak - (before?.[1] ?? 0)).toFixed(2) });
      // Require release on the TV even while airborne. Measure drift on the ground after the running jump.
      await until(() => tv.evaluate((id) => window.__rrLobby?.inspect?.(id)?.input.every((v) => v === 0), alice.member.id),
        { what: "the TV receives neutral steering", interval: 40, timeout: 500 });
      await until(atRest, { what: "the running jump lands and stops", interval: 40, timeout: 2500 });
      const { d, driftFrom, driftTo } = await drift();
      proof.check("TV: after the keys come up the chibi stands still", d < 0.2, { driftFrom, driftTo, driftOver700ms: +d.toFixed(3) });
    });

    await proof.step("phone 2 keyboard focus: Space presses a focused button, and an auto-repeat after blur never re-steers", async () => {
      const since = (i, type) => sent.phone2.slice(i).filter((m) => m.type === type);
      const walking = (i) => since(i, "move").filter((m) => m.x !== 0 || m.y !== 0);
      // Space on a focused Swap Hat swaps the hat (the button's own activation) and sends no jump.
      const swap = phone2.getByRole("button", { name: "🎩 Swap Hat" });
      await swap.focus();
      const hatBefore = await phone2.getByTestId("play-hat").innerText();
      let mark = sent.phone2.length;
      await phone2.keyboard.press("Space");
      const hatAfter = await until(async () => {
        const h = await phone2.getByTestId("play-hat").innerText();
        return h !== hatBefore ? h : null;
      }, { what: "hat swapped by Space", timeout: 3000 }).catch(() => null);
      await sleep(300);
      proof.check("phone 2: Space on a focused Swap Hat swaps the hat and sends NO jump", !!hatAfter && since(mark, "jump").length === 0, { hatBefore, hatAfter, jumps: since(mark, "jump").length });
      // Space on a focused JUMP! jumps exactly once (its keyboard click), not twice.
      await phone2.getByTestId("play-jump").focus();
      mark = sent.phone2.length;
      await phone2.keyboard.press("Space");
      await sleep(400);
      proof.check("phone 2: Space on a focused JUMP! sends exactly ONE jump", since(mark, "jump").length === 1, { jumps: since(mark, "jump").length });
      // Nothing focused: W held + Space walks and jumps once.
      await phone2.evaluate(() => document.activeElement?.blur());
      mark = sent.phone2.length;
      await phone2.keyboard.down("KeyW");
      await sleep(150);
      await phone2.keyboard.press("Space");
      await sleep(250);
      await phone2.keyboard.up("KeyW");
      proof.check("phone 2: with nothing focused, Space while holding W sends one jump and W walks", since(mark, "jump").length === 1 && walking(mark).length >= 1, { jumps: since(mark, "jump").length, walking: walking(mark).length });
      // D held → window blur (useReleaseWhenAway) → the key keeps auto-repeating: no move until a fresh press.
      await sleep(300);
      mark = sent.phone2.length;
      await phone2.keyboard.down("KeyD");
      await sleep(150);
      await phone2.evaluate(() => window.dispatchEvent(new Event("blur")));
      await sleep(150);
      const afterBlur = sent.phone2.length;
      for (let i = 0; i < 4; i++) {
        await phone2.keyboard.down("KeyD"); // already down: Playwright sends it with repeat = true
        await sleep(60);
      }
      await sleep(200);
      const repeatMoves = walking(afterBlur);
      await phone2.keyboard.up("KeyD");
      const sequence = since(mark, "move").map((m) => (m.x === 0 && m.y === 0 ? "stop" : "right"));
      proof.check("phone 2: D → blur sends right → stop, and repeat D keydowns after the blur send NO movement", sequence[0] === "right" && sequence.includes("stop") && repeatMoves.length === 0, { sequence, repeatMoves: repeatMoves.length });
      mark = sent.phone2.length;
      await phone2.keyboard.down("KeyD");
      await sleep(150);
      await phone2.keyboard.up("KeyD");
      proof.check("phone 2: a fresh D press walks again", walking(mark).length >= 1, since(mark, "move").length);
      await sleep(400);
    });

    await proof.step("a chibi walks onto the jump pad, BOINGs onto the QR slab and is crowned 👑 QR Moon Monarch", async () => {
      kaiSeat = await rawSeat(s, kai.member.id);
      await until(() => seatOnline(s, kai.member.id), { what: "Kai's seat online" });
      await until(async () => !!(await tv.evaluate((id) => window.__rrLobby?.positions?.[id], kai.member.id)), { what: "Kai's chibi spawned", timeout: 15_000 });
      const names = Object.fromEntries((await roomInfo(s)).players.map((p) => [p.memberId, p.name]));
      const sample = () => sampleSlab(tv, kai.member.id);
      let hop = null;
      for (let attempt = 1; attempt <= 3 && hop?.outcome !== "aboard"; attempt++) hop = { attempt, ...(await hopOntoSlab(tv, kaiSeat, kai.member.id)) };
      // Lou (phone 2) can wander up the jump pad during the keyboard steps and, aboard first, keep the crown.
      const v = await steadyVerdict(sample, (x) => monarchVerdict(x, { names, newcomerId: kai.member.id }), { what: "the crown names a chibi on the slab" });
      proof.check("TV: 👑 QR Moon Monarch names a chibi standing on the slab (the longest rider; Kai when alone)", v.ok, { crowned: v.crowned, riders: v.riders, at: v.at });
      proof.check("the chibi is standing on the slab (the TV's own rider rule)", hop?.outcome === "aboard", { attempts: hop?.attempt, outcome: hop?.outcome, landed: hop?.sample.me?.p.map((x) => +x.toFixed(2)) });
      await shot(tv, "tv-qr-moon-monarch");
      gpuMemory.before = await tv.evaluate(() => window.__rrLobby?.memory);
    });

    await proof.step("GM SNAP QR FLAT released inside the 330 ms wind-up: nobody is launched, the slab stops rumbling", async () => {
      const kaiPos = () => tv.evaluate((id) => window.__rrLobby?.positions?.[id] ?? null, kai.member.id);
      const before = await kaiPos();
      const yeetsBefore = Number(await tvAttr("data-yeet-count"));
      // Over the GM socket so on → off lands well inside the wind-up (two UI clicks can take longer than 330 ms).
      const ws = new WebSocket(gmUrl(s, "/ws/gm").replace("http:", "ws:"));
      // The opening snapshot gives the room version the two taps are made against (snap, then its release).
      const opening = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("/ws/gm sent no snapshot")), 5000);
        ws.onerror = () => reject(new Error("/ws/gm refused"));
        ws.onmessage = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.type === "snapshot") {
            clearTimeout(t);
            resolve(msg.room);
          }
        };
      });
      const t0 = Date.now();
      ws.send(JSON.stringify({ type: "set-qr-snapped", snapped: true, expectVersion: opening.roomVersion }));
      await sleep(120);
      ws.send(JSON.stringify({ type: "set-qr-snapped", snapped: false, expectVersion: opening.roomVersion + 1 }));
      const gapMs = Date.now() - t0;
      let peak = before?.[1] ?? 0;
      const end = Date.now() + 1800;
      while (Date.now() < end) {
        peak = Math.max(peak, (await kaiPos())?.[1] ?? 0);
        await sleep(30);
      }
      ws.close();
      const after = await kaiPos();
      const yeetBubbles = await tv.locator(".rr-tv-bubble", { hasText: "YEET!" }).count();
      const yeetToasts = await tv.locator(".rr-tv-toast", { hasText: "YEET!" }).count();
      const detail = { gapMs, before: before?.map((v) => +v.toFixed(2)), after: after?.map((v) => +v.toFixed(2)), rise: +(peak - (before?.[1] ?? 0)).toFixed(2), yeetBubbles, yeetToasts, yeets: `${yeetsBefore} → ${await tvAttr("data-yeet-count")}` };
      proof.check("TV: an aborted snap launches nobody (no YEET! bubble or toast, no launch arc, yeet count unchanged)", gapMs < 330 && yeetBubbles === 0 && yeetToasts === 0 && peak - (before?.[1] ?? 0) < 1.5 && Number(await tvAttr("data-yeet-count")) === yeetsBefore, detail);
      await waitTv('[data-qr-morph="chaos"]');
      const stillAboard = await until(async () => (hopOutcome(await sampleSlab(tv, kai.member.id), kai.member.id) === "aboard" ? true : null), { what: "the TV counts Kai aboard again", timeout: 5000, interval: 100 }).catch((e) => {
        if (e instanceof GpuFailure) throw e;
        return false;
      });
      proof.check("TV: the rider is still standing on the slab and the QR is back in 3D", stillAboard && (await tvAttr("data-qr-snapped")) === "false", detail);
    });

    await proof.step("GM SNAP QR FLAT → physical slab flies flat and scans; RELEASE restores 3D", async () => {
      const yeetsBefore = Number(await tvAttr("data-yeet-count"));
      await gm.getByRole("button", { name: "📸 SNAP QR FLAT" }).click();
      await waitTv('[data-qr-snapped="true"]');
      const shock = tv.locator(".rr-tv-bubble", { hasText: "😳" });
      const bubble = tv.locator(".rr-tv-bubble", { hasText: "YEET!" });
      await shock.first().waitFor({ state: "visible", timeout: 2000 });
      proof.check("TV: the slab rider gets a 😳 wind-up bubble before the launch", true);
      await bubble.first().waitFor({ state: "visible", timeout: 3000 });
      // On screen, not just in the DOM: the arc's apex can carry it above the frame for a moment.
      const onScreen = await until(
        async () => {
          const b = await bubble.first().boundingBox().catch(() => null);
          return b && b.y >= 0 && b.y + b.height <= TV_VIEWPORT.height && b.x >= 0 && b.x + b.width <= TV_VIEWPORT.width ? b : null;
        },
        { what: "YEET! bubble inside the TV frame", timeout: 1600, interval: 50 },
      ).catch(() => null);
      proof.check("TV: a 😱 YEET! speech bubble is on screen over the launched chibi while the QR is snapped", !!onScreen, onScreen && { x: Math.round(onScreen.x), y: Math.round(onScreen.y) });
      await shot(tv, "tv-yeet-action");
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

    await proof.step("GM soundboard: every pad reaches the TV and plays a recorded clip (issue #54)", async () => {
      // Unlocking TV audio is what decodes the clips, as on a real TV's first click.
      const unlock = tv.getByTestId("tv-unlock-sound");
      if (await unlock.isVisible()) await unlock.click();
      await tv.waitForFunction(() => performance.getEntriesByType("resource").filter((e) => /\.mp3$/.test(e.name) && !/music|forecast|funkorama|cabello|winner/i.test(e.name)).length >= 20, null, { timeout: 15_000 });
      const pads = [["💨 Toot", "toot"], ["💥 Mega Rip", "mega-rip"], ["🥁 Rimshot", "rimshot"], ["📯 Airhorn", "airhorn"], ["🚨 Dramatic", "dramatic"], ["👏 Applause", "applause"]];
      for (const [label, clip] of pads) {
        const before = await tv.evaluate(() => window.__rrClipStarts.length);
        await gm.getByRole("button", { name: label }).click();
        await waitTv(`[data-last-sfx="${clip}"]`);
        await tv.waitForFunction((n) => window.__rrClipStarts.length > n, before, { timeout: 5_000 });
        const ms = await tv.evaluate(() => window.__rrClipStarts.at(-1));
        proof.check(`TV: ${clip} pad started a decoded recorded clip`, ms > 0, `${ms} ms`);
      }
      proof.check("TV: every clip file it fetched answered 200", tvClipFiles.length > 0 && tvClipFiles.every((st) => st === 200), tvClipFiles);
    });

    await proof.step("GM Live Show Producer: start the show, pause, 2-tap Back to Lobby, unstick", async () => {
      const producer = gm.getByTestId("gm-producer");
      await producer.getByRole("button", { name: "🚀 START SHOW", exact: true }).click();
      await waitTv('[data-show-phase="act1_receipts"]');
      await tv.getByTestId("act1-stage").waitFor();
      const header = (await tv.getByTestId("tv-act-header").locator("h1").textContent())?.trim();
      proof.check("TV: START SHOW opens Act 1 · Receipts! on its own live stage (no `act ready` fallback)", header === "Act 1 · Receipts!" && (await tv.getByTestId("tv-act-ready").count()) === 0, header);
      await gm.locator('[data-testid="gm-producer"][data-show-phase="act1_receipts"]').waitFor();
      proof.check("GM: the producer's status strip shows the act", ((await gm.getByTestId("gm-show-title").textContent()) ?? "").includes("Act 1"));
      await gm.getByRole("button", { name: "⏸ PAUSE" }).click();
      await tv.getByText("⏸ Paused by the Game Master").waitFor();
      proof.check("TV: paused banner", (await tvAttr("data-paused")) === "true");
      await shot(tv, "tv-stage-paused");
      gpuMemory.act = await tv.evaluate(() => window.__rrLobby?.memory);
      proof.check("phone 2 stays connected during the show", (await phoneConnected(phone2)));
      await gm.getByRole("button", { name: "▶️ RESUME" }).click();
      const reset = producer.locator('[data-pace="reset"]');
      await reset.click();
      await reset.getByText("Tap again to reset the show").waitFor();
      proof.check("GM: the first Back to Lobby tap only arms the reset", (await tv.getByTestId("tv-lobby").getAttribute("data-show-phase")) === "act1_receipts");
      await reset.click();
      await waitTv('[data-show-phase="lobby"][data-paused="false"]');
      proof.check("TV: the second tap is back in the lobby, unpaused", (await tv.getByTestId("tv-act-stage").count()) === 0);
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
      // Walk to the front-left deck, then straight off the +z edge (past the curved rim).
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
      proof.check("TV: the faller POOF!ed and landed back on the deck", !!landed && landed[1] > -0.1 && landed[1] < 1.5 && Math.abs(landed[2]) < 7.3, { fall, landed: landed?.map((v) => +v.toFixed(2)) });
      await shot(tv, "tv-after-poof");
    });

    await proof.step("a chibi runs off the deck's east edge, lands on the puffy 3D cloud ledge and BOUNCES back up", async () => {
      const pos = () => tv.evaluate((id) => window.__rrLobby?.positions?.[id] ?? null, kai.member.id);
      const CROWN = 1.19;
      const onCloud = (p) => !!p && p[0] > 6.4 && p[0] < 10.4;
      // Every rendered frame's position, recorded in the page (polling over CDP is too coarse for a 0.6 s hop).
      const record = () =>
        tv.evaluate((id) => {
          const w = window;
          w.__rrCloudTrace = [];
          cancelAnimationFrame(w.__rrCloudRaf ?? 0);
          const tick = () => {
            const p = w.__rrLobby?.positions?.[id];
            if (p) w.__rrCloudTrace.push([performance.now(), p[0], p[1]]);
            w.__rrCloudRaf = requestAnimationFrame(tick);
          };
          tick();
        }, kai.member.id);
      const trace = () => tv.evaluate(() => (cancelAnimationFrame(window.__rrCloudRaf ?? 0), window.__rrCloudTrace ?? []));
      /** The first touchdown on the crown (falling into it, not rising past it), then the highest point in the 1.2 s after it. */
      const rebound = (samples) => {
        const hit = samples.findIndex(([, x, y], i) => i > 0 && onCloud([x, y]) && Math.abs(y - CROWN) < 0.2 && samples[i - 1][2] > y + 0.005);
        if (hit < 0) return null;
        const t0 = samples[hit][0];
        const after = samples.slice(hit).filter(([t]) => t - t0 <= 1200);
        const peak = Math.max(...after.map(([, , y]) => y));
        return { contactAt: +(t0 / 1000).toFixed(2), contactY: +samples[hit][2].toFixed(2), peakY: +peak.toFixed(2), rise: +(peak - CROWN).toFixed(2), frames: after.length };
      };
      const body = () => sampleSlab(tv, kai.member.id);
      /** Waits until Kai stands still on something (deck, cloud or a respawn landing): state, not a timer. */
      const standStill = (what) => until(async () => { const b = await body(); return settled(b.me) ? b : null; }, { what, timeout: 15_000, interval: 50 });
      await standStill("Kai stands still on the deck after the POOF! step");
      let rest = null;
      let hop = null;
      let lane = null;
      // Retry only a missed jump (Kai not resting on the cloud). A landing without a rebound is the result under test, not a retry.
      const bodiesNow = async () => worldBodies({ ...(await tv.evaluate(() => ({ positions: window.__rrLobby?.positions ?? {}, props: window.__rrLobby?.props ?? [] }))), selfId: kai.member.id, chibiR: geo.chibiR, propRadii: lobbyToyRadii });
      const fmt = (bodies) => JSON.stringify(bodies.map(({ p, r }) => [...p.map((v) => +v.toFixed(2)), +r.toFixed(2)]));
      const misses = [];
      const miss = (m) => (misses.push(m), proof.note(`cloud run-up retry: ${m}`));
      // Retry a run-up that never left the deck (a lane blocked on arrival, a body in the way) or a missed jump (Kai
      // not resting on the cloud). A landing without a rebound is the result under test, not a retry.
      for (let attempt = 1; attempt <= 4 && !(rest && onCloud(rest) && Math.abs(rest[1] - CROWN) < 0.4); attempt++) {
        // Clear path: a lane no other chibi's or toy's footprint reaches, approached without walking through anyone
        // (a bystander shoved to the brink plants its feet there).
        const from = (await body()).me?.p ?? null;
        const bodies = await bodiesNow();
        const lanes = clearLanes({ bodies, lanes: LIP_LANES, self: geo.chibiR, from });
        if (!lanes.length) {
          miss(`attempt ${attempt}: every lane blocked; bodies [x,y,z,r] ${fmt(bodies)}`);
          await sleep(1500);
          continue;
        }
        lane = lanes[0].z;
        proof.note(`cloud attempt ${attempt}: run-up lane z ${lane} (clear: ${lanes.map((l) => `${l.z}${l.approach.length ? " (approach through a body)" : ""}`).join(", ")}; bodies [x,y,z,r] ${fmt(bodies)})`);
        await walkTo(tv, kaiSeat, kai.member.id, 4.6, lane);
        const at = (await standStill("Kai stands still at the run-up spot")).me.p;
        // The walk there may have shoved someone into the lane: look again from where Kai actually stands.
        const still = clearLanes({ bodies: await bodiesNow(), lanes: [lane], self: geo.chibiR, x0: at[0] });
        if (Math.hypot(4.6 - at[0], lane - at[2]) > 0.5 || !still.length) {
          miss(`attempt ${attempt}: lane z ${lane} ${still.length ? "not reached" : "blocked on arrival"}, Kai at ${JSON.stringify(at.map((v) => +v.toFixed(2)))}; bodies [x,y,z,r] ${fmt(await bodiesNow())}`);
          continue;
        }
        await record();
        kaiSeat.send({ type: "move", x: 0.7071, y: -0.7071 }); // world +x
        // At 5.4 units/s the default 200 ms poll can skip the entire takeoff window (x 5.1 to 5.42).
        const lip = await until(async () => ((await pos())?.[0] ?? 0) > 5.1, { what: "Kai reaches the east lip", timeout: 4000, interval: 16 }).catch((e) => {
          if (e instanceof GpuFailure) throw e;
          return false;
        });
        if (!lip) {
          kaiSeat.send({ type: "move", x: 0, y: 0 });
          miss(`attempt ${attempt}: Kai never reached the east lip in lane z ${lane} from ${JSON.stringify(at.map((v) => +v.toFixed(2)))}, stopped at ${JSON.stringify((await pos())?.map((v) => +v.toFixed(2)))}; bodies [x,y,z,r] ${fmt(await bodiesNow())}`);
          await standStill("Kai stands still after a blocked run-up");
          continue;
        }
        kaiSeat.send({ type: "jump" });
        await until(async () => ((await pos())?.[0] ?? 0) > 7.6, { what: "Kai clears the gap", timeout: 4000, interval: 16 });
        kaiSeat.send({ type: "move", x: 0, y: 0 });
        // The bounces die down (or a miss falls, POOF!s and lands back on the deck): Kai stands still somewhere.
        rest = (await standStill("Kai settles")).me.p;
        hop = rebound(await trace());
      }
      // A plain landing never climbs back above the crown; the cloud's impulse (CLOUD_BOUNCE) throws it ~2+ up.
      proof.check("TV: right after touching the cloud crown the chibi rebounds well above it (peak ≥ crown + 1.0)", !!hop && hop.rise >= 1.0, hop ?? { misses });
      proof.check("TV: the chibi then rests on the cloud ledge (x ≈ 8.6 ± 2, top ≈ 1.19)", !!rest && onCloud(rest) && Math.abs(rest[1] - CROWN) < 0.4, rest?.map((v) => +v.toFixed(2)));
      await shot(tv, "tv-lobby-wide");
    });

    await proof.step("live /tv GPU budget holds: ≤ 65 draw calls, ≤ 75,000 triangles", async () => {
      await sleep(1200);
      const k = await tv.evaluate(() => window.__kit3d ?? null);
      proof.writeJson("tv-budget.json", k);
      gpuMemory.after = await tv.evaluate(() => window.__rrLobby?.memory);
      proof.writeJson("tv-memory.json", gpuMemory);
      proof.check("TV: __kit3d.maxCalls ≤ 65", !!k && k.maxCalls > 0 && k.maxCalls <= 65, k?.maxCalls);
      proof.check("TV: __kit3d.maxTriangles ≤ 75,000", !!k && k.maxTriangles > 0 && k.maxTriangles <= 75_000, k?.maxTriangles);
    });

    await proof.step("/tv kept its hardware WebGL context for the whole run (issue #58)", async () => {
      proof.check("TV: no WebGL context loss on /tv during the run", !gpuWatch.lost, gpuWatch.lost);
      await checkSceneGpu(proof, tv, "TV (end of run)");
    });

    await proof.step("D-35: lobby scrapbook is anonymous, GM-only and hidden behind the flat QR", async () => {
      const caption = "Beach day " + stamp;
      const form = new FormData();
      form.append("file", new Blob([await renderImage(scratch, "beach", "image/jpeg")], { type: "image/jpeg" }), "beach.jpg");
      form.append("caption", caption);
      const upload = await http(submitUrl(s, `/api/submit/${alice.token}/media`), { method: "POST", body: form });
      const id = upload.json?.id;
      if (upload.status !== 200 || !id) throw new Error("Scrapbook photo upload failed, HTTP " + upload.status);
      const media = gmUrl(s, "/api/gm/media/" + id);
      try {
        const tag = await http(media, {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify({ assignedAct: "scrapbook", status: "approved" }),
        });
        proof.check("GM assigned the photo to Scrapbook", tag.status === 200 && tag.json?.assignedAct === "scrapbook");
        const path = "/api/room/scrapbook";
        const list = await http(gmUrl(s, path));
        const photo = list.json?.photos?.find((p) => p.id === id);
        proof.check("GM list contains the photo and no member fields", list.status === 200 &&
          photo?.caption === caption && photo.url === `/api/room/media/${id}/file` && !/"member(Id|Name)"\s*:/.test(list.text));
        const guest = await http(submitUrl(s, path));
        proof.check("Guest listener has no scrapbook route", guest.status === 404, guest.status);

        // The reel fetches on entering the lobby. Re-enter through the producer without reloading the TV.
        const producer = gm.getByTestId("gm-producer");
        await producer.getByRole("button", { name: /START SHOW/ }).click();
        await waitTv('[data-show-phase="act1_receipts"]');
        await tv.getByTestId("act1-stage").waitFor();
        const reset = producer.locator('[data-pace="reset"]');
        await reset.click();
        await reset.getByText("Tap again to reset the show").waitFor();
        const requested = tv.waitForResponse(gmUrl(s, photo.url + "?w=1600"));
        await reset.click();
        const response = await requested;
        await waitTv('[data-show-phase="lobby"][data-qr-snapped="false"]');
        const reel = tv.getByTestId("tv-scrapbook");
        const image = reel.locator('img[src^="blob:"]');
        await image.waitFor();
        await image.evaluate((img) => img.decode());
        const shown = await image.evaluate(async (img) => Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer())));
        proof.check("TV decoded the Blob from the seeded 1600px request", response.ok() && (await response.body()).equals(Buffer.from(shown)));
        proof.check("TV shows the seeded photo with its caption", await reel.isVisible() && await reel.locator("figcaption").innerText() === caption);
        await shot(tv, "tv-scrapbook");
        const disposal = await image.evaluateHandle((img) => {
          const src = img.src;
          const revoke = URL.revokeObjectURL;
          const record = { revoked: false };
          URL.revokeObjectURL = (url) => {
            revoke.call(URL, url);
            if (url === src) {
              record.revoked = true;
              URL.revokeObjectURL = revoke;
            }
          };
          return record;
        });
        await gm.getByRole("button", { name: /SNAP QR FLAT/ }).click();
        await waitTv('[data-qr-snapped="true"]');
        await reel.waitFor({ state: "hidden" });
        await waitTv('[data-qr-morph="flat"]');
        proof.check("Snapped QR hides the reel", await tvAttr("data-qr-snapped") === "true" && await reel.isHidden());
        proof.check("Unmounting the reel revokes the displayed Blob URL", await disposal.evaluate((record) => record.revoked));
        await gm.getByRole("button", { name: /RELEASE 3D QR/ }).click();
        await waitTv('[data-qr-snapped="false"][data-qr-morph="chaos"]');
        await reel.waitFor();
      } finally {
        const removed = await http(media, { method: "DELETE" });
        proof.check("Removed the temporary scrapbook photo", removed.status === 200 || removed.status === 204);
      }
    });

    await proof.step("no console errors or page errors on any page", async () => {
      proof.check("zero console errors / page errors across /tv, both /play phones and /gm", errors.length === 0, errors.slice(0, 5));
    });
  } catch (e) {
    // A software renderer or a lost GPU context stops the journey: no more steps on a dead scene.
    if (!(e instanceof GpuFailure)) throw e;
    proof.note(`aborted: ${e.message}`);
  } finally {
    gpuWatch?.dispose();
    kaiSeat?.close();
    for (const [name, lines] of Object.entries(logs)) fs.writeFileSync(proof.file(`console-${name}.log`), lines.join("\n") + "\n");
    await browser.close();
  }
  return proof.finish({ joinUrl, aliceId: alice.member.id, bobId: bob.member.id });
}
