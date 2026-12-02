/**
 * Live-room transport shared by `/tv`, `/play` and `/gm`: `GET /api/room/info` for the first paint and
 * a self-healing WebSocket (`/ws/room` or `/ws/gm`) that reconnects with backoff and keeps the latest
 * authoritative `LobbySnapshot`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { GmClientMessage, LobbySnapshot, RoomClientMessage, RoomServerMessage } from "@rewind-rumble/protocol";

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

export interface RoomSocketOptions {
  /** Every server message (snapshots included, after the snapshot state updates). */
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
}

const BACKOFF_MS = [300, 700, 1500, 3000, 5000];

function useRoomSocket<C>(path: "/ws/room" | "/ws/gm", opts: RoomSocketOptions): RoomSocket<C> {
  const [status, setStatus] = useState<RoomStatus>("connecting");
  const [snapshot, setSnapshot] = useState<LobbySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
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
        if (msg.type === "snapshot") setSnapshot(msg.room);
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

  return { status, snapshot, error, send: sendRaw as (msg: C) => boolean };
}

/** TV and player phones. */
export const useRoomChannel = (opts: RoomSocketOptions) => useRoomSocket<RoomClientMessage>("/ws/room", opts);

/** GM remote (GM commands are only accepted here). */
export const useGmChannel = (opts: RoomSocketOptions) => useRoomSocket<GmClientMessage>("/ws/gm", opts);

/** `"'26"` from `2026`. */
export const shortYear = (year: number) => `'${String(year).slice(-2)}`;
