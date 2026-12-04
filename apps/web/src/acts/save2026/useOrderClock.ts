import { useEffect, useState } from "react";
import type { CoopOrder } from "@rewind-rumble/protocol";
import { orderSeconds } from "./model";

/**
 * Whole seconds left on an order, ticking locally between server frames (the server only re-sends an order
 * when something changes). Each new `remainingMs` from the server re-bases the deadline.
 */
export function useOrderSeconds(order: Pick<CoopOrder, "remainingMs">): number {
  const [base, setBase] = useState(() => ({ ms: order.remainingMs, deadline: Date.now() + order.remainingMs }));
  if (base.ms !== order.remainingMs) setBase({ ms: order.remainingMs, deadline: Date.now() + order.remainingMs });
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, []);
  return orderSeconds({ remainingMs: base.deadline - Date.now() });
}

/**
 * The local-clock time an order runs out (`null`: no order). Re-based only when a frame carries a new
 * `remainingMs` (or a new order), never by a re-render, so a deadline does not creep later on every render.
 */
export function useOrderDeadline(id: string | undefined, remainingMs: number | undefined): number | null {
  const want = id === undefined || remainingMs === undefined ? null : { id, ms: remainingMs };
  const [base, setBase] = useState(() => (want ? { ...want, at: Date.now() + want.ms } : null));
  if (!want) {
    if (base) setBase(null);
    return null;
  }
  if (base?.id === want.id && base.ms === want.ms) return base.at;
  const next = { ...want, at: Date.now() + want.ms };
  setBase(next);
  return next.at;
}
