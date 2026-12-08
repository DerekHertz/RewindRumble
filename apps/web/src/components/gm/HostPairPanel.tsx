/**
 * DER-84 GM live remote: pair ONE phone as the host + player remote. Laptop only (`/api/gm/host-pair` answers
 * a loopback peer and nothing else): "Pair a phone" shows a single-use code (2 minutes) and its QR; the panel
 * shows who is paired and a Revoke button. The code is never shown on the TV.
 */
import { useCallback, useEffect, useState } from "react";
import type { HostPairStart, HostPairStatus } from "@rewind-rumble/protocol";
import { ArcadeButton } from "@rewind-rumble/design-system";
import { friendlyError } from "../../api/client";
import { createHostPairAdminApi, HOST_FAIRNESS_NOTE, type HostPairAdminApi } from "../../lib/hostPair";
import { MiniQr } from "../lobby/MiniQr";

const POLL_MS = 4000;

export interface HostPairViewProps {
  status: HostPairStatus | null;
  code: HostPairStart | null;
  busy?: boolean;
  error?: string | null;
  onStart: () => void;
  onRevoke: () => void;
}

function pairedWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function HostPairView({ status, code, busy = false, error = null, onStart, onRevoke }: HostPairViewProps) {
  const paired = status?.paired;
  const showCode = code && status?.pendingMs !== undefined;
  return (
    <section className="rr-gm-panel" aria-label="Host phone" data-testid="gm-host-pair">
      <h2 className="rr-h3">Host Phone</h2>
      <p className="rr-hint">Play and run the show from one phone. Home Wi-Fi only; a join code never makes a phone the host.</p>
      {paired ? (
        <p className="rr-hint" data-testid="gm-host-paired">
          <strong>Paired: {paired.label}</strong> ({paired.address}) since {pairedWhen(paired.pairedAt)} · {paired.online > 0 ? "🟢 online" : "⚪ offline"}
        </p>
      ) : (
        <p className="rr-hint" data-testid="gm-host-unpaired">
          No phone is paired.
        </p>
      )}
      {showCode ? (
        <div className="rr-gm-host-code" data-testid="gm-host-code">
          <MiniQr text={code.pairUrl} size={148} label="Scan with the host phone's camera to pair it" testId="gm-host-qr" />
          <div>
            <p className="rr-gm-join-code">
              <strong data-testid="gm-host-code-value">{code.code}</strong>
            </p>
            <p className="rr-hint">
              Scan on the host phone, or open <code>/play#pair</code> on the Wi-Fi address and type the code. Works once, for 2 minutes.
            </p>
          </div>
        </div>
      ) : null}
      <div className="rr-gm-pace-row">
        <ArcadeButton size="md" variant="sky" disabled={busy} data-testid="gm-host-pair-start" onClick={onStart}>
          {paired ? "📱 PAIR A DIFFERENT PHONE" : "📱 PAIR HOST PHONE"}
        </ArcadeButton>
        {paired || showCode ? (
          <ArcadeButton size="md" variant="coral" disabled={busy} data-testid="gm-host-revoke" onClick={onRevoke}>
            ✕ REVOKE
          </ArcadeButton>
        ) : null}
      </div>
      <p className="rr-hint">{HOST_FAIRNESS_NOTE}</p>
      {error ? (
        <p className="rr-hint" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function HostPairPanel({ api: given }: { api?: HostPairAdminApi }) {
  const [api] = useState(() => given ?? createHostPairAdminApi());
  const [status, setStatus] = useState<HostPairStatus | null>(null);
  const [code, setCode] = useState<HostPairStart | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const ctl = new AbortController();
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
          if (live) setError(friendlyError(e));
        },
      );
    void load();
    const t = setInterval(load, POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
      ctl.abort();
    };
  }, [api]);

  const onStart = useCallback(() => {
    setBusy(true);
    api.start().then(
      (c) => {
        setCode(c);
        setStatus((s) => ({ ...s, pendingMs: c.expiresInMs }));
        setError(null);
        setBusy(false);
      },
      (e: unknown) => {
        setError(friendlyError(e));
        setBusy(false);
      },
    );
  }, [api]);

  const onRevoke = useCallback(() => {
    setBusy(true);
    api.revoke().then(
      (s) => {
        setStatus(s);
        setCode(null);
        setError(null);
        setBusy(false);
      },
      (e: unknown) => {
        setError(friendlyError(e));
        setBusy(false);
      },
    );
  }, [api]);

  return <HostPairView status={status} code={code} busy={busy} error={error} onStart={onStart} onRevoke={onRevoke} />;
}
