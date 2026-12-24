import { useEffect, useState } from "react";
import { resolveDemoFlag } from "../../api/ApiProvider";
import { usePrefersReducedMotion } from "../../acts/finale/reducedMotion";

export function LobbyLore() {
  const [lore, setLore] = useState<string[]>([]);
  useEffect(() => {
    if (resolveDemoFlag(window.location.search, window.sessionStorage)) return;
    const controller = new AbortController();
    void fetch("/api/room/lore", { cache: "no-store", signal: controller.signal })
      .then((r) => r.ok ? r.json() : [])
      .then((items: unknown) => {
        if (!controller.signal.aborted && Array.isArray(items)) setLore(items.filter((x) => typeof x === "string"));
      })
      .catch(() => { /* The guest listener has no vault. */ });
    return () => controller.abort();
  }, []);
  const reduced = usePrefersReducedMotion();
  return <LoreVault lore={lore} reduced={reduced} />;
}

export function LoreVault({ lore, reduced }: { lore: string[]; reduced: boolean }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (reduced || lore.length < 2) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % lore.length), 8000);
    return () => clearInterval(timer);
  }, [lore.length, reduced]);
  if (!lore.length) return null;
  return (
    <aside className="rr-lore rr-tv-card" aria-label="2026 Lore Vault">
      <strong>2026 Lore Vault</strong>
      <div>{(reduced ? lore : [lore[index % lore.length]]).map((line, i) => <span key={i}>{line}</span>)}</div>
    </aside>
  );
}
