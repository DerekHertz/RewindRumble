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
 * - a rate limit (429) waits out `Retry-After` before the next single probe.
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
}

const BACKOFF_MS = [300, 700, 1500, 3000, 5000];

/** Starts the loop; returns `dispose`. */
export function startRoomConnection(d: ConnectorDeps): () => void {
  const guest = d.code !== null;
  let attempt = 0;
  let timer: unknown = null;
  let disposed = false;
  let expired = false;
  let gotFirst = false;
  let ws: ConnectorSocket | null = null;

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
  const expire = () => {
    if (expired) return;
    expired = true;
    d.onError(STALE_LINK_MESSAGE);
    d.onExpired();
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
      d.onStatus("live");
      d.onError(null);
      d.onOpen();
    };
    s.onmessage = (ev) => {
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
        first(room);
        connect();
      },
      (e: unknown) => {
        if (disposed || expired) return;
        const r = e instanceof RoomInfoError ? roomRefusal(e.status, e.retryAfter, true) : ({ kind: "retry" } as const);
        if (r.kind === "stale") return expire();
        if (!gotFirst) d.onError(roomInfoErrorText(e, true));
        later(probe, r.kind === "wait" ? r.ms : backoff());
      },
    );
  };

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

  return () => {
    disposed = true;
    if (timer !== null) d.clearTimer(timer);
    timer = null;
    const s = ws;
    ws = null;
    s?.close();
  };
}

/** Which `/play` screen to show: an expired link wins over everything, a seated phone over the picker. */
export function playPage(s: { seated: boolean; linkExpired: boolean }): "expired" | "controller" | "picker" {
  if (s.linkExpired) return "expired";
  return s.seated ? "controller" : "picker";
}
