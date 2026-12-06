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
 */
import type { LobbySnapshot, RoomServerMessage } from "@rewind-rumble/protocol";
import { KICK_REASON_CODE_ROTATED } from "@rewind-rumble/protocol";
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
}

export interface ConnectorDeps {
  /** The join code (public link) or `null` (home Wi-Fi, GM remote). */
  code: string | null;
  fetchInfo: (code: string | null) => Promise<LobbySnapshot>;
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
  /** Background retries stopped after repeated rate limits (`true`) or resumed by `retry` (`false`). */
  onBlocked?: (blocked: boolean) => void;
  /** Guest phones: browser signals that a silent socket may be dead ([`browserWake`]). */
  subscribeWake?: (onWake: (kind: WakeKind) => void) => () => void;
  now?: () => number;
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
  let attempt = 0;
  let timer: unknown = null;
  let watchdog: unknown = null;
  let disposed = false;
  let expired = false;
  let gotFirst = false;
  let ws: ConnectorSocket | null = null;
  /** The open socket's last sign of life (open or a frame). */
  let lastHeard = 0;
  let checking = false;
  let limited = 0;
  let blocked = false;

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
  const expire = () => {
    if (expired) return;
    expired = true;
    if (timer !== null) d.clearTimer(timer);
    timer = null;
    stopWatchdog();
    // A half-open socket would otherwise sit there until the OS gives up on it.
    const s = ws;
    if (s) {
      ws = null;
      d.onSocket(null);
      s.close();
    }
    d.onError(STALE_LINK_MESSAGE);
    d.onExpired();
  };
  /** Guest phones: is this link's code still good? One probe while a socket is open; stale expires it. */
  const checkLink = () => {
    if (!guest || disposed || expired || checking || ws === null) return;
    checking = true;
    d.fetchInfo(d.code).then(
      () => {
        checking = false;
      },
      (e: unknown) => {
        checking = false;
        if (disposed || expired) return;
        if (e instanceof RoomInfoError && roomRefusal(e.status, e.retryAfter, true).kind === "stale") expire();
      },
    );
  };
  const armWatchdog = (s: ConnectorSocket) => {
    stopWatchdog();
    watchdog = d.setTimer(() => {
      watchdog = null;
      if (ws !== s || disposed || expired) return;
      if (now() - lastHeard >= STALL_MS) checkLink();
      armWatchdog(s);
    }, STALL_MS);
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
      if (guest) armWatchdog(s);
      d.onStatus("live");
      d.onError(null);
      d.onOpen();
    };
    s.onmessage = (ev) => {
      lastHeard = now();
      let msg: RoomServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as RoomServerMessage;
      } catch {
        return;
      }
      d.onMessage(msg);
      // The GM made a new join code: this link is dead, don't spend a request finding that out.
      if (guest && msg.type === "kicked" && msg.reason === KICK_REASON_CODE_ROTATED) expire();
    };
    s.onclose = () => {
      if (ws === s) {
        ws = null;
        d.onSocket(null);
        stopWatchdog();
      }
      if (disposed || expired) return;
      d.onStatus("reconnecting");
      later(guest ? probe : connect, backoff());
    };
    s.onerror = () => {
      // onclose follows and schedules the retry.
    };
  };

  /** Guest phones only: verify the code with one request before opening a socket on it. */
  const probe = () => {
    if (disposed || expired) return;
    d.fetchInfo(d.code).then(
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
        if (limited >= RATE_LIMIT_CAP) {
          // A flood is holding the limit: stop until the player asks, instead of looping all night.
          blocked = true;
          d.onError(RATE_LIMITED_MESSAGE);
          d.onBlocked?.(true);
          return;
        }
        if (!gotFirst) d.onError(roomInfoErrorText(e, true));
        later(probe, r.kind === "wait" ? r.ms : backoff());
      },
    );
  };

  const unwake = guest
    ? d.subscribeWake?.((kind) => {
        if (kind === "online" || now() - lastHeard >= WAKE_SILENT_MS) checkLink();
      })
    : undefined;

  if (guest) {
    probe();
  } else {
    d.fetchInfo(null).then(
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
      stopWatchdog();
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
 * Which `/play` screen to show: an expired link wins over everything, then a rate-limit stop (it needs the
 * player's tap), then a seated phone over the picker.
 */
export function playPage(s: { seated: boolean; linkExpired: boolean; blocked?: boolean }): "expired" | "blocked" | "controller" | "picker" {
  if (s.linkExpired) return "expired";
  if (s.blocked) return "blocked";
  return s.seated ? "controller" : "picker";
}
