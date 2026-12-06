import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LiveBadge } from "./LiveBadge";

const rtt = { ms: 52.4, p50: 48, p95: 66.6, samples: 4 };

describe("LiveBadge (#132)", () => {
  it("shows 📶 NN ms while live", () => {
    const html = renderToStaticMarkup(<LiveBadge status="live" rtt={rtt} search="?room=ABCDEFGH" />);
    expect(html).toContain("📶 52 ms");
    expect(html).toContain('data-rtt="52"');
    expect(html).not.toContain("p50");
    expect(html).not.toContain("is-off");
  });

  it("adds rolling p50/p95 with ?net=1", () => {
    const html = renderToStaticMarkup(<LiveBadge status="live" rtt={rtt} search="?room=ABCDEFGH&net=1" />);
    expect(html).toContain("p50 48 · p95 67");
    expect(html).toContain("has-net");
  });

  it("never shows a stale number while reconnecting", () => {
    const html = renderToStaticMarkup(<LiveBadge status="reconnecting" rtt={rtt} search="?net=1" />);
    expect(html).toContain("○ Reconnecting");
    expect(html).toContain("is-off");
    expect(html).not.toContain("ms");
    expect(html).not.toContain("data-rtt");
  });
});
