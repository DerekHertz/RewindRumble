/**
 * #133 GM Studio "public link" pill: exactly one of four states for the public join link.
 * - `🌐 Public (temporary)`: self-probed `trycloudflare.com` link live; the TV QR uses it.
 * - `🌐 Public (fixed link)`: no quick tunnel, but `RR_PUBLIC_BASE_URL` is set; the TV QR uses that link.
 * - `🏠 Wi-Fi only`: no public link at all; the TV QR is the home-network link.
 * - `⚠️ Public link down, reconnecting`: enabled but starting, unready, probing or restarting; the TV QR
 *   is back on the home-network link until the tunnel is probed again.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomCodeInfo, TunnelStatus } from "@rewind-rumble/protocol";
import { ToyBadge } from "@rewind-rumble/design-system";
import type { RoomCodeApi } from "./JoinCodePanel";
import { createRoomCodePoller, type RoomCodePoller } from "./roomCodePoller";

export const PUBLIC_LINK_LABELS = {
  public: "🌐 Public (temporary)",
  fixed: "🌐 Public (fixed link)",
  off: "🏠 Wi-Fi only",
  connecting: "⚠️ Public link down, reconnecting",
} as const;

/** How often GM screens re-read the tunnel state (it can flip mid-game). */
export const PUBLIC_LINK_POLL_MS = 3000;

export type PublicLinkKind = keyof typeof PUBLIC_LINK_LABELS;

/** A missing or unknown status is Wi-Fi only; `public` and `fixed` need their URL too. */
export function publicLinkKind(tunnel: TunnelStatus | null | undefined): PublicLinkKind {
  if (!tunnel) return "off";
  if (tunnel.state === "public") return tunnel.publicUrl ? "public" : "connecting";
  if (tunnel.state === "fixed") return tunnel.publicUrl ? "fixed" : "off";
  if (tunnel.state === "connecting") return "connecting";
  return "off";
}

/** DER-71: the supervised Quick Tunnel's URL while it is live (`public`), else null. */
export function liveQuickTunnelUrl(tunnel: TunnelStatus | null | undefined): string | null {
  return publicLinkKind(tunnel) === "public" ? (tunnel?.publicUrl ?? null) : null;
}

const VARIANT = { public: "mint", fixed: "mint", off: "neutral", connecting: "sunbeam" } as const;

export function PublicLinkPill({ tunnel }: { tunnel: TunnelStatus | null | undefined }) {
  const kind = publicLinkKind(tunnel);
  const title = kind === "connecting" && tunnel?.detail ? tunnel.detail : undefined;
  return (
    <ToyBadge variant={VARIANT[kind]} data-testid="gm-public-link-pill" data-state={kind} title={title} role="status">
      {PUBLIC_LINK_LABELS[kind]}
    </ToyBadge>
  );
}

/**
 * Polls `GET /api/gm/room-code` (GM only) so join URL + tunnel state stay live. `setInfo` (a rotation's
 * answer) retires every poll in flight, so a late poll can never bring back the old join code.
 */
export function useRoomCodeInfo(api: RoomCodeApi, everyMs = PUBLIC_LINK_POLL_MS, enabled = true) {
  const [info, setInfoState] = useState<RoomCodeInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  const poller = useRef<RoomCodePoller | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const p = createRoomCodePoller(api, {
      onInfo: (next) => {
        setInfoState(next);
        setError(null);
      },
      onError: setError,
    });
    poller.current = p;
    p.load();
    const timer = window.setInterval(() => p.load(), everyMs);
    return () => {
      window.clearInterval(timer);
      p.stop();
      if (poller.current === p) poller.current = null;
    };
  }, [api, everyMs, enabled]);
  const setInfo = useCallback((next: RoomCodeInfo) => {
    if (poller.current) poller.current.set(next);
    else setInfoState(next);
  }, []);
  return { info, setInfo, error };
}
