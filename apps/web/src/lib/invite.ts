import type { GmStudioOverview } from "@rewind-rumble/protocol";

type LinkBases = Pick<GmStudioOverview, "lanSubmitBaseUrl" | "tunnelSubmitBaseUrl">;

/** Normalises a user-typed base URL ("abc.trycloudflare.com/" → "https://abc.trycloudflare.com"). */
export function normalizeBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

/**
 * Which base URL invite links should use: the HTTPS tunnel when set, otherwise the LAN URL.
 * `via: "none"` means phones can't reach the server: the server found no Wi-Fi address for
 * its submit port (it leaves `lanSubmitBaseUrl` empty) and no tunnel is set.
 */
export function activeSubmitBase(bases: LinkBases): { url: string; via: "tunnel" | "lan" | "none" } {
  const tunnel = normalizeBaseUrl(bases.tunnelSubmitBaseUrl);
  if (tunnel) return { url: tunnel, via: "tunnel" };
  const lan = normalizeBaseUrl(bases.lanSubmitBaseUrl);
  return lan ? { url: lan, via: "lan" } : { url: "", via: "none" };
}

/** `<base>/submit?invite=<token>` — tolerates bases that already end in `/submit`. Empty when phones can't reach the server. */
export function buildInviteLink(bases: LinkBases, token: string): string {
  const { url, via } = activeSubmitBase(bases);
  if (via === "none") return "";
  const root = url.replace(/\/submit$/i, "");
  return `${root}/submit?invite=${encodeURIComponent(token)}`;
}

/** The friendly SMS / WhatsApp text the GM pastes to each family member. */
export function buildInviteMessage(memberName: string, link: string, year = 2026): string {
  const name = memberName.trim() || "there";
  return `Hey ${name}! Tap your personal link to drop ${year} photos & make your toy avatar for Rewind Rumble: ${link}`;
}
