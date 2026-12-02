import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArcadeButton, ToyCard } from "@rewind-rumble/design-system";
import { createLiveApiClient, type ApiClient } from "./client";
import { getDemoClient } from "../demo/demoStore";

const DEMO_KEY = "rr-demo-mode";

function safeSession(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** `?demo=1` turns Demo Mode on for this tab, `?demo=0` turns it off; otherwise remembered per tab. */
export function resolveDemoFlag(search: string, storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null): boolean {
  const q = new URLSearchParams(search).get("demo");
  if (q === "1" || q === "true") {
    storage?.setItem(DEMO_KEY, "1");
    return true;
  }
  if (q === "0" || q === "false") {
    storage?.removeItem(DEMO_KEY);
    return false;
  }
  return storage?.getItem(DEMO_KEY) === "1";
}

type BackendState =
  | { status: "checking" }
  | { status: "ready"; client: ApiClient }
  | { status: "offline" };

interface ApiContextValue {
  client: ApiClient;
  exitDemo: () => void;
}

const ApiContext = createContext<ApiContextValue | null>(null);

export function useApi(): ApiClient {
  const ctx = useContext(ApiContext);
  if (!ctx) throw new Error("useApi must be used inside <BackendGate>");
  return ctx.client;
}

async function probeHealth(client: ApiClient, timeoutMs = 3000): Promise<boolean> {
  try {
    const result = await Promise.race([
      client.health(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
    ]);
    return result?.status === "ok";
  } catch {
    return false;
  }
}

export interface BackendGateProps {
  children: ReactNode;
  /** Who sees the offline screen — changes the wording (family members vs. the GM). */
  audience: "family" | "gm";
}

/**
 * Picks the live Rust backend when reachable, otherwise offers the offline Demo Mode.
 * Wrap each page in this so `useApi()` returns the right client.
 */
export function BackendGate({ children, audience }: BackendGateProps) {
  const [state, setState] = useState<BackendState>({ status: "checking" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (resolveDemoFlag(window.location.search, safeSession())) {
      setState({ status: "ready", client: getDemoClient() });
      return;
    }
    setState({ status: "checking" });
    const live = createLiveApiClient();
    probeHealth(live).then((ok) => {
      if (!cancelled) setState(ok ? { status: "ready", client: live } : { status: "offline" });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const enterDemo = useCallback(() => {
    safeSession()?.setItem(DEMO_KEY, "1");
    setState({ status: "ready", client: getDemoClient() });
  }, []);

  const exitDemo = useCallback(() => {
    safeSession()?.removeItem(DEMO_KEY);
    const url = new URL(window.location.href);
    url.searchParams.delete("demo");
    window.history.replaceState(null, "", url.toString());
    setAttempt((n) => n + 1);
  }, []);

  const value = useMemo(
    () => (state.status === "ready" ? { client: state.client, exitDemo } : null),
    [state, exitDemo],
  );

  if (state.status === "checking") {
    return (
      <div className="rr-center-screen" aria-busy="true">
        <div className="rr-spinner" aria-hidden />
        <p className="rr-muted">Warming up the arcade…</p>
      </div>
    );
  }

  if (state.status === "offline") {
    return (
      <div className="rr-center-screen">
        <ToyCard padding="lg" style={{ maxWidth: 460, textAlign: "center" }}>
          <div style={{ fontSize: 56 }} aria-hidden>
            🔌
          </div>
          {audience === "family" ? (
            <>
              <h1 className="rr-h2">The game isn't open right now</h1>
              <p className="rr-muted">
                Don't worry — nothing is lost. Please try your link again in a little while.
              </p>
            </>
          ) : (
            <>
              <h1 className="rr-h2">Can't reach the Rewind Rumble server</h1>
              <p className="rr-muted">
                Start the Rust server (<code>cargo run -p rewind-rumble-server</code>), or explore everything with practice
                data in Demo Mode.
              </p>
            </>
          )}
          <div className="rr-stack" style={{ marginTop: 20 }}>
            <ArcadeButton variant="sky" size="lg" fullWidth onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </ArcadeButton>
            <ArcadeButton variant={audience === "gm" ? "mint" : "neutral"} size="lg" fullWidth onClick={enterDemo}>
              🧪 Use Demo Mode (practice — nothing is sent)
            </ArcadeButton>
          </div>
        </ToyCard>
      </div>
    );
  }

  return (
    <ApiContext.Provider value={value}>
      {state.client.kind === "demo" ? <DemoRibbon onExit={exitDemo} /> : null}
      {children}
    </ApiContext.Provider>
  );
}

function DemoRibbon({ onExit }: { onExit: () => void }) {
  return (
    <div className="rr-demo-ribbon" role="note">
      <span>
        🧪 <strong>Demo Mode</strong> — practice data in this browser tab only. Nothing is uploaded.
      </span>
      <button type="button" className="rr-link-button" onClick={onExit}>
        Exit demo
      </button>
    </div>
  );
}
