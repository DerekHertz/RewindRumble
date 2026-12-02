import { useMemo } from "react";
import { QR_QUIET_ZONE, qrMatrix, qrSvgPath } from "../../lib/lobbyMath";

/** Crisp vector QR for `text` (quiet zone included). Used for the TV corner code and the 2D fallback. */
export function MiniQr({ text, size = 132, label, testId }: { text: string; size?: number; label: string; testId?: string }) {
  const { path, n } = useMemo(() => {
    const m = qrMatrix(text);
    return { path: qrSvgPath(m), n: m.size + QR_QUIET_ZONE * 2 };
  }, [text]);
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${n} ${n}`}
      role="img"
      aria-label={label}
      data-testid={testId}
      shapeRendering="crispEdges"
      style={{ display: "block", borderRadius: 10 }}
    >
      <rect width={n} height={n} fill="#FFFFFF" />
      <path d={path} fill="#1F1D36" />
    </svg>
  );
}
