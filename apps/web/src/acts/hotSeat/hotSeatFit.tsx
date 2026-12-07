/**
 * #111 fit harness (never imported by the app): renders one `FIT_CASES` reveal exactly as `/tv` lays it out (the
 * real `.rr-tv` shell, the act stage zone, the same global CSS and fonts), so the verify skill's `rr-verify fit`
 * can measure the TV panel from real DOM rects at 1280×720 and 1920×1080. Served by a throwaway Vite dev server
 * (`?case=<id>`); `window.__rrFit` carries the case's expectations for the checker.
 */
import { createRoot } from "react-dom/client";
import "@rewind-rumble/design-system/tokens.css";
import "../../styles.css";
import "../../lobby.css";
import "../acts.css";
import { HotSeatTvStage } from "./HotSeatTvStage";
import { FIT_CASES } from "./hotSeat.fixtures";

declare global {
  interface Window {
    __rrFit?: { id: string; what: string; writers: Record<string, string>; anonymous: string[]; longNames: string[]; advance: boolean; scores: boolean } | { error: string };
  }
}

const id = new URLSearchParams(location.search).get("case");
const fit = FIT_CASES.find((c) => c.id === id);
const root = document.getElementById("root")!;
if (!fit) {
  window.__rrFit = { error: `unknown case ${JSON.stringify(id)}; one of ${FIT_CASES.map((c) => c.id).join(", ")}` };
} else {
  window.__rrFit = { id: fit.id, what: fit.what, writers: fit.writers, anonymous: fit.anonymous, longNames: fit.longNames ?? [], advance: !!fit.show.advanceTimer, scores: fit.scores !== false };
  createRoot(root).render(
    <div className="rr-tv is-act">
      <div className="rr-tv-act-zone" data-testid="tv-act-stage">
        <HotSeatTvStage show={fit.show} snapshot={fit.snapshot} membersById={{}} reactions={[]} />
      </div>
    </div>,
  );
}
