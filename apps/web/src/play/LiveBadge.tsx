import type { RoomStatus } from "../lib/roomConnector";
import { netBadge, wantsNetDetail, type RttView } from "./heartbeat";
import "./LiveBadge.css";

/**
 * #132: the `/play` header's connection pill. `📶 NN ms` once the heartbeat has a round trip (`● Live` before
 * the first pong), `○ Reconnecting` with no open socket, and rolling p50/p95 under it with `?net=1`.
 */
export function LiveBadge({ status, rtt, search = window.location.search }: { status: RoomStatus; rtt: RttView | null; search?: string }) {
  const net = wantsNetDetail(search);
  const b = netBadge(status, rtt, net);
  return (
    // `is-net`: ?net=1 asked for the numbers, so Mission Control keeps the pill on screen.
    <span className={`rr-live-badge${b.off ? " is-off" : ""}${net ? " is-net" : ""}${b.detail ? " has-net" : ""}`} data-testid="play-net" data-rtt={rtt && !b.off ? Math.round(rtt.ms) : undefined}>
      {b.text}
      {b.detail && (
        <small className="rr-net-detail" data-testid="play-net-detail">
          {b.detail}
        </small>
      )}
    </span>
  );
}
