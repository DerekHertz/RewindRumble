/**
 * DER-84: the host + player remote on one phone. The laptop's `/gm` pairs ONE phone on the home Wi-Fi
 * (`/api/gm/host-pair`, loopback only); that phone keeps playing on `/ws/room` and drives the show over
 * `/ws/host` with the host bar's live-show commands. `/ws/host` carries the public frames every phone gets
 * plus (DER-123) `show-host-key`: the open Feud board and Jeopardy response the host judges with. Never
 * `show-host-cues` (live answers, tallies, clue subjects and authors stay on the laptop's `/gm`).
 */
import type { GmClientMessage } from "./lobby";
import type { ShowGmClientMessage } from "./show";

/** The show commands `/ws/host` accepts (everything else answers `invalid_message`). */
export type HostShowMessage = Extract<
  ShowGmClientMessage,
  {
    type:
      | "show-start"
      | "show-next"
      | "show-reveal"
      | "show-skip"
      | "show-unfreeze"
      | "show-force-launch"
      | "show-timer-pause"
      | "show-timer-extend"
      | "show-jump-round"
      | "show-feud-reveal"
      | "show-feud-strike"
      | "show-feud-set-control"
      | "show-feud-reopen-buzz"
      | "show-feud-reveal-all"
      | "show-feud-swap-rep"
      | "show-jeopardy-pick"
      | "show-jeopardy-judge"
      | "show-jeopardy-skip"
      | "show-jeopardy-back"
      | "show-bingo-action";
  }
> extends infer M
  ? M extends { action: "select_member" }
    ? never
    : M
  : never;

/**
 * DER-108: the room commands `/ws/host` accepts, the laptop's own: snap the TV's QR, the soundboard,
 * the live roster (kick a phone, add a guest) and a new join code. Every one but a sound carries the
 * snapshot's `roomVersion` as `expectVersion`. Room pause, TV mute and Unstick All stay on `/gm`.
 */
export type HostRoomMessage =
  | Extract<GmClientMessage, { type: "set-qr-snapped" | "play-sfx" | "kick-player" | "add-guest" }>
  | { type: "rotate-join-code"; expectVersion: number };

/** Everything `/ws/host` accepts. */
export type HostClientMessage = HostShowMessage | HostRoomMessage;

export type HostCommandType = HostClientMessage["type"];

/** `GET /api/gm/host-pair` (and the body of the other two methods). */
export interface HostPairStatus {
  /** Milliseconds left on the code the laptop is showing, if any. */
  pendingMs?: number;
  paired?: PairedHost;
}

export interface PairedHost {
  label: string;
  /** The phone's Wi-Fi address when it paired. */
  address: string;
  /** RFC 3339. */
  pairedAt: string;
  /** Host-bar sockets open right now. */
  online: number;
}

/** `POST /api/gm/host-pair`: a fresh single-use code (any older code stops working). */
export interface HostPairStart {
  code: string;
  /** `http://<lan-ip>:3001/play#pair=<code>` for the QR (a fragment: never sent to the server or logged). */
  pairUrl: string;
  expiresInMs: number;
}

/** Body of `POST /api/host/pair` (from the phone, on the Wi-Fi). */
export interface HostPairRequest {
  code: string;
  label?: string;
}

/** `GET /api/host/me` and a successful `POST /api/host/pair`. */
export interface HostMe {
  host: boolean;
}
