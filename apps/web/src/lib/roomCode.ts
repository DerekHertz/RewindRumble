/**
 * #131 guest play: a phone that scanned the TV's QR through the public link (the guest listener) opens
 * `/play?room=<join code>`. The code must ride on `/api/room/info` and `/ws/room`; on the home Wi-Fi
 * (the GM listener) there is no code and nothing changes. The code is never stored or logged here.
 */

/** 8 characters of Crockford base32 as the server issues them (it folds O/I/L itself). */
const CODE_RE = /^[0-9A-Z]{8}$/;

/** The join code in a page's query string (`location.search`), upper-cased, or `null`. */
export function roomCodeFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get("room");
  const code = raw?.trim().toUpperCase() ?? "";
  return CODE_RE.test(code) ? code : null;
}

/** The join code of the page this script runs on. */
export function currentRoomCode(): string | null {
  return typeof window === "undefined" ? null : roomCodeFromSearch(window.location.search);
}

/** `path` carrying `code` (guest room routes only; `/ws/gm` never carries one). */
export function withRoomCode(path: string, code: string | null): string {
  if (!code || path.startsWith("/ws/gm")) return path;
  return `${path}${path.includes("?") ? "&" : "?"}room=${encodeURIComponent(code)}`;
}

export type RoomRefusal =
  /** The code was rotated or is wrong: stop retrying (each retry counts against this network's attempts). */
  | { kind: "stale" }
  /** The LAN-only room reached without a code from outside the home network. */
  | { kind: "forbidden" }
  /** Too many wrong codes from this network: wait before the next try. */
  | { kind: "wait"; ms: number }
  | { kind: "retry" };

/** What a phone should do after `/api/room/info` answered `status` (with `Retry-After`). */
export function roomRefusal(status: number, retryAfter: string | null, hasCode: boolean): RoomRefusal {
  if (status === 403) return hasCode ? { kind: "stale" } : { kind: "forbidden" };
  if (status === 429) {
    const secs = Number(retryAfter);
    return { kind: "wait", ms: Number.isFinite(secs) && secs > 0 ? Math.ceil(secs) * 1000 : 60_000 };
  }
  return { kind: "retry" };
}

export const DEVICE_KEY_STORAGE = "rr-play-device";
const DEVICE_KEY_RE = /^[0-9a-f]{32}$/;
let pageKey: string | null = null;

function freshKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * This phone's device key, sent with `join-seat`: over the public link a seat someone else holds goes
 * only to the phone that claimed it (a reload or a Wi-Fi → cell switch), never to another phone.
 */
export function deviceKey(storage: Pick<Storage, "getItem" | "setItem"> | null = safeStorage()): string {
  let kept: string | null = null;
  try {
    kept = storage?.getItem(DEVICE_KEY_STORAGE) ?? null;
  } catch {
    // Private mode: fall back to this page's key below.
  }
  if (kept && DEVICE_KEY_RE.test(kept)) return (pageKey = kept);
  // No storage, a tampered value, or storage that drops writes: one key for this page's life (#137 round 1),
  // so a reconnect still proves it is the same phone.
  pageKey ??= freshKey();
  try {
    storage?.setItem(DEVICE_KEY_STORAGE, pageKey);
  } catch {
    // Not kept across reloads; still stable on this page.
  }
  return pageKey;
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Selfies are served from the GM API, which the public link never reaches (404). For a guest phone every
 * `selfieUrl` pointing there becomes `null`, so avatars fall back to initials instead of a broken image.
 */
export function withoutGmSelfies<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutGmSelfies) as T;
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = k === "selfieUrl" && typeof v === "string" && v.startsWith("/api/gm/") ? null : withoutGmSelfies(v);
  }
  return out as T;
}
