#!/usr/bin/env node
// Rewind Rumble playtest bots: play solo as the GM against a room of friendly bots.
//
//   pnpm playtest:bots -- --url http://127.0.0.1:4100          # 6 guest bots on a throwaway server
//   pnpm playtest:bots -- --url http://127.0.0.1:3001 --live   # your real room (3001/3002 need --live)
//   pnpm playtest:bots -- --url http://127.0.0.1:3001 --live --bots 10 --moon-climbers 4
//   pnpm playtest:bots -- --url ... --roster    # GM-only runs: bots fill free roster seats
//   pnpm playtest:bots -- --self-test           # order + CLI checks, no server needed
//
// There is no default server: `--url` (or RR_URL) is required, and the real room's
// ports (3001 GM, 3002 submit) are refused without `--live`, so a test run can never
// wander into a family's live show by accident.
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
// - play Act 4 Mission Control (D-30): a bot holding an order "shouts" it (logs it and
//   posts it on a shared megaphone) after a beat, and the bot owning that gadget works
//   it; a wobbling lever or big button needs no words, so its bot pulls it after a few seconds even when the
//   order came from a human it can't hear (#95: the tank waits until every phone has played, so a lone human
//   must get an order done); then everyone mashes the Vault;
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
/** The real room's ports (GM listener, submit listener): only with `--live`. */
export const LIVE_PORTS = ["3001", "3002"];

const HELP = `Rewind Rumble playtest bots

Usage: pnpm playtest:bots [-- options]
       node scripts/playtest-bots.mjs [options]

Options:
  -n, --bots <N>            How many bots to launch (default 6, env RR_BOTS;
                            at most ${MAX_GUESTS} as guests, ${MAX_ROSTER_BOTS} with --roster)
  -u, --url <URL>           Server GM-listener URL, http:// or https:// (required;
                            env RR_URL). No default, so bots never join a room by accident.
      --live                Allow ports ${LIVE_PORTS.join("/")} (the real room). Without it those
                            ports are refused; test runs use a throwaway server on other ports.
  -m, --moon-climbers <N>   How many bots keep hopping onto the QR Moon in the lobby
                            (default: half the bots, at least 1)
  -r, --roster              Claim free roster seats (then guests once the roster is
                            full). Only for GM-only runs: a roster seat goes to whoever
                            joined it last, so a bot can bump a human who picks the
                            same seat at the same moment.
  -q, --quiet               Only log joins, errors and shutdown
      --self-test           Check the Mission Control order handling and CLI parsing, then exit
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

/** What a `parseArgs` error code means, in words that never quote the arguments. */
const PARSE_ARGS_ERRORS = {
  ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL: "Unexpected argument: the server URL goes after --url (e.g. --url http://127.0.0.1:4100)",
  ERR_PARSE_ARGS_UNKNOWN_OPTION: "Unknown option",
  ERR_PARSE_ARGS_INVALID_OPTION_VALUE: "An option is missing its value, or takes none",
};

export function parseCli(argv, env = process.env) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        bots: { type: "string", short: "n" },
        url: { type: "string", short: "u" },
        "moon-climbers": { type: "string", short: "m" },
        roster: { type: "boolean", short: "r", default: false },
        live: { type: "boolean", default: false },
        quiet: { type: "boolean", short: "q", default: false },
        "self-test": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (err) {
    // Node's message quotes the offending argument, which may be a URL with a password or token in it.
    const what = PARSE_ARGS_ERRORS[err?.code] ?? "Bad arguments";
    throw new CliError(`${what} (arguments are not shown in case they hold credentials; see --help)`);
  }
  // A flag given with no value (`--bots=`) is a mistake, not "use the default".
  for (const name of ["bots", "url", "moon-climbers"]) {
    if (values[name] !== undefined && values[name].trim() === "") throw new CliError(`--${name} needs a value`);
  }
  // An empty env var counts as unset.
  const fromEnv = (key) => (env[key]?.trim() ? env[key].trim() : undefined);
  const int = (raw, name, min, max) => {
    const n = /^\s*-?\d+\s*$/.test(raw) ? Number(raw) : NaN;
    // The value is not echoed: a mixed-up command line could put a URL here.
    if (!Number.isInteger(n) || n < min || n > max) throw new CliError(`--${name} must be a whole number from ${min} to ${max}`);
    return n;
  };
  const roster = values.roster;
  const bots = int(values.bots ?? fromEnv("RR_BOTS") ?? "6", "bots", 1, roster ? MAX_ROSTER_BOTS : MAX_GUESTS);
  const rawUrl = values.url ?? fromEnv("RR_URL");
  const moonClimbers =
    values["moon-climbers"] !== undefined ? int(values["moon-climbers"], "moon-climbers", 0, bots) : Math.max(1, Math.floor(bots / 2));
  const base = { help: values.help, selfTest: values["self-test"], quiet: values.quiet, roster, live: values.live, bots, moonClimbers };
  // --help and --self-test never connect, so they need no server.
  if (rawUrl === undefined && (values.help || values["self-test"])) return { ...base, url: null };
  if (rawUrl === undefined) {
    throw new CliError("--url is required (or set RR_URL): there is no default server, so bots never join a room by accident");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    // Never echo the raw value: it may carry a password or a token.
    throw new CliError("--url must be a valid http:// or https:// URL (the value given does not parse; it is not shown in case it holds credentials)");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    // Not even the scheme is echoed: `view-source:https://user:pass@host/` keeps its whole URL in the "path".
    throw new CliError("--url must start with http:// or https:// (the value given is not shown in case it holds credentials)");
  }
  const url = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  refuseLivePort(parsed, values.live);
  return { ...base, url };
}

/**
 * An error whose message this script built from fixed text, numbers and `printableUrl` output only, so it is
 * safe to print. Every other error (Node's, fetch's, a socket's) may quote a URL, a path or a token and is
 * printed only as fixed text plus its error code (see `describeError`).
 */
export class CliError extends Error {}

/** What any URL prints as when it is not a parseable http(s) URL. */
export const UNPRINTABLE_URL = "<URL not shown>";

/**
 * The one way this script prints a URL (a `URL` or a string): `scheme://host:port` and nothing else, never
 * its userinfo, path, query or fragment, any of which can carry a password or an invite / access token.
 * Anything that is not a parseable http(s) URL with a host prints as `UNPRINTABLE_URL`.
 */
export function printableUrl(u) {
  let p;
  try {
    p = u instanceof URL ? u : new URL(String(u));
  } catch {
    return UNPRINTABLE_URL;
  }
  if ((p.protocol !== "http:" && p.protocol !== "https:") || !p.hostname) return UNPRINTABLE_URL;
  return `${p.protocol}//${p.hostname}:${p.port || (p.protocol === "https:" ? "443" : "80")}`;
}

/**
 * `err` as printable text: a `CliError`'s own message, otherwise fixed text and at most a plain error code
 * (`ECONNREFUSED`), never `err.message` or its `cause` text, which can quote the URL that failed.
 */
export function describeError(err, fallback = "request failed") {
  if (err instanceof CliError) return err.message;
  const code = [err?.cause?.code, err?.code].find((c) => typeof c === "string" && /^[A-Z][A-Z0-9_]{0,40}$/.test(c));
  return code ? `${fallback}: ${code}` : fallback;
}

/** Throws unless `live`, when `parsed` (a URL) is on one of the real room's ports. */
function refuseLivePort(parsed, live, what = printableUrl(parsed)) {
  if (LIVE_PORTS.includes(parsed.port) && !live) {
    throw new CliError(
      `${what} is on port ${parsed.port}, the real room's port: pass --live if you mean to put bots in that show (test runs use a throwaway server on another port)`,
    );
  }
}

/**
 * The room's `/api/room/info` from `base` itself. A redirect is never followed: `fetch` would otherwise
 * take bots past the `--live` port guard (an allowed :4100 bouncing to :3001), and the bots' WebSockets
 * go to `base` anyway. One aimed at a live port says so; any other asks for the server's own URL.
 */
export async function fetchRoomInfo(base, { live = false, fetchImpl = fetch } = {}) {
  const asked = `${base}/api/room/info`;
  const res = await fetchImpl(asked, { redirect: "manual" });
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel();
    const location = res.headers.get("location");
    let target = null;
    try {
      target = location ? new URL(location, asked) : null;
    } catch {
      // An unparseable Location is reported without echoing it.
    }
    const from = printableUrl(asked);
    const shown = target ? printableUrl(target) : UNPRINTABLE_URL;
    if (target) refuseLivePort(target, live, `${from} redirects to ${shown}, which`);
    throw new CliError(`${from} redirected to ${shown}; bots never follow redirects, so pass that server's own URL as --url`);
  }
  if (!res.ok) throw new CliError(`HTTP ${Number(res.status)}`);
  try {
    return await res.json();
  } catch {
    throw new CliError("the server's room info is not JSON");
  }
}

// ---------------------------------------------------------------------------
// Act 4 Mission Control (D-30): shouted orders
// ---------------------------------------------------------------------------

/**
 * The value a gadget's owner sends to fill an order (`OrderWant` in packages/protocol/src/show.ts), or
 * `null` when the order can't be met with this gadget.
 */
export function orderInput(gadget, want) {
  if (!gadget || !want || gadget.kind !== want.kind) return null;
  switch (want.kind) {
    case "crank":
    case "squeeze":
      return Number.isInteger(want.count) && want.count > 0 ? want.count : null;
    case "lever":
    case "big_button":
      return true;
    case "dial":
      return Number.isInteger(want.value) && want.value >= 0 && want.value <= 10 ? want.value : null;
    case "wire": {
      const i = (gadget.wireColors ?? []).indexOf(want.color);
      return i >= 0 ? i : null;
    }
    default:
      return null; // a gadget kind this script doesn't know yet
  }
}

/** #95: how long a bot looks at its wobbling lever or big button before pulling it unasked. */
export const UNSPOKEN_PULL_MS = [2200, 3800];

/**
 * #95: the move a bot makes on its own wobbling gadget when nobody it can hear shouted the order. Only a lever
 * or a big button: "pull it" is the only thing those can want, while a dial, crank, squeeze or wire needs the
 * number or color that only the shouter knows. `null` for anything else, or an order the bot does not own.
 */
export function unspokenMove(order, gadgets, seatId) {
  if (!order || order.ownerSeatId !== seatId) return null;
  const gadget = (gadgets ?? []).find((g) => g.id === order.gadgetId && g.seatId === seatId);
  return gadget && (gadget.kind === "lever" || gadget.kind === "big_button") ? true : null;
}

/**
 * Which Mission Control visit a show frame belongs to, or `null` outside it. Order ids restart at `o1`
 * every time Act 4 opens, so the key is the server's `coopState.missionVisit`, which changes only when
 * Mission Control is (re)entered and never repeats. NOT `version`: a GM toggle such as Auto-advance
 * bumps `version` mid-stage with the same orders and deadlines, and must not reset the bots.
 * (A pre-`missionVisit` server falls back to `version`.)
 */
export function missionKey(show) {
  if (show?.phase !== "act4_save_2026" || show.step !== "stage1_switchboard") return null;
  const visit = show.coopState?.missionVisit;
  return Number.isInteger(visit) && visit > 0 ? `m${visit}` : `v${show.version ?? 0}`;
}

/**
 * What the room hears: orders the holding bots have read out loud. A real family shouts across the couch;
 * the bots share this board in-process (a human's order never lands here, so a human must work their own).
 */
export class Megaphone {
  constructor() {
    /** `${mission}:${orderId}` → { mission, orderId, gadgetId, ownerSeatId, want, by } */
    this.heard = new Map();
  }

  shout(order, by, mission = null) {
    const key = `${mission}:${order?.id}`;
    if (!order?.want || this.heard.has(key)) return false;
    this.heard.set(key, { mission, orderId: order.id, gadgetId: order.gadgetId, ownerSeatId: order.ownerSeatId, want: order.want, by });
    return true;
  }

  /**
   * A bot entered Mission Control visit `mission`: what was shouted in any other visit is over (order ids
   * restart every visit, and a server restart reopens the stage under a new `missionVisit`).
   */
  enter(mission) {
    for (const [key, o] of this.heard) if (o.mission !== mission) this.heard.delete(key);
  }

  /** Orders shouted at `seatId` in this Mission Control visit, oldest first, as [key, heard]. */
  forSeat(seatId, mission = null) {
    return [...this.heard].filter(([, o]) => o.ownerSeatId === seatId && (mission === null || o.mission === mission));
  }

  done(key) {
    this.heard.delete(key);
  }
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
  constructor(index, opts, ledger, log, megaphone = new Megaphone()) {
    this.index = index;
    this.megaphone = megaphone;
    /** Orders this bot has worked (never twice), and orders it has heard itself holding. */
    this.worked = new Set();
    this.shouted = new Set();
    /** The Mission Control visit the sets above belong to (`missionKey`), and its pending shouts/moves. */
    this.mission = null;
    this.coopTimers = new Set();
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
    return t;
  }

  /** A Mission Control shout or move: cancelled the moment this visit ends (`syncMission`). */
  coopLater(ms, fn) {
    let t;
    t = this.later(ms, () => {
      this.coopTimers.delete(t);
      fn();
    });
    if (t !== undefined) this.coopTimers.add(t);
  }

  /** Leaving or re-entering Mission Control drops pending shouts/moves and per-visit bookkeeping. */
  syncMission() {
    const key = missionKey(this.show);
    if (key === this.mission) return;
    this.coopTimers.forEach((t) => {
      clearTimeout(t);
      this.timers.delete(t);
    });
    this.coopTimers.clear();
    this.shouted.clear();
    this.worked.clear();
    this.mission = key;
    // Leaving (`null`) clears nothing: another bot may already be shouting in the next visit.
    if (key !== null) this.megaphone.enter(key);
  }

  /** The order `id` as this phone sees it right now, if it is still open in `mission`. */
  liveOrder(mission, id) {
    if (mission === null || missionKey(this.show) !== mission) return null;
    const coop = this.show.coopState;
    if (!coop || coop.switchboardCleared || coop.advancing) return null;
    return (coop.orders ?? []).find((o) => o.id === id) ?? null;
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
    this.coopTimers.clear();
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

  /** Act 4: shout the order I hold, work my gadgets when someone shouts at me, then mash the vault. */
  tickCoop() {
    this.syncMission();
    if (!this.seatId || this.phase() !== "act4_save_2026") return;
    const { step, coopState: coop } = this.show;
    if (!coop) return;
    if (step === "stage1_switchboard" && !coop.switchboardCleared && !coop.advancing) {
      const orders = coop.orders ?? [];
      const mission = this.mission;
      // Mine to shout: read it out after a beat, like someone finding their glasses. By then the GM may
      // have moved on or the order may be gone, so only an order this phone still holds is read out.
      for (const o of orders) {
        if (o.shownToSeatId !== this.seatId || !o.text || this.shouted.has(o.id)) continue;
        this.shouted.add(o.id);
        this.coopLater(rand(500, 1600), () => {
          const now = this.liveOrder(mission, o.id);
          if (!now || now.shownToSeatId !== this.seatId || !now.text) return;
          if (this.megaphone.shout(now, this.seatId, mission)) this.log.info(`[${this.tag}] ${this.name} shouts: "${now.text}"`);
        });
      }
      // Shouted at me: work the gadget (a moment to find it on the phone).
      const live = new Set(orders.map((o) => o.id));
      const gadgets = coop.gadgets ?? [];
      for (const [key, heard] of this.megaphone.forSeat(this.seatId, mission)) {
        const id = heard.orderId;
        // The owner's phone lists every order on its gadgets, so a gone one was done, missed or cancelled.
        if (!live.has(id)) this.megaphone.done(key);
        if (this.worked.has(id) || !live.has(id)) continue;
        const value = orderInput(gadgets.find((g) => g.id === heard.gadgetId), heard.want);
        if (value === null) continue;
        this.worked.add(id);
        this.coopLater(rand(300, 1400), () => {
          this.megaphone.done(key);
          if (this.liveOrder(mission, id)?.gadgetId !== heard.gadgetId) return;
          // `liveOrder` just confirmed this frame is still `mission`: name its visit, so a move that arrives
          // after the stage reopened is dropped instead of finishing the new visit's same-id order, and the
          // order it is for, so a move that arrives after that order ended never scores the gadget's next one.
          const missionVisit = this.show.coopState?.missionVisit;
          this.send({ type: "show-coop-input", stage: "switchboard", controlId: heard.gadgetId, value, missionVisit, orderId: id });
        });
      }
      // Wobbling with nobody shouting that we heard: a lever or big button gets pulled anyway, a beat later.
      for (const o of orders) {
        if (this.worked.has(o.id) || this.shouted.has(o.id) || unspokenMove(o, gadgets, this.seatId) === null) continue;
        this.worked.add(o.id);
        this.coopLater(rand(...UNSPOKEN_PULL_MS), () => {
          const now = this.liveOrder(mission, o.id);
          if (now?.gadgetId !== o.gadgetId || now.ownerSeatId !== this.seatId) return;
          const missionVisit = this.show.coopState?.missionVisit;
          this.send({ type: "show-coop-input", stage: "switchboard", controlId: o.gadgetId, value: true, missionVisit, orderId: o.id });
        });
      }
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
    this.syncMission();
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
// --self-test: Mission Control orders and CLI validation, no server needed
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

  check("orderInput turns every kind of order into the value its gadget accepts", () => {
    const g = (kind, extra = {}) => ({ id: "g1", seatId: "b", kind, label: "Turbo Noodle", ...extra });
    assert(orderInput(g("crank"), { kind: "crank", count: 3 }) === 3, "crank");
    assert(orderInput(g("squeeze"), { kind: "squeeze", count: 5 }) === 5, "squeeze");
    assert(orderInput(g("lever"), { kind: "lever" }) === true, "lever");
    assert(orderInput(g("big_button"), { kind: "big_button" }) === true, "big_button");
    assert(orderInput(g("dial"), { kind: "dial", value: 0 }) === 0, "dial 0");
    assert(orderInput(g("dial"), { kind: "dial", value: 7 }) === 7, "dial 7");
    assert(orderInput(g("wire", { wireColors: ["red", "blue", "green"] }), { kind: "wire", color: "green" }) === 2, "wire");
    assert(orderInput(g("wire", { wireColors: ["red"] }), { kind: "wire", color: "blue" }) === null, "missing socket");
    assert(orderInput(g("lever"), { kind: "crank", count: 3 }) === null, "kind mismatch");
    assert(orderInput(g("dial"), { kind: "dial", value: 11 }) === null, "dial out of range");
    assert(orderInput(undefined, { kind: "lever" }) === null && orderInput(g("lever"), undefined) === null, "missing");
  });

  check("a holder bot shouts its order and the owner bot works the gadget (once)", () => {
    const quiet = { info() {}, join() {} };
    const megaphone = new Megaphone();
    const opts = { roster: false, moonClimbers: 0, url: "http://127.0.0.1:1" };
    const sentBy = { ann: [], bob: [] };
    const bots = ["ann", "bob"].map((seat, i) => {
      const bot = new PlaytestBot(i, opts, new SeatLedger(), quiet, megaphone);
      bot.seatId = seat;
      bot.ws = { readyState: WebSocket.OPEN, send: (m) => sentBy[seat].push(JSON.parse(m)) };
      bot.later = (_ms, fn) => fn();
      return bot;
    });
    const [ann, bob] = bots;
    const base = { switchboardCleared: false, power: 0, stability: 0 };
    const order = { id: "o1", gadgetId: "g9", ownerSeatId: "bob", shownToSeatId: "ann", totalMs: 12000, remainingMs: 9000 };
    // Ann's phone holds the order text; Bob's phone has the gadget but no text.
    ann.show = { phase: "act4_save_2026", step: "stage1_switchboard", coopState: { ...base, gadgets: [], orders: [{ ...order, text: "Bob: SET THE GRAVY KNOB TO 7!", want: { kind: "dial", value: 7 } }] } };
    bob.show = { phase: "act4_save_2026", step: "stage1_switchboard", coopState: { ...base, gadgets: [{ id: "g9", seatId: "bob", kind: "dial", label: "Gravy Knob", dialValue: 2 }], orders: [order] } };
    try {
      bob.tickCoop();
      assert(sentBy.bob.length === 0, "Bob acted before hearing anything");
      ann.tickCoop();
      assert(megaphone.forSeat("bob").length === 1, "Ann did not shout");
      assert(sentBy.ann.length === 0, "Ann worked a gadget she doesn't own");
      bob.tickCoop();
      bob.tickCoop();
      assert(sentBy.bob.length === 1, `Bob sent ${JSON.stringify(sentBy.bob)}`);
      const m = sentBy.bob[0];
      assert(m.type === "show-coop-input" && m.stage === "switchboard" && m.controlId === "g9" && m.value === 7, JSON.stringify(m));
      assert(m.orderId === order.id, `Bob's move names no order: ${JSON.stringify(m)}`);
      assert(megaphone.forSeat("bob").length === 0, "worked order still on the megaphone");
    } finally {
      bots.forEach((b) => {
        b.closing = true;
        b.stopLoops();
      });
    }
  });

  // PR #61 review @1dade58: queued shouts never outlive their order, and a replayed Act 4 starts fresh.
  const missionPair = (later) => {
    const lines = [];
    const log = { info: (l) => lines.push(l), join() {} };
    const megaphone = new Megaphone();
    const opts = { roster: false, moonClimbers: 0, url: "http://127.0.0.1:1" };
    const sentBy = { ann: [], bob: [] };
    const bots = ["ann", "bob"].map((seat, i) => {
      const bot = new PlaytestBot(i, opts, new SeatLedger(), log, megaphone);
      bot.seatId = seat;
      bot.ws = { readyState: WebSocket.OPEN, send: (m) => sentBy[seat].push(JSON.parse(m)) };
      if (later) bot.later = later;
      return bot;
    });
    const base = { switchboardCleared: false, power: 0, stability: 0 };
    // `visit` defaults to the version the stage opened at, as the server names it.
    const frames = (version, id = "o1", visit = version) => {
      const order = { id, gadgetId: "g9", ownerSeatId: "bob", shownToSeatId: "ann", totalMs: 12000, remainingMs: 9000 };
      const show = { phase: "act4_save_2026", step: "stage1_switchboard", version };
      const coop = { ...base, missionVisit: visit };
      return {
        ann: { ...show, coopState: { ...coop, gadgets: [], orders: [{ ...order, text: "Bob: SET THE GRAVY KNOB TO 7!", want: { kind: "dial", value: 7 } }] } },
        bob: { ...show, coopState: { ...coop, gadgets: [{ id: "g9", seatId: "bob", kind: "dial", label: "Gravy Knob", dialValue: 2 }], orders: [order] } },
      };
    };
    const vault = (version) => ({ phase: "act4_save_2026", step: "stage2_vault_launch", version, coopState: { ...base, gadgets: [], orders: [], vaultCharged: false, launched: false } });
    const feed = (bot, show) => bot.onMessage({ type: "show-state", show });
    const stop = () =>
      bots.forEach((b) => {
        b.closing = true;
        b.stopLoops();
      });
    return { bots, megaphone, sentBy, lines, frames, vault, feed, stop };
  };

  check("a shout queued before a GM skip to the vault is cancelled and never published", () => {
    const queued = [];
    const { bots, megaphone, lines, frames, vault, feed, stop } = missionPair((_ms, fn) => queued.push(fn));
    const [ann] = bots;
    try {
      feed(ann, frames(5).ann);
      ann.tickCoop();
      assert(queued.length === 1, `queued ${queued.length}`);
      feed(ann, vault(6));
      queued.splice(0).forEach((fn) => fn());
      assert(megaphone.forSeat("bob").length === 0, "the stale order reached the megaphone");
      assert(!lines.some((l) => l.includes("GRAVY KNOB")), `logged ${JSON.stringify(lines)}`);
    } finally {
      stop();
    }
    // With real timers the pending shout is cleared outright.
    const real = missionPair();
    try {
      real.feed(real.bots[0], real.frames(5).ann);
      real.bots[0].tickCoop();
      assert(real.bots[0].coopTimers.size === 1, "shout not pending");
      real.feed(real.bots[0], real.vault(6));
      assert(real.bots[0].coopTimers.size === 0, "pending shout survived the skip");
    } finally {
      real.stop();
    }
  });

  check("a queued gadget move is dropped once its order is gone", () => {
    const queued = [];
    const { bots, sentBy, frames, feed, stop } = missionPair((_ms, fn) => queued.push(fn));
    const [ann, bob] = bots;
    try {
      const f = frames(5);
      feed(ann, f.ann);
      feed(bob, f.bob);
      ann.tickCoop();
      queued.splice(0).forEach((fn) => fn());
      bob.tickCoop();
      assert(queued.length === 1, "Bob did not queue his move");
      feed(bob, { ...f.bob, coopState: { ...f.bob.coopState, orders: [] } });
      queued.splice(0).forEach((fn) => fn());
      assert(sentBy.bob.length === 0, `Bob worked a gone order: ${JSON.stringify(sentBy.bob)}`);
    } finally {
      stop();
    }
  });

  check("reopening Act 4 resets the bots, so a fresh o1 is shouted and worked again", () => {
    const { bots, megaphone, sentBy, frames, vault, feed, stop } = missionPair((_ms, fn) => fn());
    const [ann, bob] = bots;
    try {
      for (const [round, version] of [5, 9].entries()) {
        const f = frames(version);
        feed(ann, f.ann);
        feed(bob, f.bob);
        ann.tickCoop();
        assert(megaphone.forSeat("bob").length === 1, `visit ${round + 1}: Ann did not shout o1`);
        bob.tickCoop();
        assert(sentBy.bob.length === round + 1, `visit ${round + 1}: Bob sent ${JSON.stringify(sentBy.bob)}`);
        feed(ann, vault(version + 1));
        feed(bob, vault(version + 1));
      }
    } finally {
      stop();
    }
  });

  // PR #61 re-check 3: every move names its visit, and a reopened visit (say after a server restart) starts
  // with a clean megaphone, so an old visit's `o1` can neither block nor be mistaken for the new one.
  check("a gadget move names the Mission Control visit it was made in", () => {
    const { bots, sentBy, frames, feed, stop } = missionPair((_ms, fn) => fn());
    const [ann, bob] = bots;
    try {
      const f = frames(5, "o1", 1_764_000_000_000);
      feed(ann, f.ann);
      feed(bob, f.bob);
      ann.tickCoop();
      bob.tickCoop();
      assert(sentBy.bob.length === 1 && sentBy.bob[0].missionVisit === 1_764_000_000_000, `Bob sent ${JSON.stringify(sentBy.bob)}`);
    } finally {
      stop();
    }
  });

  check("entering a new visit drops the old visit's megaphone entries", () => {
    const { bots, megaphone, sentBy, frames, feed, stop } = missionPair((_ms, fn) => fn());
    const [ann, bob] = bots;
    try {
      // Visit 2: Ann shouts o1, then the server restarts before Bob works it.
      feed(ann, frames(2).ann);
      ann.tickCoop();
      assert(megaphone.forSeat("bob").length === 1, "Ann did not shout in visit 2");
      // The restarted server reopens Mission Control: same version, new visit, a fresh o1.
      const fresh = frames(2, "o1", 1_764_000_000_000);
      feed(ann, fresh.ann);
      feed(bob, fresh.bob);
      ann.tickCoop();
      const left = [...megaphone.heard.values()].map((o) => `${o.mission}:${o.orderId}`);
      assert(left.length === 1 && left[0] === "m1764000000000:o1", `megaphone holds ${JSON.stringify(left)}`);
      bob.tickCoop();
      assert(sentBy.bob.length === 1 && sentBy.bob[0].missionVisit === 1_764_000_000_000, `Bob sent ${JSON.stringify(sentBy.bob)}`);
    } finally {
      stop();
    }
  });

  // PR #61 re-check @660b35b: the visit is the server's `missionVisit`, not the global `version`.
  check("a GM Auto-advance toggle mid-stage keeps the bots' pending shouts and never re-shouts o1", () => {
    const queued = [];
    const { bots, megaphone, lines, sentBy, frames, feed, stop } = missionPair((_ms, fn) => queued.push(fn));
    const [ann, bob] = bots;
    try {
      feed(ann, frames(5).ann);
      feed(bob, frames(5).bob);
      ann.tickCoop();
      assert(queued.length === 1, `queued ${queued.length}`);
      // The toggle: version 5 -> 6, same visit, same order and deadline.
      const toggled = frames(6, "o1", 5);
      feed(ann, toggled.ann);
      feed(bob, toggled.bob);
      ann.tickCoop();
      assert(queued.length === 1, `Ann queued o1 again after the toggle (${queued.length} pending)`);
      queued.splice(0).forEach((fn) => fn());
      assert(megaphone.forSeat("bob").length === 1, "the shout queued before the toggle was dropped");
      assert(lines.filter((l) => l.includes("GRAVY KNOB")).length === 1, `shouted ${JSON.stringify(lines)}`);
      bob.tickCoop();
      queued.splice(0).forEach((fn) => fn());
      assert(sentBy.bob.length === 1 && sentBy.bob[0].controlId === "g9", `Bob sent ${JSON.stringify(sentBy.bob)}`);
    } finally {
      stop();
    }
  });

  check("a megaphone entry stranded in one visit never answers the next visit's o1", () => {
    const { bots, megaphone, sentBy, frames, feed, stop } = missionPair((_ms, fn) => fn());
    const [ann, bob] = bots;
    try {
      // Visit 5: Ann shouted o1 but Bob never heard it before the stage closed (a stranded entry).
      feed(ann, frames(5).ann);
      ann.tickCoop();
      assert(megaphone.forSeat("bob").length === 1, "Ann did not shout");
      // Visit 9 deals a new o1 at a version the old visit's key could collide with.
      const next = frames(5, "o1", 9);
      feed(bob, next.bob);
      bob.tickCoop();
      assert(sentBy.bob.length === 0, `Bob worked visit 9's o1 off visit 5's shout: ${JSON.stringify(sentBy.bob)}`);
      feed(ann, next.ann);
      ann.tickCoop();
      bob.tickCoop();
      assert(sentBy.bob.length === 1, `Bob sent ${JSON.stringify(sentBy.bob)}`);
    } finally {
      stop();
    }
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
    rejects(["http://127.0.0.1:4100"], /goes after --url/);
  });
  check("CLI never defaults to a server and refuses the real room's ports without --live", () => {
    rejects([], /--url is required/);
    rejects(["--bots", "3"], /--url is required/);
    for (const url of ["http://127.0.0.1:3001", "http://localhost:3001/", "http://192.168.1.20:3002", "https://family.example:3001"]) {
      rejects(["--url", url], /--live/);
    }
    const envLive = (() => {
      try {
        parseCli([], { RR_URL: "http://127.0.0.1:3001" });
        return "accepted";
      } catch (err) {
        return err.message;
      }
    })();
    assert(/--live/.test(envLive), `RR_URL on 3001 without --live: ${envLive}`);
    const live = parseCli(["--url", "http://127.0.0.1:3001", "--live"], {});
    assert(live.live && live.url === "http://127.0.0.1:3001", JSON.stringify(live));
    assert(parseCli(["--self-test"], {}).url === null && parseCli(["--help"], {}).url === null, "--self-test/--help need no server");
  });
  check("CLI accepts good flags", () => {
    const d = parseCli(["--url", "http://127.0.0.1:4100"], {});
    assert(d.bots === 6 && d.moonClimbers === 3 && !d.roster && !d.live && d.url === "http://127.0.0.1:4100", JSON.stringify(d));
    const r = parseCli(["--roster", "-n", "30", "-m", "0", "--url", "https://example.test:8443/"], {});
    assert(r.roster && r.bots === 30 && r.moonClimbers === 0 && r.url === "https://example.test:8443", JSON.stringify(r));
    const e = parseCli([], { RR_BOTS: " ", RR_URL: "http://10.0.0.2:4100" });
    assert(e.bots === 6 && e.url === "http://10.0.0.2:4100", JSON.stringify(e));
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
    console.error(`${describeError(err, "Bad arguments")}\n\n${HELP}`);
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
    info = await fetchRoomInfo(opts.url, { live: opts.live });
  } catch (err) {
    console.error(`Can't reach a Rewind Rumble server at ${printableUrl(opts.url)} (${describeError(err, "connection failed")}). Start it with \`pnpm dev:server\` or check --url.`);
    process.exit(1);
  }
  const free = (info.rosterChoices ?? []).filter((c) => !c.connected).length;
  console.log(
    `Rewind Rumble at ${printableUrl(opts.url)}: "${info.eventTitle ?? "Rewind Rumble"}", ${info.rosterChoices?.length ?? 0} roster seats (${free} free), show phase ${info.showState?.phase ?? "lobby"}.`,
  );
  console.log(
    opts.roster
      ? "--roster: bots claim free roster seats. Don't let family join while they run; a bot can bump someone picking the same seat."
      : "Bots join as guests and never take a roster seat (pass --roster for GM-only runs).",
  );

  const ledger = new SeatLedger();
  const megaphone = new Megaphone();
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
    const bot = new PlaytestBot(i, opts, ledger, log, megaphone);
    bots.push(bot);
    bot.start();
    await sleep(350); // staggered joins, like phones scanning the QR one by one
  }
  if (!stopping) console.log(`Launched ${bots.length} bots (${opts.moonClimbers} moon climbers). Drive the show from /gm; Ctrl+C to disconnect them.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Node's own report of an uncaught error prints its message and stack, which can quote a URL (a socket or
  // fetch failure): print fixed text and the error code instead.
  const fatal = (err) => {
    console.error(`playtest bots stopped (${describeError(err, "unexpected error")})`);
    process.exit(1);
  };
  process.on("uncaughtException", fatal);
  process.on("unhandledRejection", fatal);
  main().catch(fatal);
}
