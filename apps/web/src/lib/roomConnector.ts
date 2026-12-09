/**
 * The live-room connection loop behind `useRoomSocket`, without React or a DOM so it can be tested.
 *
 * Home Wi-Fi (no join code): master's behaviour. `/api/room/info` once for the first paint, the socket at
 * once, and on every drop a reconnect with backoff.
 *
 * Public link (`/play?room=<code>`, #131; tightened in #137 round 1): every wrong code counts against the
 * whole household's WAN IP, and a refused WebSocket handshake tells the page nothing. So a guest phone never
 * opens a socket on a code it has not just verified with ONE `/api/room/info` probe:
 * - first load: probe, then the socket (a stale link costs one request, not two);
 * - after a drop: wait the backoff, probe, then the socket (a server that is still down costs nothing; once
 *   it is back, a stale link costs exactly one request);
 * - a stale code (403), or the rotation `kicked` frame, expires the link: no more probes or sockets, ever;
 * - a rate limit (429) waits out `Retry-After` before the next single probe; after 2 in a row it stops and
 *   waits for the player to tap retry (#137 round 2);
 * - an open socket can be half-open (the Wi-Fi dropped, no close frame): the browser coming back `online`,
 *   the page becoming visible after a silent spell, or a socket silent for `STALL_MS` re-checks the code with
 *   one probe, and a stale answer closes the socket and expires the link (#137 round 2).
 *
 * #132: with `heartbeat` on (the `/play` phone) an open socket sends a `ping` every `PING_INTERVAL_MS` and reports
 * the round trip of each matching `pong` through `onRtt` (`null` whenever there is no open socket, so no stale
 * number is ever shown). Any inbound frame proves the socket alive; `MISSED_PONG_LIMIT` pings with no frame at
 * all, then one more silent interval, drop it as half-open (~10 s instead of the OS timeout). A heartbeat tick
 * that comes `RESUME_GAP_MS` late (a suspended tab, a sleeping phone) is a resume, not a dead socket: it forgets
 * the pre-sleep ping and sends a fresh one. Every `/api/room/info` probe gives up after `PROBE_TIMEOUT_MS`, so a
 * hung fetch during a Wi-Fi → cell handoff never blocks the next one, and a 429 on a liveness probe pauses every
 * probe, including a reconnect probe already scheduled, until its `Retry-After` has passed.
 */
import type { LobbySnapshot, RoomClientMessage, RoomServerMessage, ToyColorId, ToyHatId } from "@rewind-rumble/protocol";
import { KICK_REASON_CODE_ROTATED } from "@rewind-rumble/protocol";
import { MISSED_PONG_LIMIT, PING_INTERVAL_MS, RESUME_GAP_MS, RttTracker, type RttView } from "../play/heartbeat";
import { roomRefusal } from "./roomCode";
import { RoomInfoError, roomInfoErrorText, STALE_LINK_MESSAGE } from "./roomInfo";

export type RoomStatus = "connecting" | "live" | "reconnecting";

/** The parts of a `WebSocket` the loop uses. */
export interface ConnectorSocket {
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  close(): void;
  send(data: string): void;
}

export interface ConnectorDeps {
  /** The join code (public link) or `null` (home Wi-Fi, GM remote). */
  code: string | null;
  /** `signal` aborts when the probe times out or the connection is disposed. */
  fetchInfo: (code: string | null, signal: AbortSignal) => Promise<LobbySnapshot>;
  openSocket: () => ConnectorSocket;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  /** The first `/api/room/info` answer (first paint before the socket's snapshot). */
  onFirstInfo: (room: LobbySnapshot) => void;
  /** The socket messages should be sent on now (`null` while there is none). */
  onSocket: (ws: ConnectorSocket | null) => void;
  onOpen: () => void;
  /** Every parsed server frame, in order. */
  onMessage: (msg: RoomServerMessage) => void;
  onStatus: (s: RoomStatus) => void;
  onError: (text: string | null) => void;
  /** The link's join code no longer opens the room: the phone must re-scan the TV QR. */
  onExpired: () => void;
  /** Every lost or refused socket (each failed reconnect too), as the next attempt is scheduled. */
  onDropped?: () => void;
  /** Background retries stopped after repeated rate limits (`true`) or resumed by `retry` (`false`). */
  onBlocked?: (blocked: boolean) => void;
  /** Guest phones: browser signals that a silent socket may be dead ([`browserWake`]). */
  subscribeWake?: (onWake: (kind: WakeKind) => void) => () => void;
  /** Monotonic ms (round trips, the stall watchdog). */
  now?: () => number;
  /**
   * Wall-clock ms (default `Date.now`): `Retry-After`, the wake check and resume detection. `performance.now()`
   * stops while an Android phone sleeps, so it can't tell how long the phone was away.
   */
  wallNow?: () => number;
  /** #132: ping the open socket every `PING_INTERVAL_MS` and report round trips (`/play` phones). */
  heartbeat?: boolean;
  /** The newest round trip and rolling p50/p95, or `null` when there is no open socket. */
  onRtt?: (rtt: RttView | null) => void;
}

export type WakeKind = "online" | "visible";

export interface RoomConnection {
  dispose: () => void;
  /** After repeated rate limits: try the code again now (one probe). */
  retry: () => void;
}

/** A guest socket silent this long is re-checked with one probe. */
export const STALL_MS = 25_000;
/** Returning to the page re-checks the code only if the socket was silent at least this long. */
const WAKE_SILENT_MS = 5_000;
/** A `/api/room/info` probe with no answer this long is aborted and counts as unreachable. */
export const PROBE_TIMEOUT_MS = 8_000;
/** Consecutive 429s before background retries stop. */
const RATE_LIMIT_CAP = 2;
export const RATE_LIMITED_MESSAGE = "Too many attempts — scan the TV QR again or tap retry.";

/** `online` on the window, and the document turning visible. */
export function browserWake(
  win: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  doc: Pick<EventTarget, "addEventListener" | "removeEventListener"> & { visibilityState: DocumentVisibilityState },
): (onWake: (kind: WakeKind) => void) => () => void {
  return (onWake) => {
    const online = () => onWake("online");
    const visible = () => {
      if (doc.visibilityState === "visible") onWake("visible");
    };
    win.addEventListener("online", online);
    doc.addEventListener("visibilitychange", visible);
    return () => {
      win.removeEventListener("online", online);
      doc.removeEventListener("visibilitychange", visible);
    };
  };
}

const BACKOFF_MS = [300, 700, 1500, 3000, 5000];

/** Starts the loop. */
export function startRoomConnection(d: ConnectorDeps): RoomConnection {
  const guest = d.code !== null;
  const now = d.now ?? Date.now;
  const wall = d.wallNow ?? Date.now;
  let attempt = 0;
  let timer: unknown = null;
  let watchdog: unknown = null;
  let disposed = false;
  let expired = false;
  let gotFirst = false;
  let ws: ConnectorSocket | null = null;
  /** The open socket's last sign of life (open or a frame), on both clocks. */
  let lastHeard = 0;
  let lastHeardWall = 0;
  let checking = false;
  let limited = 0;
  let blocked = false;
  /**
   * No probe before this time (a 429's `Retry-After`), on both clocks: the wall clock runs on while an Android
   * phone sleeps, the monotonic one never steps back when NTP corrects the wall clock (#132 round 2).
   */
  let quietUntil = 0;
  let quietUntilMono = 0;
  const quietFor = (ms: number) => {
    quietUntil = wall() + ms;
    quietUntilMono = now() + ms;
  };
  /** How long the `Retry-After` pause still runs (0 when there is none). */
  const quietLeft = () => Math.max(0, Math.min(quietUntil - wall(), quietUntilMono - now()));
  /** Since the open socket last spoke: either clock may have stalled or stepped back, so the larger. */
  const silentFor = () => Math.max(now() - lastHeard, wall() - lastHeardWall);
  const heartbeat = d.heartbeat === true;
  const rtt = new RttTracker();
  let pinger: unknown = null;
  /** Probes in flight, with their timeout timers. */
  const inflight = new Map<AbortController, unknown>();

  /** One `/api/room/info`, abandoned (and aborted) after `PROBE_TIMEOUT_MS`. */
  const ask = (): Promise<LobbySnapshot> =>
    new Promise((resolve, reject) => {
      const ctrl = new AbortController();
      const settle = () => {
        if (!inflight.has(ctrl)) return false;
        d.clearTimer(inflight.get(ctrl));
        inflight.delete(ctrl);
        return true;
      };
      inflight.set(
        ctrl,
        d.setTimer(() => {
          if (!settle()) return;
          ctrl.abort();
          reject(new Error("room info timed out"));
        }, PROBE_TIMEOUT_MS),
      );
      d.fetchInfo(d.code, ctrl.signal).then(
        (room) => {
          if (settle()) resolve(room);
        },
        (e: unknown) => {
          if (settle()) reject(e);
        },
      );
    });

  const later = (fn: () => void, ms: number) => {
    timer = d.setTimer(() => {
      timer = null;
      fn();
    }, ms);
  };
  const backoff = () => {
    const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
    attempt += 1;
    return wait;
  };
  const stopWatchdog = () => {
    if (watchdog !== null) d.clearTimer(watchdog);
    watchdog = null;
  };
  /** The watchdog and the heartbeat: the socket they watch is gone. */
  const stopSocketTimers = () => {
    stopWatchdog();
    if (pinger !== null) d.clearTimer(pinger);
    pinger = null;
  };
  /** No open socket: nothing measured on the old one counts. */
  const forgetRtt = () => {
    if (!heartbeat) return;
    rtt.reset();
    d.onRtt?.(null);
  };
  const expire = () => {
    if (expired) return;
    expired = true;
    if (timer !== null) d.clearTimer(timer);
    timer = null;
    stopSocketTimers();
    // A half-open socket would otherwise sit there until the OS gives up on it.
    const s = ws;
    if (s) {
      ws = null;
      d.onSocket(null);
      forgetRtt();
      s.close();
    }
    d.onError(STALE_LINK_MESSAGE);
    d.onExpired();
  };
  /** Guest phones: is this link's code still good? One probe while a socket is open; stale expires it. */
  const checkLink = () => {
    if (!guest || disposed || expired || checking || ws === null || quietLeft() > 0) return;
    checking = true;
    ask().then(
      () => {
        checking = false;
      },
      (e: unknown) => {
        checking = false;
        if (disposed || expired || !(e instanceof RoomInfoError)) return;
        const r = roomRefusal(e.status, e.retryAfter, true);
        if (r.kind === "stale") expire();
        else if (r.kind === "wait") {
          quietFor(r.ms);
          // The socket dropped while this probe was out: its reconnect probe waits out the Retry-After too.
          if (timer !== null) {
            d.clearTimer(timer);
            later(probe, r.ms);
          }
        }
      },
    );
  };
  const armWatchdog = (s: ConnectorSocket) => {
    stopWatchdog();
    watchdog = d.setTimer(() => {
      watchdog = null;
      if (ws !== s || disposed || expired) return;
      if (silentFor() >= STALL_MS) checkLink();
      armWatchdog(s);
    }, STALL_MS);
  };
  /** #132: the next heartbeat ping, or a half-open socket dropped. */
  const armPinger = (s: ConnectorSocket) => {
    const armed = now();
    const armedWall = wall();
    pinger = d.setTimer(() => {
      pinger = null;
      if (ws !== s || disposed || expired) return;
      // Either clock can stall: timers in a frozen tab, performance.now() in an Android sleep.
      if (Math.max(now() - armed, wall() - armedWall) > RESUME_GAP_MS) {
        // Back from a suspension: the silence was ours, and any pong queued for an old ping is no measure.
        rtt.resumed();
      } else if (rtt.unanswered >= MISSED_PONG_LIMIT) {
        dropped(s);
        s.close();
        return;
      }
      const at = now();
      // Whole ms: the server's echo then matches bit for bit.
      const ts = Math.round(at);
      rtt.sent(ts, at, wall());
      try {
        s.send(JSON.stringify({ type: "ping", ts }));
      } catch {
        // Closing: onclose follows.
      }
      armPinger(s);
    }, PING_INTERVAL_MS);
  };
  /** `s` is gone (closed, or silent too long): forget it and try again. */
  const dropped = (s: ConnectorSocket) => {
    if (ws !== s) return;
    ws = null;
    d.onSocket(null);
    stopSocketTimers();
    forgetRtt();
    if (disposed || expired) return;
    d.onStatus("reconnecting");
    d.onDropped?.();
    if (guest) later(probe, Math.max(backoff(), quietLeft()));
    else later(connect, backoff());
  };
  const first = (room: LobbySnapshot) => {
    if (gotFirst) return;
    gotFirst = true;
    d.onFirstInfo(room);
  };

  const connect = () => {
    if (disposed || expired) return;
    const s = d.openSocket();
    ws = s;
    d.onSocket(s);
    s.onopen = () => {
      attempt = 0;
      lastHeard = now();
      lastHeardWall = wall();
      if (guest) armWatchdog(s);
      if (heartbeat) {
        forgetRtt();
        armPinger(s);
      }
      d.onStatus("live");
      d.onError(null);
      d.onOpen();
    };
    s.onmessage = (ev) => {
      // A socket already given up on (half-open, then revived) has nothing to say.
      if (ws !== s) return;
      lastHeard = now();
      lastHeardWall = wall();
      let msg: RoomServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as RoomServerMessage;
      } catch {
        return;
      }
      if (heartbeat) {
        rtt.heard();
        if (msg.type === "pong") {
          const v = rtt.pong(msg.ts, now(), wall());
          if (v) d.onRtt?.(v);
        }
      }
      d.onMessage(msg);
      // The GM made a new join code: this link is dead, don't spend a request finding that out.
      if (guest && msg.type === "kicked" && msg.reason === KICK_REASON_CODE_ROTATED) expire();
    };
    s.onclose = () => dropped(s);
    s.onerror = () => {
      // onclose follows and schedules the retry.
    };
  };

  /** Guest phones only: verify the code with one request before opening a socket on it. */
  const probe = () => {
    if (disposed || expired) return;
    ask().then(
      (room) => {
        if (disposed || expired) return;
        limited = 0;
        first(room);
        connect();
      },
      (e: unknown) => {
        if (disposed || expired) return;
        const r = e instanceof RoomInfoError ? roomRefusal(e.status, e.retryAfter, true) : ({ kind: "retry" } as const);
        if (r.kind === "stale") return expire();
        limited = r.kind === "wait" ? limited + 1 : 0;
        if (r.kind === "wait") quietFor(r.ms);
        if (limited >= RATE_LIMIT_CAP) {
          // A flood is holding the limit: stop until the player asks, instead of looping all night.
          blocked = true;
          d.onError(RATE_LIMITED_MESSAGE);
          d.onBlocked?.(true);
          return;
        }
        if (!gotFirst) d.onError(roomInfoErrorText(e, true));
        // A 429 on a liveness probe can land while this one was out: its Retry-After still holds (#132 round 2).
        later(probe, Math.max(r.kind === "wait" ? r.ms : backoff(), quietLeft()));
      },
    );
  };

  const unwake = guest
    ? d.subscribeWake?.((kind) => {
        // Both clocks: an Android phone's performance.now() did not move while it slept (#132 round 1), and NTP
        // can step the wall clock back (#132 round 2).
        if (kind === "online" || silentFor() >= WAKE_SILENT_MS) checkLink();
      })
    : undefined;

  if (guest) {
    probe();
  } else {
    ask().then(
      (room) => {
        if (!disposed) first(room);
      },
      (e: unknown) => {
        if (!disposed) d.onError(roomInfoErrorText(e, false));
      },
    );
    connect();
  }

  return {
    dispose: () => {
      disposed = true;
      unwake?.();
      if (timer !== null) d.clearTimer(timer);
      timer = null;
      stopSocketTimers();
      for (const [ctrl, t] of inflight) {
        d.clearTimer(t);
        ctrl.abort();
      }
      inflight.clear();
      const s = ws;
      ws = null;
      s?.close();
    },
    retry: () => {
      if (!blocked || disposed || expired) return;
      blocked = false;
      limited = 0;
      d.onBlocked?.(false);
      d.onError(null);
      probe();
    },
  };
}

/**
 * What a seated phone sends when its socket reopens: a roster seat re-joins by id; a guest (PR #161) re-joins naming
 * its own seat, so a blip inside the seat grace keeps its seat and ending.
 */
export function rejoinMessage(
  seat: { memberId: string; isGuest: boolean } | null,
  guest: { name: string; color?: ToyColorId; hat?: ToyHatId } | null,
  key: string,
): RoomClientMessage | null {
  if (seat && !seat.isGuest) return { type: "join-seat", memberId: seat.memberId, deviceKey: key };
  if (seat && guest) return { ...guestJoinMessage(guest, key), memberId: seat.memberId };
  return null;
}

/**
 * PR #161 round 3: a guest's first join carries this phone's device key too, so the server stores it on the
 * new seat and a reconnect (while the old socket is still held) proves it is the same phone instead of
 * getting a second seat.
 */
export function guestJoinMessage(guest: { name: string; color?: ToyColorId; hat?: ToyHatId }, key: string): Extract<RoomClientMessage, { type: "join-guest" }> {
  return { type: "join-guest", name: guest.name.trim(), bodyColor: guest.color, hat: guest.hat, deviceKey: key };
}

/**
 * Which `/play` screen to show: an expired link wins over everything, then a rate-limit stop (it needs the
 * player's tap), then a seated phone over the picker.
 */
export function playPage(s: { seated: boolean; linkExpired: boolean; blocked?: boolean }): "expired" | "blocked" | "controller" | "picker" {
  if (s.linkExpired) return "expired";
  if (s.blocked) return "blocked";
  return s.seated ? "controller" : "picker";
}
