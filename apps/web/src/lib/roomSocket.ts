/**
 * Live-room transport shared by `/tv`, `/play` and `/gm`: `GET /api/room/info` for the first paint and
 * a self-healing WebSocket (`/ws/room` or `/ws/gm`) that reconnects with backoff and keeps the latest
 * authoritative `LobbySnapshot`, with `show-state` frames folded into its `showState`.
 *
 * A phone that came in through the public link (`/play?room=<code>`) carries the room join code on
 * `/api/room/info` and `/ws/room`. The connection loop lives in `roomConnector.ts`: a guest
 * phone verifies its code with one probe before every socket, and a stale code or the rotation kick stops it
 * for good, so one old phone never burns the attempts its whole network shares.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AnswerView,
  GmClientMessage,
  HostClientMessage,
  HostCues,
  HostKey,
  LobbySnapshot,
  RoomClientMessage,
  RoomServerMessage,
  ShowGmClientMessage,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";
import { currentRoomCode, withoutGmSelfies, withRoomCode } from "./roomCode";
import { browserWake, startRoomConnection, type ConnectorSocket, type RoomStatus } from "./roomConnector";
import { fetchRoomInfo } from "./roomInfo";
import { gmPairingWatch, goToGmPairPage } from "./gmPairRedirect";
import type { RttView } from "../play/heartbeat";

export type { RoomStatus } from "./roomConnector";
export { fetchRoomInfo, RoomInfoError, roomInfoErrorText, STALE_LINK_MESSAGE } from "./roomInfo";

export function roomWsUrl(path: string, code: string | null = currentRoomCode()): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${withRoomCode(path, code)}`;
}

export class FrameGate {
  private state: number | null = null;
  private cues: number | null = null;

  admit(msg: RoomServerMessage): boolean {
    let slot: "state" | "cues";
    let equalIsNews = false;
    switch (msg.type) {
      case "snapshot":
        slot = "state";
        equalIsNews = true;
        break;
      case "show-state":
        slot = "state";
        break;
      case "show-host-cues":
      case "show-host-key":
        slot = "cues";
        equalIsNews = true;
        break;
      default:
        return true;
    }
    const last = this[slot];
    if (last !== null && (msg.rev < last || (msg.rev === last && !equalIsNews))) return false;
    this[slot] = msg.rev;
    return true;
  }
}

/**
 * The answer the server last acknowledged on this phone, tagged with the seat that sent it. A phone can
 * switch seats mid-round, so an ack only ever counts for the seat it was given to.
 */
export interface AcceptedAnswer {
  seatId: string;
  roundId: string;
  answer: AnswerView;
}

/** A new act, a jump back to an act or a fresh run all land on `intro` (or the lobby): old acks no longer apply. */
export const clearsAccepted = (show: ShowStateSnapshot) => show.phase === "lobby" || show.step === "intro";

export type AcceptedEvent =
  /** `show-answer-accepted`, tagged with the seat this phone held when it arrived. */
  | { type: "ack"; seatId: string; roundId: string; answer: AnswerView }
  /** The phone took a seat, or left one (`null`). */
  | { type: "seat"; seatId: string | null }
  /** An admitted `snapshot` / `show-state`. */
  | { type: "show"; show: ShowStateSnapshot };

/** Keeps `AcceptedAnswer` scoped to one seat and one act: a seat switch or a new act forgets it. */
export function nextAccepted(prev: AcceptedAnswer | null, ev: AcceptedEvent): AcceptedAnswer | null {
  switch (ev.type) {
    case "ack":
      return { seatId: ev.seatId, roundId: ev.roundId, answer: ev.answer };
    case "seat":
      return prev?.seatId === ev.seatId ? prev : null;
    case "show":
      return prev && clearsAccepted(ev.show) ? null : prev;
  }
}

export interface RoomSocketOptions {
  /** Every admitted server message (stale frames are dropped; runs after the snapshot state updates). */
  onMessage?: (msg: RoomServerMessage) => void;
  /** Runs on every (re)connect — send `hello`, re-join a seat, etc. */
  onOpen?: (send: (msg: unknown) => boolean) => void;
  /** Ping every 5 s and report the round trip as `rtt` (`/play` phones). Read once per mount. */
  heartbeat?: boolean;
  /** Every lost or refused socket, each failed reconnect included. */
  onDrop?: () => void;
}

export interface RoomSocket<C> {
  status: RoomStatus;
  snapshot: LobbySnapshot | null;
  /** Error text when the room can't be reached at all (e.g. opened through the public tunnel). */
  error: string | null;
  /** The join code in this phone's link was refused; reconnecting stopped until it re-scans. */
  linkExpired: boolean;
  /** Repeated rate limits stopped the retries; `retry` tries once more. */
  blocked: boolean;
  retry: () => void;
  send: (msg: C) => boolean;
  /** `snapshot.showState`, kept current by `show-state` frames. */
  show: ShowStateSnapshot | null;
  /** The heartbeat's newest round trip (`null` with no open socket, or without `heartbeat`). */
  rtt: RttView | null;
}

function useRoomSocket<C>(path: "/ws/room" | "/ws/gm" | "/ws/host", opts: RoomSocketOptions): RoomSocket<C> {
  const [status, setStatus] = useState<RoomStatus>("connecting");
  const [snapshot, setSnapshot] = useState<LobbySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkExpired, setLinkExpired] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [rtt, setRtt] = useState<RttView | null>(null);
  const retryRef = useRef<() => void>(() => {});
  const retry = useCallback(() => retryRef.current(), []);
  const wsRef = useRef<WebSocket | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const sendRaw = useCallback((msg: unknown) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }, []);

  useEffect(() => {
    // Only phone sockets carry the join code; the GM remote never does.
    const code = path === "/ws/room" ? currentRoomCode() : null;
    // A guest phone can't load GM-served selfies: drop them so faces show initials.
    const view = <T,>(v: T): T => (code ? withoutGmSelfies(v) : v);
    let gate = new FrameGate();
    const real = new WeakMap<ConnectorSocket, WebSocket>();
    const conn = startRoomConnection({
      code,
      heartbeat: optsRef.current.heartbeat === true,
      onRtt: setRtt,
      // Monotonic, so a clock adjustment never shows a negative or huge round trip.
      now: () => performance.now(),
      subscribeWake: browserWake(window, document),
      onBlocked: setBlocked,
      fetchInfo: (c, signal) => fetchRoomInfo(signal, c),
      openSocket: () => {
        gate = new FrameGate();
        const ws = new WebSocket(roomWsUrl(path, code));
        const s: ConnectorSocket = {
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          close: () => ws.close(),
          send: (data) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(data);
          },
        };
        ws.onopen = () => s.onopen?.();
        ws.onmessage = (ev) => s.onmessage?.(ev);
        ws.onclose = () => s.onclose?.();
        ws.onerror = () => s.onerror?.();
        real.set(s, ws);
        return s;
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      onFirstInfo: (room) => setSnapshot((s) => s ?? view(room)),
      onSocket: (s) => {
        wsRef.current = s ? (real.get(s) ?? null) : null;
      },
      onOpen: () => optsRef.current.onOpen?.(sendRaw),
      onMessage: (raw) => {
        const msg = view(raw);
        if (!gate.admit(msg)) return;
        if (msg.type === "snapshot") setSnapshot(msg.room);
        else if (msg.type === "show-state") setSnapshot((s) => (s ? { ...s, showState: msg.show } : s));
        optsRef.current.onMessage?.(msg);
      },
      onStatus: setStatus,
      onError: setError,
      onExpired: () => setLinkExpired(true),
      onDropped: () => optsRef.current.onDrop?.(),
    });
    retryRef.current = conn.retry;
    return () => {
      conn.dispose();
      wsRef.current = null;
    };
  }, [path, sendRaw]);

  return { status, snapshot, error, linkExpired, blocked, retry, send: sendRaw as (msg: C) => boolean, show: snapshot?.showState ?? null, rtt };
}

export interface RoomChannel extends RoomSocket<RoomClientMessage> {
  /**
   * Player show messages (answers, co-op inputs, reactions). `false` when the socket isn't open and the
   * message was dropped, so the caller can let the player try again.
   */
  sendShow: (msg: ShowRoomClientMessage) => boolean;
}

/** TV and player phones. */
export function useRoomChannel(opts: RoomSocketOptions): RoomChannel {
  const room = useRoomSocket<RoomClientMessage>("/ws/room", opts);
  return { ...room, sendShow: room.send };
}

export interface GmChannel extends RoomSocket<GmClientMessage> {
  /** The host-only answer key and pacing hint (`show-host-cues`), newest admitted frame. */
  hostCues: HostCues | null;
  /** Host show commands. `false` when the socket isn't open and the command was dropped. */
  sendGmShow: (msg: ShowGmClientMessage) => boolean;
}

/**
 * Host cues describe one show `version`; a lag resync refreshes the snapshot without new cues, so cues for
 * another version (or phase) are stale until the next `show-host-cues` frame arrives.
 */
export function cuesFor(show: ShowStateSnapshot | null, cues: HostCues | null): HostCues | null {
  return show && cues && cues.version === show.version && cues.phase === show.phase ? cues : null;
}

/** GM remote (GM commands are only accepted here). */
export function useGmChannel(opts: RoomSocketOptions): GmChannel {
  const [hostCues, setHostCues] = useState<HostCues | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const onMessage = useCallback((msg: RoomServerMessage) => {
    if (msg.type === "show-host-cues") setHostCues(msg.cues);
    // DER-86: the laptop revoked this device (or its pairing ran out): back to the pair page.
    if (msg.type === "kicked") goToGmPairPage();
    optsRef.current.onMessage?.(msg);
  }, []);
  const onOpen = useCallback((send: (msg: unknown) => boolean) => optsRef.current.onOpen?.(send), []);
  // DER-86: a refused `/ws/gm` handshake looks like a dropped socket; every one (each failed
  // reconnect too) asks the API whether this device is unpaired, and if so leaves for the pair page.
  const [onDrop] = useState(() => gmPairingWatch({ hostname: typeof window === "undefined" ? "localhost" : window.location.hostname }));
  const gm = useRoomSocket<GmClientMessage>("/ws/gm", { onMessage, onOpen, onDrop });
  return { ...gm, hostCues, sendGmShow: gm.send };
}

/** `"'26"` from `2026`. */
export const shortYear = (year: number) => `'${String(year).slice(-2)}`;

/**
 * A host key describes one show `version` (like [`cuesFor`]): a lag resync refreshes the show without a new key, so
 * a key for another version or phase is stale until the next `show-host-key` frame.
 */
export function keyFor(show: ShowStateSnapshot | null, key: HostKey | null): HostKey | null {
  return show && key && key.version === show.version && key.phase === show.phase ? key : null;
}

/**
 * DER-84: the paired host phone's show remote (`/ws/host`, Wi-Fi only). It never receives the GM's cues; DER-123:
 * it gets the judging key (`show-host-key`: the open Feud board and Jeopardy response).
 */
export interface HostChannel extends RoomSocket<HostClientMessage> {
  /** DER-123: the newest admitted `show-host-key` (check it against the show with [`keyFor`]). */
  hostKey: HostKey | null;
  /** The laptop revoked this phone (or paired another one): the socket was closed for good. */
  revoked: boolean;
  /** The socket is live and its opening snapshot has arrived (the bar's controls wait for it). */
  synced: boolean;
}

export function useHostChannel(opts: RoomSocketOptions): HostChannel {
  const [revoked, setRevoked] = useState(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  // A (re)connect is synced once its opening snapshot lands; until then the bar's controls stay off.
  const [synced, setSynced] = useState(false);
  const [hostKey, setHostKey] = useState<HostKey | null>(null);
  const onMessage = useCallback((msg: RoomServerMessage) => {
    if (msg.type === "kicked") setRevoked(true);
    if (msg.type === "show-host-key") setHostKey(msg.key);
    if (msg.type === "snapshot") setSynced(true);
    optsRef.current.onMessage?.(msg);
  }, []);
  const onOpen = useCallback((send: (msg: unknown) => boolean) => {
    setSynced(false);
    // DER-123 review: a reconnect starts with no key; the server sends a fresh one with its opening snapshot.
    setHostKey(null);
    optsRef.current.onOpen?.(send);
  }, []);
  const host = useRoomSocket<HostClientMessage>("/ws/host", { onMessage, onOpen });
  const live = host.status === "live";
  useEffect(() => {
    if (!live) {
      setSynced(false);
      setHostKey(null);
    }
  }, [live]);
  return { ...host, hostKey: live && synced ? hostKey : null, revoked, synced: live && synced };
}
