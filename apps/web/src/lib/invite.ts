import type { GmStudioOverview } from "@rewind-rumble/protocol";

type LinkBases = Pick<GmStudioOverview, "lanSubmitBaseUrl" | "tunnelSubmitBaseUrl">;

/** Normalises a user-typed base URL ("abc.trycloudflare.com/" → "https://abc.trycloudflare.com"). */
export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

/** A `*.trycloudflare.com` quick-tunnel URL (#133): it changes on every restart, so never an invite base. */
export function isQuickTunnelUrl(raw: string | null | undefined): boolean {
  const base = normalizeBaseUrl(raw);
  if (!base) return false;
  try {
    const host = new URL(base).hostname.toLowerCase().replace(/\.$/, "");
    return host === "trycloudflare.com" || host.endsWith(".trycloudflare.com");
  } catch {
    return false;
  }
}

/**
 * Which base URL invite links should use: a permanent HTTPS tunnel when set, otherwise the LAN URL.
 * A quick-tunnel (`trycloudflare.com`) URL is ignored (#133); permanent named-tunnel invites are #134.
 */
export function activeSubmitBase(bases: LinkBases): { url: string; via: "tunnel" | "lan" } {
  const tunnel = normalizeBaseUrl(bases.tunnelSubmitBaseUrl);
  if (tunnel && !isQuickTunnelUrl(tunnel)) return { url: tunnel, via: "tunnel" };
  return { url: normalizeBaseUrl(bases.lanSubmitBaseUrl) ?? "", via: "lan" };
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
