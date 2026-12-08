/**
 * DER-86 GM live remote: pair another device on the home Wi-Fi as a Game Master remote. Laptop only
 * (`/api/gm/gm-devices` answers a loopback peer and nothing else): "Pair another GM device" shows a single-use code
 * (2 minutes) and its QR; the panel lists paired devices with Revoke. The code is never shown on the TV. On a paired
 * device the panel only says pairing lives on the laptop.
 */
import { useCallback, useEffect, useState } from "react";
import type { GmDevicePairStart, GmDeviceStatus } from "@rewind-rumble/protocol";
import { ArcadeButton } from "@rewind-rumble/design-system";
import { ApiError, friendlyError } from "../../api/client";
import { createGmDeviceAdminApi, GM_DEVICE_NOTE, type GmDeviceAdminApi } from "../../lib/gmDevicePair";
import { MiniQr } from "../lobby/MiniQr";

const POLL_MS = 4000;

export interface GmDevicePairViewProps {
  status: GmDeviceStatus | null;
  code: GmDevicePairStart | null;
  /** This page is not the laptop (the pairing controls answered 403). */
  laptopOnly?: boolean;
  busy?: boolean;
  error?: string | null;
  onStart: () => void;
  onCancel: () => void;
  onRevoke: (id: number) => void;
}

function pairedWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function GmDevicePairView({ status, code, laptopOnly = false, busy = false, error = null, onStart, onCancel, onRevoke }: GmDevicePairViewProps) {
  if (laptopOnly) {
    return (
      <section className="rr-gm-panel" aria-label="GM devices" data-testid="gm-devices">
        <h2 className="rr-h3">GM Devices</h2>
        <p className="rr-hint" data-testid="gm-devices-laptop-only">
          This device is paired as a Game Master remote. Pairing and revoking GM devices happen on the laptop running the game.
        </p>
      </section>
    );
  }
  const devices = status?.devices ?? [];
  const full = status ? devices.length >= status.maxDevices : false;
  const showCode = code && status?.pendingMs !== undefined;
  return (
    <section className="rr-gm-panel" aria-label="GM devices" data-testid="gm-devices">
      <h2 className="rr-h3">GM Devices</h2>
      <p className="rr-hint">Run /gm from a second screen on the home Wi-Fi. Other devices on the Wi-Fi can't open /gm until you pair them here.</p>
      {devices.length ? (
        <ul className="rr-gm-device-list" data-testid="gm-devices-list">
          {devices.map((d) => (
            <li key={d.id} data-testid="gm-device-row">
              <span>
                <strong>{d.label}</strong> ({d.address}) since {pairedWhen(d.pairedAt)} · {d.online > 0 ? "🟢 online" : "⚪ offline"}
              </span>
              <ArcadeButton size="sm" variant="coral" disabled={busy} data-testid="gm-device-revoke" onClick={() => onRevoke(d.id)}>
                ✕ REVOKE
              </ArcadeButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rr-hint" data-testid="gm-devices-none">
          Only this laptop runs the GM.
        </p>
      )}
      {showCode ? (
        <div className="rr-gm-host-code" data-testid="gm-device-code-box">
          <MiniQr text={code.pairUrl} size={148} label="Scan with the device's camera to pair it as a Game Master remote" testId="gm-device-qr" />
          <div>
            <p className="rr-gm-join-code">
              <strong data-testid="gm-device-code-value">{code.code}</strong>
            </p>
            <p className="rr-hint">
              Scan on the device, or open <code>/gm</code> on the Wi-Fi address and type the code. Works once, for 2 minutes.
            </p>
          </div>
        </div>
      ) : null}
      <div className="rr-gm-pace-row">
        <ArcadeButton size="md" variant="sky" disabled={busy || full} data-testid="gm-device-pair-start" onClick={onStart}>
          🖥️ PAIR ANOTHER GM DEVICE
        </ArcadeButton>
        {showCode ? (
          <ArcadeButton size="md" variant="coral" disabled={busy} data-testid="gm-device-cancel" onClick={onCancel}>
            ✕ CANCEL CODE
          </ArcadeButton>
        ) : null}
      </div>
      {full ? <p className="rr-hint">{status?.maxDevices} devices are paired. Revoke one to pair another.</p> : null}
      <p className="rr-hint" data-testid="gm-devices-note">
        {GM_DEVICE_NOTE}
      </p>
      {error ? (
        <p className="rr-hint" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function GmDevicePairPanel({ api: given }: { api?: GmDeviceAdminApi }) {
  const [api] = useState(() => given ?? createGmDeviceAdminApi());
  const [status, setStatus] = useState<GmDeviceStatus | null>(null);
  const [code, setCode] = useState<GmDevicePairStart | null>(null);
  const [laptopOnly, setLaptopOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
    let t: ReturnType<typeof setInterval> | undefined;
    const load = () =>
      api.status(ctl.signal).then(
        (s) => {
          if (!live) return;
          setStatus(s);
          setError(null);
          // A redeemed or expired code leaves the screen.
          if (s.pendingMs === undefined) setCode(null);
        },
        (e: unknown) => {
          if (!live) return;
          if (e instanceof ApiError && e.status === 403) {
            setLaptopOnly(true);
            if (t) clearInterval(t);
            return;
          }
          setError(friendlyError(e));
        },
      );
    void load();
    t = setInterval(load, POLL_MS);
    return () => {
      live = false;
      if (t) clearInterval(t);
      ctl.abort();
    };
  }, [api]);

  const act = useCallback(
    <T,>(p: () => Promise<T>, done: (v: T) => void) => {
      setBusy(true);
      p().then(
        (v) => {
          done(v);
          setError(null);
          setBusy(false);
        },
        (e: unknown) => {
          setError(friendlyError(e));
          setBusy(false);
        },
      );
    },
    [],
  );

  const onStart = useCallback(
    () =>
      act(api.start, (c) => {
        setCode(c);
        setStatus((s) => (s ? { ...s, pendingMs: c.expiresInMs } : s));
      }),
    [act, api],
  );
  const onCancel = useCallback(
    () =>
      act(api.cancel, (s) => {
        setStatus(s);
        setCode(null);
      }),
    [act, api],
  );
  const onRevoke = useCallback((id: number) => act(() => api.revoke(id), setStatus), [act, api]);

  return <GmDevicePairView status={status} code={code} laptopOnly={laptopOnly} busy={busy} error={error} onStart={onStart} onCancel={onCancel} onRevoke={onRevoke} />;
}
