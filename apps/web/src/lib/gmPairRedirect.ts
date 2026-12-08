/**
 * DER-86 (PR #165 round 1): a device that is not (or no longer) paired for the Game Master goes to the
 * pairing page instead of sitting on a broken GM screen. The server answers an unpaired device's `/gm`
 * document request with that page, so a full navigation to `/gm` is all it takes. The laptop never gets
 * here: its GM API calls and `/gm` page never answer `gm_device_unpaired`.
 */

/** The `code` every GM API answers an unpaired Wi-Fi device with (403). */
export const GM_UNPAIRED_CODE = "gm_device_unpaired";
/** The page the server answers with its "Pair this device" form for an unpaired device. */
export const GM_PAIR_PAGE = "/gm";

/** A GM API refusal that means "pair this device first". */
export function isGmUnpaired(status: number, code: string | undefined): boolean {
  return status === 403 && code === GM_UNPAIRED_CODE;
}

interface Nav {
  assign(url: string): void;
}

let leaving = false;

/** Full navigation (not a router push) to the server's pair page, once per page load. */
export function goToGmPairPage(nav: Nav | undefined = typeof window === "undefined" ? undefined : window.location): boolean {
  if (leaving || !nav) return false;
  leaving = true;
  nav.assign(GM_PAIR_PAGE);
  return true;
}

/** Tests only: forget an earlier navigation. */
export function resetGmPairRedirectForTests(): void {
  leaving = false;
}

/**
 * Whether the server would let this browser into the GM right now: `false` only for the
 * `gm_device_unpaired` refusal (a network error or any other answer is not a reason to leave).
 */
export async function gmAccessRefused(fetchImpl: typeof fetch = globalThis.fetch): Promise<boolean> {
  try {
    const res = await fetchImpl("/api/gm/room-code", { headers: { Accept: "application/json" }, credentials: "same-origin" });
    if (res.status !== 403) return false;
    const body = (await res.json().catch(() => ({}))) as { code?: string };
    return isGmUnpaired(res.status, body.code);
  } catch {
    return false;
  }
}
