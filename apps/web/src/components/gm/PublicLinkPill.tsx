/**
 * #133 GM Studio "public link" pill: exactly one of three states for the supervised quick tunnel.
 * - `🌐 Public (temporary)`: self-probed `trycloudflare.com` link live; the TV QR uses it.
 * - `🏠 Wi-Fi only`: no quick tunnel (or none configured); the TV QR is the home-network link.
 * - `⚠️ Public link down, reconnecting`: enabled but starting, unready, probing or restarting; the TV QR
 *   is back on the home-network link until the tunnel is probed again.
 */
import { useEffect, useState } from "react";
import type { RoomCodeInfo, TunnelStatus } from "@rewind-rumble/protocol";
import { ToyBadge } from "@rewind-rumble/design-system";
import { createRoomCodeApi, type RoomCodeApi } from "./JoinCodePanel";

export const PUBLIC_LINK_LABELS = {
  public: "🌐 Public (temporary)",
  off: "🏠 Wi-Fi only",
  connecting: "⚠️ Public link down, reconnecting",
} as const;

/** How often GM screens re-read the tunnel state (it can flip mid-game). */
export const PUBLIC_LINK_POLL_MS = 3000;

export type PublicLinkKind = keyof typeof PUBLIC_LINK_LABELS;

/** A missing or unknown status is Wi-Fi only; `public` needs its URL too. */
export function publicLinkKind(tunnel: TunnelStatus | null | undefined): PublicLinkKind {
  if (!tunnel) return "off";
  if (tunnel.state === "public") return tunnel.publicUrl ? "public" : "connecting";
  if (tunnel.state === "connecting") return "connecting";
  return "off";
}

const VARIANT = { public: "mint", off: "neutral", connecting: "sunbeam" } as const;

export function PublicLinkPill({ tunnel }: { tunnel: TunnelStatus | null | undefined }) {
  const kind = publicLinkKind(tunnel);
  const title = kind === "connecting" && tunnel?.detail ? tunnel.detail : undefined;
  return (
    <ToyBadge variant={VARIANT[kind]} data-testid="gm-public-link-pill" data-state={kind} title={title} role="status">
      {PUBLIC_LINK_LABELS[kind]}
    </ToyBadge>
  );
}

/** Polls `GET /api/gm/room-code` (GM only) so join URL + tunnel state stay live. */
export function useRoomCodeInfo(api: RoomCodeApi, everyMs = PUBLIC_LINK_POLL_MS) {
  const [info, setInfo] = useState<RoomCodeInfo | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let ctrl = new AbortController();
    const load = () => {
      ctrl.abort();
      ctrl = new AbortController();
      const signal = ctrl.signal;
      api.get(signal).then(
        (next) => {
          setInfo(next);
          setError(null);
        },
        (e: unknown) => {
          if (!signal.aborted) setError(e);
        },
      );
    };
    load();
    const timer = window.setInterval(load, everyMs);
    return () => {
      window.clearInterval(timer);
      ctrl.abort();
    };
  }, [api, everyMs]);
  return { info, setInfo, error };
}

/** The pill on its own, for GM Studio's header. */
export function PublicLinkBadge({ api: given }: { api?: RoomCodeApi }) {
  const [api] = useState(() => given ?? createRoomCodeApi());
  const { info } = useRoomCodeInfo(api);
  return <PublicLinkPill tunnel={info?.tunnel} />;
}
