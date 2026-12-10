import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RoomCodeInfo, TunnelStatus } from "@rewind-rumble/protocol";
import { JoinCodeView } from "./JoinCodePanel";
import { PUBLIC_LINK_LABELS, PublicLinkPill, publicLinkKind } from "./PublicLinkPill";

const off: TunnelStatus = { state: "off", publicUrl: null, detail: null, launches: 0 };
const starting: TunnelStatus = { state: "connecting", publicUrl: null, detail: "starting the public link", launches: 1 };
const crashed: TunnelStatus = { state: "connecting", publicUrl: null, detail: "cloudflared exited (exit code: 1)", launches: 3 };
const live: TunnelStatus = { state: "public", publicUrl: "https://brave-otter.trycloudflare.com", detail: null, launches: 2 };

const pill = (t: TunnelStatus | null | undefined) => renderToStaticMarkup(<PublicLinkPill tunnel={t} />);
const allLabels = Object.values(PUBLIC_LINK_LABELS);

describe("GM public-link pill (#133)", () => {
  it("shows exactly one of the three states across off → starting → public → crashed → public", () => {
    const run: [TunnelStatus | null | undefined, string][] = [
      [undefined, "🏠 Wi-Fi only"],
      [off, "🏠 Wi-Fi only"],
      [starting, "⚠️ Public link down, reconnecting"],
      [live, "🌐 Public (temporary)"],
      [crashed, "⚠️ Public link down, reconnecting"],
      [{ ...live, publicUrl: "https://new-otter.trycloudflare.com", launches: 4 }, "🌐 Public (temporary)"],
    ];
    for (const [t, want] of run) {
      const html = pill(t);
      expect(html).toContain(want);
      expect(allLabels.filter((l) => html.includes(l))).toEqual([want]);
    }
  });

  it("a fixed RR_PUBLIC_BASE_URL (no quick tunnel) is shown as public, not Wi-Fi only", () => {
    const fixed: TunnelStatus = { state: "fixed", publicUrl: "https://rumble.example.com", detail: null, launches: 0 };
    const html = pill(fixed);
    expect(html).toContain(PUBLIC_LINK_LABELS.fixed);
    expect(html).not.toContain(PUBLIC_LINK_LABELS.off);
    expect(publicLinkKind(fixed)).toBe("fixed");
    expect(publicLinkKind({ ...fixed, publicUrl: null })).toBe("off");
  });

  it("never claims public without a published URL", () => {
    expect(publicLinkKind({ ...live, publicUrl: null })).toBe("connecting");
  });

  it("explains the outage on hover only while reconnecting", () => {
    expect(pill(crashed)).toContain('title="cloudflared exited (exit code: 1)"');
    expect(pill(live)).not.toContain("title=");
  });

  it("the join panel follows the tunnel: public URL when probed, LAN URL while it is down", () => {
    const base = { code: "7K3M9QA2", guestPlayPath: "/play?room=7K3M9QA2", roomVersion: 0 };
    const up: RoomCodeInfo = { ...base, tunnel: live, publicBaseUrl: live.publicUrl, joinUrl: `${live.publicUrl}/play?room=7K3M9QA2` };
    const down: RoomCodeInfo = { ...base, tunnel: crashed, publicBaseUrl: null, joinUrl: "http://192.168.1.10:3001/play" };
    const upHtml = renderToStaticMarkup(<JoinCodeView info={up} onRotate={() => {}} />);
    expect(upHtml).toContain("🌐 Public (temporary)");
    expect(upHtml).toContain("https://brave-otter.trycloudflare.com/play?room=7K3M9QA2");
    const downHtml = renderToStaticMarkup(<JoinCodeView info={down} onRotate={() => {}} />);
    expect(downHtml).toContain("⚠️ Public link down, reconnecting");
    expect(downHtml).toContain("http://192.168.1.10:3001/play");
    expect(downHtml).not.toContain("trycloudflare");
  });
});
