/**
 * DER-84: pairing one phone as the host remote. The laptop's `/gm` starts a single-use code (loopback only)
 * and shows it as text plus a QR of `<wifi-url>/play#pair=<code>`; the phone redeems it on the home Wi-Fi and
 * gets an HttpOnly cookie the page never sees. A room join code is never a host credential.
 */
import type { HostClientMessage, HostCommandType, HostMe, HostPairRequest, HostPairStart, HostPairStatus, ShowGmClientMessage } from "@rewind-rumble/protocol";
import { createFetchTransport, type Transport } from "../api/client";

export const HOST_PAIR_PATHS = {
  admin: "/api/gm/host-pair",
  redeem: "/api/host/pair",
  me: "/api/host/me",
} as const;

/** The fairness rule, as the host bar and `/gm` state it. */
export const HOST_FAIRNESS_NOTE =
  "Host eyes only: this phone shows the Feud answers and the Jeopardy response so you can judge. Keep it face down while you play; nothing else from the laptop's answer key reaches it.";

/** Exactly the commands `/ws/host` accepts (mirrors `host::HostCommand` and `host::HostRoomMessage` on the server). */
export const HOST_COMMANDS: ReadonlySet<HostCommandType> = new Set<HostCommandType>([
  "show-start",
  "show-next",
  "show-reveal",
  "show-skip",
  "show-unfreeze",
  "show-force-launch",
  "show-timer-pause",
  "show-timer-extend",
  "show-jump-round",
  "show-feud-reveal",
  "show-feud-strike",
  "show-feud-set-control",
  "show-feud-reopen-buzz",
  "show-feud-reveal-all",
  "show-feud-swap-rep",
  "show-jeopardy-pick",
  "show-jeopardy-judge",
  "show-jeopardy-skip",
  "show-jeopardy-back",
  "show-bingo-action",
  "show-jump-act",
  "show-set-auto-advance",
  "set-qr-snapped",
  "play-sfx",
  "kick-player",
  "add-guest",
  "rotate-join-code",
  "set-paused",
]);

/**
 * Whether `/ws/host` accepts this GM show command as the laptop sends it (choosing a Goal Bingo member stays on
 * `/gm`). DER-180: the act jump and auto-advance switch are host commands only in their versioned host form
 * (`HostActMessage`), so the laptop's unversioned ones are not.
 */
export function isHostCommand(msg: ShowGmClientMessage): msg is Extract<HostClientMessage, ShowGmClientMessage> {
  if (msg.type === "show-bingo-action" && msg.action === "select_member") return false;
  if (msg.type === "show-jump-act" || msg.type === "show-set-auto-advance") return false;
  return HOST_COMMANDS.has(msg.type as HostCommandType);
}

/** What `/play`'s hash asks for: `#pair=CODE` (scanned from `/gm`), `#pair` (type it in), or nothing. */
export type PairHash = { code: string } | { manual: true } | null;

export function parsePairHash(hash: string): PairHash {
  const h = hash.replace(/^#/, "");
  if (h === "pair" || h === "pair=") return { manual: true };
  const m = /^pair=([A-Za-z0-9-]{1,32})$/.exec(h);
  return m ? { code: m[1] } : null;
}

/** A label `/gm` shows for the paired phone ("iPhone", "Android phone", …). */
export function phoneLabel(userAgent: string): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return "Android phone";
  return "Host phone";
}

/** `/gm` (laptop only). */
export interface HostPairAdminApi {
  status(signal?: AbortSignal): Promise<HostPairStatus>;
  start(): Promise<HostPairStart>;
  revoke(): Promise<HostPairStatus>;
}

export function createHostPairAdminApi(transport: Transport = createFetchTransport()): HostPairAdminApi {
  return {
    status: (signal) => transport<HostPairStatus>({ method: "GET", path: HOST_PAIR_PATHS.admin, signal }),
    start: () => transport<HostPairStart>({ method: "POST", path: HOST_PAIR_PATHS.admin }),
    revoke: () => transport<HostPairStatus>({ method: "DELETE", path: HOST_PAIR_PATHS.admin }),
  };
}

/** `/play` (the phone, on the Wi-Fi). */
export interface HostPhoneApi {
  me(signal?: AbortSignal): Promise<HostMe>;
  pair(req: HostPairRequest): Promise<HostMe>;
}

export function createHostPhoneApi(transport: Transport = createFetchTransport()): HostPhoneApi {
  return {
    me: (signal) => transport<HostMe>({ method: "GET", path: HOST_PAIR_PATHS.me, signal }),
    pair: (req) => transport<HostMe>({ method: "POST", path: HOST_PAIR_PATHS.redeem, json: req }),
  };
}
