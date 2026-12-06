/**
 * Live-room transport shared by `/tv`, `/play` and `/gm`: `GET /api/room/info` for the first paint and
 * a self-healing WebSocket (`/ws/room` or `/ws/gm`) that reconnects with backoff and keeps the latest
 * authoritative `LobbySnapshot`, with `show-state` frames folded into its `showState`.
 *
 * #131: a phone that came in through the public link (`/play?room=<code>`) carries the room join code on
 * `/api/room/info` and `/ws/room`. When a reconnect is refused it asks `/api/room/info` why: a stale code
 * (the GM rotated it) stops the retries, and a rate limit waits out `Retry-After`, so one old phone never
 * burns the attempts its whole network shares.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AnswerView,
  GmClientMessage,
  HostCues,
  LobbySnapshot,
  RoomClientMessage,
  RoomServerMessage,
  ShowGmClientMessage,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";
import { currentRoomCode, roomRefusal, withoutGmSelfies, withRoomCode } from "./roomCode";

export type RoomStatus = "connecting" | "live" | "reconnecting";

export function roomWsUrl(path: string, code: string | null = currentRoomCode()): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${withRoomCode(path, code)}`;
}

/** A refused `/api/room/info`, with what the server said to do next. */
export class RoomInfoError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: string | null,
  ) {
    super(status === 403 ? "forbidden" : status === 429 ? "rate_limited" : `HTTP ${status}`);
  }
}

export async function fetchRoomInfo(signal?: AbortSignal, code: string | null = currentRoomCode()): Promise<LobbySnapshot> {
  const res = await fetch(withRoomCode("/api/room/info", code), { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new RoomInfoError(res.status, res.headers.get("retry-after"));
  return (await res.json()) as LobbySnapshot;
}

/** Shown when the join code in this phone's link no longer opens the room. */
export const STALE_LINK_MESSAGE = "This join link is out of date. Scan the QR code on the TV again.";

/** The page error for a refused first `/api/room/info`. */
export function roomInfoErrorText(e: unknown, hasCode: boolean): string {
  if (e instanceof RoomInfoError) {
    const r = roomRefusal(e.status, e.retryAfter, hasCode);
    if (r.kind === "stale") return STALE_LINK_MESSAGE;
    if (r.kind === "forbidden") return "The live room only works on this computer or your home Wi-Fi.";
    if (r.kind === "wait") return `Too many wrong join codes from this network. Try again in ${Math.ceil(r.ms / 1000)} seconds.`;
  }
  return "Can't reach the Rewind Rumble server yet — retrying…";
}

/**
 * Drops out-of-order full-state frames. `snapshot` and `show-state` share one slot because both carry the
 * whole show (the server gates them the same way), and `show-host-cues` has its own. Reset per connection:
 * a restarted server counts from zero again.
 * - A `snapshot` is dropped only when strictly older: the server's lag resync sends one at the CURRENT rev,
 *   and it can carry changes that never bump rev (hat swaps, joins), so an equal rev is still news.
 * - `show-host-cues` follows the same rule: the opening cues are built at the current rev (not bumped), and
 *   each frame is a whole replacement, so re-admitting an equal rev is harmless while dropping one could
 *   strand the host on an older answer key.
 * - `show-state` bumps rev on every send, so an equal rev is a duplicate.
 */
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
}

export interface RoomSocket<C> {
  status: RoomStatus;
  snapshot: LobbySnapshot | null;
  /** Error text when the room can't be reached at all (e.g. opened through the public tunnel). */
  error: string | null;
  /** #131: the join code in this phone's link was refused; reconnecting stopped until it re-scans. */
  linkExpired: boolean;
  send: (msg: C) => boolean;
  /** `snapshot.showState`, kept current by `show-state` frames. */
  show: ShowStateSnapshot | null;
}

const BACKOFF_MS = [300, 700, 1500, 3000, 5000];

function useRoomSocket<C>(path: "/ws/room" | "/ws/gm", opts: RoomSocketOptions): RoomSocket<C> {
  const [status, setStatus] = useState<RoomStatus>("connecting");
  const [snapshot, setSnapshot] = useState<LobbySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkExpired, setLinkExpired] = useState(false);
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
    const ctrl = new AbortController();
    // Only phone sockets carry the join code; the GM remote never does.
    const code = path === "/ws/room" ? currentRoomCode() : null;
    // A guest phone can't load GM-served selfies: drop them so faces show initials.
    const view = <T,>(v: T): T => (code ? withoutGmSelfies(v) : v);
    fetchRoomInfo(ctrl.signal, code).then(
      (room) => setSnapshot((s) => s ?? view(room)),
      (e: unknown) => {
        if (ctrl.signal.aborted) return;
        setError(roomInfoErrorText(e, code !== null));
        if (e instanceof RoomInfoError && roomRefusal(e.status, e.retryAfter, code !== null).kind === "stale") setLinkExpired(true);
      },
    );

    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(roomWsUrl(path, code));
      const gate = new FrameGate();
      wsRef.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setStatus("live");
        setError(null);
        optsRef.current.onOpen?.(sendRaw);
      };
      ws.onmessage = (ev) => {
        let msg: RoomServerMessage;
        try {
          msg = view(JSON.parse(String(ev.data)) as RoomServerMessage);
        } catch {
          return;
        }
        if (!gate.admit(msg)) return;
        if (msg.type === "snapshot") setSnapshot(msg.room);
        else if (msg.type === "show-state") setSnapshot((s) => (s ? { ...s, showState: msg.show } : s));
        optsRef.current.onMessage?.(msg);
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (disposed) return;
        setStatus("reconnecting");
        const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
        attempt += 1;
        if (!code) {
          timer = setTimeout(connect, wait);
          return;
        }
        // Guest phone: ask why before retrying (a WebSocket refusal carries no status).
        fetchRoomInfo(ctrl.signal, code).then(
          () => {
            if (!disposed) timer = setTimeout(connect, wait);
          },
          (e: unknown) => {
            if (disposed) return;
            const r = e instanceof RoomInfoError ? roomRefusal(e.status, e.retryAfter, true) : { kind: "retry" as const };
            if (r.kind === "stale") {
              setLinkExpired(true);
              setError(STALE_LINK_MESSAGE);
              return;
            }
            timer = setTimeout(connect, r.kind === "wait" ? r.ms : wait);
          },
        );
      };
      ws.onerror = () => {
        // onclose follows and schedules the retry.
      };
    };
    connect();

    return () => {
      disposed = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
    };
  }, [path, sendRaw]);

  return { status, snapshot, error, linkExpired, send: sendRaw as (msg: C) => boolean, show: snapshot?.showState ?? null };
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
    optsRef.current.onMessage?.(msg);
  }, []);
  const onOpen = useCallback((send: (msg: unknown) => boolean) => optsRef.current.onOpen?.(send), []);
  const gm = useRoomSocket<GmClientMessage>("/ws/gm", { onMessage, onOpen });
  return { ...gm, hostCues, sendGmShow: gm.send };
}

/** `"'26"` from `2026`. */
export const shortYear = (year: number) => `'${String(year).slice(-2)}`;
