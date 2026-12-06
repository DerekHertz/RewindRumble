import type { RoomStatus } from "../lib/roomConnector";
import { netBadge, wantsNetDetail, type RttView } from "./heartbeat";
import "./LiveBadge.css";

/**
 * #132: the `/play` header's connection pill. `📶 NN ms` once the heartbeat has a round trip (`● Live` before
 * the first pong), `○ Reconnecting` with no open socket, and rolling p50/p95 under it with `?net=1`.
 */
export function LiveBadge({ status, rtt, search = window.location.search }: { status: RoomStatus; rtt: RttView | null; search?: string }) {
  const b = netBadge(status, rtt, wantsNetDetail(search));
  return (
    <span className={`rr-live-badge${b.off ? " is-off" : ""}${b.detail ? " has-net" : ""}`} data-testid="play-net" data-rtt={rtt && !b.off ? Math.round(rtt.ms) : undefined}>
      {b.text}
      {b.detail && (
        <small className="rr-net-detail" data-testid="play-net-detail">
          {b.detail}
        </small>
      )}
    </span>
  );
}
