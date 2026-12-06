// Side-effect-free helpers for scripts/share-submit.mjs (imported by its tests).

/** A trycloudflare.com quick-tunnel URL: it changes every restart, so it is never an invite base (#133). */
export function isQuickTunnelUrl(url) {
  return typeof url === "string" && /^https:\/\/([a-z0-9-]+\.)?trycloudflare\.com\/?$/i.test(url.trim());
}

/**
 * `--apply` bookkeeping (#133 round 1): remembers whether THIS run saved an invite base, so shutdown only
 * clears what it set. A refused quick-tunnel URL or a failed save leaves the GM's existing (permanent)
 * invite base alone. `post(url | null)` resolves to the GM API's HTTP status (or throws).
 */
export function createInviteBaseApplier(post) {
  let applied = false;
  return {
    /** @returns {Promise<"saved" | "skipped-quick-tunnel" | "rejected" | "unreachable">} */
    async apply(url) {
      if (isQuickTunnelUrl(url)) return "skipped-quick-tunnel";
      let status;
      try {
        status = await post(url);
      } catch {
        return "unreachable";
      }
      if (status !== 200) return "rejected";
      applied = true;
      return "saved";
    },
    /** Clears the invite base only if this run saved it. Resolves to whether it posted the clear. */
    async clear() {
      if (!applied) return false;
      applied = false;
      try {
        await post(null);
      } catch {
        /* reported by the caller's post() */
      }
      return true;
    },
  };
}
