// Side-effect-free helpers for scripts/share-submit.mjs (imported by its tests).

/** A trycloudflare.com quick-tunnel URL: it changes every restart, so it is never an invite base (#133). */
export function isQuickTunnelUrl(url) {
  return typeof url === "string" && /^https:\/\/([a-z0-9-]+\.)?trycloudflare\.com\/?$/i.test(url.trim());
}

/** An invite base as the GM server stores it (trimmed, no trailing slash), or null. */
function normalizeBase(url) {
  return typeof url === "string" && url.trim() ? url.trim().replace(/\/+$/, "") : null;
}

/**
 * `--apply` bookkeeping (#133). Shutdown only clears a base THIS run asked the GM to save, and only while the
 * GM server still holds exactly that base (round 2: compare-before-clear):
 *  - the URL is remembered BEFORE the save request goes out, so a save that committed on the server but whose
 *    response never came back (Ctrl+C, a dropped socket) is still cleared;
 *  - Ctrl+C during the save waits for it to settle first;
 *  - a different base the GM saved meanwhile (GM Studio) is left alone, as is everything when the current base
 *    can't be read.
 * `post(url | null)` resolves to the GM API's HTTP status (or throws); `getCurrent()` resolves to the base the
 * GM server holds now (or null).
 */
export function createInviteBaseApplier(post, getCurrent) {
  /** The base this run asked the GM to save (normalized), until it is known not to have been saved. */
  let pending = null;
  let inFlight = null;
  return {
    /** @returns {Promise<"saved" | "skipped-quick-tunnel" | "rejected" | "unreachable">} */
    async apply(url) {
      if (isQuickTunnelUrl(url)) return "skipped-quick-tunnel";
      pending = normalizeBase(url);
      const attempt = (async () => {
        let status;
        try {
          status = await post(url);
        } catch {
          return "unreachable"; // it may still have committed: `pending` stays
        }
        if (status !== 200) {
          pending = null; // refused: the GM's base is unchanged
          return "rejected";
        }
        return "saved";
      })();
      inFlight = attempt;
      try {
        return await attempt;
      } finally {
        if (inFlight === attempt) inFlight = null;
      }
    },
    /** @returns {Promise<"cleared" | "changed-by-gm" | "unreachable" | "nothing">} */
    async clear() {
      if (inFlight) await inFlight;
      const mine = pending;
      pending = null;
      if (!mine) return "nothing";
      let current;
      try {
        current = normalizeBase(await getCurrent());
      } catch {
        return "unreachable";
      }
      if (current !== mine) return "changed-by-gm";
      try {
        await post(null);
      } catch {
        /* reported by the caller's post() */
      }
      return "cleared";
    },
  };
}
