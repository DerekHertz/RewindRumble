#!/usr/bin/env node
// Rewind Rumble playtest bots: play solo as the GM against a room of friendly bots.
//
//   pnpm playtest:bots                          # 6 bots on http://127.0.0.1:3001
//   pnpm playtest:bots -- --bots 10 --moon-climbers 4
//   pnpm playtest:bots -- --url http://192.168.1.20:3001
//
// Start the server (`pnpm dev:server`), open /tv and /gm, then run this. Bots join
// as "phones" on `/ws/room` and:
// - claim only roster seats nobody is connected to (they never kick a human), then
//   fall back to fictional guests once the roster is full;
// - wander the lobby, hop onto the QR Moon (so you can test Snap QR / YEET!) and
//   drop the odd honk / confetti / toot emote;
// - answer Acts 1, 2, 3 and Act 5 Over/Under with staggered, human-ish timing
//   (multiple choice, write-ins, over/under);
// - solve the Act 4 Switchboard rules a nudge at a time, then mash the Vault;
// - react during Goal Bingo and the Finale;
// - leave their seats cleanly on Ctrl+C (SIGINT) or SIGTERM.
//
// Zero dependencies: Node 22+ ships `WebSocket` and `fetch`.
// Contract: packages/protocol/src/lobby.ts and packages/protocol/src/show.ts.

import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HELP = `Rewind Rumble playtest bots

Usage: pnpm playtest:bots [-- options]
       node scripts/playtest-bots.mjs [options]

Options:
  -n, --bots <N>            How many bots to launch (default 6, env RR_BOTS)
  -u, --url <URL>           Server GM-listener URL (default http://127.0.0.1:3001, env RR_URL)
  -m, --moon-climbers <N>   How many bots keep hopping onto the QR Moon in the lobby
                            (default: half the bots, at least 1)
  -q, --quiet               Only log joins, errors and shutdown
  -h, --help                Show this help

Bots never take a seat a connected player holds. Press Ctrl+C to disconnect them.`;

const GUEST_NAMES = ["Cousin Max", "Auntie Pam", "Uncle Ray", "Cousin Ivy", "Uncle Sal", "Cousin Teo", "Nana Bot", "Tito Byte"];
const QUIPS = [
  "Definitely the Costco rotisserie chicken",
  "Blame Uncle Dave",
  "The thermostat war of 2026",
  "Nobody saw nothing",
  "My lawyer advised me not to answer",
  "Extra lumpia on the table",
  "It was the dog. It's always the dog.",
  "Group chat at 2am, obviously",
];
const REACTIONS = ["crushed_it", "applause", "next_year", "goalpost_move"];
const EMOTES = ["honk", "confetti", "toot", "toot", "mega-rip"];

/** Quiz steps where an answer is open, per show phase. */
const OPEN_STEPS = {
  act1_receipts: "prompt",
  act2_freeze_frame: "frozen",
  act3_hot_seat: "vote",
  act5_wrapped_bingo: "over_under",
};

export const rand = (min, max) => min + Math.random() * (max - min);
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseCli(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      bots: { type: "string", short: "n" },
      url: { type: "string", short: "u" },
      "moon-climbers": { type: "string", short: "m" },
      quiet: { type: "boolean", short: "q", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const int = (raw, name, min, max) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max} (got "${raw}")`);
    return n;
  };
  const bots = int(values.bots ?? env.RR_BOTS ?? "6", "bots", 1, 40);
  const url = (values.url ?? env.RR_URL ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(url)) throw new Error(`--url must start with http:// or https:// (got "${url}")`);
  const moonClimbers =
    values["moon-climbers"] !== undefined ? int(values["moon-climbers"], "moon-climbers", 0, bots) : Math.max(1, Math.floor(bots / 2));
  return { help: values.help, quiet: values.quiet, bots, url, moonClimbers };
}

// ---------------------------------------------------------------------------
// Act 4 Switchboard solver
// ---------------------------------------------------------------------------

function ruleHolds(r, vals) {
  switch (r.kind) {
    case "switches_on": {
      let on = 0;
      for (const v of vals.values()) if (v === true) on++;
      return on === r.count;
    }
    case "pair": {
      const a = vals.get(r.a) === true;
      const b = vals.get(r.b) === true;
      return r.same ? a === b : a !== b;
    }
    case "dial_sum":
      return Number(vals.get(r.a)) + (vals.get(r.boostBy) === true ? r.boost : 0) + Number(vals.get(r.b)) === r.total;
    case "dial_relation": {
      const a = Number(vals.get(r.a));
      const b = Number(vals.get(r.b));
      return r.relation === "half" ? a * 2 === b : b - a === r.by;
    }
    default:
      return true; // a rule kind this script doesn't know yet: don't block on it
  }
}

/**
 * Finds a full control assignment that satisfies every team rule (D-26).
 * Prefers solutions closest to the board as it stands, so bots only touch what
 * they must. Returns `Map<controlId, boolean | number>` or `null`.
 */
let memo = { key: "", sol: null };

export function solveSwitchboard(controls, rules) {
  if (!controls?.length || !rules?.length) return null;
  const key = JSON.stringify([rules.map((r) => r.id ?? r.kind), controls.map((c) => [c.id, c.value])]);
  if (memo.key === key) return memo.sol;
  const sol = searchSwitchboard(controls, rules);
  memo = { key, sol };
  return sol;
}

function searchSwitchboard(controls, rules) {
  const switches = controls.filter((c) => c.kind === "switch");
  const dials = controls.filter((c) => c.kind === "dial");
  const switchRules = rules.filter((r) => r.kind === "switches_on" || r.kind === "pair");
  let best = null;
  let bestCost = Infinity;
  // Huge boards: settle for the first solution instead of the closest one.
  const exhaustive = 2 ** switches.length * 11 ** dials.length <= 200_000;
  const cost = (vals) => controls.reduce((n, c) => n + (c.kind === "switch" ? Number(vals.get(c.id) !== c.value) : Math.abs(Number(vals.get(c.id)) - Number(c.value))), 0);

  for (let mask = 0; mask < 1 << switches.length; mask++) {
    const vals = new Map();
    switches.forEach((s, i) => vals.set(s.id, Boolean((mask >> i) & 1)));
    // switches_on counts switches only, so check it before dials join the map.
    if (!switchRules.every((r) => ruleHolds(r, vals))) continue;
    const search = (i) => {
      if (best && !exhaustive) return;
      if (i === dials.length) {
        if (rules.every((r) => ruleHolds(r, vals))) {
          const c = cost(vals);
          if (c < bestCost) {
            bestCost = c;
            best = new Map(vals);
          }
        }
        return;
      }
      for (let v = 0; v <= 10; v++) {
        vals.set(dials[i].id, v);
        search(i + 1);
      }
      vals.delete(dials[i].id);
    };
    search(0);
  }
  return best;
}

// ---------------------------------------------------------------------------
// Seat bookkeeping shared by every bot (single-claim guard)
// ---------------------------------------------------------------------------

class SeatLedger {
  constructor() {
    /** memberId → bot index that is claiming or holding it */
    this.owners = new Map();
    this.guestCounter = 0;
  }
  /** A roster seat nobody (human or bot) is connected to or currently claiming. */
  reserveFree(room, botIndex, avoid) {
    const live = new Set((room.players ?? []).filter((p) => p.connected).map((p) => p.memberId));
    const choice = (room.rosterChoices ?? []).find(
      (c) => !c.connected && !live.has(c.memberId) && !this.owners.has(c.memberId) && !avoid.has(c.memberId),
    );
    if (!choice) return null;
    this.owners.set(choice.memberId, botIndex);
    return choice;
  }
  hold(memberId, botIndex) {
    this.owners.set(memberId, botIndex);
  }
  release(memberId, botIndex) {
    if (memberId && this.owners.get(memberId) === botIndex) this.owners.delete(memberId);
  }
  nextGuestName(botIndex) {
    const base = GUEST_NAMES[(botIndex + this.guestCounter++) % GUEST_NAMES.length];
    return this.guestCounter > GUEST_NAMES.length ? `${base} ${Math.ceil(this.guestCounter / GUEST_NAMES.length)}` : base;
  }
}

// ---------------------------------------------------------------------------
// One bot = one phone on /ws/room
// ---------------------------------------------------------------------------

class PlaytestBot {
  constructor(index, opts, ledger, log) {
    this.index = index;
    this.tag = `bot ${String(index + 1).padStart(2, " ")}`;
    this.opts = opts;
    this.ledger = ledger;
    this.log = log;
    this.moonClimber = index < opts.moonClimbers;
    this.ws = null;
    this.seatId = null;
    this.isGuest = false;
    this.name = `Bot ${index + 1}`;
    /** Single-claim guard: one join request in flight at a time. */
    this.claim = null; // { memberId | null, guest: boolean }
    this.triedSeats = new Set();
    this.room = null;
    this.show = null;
    this.answered = new Set();
    this.timers = new Set();
    this.loops = [];
    this.emoteReadyAt = 0;
    this.climbUntil = 0;
    this.closing = false;
    this.reconnectDelay = 1500;
  }

  send(msg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  later(ms, fn) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  start() {
    const ws = new WebSocket(`${this.opts.url.replace(/^http/, "ws")}/ws/room`);
    this.ws = ws;
    ws.addEventListener("open", () => {
      this.reconnectDelay = 1500;
      this.send({ type: "hello", role: "player" });
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      this.onMessage(msg);
    });
    ws.addEventListener("close", () => {
      this.stopLoops();
      this.claim = null;
      if (this.closing) return;
      this.log.info(`[${this.tag}] connection closed, retrying in ${Math.round(this.reconnectDelay / 1000)}s`);
      this.later(this.reconnectDelay, () => this.start());
      this.reconnectDelay = Math.min(15000, this.reconnectDelay * 2);
    });
    ws.addEventListener("error", () => {});
  }

  onMessage(msg) {
    switch (msg.type) {
      case "snapshot":
        this.room = msg.room;
        this.show = msg.room?.showState ?? this.show;
        if (this.seatId && !this.room.players?.some((p) => p.memberId === this.seatId)) {
          // Our seat vanished (GM reset / removed guest): start over.
          this.ledger.release(this.seatId, this.index);
          this.seatId = null;
          this.stopLoops();
        }
        this.maybeClaim();
        this.onShow();
        break;
      case "seat-assigned":
        this.claim = null;
        this.seatId = msg.memberId;
        this.isGuest = msg.isGuest;
        this.name = msg.name;
        this.ledger.hold(msg.memberId, this.index);
        this.log.join(`[${this.tag}] seated as ${msg.name}${msg.isGuest ? " (guest)" : ""}${this.moonClimber ? " — moon climber" : ""}`);
        this.startLoops();
        this.onShow();
        break;
      case "show-state":
        this.show = msg.show;
        if (this.room) this.room.showState = msg.show;
        this.onShow();
        break;
      case "qr-snapped":
        if (this.room) this.room.qrSnapped = msg.snapped;
        if (msg.yeet && this.moonClimber) this.climbUntil = 0; // got yeeted: climb back later
        break;
      case "cooldown-rejected":
        this.emoteReadyAt = Date.now() + msg.remainingMs;
        break;
      case "kicked":
        this.log.join(`[${this.tag}] kicked as ${this.name} (${msg.reason}); leaving that seat alone`);
        if (this.seatId) this.triedSeats.add(this.seatId);
        this.ledger.release(this.seatId, this.index);
        this.seatId = null;
        this.stopLoops();
        this.later(rand(1500, 3000), () => this.maybeClaim());
        break;
      case "error":
        this.onError(msg);
        break;
      default:
        break;
    }
  }

  onError(msg) {
    if (this.claim) {
      // The join failed: remember the seat, free the reservation and try the next option.
      const failed = this.claim;
      this.claim = null;
      if (failed.memberId) {
        this.triedSeats.add(failed.memberId);
        this.ledger.release(failed.memberId, this.index);
      } else {
        this.guestFailures = (this.guestFailures ?? 0) + 1;
      }
      this.log.info(`[${this.tag}] join refused (${msg.code}): ${msg.message}`);
      if ((this.guestFailures ?? 0) < 4) this.later(rand(400, 900), () => this.maybeClaim());
      else this.log.join(`[${this.tag}] room is full; spectating`);
      return;
    }
    // Quiz/co-op races (answers_closed, stale_round, not_your_control …) are normal: stay quiet.
    if (!["answers_closed", "stale_round", "not_your_control", "wrong_step", "show_not_running"].includes(msg.code)) {
      this.log.info(`[${this.tag}] server said ${msg.code}: ${msg.message}`);
    }
  }

  maybeClaim() {
    if (this.seatId || this.claim || !this.room || this.closing) return;
    const seat = this.ledger.reserveFree(this.room, this.index, this.triedSeats);
    if (seat) {
      this.claim = { memberId: seat.memberId };
      this.send({ type: "join-seat", memberId: seat.memberId });
    } else {
      this.claim = { memberId: null };
      this.send({ type: "join-guest", name: this.ledger.nextGuestName(this.index) });
    }
    // If the server never answers, release the guard so a later snapshot retries.
    const pending = this.claim;
    this.later(5000, () => {
      if (this.claim === pending) {
        if (pending.memberId) this.ledger.release(pending.memberId, this.index);
        this.claim = null;
      }
    });
  }

  phase() {
    return this.show?.phase ?? "lobby";
  }

  startLoops() {
    this.stopLoops();
    this.loops.push(setInterval(() => this.tickPlay(), rand(1300, 2400)));
    this.loops.push(setInterval(() => this.tickCoop(), rand(550, 850)));
  }

  stopLoops() {
    this.loops.forEach(clearInterval);
    this.loops = [];
    this.timers.forEach(clearTimeout);
    this.timers.clear();
  }

  /** Lobby wandering, QR Moon climbing, emotes and finale/bingo reactions. */
  tickPlay() {
    if (!this.seatId) return;
    const phase = this.phase();
    if (phase === "lobby" || phase === "finale_awards") {
      this.wander(phase);
      if (phase === "finale_awards" && Math.random() < 0.3) this.send({ type: "show-react", reaction: pick(REACTIONS) });
    } else if (phase === "act5_wrapped_bingo" && this.show?.step === "bingo_spotlight" && Math.random() < 0.35) {
      this.send({ type: "show-react", reaction: pick(REACTIONS) });
    }
    if (Date.now() >= this.emoteReadyAt && Math.random() < (phase === "lobby" ? 0.12 : 0.04)) {
      this.send({ type: "emote", kind: pick(EMOTES) });
      this.emoteReadyAt = Date.now() + rand(4000, 9000);
    }
  }

  wander(phase) {
    const now = Date.now();
    if (phase === "lobby" && this.moonClimber && !this.room?.qrSnapped) {
      // The QR Moon floats screen-right and a little "north" of the island, 3 units up:
      // run at it and keep hopping, then ride it with small hops.
      if (this.climbUntil === 0) this.climbUntil = now + rand(2600, 4200);
      if (now < this.climbUntil) {
        this.send({ type: "move", x: rand(0.85, 1), y: rand(0.05, 0.35) });
        this.send({ type: "jump" });
        this.later(rand(250, 450), () => this.send({ type: "jump" }));
        return;
      }
      if (Math.random() < 0.25) this.send({ type: "jump" });
      // Every so often, re-climb in case we got bumped off.
      if (now > this.climbUntil + 14000) this.climbUntil = 0;
      return;
    }
    this.send({ type: "move", x: rand(-0.85, 0.85), y: rand(-0.85, 0.85) });
    if (Math.random() < 0.28) this.send({ type: "jump" });
    this.later(rand(450, 950), () => this.send({ type: "move", x: 0, y: 0 }));
  }

  /** Act 4: nudge my switchboard controls toward a solution, then mash the vault. */
  tickCoop() {
    if (!this.seatId || this.phase() !== "act4_save_2026") return;
    const { step, coopState: coop } = this.show;
    if (!coop) return;
    if (step === "stage1_switchboard" && !coop.switchboardCleared && !coop.advancing) {
      if (Math.random() > 0.6) return; // think a moment, like a real teammate
      const sol = solveSwitchboard(coop.controls, coop.rules);
      if (!sol) return;
      const mine = coop.controls.filter(
        (c) => (!c.assignedSeatId || c.assignedSeatId === this.seatId || !this.seatConnected(c.assignedSeatId)) && sol.get(c.id) !== c.value,
      );
      if (!mine.length) return;
      const ctrl = pick(mine);
      let value = sol.get(ctrl.id);
      if (ctrl.kind === "dial") {
        const cur = Number(ctrl.value);
        const diff = Number(value) - cur;
        value = cur + Math.sign(diff) * Math.min(Math.abs(diff), Math.ceil(rand(0.01, 3)));
      }
      this.send({ type: "show-coop-input", stage: "switchboard", controlId: ctrl.id, value });
    } else if (step === "stage2_vault_launch" && !coop.vaultCharged && !coop.launched) {
      this.send({ type: "show-coop-input", stage: "vault", controlId: "mash", value: true });
      if (Math.random() < 0.6) this.later(rand(120, 300), () => this.send({ type: "show-coop-input", stage: "vault", controlId: "mash", value: true }));
    }
  }

  seatConnected(memberId) {
    return Boolean(this.room?.players?.some((p) => p.memberId === memberId && p.connected));
  }

  /** Acts 1, 2, 3 and Act 5 Over/Under: answer each open round once, after a human-ish pause. */
  onShow() {
    const show = this.show;
    if (!this.seatId || !show?.prompt || OPEN_STEPS[show.phase] !== show.step) return;
    const { roundId } = show.prompt;
    if (this.answered.has(roundId) || show.answeredSeatIds?.includes(this.seatId)) return;
    this.answered.add(roundId);
    const prompt = show.prompt;
    const writeIn = !prompt.choices?.length && prompt.allowText;
    const delay = rand(1500, writeIn ? 9000 : 6000) + this.index * rand(150, 400);
    this.later(delay, () => {
      const now = this.show;
      if (!this.seatId || now?.prompt?.roundId !== roundId || OPEN_STEPS[now.phase] !== now.step) return;
      if (show.step === "over_under") {
        this.send({ type: "show-submit-answer", roundId, overUnder: Math.random() < 0.5 ? "over" : "under" });
      } else if (prompt.choices?.length) {
        const choice = pick(prompt.choices.filter((c) => c.memberId !== this.seatId).length ? prompt.choices.filter((c) => c.memberId !== this.seatId) : prompt.choices);
        this.send({ type: "show-submit-answer", roundId, choiceId: choice.id });
        // Hot Seat votes are live on the TV: sometimes change your mind.
        if (show.phase === "act3_hot_seat" && Math.random() < 0.25) {
          this.later(rand(1500, 4000), () => {
            if (this.show?.prompt?.roundId === roundId && this.show.step === "vote")
              this.send({ type: "show-submit-answer", roundId, choiceId: pick(prompt.choices).id });
          });
        }
      } else if (prompt.allowText) {
        this.send({ type: "show-submit-answer", roundId, text: pick(QUIPS) });
      }
    });
  }

  /** Give the seat back and close the socket. */
  stop() {
    this.closing = true;
    this.stopLoops();
    if (this.seatId) this.send({ type: "leave-seat" });
    this.ledger.release(this.seatId, this.index);
    const ws = this.ws;
    setTimeout(() => ws?.close(1000, "playtest bots done"), 150);
  }
}

async function main() {
  let opts;
  try {
    opts = parseCli(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n\n${HELP}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }
  if (typeof WebSocket !== "function" || typeof fetch !== "function") {
    console.error(`Node 22+ is required (built-in WebSocket and fetch). You have ${process.version}.`);
    process.exit(1);
  }

  const log = {
    join: (m) => console.log(m),
    info: (m) => {
      if (!opts.quiet) console.log(m);
    },
  };

  let info;
  try {
    const res = await fetch(`${opts.url}/api/room/info`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    info = await res.json();
  } catch (err) {
    console.error(`Can't reach a Rewind Rumble server at ${opts.url} (${err.message}). Start it with \`pnpm dev:server\` or pass --url.`);
    process.exit(1);
  }
  const free = (info.rosterChoices ?? []).filter((c) => !c.connected).length;
  console.log(
    `Rewind Rumble at ${opts.url}: "${info.eventTitle ?? "Rewind Rumble"}", ${info.rosterChoices?.length ?? 0} roster seats (${free} free), show phase ${info.showState?.phase ?? "lobby"}.`,
  );

  const ledger = new SeatLedger();
  const bots = [];
  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) process.exit(1); // second Ctrl+C: leave now
    stopping = true;
    console.log(`\n${signal}: ${bots.length} bots leaving their seats…`);
    bots.forEach((b) => b.stop());
    setTimeout(() => process.exit(0), 600).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  for (let i = 0; i < opts.bots && !stopping; i++) {
    const bot = new PlaytestBot(i, opts, ledger, log);
    bots.push(bot);
    bot.start();
    await sleep(350); // staggered joins, like phones scanning the QR one by one
  }
  if (!stopping) console.log(`Launched ${bots.length} bots (${opts.moonClimbers} moon climbers). Drive the show from /gm; Ctrl+C to disconnect them.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
