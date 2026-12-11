/**
 * DER-86: pairing another device (a tablet, a second laptop, a phone nobody plays on) as a Game Master remote.
 * Only the laptop running the game starts it (`/api/gm/gm-devices` answers a loopback peer only); the device opens
 * `<wifi-url>/gm#pair=<code>` (QR) or types the code on the pairing page `/gm` shows it, and gets an HttpOnly cookie.
 */
import type { GmDevicePairStart, GmDeviceStatus } from "@rewind-rumble/protocol";
import { createFetchTransport, type Transport } from "../api/client";

export const GM_DEVICE_PATHS = {
  admin: "/api/gm/gm-devices",
  redeem: "/api/gm-device/pair",
} as const;

/** What `/gm` says before anyone pairs a device: a GM device is not a player's phone. */
export const GM_DEVICE_NOTE =
  "A GM device sees every answer key and invite and can run the whole show. Don't pair a phone someone plays on (the host phone has its own pairing above: it sees only the Feud and Jeopardy answers it judges).";

/** `/gm` on the laptop only. */
export interface GmDeviceAdminApi {
  status(signal?: AbortSignal): Promise<GmDeviceStatus>;
  start(): Promise<GmDevicePairStart>;
  cancel(): Promise<GmDeviceStatus>;
  revoke(id: number): Promise<GmDeviceStatus>;
}

export function createGmDeviceAdminApi(transport: Transport = createFetchTransport()): GmDeviceAdminApi {
  return {
    status: (signal) => transport<GmDeviceStatus>({ method: "GET", path: GM_DEVICE_PATHS.admin, signal }),
    start: () => transport<GmDevicePairStart>({ method: "POST", path: GM_DEVICE_PATHS.admin }),
    cancel: () => transport<GmDeviceStatus>({ method: "DELETE", path: GM_DEVICE_PATHS.admin }),
    revoke: (id) => transport<GmDeviceStatus>({ method: "DELETE", path: `${GM_DEVICE_PATHS.admin}/${encodeURIComponent(String(id))}` }),
  };
}
