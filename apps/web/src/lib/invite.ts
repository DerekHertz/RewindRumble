import type { GmStudioOverview } from "@rewind-rumble/protocol";

/** The invite bases: the saved tunnel URL, the LAN fallback, and (DER-71) the live supervised Quick Tunnel. */
export type LinkBases = Pick<GmStudioOverview, "lanSubmitBaseUrl" | "tunnelSubmitBaseUrl"> &
  Partial<Pick<GmStudioOverview, "liveQuickTunnelUrl">>;

/** Normalises a user-typed base URL ("abc.trycloudflare.com/" → "https://abc.trycloudflare.com"). */
export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

/** A `*.trycloudflare.com` Quick Tunnel URL (#133): temporary, it changes every time cloudflared restarts. */
export function isQuickTunnelUrl(raw: string | null | undefined): boolean {
  const host = hostOf(raw);
  return host === "trycloudflare.com" || host.endsWith(".trycloudflare.com");
}

/**
 * A base only this computer can open (`127.0.0.1`, `localhost`, `[::1]`, or a wildcard bind address like
 * `0.0.0.0` / `[::]`, which no phone can dial): useless in a texted link.
 */
export function isLoopbackUrl(raw: string | null | undefined): boolean {
  // A bare `::` / `::1` (no brackets) is not a parseable URL host, so `hostOf` can't see it.
  const bare = (raw ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (bare === "::" || bare === "::1") return true;
  const host = hostOf(raw);
  return host === "localhost" || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host) || host === "[::1]" || host === "::1" || host === "0.0.0.0" || host === "[::]" || host === "::";
}

function hostOf(raw: string | null | undefined): string {
  const base = normalizeBaseUrl(raw);
  if (!base) return "";
  try {
    return new URL(base).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

/**
 * - `tunnel`: a saved permanent HTTPS tunnel (your own domain).
 * - `quick-tunnel`: a temporary `trycloudflare.com` link; `live` when it is the server's own supervised
 *   Quick Tunnel (always current), else a URL the GM saved by hand.
 * - `lan`: the home-network link; `thisPcOnly` when it is a loopback address no phone can open.
 */
export type SubmitBase =
  | { url: string; via: "tunnel" }
  | { url: string; via: "quick-tunnel"; live: boolean }
  | { url: string; via: "lan"; thisPcOnly: boolean };

/**
 * Which base URL invite links use (DER-71), in order: a saved permanent tunnel; the live supervised Quick
 * Tunnel; a hand-saved `trycloudflare.com` URL (a stale one never beats a live tunnel after a restart);
 * else the LAN URL.
 */
export function activeSubmitBase(bases: LinkBases): SubmitBase {
  const saved = normalizeBaseUrl(bases.tunnelSubmitBaseUrl);
  if (saved && !isQuickTunnelUrl(saved)) return { url: saved, via: "tunnel" };
  const live = normalizeBaseUrl(bases.liveQuickTunnelUrl);
  if (live) return { url: live, via: "quick-tunnel", live: true };
  if (saved) return { url: saved, via: "quick-tunnel", live: false };
  const lan = normalizeBaseUrl(bases.lanSubmitBaseUrl) ?? "";
  return { url: lan, via: "lan", thisPcOnly: isLoopbackUrl(lan) };
}

/** `<base>/submit?invite=<token>` — tolerates bases that already end in `/submit`. */
export function buildInviteLink(bases: LinkBases, token: string): string {
  const { url } = activeSubmitBase(bases);
  const root = url.replace(/\/submit$/i, "");
  return `${root}/submit?invite=${encodeURIComponent(token)}`;
}

/** The friendly SMS / WhatsApp text the GM pastes to each family member. */
export function buildInviteMessage(memberName: string, link: string, year = 2026): string {
  const name = memberName.trim() || "there";
  return `Hey ${name}! Tap your personal link to drop ${year} photos & make your toy avatar for Rewind Rumble: ${link}`;
}
