// Journey: the whole live show — Lobby → Acts 1–5 → 2026 Wrapped Awards → Back to Lobby — on one /tv, two /play
// phones (Simple + Full) and the /gm Live Show Producer, all on the GM port against the real Rust show engine.
import fs from "node:fs";
import { Proof, checkSceneGpu, decodeQrPng, gmUrl, GpuFailure, guardGpu, http, isHeaded, launchChromium, overview, sleep, until, watchGpuContext } from "../lib.mjs";
import { loadStageGeometry } from "./stage-geometry.mjs";
import { inShutterZone, LipRun, secondPressDeadline, Walker, worldBodies } from "./walker.mjs";

const TV_VIEWPORT = { width: 1280, height: 720 };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
/** D-17 GPU budget for `/tv`, across every act. */
const BUDGET = { calls: 65, triangles: 75_000 };
/** Demo Family seats the phones take (`content/demo/family.json`). */
const SIMPLE_SEAT = { id: "grandma-rose", name: "Nana" };
const FULL_SEAT = { id: "cousin-sam", name: "Sam" };
/** Every Demo Family member (`content/demo/family.json`), each with a 5×5 card in `content/demo/bingo.json`. */
const DEMO_IDS = ["grandma-rose", "grandpa-hal", "mom-claire", "dad-dave", "aunt-maya", "uncle-leo", "cousin-sam", "cousin-zoe"];

/** D-22: the rest of the Demo Family plus 20 guests ride along as raw `/ws/room` bots → 28 players on the TV. */
const BOT_SEATS = DEMO_IDS.filter((id) => id !== SIMPLE_SEAT.id && id !== FULL_SEAT.id);
const BOT_GUESTS = 20;
/** Fictional extended-family names for the guest bots, so README screenshots never show placeholder "Bot N" names. */
const GUEST_NAMES = ["Cousin Ana", "Uncle Ray", "Auntie Bea", "Cousin Kai", "Nana Lou", "Cousin Mia", "Uncle Gus", "Auntie Pam", "Cousin Eli", "Papa Joe", "Cousin Ivy", "Uncle Sal", "Auntie Dot", "Cousin Max", "Gramps Al", "Cousin Lia", "Uncle Ned", "Auntie Flo", "Cousin Teo", "Baby Rue"];
const CROWD = 2 + BOT_SEATS.length + BOT_GUESTS;
/** PR #176 review: how far a settled Hot Seat chibi may stand from its reserved spot (choreo.ts `HOME_SLACK`). */
const HOT_SEAT_HOME_SLACK = 0.6;
/** A chibi resting on the deck reads y ≈ 0.24 (Island.tsx `DECK_TOP`); one standing on a head is far above this. */
const DECK_REST_MAX_Y = 0.24 + 0.1;
const HOT_SEAT_SETTLED = "PR #176 review /tv: before the Hot Seat reveal every live-pick chibi is settled on its own pad's reserved spot (not shoved off, not on a head)";
/** In a Sync Squad with one of the journey's phones, the bots wait for the phone's real gesture first. */
const PHONE_SEAT_IDS = [SIMPLE_SEAT.id, FULL_SEAT.id];

/**
 * After any show version bump the GM's pacing buttons ignore taps for 700ms (`data-pace-locked`),
 * so a scripted tap right after another GM action (the Auto-advance switch) would be swallowed. Tap once the
 * lockout has cleared, like a person who waits for the greyed-out button to light back up. A lockout that never
 * clears fails the journey here (a click on a locked button would be swallowed and fail somewhere far less clear).
 * Any other failure (a closed page, a broken locator) is rethrown as itself.
 */
export async function paceTap(producer, label, { lockTimeout = 5_000 } = {}) {
  const group = producer.getByRole("group", { name: "Pacing" });
  const what = "GM pacing lockout clears";
  await sleep(150);
  try {
    await until(async () => ((await group.locator("[data-pace-locked]").count()) === 0 ? true : null), { what, timeout: lockTimeout });
  } catch (err) {
    if (err?.message !== `timed out waiting for ${what}`) throw err;
    throw new Error(`GM pacing button "${label}" is still locked (data-pace-locked) after ${lockTimeout}ms; refusing to tap a locked button`, { cause: err });
  }
  await group.getByRole("button", { name: label, exact: true }).click();
}

const roomInfo = async (s) => (await http(gmUrl(s, "/api/room/info"))).json;

/** DER-77: `seat` holds one of the two buzzers (`faceoffGoldSeatId` / `faceoffCoralSeatId`) on a Feud or Jeopardy view. */
export const isRep = (view, seat) => !!seat && (view?.faceoffGoldSeatId === seat || view?.faceoffCoralSeatId === seat);

/** D-38: the ballot and host board journeys use explicit fixtures on the isolated server. */
export async function addHostRounds(s, proof) {
  const answers = [{ label: "Apples", points: 40 }, { label: "Pears", points: 30 }, { label: "Plums", points: 20 }, { label: "Dates", points: 10 }];
  for (const [route, data] of [
    ["sentence-starters", { text: "I knew we were on vacation when ____" }],
    ["feud-boards", { prompt: "Name a fruit in our lunch bags", answers }],
    ["feud-boards", { prompt: "Name a fruit from our orchard", answers }],
  ]) {
    const res = await http(gmUrl(s, "/api/gm/" + route), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    proof.check("GM created " + (data.text ?? data.prompt), res.status === 200, res.status);
  }
}

/** Compare against the GM's approved lists, independently of the server's round outline. */
export async function checkAct3Lineup(s, proof, chips) {
  for (const [route, key, field, kind] of [
    ["sentence-starters", "starters", "text", "finish_sentence"],
    ["feud-boards", "boards", "prompt", "family_feud"],
  ]) {
    const list = (await http(gmUrl(s, "/api/gm/" + route))).json;
    const expected = ["player", "gm"].flatMap((source) =>
      list[key].filter((item) => item.source === source && item.approved).map((item) => item[field].trim()),
    );
    // Most Likely boards have the same kind, but play in an earlier phase.
    const actual = chips.filter((chip) => chip.kind === kind).map((chip) => chip.title);
    const generics = list[key].filter((item) => item.source === "builtin").map((item) => item[field].trim());
    proof.check("No generic " + kind + " rounds", !actual.some((title) => generics.includes(title)), actual);
    const playing = kind === "family_feud" ? actual.filter((title) => expected.includes(title)) : actual;
    proof.check("GM strip plays every eligible " + (key === "boards" ? "board" : "starter") + " in deck order",
      expected.length > 0 && JSON.stringify(playing) === JSON.stringify(expected), { expected, actual });
  }
}

/** DER-110: Act 4's phases in play order. */
export const ACT3_PHASES = ["would_you_rather", "finish_sentence", "most_likely", "family_feud", "personal_jeopardy"];
/** The round kinds each phase holds (a Family Feud board of the family's Most Likely To picks plays in Most Likely To). */
const PHASE_KINDS = {
  would_you_rather: ["wyr", "scenario", "read_the_room", "spot_the_minority"],
  finish_sentence: ["finish_sentence", "open_wall", "who_wrote_that"],
  most_likely: ["most_likely", "family_feud"],
  family_feud: ["family_feud", "survey_says"],
  personal_jeopardy: ["personal_jeopardy"],
};

/**
 * DER-110: why the GM's `Jump to round` strip does not play Act 4 phase by phase (`null` when it does). `items` is the
 * strip in DOM order: `{ phase }` for a phase label, `{ kind }` for a round chip. Labels come in play order, once each,
 * and every chip sits under a label of its own phase. Personal Jeopardy is pinned outside the strip, under no label.
 */
export function act3PhaseProblem(items) {
  let at = -1;
  let current = null;
  for (const it of items) {
    if (it.phase) {
      const i = ACT3_PHASES.indexOf(it.phase);
      if (i <= at) return `phase ${it.phase} comes after ${ACT3_PHASES[at]}`;
      at = i;
      current = it.phase;
    } else if (it.kind !== "personal_jeopardy") {
      if (!current) return `${it.kind} before any phase label`;
      if (!PHASE_KINDS[current]?.includes(it.kind)) return `${it.kind} plays in ${current}`;
    }
  }
  return at < 0 ? "no phase labels" : null;
}

/** The GM strip's phase labels and round chips, in DOM order (for `act3PhaseProblem`). */
export async function act3StripItems(strip) {
  return strip
    .locator("[data-round-phase], button[data-jump-round]")
    .evaluateAll((els) => els.map((e) => (e.dataset.roundPhase ? { phase: e.dataset.roundPhase } : { kind: e.dataset.kind })));
}

/**
 * One bot player on `/ws/room`: joins a seat (or as a guest), answers every open round once, and moves only when a
 * step steers it (`steer`, `navigate`).
 * Choices: the first 14 bots pile onto choice A (so the phones' A stays the crowd pick), the rest spread across
 * the row (Act 5's Goal Count Guess brackets too). The scatter then has a lopsided marker, a mid one and stragglers.
 */
/**
 * One raw `/ws/room` phone. In Act 3 it presses for its Sync Squad once per attempt: at once, or after
 * `squad.leaders` (the journey's real phones) in its squad have acted, or `squad.delayMs(move)` later (a forced
 * miss: a press held past the window is dropped, since by then the attempt sputtered). While `squad.ready?.()` is
 * false it holds every press (re-checked each tick), so the journey can read the stage as it opens.
 */
export async function botPlayer(s, i, join, ledger = null, squad = {}) {
  const ws = new WebSocket(gmUrl(s, "/ws/room").replace("http:", "ws:"));
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`bot ${i}: /ws/room refused`));
  });
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  const done = new Set();
  const hands = new Map();
  /** `mine`: DER-79, this bot's own Finish the Sentence entry per round (`show-sentence-mine`). */
  const stats = { me: null, sent: 0, echoed: 0, errors: [], sawAdvancing: false, squadPresses: [], mine: {} };
  let show = null;
  const pressed = new Set();
  const trySquad = () => {
    if (squad.ready && !squad.ready()) return;
    const move = squadMoveFor(show, stats.me, squad.leaders ?? []);
    if (!move || pressed.has(move.key)) return;
    pressed.add(move.key);
    const go = () => {
      if (squadMoveFor(show, stats.me)?.key !== move.key) return;
      stats.squadPresses.push({ key: move.key, at: Date.now() });
      send(move.msg);
    };
    const ms = squad.delayMs?.(move, stats.me) ?? 0;
    if (ms > 0) setTimeout(go, ms);
    else go();
  };
  const tryAnswer = () => {
    // The journey holds the crowd's answers while it measures one phone's own run (`squad.answersHeld`).
    if (squad.answersHeld?.()) return;
    const p = show?.prompt;
    // DER-79 Finish the Sentence: one ending while writing, then one vote while voting, for an ending that isn't this
    // bot's own (the first one for the first 14 bots, so the crowd crowns a winner). Keyed apart from `done`, which
    // `show-answer-accepted` fills with the round id after the ending lands.
    if (p && show.photoMeme) {
      const { stage, entries } = show.photoMeme;
      const key = p.roundId + "#" + stage;
      if (done.has(key) || show.step !== "prompt") return;
      const photos = hands.get(p.roundId);
      if (stage === "picking" && photos?.length) {
        done.add(key);
        send({ type: "show-meme-pick", roundId: p.roundId, mediaId: photos[i % photos.length].mediaId });
      } else if (stage === "voting" && stats.mine[p.roundId]) {
        const pick = entries.find((e) => e.id !== stats.mine[p.roundId]);
        if (!pick) return;
        done.add(key);
        send({ type: "show-meme-vote", roundId: p.roundId, entryId: pick.id });
      }
      return;
    }
    if (p && show.sentence) {
      const fs = show.sentence;
      if (!["vote", "frozen"].includes(show.step) || !fs) return;
      if (fs.stage === "writing" && !done.has(`${p.roundId}#write`)) {
        done.add(`${p.roundId}#write`);
        // The first 12 bots write 100 wide characters, so the TV's fit is checked on the worst case.
        send({ type: "show-sentence-submit", roundId: p.roundId, text: i < 12 ? `bot ${i} blames the dog `.padEnd(100, "Ｗ") : `bot ${i} blames the dog` });
      } else if (fs.stage === "voting" && !done.has(`${p.roundId}#vote`) && (stats.mine[p.roundId] || !fs.submittedSeatIds.includes(stats.me))) {
        const others = fs.entries.filter((e) => e.id !== stats.mine[p.roundId]);
        const pick = others[i < 14 ? 0 : i % Math.max(1, others.length)];
        if (!pick) return;
        done.add(`${p.roundId}#vote`);
        send({ type: "show-sentence-vote", roundId: p.roundId, entryId: pick.id });
      }
      return;
    }
    if (!p || done.has(p.roundId)) return;
    // DER-76: a Family Feud board has no answers. DER-77: only the two Face-Off reps buzz (anyone else is refused
    // `not_rep`), so a bot buzzes once in the faceoff only while it is its team's rep; a teammate waits (the GM's Swap
    // Rep can still hand it the buzzer).
    if (p.kind === "family_feud") {
      if (show.step === "vote" && show.feud?.stage === "faceoff" && isRep(show.feud, stats.me)) {
        done.add(p.roundId);
        send({ type: "show-feud-buzz", roundId: p.roundId });
      }
      return;
    }
    // Personal Jeopardy opens to every eligible seat.
    if (p.kind === "personal_jeopardy") {
      const j = show.jeopardy;
      const clue = j?.active ? `${p.roundId}:${j.active.category}:${j.active.row}` : null;
      if (show.step === "vote" && j?.phase === "clue" && clue && !done.has(clue) && !j.triedSeatIds.includes(stats.me) && j.cooldownSeatId !== stats.me) {
        done.add(clue);
        send({ type: "show-jeopardy-buzz", roundId: p.roundId, clueSeq: j.active.clueSeq });
      }
      return;
    }
    if (p.kind === "photo_date") send({ type: "show-submit-answer", roundId: p.roundId, dayOfYear: 1 + (i * 17) % 365 });
    else if (p.choices?.length) send({ type: "show-submit-answer", roundId: p.roundId, choiceId: p.choices[i < 14 ? 0 : i % p.choices.length].id });
    else if (p.allowText) send({ type: "show-submit-answer", roundId: p.roundId, text: `bot ${i}` });
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "seat-assigned") stats.me = msg.memberId;
    else if (msg.type === "player-move" && msg.memberId === stats.me) stats.echoed++;
    else if (msg.type === "error" || msg.type === "join-rejected") stats.errors.push(msg);
    if (msg.type === "show-state") show = msg.show;
    else if (msg.type === "snapshot") show = msg.room?.showState ?? show;
    else if (msg.type === "show-answer-accepted") done.add(msg.roundId);
    else if (msg.type === "show-meme-hand") hands.set(msg.roundId, msg.photos);
    else if (msg.type === "show-sentence-mine") stats.mine[msg.roundId] = msg.entryId;
    if (ledger) recordCoop(ledger, show?.coopState, `bot ${i}`);
    // D-30: the TANK FULL beat is short; record it from every frame so a slow poll can't miss it.
    if (show?.coopState?.advancing) stats.sawAdvancing = true;
    tryAnswer();
    trySquad();
  };
  const timer = setInterval(() => (tryAnswer(), trySquad()), 700);
  send({ type: "hello", role: "player" });
  send(join);
  // World direction → stick (x = screen-right, y = away from the camera); mirrors layout.ts GROUND_RIGHT/AWAY.
  const steer = (dx, dz) => {
    const l = Math.hypot(dx, dz) || 1;
    stats.sent++;
    send({ type: "move", x: (0.7071 * dx - 0.7071 * dz) / l, y: (-0.7071 * dx - 0.7071 * dz) / l });
  };
  return { send, steer, stats, show: () => show, state: () => ws.readyState, close: () => (clearInterval(timer), ws.close()) };
}

/** TV-side view of one bot's controls: stick messages applied, its stick/hold/auto-run state, and the TV's fps. */
const tvControl = (tv, id) =>
  tv.evaluate((m) => ({ moves: window.__rrLobby?.moves?.[m] ?? 0, chibi: window.__rrLobby?.inspect?.(m) ?? null, fps: window.__kit3d?.fps ?? null }), id);
/**
 * Closed-loop, crowd-aware steering for one bot (the D-22 rider and shutter presser): each step reads every chibi
 * and toy on the TV once (plus its own chibi's `air`, the gap under its feet) and asks `Walker` (walker.mjs) for the
 * stick toward `goal(p, world)`. While `hold(p)` the bot lets go and stays put. A hop (asked for or a stall escape)
 * is sent only while `mayHop(p, world)`. `world.vy` is its chibi's vertical speed. Returns `{ p, world, i, trail }`
 * once `done(p, world)` holds, or after `iters` steps / at `deadline`.
 */
export async function navigate(tv, bot, id, { goal, done, jump = () => false, hold = () => false, mayHop = () => true, onStall, iters = 700, deadline = Infinity, now = Date.now, wait = sleep }) {
  const walker = new Walker({ onStall });
  const trail = [];
  let p = null;
  let world = null;
  let i = 0;
  for (; i < iters && now() < deadline; i++) {
    world = await tv.evaluate((m) => {
      const c = window.__rrLobby?.inspect?.(m) ?? null;
      return { positions: window.__rrLobby?.positions ?? {}, props: window.__rrLobby?.props ?? [], air: c?.air ?? null, vy: c?.vel?.[1] ?? null };
    }, id);
    p = world.positions[id] ?? null;
    if (!p) {
      await wait(40);
      continue;
    }
    if (await done(p, world)) return { p, world, i, trail };
    trail.push(p);
    const step = walker.step(p, world.positions, id, goal(p, world), { hold: hold(p), jump: jump(p, i) });
    if (step.move) bot.steer(step.move[0], step.move[1]);
    else bot.send({ type: "move", x: 0, y: 0 });
    if (step.jump && mayHop(p, world)) bot.send({ type: "jump" });
    await wait(40);
  }
  return { p, world, i, trail };
}

/**
 * D-22: the rider's route for `navigate`. Line up in front of the gantry steps (the crowd may be piled in the
 * way), then climb toward the middle of the near fin, hopping each riser. It hops only from the ground (`air`)
 * and below the fin: a hop off the fin, or a second one in mid-air (the TV allows one), clears the fin and lands on
 * the rocket body's roof 3.15 above it. It is done only once settled on the
 * fin (`onFin` with the TV's `air` and `vy`), never while passing over it in mid-hop.
 */
export function riderPlan(geo) {
  const finMid = (geo.fin.z0 + geo.fin.z1) / 2;
  const lined = (p) => Math.abs(p[0] - geo.fin.x) < 0.4 && p[2] < 2.7 && p[2] > geo.fin.z0 - 0.3;
  return {
    goal: (p) => (lined(p) ? [geo.fin.x, finMid] : [geo.fin.x, 2.4]),
    done: (p, world) => geo.onFin(p, world) && Math.abs(p[2] - finMid) < 0.4,
    jump: (p, i) => lined(p) && p[2] < 2.2 && i % 6 === 0,
    mayHop: (p, world) => typeof world.air === "number" && world.air < 0.1 && p[1] < geo.fin.top - 0.25,
  };
}

const showOf = async (s) => (await roomInfo(s)).showState;
/** DER-124: longer than two 0.7 s goal-walk rows, so a held walk that still stepped would show it. */
const GOAL_WALK_HOLD_PROOF_MS = 1_600;

/**
 * The press `seatId` owes its Sync Squad in this frame, or `null` (no squad, a sputter or cheer beat, already
 * acted, or the tank is full). With `leaders`, a member waits until every other member in `leaders` (the journey's
 * real phones) has acted, so a phone's gesture opens the window and the bots join it. `key` names the visit, squad
 * and attempt, so a press goes out once per attempt.
 */
export function squadMoveFor(show, seatId, leaders = []) {
  if (show?.phase !== "act4_save_2026" || show.step !== "stage1_switchboard") return null;
  const coop = show.coopState;
  if (!coop || coop.tank === "full" || coop.switchboardCleared || coop.advancing) return null;
  const squad = (coop.orders ?? []).find((q) => q.members?.some((m) => m.seatId === seatId));
  const me = squad?.members.find((m) => m.seatId === seatId);
  if (!squad || !me || me.acted || squad.phase !== "open") return null;
  if (squad.orderKind === "sequence" && squad.members.find(m => !m.acted) !== me) return null;
  if (squad.orderKind === "hold_unlock" && !me.holder && squad.members.some(m => m.holder && !m.acted)) return null;
  if ((!squad.orderKind || squad.orderKind === "all_hands") && squad.members.some((m) => m.seatId !== seatId && leaders.includes(m.seatId) && !m.acted)) return null;
  const missionVisit = coop.missionVisit;
  return {
    key: `${missionVisit}:${squad.id}:${squad.attempt}`,
    squad,
    msg: { type: "show-coop-input", stage: "switchboard", controlId: squad.id, value: true, missionVisit, attempt: squad.attempt },
  };
}

/**
 * What the server said about every squad attempt the journey saw. `outcomes` holds each attempt's beat
 * (`sputter` or `success`) the first time a frame shows it, keyed `visit:squad:attempt`, with its members and
 * window; `tanks` / `tankErrors` judge the #98 tank state machine. Fed from every bot's pushed `show-state` frames
 * and the journey's own polls, so a 1.5 s beat is never missed.
 */
export const newSquadLedger = () => ({ outcomes: new Map(), tanks: new Map(), tankErrors: [] });

const TANK_RANK = { filling: 0, held: 1, full: 2 };
/**
 * One frame's tank against the state machine: per Mission Control visit the tank only moves forward
 * (filling → held → full); held shows 99% with someone waited on; full shows 100% and waits on nobody, and never
 * changes its counters or target again; the target moves only while filling. Records the visit's trail of states.
 * Frames reach the ledger from many bot sockets and the journey's polls, which interleave out of order with each
 * other but are each in order (one socket's frames, or one poll after another), so each `source` is judged on its own.
 */
export function recordTank(ledger, coop, source = "") {
  if (!coop?.tank || !coop.missionVisit) return;
  const key = `${source}|${coop.missionVisit}`;
  const prev = ledger.tanks.get(key);
  const now = { tank: coop.tank, fuel: coop.fuel, done: coop.tasksDone, missed: coop.tasksMissed, toFill: coop.tasksToFill, waiting: (coop.waitingOn ?? []).length };
  const err = (why) => ledger.tankErrors.push({ source, visit: coop.missionVisit, why, prev: prev?.last, now });
  if (now.tank === "held" && !(now.fuel === 99 && now.waiting > 0)) err("held without 99% and someone waited on");
  if (now.tank === "full" && !(now.fuel === 100 && now.waiting === 0)) err("full without 100% and nobody waited on");
  if (now.tank === "filling" && !(now.fuel < 100)) err("filling at 100%");
  if (prev) {
    const last = prev.last;
    if (TANK_RANK[now.tank] < TANK_RANK[last.tank]) err("the tank moved back");
    if (last.tank !== "filling" && now.toFill !== last.toFill) err("the target moved outside filling");
    if (last.tank === "full" && (now.fuel !== last.fuel || now.done !== last.done || now.missed !== last.missed)) err("a full tank changed");
  }
  const trail = prev?.trail ?? [];
  if (trail.at(-1) !== now.tank) trail.push(now.tank);
  ledger.tanks.set(key, { trail, last: now });
}

export function recordCoop(ledger, coop, source = "") {
  if (ledger.tanks) recordTank(ledger, coop, source);
  for (const q of coop?.orders ?? []) {
    const key = `${coop.missionVisit}:${q.id}:${q.attempt}`;
    if (q.phase === "open" || ledger.outcomes.has(key)) continue;
    ledger.outcomes.set(key, { phase: q.phase, control: q.control, members: q.members.map((m) => m.seatId), windowMs: q.windowMs });
  }
}

/** Each phone-led squad attempt with the server's verdict on it: `success`, `sputter`, or `no result` (never seen). */
export function squadVerdicts(driven, outcomes) {
  return driven.map((d) => ({ ...d, server: outcomes.get(d.key)?.phase ?? "no result" }));
}

/**
 * The sizes Act 3's phone screen is checked at, as in the Hot Seat reveal: a 390×844 phone, a
 * short 360×640 one, and that phone with its browser bar showing (360×560).
 */
export const ACT4_PHONE_SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 360, height: 560 },
];
/** The smallest the one big control may get, and any tap target inside it (the lever's handle, a switch, the slider's knob). */
export const ACT4_TOY_MIN = { full: 64, simple: 72 };
export const ACT4_TAP_MIN = 40;

/**
 * Every way one phone's measured Shared Orders screen falls short (empty = it fits). No scroll either way, the
 * squad line and the one control wholly on screen, every part of the control (its toy, label, lever slot and
 * handle) on screen, the control no smaller than the floor and its handle no smaller than a tap target.
 * Every squadmate's name sits inside the squad line (a long name wraps, never clips).
 * `seen` is what the page measured (`measureAct4Screen`): `{ vw, vh, scrollW, scrollH, line: rect, names: [rect],
 * control: { kind, rect, px, parts: [rect], taps: [px], label } }`.
 */
export function act4Fit(seen, { simple, size = null, kind = null }) {
  const fails = [];
  const need = (ok, why) => ok || fails.push(why);
  const inside = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  if (size) need(seen.vw === size.width && seen.vh === size.height, `viewport ${seen.vw}x${seen.vh}`);
  need(seen.scrollH <= seen.vh, `the page scrolls down (${seen.scrollH} > ${seen.vh})`);
  need(seen.scrollW <= seen.vw, `the page scrolls sideways (${seen.scrollW} > ${seen.vw})`);
  const screen = { left: 0, top: 0, right: seen.vw, bottom: seen.vh };
  need(!!seen.line && inside(seen.line, screen), `the squad line is not wholly on screen (${JSON.stringify(seen.line)})`);
  const clipped = seen.line ? (seen.names ?? []).filter((r) => !inside(r, seen.line)) : [];
  need(clipped.length === 0, `${clipped.length} squadmate name(s) clipped by the squad line`);
  const c = seen.control;
  if (!c) {
    fails.push("no squad control on screen");
    return fails;
  }
  if (kind) need(c.kind === kind, `dealt a ${kind} but measured a ${c.kind}`);
  const min = simple ? ACT4_TOY_MIN.simple : ACT4_TOY_MIN.full;
  need(inside(c.rect, screen), `${c.kind}: the control is off screen (${JSON.stringify(c.rect)})`);
  need(c.px >= min, `${c.kind}: control ${c.px}px < ${min}px`);
  const out = (c.parts ?? []).filter((r) => !inside(r, screen));
  need(out.length === 0, `${c.kind}: ${out.length} part(s) spill off the screen`);
  const small = (c.taps ?? []).filter((px) => px < ACT4_TAP_MIN);
  need(small.length === 0, `${c.kind}: tap target ${Math.min(...small)}px < ${ACT4_TAP_MIN}px`);
  need(!!c.label, `${c.kind}: the control's label is hidden`);
  if (seen.line) need(c.rect.top >= seen.line.bottom - 1, `${c.kind}: the control rides up over the squad line`);
  return fails;
}

export function measureAct4Screen() {
  const box = (r) => ({ left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10 });
  const side = (r) => Math.round(Math.min(r.width, r.height));
  const shown = (r) => r && r.width > 0 && r.height > 0;
  const lineEl = document.querySelector('[data-testid="save2026-squad-line"]');
  // The dependency is inline text. Measure each wrapped line inside its banner.
  const dependency = lineEl && document.createRange();
  if (dependency) dependency.selectNodeContents(lineEl);
  const el = document.querySelector('[data-testid="save2026-control"]');
  let control = null;
  if (el) {
    const rects = (sel) => [...el.querySelectorAll(sel)].map((x) => x.getBoundingClientRect()).filter(shown);
    const r = el.getBoundingClientRect();
    const labelEl = el.querySelector(".s26-control-label");
    const labelR = labelEl?.getBoundingClientRect();
    control = {
      kind: el.dataset.kind,
      rect: box(r),
      px: side(r),
      parts: [r, ...rects(".s26-control-toy, .s26-control-label, .s26-lever-slot, .s26-lever-handle, .s26-switch, .s26-slider-track")].map(box),
      taps: rects(".s26-lever-handle, .s26-switch, .s26-slider-knob").map(side),
      label: shown(labelR) ? labelEl.textContent.trim() : "",
    };
  }
  return {
    vw: innerWidth,
    vh: innerHeight,
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    line: lineEl ? box(lineEl.getBoundingClientRect()) : null,
    names: [...(dependency?.getClientRects() ?? [])].map(box),
    control,
  };
}

/**
 * The How to Play card as the browser really lays it out. Runs in the page: `sel` is the card
 * (`[data-howto=…]` on the TV, `[data-testid="play-howto"]` on a phone). Every text box (title, step titles, step
 * lines, meta) with its rect and overflow, every step line's computed font size, the card's rect and the viewport.
 */
export function measureHowTo(sel) {
  const box = (r) => ({ left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10 });
  const card = document.querySelector(sel);
  if (!card) return { missing: true, vw: innerWidth, vh: innerHeight };
  const texts = [...card.querySelectorAll("h2, p, strong, span, li")]
    .filter((el) => el.children.length === 0 && el.textContent.trim() && !el.closest("[aria-hidden]"))
    .map((el) => ({
      text: el.textContent.trim().slice(0, 40),
      rect: box(el.getBoundingClientRect()),
      overX: el.scrollWidth - el.clientWidth,
      overY: el.scrollHeight - el.clientHeight,
      clipped: getComputedStyle(el).textOverflow === "ellipsis" || getComputedStyle(el).webkitLineClamp !== "none",
    }));
  const lines = [...card.querySelectorAll(".rr-howto-text span, li strong")];
  // The nearest ancestor that clips (the act's TV zone, a phone panel): the card must sit wholly inside it.
  let clip = card.parentElement;
  while (clip && clip !== document.body && !/(hidden|clip|auto|scroll)/.test(getComputedStyle(clip).overflow)) clip = clip.parentElement;
  return {
    vw: innerWidth,
    vh: innerHeight,
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    card: box(card.getBoundingClientRect()),
    cardOver: [card.scrollWidth - card.clientWidth, card.scrollHeight - card.clientHeight],
    clip: clip && clip !== document.body ? box(clip.getBoundingClientRect()) : null,
    linePxs: lines.map((el) => parseFloat(getComputedStyle(el).fontSize)),
    texts,
  };
}

/** The verdict on one `measureHowTo` read: every failure as a line, `[]` when the card fits. */
export function howToFit(seen, { minLinePx }) {
  const fails = [];
  const need = (ok, why) => ok || fails.push(why);
  if (seen.missing) return ["the How to Play card is not on screen"];
  const inside = (r, o) => r.left >= o.left - 1 && r.right <= o.right + 1 && r.top >= o.top - 1 && r.bottom <= o.bottom + 1;
  const view = { left: 0, top: 0, right: seen.vw, bottom: seen.vh };
  need(seen.scrollW <= seen.vw + 1, `the page scrolls sideways (${seen.scrollW} > ${seen.vw})`);
  need(inside(seen.card, view), `the card leaves the ${seen.vw}×${seen.vh} viewport ${JSON.stringify(seen.card)}`);
  if (seen.clip) need(inside(seen.card, seen.clip), `the card is clipped by its zone ${JSON.stringify(seen.clip)}`);
  need(seen.cardOver[0] <= 1 && seen.cardOver[1] <= 1, `the card overflows itself by ${seen.cardOver.join("×")}px`);
  const linePxs = seen.linePxs ?? [seen.linePx ?? 0];
  need(linePxs.length > 0, "the card has no step lines");
  linePxs.forEach((px, i) => need(px >= minLinePx, `step ${i + 1}'s line is ${px}px (< ${minLinePx}px)`));
  for (const t of seen.texts) {
    need(t.overX <= 1 && t.overY <= 1, `"${t.text}" overflows its box by ${t.overX}×${t.overY}px`);
    need(!t.clipped, `"${t.text}" is clamped / ellipsised`);
    need(inside(t.rect, seen.card), `"${t.text}" spills out of the card ${JSON.stringify(t.rect)}`);
  }
  return fails;
}

/**
 * D-26/D-29 Hot Seat: the verdict on one phone's tap, from what the journey saw on the TV (island x, z, raw floats).
 * The director must hand the seat a landing spot of the tapped choice's own pad within 4 s (`lagMs`,
 * `targetOnTapped`) and never re-slot it (`retargets`), and the chibi must really run there, still in the vote: ≥ 0.25
 * of displacement and a strictly shorter gap to that spot (a spill spot can sit farther from the pad's centre than the
 * chibi started). DER-127: only with no other seat's pick live (`crowdPicks` 0): a crowd voting at the same instant
 * stampedes into the same pad and can shove the measured chibi away until its auto-run times out, so the run is
 * measured alone. Returns the failed conditions (empty = pass) and the gaps.
 */
export function hotSeatRunVerdict({ lagMs, targetOnTapped, from, to, target, retargets, crowdPicks, voting }) {
  const gap = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : null);
  const displacement = gap(from, to);
  const startGap = gap(from, target);
  const endGap = gap(to, target);
  const fails = [];
  if (lagMs === null || !(lagMs < 4_000)) fails.push("no live-pick target within 4 s of the tap");
  if (!targetOnTapped) fails.push("the target is not a landing spot of the tapped choice's own pad");
  if (!Array.isArray(retargets) || retargets.length > 0) fails.push("the director re-targeted the seat");
  if (crowdPicks !== 0) fails.push("other seats' picks were live during the run (the crowd was not held)");
  if (displacement === null || !(displacement >= 0.25)) fails.push("the chibi moved less than 0.25");
  if (startGap === null || endGap === null || !(endGap < startGap)) fails.push("the chibi ended no nearer its spot");
  if (!voting) fails.push("the vote was no longer open");
  return { fails, displacement, startGap, endGap };
}

/** Motion below this (island units, summed) is a chibi standing still: easing out of a stop, a capsule settling. */
export const HELD_STILL = 0.05;

/**
 * Act 5's held-arrow check: after the reveal, did the still-held finger stop moving the Simple chibi? `samples` are
 * TV readings of that chibi every ~100 ms across the wiggle window, each `{ p: [x, y, z], input: [x, z], autoRun }`.
 *
 * It passes only when the phone's last move before the reveal and every move after it are zero, the TV applies a
 * zero stick to that chibi at every sample, and every bit of motion is explained: a step between two samples counts
 * as the D-22 scatter run (the reveal auto-runs the crowd to its bracket rug; wedged in the crowd it
 * sidesteps and hops, so it need not close on its spot between samples) only while that run is active at either end
 * of the step. A step is also a shove when a cousin in `near` (`{ id: [x, y, z] }` read with the same sample) moved
 * at least `SHOVE_MIN` across it and touched the chibi at either end (two `chibiR` capsules plus `CONTACT_SKIN`): an idle chibi weighs less
 * than one steering (footing.ts STEER_WEIGHT), so a cousin running its own scatter spot pushes it aside (PR #137
 * gate runs 20261206-082857-bvk7 and -085316-bqwu: 0.21–0.38 of slide, zero stick, no run of its own). Any other
 * motion, summed, must stay under `HELD_STILL`. `explainedBy` names the cause.
 */
export function heldArrowVerdict({ lastMove, sentAfter, samples, spot, chibiR = 0 }) {
  const contact = chibiR > 0 ? 2 * chibiR + CONTACT_SKIN : 0;
  const zero = (m) => m?.x === 0 && m?.y === 0;
  const stickIdle = (t) => Array.isArray(t?.input) && Math.abs(t.input[0]) < 1e-6 && Math.abs(t.input[1]) < 1e-6;
  const read = samples.length >= 2 && samples.every((t) => Array.isArray(t?.p));
  let run = 0;
  let shove = 0;
  let unexplained = read ? 0 : Infinity;
  for (let i = 1; read && i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const step = Math.hypot(b.p[0] - a.p[0], b.p[2] - a.p[2]);
    if (a.autoRun === true || b.autoRun === true) run += step;
    else if (shovedBy(a, b, contact)) shove += step;
    else unexplained += step;
  }
  const p0 = samples[0]?.p ?? null;
  const p1 = samples.at(-1)?.p ?? null;
  const toSpot = (p) => (spot && p ? Math.hypot(p[0] - spot[0], p[2] - spot[1]) : null);
  const fingerIdle = zero(lastMove) && sentAfter.every(zero) && read && samples.every(stickIdle);
  const ok = fingerIdle && unexplained < HELD_STILL;
  return {
    ok,
    explainedBy: !ok ? null : run >= HELD_STILL ? "scatter run" : shove >= HELD_STILL ? "shoved" : "still",
    drift: p0 && p1 ? Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) : Infinity,
    run,
    shove,
    unexplained,
    toSpot: [toSpot(p0), toSpot(p1)],
    fingerIdle,
  };
}

/** A cousin that moved less than this between two samples is standing still: it shoves nothing. */
export const SHOVE_MIN = 0.02;

/** Two chibi capsules touch when their centres are within 2 × CHIBI_RADIUS plus this skin (sampling slack). */
export const CONTACT_SKIN = 0.04;

/** The cousin (if any) in both readings that moved and touched the chibi at either end of the step `a` → `b`. */
function shovedBy(a, b, contact) {
  const flat = (p, q) => Math.hypot(p[0] - q[0], p[2] - q[2]);
  for (const [id, q0] of Object.entries(a.near ?? {})) {
    const q1 = b.near?.[id];
    if (!Array.isArray(q0) || !Array.isArray(q1) || flat(q0, q1) < SHOVE_MIN) continue;
    const touch = (p, q) => flat(p, q) < contact && Math.abs(p[1] - q[1]) < 1.2;
    if (touch(a.p, q0) || touch(b.p, q1)) return id;
  }
  return null;
}

/**
 * The Act 3 Shared Orders loop's own patience: the journey gives up on the tank after this long. It is the journey's
 * limit, not a product rule (Mission Control has no time limit of its own); hitting it fails the tank-fill check.
 */
export const ACT4_JOURNEY_LIMIT_MS = 150_000;

/**
 * Works the one big control on a phone with real pointer gestures, the way a thumb would: tap the button,
 * hold the pad 2 s, spin the crank one whole turn, drag the lever handle down its slot, and (DER-75) pump 5 times,
 * flip each of the 3 switches, drag the slider's knob across its track. Returns the gesture used.
 */
export async function workControl(page) {
  const control = page.getByTestId("save2026-control");
  const kind = await control.getAttribute("data-kind", { timeout: 5_000 });
  const center = async (loc) => {
    const b = await loc.boundingBox({ timeout: 5_000 });
    if (!b) throw new Error("the control is not on screen");
    return [b.x + b.width / 2, b.y + b.height / 2, b];
  };
  const m = page.mouse;
  switch (kind) {
    case "button": {
      const [x, y] = await center(control);
      await m.click(x, y, { delay: 30 });
      return "tap";
    }
    case "hold": {
      const [x, y] = await center(control);
      await m.move(x, y);
      await m.down();
      await sleep(2_250);
      await m.up();
      return "hold 2s";
    }
    case "crank": {
      const [cx, cy, b] = await center(control);
      const r = b.width * 0.3;
      const at = (deg) => [cx + Math.sin((deg * Math.PI) / 180) * r, cy - Math.cos((deg * Math.PI) / 180) * r];
      await m.move(...at(0));
      await m.down();
      for (let d = 20; d <= 400; d += 20) await m.move(...at(d));
      await m.up();
      return "spin";
    }
    case "lever": {
      const handle = control.locator(".s26-lever-handle");
      const [x, y] = await center(handle);
      const [, , b] = await center(control);
      await m.move(x, y);
      await m.down();
      for (let k = 1; k <= 10; k++) await m.move(x, y + (b.height * k) / 10);
      await m.up();
      return "pull";
    }
    case "pump": {
      const [x, y] = await center(control);
      for (let k = 0; k < 5; k++) {
        await m.click(x, y, { delay: 30 });
        await sleep(60);
      }
      return "pump 5×";
    }
    case "switches": {
      const switches = control.locator(".s26-switch");
      const n = await switches.count();
      for (let i = 0; i < n; i++) {
        const [x, y] = await center(switches.nth(i));
        await m.click(x, y, { delay: 30 });
        await sleep(60);
      }
      return `flip ${n}`;
    }
    case "slider": {
      const [x, y] = await center(control.locator(".s26-slider-knob"));
      const [, , b] = await center(control);
      const end = b.x + b.width;
      await m.move(x, y);
      await m.down();
      for (let k = 1; k <= 10; k++) await m.move(x + ((end - x) * k) / 10, y);
      await m.up();
      return "slide";
    }
    default:
      return null;
  }
}

/**
 * Journey SETUP only: the shared room back to an idle lobby (no show running, unpaused, unmuted, QR in 3D) over
 * `/ws/gm`, so leftovers from an earlier journey or attempt can't skew the run.
 */
export async function resetRoom(s) {
  const ws = new WebSocket(gmUrl(s, "/ws/gm").replace("http:", "ws:"));
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("setup: /ws/gm reset timed out")), 10_000);
      ws.onerror = () => reject(new Error("setup: /ws/gm refused"));
      ws.onopen = () => {
        for (const m of [{ type: "show-reset-lobby" }, { type: "set-paused", paused: false }, { type: "set-tv-muted", muted: false }]) ws.send(JSON.stringify(m));
      };
      let unsnapped = false;
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        const r = msg.type === "snapshot" ? msg.room : null;
        // The QR snap carries the room version it is made against (the opening snapshot's).
        if (r?.qrSnapped && !unsnapped) {
          unsnapped = true;
          ws.send(JSON.stringify({ type: "set-qr-snapped", snapped: false, expectVersion: r.roomVersion }));
        }
        if (r && r.showState?.phase === "lobby" && !r.paused && !r.tvMuted && !r.qrSnapped) {
          clearTimeout(t);
          resolve();
        }
      };
    });
  } finally {
    ws.close();
  }
}

export default async function show(s) {
  const proof = new Proof(s, "show");
  // The rider's fin, its landing cloud and the Finale shutter pad, read from the sets' own exports (a moved set
  // moves these targets with it; the failure details below name the set and where it now sits).
  const geo = await loadStageGeometry();
  proof.note(`stage geometry: ${geo.where}`);
  const { browser, executablePath } = await launchChromium();
  proof.note(`browser: ${executablePath} ${browser.version()} (headless=${!isHeaded()})`);
  const logs = { studio: [], tv: [], simple: [], full: [], gm: [] };
  const errors = [];
  /** Every `move` each page sent over its room socket, in order. */
  const moves = { studio: [], tv: [], simple: [], full: [], gm: [], gmPhone: [] };
  /** `show-reveal` frames each page sent (D-24: the all-in reveal must happen with none from the GM). */
  const reveals = {};
  /** Every show command type each page sent (D-26: Act 3 must advance + launch with none from the GM). */
  const sentTypes = { studio: [], tv: [], simple: [], full: [], gm: [], gmPhone: [] };
  /** The /tv page's WebGL-loss watcher, scoped to this journey's TV page. */
  let gpuWatch = null;
  const open = async (name, opts) => {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    if (name === "tv") gpuWatch = await watchGpuContext(page, "/tv");
    page.on("websocket", (ws) =>
      ws.on("framesent", (f) => {
        try {
          const msg = JSON.parse(f.payload);
          if (msg?.type === "move") moves[name].push({ x: msg.x, y: msg.y });
          if (msg?.type === "show-reveal") reveals[name] = (reveals[name] ?? 0) + 1;
          if (typeof msg?.type === "string" && msg.type.startsWith("show-")) sentTypes[name].push(msg.type);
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
  const shot = (page, label) => {
    proof.page = page;
    return proof.capture(label);
  };
  /** A named 1:1 viewport screenshot (the size the TV / phone really shows), kept beside the numbered ones. */
  const named = async (page, file) => {
    await page.screenshot({ path: proof.file(file) });
    proof.note(`named screenshot: ${file}`);
  };
  /**
   * The act's How to Play card as rendered: the TV card at 1280×720 and 1920×1080 (step line ≥ 22px, no
   * overflow, nothing clipped by its zone), then the Simple phone's bullets at 360×640. Reduced motion, so the
   * steps are measured at rest. Restores both viewports.
   */
  const howToPlayFit = async (phase, tv, simple) => {
    const sizes = {};
    const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await tv.emulateMedia({ reducedMotion: "reduce" });
    for (const vp of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
      await tv.setViewportSize(vp);
      await settle(tv);
      const fails = howToFit(await tv.evaluate(measureHowTo, `[data-howto="${phase}"]`), { minLinePx: 22 });
      sizes[`tv ${vp.width}x${vp.height}`] = fails.length ? fails : "ok";
      await named(tv, `tv-${phase}-howto-${vp.width}x${vp.height}.png`);
    }
    await tv.emulateMedia({ reducedMotion: "no-preference" });
    await tv.setViewportSize(TV_VIEWPORT);
    await simple.getByTestId("play-howto").waitFor();
    await simple.setViewportSize({ width: 360, height: 640 });
    await settle(simple);
    const phoneFails = howToFit(await simple.evaluate(measureHowTo, '[data-testid="play-howto"]'), { minLinePx: 16 });
    sizes["phone 360x640"] = phoneFails.length ? phoneFails : "ok";
    await named(simple, `play-${phase}-howto-360x640.png`);
    await simple.setViewportSize(PHONE.viewport);
    proof.check(`PR #160 TV + phone: the ${phase} How to Play card fits at 720p, 1080p and 360×640 (every step line ≥ 22px on the TV, ≥ 16px on the phone)`, Object.values(sizes).every((v) => v === "ok"), sizes);
  };
  const budget = [];
  const bots = [];
  /** Every Act 3 squad attempt's beat and every tank frame, from the bots' pushed frames and the polls. */
  const squadLedger = newSquadLedger();
  // The bots hold their squad presses until Act 3's opening checks have read the empty tank and full waiting list.
  const squadGate = { open: false };
  // DER-127: the bots hold their Hot Seat votes while the D-26 check measures the Full phone's own sprint. Voting the
  // instant the vote opens, ~21 bot chibis stampede into the tapped pad with it and can shove the measured chibi away
  // until its 6.5 s auto-run (choreo.ts AUTO_RUN_MS) runs out: the check would judge the crush, not the tap.
  const answerGate = { held: false };
  const squadBots = { leaders: PHONE_SEAT_IDS, ready: () => squadGate.open, answersHeld: () => answerGate.held };
  /** D-22 proof shots (1280×720), copied to the issue's screenshot folder after the run. */
  const D22_SHOTS = { act1: "act1-receipts.png", act2: "act2-freeze-frame.png", act3: "act3-hot-seat.png", act4: "act4-save2026-rocket.png", act5: "act5-wrapped-bingo.png", finale: "finale-family-photo.png" };

  try {
    const studio = await open("studio", { viewport: { width: 1280, height: 900 } });
    await proof.step("GM Studio loads the Demo Family (with its 2026 Goal Bingo cards)", async () => {
      const populated = (await overview(s)).members.length > 0;
      await studio.goto(gmUrl(s, "/gm/studio"));
      // Wait on this run's own seed request: a roster left by an earlier run must not pass for a fresh seed.
      const seeded = studio.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/gm/seed-demo", { timeout: 15_000 });
      await studio.getByRole("button", { name: /Load Demo Family/ }).click();
      // A populated roster (earlier journeys) asks first; an empty one seeds straight away.
      if (populated) await studio.getByRole("group", { name: "Replace roster with the demo family" }).getByRole("button", { name: "Yes, replace with demo" }).click();
      const res = await seeded;
      proof.check("server: POST /api/gm/seed-demo answered 200", res.status() === 200, { status: res.status(), url: res.url() });
      await addHostRounds(s, proof);
      const ids = (await overview(s)).members.map((m) => m.id);
      proof.check("server: exactly the 8 Demo Family members", ids.length === DEMO_IDS.length && DEMO_IDS.every((id) => ids.includes(id)), ids);
      const board = (await http(gmUrl(s, "/api/gm/bingo"))).json;
      const cards = Object.keys(board?.cards ?? {});
      proof.check("server: exactly the 8 Demo Family members have a Goal Bingo card (GET /api/gm/bingo)", cards.length === DEMO_IDS.length && DEMO_IDS.every((id) => cards.includes(id)), cards);
    });
    await studio.context().close();
    await resetRoom(s);
    proof.note("setup: live room reset to an idle lobby / unpaused / unmuted / QR in 3D via /ws/gm");

    const tv = await open("tv", { viewport: TV_VIEWPORT, deviceScaleFactor: 1 });
    const simple = await open("simple", PHONE);
    const full = await open("full", PHONE);
    const gm = await open("gm", { viewport: { width: 1100, height: 1000 }, deviceScaleFactor: 1 });
    const producer = gm.getByTestId("gm-producer");
    const tvStage = (phase, step) => tv.locator(`[data-testid="tv-act-stage"][data-show-phase="${phase}"]${step ? `[data-show-step="${step}"]` : ""}`);
    const atStep = async (phase, step) => {
      await tvStage(phase, step).waitFor({ timeout: 15_000 });
      await gm.locator(`[data-testid="gm-producer"][data-show-phase="${phase}"][data-show-step="${step}"]`).waitFor();
      for (const p of [simple, full]) await p.locator(`[data-show-phase="${phase}"][data-show-step="${step}"]`).waitFor();
    };
    const pace = (label) => paceTap(producer, label);
    const jump = (label) => producer.getByRole("navigation", { name: "Jump to act" }).getByRole("button", { name: label, exact: true }).click();
    const header = async () => (await tv.getByTestId("tv-act-header").locator("h1").textContent())?.trim();
    /** Draw calls and triangles the TV's renderer reports (`window.__kit3d`, the same numbers as the badge). */
    const sampleBudget = async (where) => {
      await sleep(1200);
      const k = await tv.evaluate(() => window.__kit3d ?? null);
      budget.push({ where, calls: k?.calls, triangles: k?.triangles, maxCalls: k?.maxCalls, maxTriangles: k?.maxTriangles });
      return k;
    };
    const feed = (text) => tv.locator(".rr-tv-toast", { hasText: text });
    const myPos = (id) => tv.evaluate((m) => window.__rrLobby?.positions?.[m] ?? null, id);
    const dbg = () => tv.evaluate(() => JSON.parse(JSON.stringify(window.__rrLobby ?? {})));
    const stageSet = () => tv.getByTestId("tv-lobby").getAttribute("data-stage-set");
    /** D-22: the act's set swapped in (TV attribute + the 3D world's own mounted set). */
    /** The TV's WebGL `<canvas>` element, pinned on the page: a Canvas remount swaps in a different element. */
    const pinCanvas = () => tv.evaluate(() => !!(window.__rrCanvas0 = document.querySelector("canvas")));
    const sameCanvas = () => tv.evaluate(() => !!window.__rrCanvas0 && document.querySelector("canvas") === window.__rrCanvas0 && document.querySelectorAll("canvas").length === 1);
    const expectSet = async (phase) => {
      await until(async () => (await stageSet()) === phase && (await dbg()).set === phase, { what: `stage set ${phase}`, timeout: 10_000 }).catch(() => null);
      const same = await sameCanvas();
      proof.check(`D-22 TV: the ${phase} set swapped in on the SAME <canvas> element (no Canvas remount)`, (await stageSet()) === phase && (await dbg()).set === phase && same, { attr: await stageSet(), set: (await dbg()).set, sameCanvas: same });
    };
    /** D-22: how many scatter targets have their chibi standing on them (within `tol`), and the mean miss. */
    const arrived = async (tol = 0.9) => {
      const d = await dbg();
      const t = Object.entries(d.scatter?.targets ?? {});
      const miss = t.map(([id, [x, z]]) => (d.positions[id] ? Math.hypot(d.positions[id][0] - x, d.positions[id][2] - z) : 99));
      const near = miss.filter((m) => m < tol).length;
      return { key: d.scatter?.key, mode: d.scatter?.mode, targets: t.length, near, meanMiss: +(miss.reduce((a, b) => a + b, 0) / (miss.length || 1)).toFixed(2) };
    };
    /**
     * The Simple phone's JUMP! as seen on the TV: the highest point within 1s of the press. A press that lands
     * while the chibi is still airborne (or a slow frame that skips the apex) gets up to 2 more tries.
     */
    const jumpLift = async () => {
      let best = { base: 0, peak: 0 };
      for (let t = 0; t < 3; t++) {
        await sleep(t ? 900 : 0);
        const base = (await myPos(SIMPLE_SEAT.id))?.[1] ?? 0;
        await simple.getByRole("button", { name: "🦘 JUMP!" }).click();
        let peak = base;
        for (let i = 0; i < 20; i++) {
          peak = Math.max(peak, (await myPos(SIMPLE_SEAT.id))?.[1] ?? base);
          await sleep(50);
        }
        if (peak - base > best.peak - best.base) best = { base, peak };
        if (peak - base > 0.3) break;
      }
      return best;
    };
    const waitAllAnswered = (what) => until(async () => (await showOf(s)).answeredSeatIds?.length >= CROWD, { what, timeout: 15_000 }).catch(() => null);
    /** The phone's first answer button, in whichever act owns the screen. */
    const answer = (page) => page.getByRole("group", { name: "Your answer" }).getByRole("button").first();
    /** D-24: the round countdown as the server, the TV pill and the GM see it. */
    const tvTimer = () => tv.getByTestId("tv-act-header").getByTestId("round-timer");
    /**
     * D-24: the GM pauses the countdown right as a round opens, so a slow headless step never races the 45s
     * expiry or the all-in auto-reveal (all-in never arms while paused); the GM's REVEAL still ends the round.
     */
    const pauseTimer = async (where) => {
      await gm.getByTestId("gm-timer-pause").click();
      await until(async () => (await showOf(s)).roundTimer?.paused === true, { what: `${where}: countdown paused` });
      await tv.locator('[data-testid="tv-act-header"] [data-testid="round-timer"][data-paused="true"]').waitFor();
    };
    /** Simple Mode's HONK! is giant and labelled `📢 HONK!`; Full Mode's chaos bar says `📢 HONK`. */
    const honk = (page, isSimple) => page.getByRole("button", { name: isSimple ? "📢 HONK!" : "📢 HONK", exact: true }).click();

    await proof.step("/tv, /gm and two phones (Simple + Full) join the Demo Family lobby", async () => {
      await tv.goto(gmUrl(s, "/tv"));
      await guardGpu(tv.locator('[data-testid="tv-lobby"][data-scene="ready"]').waitFor({ timeout: 45_000 }));
      proof.check("TV: WebGL island is up (data-webgl=ok)", (await tv.getByTestId("tv-lobby").getAttribute("data-webgl")) === "ok");
      await checkSceneGpu(proof, tv, "TV");
      proof.check("D-22 TV: the WebGL <canvas> element is pinned for identity checks across every set swap", await pinCanvas());
      await gm.goto(gmUrl(s, "/gm"));
      await gm.getByRole("heading", { name: "GM LIVE REMOTE" }).waitFor();
      for (const [page, seat, mode] of [
        [simple, SIMPLE_SEAT, "Simple"],
        [full, FULL_SEAT, "Full"],
      ]) {
        await page.goto(gmUrl(s, "/play"));
        await page.getByRole("heading", { name: "Tap Your Face to Join!" }).waitFor();
        await page.getByRole("radiogroup", { name: "Buttons:" }).getByRole("radio", { name: mode }).click();
        await page.getByRole("radio", { name: new RegExp(seat.name.replace(/[()]/g, "\\$&")) }).click();
        await page.getByRole("button", { name: `🚀 DROP IN AS ${seat.name.toUpperCase()}!` }).click();
        await page.locator(`[data-testid="play-controller"][data-mode="${mode.toLowerCase()}"]`).waitFor();
      }
      await until(async () => (await roomInfo(s)).players.filter((p) => [SIMPLE_SEAT.id, FULL_SEAT.id].includes(p.memberId) && p.connected).length === 2, { what: "both seats online" });
      proof.check("server: both phone seats connected (/api/room/info)", true);
      await until(async () => !!(await myPos(SIMPLE_SEAT.id)) && !!(await myPos(FULL_SEAT.id)), { what: "both chibis spawned on the TV", timeout: 15_000 });
      proof.check("TV: both chibis are on the island", true);
      proof.check("D-22 TV: the lobby set is mounted", (await stageSet()) === "lobby" && (await dbg()).set === "lobby", { attr: await stageSet(), set: (await dbg()).set });
      await sampleBudget("lobby");
    });

    await proof.step("D-25 /tv music: its own mute toggle and volume beside the sound control, CC BY 4.0 credits in the lobby, none on phones", async () => {
      const bar = tv.getByTestId("tv-soundbar");
      const toggle = tv.getByTestId("tv-music-toggle");
      await toggle.waitFor();
      proof.check("TV: the music mood follows the lobby", (await bar.getAttribute("data-music-mood")) === "lobby", await bar.getAttribute("data-music-mood"));
      const credit = (await tv.getByTestId("tv-music-credits").textContent()) ?? "";
      const all = (await tv.getByTestId("tv-music-credits-all").textContent()) ?? "";
      proof.check(
        "TV: the lobby credits the track playing and lists every track's full CC BY 4.0 attribution",
        /Local Forecast/.test(credit) && /Kevin MacLeod/.test(credit) && /CC BY 4\.0/.test(credit) && ["Local Forecast", "Funkorama", "Electro Cabello", "Winner Winner!"].every((t) => all.includes(t)) && all.includes("creativecommons.org/licenses/by/4.0"),
        { credit, all },
      );
      const mutedIs = async (v) => {
        await tv.locator(`[data-testid="tv-soundbar"][data-music-muted="${v}"]`).waitFor({ timeout: 5_000 }).catch(() => null);
        return bar.getAttribute("data-music-muted");
      };
      const was = await mutedIs("false");
      await toggle.click();
      const flipped = await mutedIs("true");
      await toggle.click();
      const back = await mutedIs("false");
      proof.check("TV: the music toggle mutes and unmutes the show music", was === "false" && flipped === "true" && back === "false", { was, flipped, back });
      proof.check("TV: the music volume slider sits next to the toggle", await tv.getByTestId("tv-music-volume").isVisible());
      const phones = (await simple.getByTestId("tv-music-toggle").count()) + (await full.getByTestId("tv-music-toggle").count()) + (await simple.locator("audio").count()) + (await full.locator("audio").count());
      proof.check("phones: no music control and no <audio> element on /play", phones === 0, { phones });
      const panel = await tv.getByTestId("tv-music-credits-all").evaluate((el) => getComputedStyle(el).backgroundColor);
      proof.check("TV: the lobby credits panel is solid cream paper (#FFF8EE, no translucency — 3D_ART_BIBLE HUD rule)", panel === "rgb(255, 248, 238)", panel);
      await named(tv, "tv-lobby-music-credits.png");
    });

    await proof.step("Act 1 · Receipts!: phones lock in, a locked-in phone honks + walks on the TV, GM reveals, scores land", async () => {
      await pace("🚀 START SHOW");
      await tvStage("act1_receipts", "intro").waitFor();
      proof.check("TV: START SHOW opens Act 1 on its own stage (no `act ready` fallback)", (await header()) === "Act 1 · Receipts!" && (await tv.getByTestId("tv-act-ready").count()) === 0, await header());
      await howToPlayFit("act1_receipts", tv, simple);
      await expectSet("act1_receipts");
      // D-29: the default 7s post-reveal auto-advance would race this journey's long reveal checks (the crowd
      // run, the QR snap + /tv reload), so the GM flips the Auto-advance switch off once and paces by hand.
      const autoSwitch = producer.getByTestId("gm-auto-advance");
      if ((await autoSwitch.getAttribute("data-enabled")) !== "false") await autoSwitch.click();
      await producer.locator('[data-testid="gm-auto-advance"][data-enabled="false"]').waitFor({ timeout: 5_000 });
      const autoOff = await showOf(s);
      proof.check("D-29 GM: the Auto-advance switch turns the post-reveal countdown off for the run", autoOff.autoAdvance === false && !autoOff.advanceTimer, { autoAdvance: autoOff.autoAdvance });
      await pace("NEXT →");
      await atStep("act1_receipts", "prompt");
      await tvTimer().waitFor();
      const firstRound = await showOf(s);
      const opened = firstRound.roundTimer;
      const duration = firstRound.prompt.kind === "zoom_roulette" ? 12_000 : 45_000;
      proof.check("D-24 server + TV: the round opens with its countdown, pill on the TV and both phones", opened?.totalMs === duration && !opened.paused && (await simple.getByTestId("round-timer").count()) === 1 && (await full.getByTestId("round-timer").count()) === 1, opened);
      await pauseTimer("Act 1");
      const pausedAt = (await showOf(s)).roundTimer.remainingMs;
      await gm.getByTestId("gm-timer-extend").click();
      await until(async () => (await showOf(s)).roundTimer?.remainingMs >= pausedAt + 15_000 - 50, { what: "+15s lands" });
      const extended = (await showOf(s)).roundTimer;
      proof.check("D-24 GM: ⏸ Pause freezes the countdown (TV shows PAUSED) and +15s adds 15 seconds", extended.paused && extended.remainingMs >= pausedAt + 14_950 && (await tvTimer().getAttribute("data-tone")) === "paused", { pausedAt, extended });
      await sleep(1200);
      proof.check("D-24: a paused countdown holds still", (await showOf(s)).roundTimer.remainingMs === extended.remainingMs);
      await shot(gm, "gm-timer-paused");
      // D-24 on a phone-sized /gm (390×844): the paused pill, ▶ Resume and +15s wrap inside the row, no sideways scroll.
      const gmPhone = await open("gmPhone", PHONE);
      await gmPhone.goto(gmUrl(s, "/gm"));
      const phoneTimer = gmPhone.getByTestId("gm-timer");
      await gmPhone.locator('[data-testid="gm-timer-pause"][aria-pressed="true"]').waitFor();
      await phoneTimer.scrollIntoViewIfNeeded();
      const fit = await phoneTimer.evaluate((row) => {
        const box = row.getBoundingClientRect();
        const kids = [...row.children].map((c) => c.getBoundingClientRect());
        const doc = document.documentElement;
        return { rowSW: row.scrollWidth, rowCW: row.clientWidth, docSW: doc.scrollWidth, docCW: doc.clientWidth, kidsInside: kids.every((k) => k.left >= box.left - 1 && k.right <= box.right + 1), text: row.textContent };
      });
      proof.check("D-24 GM at 390px: ⏸ PAUSED pill + ▶ Resume + +15s fit with zero horizontal overflow", fit.rowSW <= fit.rowCW && fit.docSW <= fit.docCW && fit.kidsInside && /PAUSED/.test(fit.text) && /Resume/.test(fit.text) && /\+15s/.test(fit.text), fit);
      await named(gmPhone, "gm-mobile-timer.png");
      await gmPhone.context().close();
      for (const page of [simple, full]) await answer(page).click();
      for (const page of [simple, full]) await page.locator('[data-testid="play-show-banner"][data-reason="locked"]').waitFor();
      proof.check("phones: both answers accepted → `Locked in` banner over the live Chaos Controller (D-18)", true);
      await until(async () => (await showOf(s)).answeredSeatIds?.length >= 2, { what: "server answeredSeatIds has both phones" });
      proof.check("server: both seats in answeredSeatIds", true);
      // D-18: the locked-in phone is a live controller again.
      const before = await myPos(FULL_SEAT.id);
      const ring = await full.getByTestId("play-move-ring").boundingBox();
      await full.mouse.move(ring.x + ring.width / 2, ring.y + ring.height / 2);
      await full.mouse.down();
      await full.mouse.move(ring.x + ring.width / 2, ring.y + ring.height * 0.15, { steps: 5 });
      await sleep(600);
      await full.mouse.up();
      await sleep(400);
      const after = await myPos(FULL_SEAT.id);
      const moved = before && after ? Math.hypot(after[0] - before[0], after[2] - before[2]) : 0;
      proof.check("TV: the locked-in Full phone's MOVE walks its chibi mid-act", moved > 0.3, { moved: +moved.toFixed(2) });
      await honk(simple, true);
      await feed("honked").first().waitFor();
      proof.check("TV chaos feed: the locked-in Simple phone's giant HONK! lands mid-act", true);
      const hud = await tv.evaluate(() => {
        const head = document.querySelector('[data-testid="tv-act-header"]')?.getBoundingClientRect();
        const toasts = [...document.querySelectorAll(".rr-tv-hud-feed .rr-tv-toast")].map((t) => t.getBoundingClientRect());
        return { timer: !!document.querySelector('[data-testid="tv-act-header"] [data-testid="round-timer"]'), headerBottom: head?.bottom, toastTops: toasts.map((t) => t.top), overlap: toasts.filter((t) => head && t.top < head.bottom && t.bottom > head.top && t.left < head.right && t.right > head.left).length };
      });
      proof.check("D-24 TV (1280×720): with the round timer in the act header, every chaos toast stacks clear below it", hud.timer && hud.toastTops.length > 0 && hud.overlap === 0 && hud.toastTops.every((t) => t >= hud.headerBottom), hud);
      await named(tv, "tv-act1-timer-hud.png");
      // D-22: the crowd drops in only now, so the D-18 move check above runs at a normal headless frame rate.
      for (const [i, id] of BOT_SEATS.entries()) bots.push(await botPlayer(s, i, { type: "join-seat", memberId: id }, squadLedger, squadBots));
      for (let g = 0; g < BOT_GUESTS; g++) bots.push(await botPlayer(s, BOT_SEATS.length + g, { type: "join-guest", name: GUEST_NAMES[g] ?? `Guest ${g + 1}` }, squadLedger, squadBots));
      await until(async () => (await roomInfo(s)).players.filter((p) => p.connected).length >= CROWD, { what: `${CROWD} players online`, timeout: 20_000 });
      await until(async () => Object.keys((await tv.evaluate(() => window.__rrLobby?.positions ?? {})) ?? {}).length >= CROWD, { what: `${CROWD} chibis on the TV`, timeout: 20_000 });
      proof.check(`D-22: ${CROWD} players (2 phones + ${BOT_SEATS.length} seats + ${BOT_GUESTS} guests) are chibis on the TV`, true);
      // Baking 26 chibi atlases starves the headless renderer for a few seconds: let the TV's frame rate recover first.
      await sleep(1500);
      await until(async () => ((await tv.evaluate(() => window.__kit3d?.fps ?? 0)) >= 8 ? true : null), { what: "TV frame rate recovers", timeout: 30_000 }).catch(() => null);
      await shot(simple, "phone-simple-act1-locked");
      await waitAllAnswered("all 28 Act 1 answers in");
      const held = await showOf(s);
      proof.check(`D-24: all ${CROWD} answered while paused → no all-in yet (all-in never arms on a paused clock)`, held.answeredSeatIds.length >= CROWD && held.step === "prompt" && held.roundTimer?.paused && !held.roundTimer.allIn, held.roundTimer);
      proof.check("D-26 server + TV: Receipts stays blind — no livePicks while its round is open, even with every answer in", held.livePicks === undefined && (await tv.getByTestId("tv-lobby").getAttribute("data-live-picks")) === "0", { livePicks: held.livePicks });
      const versionBefore = held.version;
      // Resume: the server re-checks, sees everyone in, and auto-reveals after the 1.5s beat. No REVEAL click.
      const revealsBefore = reveals.gm ?? 0;
      await gm.getByTestId("gm-timer-pause").click();
      await tv.locator('[data-testid="tv-act-header"] [data-testid="round-timer"][data-all-in="true"]').waitFor({ timeout: 5_000 });
      proof.check("D-24 TV: ▶ Resume with everyone in flashes the mint ALL IN! pill", ((await tvTimer().textContent()) ?? "").includes("ALL IN!"));
      await named(tv, "tv-act1-all-in.png");
      await atStep("act1_receipts", "reveal");
      const auto = await showOf(s);
      proof.check(`D-24: all ${CROWD} players in → the server auto-revealed (no REVEAL click), on the version-guarded reveal path`, auto.step === "reveal" && auto.version >= versionBefore + 2 && (reveals.gm ?? 0) === revealsBefore && !auto.roundTimer, { versionBefore, version: auto.version, step: auto.step, gmRevealFrames: (reveals.gm ?? 0) - revealsBefore });
      await until(async () => (await dbg()).scatter?.mode === "live", { what: "live scatter", timeout: 5_000 }).catch(() => null);
      const go = await arrived();
      proof.check("D-22 TV: the reveal scatters every answering seat live (once) toward its marker", go.mode === "live" && go.targets >= CROWD, go);
      // A loaded headless renderer runs 28 physics chibis at a few fps (with three other pages rendering), and the ≥ 0.9 spots
      // spill wide, so a live run is judged by progress (the jostling tail runs late), a reload by arrival.
      const ran = (t) => t.near >= t.targets * 0.8 || t.meanMiss <= go.meanMiss * 0.6;
      await until(async () => ran(await arrived()), { what: "the crowd runs toward its markers", timeout: 20_000 }).catch(() => null);
      const there = await arrived();
      proof.check("D-22 TV: the crowd auto-runs toward its markers (mean miss down ≥ 40%, or ≥ 80% arrived)", ran(there), { go, there });
      const scores = (await showOf(s)).scores;
      proof.check("server: the reveal scored the round (crowd pick, both phones agreed)", (scores[SIMPLE_SEAT.id] ?? 0) > 0 && (scores[FULL_SEAT.id] ?? 0) > 0, scores);
      await tv.getByTestId("tv-scoreboard").getByText(SIMPLE_SEAT.name).waitFor();
      proof.check("TV: the scoreboard pill lists the scorers", true);
      await simple.locator('[data-testid="play-show-banner"][data-reason="reveal"].is-scored').waitFor();
      proof.check("phone: the reveal banner shows this seat's points", /points/.test(await simple.getByTestId("play-show-banner").innerText()));
      await sampleBudget("act1 reveal (28 players)");
      await shot(tv, "tv-act1-reveal");
      await named(tv, D22_SHOTS.act1);
    });

    await proof.step("Act 1 + SNAP QR FLAT, then /tv reloads: the act overlay steps aside and the flat QR scans", async () => {
      const tvAttr = (name) => tv.getByTestId("tv-lobby").getAttribute(name);
      await gm.getByRole("button", { name: "📸 SNAP QR FLAT" }).click();
      await tv.locator('[data-testid="tv-lobby"][data-qr-snapped="true"][data-qr-morph="flat"]').waitFor({ timeout: 30_000 });
      // Reload into a room that is already snapped mid-act (the TV browser refreshed, or the TV was swapped).
      await tv.reload();
      await guardGpu(tv.locator('[data-testid="tv-lobby"][data-scene="ready"]').waitFor({ timeout: 45_000 }));
      await pinCanvas();
      proof.note("D-22: the TV page reloaded on purpose here, so its <canvas> is pinned afresh");
      await checkSceneGpu(proof, tv, "TV (reloaded)");
      await guardGpu(tv.locator('[data-testid="tv-lobby"][data-qr-morph="flat"]').waitFor({ timeout: 30_000 }));
      await tvStage("act1_receipts", "reveal").waitFor({ state: "attached" });
      await until(async () => (await dbg()).scatter?.mode === "settled", { what: "settled scatter after reload", timeout: 8_000 }).catch(() => null);
      await sleep(600);
      const settled = await arrived();
      proof.check("D-22 TV (reloaded mid-reveal): the scatter renders settled (no replay), everyone already on their marker", settled.mode === "settled" && settled.near >= settled.targets * 0.8, settled);
      const covered = {
        actAside: await tvAttr("data-act-aside"),
        stage: await tv.getByTestId("tv-act-stage").isVisible(),
        header: await tv.getByTestId("tv-act-header").isVisible(),
        scoreboard: await tv.getByTestId("tv-scoreboard").isVisible(),
      };
      proof.check("TV (reloaded, Act 1, qrSnapped): act stage, header and scoreboard are hidden, still mounted", covered.actAside === "true" && !covered.stage && !covered.header && !covered.scoreboard, covered);
      await sleep(300);
      // A loaded headless renderer can stall the reloaded TV's first frames for ~35 s (shader compiles for 28 chibis + the flat
      // QR); a real TV GPU doesn't. Wait the stall out instead of failing on Playwright's 30 s default.
      const png = await guardGpu(tv.screenshot({ timeout: 120_000 }));
      fs.writeFileSync(proof.file("tv-act1-reload-snapped-raw.png"), png);
      const joinUrl = (await roomInfo(s)).joinUrl;
      const decoded = await decodeQrPng(gm, png);
      proof.check("jsQR reads the flat QR straight off the reloaded Act 1 TV and decodes to the joinUrl", decoded === joinUrl, { decoded, joinUrl });
      await shot(tv, "tv-act1-reload-snapped");
      await gm.getByRole("button", { name: "🌍 RELEASE 3D QR" }).click();
      await tv.locator('[data-testid="tv-lobby"][data-qr-snapped="false"][data-qr-morph="chaos"]').waitFor({ timeout: 30_000 });
      await tv.getByTestId("tv-act-stage").waitFor({ state: "visible" });
      proof.check("RELEASE: the Act 1 stage comes back once the slab is 3D again", (await tvAttr("data-act-aside")) === "false" && (await tvStage("act1_receipts", "reveal").isVisible()));
      await sampleBudget("act1 snapped reload");
    });

    await proof.step("Act 2 · Freeze Frame!: GM jumps in, the clip freezes, GM UNFREEZE reveals", async () => {
      await jump("Act 2");
      await tvStage("act2_freeze_frame", "intro").waitFor();
      proof.check("TV: header `Act 2 · Freeze Frame!`", (await header()) === "Act 2 · Freeze Frame!", await header());
      await howToPlayFit("act2_freeze_frame", tv, simple);
      await expectSet("act2_freeze_frame");
      await pace("NEXT →");
      await atStep("act2_freeze_frame", "frozen");
      for (const [phone, text] of [[full, "The dog takes the cake"], [simple, "A balloon pops"]]) {
        await phone.locator("#rr-hsp-fs-text").fill(text);
        await phone.getByTestId("hotseat-sentence-send").click();
        await phone.locator('[data-testid="play-show-banner"][data-reason="locked"]').waitFor();
      }
      await full.getByTestId("hotseat-sentence-ballot").waitFor();
      const frozen = await showOf(s);
      proof.check("Predictions stay anonymous while the clip is frozen", frozen.step === "frozen" &&
        frozen.sentence.entries.length === CROWD && frozen.sentence.entries.every((e) => !e.name && !e.seatId && e.votes === undefined));
      for (const phone of [full, simple]) {
        const ballot = phone.getByTestId("hotseat-sentence-ballot");
        const own = ballot.locator("button[data-own]");
        await own.waitFor();
        proof.check("Own prediction is disabled", await own.isDisabled());
        await ballot.locator("button:not([data-own])").first().click();
      }
      proof.check("All Act 2 votes in", !!(await waitAllAnswered("all Act 2 votes in")));
      proof.check("D-26 server: Freeze Frame stays blind — no livePicks while frozen", (await showOf(s)).livePicks === undefined);
      await sleep(800);
      await named(tv, D22_SHOTS.act2);
      await pace("▶ UNFREEZE CLIP!");
      await atStep("act2_freeze_frame", "unfrozen_reveal");
      proof.check("server + TV + phones: frozen → UNFREEZE → unfrozen_reveal", (await showOf(s)).step === "unfrozen_reveal");
      await sampleBudget("act2 reveal");
      await shot(tv, "tv-act2-reveal");
    });

    await proof.step("Act 4 · Hot Seat: phones vote, GM REVEAL, a phone cheers from the reveal bar", async () => {
      await jump("Act 4");
      await tvStage("act3_hot_seat", "intro").waitFor();
      proof.check("TV: header `Act 4 · Family Lore Showdown`", (await header()) === "Act 4 · Family Lore Showdown", await header());
      await howToPlayFit("act3_hot_seat", tv, simple);
      await expectSet("act3_hot_seat");
      answerGate.held = true;
      try {
        await pace("NEXT →");
        await atStep("act3_hot_seat", "vote");
        await pauseTimer("Act 4");
        // D-26 (P1 stage + P2 server joined): the Full phone's tap sends its chibi to the picked choice's pad at once.
        // A TV-side watcher records the first live-pick target the director assigns to that seat, and when.
        const voteShow = await showOf(s);
        const choices = voteShow.prompt?.choices ?? [];
        await tv.evaluate((id) => {
          const w = window;
          // Copy: the debug position arrays are live and mutate every frame.
          const at = w.__rrLobby?.positions?.[id];
          w.__rrHotSeatRun = { id, target: null, at: null, from: at ? [...at] : null };
          // Timing only: when the first target lands. Re-slots come from the director's own history (below), which
          // keeps every spot it hands the seat this round, so a poll between two batches cannot miss one.
          w.__rrHotSeatWatch = setInterval(() => {
            const t = w.__rrLobby?.livePicks?.history?.[id]?.[0];
            if (t && !w.__rrHotSeatRun.target) Object.assign(w.__rrHotSeatRun, { target: [...t], at: performance.now() });
          }, 25);
        }, FULL_SEAT.id);
        const tapAt = await tv.evaluate(() => performance.now());
        // `answer()` taps the first button, i.e. the prompt's first choice.
        const tapped = { choiceId: choices[0]?.id ?? null, index: 0 };
        for (const page of [simple, full]) await answer(page).click();
        // Follow the chibi for up to 10 s, stopping early once it stands at its spot.
        const track = [];
        let r = null;
        let last = null;
        for (let t = 0; t < 40; t++) {
          r = await tv.evaluate(() => window.__rrHotSeatRun);
          const p = await myPos(FULL_SEAT.id);
          if (p) last = p;
          if (r?.target && p) track.push(Math.hypot(p[0] - r.target[0], p[2] - r.target[1]));
          if (track.length && track[track.length - 1] < 0.9) break;
          await sleep(250);
        }
        await tv.evaluate(() => clearInterval(window.__rrHotSeatWatch));
        // P3 (PR #176 review): every spot the director handed this seat this round; entry 0 is the first target.
        const seatHistory = await tv.evaluate((id) => window.__rrLobby?.livePicks?.history?.[id] ?? [], FULL_SEAT.id);
        const retargets = seatHistory.slice(1).map((to) => ({ to }));
        const runShow = await showOf(s);
        const serverPick = runShow.livePicks?.[FULL_SEAT.id] ?? null;
        // The gate held: no bot pick was live during the run, so only the two phones' own chibis sprinted.
        const crowdPicks = Object.keys(runShow.livePicks ?? {}).filter((id) => !PHONE_SEAT_IDS.includes(id)).length;
        const rawLag = r?.at != null ? r.at - tapAt : null;
        // The tapped choice's D-29 pad on the TV's own floor plan (pads.ts markerPlan via the set exports), on the
        // TV's deck tier (the rugs grow with the deck).
        const tvScale = (await tv.evaluate(() => window.__rrLobby?.deck?.scale)) ?? 1;
        const pad = geo.hotSeat(voteShow, tapped.choiceId, tvScale);
        const padCenter = pad.center;
        // Every comparison below runs on raw floats; `fmt` rounds only for the proof payload.
        const rawGap = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : null);
        const fmt = (v) => (v === null || v === undefined ? null : +v.toFixed(2));
        const xz = (p) => (p ? [p[0], p[2]] : null);
        // The target must be a real landing spot of the tapped choice's pad: one of its slots, or a ring / spill /
        // overflow spot around it once the slots are full (choreo.ts `landingSpots`). Another pad may sit closer to an
        // overflow spot, so `nearestPad` is diagnostic only.
        const targetToPadCenter = rawGap(r?.target, padCenter);
        const nearestPad = r?.target ? Object.entries(pad.centers).map(([k, c]) => [rawGap(r.target, c), k]).sort((x, y) => x[0] - y[0])[0]?.[1] : null;
        const targetSlot = r?.target ? pad.slots.findIndex((q) => rawGap(q, r.target) < 1e-6) : -1;
        const targetOnTapped = serverPick?.choiceId === tapped.choiceId && pad.isLandingSpot(r?.target);
        // And the chibi must really run there.
        const { fails, displacement, startGap, endGap } = hotSeatRunVerdict({
          lagMs: rawLag,
          targetOnTapped,
          from: xz(r?.from),
          to: xz(last),
          target: r?.target,
          retargets,
          crowdPicks,
          voting: (await showOf(s)).step === "vote",
        });
        const centerGap = { start: fmt(rawGap(xz(r?.from), padCenter)), end: fmt(rawGap(xz(last), padCenter)) };
        proof.check(
          "D-26/D-29 /play → /tv: the Hot Seat tap targets a landing spot of the tapped choice's own floor pad, and that chibi runs toward it before any reveal",
          fails.length === 0,
          {
            fails,
            seat: FULL_SEAT.id,
            crowdPicks,
            tapped,
            serverPick,
            pad: { key: pad.key, center: padCenter.map(fmt), slots: pad.slots.length, targetSlot },
            targetAssignedMsAfterTap: rawLag === null ? null : Math.round(rawLag),
            retargets,
            target: r?.target,
            targetToPadCenter: fmt(targetToPadCenter),
            nearestPad,
            from: r?.from,
            to: last,
            displacement: fmt(displacement),
            startGap: fmt(startGap),
            endGap: fmt(endGap),
            centerGap,
            track: track.filter((_, i) => i % 4 === 0).map(fmt),
            tv: await tvControl(tv, FULL_SEAT.id),
          },
        );
      } finally {
        // The crowd votes now: the checks below need every pick live.
        answerGate.held = false;
      }
      await until(async () => (await showOf(s)).answeredSeatIds?.length >= 2, { what: "both votes in" });
      await waitAllAnswered("all Act 4 votes in");
      // D-26: every pick is live on the TV before the reveal, and a changed pick is re-broadcast.
      const lp = await until(async () => {
        const sh = await showOf(s);
        return Object.keys(sh.livePicks ?? {}).length >= CROWD ? sh : null;
      }, { what: "livePicks for the whole crowd", timeout: 10_000 }).catch(() => null);
      const picks = lp?.livePicks ?? {};
      await tv.locator(`[data-testid="tv-lobby"][data-live-picks="${Object.keys(picks).length}"]`).waitFor({ timeout: 5_000 }).catch(() => null);
      const tvLive = await tv.getByTestId("tv-lobby").getAttribute("data-live-picks");
      proof.check(
        `D-26 server + TV: the open Hot Seat vote carries livePicks for all ${CROWD} voters (both phones included) and the TV has them`,
        Object.keys(picks).length >= CROWD && picks[SIMPLE_SEAT.id]?.kind === "choice" && picks[FULL_SEAT.id]?.kind === "choice" && Number(tvLive) === Object.keys(picks).length,
        { count: Object.keys(picks).length, tvLive, phones: { simple: picks[SIMPLE_SEAT.id], full: picks[FULL_SEAT.id] } },
      );
      const changer = bots[2];
      const was = picks[changer.stats.me]?.choiceId;
      const other = lp?.prompt?.choices?.find((c) => c.id !== was)?.id;
      changer.send({ type: "show-submit-answer", roundId: lp.prompt.roundId, choiceId: other });
      const changed = await until(async () => ((await showOf(s)).livePicks?.[changer.stats.me]?.choiceId === other ? true : null), { what: "changed pick re-broadcast", timeout: 5_000 }).catch(() => false);
      proof.check("D-26 server: a changed Hot Seat pick is re-broadcast in livePicks at once (no reveal needed)", changed === true, { seat: changer.stats.me, was, now: other });
      // PR #176 review: with every pick in (the changed one included, server-confirmed above), each voter's chibi
      // settles on the spot the TV's director reserved for it on its own pick's pad: nobody shoved off, nobody on a
      // head. One wait with a timeout that fails the step; the last reading goes into the proof.
      const tvScaleNow = (await tv.evaluate(() => window.__rrLobby?.deck?.scale)) ?? 1;
      const settledShow = await showOf(s);
      let unsettled = null;
      const settled = await until(
        async () => {
          const seen = await tv.evaluate((ids) => {
            const L = window.__rrLobby;
            return ids.map((id) => ({ id, spot: L?.livePicks?.history?.[id]?.at(-1) ?? null, at: L?.positions?.[id] ? [...L.positions[id]] : null, c: L?.inspect?.(id) ?? null }));
          }, Object.keys(settledShow.livePicks ?? {}));
          const bad = seen
            .map(({ id, spot, at, c }) => {
              const choiceId = settledShow.livePicks[id]?.choiceId;
              const fails = [];
              if (!spot || !geo.hotSeat(settledShow, choiceId, tvScaleNow).isLandingSpot(spot)) fails.push("spot not on its pick's pad");
              if (!at) fails.push("no position");
              else {
                if (spot && Math.hypot(at[0] - spot[0], at[2] - spot[1]) > HOT_SEAT_HOME_SLACK) fails.push("off its spot");
                if (at[1] > DECK_REST_MAX_Y) fails.push("on someone's head");
              }
              if (!c || c.autoRun) fails.push("still running");
              else if (!c.holding) fails.push("not holding its spot");
              return fails.length ? { id, choiceId, spot, at: at?.map((v) => +v.toFixed(2)), fails } : null;
            })
            .filter(Boolean);
          unsettled = { voters: seen.length, bad };
          return seen.length >= CROWD && bad.length === 0 ? unsettled : null;
        },
        { what: "every live-pick chibi settled on its own reserved spot", timeout: 15_000 },
      ).catch((e) => {
        proof.check(HOT_SEAT_SETTLED, false, unsettled);
        throw e;
      });
      proof.check(HOT_SEAT_SETTLED, true, settled);
      await pace("🎉 REVEAL");
      await atStep("act3_hot_seat", "reveal");
      proof.check("D-26 server + TV: livePicks disappear at the reveal (revealData.seatPicks takes over)", (await showOf(s)).livePicks === undefined && (await tv.getByTestId("tv-lobby").getAttribute("data-live-picks")) === "0");
      await until(async () => (await arrived()).key?.startsWith("act3_hot_seat") && (await arrived()).mode === "live", { what: "act 4 scatter", timeout: 5_000 }).catch(() => null);
      proof.check("D-22 TV: the Hot Seat reveal scatters the crowd live", (await arrived()).mode === "live" && (await arrived()).key?.startsWith("act3_hot_seat"), await arrived());
      const bar = full.getByTestId("hotseat-reveal-bar");
      await bar.waitFor();
      await bar.getByRole("button", { name: /Crushed it/ }).click();
      await feed(`${FULL_SEAT.name} says they crushed it`).first().waitFor();
      proof.check("TV chaos feed: the phone's 🔥 Crushed it reaction from the Hot Seat reveal bar", true);
      await sampleBudget("act3 reveal (28 players)");
      await sleep(4500);
      await shot(tv, "tv-act3-reveal");
      await named(tv, D22_SHOTS.act3);
    });

    await proof.step(`Act 4 · Finish the Sentence (DER-79): the GM jumps to it, ${CROWD} players write, the all-in beat opens the vote, nobody votes for themselves, the crown pays once; then the GM jumps to a Feud board and Personal Jeopardy`, async () => {
      const strip = producer.getByTestId("gm-round-jumper");
      await strip.waitFor({ timeout: 10_000 });
      const chips = () => strip.locator("button[data-jump-round]").evaluateAll((bs) => bs.map((b) => ({ index: Number(b.dataset.jumpRound), kind: b.dataset.kind, title: b.title.trim(), disabled: b.disabled })));
      const lineup = await chips();
      await checkAct3Lineup(s, proof, lineup);
      const order = lineup.map((c) => c.kind);
      const act3Total = (await showOf(s)).totalRounds;
      const items = await act3StripItems(strip);
      const phaseProblem = act3PhaseProblem(items);
      // Every round plays (the strip has one chip per round), phase by phase (DER-110), Personal Jeopardy last.
      proof.check(
        "GM: the `Jump to round` strip has one chip per Act 4 round: all eligible Finish the Sentence rounds, the Family Feud boards, each phase named once and in order, Personal Jeopardy last",
        order.length === act3Total &&
          order.filter((k) => k === "family_feud").length >= 2 &&
          order.filter((k) => k === "personal_jeopardy").length === 1 &&
          order.at(-1) === "personal_jeopardy" &&
          phaseProblem === null,
        { order, act3Total, phaseProblem, items },
      );
      // Personal Jeopardy is pinned outside the scrolling strip, so it is always one tap.
      const pin = await producer.getByTestId("gm-round-pinned").locator("button[data-jump-round]").boundingBox().catch(() => null);
      const vp = gm.viewportSize();
      proof.check("GM: Personal Jeopardy's chip is pinned and fully on screen", !!pin && pin.x >= 0 && pin.x + pin.width <= vp.width + 1 && pin.width > 40, { pin, vp });
      /** Taps the first enabled chip of `kind` (or round `index`) and waits until that round is open (a GM jump bumps the version once). */
      const jumpTo = async (kind, index = null) => {
        const chip = (await chips()).find((c) => c.kind === kind && !c.disabled && (index === null || c.index === index));
        if (!chip) throw new Error(`no ${kind} chip to jump to`);
        await strip.locator(`button[data-jump-round="${chip.index}"]`).scrollIntoViewIfNeeded();
        const v = (await showOf(s)).version;
        await strip.locator(`button[data-jump-round="${chip.index}"]`).click();
        const sh = await until(async () => {
          const x = await showOf(s);
          return x.roundIndex === chip.index && x.prompt?.kind === kind && x.step === "vote" ? x : null;
        }, { what: `🎯 Jump to round ${chip.index + 1} (${kind})` });
        return { sh, chip, v };
      };

      // 1) 🎯 Jump to round → Finish the Sentence, writing.
      const gmBefore = sentTypes.gm.length;
      const { sh: open, chip, v } = await jumpTo("finish_sentence");
      const roundId = open.prompt.roundId;
      proof.check(
        "server: `show-jump-round` opens Finish the Sentence at its writing stage, untimed and with no livePicks, one version later",
        open.sentence?.stage === "writing" && open.sentence.entries.length === 0 && !open.roundTimer && !open.livePicks && open.version === v + 1 && sentTypes.gm.slice(gmBefore).includes("show-jump-round"),
        { roundIndex: open.roundIndex, chip, stage: open.sentence?.stage, version: open.version, v, timer: open.roundTimer, gmSent: sentTypes.gm.slice(gmBefore) },
      );
      await tv.locator('[data-testid="hotseat-sentence"][data-stage="writing"]').waitFor({ timeout: 15_000 });
      for (const p of [simple, full]) await p.locator('[data-testid="hotseat-sentence-play"][data-stage="writing"]').waitFor({ timeout: 15_000 });
      const how = { tv: await tv.getByTestId("hotseat-how").count(), phone: (await full.getByTestId("hotseat-how").textContent().catch(() => ""))?.trim() };
      proof.check("TV + phone: a one-line `How it works` pill explains the round", how.tv >= 1 && !!how.phone, how);
      await shot(tv, "tv-sentence-writing");

      // 2) Both phones write (the bots already have); the GM sees who wrote what, the room never does.
      const endings = { [SIMPLE_SEAT.id]: "Grandma's secret ending 7f3", [FULL_SEAT.id]: "Sam's secret ending 9c1" };
      for (const [p, seat] of [[simple, SIMPLE_SEAT], [full, FULL_SEAT]]) {
        await p.locator("#rr-hsp-fs-text").fill(endings[seat.id]);
        await p.getByTestId("hotseat-sentence-send").click();
      }
      await gm.getByTestId("gm-sentence-entries").filter({ hasText: endings[FULL_SEAT.id] }).waitFor({ timeout: 10_000 });
      proof.check("GM: the host board lists each ending with its writer", (await gm.getByTestId("gm-sentence-entries").innerText()).includes(FULL_SEAT.name));
      // 3) Everyone is in: the all-in beat opens the vote by itself (no GM tap).
      const voting = await until(async () => {
        const x = await showOf(s);
        return x.sentence?.stage === "voting" ? x : null;
      }, { what: "the all-in beat opens the vote", timeout: 15_000 });
      proof.check(
        `server: all ${CROWD} endings in → the vote opens by itself (no GM show-next), one entry per writer, anonymous`,
        !!voting && voting.sentence.entries.length === CROWD && voting.sentence.entries.every((e) => !e.seatId && !e.name && e.votes === undefined && !e.crowned) && !sentTypes.gm.slice(gmBefore).includes("show-next"),
        { stage: voting?.sentence?.stage, entries: voting?.sentence?.entries?.length, submitted: voting?.sentence?.submittedSeatIds?.length, gmSent: sentTypes.gm.slice(gmBefore) },
      );
      if (!voting) await pace("🗳️ START VOTING");
      const roomNow = await http(gmUrl(s, "/api/room/info"));
      const ballot = roomNow.json?.showState?.sentence?.entries ?? [];
      // The ballot must exist (every ending on it) before "nobody's name on it" means anything.
      proof.check(
        "public room state: the open ballot has every ending, none with a writer's seat or name, and no `sentenceBoard`",
        roomNow.json?.showState?.sentence?.stage === "voting" && ballot.length === CROWD && !roomNow.text.includes("sentenceBoard") && ballot.every((e) => !e.seatId && !e.name && e.votes === undefined),
        { stage: roomNow.json?.showState?.sentence?.stage, entries: ballot.length, sample: ballot.slice(0, 3) },
      );
      // 4) Each phone sees its own ending marked `Your entry` and can't pick it (told privately by show-sentence-mine).
      for (const p of [simple, full]) await p.locator('[data-testid="hotseat-sentence-ballot"]').waitFor({ timeout: 10_000 });
      const own = {};
      for (const [p, seat] of [[simple, SIMPLE_SEAT], [full, FULL_SEAT]]) {
        const b = p.locator('[data-testid="hotseat-sentence-ballot"] button[data-own]');
        await b.first().waitFor({ timeout: 10_000 });
        own[seat.id] = { count: await b.count(), text: (await b.first().innerText().catch(() => "")).trim(), disabled: await b.first().isDisabled().catch(() => null) };
      }
      proof.check(
        "phones: exactly one ballot entry is `Your entry` (their own ending), and it is disabled",
        Object.entries(own).every(([seat, o]) => o.count === 1 && o.disabled === true && o.text.includes(endings[seat])),
        own,
      );
      await shot(full, "phone-sentence-ballot");
      // 4b) The long ballot (12 endings of 100 wide characters) fits the TV at 720p and 1080p, page by page,
      // with no ending clipped; a 360x640 phone scrolls the ballot with a cue and can reach (and tap) the last ending.
      const tvFit = async () =>
        tv.evaluate(async () => {
          // Each page swap pops its rows in (a 320 ms spring that overshoots its scale): measure them at rest.
          const grid = document.querySelector('[data-testid="hotseat-sentence-entries"]');
          await Promise.all((grid?.getAnimations({ subtree: true }) ?? []).map((a) => a.finished.catch(() => null)));
          // the boxes that clip: the stage, the sentence column (overflow: clip) and the ballot grid (overflow: hidden)
          const boxes = ['[data-testid="hotseat-tv"]', '[data-testid="hotseat-sentence"]', '[data-testid="hotseat-sentence-entries"]'].map((q) => document.querySelector(q)?.getBoundingClientRect());
          const inside = (r) => boxes.every((b) => b && r.top >= b.top - 1 && r.bottom <= b.bottom + 1 && r.left >= b.left - 1 && r.right <= b.right + 1);
          const pager = document.querySelector('[data-testid="hotseat-sentence-pager"]');
          const rows = [...document.querySelectorAll('[data-testid="hotseat-sentence-entries"] > li')].map((li) => {
            const r = li.getBoundingClientRect();
            const t = li.querySelector(".rr-hs-fs-text");
            return { id: li.dataset.entryId, top: r.top, bottom: r.bottom, left: r.left, right: r.right, textClipped: !!t && t.scrollHeight > t.clientHeight + 1, len: [...(t?.textContent ?? "")].length };
          });
          const off = rows.filter((r) => !inside(r) || r.textClipped);
          return { vw: innerWidth, vh: innerHeight, page: pager?.dataset.page ?? null, pages: pager?.dataset.pages ?? null, rows: rows.length, longest: Math.max(0, ...rows.map((r) => r.len)), off };
        });
      // The TV cycles pages by itself (7s each): wait on every page in turn so each one is checked, at both sizes.
      const tvFits = [];
      const seenAll = [];
      for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
        await tv.setViewportSize(size);
        await sleep(400);
        const first = await tvFit();
        const pages = Number(first.pages ?? 1);
        const seen = new Set();
        await until(
          async () => {
            const f = await tvFit();
            if (f.page && !seen.has(f.page)) {
              seen.add(f.page);
              tvFits.push({ size: `${size.width}x${size.height}`, ...f });
            }
            return seen.size >= pages ? true : null;
          },
          { what: `every ballot page at ${size.width}x${size.height}`, timeout: pages * 7_000 + 10_000 },
        ).catch(() => null);
        seenAll.push({ size: `${size.width}x${size.height}`, pages, seen: seen.size });
      }
      await tv.setViewportSize(TV_VIEWPORT);
      proof.check(
        `TV: the ${CROWD}-ending ballot (12 of them 100 wide characters) pages so every row on EVERY page is inside the stage and no ending is clipped, at 720p and 1080p`,
        tvFits.every((f) => f.rows > 0 && f.off.length === 0 && Number(f.pages) > 1) && tvFits.some((f) => f.longest >= 100) && seenAll.every((x) => x.pages > 1 && x.seen === x.pages),
        { seenAll, tvFits },
      );
      await full.setViewportSize({ width: 360, height: 640 });
      await sleep(300);
      const cue = await full.getByTestId("hotseat-sentence-scroll-cue").isVisible().catch(() => false);
      const last = full.locator('[data-testid="hotseat-sentence-ballot"] button[data-entry-id]').last();
      await last.scrollIntoViewIfNeeded();
      const reach = await last.evaluate((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
        return { top: r.top, bottom: r.bottom, vh: innerHeight, hittable: !!hit && (hit === b || b.contains(hit)) };
      });
      proof.check("phone 360x640: the long ballot shows a scroll cue and its last ending scrolls into view, tappable", cue && reach.top >= 0 && reach.top < reach.vh && reach.hittable, { cue, reach });
      await full.evaluate(() => scrollTo(0, 0));
      await full.setViewportSize(PHONE.viewport);
      // 5) A self-vote is refused (`self_vote`) and changes nothing.
      const prober = bots[3];
      const mineId = await until(async () => prober.stats.mine[roundId] ?? null, { what: "the prober bot learns its own entry", timeout: 10_000 }).catch(() => null);
      const errs = prober.stats.errors.length;
      // The GM's host board has every ending's vote count: a self-vote that replaced the seat's vote would move two.
      const tallies = () => gm.locator('[data-testid="gm-sentence-entries"] > li[data-seat-id]').evaluateAll((ls) => Object.fromEntries(ls.map((l) => [l.dataset.seatId, Number(l.dataset.votes)])));
      const talliesPre = await tallies();
      const pre = await showOf(s);
      prober.send({ type: "show-sentence-vote", roundId, entryId: mineId });
      const refused = await until(async () => prober.stats.errors.slice(errs).find((e) => e.code) ?? null, { what: "the self-vote is refused", timeout: 5_000 }).catch(() => null);
      await sleep(500);
      const post = await showOf(s);
      const talliesPost = await tallies();
      const votedBy = (x) => (x.sentence?.votedSeatIds ?? []).includes(prober.stats.me);
      proof.check(
        "server: a vote for your own ending is refused (`self_vote`): the seat's vote, the version and the scoreboard don't move",
        !!mineId && refused?.code === "self_vote" && post.version === pre.version && votedBy(post) === votedBy(pre) && JSON.stringify(post.scores) === JSON.stringify(pre.scores) &&
          Object.keys(talliesPre).length === CROWD && JSON.stringify(talliesPost) === JSON.stringify(talliesPre),
        { mineId, refused, version: [pre.version, post.version], voted: [votedBy(pre), votedBy(post)], talliesPre, talliesPost },
      );
      // 6) The Full phone votes; Grandma (Simple) sits it out, so the GM crowns the winner.
      await full.locator('[data-testid="hotseat-sentence-ballot"] button[data-entry-id]:not([data-own])').first().click();
      const tallied = await until(async () => {
        const x = await showOf(s);
        return x.sentence?.votedSeatIds?.length >= CROWD - 1 ? x : null;
      }, { what: "every vote but Grandma's", timeout: 15_000 }).catch(() => showOf(s));
      proof.check(`server: ${CROWD - 1} votes in (everyone but Grandma), still voting, nothing revealed`, tallied.sentence?.stage === "voting" && tallied.sentence.votedSeatIds.length === CROWD - 1 && !tallied.sentence.votedSeatIds.includes(SIMPLE_SEAT.id) && tallied.step === "vote", { voted: tallied.sentence?.votedSeatIds?.length, stage: tallied.sentence?.stage });
      // 7) 👑 REVEAL WINNER: every ending signed, the crown on the most-voted, +200 a vote and +300 a crown, once.
      await pace("👑 REVEAL WINNER");
      await atStep("act3_hot_seat", "reveal");
      const rv = await showOf(s);
      const ents = rv.sentence?.entries ?? [];
      const top = Math.max(0, ...ents.map((e) => e.votes ?? 0));
      const expected = {};
      for (const e of ents) {
        const pts = (e.votes ?? 0) * 200 + (e.crowned ? 300 : 0);
        if (pts) expected[e.seatId] = (expected[e.seatId] ?? 0) + pts;
      }
      const paid = rv.revealData?.points ?? {};
      const paysOk = Object.entries(expected).every(([k, n]) => paid[k] === n) && Object.entries(paid).every(([k, n]) => !n || expected[k] === n);
      proof.check(
        "server: the reveal signs every ending, crowns the most-voted, and pays +200 per vote and +300 per crown (votes add up to the ballots)",
        rv.sentence?.stage === "revealed" &&
          ents.length === CROWD &&
          ents.every((e) => e.seatId && e.name && typeof e.votes === "number" && !!e.crowned === (top > 0 && e.votes === top)) &&
          ents.reduce((a, e) => a + e.votes, 0) === CROWD - 1 &&
          paysOk,
        { top, crowned: ents.filter((e) => e.crowned).map((e) => e.seatId), expected, paid },
      );
      // The reveal may page: wait across a full cycle for the crowned ending, whichever page it is on.
      const crownedId = ents.find((e) => e.crowned)?.id ?? null;
      await tv.locator('[data-testid="hotseat-sentence"][data-stage="revealed"]').waitFor({ timeout: 10_000 });
      const crownOnTv = await until(
        async () => ((await tv.locator(`[data-testid="hotseat-sentence-entries"] > li[data-entry-id="${crownedId}"][data-crowned="true"]`).count()) > 0 ? true : null),
        { what: "the crowned ending on the TV", timeout: Math.ceil(CROWD / 6) * 7_000 + 10_000 },
      ).catch(() => false);
      proof.check("TV: the revealed board names the writers and marks the crowned ending", !!crownedId && crownOnTv && (await tv.getByTestId("hotseat-sentence-author").count()) >= 1, { crownedId });
      await shot(tv, "tv-sentence-reveal");
      await shot(full, "phone-sentence-reveal");

      // 8) 🎯 Jump to round → a Family Feud board, then Personal Jeopardy (the finale).
      const { sh: board } = await jumpTo("family_feud");
      await tv.locator('[data-testid="hotseat-tv"][data-step="vote"][data-kind="family_feud"]').waitFor({ timeout: 15_000 });
      // (a board the jump opens can already be `playing` when its author is the only rep left to buzz)
      proof.check("server + TV: `show-jump-round` opens a Family Feud board at its faceoff (or straight into play)", ["faceoff", "playing"].includes(board.feud?.stage) && board.feud.tiles.length >= 3, { roundIndex: board.roundIndex, stage: board.feud?.stage });
      const { sh: jep } = await jumpTo("personal_jeopardy");
      await tv.locator('[data-testid="hotseat-tv"][data-step="vote"][data-kind="personal_jeopardy"]').waitFor({ timeout: 15_000 });
      proof.check("server + TV: `show-jump-round` opens Personal Jeopardy, the last round, on its board", jep.roundIndex === jep.totalRounds - 1 && jep.jeopardy?.phase === "board", { roundIndex: jep.roundIndex, totalRounds: jep.totalRounds, phase: jep.jeopardy?.phase });
      await shot(gm, "gm-round-jumper");

      // 9) The crown pays once. Revisit the scored Finish the Sentence round: it plays again (the phones
      // write and vote), and its reveal is a replay that pays nothing.
      const before = (await showOf(s)).version;
      const { sh: again } = await jumpTo("finish_sentence", chip.index);
      proof.check("server: revisiting the scored round opens it fresh at writing", again.sentence?.stage === "writing" && again.version > before, { stage: again.sentence?.stage });
      for (const [p, seat] of [[simple, SIMPLE_SEAT], [full, FULL_SEAT]]) {
        await p.locator('[data-testid="hotseat-sentence-play"][data-stage="writing"]').waitFor({ timeout: 15_000 });
        await p.locator("#rr-hsp-fs-text").fill(`${endings[seat.id]} (again)`);
        await p.getByTestId("hotseat-sentence-send").click();
      }
      await until(async () => ((await showOf(s)).sentence?.submittedSeatIds?.length >= 2 ? true : null), { what: "two endings on the replay", timeout: 15_000 });
      if ((await showOf(s)).sentence?.stage === "writing") await pace("🗳️ START VOTING");
      await full.locator('[data-testid="hotseat-sentence-ballot"] button[data-entry-id]:not([data-own])').first().click();
      await until(async () => ((await showOf(s)).sentence?.votedSeatIds?.includes(FULL_SEAT.id) ? true : null), { what: "Sam's replay vote", timeout: 15_000 });
      const scoresBefore = (await showOf(s)).scores;
      if ((await showOf(s)).step !== "reveal") await pace("👑 REVEAL WINNER");
      await atStep("act3_hot_seat", "reveal");
      const replay = await showOf(s);
      proof.check(
        "server: the replayed round's reveal is marked already scored, pays nothing, and leaves the scoreboard exactly as it was (the crown pays once)",
        replay.roundIndex === chip.index &&
          replay.revealData?.alreadyScored === true &&
          Object.values(replay.revealData?.points ?? {}).every((n) => !n) &&
          (replay.sentence?.entries ?? []).some((e) => (e.votes ?? 0) > 0) &&
          JSON.stringify(replay.scores) === JSON.stringify(scoresBefore),
        { roundIndex: replay.roundIndex, alreadyScored: replay.revealData?.alreadyScored, points: replay.revealData?.points, scoresBefore, scoresAfter: replay.scores },
      );
    });

    await proof.step("Act 3 · Save 2026!: Shared Orders — squads of phones work one big control together (#112), the tank fills and auto-advances, the vault is mashed and auto-launches", async () => {
      await jump("Act 3");
      await tvStage("act4_save_2026", "intro").waitFor();
      proof.check("TV: header `Act 3 · Save 2026!`", (await header()) === "Act 3 · Save 2026!", await header());
      await howToPlayFit("act4_save_2026", tv, simple);
      await expectSet("act4_save_2026");
      await until(async () => (await dbg()).rocket?.state === "pad", { what: "rocket on its pad", timeout: 8_000 }).catch(() => null);
      proof.check("D-22 TV: the rocket waits on its launchpad", (await dbg()).rocket?.state === "pad", (await dbg()).rocket);
      await pace("NEXT →");
      await atStep("act4_save_2026", "stage1_switchboard");
      const pub0 = (await showOf(s)).coopState;
      proof.check(
        "DER-184: one shared all-hands order opens a six-order tank",
        pub0.fuel === 0 && pub0.tasksToFill === 6 && pub0.orders.length === 1 && pub0.orders[0].orderKind === "all_hands" && pub0.orders[0].members.length === pub0.waitingOn.length,
        { fuel: pub0.fuel, tasksToFill: pub0.tasksToFill, orders: pub0.orders?.map((q) => `${q.id}:${q.control}×${q.members.length}`) },
      );
      // The tank waits for every phone. When the stage opens nobody has played yet: the TV names who it is
      // waiting on, and the GM remote lists every seat with a Skip.
      const tvWaiting = await tv.getByTestId("save2026-tv-waiting-on").innerText({ timeout: 5_000 }).catch(() => null);
      const gmCrew = await gm.locator('[data-testid^="gm-crew-"]:not([data-testid="gm-crew-waiting"])').count();
      proof.check(
        "#95 TV + GM: as the stage opens, the TV names who it is waiting on and the GM remote lists every seat with a Skip",
        /^Everyone plays! Waiting on: .+ \+\d+ more$/i.test(tvWaiting ?? "") && gmCrew >= 28,
        { tvWaiting, gmCrew },
      );
      squadGate.open = true;
      /**
       * One phone's Shared Orders screen at every ACT4_PHONE_SIZES size (`act4Fit`), its control live and the
       * bots in its squad waiting on it: no scroll, the squad line and the one control on screen, the control above
       * its floor. Reduced motion, so a nudging toy is measured at rest. Screenshots at 390×844 and 360×560.
       */
      const act4PhoneFit = async (label, page, simpleMode, kind) => {
        const sizes = {};
        await page.emulateMedia({ reducedMotion: "reduce" });
        for (const size of ACT4_PHONE_SIZES) {
          await page.setViewportSize({ width: size.width, height: size.height });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const seen = await page.evaluate(measureAct4Screen);
          const fails = act4Fit(seen, { simple: simpleMode, size, kind });
          const key = `${size.width}x${size.height}`;
          sizes[key] = { ok: fails.length === 0, fails, control: seen.control && `${seen.control.kind}:${seen.control.px}px`, scroll: [seen.scrollW, seen.scrollH] };
          if (fails.length) sizes[key].seen = seen;
          if (size.height === 844 || size.height === 560) await named(page, `act4-phone-${label}-${key}.png`);
        }
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.setViewportSize(PHONE.viewport);
        return { ok: Object.values(sizes).every((x) => x.ok), ...sizes };
      };
      const phoneOf = { [FULL_SEAT.id]: ["full", full, false], [SIMPLE_SEAT.id]: ["simple", simple, true] };
      const fitResult = {};
      const phoneText = {};
      const tvFaces = {};
      const gmBefore = sentTypes.gm.length;
      const tSolve = Date.now();
      let sawAdvancing = false;
      let moved = null;
      let shotTaken = false;
      // A phone's gesture runs beside the loop, one per phone, so the bot-only squads keep going meanwhile.
      const phoneBusy = new Map();
      /** Squad attempts a phone's real gesture led: { phone, key, kind, how }. */
      const driven = [];
      while (Date.now() - tSolve < ACT4_JOURNEY_LIMIT_MS) {
        const pub = await showOf(s);
        recordCoop(squadLedger, pub.coopState, "poll");
        if (pub.coopState?.advancing || bots.some((b) => b.stats.sawAdvancing)) sawAdvancing = true;
        if (pub.step !== "stage1_switchboard") {
          moved = pub;
          break;
        }
        for (const [seat, [label, page, simpleMode]] of Object.entries(phoneOf)) {
          const move = squadMoveFor(pub, seat);
          if (!move || phoneBusy.has(seat) || driven.some((d) => d.phone === label && d.key === move.key)) continue;
          const part = move.squad.members.find(m => m.seatId === seat);
          const rec = { phone: label, key: move.key, kind: part.control, how: null };
          driven.push(rec);
          const work = async () => {
            await page.locator('[data-testid="save2026-control"][data-live]').waitFor({ timeout: 5_000 });
            if (!fitResult[label]) {
              // The first time this phone is called: what it says, what the TV shows for its squad, and its fit.
              const lines = (await page.getByTestId("save2026-play-switchboard").innerText()).split("\n").map((l) => l.trim()).filter(Boolean);
              const squadLine = (await page.getByTestId("save2026-squad-line").innerText()).trim();
              const word = (await page.locator(".s26-control-label").innerText()).trim();
              phoneText[label] = { lines, squadLine, word, ok: squadLine.length > 0 && lines.every((l) => squadLine.replace(/\s+/g, " ").includes(l.replace(/\s+/g, " ")) || l === word) };
              const card = tv.getByTestId(`save2026-squad-${move.squad.id}`);
              tvFaces[label] = { members: move.squad.members.length, faces: await card.locator("[data-face]").count().catch(() => 0), call: await card.innerText().catch(() => "") };
              if (!shotTaken) {
                shotTaken = true;
                await named(tv, "act4-sync-orders.png");
              }
              await named(page, `act4-phone-${label}-squad.png`);
              fitResult[label] = await act4PhoneFit(label, page, simpleMode, part.control);
            }
            if (part.holder) {
              await page.getByTestId("save2026-control").hover();
              await page.mouse.down();
              try {
                await until(async () => (await showOf(s)).coopState?.orders?.[0]?.id !== move.squad.id, { what: "safety hold released", timeout: 25_000 });
                rec.how = "continuous hold";
              } finally { await page.mouse.up(); }
            } else rec.how = await workControl(page);
          };
          phoneBusy.set(
            seat,
            work()
              .catch((e) => (rec.how = `missed (${String(e.message).slice(0, 80)})`))
              .finally(() => phoneBusy.delete(seat)),
          );
        }
        await sleep(150);
      }
      await Promise.all(phoneBusy.values());
      recordCoop(squadLedger, (await showOf(s)).coopState, "poll");
      const gmAct4 = sentTypes.gm.slice(gmBefore);
      const after = moved?.coopState;
      proof.check(
        "#112 phones: the one big control fits one screen in Full and Simple at 390×844, 360×640 and 360×560 — no scroll, squad line and control on screen, control ≥ 64px Full / ≥ 72px Simple",
        !!fitResult.full?.ok && !!fitResult.simple?.ok,
        Object.keys(fitResult).length ? fitResult : "never measured: no phone was dealt into a squad",
      );
      proof.check(
        "#112 phones: a called phone shows its dependency banner and control label",
        !!phoneText.full?.ok && !!phoneText.simple?.ok,
        phoneText,
      );
      proof.check(
        "#112 TV: the called phone's squad card shows every member's face",
        Object.keys(tvFaces).length === 2 && Object.values(tvFaces).every((t) => t.faces === t.members),
        tvFaces,
      );
      const verdicts = squadVerdicts(driven, squadLedger.outcomes);
      proof.check(
        "#112 phones + server: each phone's real gesture (tap / hold / spin / pull) led a squad the server scored a success (coopState.orders), not the phone's own echo",
        ["full", "simple"].every((p) => verdicts.some((v) => v.phone === p && v.server === "success")),
        verdicts,
      );
      const outcomes = [...squadLedger.outcomes.values()];
      const withSimple = outcomes.filter((o) => o.members.includes(SIMPLE_SEAT.id));
      // Cozy gives every squad the long window; Unhinged only a squad with a Simple phone in it.
      const spice = (await http(gmUrl(s, "/api/gm/spice"))).json?.spice;
      const fullWindow = spice === "cozy" ? 3_500 : 2_500;
      proof.check(
        `#112 server: a squad with the Simple phone gets the 3.5 s window, every other squad ${fullWindow / 1000} s (${spice})`,
        withSimple.length > 0 && withSimple.every((o) => o.windowMs === 3_500) && outcomes.filter((o) => !o.members.includes(SIMPLE_SEAT.id)).every((o) => o.windowMs === fullWindow),
        { spice, simple: withSimple.map((o) => o.windowMs), others: [...new Set(outcomes.filter((o) => !o.members.includes(SIMPLE_SEAT.id)).map((o) => o.windowMs))] },
      );
      const succeeded = new Set(outcomes.filter((o) => o.phase === "success").flatMap((o) => o.members));
      proof.check(
        "#95 server: the tank filled only once nobody was left on its waiting list — every seat was in at least one successful squad — with no GM skip",
        !!after && (after.waitingOn ?? []).length === 0 && !gmAct4.includes("show-coop-excuse") && succeeded.size >= CROWD,
        { waitingOn: after?.waitingOn, seatsInASuccess: succeeded.size, crowd: CROWD, gmFrames: gmAct4 },
      );
      const tankTrail = squadLedger.tanks.get(`poll|${after?.missionVisit}`)?.trail ?? [];
      proof.check(
        "#98 server: every frame's tank state (coopState.tank), per socket and across polls, moved only forward, filling → (held →) full, matching its fuel, waiting list and frozen target, and the earned fill ended full",
        squadLedger.tankErrors.length === 0 && tankTrail[0] === "filling" && tankTrail.at(-1) === "full" && after?.tank === "full",
        { tankTrail, errors: squadLedger.tankErrors.slice(0, 5), tank: after?.tank },
      );
      proof.check(
        "#112 server: squad successes fill the fuel tank → TANK FULL beat → the show auto-advances to the vault with NO GM click, earned (not forced)",
        !!moved && sawAdvancing && after.switchboardCleared && !after.switchboardForced && (after.tasksDone ?? 0) >= (pub0.tasksToFill ?? 1) && !gmAct4.some((t) => t === "show-next" || t === "show-force-launch"),
        { ms: Date.now() - tSolve, journeyLimitMs: ACT4_JOURNEY_LIMIT_MS, hitJourneyLimit: !moved, sawAdvancing, tasksDone: after?.tasksDone, tasksMissed: after?.tasksMissed, tasksToFill: pub0.tasksToFill, gmFrames: gmAct4, switchboardForced: after?.switchboardForced },
      );
      await atStep("act4_save_2026", "stage2_vault_launch");
      const mash = full.getByTestId("save2026-launch");
      for (let i = 0; i < 6; i++) await mash.click();
      const charge = await until(async () => {
        const c = (await showOf(s)).coopState?.vaultCharge ?? 0;
        return c >= 1 ? c : null;
      }, { what: "vault charge from the mashes" });
      proof.check("server: the phone's LAUNCH 2026! mashes charged the vault", charge >= 1, { vaultCharge: charge });

      // D-22: a real rider. A bot seat walks to the gantry, then jumps up both steps onto the near fin (closed-loop
      // on the TV's read-only positions), and stays there through the launch.
      const riderId = BOT_SEATS[0];
      const rider = bots[0];
      const riderPos = () => myPos(riderId);
      const ride = await navigate(tv, rider, riderId, riderPlan(geo));
      let boarded = ride.p;
      const riderTrace = ride.trail.filter((_, i) => i % 40 === 0).map((p) => p.map((v) => +v.toFixed(2)));
      rider.send({ type: "move", x: 0, y: 0 });
      await sleep(600);
      // Position and footing in one read: standing means settled on the fin, not passing over it in mid-hop.
      const footing = await tv.evaluate((m) => {
        const c = window.__rrLobby?.inspect?.(m) ?? null;
        return { p: window.__rrLobby?.positions?.[m] ?? null, air: c?.air ?? null, vy: c?.vel?.[1] ?? null };
      }, riderId);
      boarded = footing.p ?? boarded;
      const riderSeat = (await roomInfo(s)).players.find((p) => p.memberId === riderId);
      proof.check("D-22 TV: a chibi walked + jumped up the gantry and stands settled on the rocket's near fin", geo.onFin(boarded, footing), { rider: riderId, at: boarded?.map((v) => +v.toFixed(2)), air: footing.air, vy: footing.vy, fin: geo.fin, ws: rider.state(), stats: rider.stats, seat: riderSeat, tv: await tvControl(tv, riderId), riderTrace });
      await named(tv, "act4-rider-on-fin.png");
      // Record the rocket's state every rendered frame (polling over CDP could skip the short climb).
      // The rider's flight after the peel too: [ms, x, y, z, vx, vy, vz] per frame (a short hop is the failure).
      await tv.evaluate((id) => {
        const w = window;
        w.__rrRocketTrace = [];
        w.__rrRiderFlight = [];
        const tick = () => {
          const r = w.__rrLobby?.rocket;
          const last = w.__rrRocketTrace.at(-1);
          if (r && (!last || last.state !== r.state || last.peeled !== r.peeled || last.landed !== r.landed)) w.__rrRocketTrace.push({ t: Math.round(performance.now()), ...r });
          if (r?.peeled && w.__rrRiderFlight.length < 80) {
            const p = w.__rrLobby.positions[id] ?? [];
            const v = w.__rrLobby.inspect?.(id)?.vel ?? [];
            w.__rrRiderFlight.push([Math.round(performance.now()), ...p, ...v].map((n) => +n.toFixed(2)));
          }
          w.__rrRocketRaf = requestAnimationFrame(tick);
        };
        tick();
      }, riderId);
      // D-26: the crowd mashes the vault full; the server launches by itself after the beat (no FORCE LAUNCH).
      const vault = (await showOf(s)).coopState;
      const need = vault.vaultTarget - vault.vaultCharge;
      for (let n = 0; n < need; n++) {
        bots[2 + (n % (bots.length - 2))].send({ type: "show-coop-input", stage: "vault", controlId: "mash", value: true });
        if (n % 25 === 24) await sleep(30);
      }
      await atStep("act4_save_2026", "launched");
      await tv.getByTestId("save2026-tv-launched").waitFor();
      const done = (await showOf(s)).coopState;
      const gmLaunch = sentTypes.gm.slice(gmBefore);
      proof.check(
        "D-26 server + TV: a charged vault auto-launches after the beat with NO GM FORCE LAUNCH — full bonus, nothing forced",
        done.launched && done.vaultCharged && !done.launchForced && !done.switchboardForced && !gmLaunch.some((t) => t === "show-next" || t === "show-force-launch"),
        { vaultCharge: done.vaultCharge, vaultTarget: done.vaultTarget, launchForced: done.launchForced, gmFrames: gmLaunch },
      );
      await sleep(1300);
      await named(tv, D22_SHOTS.act4);
      const r1 = (await dbg()).rocket;
      await sleep(500);
      const r2 = (await dbg()).rocket;
      proof.check("D-22 TV: at launch the rocket lifts off and climbs (live)", ["launching", "gone"].includes(r2?.state) && (r2.state === "gone" || r2.y > r1.y), { r1, r2 });
      await until(async () => (await dbg()).rocket?.state === "gone", { what: "rocket gone", timeout: 12_000 }).catch(() => null);
      proof.check("D-22 TV: the rocket leaves the frame; the gantry stays", (await dbg()).rocket?.state === "gone", (await dbg()).rocket);
      await until(async () => ((await dbg()).rocket?.landed ?? 0) >= 1 && geo.onCloud(await riderPos()), { what: "the rider lands on the cloud", timeout: 12_000 }).catch(() => null);
      const trace = await tv.evaluate(() => (cancelAnimationFrame(window.__rrRocketRaf ?? 0), window.__rrRocketTrace ?? []));
      const states = trace.map((r) => r.state).filter((st, i, a) => st !== a[i - 1]);
      const [iPad, iCount, iLaunch, iGone] = ["pad", "countdown", "launching", "gone"].map((st) => states.indexOf(st));
      proof.check(
        "D-22 TV: the launch runs pad → countdown → launching → gone, every state present and in strict order",
        iPad >= 0 && iCount > iPad && iLaunch > iCount && iGone > iLaunch,
        { states, at: { pad: iPad, countdown: iCount, launching: iLaunch, gone: iGone } },
      );
      const landedAt = await riderPos();
      const final = (await dbg()).rocket;
      proof.check(
        "D-22 TV: the boarded rider was carried up, peeled off and landed safely on the foreground 3D cloud",
        final?.riders >= 1 && final?.peeled >= 1 && final?.landed >= 1 && geo.onCloud(landedAt),
        { rocket: final, rider: riderId, landedAt: landedAt?.map((v) => +v.toFixed(2)), cloud: geo.where, trace: trace.slice(0, 12), flight: await tv.evaluate(() => window.__rrRiderFlight ?? []) },
      );
      // Real Rapier contact, not a pass through the cloud's height band: for ~400ms after landing, every rendered
      // frame keeps the rider over the cloud and never below its crown (resting, or bouncing cleanly on it).
      const held = await tv.evaluate(
        ({ id, ms }) =>
          new Promise((done) => {
            const out = [];
            const t0 = performance.now();
            const tick = () => {
              const p = window.__rrLobby?.positions?.[id];
              if (p) out.push([p[0], p[1], p[2]]);
              if (performance.now() - t0 < ms) requestAnimationFrame(tick);
              else done(out);
            };
            tick();
          }),
        { id: riderId, ms: 400 },
      );
      const minY = Math.min(...held.map((p) => p[1]));
      const lastHeld = held.at(-1);
      proof.check(
        "D-22 TV: 400ms after landing the rider is still supported by the cloud (never below its crown − 0.6)",
        held.length >= 5 && held.every(geo.overCloud) && minY >= geo.cloud.top - 0.6 && (geo.onCloud(lastHeld) || lastHeld[1] > geo.cloud.top),
        { frames: held.length, minY: +minY.toFixed(3), floor: +(geo.cloud.top - 0.6).toFixed(3), last: lastHeld?.map((n) => +n.toFixed(2)), first: held[0]?.map((n) => +n.toFixed(2)) },
      );
      await named(tv, "act4-rider-landed-on-cloud.png");
      await sampleBudget("act4 launched (28 players)");
      await shot(tv, "tv-act4-launched");
    });

    await proof.step("Act 5 · 2026 Goal Bingo: How to Play, phones guess the goal count, GM reveals, then the card's Goal Bingo spotlight", async () => {
      await jump("Act 5");
      await tvStage("act5_wrapped_bingo", "intro").waitFor();
      proof.check("TV: header `Act 5 · 2026 Goal Bingo`", (await header()) === "Act 5 · 2026 Goal Bingo", await header());
      // DER-78: the 3-step How to Play card on the TV, the bullets + host wait line on both phones.
      const howto = tv.locator('[data-howto="act5_wrapped_bingo"] .rr-howto-step');
      proof.check("TV: the Act 5 How to Play card shows 3 steps + Goal Count Guess / Live Goal Bingo", (await howto.count()) === 3 && (await tv.getByTestId("wrapped-bingo-intro-guess").count()) === 1, await howto.allInnerTexts());
      for (const page of [simple, full]) await page.getByTestId("play-howto").waitFor();
      proof.check("phones: How to Play bullets + `Waiting for host to start...`", (await simple.getByTestId("play-howto-wait").innerText()) === "Waiting for host to start...", await simple.getByTestId("play-howto").innerText());
      await named(tv, "tv-act5-how-to-play.png");
      await named(simple, "play-act5-how-to-play.png");
      await howToPlayFit("act5_wrapped_bingo", tv, simple);
      await expectSet("act5_wrapped_bingo");
      await pace("NEXT →");
      await atStep("act5_wrapped_bingo", "goal_guess");
      // Cards play in the bingo book's member-id order (`bingo.json` is keyed by member), so the seeded Demo Family
      // opens on Aunt Maya's card, not a phone's. SKIP walks to the first card a phone owns: that phone sits its guess
      // out and the other phone guesses; then on to a card neither phone owns, where both guess.
      const phoneSeats = [SIMPLE_SEAT.id, FULL_SEAT.id];
      const guessOpen = async (pred) => {
        const sh = await showOf(s);
        return sh.phase === "act5_wrapped_bingo" && sh.step === "goal_guess" && pred(sh.prompt);
      };
      const skipToGuess = async (pred, what) => {
        for (let i = 0; i < 24 && !(await guessOpen(pred)); i++) {
          const v = (await showOf(s)).version;
          await gm.locator(`[data-testid="gm-producer"][data-show-version="${v}"]`).waitFor({ timeout: 10_000 });
          await pace("SKIP ⏭");
          await until(async () => (await showOf(s)).version > v, { what: "skip moved the show" });
        }
        if (!(await guessOpen(pred))) throw new Error(`no Goal Count Guess opened for ${what}`);
        await atStep("act5_wrapped_bingo", "goal_guess");
      };
      await skipToGuess((p) => phoneSeats.includes(p?.cardOwnerSeatId), "a phone's own card");
      await pauseTimer("Act 5");
      const first = (await showOf(s)).prompt;
      const [ownerPage, guesserPage] = first.cardOwnerSeatId === SIMPLE_SEAT.id ? [simple, full] : [full, simple];
      await ownerPage.getByTestId("wrapped-bingo-own-card").waitFor();
      proof.check(
        "phone (card owner): the sit-back note and no guess brackets on their own card",
        phoneSeats.includes(first?.cardOwnerSeatId) && (await ownerPage.locator('[data-testid^="wrapped-bingo-guess-c"]').count()) === 0,
        { owner: first?.cardOwnerSeatId },
      );
      await named(ownerPage, "play-act5-own-card.png");
      await guesserPage.getByTestId("wrapped-bingo-guess-c2").click();
      await guesserPage.locator('[data-testid="play-show-banner"][data-reason="locked"]').waitFor();
      await pace("🎉 REVEAL");
      await atStep("act5_wrapped_bingo", "goal_guess_reveal");
      await skipToGuess((p) => !phoneSeats.includes(p?.cardOwnerSeatId) && p?.roundId !== first?.roundId, "a card neither phone owns");
      const second = (await showOf(s)).prompt;
      proof.check("server: the next card's guess is open and owned by neither phone", !phoneSeats.includes(second?.cardOwnerSeatId) && second?.roundId !== first?.roundId, { owner: second?.cardOwnerSeatId });
      await pauseTimer("Act 5 (second card)");
      await simple.getByTestId("wrapped-bingo-guess-c1").click();
      await full.getByTestId("wrapped-bingo-guess-c2").click();
      for (const page of [simple, full]) await page.locator('[data-testid="play-show-banner"][data-reason="locked"]').waitFor();
      proof.check("phones: Goal Count Guess brackets lock in and hand back to the Chaos Controller", true);
      proof.check("TV: four Goal Count Guess brackets", (await tv.locator('[data-testid="wrapped-bingo-brackets"] .wb-bracket').count()) === 4);
      await named(tv, "tv-act5-goal-guess-vote.png");
      // A finger still resting on a Simple arrow (and one dragging the Full ring) when the GM reveals must not
      // keep the chibi walking, and wiggling that finger without lifting it must not start it walking again.
      const arrow = await simple.locator('[data-testid="play-simple-pad"] [data-dir="N"]').boundingBox();
      const ax = arrow.x + arrow.width / 2;
      const ay = arrow.y + arrow.height / 2;
      await simple.mouse.move(ax, ay);
      await simple.mouse.down();
      const ringBox = await full.getByTestId("play-move-ring").boundingBox();
      const rx = ringBox.x + ringBox.width / 2;
      const ry = ringBox.y + ringBox.height * 0.2;
      await full.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
      await full.mouse.down();
      await full.mouse.move(rx, ry, { steps: 5 });
      await until(async () => moves.simple.at(-1)?.y > 0, { what: "the held arrow is walking" });
      await until(async () => moves.full.at(-1)?.y > 0, { what: "the Full ring drag is walking" });
      await pace("🎉 REVEAL");
      await atStep("act5_wrapped_bingo", "goal_guess_reveal");
      const zero = (m) => m?.x === 0 && m?.y === 0;
      await until(async () => zero(moves.simple.at(-1)) && zero(moves.full.at(-1)), { what: "zero moves after the reveal", timeout: 3_000 }).catch(() => null);
      const lastMove = moves.simple.at(-1);
      const lastFull = moves.full.at(-1);
      const sentAt = { simple: moves.simple.length, full: moves.full.length };
      // Post-release pointer jitter: both fingers stay down and wiggle a few pixels (still over N / the ring).
      for (const [dx, dy] of [[4, 0], [-4, 3], [3, -4], [0, 0]]) {
        await simple.mouse.move(ax + dx, ay + dy, { steps: 2 });
        await full.mouse.move(rx + dx, ry + dy, { steps: 2 });
      }
      await sleep(600); // the chibi eases to a stop; then it must stay put while the finger is still down
      // One TV reading of the Simple chibi: its position, the stick the TV applies to it and its D-22 auto-run.
      // `near`: every cousin within 1.5 of it, so a shove from one running its own scatter spot is told apart.
      const reading = () =>
        tv.evaluate((m) => {
          const c = window.__rrLobby?.inspect?.(m) ?? null;
          const all = window.__rrLobby?.positions ?? {};
          const p = all[m] ?? null;
          const near = {};
          for (const [id, q] of Object.entries(all)) if (p && id !== m && Math.hypot(q[0] - p[0], q[2] - p[2]) < 1.5) near[id] = q;
          return { p, input: c?.input ?? null, autoRun: c?.autoRun ?? null, near };
        }, SIMPLE_SEAT.id);
      const samples = [await reading()];
      for (const [dx, dy] of [[-3, 2], [2, 3], [0, 0]]) {
        await simple.mouse.move(ax + dx, ay + dy, { steps: 2 });
        await full.mouse.move(rx + dx, ry + dy, { steps: 2 });
        samples.push(await reading());
      }
      for (let t = Date.now() + 700; Date.now() < t; ) {
        await sleep(100);
        samples.push(await reading());
      }
      const spot = (await dbg()).scatter?.targets?.[SIMPLE_SEAT.id] ?? null;
      const afterJitter = { simple: moves.simple.slice(sentAt.simple), full: moves.full.slice(sentAt.full) };
      // Motion counts only while the D-22 scatter run is active (`heldArrowVerdict`); anything else is the finger.
      const held = heldArrowVerdict({ lastMove, sentAfter: afterJitter.simple, samples, spot, chibiR: geo.chibiR });
      await simple.mouse.up();
      await full.mouse.up();
      const r2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? v : +v.toFixed(3));
      proof.check(
        "phone (Simple): a held arrow sends a zero move on lock-in → reveal and the chibi stops (finger still down; only an active D-22 scatter run or a moving cousin's shove may move it)",
        held.ok,
        {
          lastMove,
          explainedBy: held.explainedBy,
          drift: r2(held.drift),
          run: r2(held.run),
          shove: r2(held.shove),
          unexplained: r2(held.unexplained),
          toSpot: held.toSpot.map(r2),
          fingerIdle: held.fingerIdle,
          samples: samples.map((t) => ({
            p: t.p?.map((n) => +n.toFixed(2)) ?? null,
            input: t.input,
            autoRun: t.autoRun,
            near: Object.fromEntries(Object.entries(t.near ?? {}).map(([id, q]) => [id, q.map((n) => +n.toFixed(2))])),
          })),
        },
      );
      proof.check("phone (Full): a held ring drag sends a zero move on lock-in → reveal (finger still down)", zero(lastFull), { lastFull });
      proof.check(
        "phones: wiggling the still-held finger after the reveal sends no new move (north → zero stays zero until a fresh pointerdown)",
        afterJitter.simple.every(zero) && afterJitter.full.every(zero),
        afterJitter,
      );
      // A fresh press still walks: the pad was released, not broken.
      // The reveal bar now sits above the controller, so the pad has moved: press the arrow where it is now.
      const freshAt = moves.simple.length;
      const arrowNow = await simple.locator('[data-testid="play-simple-pad"] [data-dir="N"]').boundingBox();
      const vp = simple.viewportSize();
      const arrowOnScreen = !!arrowNow && arrowNow.y >= 0 && arrowNow.y + arrowNow.height <= vp.height && arrowNow.x >= 0 && arrowNow.x + arrowNow.width <= vp.width;
      if (arrowNow) {
        await simple.mouse.move(arrowNow.x + arrowNow.width / 2, arrowNow.y + arrowNow.height / 2);
        await simple.mouse.down();
        await until(async () => moves.simple.slice(freshAt).some((m) => m.y > 0), { what: "a fresh press walks again", timeout: 3_000 }).catch(() => null);
        await simple.mouse.up();
      }
      proof.check(
        "phone (Simple): a fresh pointerdown on the arrow (wholly on screen under the reveal bar) walks again after the reveal",
        arrowOnScreen && moves.simple.slice(freshAt).some((m) => m.y > 0),
        { arrowBefore: { x: arrow.x, y: arrow.y }, arrowNow, moves: moves.simple.slice(freshAt) },
      );
      const reveal = (await showOf(s)).revealData;
      proof.check("server: the Goal Count Guess reveal has the real count and a winning bracket", typeof reveal?.actualValue === "number" && !!reveal?.correctChoiceId, { actual: reveal?.actualValue, bracket: reveal?.correctChoiceId });
      proof.check("TV: `Crushed N of 24 goals` and the exact bracket lit", (await tv.getByTestId("wrapped-bingo-actual").count()) === 1 && (await tv.locator('.wb-bracket[data-verdict="won"]').count()) === 1);
      await named(tv, "tv-act5-goal-guess-reveal.png");
      // On to this card's live Goal Bingo stamp.
      for (let i = 0; i < 8 && (await showOf(s)).step !== "bingo_spotlight"; i++) {
        const v = (await showOf(s)).version;
        // The producer echoes its own version as `expectVersion`: click only once it has caught up.
        await gm.locator(`[data-testid="gm-producer"][data-show-version="${v}"]`).waitFor({ timeout: 10_000 });
        await pace("SKIP ⏭");
        await until(async () => (await showOf(s)).version > v, { what: "skip moved the show" });
      }
      await atStep("act5_wrapped_bingo", "bingo_spotlight");
      proof.check("server: the show reached `bingo_spotlight`", true);
    });

    await proof.step("DER-111/DER-124 Goal Bingo walk: with Auto-advance on the server reveals the card row by row in quick succession, the TV booms each row, one Hold tap stops the walk mid-way, Next Row steps it", async () => {
      const bingo = gm.getByTestId("gm-bingo");
      const revealedRows = (sh) => [0, 1, 2, 3, 4].filter((r) => sh.bingoSpotlight.cells.filter((c) => Math.floor(c.index / 5) === r && !c.freeSpace).every((c) => c.state !== "hidden"));
      const before = await showOf(s);
      proof.check("server: the card starts with every row hidden", revealedRows(before).length === 0, { rows: revealedRows(before) });
      // This run keeps Auto-advance off (Act 1); the walk follows the same switch, so the GM turns it on once.
      const armedAt = Date.now();
      await producer.getByTestId("gm-auto-advance").click();
      // The server's clock, not a tap, stamps the top row GOAL_WALK_ROW_MS (0.7 s) later: wait for it, never click.
      const walked = await until(async () => {
        const sh = await showOf(s);
        return revealedRows(sh).length > 0 ? sh : null;
      }, { timeout: 5_000, interval: 100, what: "the walk's first row on the clock" });
      const rowMs = Date.now() - armedAt;
      proof.check("server: the clock stamps the top row in quick succession (under 2 s, not the old 2.5 s)", rowMs < 2_000 && revealedRows(walked)[0] === 0, { rowMs, rows: revealedRows(walked) });
      // DER-124 review: one Hold tap stops a walk already underway, even when the next row lands while the tap is in
      // flight (the server excuses only the walk's own rows). One tap, then the server-confirmed result.
      await bingo.getByTestId("gm-goal-walk-pause").click();
      const held = await until(async () => {
        const sh = await showOf(s);
        return sh.goalWalk?.timer.paused ? sh : null;
      }, { what: "the walk held (one tap)" });
      proof.check("server: one Hold walk tap mid-walk pauses the walk's clock with rows still to go", held.goalWalk.timer.paused === true && revealedRows(held).length < 5, { walk: held.goalWalk, rows: revealedRows(held) });
      await sleep(GOAL_WALK_HOLD_PROOF_MS);
      const still = await showOf(s);
      proof.check("server: held, no row lands on the clock", revealedRows(still).length === revealedRows(held).length && still.goalWalk?.timer.paused === true, { rows: revealedRows(still) });
      // The TV keeps the last hit on the board until the next row, so it is still there while the walk is held.
      const hitBoard = tv.locator('[data-testid="wrapped-bingo-board"][data-hit-row]');
      await hitBoard.waitFor({ timeout: 5_000 });
      const hitKind = await hitBoard.getAttribute("data-hit");
      const hitRow = Number(await hitBoard.getAttribute("data-hit-row"));
      proof.check("TV: the row lands with a hit (boom with crushed goals, dud without) on a row the server revealed", ["boom", "dud"].includes(hitKind) && revealedRows(held).includes(hitRow), { hitKind, hitRow });
      await named(tv, "tv-act5-goal-walk-row.png");
      const rowsHeld = revealedRows(held).length;
      await gm.locator(`[data-testid="gm-producer"][data-show-version="${held.version}"]`).waitFor({ timeout: 10_000 });
      await bingo.getByTestId("gm-bingo-next-row").click();
      const stepped = await until(async () => {
        const sh = await showOf(s);
        return sh.version > held.version ? sh : null;
      }, { what: "Next Row" });
      // Two correct outcomes: rows were left after this one (the walk stays held), or this was the last (the card is
      // complete and the walk is gone).
      const oneMore = revealedRows(stepped).length === rowsHeld + 1;
      const outcome = rowsHeld + 1 < 5 ? (stepped.goalWalk?.timer.paused === true ? "held" : null) : !stepped.goalWalk ? "complete" : null;
      proof.check("server: Next Row reveals exactly one more row (the walk still held, or the card complete and the walk gone)", oneMore && outcome !== null, { before: rowsHeld, after: revealedRows(stepped), outcome, walk: stepped.goalWalk ?? null });
      // Back to hand pacing for the rest of the run (the next step's Stamp All finishes the card).
      await producer.getByTestId("gm-auto-advance").click();
      await producer.locator('[data-testid="gm-auto-advance"][data-enabled="false"]').waitFor({ timeout: 5_000 });
      const off = await until(async () => {
        const sh = await showOf(s);
        return sh.autoAdvance === false && !sh.goalWalk ? sh : null;
      }, { what: "the walk off with Auto-advance" });
      proof.check("server: Auto-advance off takes the walk's clock away", !off.goalWalk, { autoAdvance: off.autoAdvance });
    });

    await proof.step("Goal Bingo: GM stamps the card + spotlights a square, phones cheer from the bar above the Chaos Controller", async () => {
      const bingo = gm.getByTestId("gm-bingo");
      const now = await showOf(s);
      const v = now.version;
      await gm.locator(`[data-testid="gm-producer"][data-show-version="${v}"]`).waitFor({ timeout: 10_000 });
      const stampAll = bingo.getByRole("button", { name: "Stamp All Done ✓" });
      let spot;
      if (now.bingoSpotlight.cells.some((c) => c.state === "hidden" && !c.freeSpace)) {
        await stampAll.click();
        spot = await until(async () => {
          const sh = await showOf(s);
          return sh.version > v && sh.bingoSpotlight.cells.some((c) => c.state === "done") ? sh.bingoSpotlight : null;
        }, { what: "stamped cells" });
        proof.check("server: Stamp All reveals the card's done cells", spot.cells.every((c) => c.state !== "hidden" || c.freeSpace), { member: spot.memberName, done: spot.cells.filter((c) => c.state === "done").length, lines: spot.revealedLines });
      } else {
        // The walk step's Next Row stamped the last row, so there is nothing left for Stamp All (it is disabled).
        spot = now.bingoSpotlight;
        proof.check("server: the walk already finished the card, and Stamp All has nothing left to stamp", (await stampAll.isDisabled()) && spot.cells.some((c) => c.state === "done"), { member: spot.memberName, done: spot.cells.filter((c) => c.state === "done").length, lines: spot.revealedLines });
      }
      const board = tv.getByTestId("wrapped-bingo-board");
      proof.check("TV: the 5×5 Goal Bingo board renders all 25 squares", (await board.locator(".wb-cell").count()) === 25);
      await tv.locator('[data-testid="wrapped-bingo-board"] .wb-cell[data-tone="done"]').first().waitFor();
      // The free space is layout (tone `free`), never an achieved goal.
      const stamped = spot.cells.filter((c) => c.state === "done" && !c.freeSpace).length;
      const shown = await board.locator('.wb-cell[data-tone="done"]').count();
      proof.check("TV: every stamped goal shows as done (free space aside)", shown === stamped, { shown, stamped });
      await tv.getByTestId("wrapped-bingo-badge").waitFor();
      proof.check("TV: the `BINGO!` badge is up for a complete line", spot.revealedLines >= 1 && /BINGO!/.test(await tv.getByTestId("wrapped-bingo-badge").textContent()), { revealedLines: spot.revealedLines });
      const doneCell = spot.cells.find((c) => c.state === "done" && !c.freeSpace);
      await bingo.locator(`button[data-cell="${doneCell.index}"]`).click();
      await tv.locator(`[data-testid="wrapped-bingo-board"] .wb-cell[data-index="${doneCell.index}"][data-spot]`).waitFor();
      const callout = await tv.getByTestId("wrapped-bingo-callout").textContent();
      proof.check("TV: the GM's spotlit square is called out", callout.includes(doneCell.text), callout);

      // Both phones: the cheer bar rides above the live Chaos Controller (D-18), not a separate screen.
      for (const [page, isSimple] of [
        [simple, true],
        [full, false],
      ]) {
        const ctl = page.locator('[data-testid="play-controller"][data-show-step="bingo_spotlight"]');
        await ctl.getByTestId("wrapped-bingo-cheerbar").waitFor();
        const reacts = await ctl.locator('[data-testid^="wrapped-bingo-react-"]').count();
        proof.check(`phone (${isSimple ? "Simple" : "Full"}): Goal Bingo cheer bar with ${isSimple ? 2 : 4} reactions above the Chaos Controller`, reacts === (isSimple ? 2 : 4) && (await ctl.getByRole("button", { name: isSimple ? "📢 HONK!" : "📢 HONK", exact: true }).count()) === 1, { reacts });
      }
      const fit = await simple.evaluate(() => {
        const vh = window.innerHeight;
        const rect = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
        const big = [...document.querySelectorAll(".rr-simple-big")].map((b) => b.getBoundingClientRect());
        const cheers = [...document.querySelectorAll('[data-testid^="wrapped-bingo-react-"]')].map((b) => b.getBoundingClientRect());
        const pad = rect('[data-testid="play-simple-pad"]');
        return {
          vh,
          scrollH: document.documentElement.scrollHeight,
          lastBottom: Math.max(...big.map((r) => r.bottom)),
          padBottom: pad?.bottom ?? null,
          cheerHeights: cheers.map((r) => Math.round(r.height)),
          bigHeights: big.map((r) => Math.round(r.height)),
          cheerFont: parseFloat(getComputedStyle(document.querySelector(".wb-cheer-label")).fontSize),
        };
      });
      proof.check(
        "phone (Simple, 390×844): cheer bar + arrow pad + JUMP! + HONK! all fit on one screen, no scroll, nothing clipped",
        fit.scrollH <= fit.vh && fit.lastBottom <= fit.vh && fit.bigHeights.length === 2,
        fit,
      );
      // A 30+ character name: the cheer line ellipsizes on one line instead of pushing JUMP! / HONK! off screen.
      const longName = await simple.evaluate(() => {
        const strong = document.querySelector('[data-testid="play-show-banner"] .rr-show-banner-text strong');
        window.__rrKeptBanner = [...strong.childNodes];
        strong.textContent = "Cheer for Bartholomew Fitzgerald-Jonesworth!"; // the name alone is 33 characters
        const lh = parseFloat(getComputedStyle(strong).lineHeight) || parseFloat(getComputedStyle(strong).fontSize) * 1.2;
        const big = [...document.querySelectorAll(".rr-simple-big")].map((b) => b.getBoundingClientRect().bottom);
        const out = { vh: window.innerHeight, scrollH: document.documentElement.scrollHeight, lastBottom: Math.max(...big), lines: Math.round(strong.getBoundingClientRect().height / lh), truncated: strong.scrollWidth > strong.clientWidth };
        return out;
      });
      proof.check("phone (Simple, 390×844): a 33-character cheer name stays one ellipsized line; JUMP! / HONK! still on screen", longName.lines === 1 && longName.truncated && longName.lastBottom <= longName.vh && longName.scrollH <= longName.vh, longName);
      await named(simple, "play-act5-bingo-long-name.png");
      // Hand React back its own text node so later renders keep updating the banner.
      await simple.evaluate(() => document.querySelector('[data-testid="play-show-banner"] .rr-show-banner-text strong').replaceChildren(...window.__rrKeptBanner));
      proof.check("phone (Simple): cheers stay big (≥ 64 px tall, ≥ 20 px labels)", fit.cheerHeights.every((h) => h >= 64) && fit.cheerFont >= 20, fit);
      await simple.getByTestId("wrapped-bingo-react-crushed_it").click();
      await full.getByTestId("wrapped-bingo-react-applause").click();
      const reactions = await until(async () => {
        const r = (await showOf(s)).bingoSpotlight?.reactions ?? {};
        return (r.crushed_it ?? 0) >= 1 && (r.applause ?? 0) >= 1 ? r : null;
      }, { what: "server counted both cheers" });
      proof.check("server: the spotlight counted 🔥 Crushed it + 👏 Applause", true, reactions);
      await feed(`${SIMPLE_SEAT.name} says they crushed it`).first().waitFor();
      proof.check("TV chaos feed: the Simple phone's 🔥 Crushed it", true);
      // D-18 during the spotlight: the cheering phone still drives its chibi (JUMP! is visible as height).
      const { base, peak } = await jumpLift();
      proof.check("TV: JUMP! from the cheering Simple phone lifts its chibi during Goal Bingo", peak - base > 0.3, { base: +base.toFixed(2), peak: +peak.toFixed(2) });
      await sampleBudget("act5 bingo (28 players)");
      await sleep(800);
      await named(tv, "tv-act5-bingo-live.png");
      await named(tv, D22_SHOTS.act5);
      await named(simple, "play-act5-bingo-cheer.png");
      await shot(full, "phone-full-act5-bingo-cheer");
    });

    await proof.step("Finale · 2026 Wrapped Awards: TV podium, each phone's personal award badge", async () => {
      await jump("Finale");
      await atStep("finale_awards", "podium");
      proof.check("TV: header `Finale · 2026 Wrapped Awards`", (await header()) === "Finale · 2026 Wrapped Awards", await header());
      await expectSet("finale_awards");
      const sh = await showOf(s);
      const champ = sh.awards.find((a) => a.id === "champion");
      await tv.getByTestId("finale-champion").waitFor();
      const champName = await tv.getByTestId("finale-champion-name").textContent();
      proof.check("TV: the champion podium names the server's gold winner", !!champ && champ.winners.some((w) => w.place === 1 && champName.includes(w.name)), { champName, winners: champ?.winners });
      for (const [page, seat] of [
        [simple, SIMPLE_SEAT],
        [full, FULL_SEAT],
      ]) {
        await page.getByTestId("finale-badge").waitFor();
        const title = (await page.getByTestId("finale-badge-title").textContent()).trim();
        const server = sh.personalAwards?.[seat.id]?.title;
        proof.check(`phone (${seat.name}): personal award badge is exactly the server's title (no fallback)`, !!server && title === server, { title, server });
      }
      // D-26: the keepsake rides above the LIVE controller, so both phones can still walk / jump to the podium.
      for (const page of [simple, full]) await page.locator('[data-testid="play-controller"][data-show-phase="finale_awards"] [data-testid="finale-badge"]').waitFor();
      proof.check("D-26 phones: the finale badge sits on the live controller (play-controller, not the full-screen act view)", (await simple.getByTestId("play-act").count()) + (await full.getByTestId("play-act").count()) === 0 && (await simple.getByTestId("play-simple-pad").count()) === 1 && (await full.getByTestId("play-move-ring").count()) === 1);
      const finFit = {};
      for (const [k, page] of [["simple", simple], ["full", full]]) finFit[k] = await page.evaluate(() => ({ vh: innerHeight, sh: document.documentElement.scrollHeight }));
      proof.check("D-26 phones (390×844): keepsake row + the whole live controller fit one screen, no scroll", Object.values(finFit).every((f) => f.sh <= f.vh), finFit);
      await full.getByTestId("play-move-ring").scrollIntoViewIfNeeded();
      // Each phone must walk ITS OWN chibi through the 28-player finale crowd (never one standing in for the other).
      // Every Full leg re-measures the ring and drags from its centre; the best of N, S, W, E counts, since the crowd
      // can box one heading in. `sentPeak` proves the drag streamed the whole stick: a mouse drag that started on a
      // leftover text selection used to become a native drag, whose pointercancel stopped the chibi after one step.
      const fullLegs = [];
      for (const [dir, fx, fy] of [["N", 0.5, 0.12], ["S", 0.5, 0.88], ["W", 0.12, 0.5], ["E", 0.88, 0.5]]) {
        const box = await full.getByTestId("play-move-ring").boundingBox();
        const from = await myPos(FULL_SEAT.id);
        const sentAt = moves.full.length;
        await full.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await full.mouse.down();
        await full.mouse.move(box.x + box.width * fx, box.y + box.height * fy, { steps: 5 });
        await sleep(500);
        const held = (await tvControl(tv, FULL_SEAT.id)).chibi?.input ?? [0, 0];
        await sleep(700);
        await full.mouse.up();
        await sleep(300);
        const to = await myPos(FULL_SEAT.id);
        const sent = moves.full.slice(sentAt);
        fullLegs.push({
          dir,
          moved: from && to ? Math.hypot(to[0] - from[0], to[2] - from[2]) : 0,
          tvInput: Math.hypot(held[0], held[1]),
          sentPeak: Math.max(0, ...sent.map((m) => Math.hypot(m.x, m.y))),
          sentLast: sent.at(-1),
          from: from?.map((v) => +v.toFixed(2)),
          to: to?.map((v) => +v.toFixed(2)),
        });
        if (fullLegs.at(-1).moved >= 0.6) break;
      }
      const fullMoved = Math.max(...fullLegs.map((l) => l.moved));
      proof.check(
        "D-26 TV (28 players): during finale_awards the Full ring walks Sam's OWN chibi ≥ 0.25 units — the held stick reaches the TV and every drag streams the whole stick, then stops on release",
        fullMoved >= 0.25 && fullLegs.some((l) => l.tvInput > 0.9) && fullLegs.every((l) => l.sentPeak > 0.9 && l.sentLast?.x === 0 && l.sentLast?.y === 0),
        { fullMoved: +fullMoved.toFixed(3), legs: fullLegs.map((l) => ({ ...l, moved: +l.moved.toFixed(3), tvInput: +l.tvInput.toFixed(3), sentPeak: +l.sentPeak.toFixed(3) })) },
      );
      // Simple phone: hold each giant arrow in turn; the best leg counts.
      const simpleLegs = [];
      for (const dir of ["N", "S", "W", "E"]) {
        const box = await simple.locator(`[data-testid="play-simple-pad"] [data-dir="${dir}"]`).boundingBox();
        const from = await myPos(SIMPLE_SEAT.id);
        await simple.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await simple.mouse.down();
        await sleep(1200);
        await simple.mouse.up();
        await sleep(300);
        const to = await myPos(SIMPLE_SEAT.id);
        simpleLegs.push({ dir, moved: from && to ? Math.hypot(to[0] - from[0], to[2] - from[2]) : 0, from: from?.map((v) => +v.toFixed(2)), to: to?.map((v) => +v.toFixed(2)) });
        if (simpleLegs.at(-1).moved >= 0.6) break;
      }
      const simpleMoved = Math.max(...simpleLegs.map((l) => l.moved));
      proof.check("D-26 TV (28 players): during finale_awards a held Simple arrow walks Grandma Rose's OWN chibi ≥ 0.25 units", simpleMoved >= 0.25, { simpleMoved: +simpleMoved.toFixed(3), legs: simpleLegs.map((l) => ({ ...l, moved: +l.moved.toFixed(3) })) });
      const { base: finBase, peak: finPeak } = await jumpLift();
      proof.check("D-26 TV: during finale_awards JUMP! from the Simple phone lifts its chibi", finPeak - finBase > 0.3, { base: +finBase.toFixed(2), peak: +finPeak.toFixed(2) });
      await named(simple, "play-finale-live-controller.png");
      await sampleBudget("finale podium (28 players)");
      await sleep(2500);
      // D-26: the podium blocks stand flush on the carpet plinth (no detached pink bar under a gap).
      const plinth = await tv.evaluate(() => {
        const pod = document.querySelector(".fin-podium");
        if (!pod) return null;
        const base = pod.getBoundingClientRect().bottom;
        const bar = parseFloat(getComputedStyle(pod, "::after").height);
        const blocks = [...pod.querySelectorAll(".fin-step-block")].map((b) => b.getBoundingClientRect().bottom);
        return { bar, gaps: blocks.map((b) => +(base - bar - b).toFixed(1)), border: getComputedStyle(pod).borderBottomWidth };
      });
      proof.check("D-26 TV: every podium block stands flush on the plinth's inked top edge (gap ≤ 1px), no detached border bar", !!plinth && plinth.gaps.length > 0 && plinth.gaps.every((g) => Math.abs(g) <= 1) && plinth.border === "0px", plinth);
      await tv.getByTestId("finale-champion").screenshot({ path: proof.file("finale-podium-card.png") });
      proof.note("named screenshot: finale-podium-card.png");
      // D-24: big ties cap at a few faces + "+N"; nothing on the finale overflows sideways at 1280×720.
      const overflow = await tv.evaluate(() => {
        const cards = [...document.querySelectorAll(".fin-trophy-card, .fin-award, .fin-winners li, .fin-avatars, .fin-podium")];
        const bad = cards.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => ({ cls: el.className, sw: el.scrollWidth, cw: el.clientWidth }));
        const zone = document.querySelector('[data-testid="tv-act-stage"]')?.getBoundingClientRect();
        const escaped = cards.filter((el) => zone && el.getBoundingClientRect().right > zone.right + 1).length;
        const faces = Math.max(0, ...[...document.querySelectorAll(".fin-avatars")].map((el) => el.querySelectorAll(".rr-avatar").length));
        return { cards: cards.length, bad, escaped, faces, page: document.documentElement.scrollWidth - window.innerWidth };
      });
      proof.check("TV finale: zero horizontal overflow on every trophy/award card, tie rows at ≤ 5 faces", overflow.cards > 0 && overflow.bad.length === 0 && overflow.escaped === 0 && overflow.faces <= 5 && overflow.page <= 0, overflow);
      // Tie names sit under the faces and never split a word across lines; titles never truncate.
      const words = await tv.evaluate(() => {
        const broken = [];
        for (const el of document.querySelectorAll(".fin-winner-name, .fin-award-head h3")) {
          for (const node of el.childNodes) {
            if (node.nodeType !== 3) continue;
            for (const m of node.data.matchAll(/\S+/g)) {
              const r = document.createRange();
              r.setStart(node, m.index);
              r.setEnd(node, m.index + m[0].length);
              const lines = new Set([...r.getClientRects()].map((q) => Math.round(q.top)));
              if (lines.size > 1) broken.push(m[0]);
            }
          }
        }
        const titles = [...document.querySelectorAll(".fin-award-head h3")];
        const truncated = titles.filter((h) => h.scrollWidth > h.clientWidth + 1 || h.scrollHeight > h.clientHeight + 1).map((h) => h.textContent);
        const tiedNames = [...document.querySelectorAll(".fin-winners li[data-tied]")].map((li) => {
          const name = li.querySelector(".fin-winner-name")?.getBoundingClientRect();
          const faces = li.querySelector(".fin-avatars")?.getBoundingClientRect();
          return !!name && !!faces && name.top >= faces.bottom - 1;
        });
        return { broken, truncated, titles: titles.map((h) => h.textContent), tiedRows: tiedNames.length, namesBelowFaces: tiedNames.every(Boolean) };
      });
      proof.check(
        "TV finale: tie names sit below their faces, no name or trophy title breaks mid-word, and no title is truncated",
        words.broken.length === 0 && words.truncated.length === 0 && words.namesBelowFaces && words.titles.length > 0,
        words,
      );
      const finCredit = (await tv.getByTestId("tv-music-credits").textContent()) ?? "";
      proof.check("D-25 TV: the finale plays the victory track and credits it (CC BY 4.0)", (await tv.getByTestId("tv-soundbar").getAttribute("data-music-mood")) === "finale" && /Winner Winner!/.test(finCredit) && /CC BY 4\.0/.test(finCredit), finCredit);
      const creditBox = await tv.getByTestId("tv-music-credits").evaluate((el) => {
        const r = el.getBoundingClientRect();
        const score = document.querySelector('[data-testid="tv-scoreboard"]')?.getBoundingClientRect();
        return { w: Math.round(r.width), clipped: el.scrollWidth > el.clientWidth + 1, overScoreboard: !!score && r.top < score.bottom && r.bottom > score.top };
      });
      proof.check("D-25 TV: the Finale's CC BY 4.0 credit is readable in full (not squeezed or clipped) and clear of the scoreboard", creditBox.w > 150 && !creditBox.clipped && !creditBox.overScoreboard, creditBox);
      await named(tv, "tv-finale-28p-credits.png");
      // The GM mutes the TV mid-Finale: the music fades out, the credit still names the Finale's track.
      await gm.getByRole("button", { name: "🔊 TV Sound ON", exact: true }).click();
      await tv.locator('[data-testid="tv-soundbar"][data-music-mood="none"]').waitFor({ timeout: 5_000 }).catch(() => null);
      const mutedCredit = (await tv.getByTestId("tv-music-credits").textContent()) ?? "";
      proof.check("D-25 TV: muting TV sound in the Finale silences the music but still credits “Winner Winner!” (not the lobby track)", (await tv.getByTestId("tv-soundbar").getAttribute("data-music-mood")) === "none" && /Winner Winner!/.test(mutedCredit) && !/Local Forecast/.test(mutedCredit), mutedCredit);
      await gm.getByRole("button", { name: "🔇 TV Sound MUTED", exact: true }).click();
      await tv.locator('[data-testid="tv-soundbar"][data-music-mood="finale"]').waitFor({ timeout: 5_000 });
      await named(tv, "tv-finale-live.png");
      await named(tv, D22_SHOTS.finale);
      await shot(simple, "phone-simple-finale-badge");
    });

    await proof.step("D-22 Finale: a chibi hops onto the cloud's shutter pad, the photo frame holds, and the next press (after the cooldown) shows it again", async () => {
      const tvAttr = (name) => tv.getByTestId("tv-lobby").getAttribute(name);
      const id = BOT_SEATS[1];
      const bot = bots[1];
      const before = Number(await tvAttr("data-photo-count"));
      // Over the deck, line up in a run-up lane at the east lip nothing stands in (a crowd chibi at the brink
      // is a wall, footing.ts), run + jump the gap onto the cloud and steer for the pad. A stall re-picks the lane;
      // a bounce off the cloud respawns on the deck and runs up again.
      const zone = { shutter: geo.shutter, cloudTop: geo.cloud.top };
      const radii = geo.toyRadii("finale_awards");
      const lanes = [geo.shutter.z, geo.shutter.z + 0.55, geo.shutter.z - 0.55, geo.shutter.z + 1.1].filter((z) => Math.abs(z - geo.cloud.z) < geo.cloud.hz - 0.2);
      const run = new LipRun({ lanes, target: [geo.shutter.x, geo.shutter.z], self: geo.chibiR });
      const walk = {
        goal: (p, w) => run.goal(p, worldBodies({ ...w, selfId: id, chibiR: geo.chibiR, propRadii: radii })),
        jump: (p) => run.jump(p),
        onStall: () => run.stalled(),
        // On the pad (well inside the TV's own zone): let go and stand still. Standing on it is the goal, not a stall.
        hold: (p) => inShutterZone(p, zone, 0.25),
      };
      const count = async () => Number(await tvAttr("data-photo-count"));
      const press = await navigate(tv, bot, id, { ...walk, done: async () => (await count()) !== before, iters: 600 });
      const firstAt = Date.now();
      const pressTrace = press.trail.filter((_, i) => i % 40 === 0).map((p) => p.map((v) => +v.toFixed(2)));
      bot.send({ type: "move", x: 0, y: 0 });
      await tv.getByTestId("tv-photo").waitFor({ timeout: 5_000 }).catch(() => null);
      const first = { count: await count(), open: await tvAttr("data-photo-open"), shown: await tv.getByTestId("tv-photo").count() };
      proof.check("D-22 TV: pressing the shutter pad flashes the 📸 family photo frame", first.count === before + 1 && first.open === "true" && first.shown === 1, { before, first, at: await myPos(id), set: geo.where, lane: run.lane, tried: [...run.tried], ws: bot.state(), stats: bot.stats, tv: await tvControl(tv, id), pressTrace });
      await sleep(400);
      await named(tv, "finale-photo-frame.png");
      await tv.locator('[data-testid="tv-lobby"][data-photo-open="false"]').waitFor({ timeout: 6_000 });
      // Back on (or still on) the pad until the 7 s cooldown passes and it presses again. The first press can land
      // mid-bounce and fling the presser off the cloud, so the walk back is the same run-up and hop, not a flat steer.
      const again = await navigate(tv, bot, id, { ...walk, done: async () => (await count()) !== first.count, iters: Infinity, deadline: secondPressDeadline(firstAt) });
      bot.send({ type: "move", x: 0, y: 0 });
      await tv.getByTestId("tv-photo").waitFor({ timeout: 3_000 }).catch(() => null);
      const second = { count: await count(), open: await tvAttr("data-photo-open"), shown: await tv.getByTestId("tv-photo").count() };
      const holdTrace = again.trail.filter((_, i) => i % 25 === 0).map((p) => p.map((v) => +v.toFixed(2)));
      proof.check("D-22 TV: the second press after the cooldown shows the held photo frame again (no -1 → 0 dead press)", second.count === first.count + 1 && second.open === "true" && second.shown === 1, { first, second, waitedMs: Date.now() - firstAt, at: await myPos(id), lane: run.lane, holdTrace });
    });

    await proof.step(`D-22: two full rounds of act swaps with ${CROWD} players: same <canvas>, budget holds, no GPU memory leak`, async () => {
      const ACTS = [
        ["Act 1", "act1_receipts"],
        ["Act 2", "act2_freeze_frame"],
        ["Act 3", "act4_save_2026"],
        ["Act 4", "act3_hot_seat"],
        ["Act 5", "act5_wrapped_bingo"],
        ["Finale", "finale_awards"],
      ];
      const rounds = [];
      for (let round = 0; round < 2; round++) {
        const samples = [];
        for (const [label, phase] of ACTS) {
          await jump(label);
          await until(async () => (await stageSet()) === phase && (await dbg()).set === phase, { what: `swap to ${phase}`, timeout: 15_000 });
          // Let the swap's poof FX expire and a few frames render with the new set.
          await sleep(1800);
          const k = await tv.evaluate(() => window.__kit3d ?? null);
          const d = await dbg();
          samples.push({ phase, calls: k?.calls, triangles: k?.triangles, ...d.memory, sameCanvas: await sameCanvas(), chibis: Object.keys(d.positions ?? {}).length });
        }
        rounds.push(samples);
      }
      proof.writeJson("tv-act-swaps.json", { budget: BUDGET, rounds });
      const all = rounds.flat();
      proof.check("D-22 TV: every swap (2 × 6 sets) kept the very same <canvas> element", all.every((x) => x.sameCanvas), all.map((x) => x.sameCanvas));
      proof.check(`D-22 TV: all ${CROWD} chibis stayed on the TV through every swap`, all.every((x) => x.chibis >= CROWD), all.map((x) => x.chibis));
      proof.check(
        `D-22 TV: every set after a swap renders within budget (≤ ${BUDGET.calls} calls, ≤ ${BUDGET.triangles.toLocaleString("en-US")} tris)`,
        all.every((x) => x.calls > 0 && x.calls <= BUDGET.calls && x.triangles > 0 && x.triangles <= BUDGET.triangles),
        all.map(({ phase, calls, triangles }) => ({ phase, calls, triangles })),
      );
      const growth = rounds[1].map((x, i) => ({ phase: x.phase, geometries: x.geometries - rounds[0][i].geometries, textures: x.textures - rounds[0][i].textures, r1: [rounds[0][i].geometries, rounds[0][i].textures], r2: [x.geometries, x.textures] }));
      proof.check(
        "D-22 TV: GPU memory doesn't grow from round 1 to round 2 of the same sets (geometries ≤ +2, textures ≤ +1)",
        all.every((x) => x.geometries > 0) && growth.every((g) => g.geometries <= 2 && g.textures <= 1),
        growth,
      );
      await atStep("finale_awards", "podium");
    });

    await proof.step("GM 2-tap Back to Lobby returns the TV, both phones and the GM to the lobby", async () => {
      const reset = producer.locator('[data-pace="reset"]');
      await reset.click();
      await reset.getByText("Tap again to reset the show").waitFor();
      proof.check("GM: the first tap only arms Back to Lobby (show still on the finale)", (await showOf(s)).phase === "finale_awards");
      await reset.click();
      await tv.locator('[data-testid="tv-lobby"][data-show-phase="lobby"]').waitFor();
      for (const p of [simple, full]) await p.locator('[data-testid="play-controller"][data-show-phase="lobby"]').waitFor();
      await gm.locator('[data-testid="gm-producer"][data-show-phase="lobby"]').waitFor();
      proof.check("server + TV + phones + GM: back in the lobby", (await showOf(s)).phase === "lobby" && (await tv.getByTestId("tv-act-stage").count()) === 0);
      await expectSet("lobby");
      await shot(tv, "tv-back-in-lobby");
      // A small 960 px TV with eight long names: chips ellipsize in two rows and `+N more` stays whole on screen.
      await tv.setViewportSize({ width: 960, height: 540 });
      const LONG = "Great-Aunt Bartholomew-Jones ".slice(0, 30);
      const dockFit = await tv.evaluate(async (long) => {
        const dock = document.querySelector('[data-testid="tv-dock"]');
        const more = document.querySelector('[data-testid="tv-dock-more"]');
        if (!dock || !more) return null;
        const texts = [...dock.querySelectorAll(".rr-tv-seat-name")].map((n) => [...n.childNodes].find((c) => c.nodeType === 3 && c.data.trim()));
        const saved = texts.map((t) => t?.data);
        texts.forEach((t, i) => t && (t.data = `${long}${i}`));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const box = more.getBoundingClientRect();
        const inside = (o) => box.left >= o.left - 0.5 && box.right <= o.right + 0.5 && box.top >= o.top - 0.5 && box.bottom <= o.bottom + 0.5;
        const clippers = [];
        for (let el = more.parentElement; el; el = el.parentElement) {
          const cs = getComputedStyle(el);
          if (cs.overflow !== "visible" && !inside(el.getBoundingClientRect())) clippers.push(el.className || el.tagName);
        }
        const chips = [...dock.querySelectorAll(".rr-tv-seat")];
        const rows = new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top))).size;
        const ellipsized = [...dock.querySelectorAll(".rr-tv-seat-name")].filter((n) => n.scrollWidth > n.clientWidth).length;
        const out = {
          text: more.textContent.trim(),
          extra: Number(dock.getAttribute("data-dock-extra")),
          box: { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom) },
          onScreen: inside({ left: 0, right: innerWidth, top: 0, bottom: innerHeight }),
          clippers,
          chips: chips.length,
          rows,
          ellipsized,
        };
        texts.forEach((t, i) => t && (t.data = saved[i]));
        return out;
      }, LONG);
      await tv.setViewportSize(TV_VIEWPORT);
      proof.check(
        "TV lobby dock at 960 px with eight 30-character names: 8 chips in 2 rows, names ellipsized, `+N more` whole and on screen",
        !!dockFit && dockFit.extra > 0 && dockFit.text === `+${dockFit.extra} more` && dockFit.onScreen && dockFit.clippers.length === 0 && dockFit.chips === 8 && dockFit.rows === 2 && dockFit.ellipsized === 8,
        dockFit,
      );
    });

    await proof.step(`/tv with ${CROWD} players stays within the GPU budget across all six act sets (≤ ${BUDGET.calls} draw calls, ≤ ${BUDGET.triangles.toLocaleString("en-US")} tris)`, async () => {
      const k = await tv.evaluate(() => window.__kit3d ?? null);
      proof.writeJson("tv-budget.json", { budget: BUDGET, samples: budget, pageMax: k });
      proof.check("TV: peak draw calls over the page's life ≤ 65", !!k && k.maxCalls > 0 && k.maxCalls <= BUDGET.calls, { maxCalls: k?.maxCalls });
      proof.check("TV: peak triangles over the page's life ≤ 75,000", !!k && k.maxTriangles > 0 && k.maxTriangles <= BUDGET.triangles, { maxTriangles: k?.maxTriangles });
    });

    await proof.step("/tv kept its hardware WebGL context for the whole run (issue #58)", async () => {
      proof.check("TV: no WebGL context loss on /tv during the run", !gpuWatch.lost, gpuWatch.lost);
      await checkSceneGpu(proof, tv, "TV (end of show)");
    });

    await proof.step("no console errors or page errors on any page", async () => {
      proof.check("zero console errors / page errors across GM Studio, /tv, both /play phones and /gm", errors.length === 0, errors.slice(0, 5));
    });
  } catch (e) {
    // A software renderer or a lost GPU context stops the journey: no more steps on a dead scene.
    if (!(e instanceof GpuFailure)) throw e;
    proof.note(`aborted: ${e.message}`);
  } finally {
    gpuWatch?.dispose();
    for (const b of bots) b.close();
    for (const [name, lines] of Object.entries(logs)) fs.writeFileSync(proof.file(`console-${name}.log`), lines.join("\n") + "\n");
    await browser.close();
  }
  return proof.finish({ seats: [SIMPLE_SEAT.id, FULL_SEAT.id] });
}
