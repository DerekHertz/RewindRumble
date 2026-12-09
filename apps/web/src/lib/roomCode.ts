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

/** The server's longest join-code lockout: no `Retry-After` is waited out longer. */
const MAX_WAIT_MS = 15 * 60_000;
/** A `429` with no usable `Retry-After`. */
const DEFAULT_WAIT_MS = 60_000;

/**
 * RFC 7231 HTTP-dates with a 4-digit year: IMF-fixdate (`Sun, 06 Nov 1994 08:49:37 GMT`, what servers send)
 * and asctime (`Sun Nov  6 08:49:37 1994`). V8's `Date.parse` reads almost anything ("Jan 1" is 2001), so
 * only these shapes reach it (#132 round 2).
 */
const DAY = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
const MON = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const HTTP_DATE_RE = new RegExp(
  `^(?:${DAY}, \\d{2} ${MON} \\d{4} \\d{2}:\\d{2}:\\d{2} GMT|${DAY} ${MON} [ \\d]\\d \\d{2}:\\d{2}:\\d{2} \\d{4})$`,
);
/** An HTTP-date this far in the past is a broken clock or header, not a deadline. */
const STALE_DATE_MS = 86_400_000;

/** `Retry-After` (delta-seconds or an HTTP-date) as a wait in ms, clamped to 1 s .. 15 min; `null` if unusable. */
function retryAfterMs(header: string | null, nowMs: number): number | null {
  const v = header?.trim() ?? "";
  let ms: number;
  if (/^\d+$/.test(v)) ms = Number(v) * 1000;
  else {
    if (!HTTP_DATE_RE.test(v)) return null;
    // asctime carries no zone: it is GMT too.
    const at = Date.parse(v.endsWith("GMT") ? v : `${v} GMT`);
    if (!Number.isFinite(at)) return null;
    ms = at - nowMs;
    if (ms < -STALE_DATE_MS) return null;
  }
  return Math.min(MAX_WAIT_MS, Math.max(1_000, Math.ceil(ms / 1000) * 1000));
}

/** What a phone should do after `/api/room/info` answered `status` (with `Retry-After`). */
export function roomRefusal(status: number, retryAfter: string | null, hasCode: boolean, nowMs = Date.now()): RoomRefusal {
  if (status === 403) return hasCode ? { kind: "stale" } : { kind: "forbidden" };
  if (status === 429) return { kind: "wait", ms: retryAfterMs(retryAfter, nowMs) ?? DEFAULT_WAIT_MS };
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
 * Selfies are served from the GM listener (`/api/room/selfie/*` since DER-86, `/api/gm/*` before), which the
 * public link never reaches (404). For a guest phone every `selfieUrl` pointing there becomes `null`, so
 * avatars fall back to initials instead of a broken image.
 */
const GM_LISTENER_SELFIE = /^\/api\/(gm|room)\//;

export function withoutGmSelfies<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutGmSelfies) as T;
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = k === "selfieUrl" && typeof v === "string" && GM_LISTENER_SELFIE.test(v) ? null : withoutGmSelfies(v);
  }
  return out as T;
}
