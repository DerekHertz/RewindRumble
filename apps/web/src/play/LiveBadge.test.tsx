import { readFileSync } from "node:fs";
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

  it("marks the pill whenever ?net=1 is on, even before the first pong", () => {
    expect(renderToStaticMarkup(<LiveBadge status="live" rtt={null} search="?net=1" />)).toContain("is-net");
    expect(renderToStaticMarkup(<LiveBadge status="live" rtt={rtt} search="" />)).not.toContain("is-net");
  });
});

/** #132 round 1: the pill never makes the header taller, and `?net=1` keeps it on screen in Mission Control. */
describe("LiveBadge layout (#132 round 1)", () => {
  const sheet = (rel: string) =>
    readFileSync(new URL(rel, import.meta.url), "utf8")
      .replace(/\r\n/g, "\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (css: string, selector: string) =>
    new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()>:]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";

  it("is one tight line box in Full and Simple, two tight lines with ?net=1", () => {
    const css = sheet("./LiveBadge.css");
    expect(rule(css, ".rr-live-badge")).toMatch(/line-height: 1;/);
    const net = rule(css, ".rr-live-badge.has-net");
    expect(net).toMatch(/line-height: 1;/);
    expect(net).toMatch(/padding-block: [0-2]px;/);
  });

  it("?net=1 keeps its 2px vertical padding in Simple too: it out-ranks Simple's 6px padding (#132 round 2)", () => {
    const classes = (sel: string) => (sel.match(/\.[\w-]+/g) ?? []).length;
    const lobby = sheet("../lobby.css");
    const simpleSel = ".rr-play.is-simple .rr-live-badge";
    expect(rule(lobby, simpleSel)).toMatch(/padding: 6px/);
    const badge = sheet("./LiveBadge.css");
    // Every rule that sets the ?net=1 pill's vertical padding, with its specificity.
    const netRules = [...badge.matchAll(/(?:^|\n)([^{}\n]+) \{([^}]*)\}/g)]
      .flatMap((m) => m[1]!.split(",").map((sel) => ({ sel: sel.trim(), body: m[2]! })))
      .filter((r) => r.sel.includes(".has-net") && /padding-block: 2px;/.test(r.body));
    const simpleNet = netRules.filter((r) => r.sel.includes(".is-simple"));
    expect(simpleNet.length).toBeGreaterThan(0);
    for (const r of simpleNet) expect(classes(r.sel)).toBeGreaterThan(classes(simpleSel));
  });

  it("Mission Control hides a steady pill to make room, but not with ?net=1", () => {
    const css = sheet("../acts/save2026/save2026.css");
    expect(css).toMatch(/\.rr-play-act:has\(\.s26-play\[data-fit\]\) \.rr-live-badge:not\(\.is-off\):not\(\.is-net\) \{\s*display: none;/);
    expect(css).not.toMatch(/\.rr-live-badge:not\(\.is-off\)[,\s]*\{/);
  });
});
