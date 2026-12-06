/**
 * #133 round 1: polls `GET /api/gm/room-code` with a monotonic generation, so a late or out-of-order answer
 * can never overwrite newer info (above all a freshly rotated join code). `set` (a rotation's answer) and
 * `stop` (unmount) bump the generation too: every request still in flight becomes stale and is ignored,
 * whether or not the API honours its abort signal.
 */
import type { RoomCodeInfo } from "@rewind-rumble/protocol";
import type { RoomCodeApi } from "./JoinCodePanel";

export interface RoomCodePollerSinks {
  onInfo(info: RoomCodeInfo): void;
  onError(error: unknown): void;
}

export interface RoomCodePoller {
  /** Starts a poll; it lands only if nothing newer was started or set meanwhile. */
  load(): void;
  /** Newer info from elsewhere (a rotation): shown now, and every poll in flight is discarded. */
  set(info: RoomCodeInfo): void;
  /** Unmount: aborts the poll in flight and drops anything that still lands. */
  stop(): void;
}

export function createRoomCodePoller(api: RoomCodeApi, sinks: RoomCodePollerSinks): RoomCodePoller {
  let generation = 0;
  let stopped = false;
  let ctrl: AbortController | null = null;
  const retire = () => {
    generation += 1;
    ctrl?.abort();
    ctrl = null;
  };
  return {
    load() {
      if (stopped) return;
      retire();
      const mine = generation;
      const own = new AbortController();
      ctrl = own;
      const current = () => !stopped && mine === generation;
      api.get(own.signal).then(
        (next) => {
          if (current()) sinks.onInfo(next);
        },
        (e: unknown) => {
          if (current()) sinks.onError(e);
        },
      );
    },
    set(info) {
      if (stopped) return;
      retire();
      sinks.onInfo(info);
    },
    stop() {
      stopped = true;
      retire();
    },
  };
}
