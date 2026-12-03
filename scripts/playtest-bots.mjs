#!/usr/bin/env node
// Rewind Rumble playtest bots: play solo as the GM against a room of friendly bots.
//
//   pnpm playtest:bots                          # 6 guest bots on http://127.0.0.1:3001
//   pnpm playtest:bots -- --bots 10 --moon-climbers 4
//   pnpm playtest:bots -- --url http://192.168.1.20:3001
//   pnpm playtest:bots -- --roster              # GM-only runs: bots fill free roster seats
//   pnpm playtest:bots -- --self-test           # solver + CLI checks, no server needed
//
// Start the server (`pnpm dev:server`), open /tv and /gm, then run this. Bots join
// as "phones" on `/ws/room` and:
// - join as fictional guests by default (`join-guest` creates a fresh seat, so a bot
//   can never take over a seat a human is holding or claiming); `--roster` makes
//   them claim free roster seats instead, for runs where no human is joining;
// - wander the lobby, hop onto the QR Moon (so you can test Snap QR / YEET!) and
//   drop the odd honk / confetti / toot emote;
// - answer Acts 1, 2, 3 and Act 5 Over/Under with staggered, human-ish timing
//   (multiple choice, write-ins, over/under);
// - solve the Act 4 Switchboard rules a nudge at a time, then mash the Vault;
// - react during Goal Bingo and the Finale;
// - rejoin by themselves if the socket drops;
// - leave their seats cleanly on Ctrl+C (SIGINT) or SIGTERM.
//
// Zero dependencies: Node 22+ ships `WebSocket` and `fetch`.
// Contract: packages/protocol/src/lobby.ts and packages/protocol/src/show.ts.

import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

/** Server cap on guest seats (`MAX_GUESTS` in crates/server/src/lobby.rs). */
const MAX_GUESTS = 20;
const MAX_ROSTER_BOTS = 40;

const HELP = `Rewind Rumble playtest bots

Usage: pnpm playtest:bots [-- options]
       node scripts/playtest-bots.mjs [options]

Options:
  -n, --bots <N>            How many bots to launch (default 6, env RR_BOTS;
                            at most ${MAX_GUESTS} as guests, ${MAX_ROSTER_BOTS} with --roster)
  -u, --url <URL>           Server GM-listener URL, http:// or https://
                            (default http://127.0.0.1:3001, env RR_URL)
  -m, --moon-climbers <N>   How many bots keep hopping onto the QR Moon in the lobby
                            (default: half the bots, at least 1)
  -r, --roster              Claim free roster seats (then guests once the roster is
                            full). Only for GM-only runs: a roster seat goes to whoever
                            joined it last, so a bot can bump a human who picks the
                            same seat at the same moment.
  -q, --quiet               Only log joins, errors and shutdown
      --self-test           Check the Switchboard solver and CLI parsing, then exit
  -h, --help                Show this help

By default bots join as fictional guests and never touch a roster seat, so they are
safe to run while family members join on their phones. Press Ctrl+C to disconnect them.`;

const GUEST_NAMES = [
  "Cousin Max",
  "Auntie Pam",
  "Uncle Ray",
  "Cousin Ivy",
  "Uncle Sal",
  "Cousin Teo",
  "Nana Bot",
  "Tito Byte",
  "Lola Glitch",
  "Auntie Beep",
  "Cousin Turbo",
  "Uncle Widget",
];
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

/** Server error codes that are normal quiz/co-op races, not join failures. */
const RACE_CODES = ["answers_closed", "stale_round", "not_your_control", "wrong_step", "show_not_running"];

export const rand = (min, max) => min + Math.random() * (max - min);
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A stable, fun guest name per bot (max 24 chars, the server's limit). */
export const guestName = (index) =>
  GUEST_NAMES[index % GUEST_NAMES.length] + (index >= GUEST_NAMES.length ? ` ${Math.floor(index / GUEST_NAMES.length) + 1}` : "");

export function parseCli(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      bots: { type: "string", short: "n" },
      url: { type: "string", short: "u" },
      "moon-climbers": { type: "string", short: "m" },
      roster: { type: "boolean", short: "r", default: false },
      quiet: { type: "boolean", short: "q", default: false },
      "self-test": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  // A flag given with no value (`--bots=`) is a mistake, not "use the default".
  for (const name of ["bots", "url", "moon-climbers"]) {
    if (values[name] !== undefined && values[name].trim() === "") throw new Error(`--${name} needs a value`);
  }
  // An empty env var counts as unset.
  const fromEnv = (key) => (env[key]?.trim() ? env[key].trim() : undefined);
  const int = (raw, name, min, max) => {
    const n = /^\s*-?\d+\s*$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max} (got "${raw}")`);
    return n;
  };
  const roster = values.roster;
  const bots = int(values.bots ?? fromEnv("RR_BOTS") ?? "6", "bots", 1, roster ? MAX_ROSTER_BOTS : MAX_GUESTS);
  const rawUrl = values.url ?? fromEnv("RR_URL") ?? "http://127.0.0.1:3001";
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`--url must be a valid http:// or https:// URL (got "${rawUrl}")`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`--url must start with http:// or https:// (got "${rawUrl}")`);
  }
  const url = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  const moonClimbers =
    values["moon-climbers"] !== undefined ? int(values["moon-climbers"], "moon-climbers", 0, bots) : Math.max(1, Math.floor(bots / 2));
  return { help: values.help, selfTest: values["self-test"], quiet: values.quiet, roster, bots, url, moonClimbers };
}

// ---------------------------------------------------------------------------
// Act 4 Switchboard solver
// ---------------------------------------------------------------------------

export function ruleHolds(r, vals) {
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

/** Max search nodes per solve, so a malformed or huge board can never freeze the bots. */
export const SOLVER_BUDGET = 50_000;
const DIAL_MAX = 10;

const RULE_FIELDS = ["kind", "id", "count", "a", "b", "same", "total", "boostBy", "boost", "relation", "by"];
let memo = { key: "", sol: null };

/**
 * Finds a full control assignment that satisfies every team rule (D-26).
 * Prefers the solution closest to the board as it stands, so bots only touch
 * what they must. Returns `Map<controlId, boolean | number>` or `null` when the
 * board is unsolvable (or not solved within `budget` search steps).
 */
export function solveSwitchboard(controls, rules, { budget = SOLVER_BUDGET } = {}) {
  if (!controls?.length || !rules?.length) return null;
  // Every rule parameter and every control's identity is in the key: two seeds
  // with the same rule ids and dial positions must never share a cached answer.
  const key = JSON.stringify([budget, rules.map((r) => RULE_FIELDS.map((f) => r[f])), controls.map((c) => [c.id, c.kind, c.value])]);
  if (memo.key === key) return memo.sol;
  const sol = searchSwitchboard(controls, rules, budget);
  memo = { key, sol };
  return sol;
}

function searchSwitchboard(controls, rules, budget) {
  const byId = new Map(controls.map((c) => [c.id, c]));
  const isSwitch = (id) => byId.get(id)?.kind === "switch";
  const isDial = (id) => byId.get(id)?.kind === "dial";
  const switchIds = controls.filter((c) => c.kind === "switch").map((c) => c.id);
  const boostOf = (r) => (isSwitch(r.boostBy) && Number.isFinite(r.boost) ? r.boost : 0);

  // O(1) rejections for rules no assignment can meet.
  for (const r of rules) {
    if (r.kind === "switches_on") {
      if (!Number.isInteger(r.count) || r.count < 0 || r.count > switchIds.length) return null;
    } else if (r.kind === "dial_sum") {
      if (!isDial(r.a) || !isDial(r.b) || !Number.isFinite(r.total)) return null;
      const boost = boostOf(r);
      if (r.total < Math.min(0, boost) || r.total > 2 * DIAL_MAX + Math.max(0, boost)) return null;
    } else if (r.kind === "dial_relation") {
      if (!isDial(r.a) || !isDial(r.b)) return null;
      if (r.relation !== "half" && !(Number.isInteger(r.by) && Math.abs(r.by) <= DIAL_MAX)) return null;
    }
  }

  const refs = (r) => {
    switch (r.kind) {
      case "switches_on":
        return switchIds;
      case "pair":
        return [r.a, r.b].filter((id) => byId.has(id));
      case "dial_sum":
        return [r.a, r.b, ...(isSwitch(r.boostBy) ? [r.boostBy] : [])];
      case "dial_relation":
        return [r.a, r.b];
      default:
        return [];
    }
  };
  // Most-constrained controls first (pair / dial rules), so contradictions surface near the root.
  const weight = new Map(controls.map((c) => [c.id, 0]));
  for (const r of rules) if (r.kind !== "switches_on") for (const id of refs(r)) weight.set(id, weight.get(id) + 1);
  const order = controls.map((c, i) => ({ c, i })).sort((x, y) => weight.get(y.c.id) - weight.get(x.c.id) || x.i - y.i).map((x) => x.c);
  const rulesFor = order.map((c) => rules.filter((r) => refs(r).includes(c.id)));

  // Try the current position first, then the nearest ones: the first solution is the
  // cheapest to reach on the board, and branch-and-bound proves it within the budget.
  const current = (c) => (c.kind === "switch" ? c.value === true : Number.isFinite(Number(c.value)) ? Number(c.value) : 0);
  const domains = order.map((c) => {
    const cur = current(c);
    if (c.kind === "switch") return [cur, !cur];
    return Array.from({ length: DIAL_MAX + 1 }, (_, v) => v).sort((x, y) => Math.abs(x - cur) - Math.abs(y - cur) || x - y);
  });
  const stepCost = (c, v) => (c.kind === "switch" ? Number(v !== current(c)) : Math.abs(v - current(c)));

  const vals = new Map();
  const sw = { on: 0, assigned: 0 };
  // A control missing from the board reads as off/absent, exactly like `ruleHolds`.
  const has = (id) => vals.has(id) || !byId.has(id);
  const range = (id) => (has(id) ? [Number(vals.get(id)), Number(vals.get(id))] : [0, DIAL_MAX]);
  const partialOk = (r) => {
    switch (r.kind) {
      case "switches_on":
        return sw.on <= r.count && r.count <= sw.on + (switchIds.length - sw.assigned);
      case "pair":
        return !(has(r.a) && has(r.b)) || ruleHolds(r, vals);
      case "dial_sum": {
        const [aLo, aHi] = range(r.a);
        const [bLo, bHi] = range(r.b);
        const boost = boostOf(r);
        const [kLo, kHi] = has(r.boostBy) ? Array(2).fill(vals.get(r.boostBy) === true ? boost : 0) : [Math.min(0, boost), Math.max(0, boost)];
        return aLo + bLo + kLo <= r.total && r.total <= aHi + bHi + kHi;
      }
      case "dial_relation": {
        const okDial = (v) => Number.isInteger(v) && v >= 0 && v <= DIAL_MAX;
        if (has(r.a) && has(r.b)) return ruleHolds(r, vals);
        if (has(r.a)) return okDial(r.relation === "half" ? Number(vals.get(r.a)) * 2 : Number(vals.get(r.a)) + r.by);
        if (has(r.b)) return okDial(r.relation === "half" ? Number(vals.get(r.b)) / 2 : Number(vals.get(r.b)) - r.by);
        return true;
      }
      default:
        return true;
    }
  };

  let best = null;
  let bestCost = Infinity;
  let visits = 0;
  const dfs = (i, cost) => {
    if (cost >= bestCost) return;
    if (i === order.length) {
      if (rules.every((r) => ruleHolds(r, vals))) {
        best = new Map(vals);
        bestCost = cost;
      }
      return;
    }
    const c = order[i];
    for (const v of domains[i]) {
      if (++visits > budget) return;
      vals.set(c.id, v);
      if (c.kind === "switch") {
        sw.assigned++;
        if (v) sw.on++;
      }
      if (rulesFor[i].every(partialOk)) dfs(i + 1, cost + stepCost(c, v));
      if (c.kind === "switch") {
        sw.assigned--;
        if (v) sw.on--;
      }
      vals.delete(c.id);
      if (visits > budget) return;
    }
  };
  dfs(0, 0);
  return best;
}

// ---------------------------------------------------------------------------
// Seat bookkeeping shared by every bot (--roster only: single-claim guard)
// ---------------------------------------------------------------------------

class SeatLedger {
  constructor() {
    /** memberId → bot index that is claiming or holding it */
    this.owners = new Map();
  }
  /** Is this roster seat free of any connected phone in the latest snapshot? */
  static seatFree(room, memberId) {
    if ((room?.players ?? []).some((p) => p.memberId === memberId && p.connected)) return false;
    const choice = (room?.rosterChoices ?? []).find((c) => c.memberId === memberId);
    return Boolean(choice && !choice.connected);
  }
  /** A roster seat nobody (human or bot) is connected to or currently claiming. */
  reserveFree(room, botIndex, avoid) {
    const choice = (room.rosterChoices ?? []).find(
      (c) => !this.owners.has(c.memberId) && !avoid.has(c.memberId) && SeatLedger.seatFree(room, c.memberId),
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
    this.name = guestName(index);
    /** Single-claim guard: one join in flight at a time (from reserve/send until seated or refused). */
    this.claiming = false;
    /** The join message has gone out (errors now mean the join failed). */
    this.claimSent = false;
    /** --roster: the roster seat reserved in the ledger for the in-flight claim. */
    this.pendingSeatId = null;
    this.claimTimer = null;
    this.claimFailures = 0;
    this.claimBackoffUntil = 0;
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
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      this.onMessage(msg);
    });
    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      this.onSocketClosed();
      if (this.closing) return;
      this.log.info(`[${this.tag}] connection closed, retrying in ${Math.round(this.reconnectDelay / 1000)}s`);
      this.later(this.reconnectDelay, () => this.start());
      this.reconnectDelay = Math.min(15000, this.reconnectDelay * 2);
    });
    ws.addEventListener("error", () => {});
  }

  /**
   * The server frees whatever this socket held (guest seats are deleted), so forget it all,
   * including the join backoff: the reconnect's first snapshot then sends a fresh join and
   * the bot keeps playing instead of idling out a stale `guest_limit` backoff.
   */
  onSocketClosed() {
    this.dropSeat();
    this.answered.clear();
    this.claimFailures = 0;
    this.claimBackoffUntil = 0;
  }

  /** Cancels any in-flight claim and forgets the seat, releasing ledger reservations. */
  dropSeat() {
    this.cancelClaim();
    this.ledger.release(this.seatId, this.index);
    this.seatId = null;
    this.stopLoops();
  }

  cancelClaim() {
    clearTimeout(this.claimTimer);
    this.claimTimer = null;
    this.ledger.release(this.pendingSeatId, this.index);
    this.pendingSeatId = null;
    this.claiming = false;
    this.claimSent = false;
  }

  onMessage(msg) {
    switch (msg.type) {
      case "snapshot":
        this.room = msg.room;
        this.show = msg.room?.showState ?? this.show;
        if (this.seatId && !this.room.players?.some((p) => p.memberId === this.seatId)) {
          // Our seat vanished (GM reset / removed guest): start over.
          this.dropSeat();
        }
        this.maybeClaim();
        this.onShow();
        break;
      case "seat-assigned":
        if (this.opts.roster && this.pendingSeatId && this.pendingSeatId !== msg.memberId) this.ledger.release(this.pendingSeatId, this.index);
        clearTimeout(this.claimTimer);
        this.claimTimer = null;
        this.pendingSeatId = null;
        this.claiming = false;
        this.claimSent = false;
        this.claimFailures = 0;
        this.seatId = msg.memberId;
        this.isGuest = msg.isGuest;
        this.name = msg.name;
        if (!msg.isGuest) this.ledger.hold(msg.memberId, this.index);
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
        // Someone (a human, in --roster mode) took this seat: never contest it again.
        this.log.join(`[${this.tag}] kicked as ${this.name} (${msg.reason}); leaving that seat alone`);
        if (this.seatId && !this.isGuest) this.triedSeats.add(this.seatId);
        this.dropSeat();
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
    if (this.claimSent && !RACE_CODES.includes(msg.code)) {
      // The join failed: remember the seat, free the reservation and back off before retrying.
      if (this.pendingSeatId) this.triedSeats.add(this.pendingSeatId);
      this.cancelClaim();
      this.claimFailures++;
      this.claimBackoffUntil = Date.now() + Math.min(15000, 500 * 2 ** this.claimFailures);
      this.log.info(`[${this.tag}] join refused (${msg.code}): ${msg.message}`);
      if (this.claimFailures === 4) this.log.join(`[${this.tag}] room is full; spectating and retrying now and then`);
      this.later(this.claimBackoffUntil - Date.now() + rand(0, 400), () => this.maybeClaim());
      return;
    }
    // Quiz/co-op races (answers_closed, stale_round, not_your_control …) are normal: stay quiet.
    if (!RACE_CODES.includes(msg.code)) {
      this.log.info(`[${this.tag}] server said ${msg.code}: ${msg.message}`);
    }
  }

  maybeClaim() {
    if (this.seatId || this.claiming || !this.room || this.closing || this.ws?.readyState !== WebSocket.OPEN) return;
    if (Date.now() < this.claimBackoffUntil) return;
    this.claiming = true;
    const seat = this.opts.roster ? this.ledger.reserveFree(this.room, this.index, this.triedSeats) : null;
    if (seat) {
      // --roster: wait a beat so an in-flight human join lands and a fresh snapshot arrives,
      // then re-check the seat is still disconnected before claiming it.
      this.pendingSeatId = seat.memberId;
      this.claimTimer = setTimeout(() => {
        this.claimTimer = null;
        if (!SeatLedger.seatFree(this.room, seat.memberId)) {
          this.cancelClaim();
          this.later(rand(300, 800), () => this.maybeClaim());
          return;
        }
        this.sendClaim({ type: "join-seat", memberId: seat.memberId });
      }, rand(300, 900));
    } else {
      // Default: a brand-new guest seat. `join-guest` can never take a seat anyone holds.
      this.sendClaim({ type: "join-guest", name: guestName(this.index) });
    }
  }

  sendClaim(msg) {
    this.claimSent = true;
    this.send(msg);
    // If the server never answers, release the guard so a later snapshot retries.
    this.claimTimer = setTimeout(() => {
      this.claimTimer = null;
      if (this.claiming && !this.seatId) this.cancelClaim();
    }, 5000);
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
        const others = prompt.choices.filter((c) => c.memberId !== this.seatId);
        const choice = pick(others.length ? others : prompt.choices);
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
    if (this.seatId) this.send({ type: "leave-seat" });
    this.dropSeat();
    const ws = this.ws;
    setTimeout(() => ws?.close(1000, "playtest bots done"), 150);
  }
}

// ---------------------------------------------------------------------------
// --self-test: solver edge cases and CLI validation, no server needed
// ---------------------------------------------------------------------------

export function selfTest(out = console.log) {
  const results = [];
  const check = (name, fn) => {
    try {
      const t0 = performance.now();
      const detail = fn();
      results.push(true);
      out(`ok   ${name} (${(performance.now() - t0).toFixed(1)}ms)${detail ? ` — ${detail}` : ""}`);
    } catch (err) {
      results.push(false);
      out(`FAIL ${name}: ${err.message}`);
    }
  };
  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  const fast = (ms, limit, what) => assert(ms < limit, `${what} took ${ms.toFixed(1)}ms (limit ${limit}ms)`);
  const timed = (fn) => {
    const t0 = performance.now();
    const v = fn();
    return [v, performance.now() - t0];
  };
  const switches = (n, value) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, kind: "switch", value }));
  const dials = (n, value) => Array.from({ length: n }, (_, i) => ({ id: `d${i}`, kind: "dial", value }));
  const valid = (sol, controls, rules) => sol && controls.every((c) => sol.has(c.id)) && rules.every((r) => ruleHolds(r, sol));

  check("31 switches, all-off solution, solves immediately", () => {
    for (const start of [false, true]) {
      const controls = switches(31, start);
      const rules = [{ id: "r1", kind: "switches_on", count: 0 }];
      const [sol, ms] = timed(() => solveSwitchboard(controls, rules));
      assert(valid(sol, controls, rules), `no valid solution (start ${start})`);
      fast(ms, 20, `31 switches from ${start ? "all on" : "all off"}`);
    }
  });
  check("31 switches, 16 on with pairs, stays within budget", () => {
    const controls = switches(31, false);
    const rules = [
      { id: "r1", kind: "switches_on", count: 16 },
      { id: "r2", kind: "pair", a: "s30", b: "s29", same: false },
    ];
    const [sol, ms] = timed(() => solveSwitchboard(controls, rules));
    assert(valid(sol, controls, rules), "no valid solution");
    fast(ms, 250, "31-switch board");
  });
  check("8 dials, sum 21 is impossible and returns null fast", () => {
    const controls = dials(8, 5);
    for (const rules of [
      [{ id: "r1", kind: "dial_sum", a: "d0", b: "d7", total: 21, boostBy: "nope", boost: 3 }],
      [{ id: "r1", kind: "dial_sum", a: "d0", b: "d7", total: -1, boostBy: "nope", boost: 0 }],
      [{ id: "r1", kind: "switches_on", count: 1 }],
    ]) {
      const [sol, ms] = timed(() => solveSwitchboard(controls, rules));
      assert(sol === null, `expected null for ${JSON.stringify(rules[0])}`);
      fast(ms, 20, "impossible board");
    }
  });
  check("dial sum 21 is reachable with a boost switch", () => {
    const controls = [...dials(8, 5), { id: "s0", kind: "switch", value: false }];
    const rules = [{ id: "r1", kind: "dial_sum", a: "d0", b: "d7", total: 21, boostBy: "s0", boost: 3 }];
    const sol = solveSwitchboard(controls, rules);
    assert(valid(sol, controls, rules) && sol.get("s0") === true, "boost not used");
  });
  check("seed 0 vs seed 1 with identical control values get distinct, valid solutions", () => {
    const controls = [...switches(4, false), ...dials(3, 0)];
    const seed0 = [
      { id: "r1", kind: "switches_on", count: 2, meter: "power" },
      { id: "r2", kind: "pair", a: "s0", b: "s1", same: true, meter: "stability" },
      { id: "r3", kind: "dial_sum", a: "d0", b: "d1", total: 9, boostBy: "s2", boost: 2, meter: "power" },
      { id: "r4", kind: "dial_relation", a: "d1", b: "d2", relation: "half", by: 0, meter: "stability" },
    ];
    const seed1 = [
      { id: "r1", kind: "switches_on", count: 3, meter: "power" },
      { id: "r2", kind: "pair", a: "s0", b: "s3", same: false, meter: "stability" },
      { id: "r3", kind: "dial_sum", a: "d0", b: "d1", total: 14, boostBy: "s1", boost: 3, meter: "power" },
      { id: "r4", kind: "dial_relation", a: "d1", b: "d2", relation: "less", by: 2, meter: "stability" },
    ];
    const a = solveSwitchboard(controls, seed0);
    const b = solveSwitchboard(controls, seed1);
    const a2 = solveSwitchboard(controls, seed0);
    assert(valid(a, controls, seed0), "seed 0 solution invalid");
    assert(valid(b, controls, seed1), "seed 1 solution reused or invalid");
    assert(valid(a2, controls, seed0), "seed 0 re-solve invalid");
    assert(JSON.stringify([...a]) !== JSON.stringify([...b]), "seeds share a solution");
  });
  check("returns the closest solution to the current board", () => {
    const controls = [
      { id: "s0", kind: "switch", value: true },
      { id: "s1", kind: "switch", value: false },
      { id: "s2", kind: "switch", value: true },
      { id: "d0", kind: "dial", value: 7 },
      { id: "d1", kind: "dial", value: 2 },
    ];
    const rules = [
      { id: "r1", kind: "switches_on", count: 1 },
      { id: "r2", kind: "dial_sum", a: "d0", b: "d1", total: 12, boostBy: "s1", boost: 2 },
    ];
    const sol = solveSwitchboard(controls, rules);
    assert(valid(sol, controls, rules), "invalid");
    const cost = (m) => controls.reduce((n, c) => n + (c.kind === "switch" ? Number(m.get(c.id) !== c.value) : Math.abs(m.get(c.id) - c.value)), 0);
    let bestCost = Infinity;
    for (let mask = 0; mask < 8; mask++)
      for (let x = 0; x <= 10; x++)
        for (let y = 0; y <= 10; y++) {
          const m = new Map([["s0", !!(mask & 1)], ["s1", !!(mask & 2)], ["s2", !!(mask & 4)], ["d0", x], ["d1", y]]);
          if (rules.every((r) => ruleHolds(r, m))) bestCost = Math.min(bestCost, cost(m));
        }
    assert(cost(sol) === bestCost, `cost ${cost(sol)} vs optimum ${bestCost}`);
  });
  check("a tiny step budget gives up instead of hanging", () => {
    const controls = dials(12, 0);
    const rules = [{ id: "r1", kind: "dial_sum", a: "d10", b: "d11", total: 20, boostBy: "x", boost: 0 }];
    const [sol, ms] = timed(() => solveSwitchboard(controls, rules, { budget: 5 }));
    assert(sol === null, "expected null under a 5-step budget");
    fast(ms, 20, "budgeted search");
    assert(valid(solveSwitchboard(controls, rules), controls, rules), "full budget should solve it");
  });

  check("socket close clears the guest_limit backoff so the reconnect snapshot rejoins at once", () => {
    const quiet = { info() {}, join() {} };
    const bot = new PlaytestBot(0, { roster: false, moonClimbers: 0, url: "http://127.0.0.1:1" }, new SeatLedger(), quiet);
    const sent = [];
    const fakeWs = { readyState: WebSocket.OPEN, send: (m) => sent.push(JSON.parse(m)) };
    const room = { players: [], rosterChoices: [] };
    try {
      bot.ws = fakeWs;
      bot.room = room;
      // Two guest_limit refusals in a row (the second after the first backoff expires).
      for (let i = 0; i < 2; i++) {
        if (i) bot.claimBackoffUntil = 0;
        bot.maybeClaim();
        assert(bot.claimSent, `claim ${i + 1} not sent`);
        bot.onError({ type: "error", code: "guest_limit", message: "full" });
      }
      assert(bot.claimFailures === 2 && bot.claimBackoffUntil > Date.now(), "backoff not armed");
      sent.length = 0;
      bot.onMessage({ type: "snapshot", room });
      assert(sent.length === 0, "joined during backoff");
      // Disconnect, then reconnect to an empty room well inside the 1.5s+ backoff window.
      bot.onSocketClosed();
      assert(bot.claimFailures === 0 && bot.claimBackoffUntil === 0, "close kept the backoff");
      assert(!bot.claiming && !bot.seatId && !bot.claimTimer, "close kept claim state");
      bot.onMessage({ type: "snapshot", room });
      assert(sent.length === 1 && sent[0].type === "join-guest", `first snapshot sent ${JSON.stringify(sent)}`);
    } finally {
      bot.closing = true;
      bot.cancelClaim();
      bot.stopLoops();
      bot.timers.forEach(clearTimeout);
      bot.timers.clear();
    }
  });

  const rejects = (argv, pattern) => {
    try {
      parseCli(argv, {});
    } catch (err) {
      assert(pattern.test(err.message), `${JSON.stringify(argv)} gave "${err.message}"`);
      return;
    }
    throw new Error(`${JSON.stringify(argv)} was accepted`);
  };
  check("CLI rejects bad flags", () => {
    rejects(["--moon-climbers="], /--moon-climbers needs a value/);
    rejects(["--bots="], /--bots needs a value/);
    rejects(["--url="], /--url needs a value/);
    rejects(["--url", "http://invalid host"], /valid http/);
    rejects(["--url", "ftp://127.0.0.1"], /http:\/\/ or https:\/\//);
    rejects(["--url", "127.0.0.1:3001"], /http:\/\/ or https:\/\//);
    rejects(["--bots", "0"], /--bots/);
    rejects(["--bots", "2.5"], /--bots/);
    rejects(["--bots", "0x10"], /--bots/);
    rejects(["--bots", `${MAX_GUESTS + 1}`], /--bots/);
    rejects(["--bots", "4", "--moon-climbers", "5"], /--moon-climbers/);
    rejects(["--wat"], /Unknown option/);
  });
  check("CLI accepts good flags", () => {
    const d = parseCli([], {});
    assert(d.bots === 6 && d.moonClimbers === 3 && !d.roster && d.url === "http://127.0.0.1:3001", JSON.stringify(d));
    const r = parseCli(["--roster", "-n", "30", "-m", "0", "--url", "https://example.test:8443/"], {});
    assert(r.roster && r.bots === 30 && r.moonClimbers === 0 && r.url === "https://example.test:8443", JSON.stringify(r));
    const e = parseCli([], { RR_BOTS: " ", RR_URL: "http://10.0.0.2:3001" });
    assert(e.bots === 6 && e.url === "http://10.0.0.2:3001", JSON.stringify(e));
    assert(guestName(0) === "Cousin Max" && guestName(GUEST_NAMES.length) === "Cousin Max 2", "guest names");
    assert(Array.from({ length: MAX_ROSTER_BOTS }, (_, i) => guestName(i)).every((n) => n.length <= 24), "guest name too long");
  });

  const failed = results.filter((ok) => !ok).length;
  out(failed ? `${failed} of ${results.length} self-tests FAILED` : `all ${results.length} self-tests passed`);
  return failed === 0;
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
  if (opts.selfTest) process.exit(selfTest() ? 0 : 1);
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
  console.log(
    opts.roster
      ? "--roster: bots claim free roster seats. Don't let family join while they run; a bot can bump someone picking the same seat."
      : "Bots join as guests and never take a roster seat (pass --roster for GM-only runs).",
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
