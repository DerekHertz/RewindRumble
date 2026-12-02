/**
 * Live-room transport shared by `/tv`, `/play` and `/gm`: `GET /api/room/info` for the first paint and
 * a self-healing WebSocket (`/ws/room` or `/ws/gm`) that reconnects with backoff and keeps the latest
 * authoritative `LobbySnapshot`, with `show-state` frames folded into its `showState`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AnswerView,
  GmClientMessage,
  LobbySnapshot,
  RoomClientMessage,
  RoomServerMessage,
  ShowRoomClientMessage,
  ShowStateSnapshot,
} from "@rewind-rumble/protocol";

export type RoomStatus = "connecting" | "live" | "reconnecting";

export function roomWsUrl(path: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${path}`;
}

export async function fetchRoomInfo(signal?: AbortSignal): Promise<LobbySnapshot> {
  const res = await fetch("/api/room/info", { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(res.status === 403 ? "forbidden" : `HTTP ${res.status}`);
  return (await res.json()) as LobbySnapshot;
}

/**
 * Drops out-of-order full-state frames. `snapshot` and `show-state` share one slot because both carry the
 * whole show (the server gates them the same way), and `show-host-cues` has its own. A frame whose `rev`
 * is not newer than the last admitted one of its slot is stale. Reset per connection: a restarted server
 * counts from zero again.
 */
export class FrameGate {
  private state: number | null = null;
  private cues: number | null = null;

  admit(msg: RoomServerMessage): boolean {
    let slot: "state" | "cues";
    switch (msg.type) {
      case "snapshot":
      case "show-state":
        slot = "state";
        break;
      case "show-host-cues":
        slot = "cues";
        break;
      default:
        return true;
    }
    const last = this[slot];
    if (last !== null && msg.rev <= last) return false;
    this[slot] = msg.rev;
    return true;
  }
}

/** The answer the server last acknowledged for this phone, cleared when a new act or run starts. */
export interface AcceptedAnswer {
  roundId: string;
  answer: AnswerView;
}

/** A new act, a jump back to an act or a fresh run all land on `intro` (or the lobby): old acks no longer apply. */
export const clearsAccepted = (show: ShowStateSnapshot) => show.phase === "lobby" || show.step === "intro";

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
  send: (msg: C) => boolean;
  /** `snapshot.showState`, kept current by `show-state` frames. */
  show: ShowStateSnapshot | null;
  /** This socket's latest `show-answer-accepted`. */
  accepted: AcceptedAnswer | null;
}

const BACKOFF_MS = [300, 700, 1500, 3000, 5000];

function useRoomSocket<C>(path: "/ws/room" | "/ws/gm", opts: RoomSocketOptions): RoomSocket<C> {
  const [status, setStatus] = useState<RoomStatus>("connecting");
  const [snapshot, setSnapshot] = useState<LobbySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<AcceptedAnswer | null>(null);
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
    fetchRoomInfo(ctrl.signal).then(
      (room) => setSnapshot((s) => s ?? room),
      (e: unknown) => {
        if (ctrl.signal.aborted) return;
        setError(
          e instanceof Error && e.message === "forbidden"
            ? "The live room only works on this computer or your home Wi-Fi."
            : "Can't reach the Rewind Rumble server yet — retrying…",
        );
      },
    );

    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(roomWsUrl(path));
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
          msg = JSON.parse(String(ev.data)) as RoomServerMessage;
        } catch {
          return;
        }
        if (!gate.admit(msg)) return;
        const applyShow = (show: ShowStateSnapshot) => {
          if (clearsAccepted(show)) setAccepted(null);
        };
        switch (msg.type) {
          case "snapshot":
            setSnapshot(msg.room);
            applyShow(msg.room.showState);
            break;
          case "show-state":
            setSnapshot((s) => (s ? { ...s, showState: msg.show } : s));
            applyShow(msg.show);
            break;
          case "show-answer-accepted":
            setAccepted({ roundId: msg.roundId, answer: msg.answer });
            break;
          default:
            break;
        }
        optsRef.current.onMessage?.(msg);
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (disposed) return;
        setStatus("reconnecting");
        const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
        attempt += 1;
        timer = setTimeout(connect, wait);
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

  return { status, snapshot, error, send: sendRaw as (msg: C) => boolean, show: snapshot?.showState ?? null, accepted };
}

export interface RoomChannel extends RoomSocket<RoomClientMessage> {
  /** Player show messages (answers, co-op inputs, reactions). Dropped while reconnecting. */
  sendShow: (msg: ShowRoomClientMessage) => void;
}

/** TV and player phones. */
export function useRoomChannel(opts: RoomSocketOptions): RoomChannel {
  const room = useRoomSocket<RoomClientMessage>("/ws/room", opts);
  const { send } = room;
  const sendShow = useCallback((msg: ShowRoomClientMessage) => void send(msg), [send]);
  return { ...room, sendShow };
}

/** GM remote (GM commands are only accepted here). */
export const useGmChannel = (opts: RoomSocketOptions) => useRoomSocket<GmClientMessage>("/ws/gm", opts);

/** `"'26"` from `2026`. */
export const shortYear = (year: number) => `'${String(year).slice(-2)}`;
