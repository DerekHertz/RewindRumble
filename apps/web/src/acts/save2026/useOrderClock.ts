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
