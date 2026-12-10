/**
 * GM live remote: the room join code that lets phones in through the public link (guest listener),
 * the URL the TV QR shows, and "New join code", which closes every phone that came in that way.
 * GM listener only (`/api/gm/room-code`, behind `gm_guard`).
 */
import { useCallback, useState } from "react";
import type { RoomCodeInfo } from "@rewind-rumble/protocol";
import { ArcadeButton } from "@rewind-rumble/design-system";
import { createFetchTransport, friendlyError, type Transport } from "../../api/client";
import { PublicLinkPill, publicLinkKind, useRoomCodeInfo } from "./PublicLinkPill";

export const ROOM_CODE_PATHS = {
  get: "/api/gm/room-code",
  rotate: "/api/gm/room-code/rotate",
} as const;

export interface RoomCodeApi {
  get(signal?: AbortSignal): Promise<RoomCodeInfo>;
  /** `expectVersion`: the `roomVersion` the tap was made against (`409 stale_version` once the room moved on). */
  rotate(expectVersion: number): Promise<RoomCodeInfo>;
}

export function createRoomCodeApi(transport: Transport = createFetchTransport()): RoomCodeApi {
  return {
    get: (signal) => transport<RoomCodeInfo>({ method: "GET", path: ROOM_CODE_PATHS.get, signal }),
    rotate: (expectVersion) => transport<RoomCodeInfo>({ method: "POST", path: ROOM_CODE_PATHS.rotate, json: { expectVersion } }),
  };
}

export const ROTATE_CONFIRM = "Make a new join code? Every phone that joined through the public link is disconnected and has to scan the TV again.";

export interface JoinCodeViewProps {
  info: RoomCodeInfo | null;
  busy?: boolean;
  error?: string | null;
  onRotate: () => void;
}

function joinHint(info: RoomCodeInfo): string {
  if (publicLinkKind(info.tunnel) === "connecting") return "Public link down, reconnecting. Until it is back, phones on the home Wi-Fi scan the TV QR:";
  return info.publicBaseUrl ? "Phones on any network scan the TV QR:" : "Home Wi-Fi only (no public link set). Phones scan the TV QR:";
}

export function JoinCodeView({ info, busy = false, error = null, onRotate }: JoinCodeViewProps) {
  return (
    <section className="rr-gm-panel" aria-label="Join code" data-testid="gm-join-code">
      <h2 className="rr-h3">Join Code</h2>
      {info ? (
        <>
          <PublicLinkPill tunnel={info.tunnel} />
          <p className="rr-gm-join-code" data-testid="gm-join-code-value">
            <strong>{info.code}</strong>
          </p>
          <p className="rr-hint">
            {joinHint(info)}{" "}
            <code data-testid="gm-join-url">{info.joinUrl}</code>
          </p>
          <ArcadeButton size="md" variant="neutral" disabled={busy} onClick={onRotate}>
            🔁 NEW JOIN CODE
          </ArcadeButton>
          <p className="rr-hint">Someone shared the link who shouldn't have? A new code closes every phone on the public link.</p>
        </>
      ) : (
        <p className="rr-hint">{error ?? "Loading the join code…"}</p>
      )}
      {info && error && (
        <p className="rr-hint" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * `roomVersion`: the live room's (GM remote's socket), fresher than the polled code's; the tap is made against
 * it, read when New Join Code is pressed (before the confirm), so a rotation the host phone made meanwhile wins.
 */
export function JoinCodePanel({ api: given, roomVersion }: { api?: RoomCodeApi; roomVersion?: number }) {
  const [api] = useState(() => given ?? createRoomCodeApi());
  // Re-read every few seconds; the quick tunnel can flip the join URL mid-game.
  const { info, setInfo, error: loadError } = useRoomCodeInfo(api);
  const [busy, setBusy] = useState(false);
  const [rotateError, setError] = useState<string | null>(null);
  const error = rotateError ?? (loadError ? friendlyError(loadError) : null);

  const onRotate = useCallback(() => {
    const expectVersion = roomVersion ?? info?.roomVersion;
    if (expectVersion === undefined || !window.confirm(ROTATE_CONFIRM)) return;
    setBusy(true);
    api.rotate(expectVersion).then(
      (next) => {
        setInfo(next);
        setError(null);
        setBusy(false);
      },
      (e: unknown) => {
        setError(friendlyError(e));
        setBusy(false);
      },
    );
  }, [api, roomVersion, info?.roomVersion]);

  return <JoinCodeView info={info} busy={busy} error={error} onRotate={onRotate} />;
}
