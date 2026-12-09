/**
 * DER-86: other devices on the home Wi-Fi need a laptop-started pairing before `/gm`, `/api/gm/*` or `/ws/gm`
 * answer them (the laptop itself needs nothing). Mirrors `gm_device.rs` on the server.
 */

/** `GET /api/gm/gm-devices` (and the body of `DELETE`, `DELETE /{id}`). Laptop only. */
export interface GmDeviceStatus {
  /** Milliseconds left on the code the laptop is showing, if any. */
  pendingMs?: number;
  devices: PairedGmDevice[];
  /** How many devices may be paired at once. */
  maxDevices: number;
}

export interface PairedGmDevice {
  id: number;
  label: string;
  /** The device's Wi-Fi address when it paired. */
  address: string;
  /** RFC 3339. */
  pairedAt: string;
  /** `/ws/gm` sockets this device has open right now. */
  online: number;
}

/** `POST /api/gm/gm-devices`: a fresh single-use code (any older code stops working). */
export interface GmDevicePairStart {
  code: string;
  /** `http://<lan-ip>:3001/gm#pair=<code>` for the QR (a fragment: never sent to the server or logged). */
  pairUrl: string;
  expiresInMs: number;
}
