import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { GmStudioOverview } from "@rewind-rumble/protocol";
import type { ApiClient } from "../../api/client";
import { activeSubmitBase } from "../../lib/invite";
import { InviteBaseBadge, RosterPanel } from "./RosterPanel";

const api = { kind: "live", gm: { memberSelfieUrl: () => null } } as unknown as ApiClient;

const overview = (o: Partial<GmStudioOverview>): GmStudioOverview =>
  ({
    eventTitle: "Fam 2026",
    year: 2026,
    blindBoxMode: false,
    lanSubmitBaseUrl: "http://127.0.0.1:3002",
    tunnelSubmitBaseUrl: null,
    liveQuickTunnelUrl: null,
    members: [{ id: "grandma-rose", name: "Grandma Rose", avatar: { bodyColor: "sunbeam", hat: "crown", selfieUrl: null } }],
    invites: [{ memberId: "grandma-rose", token: "tok123", revoked: false, submissionCount: 0, lastSubmittedAt: null }],
    media: [],
    prompts: [],
    chatStats: null,
    surveyQuestions: [],
    surveyAnswers: [],
    ...o,
  }) as unknown as GmStudioOverview;

const panel = (ov: GmStudioOverview, live?: string | null) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <RosterPanel api={api} overview={ov} setOverview={() => {}} refresh={async () => {}} liveQuickTunnelUrl={live} />
    </MemoryRouter>,
  );

const badge = (o: Partial<GmStudioOverview>) => renderToStaticMarkup(<InviteBaseBadge base={activeSubmitBase(overview(o))} />);

describe("RosterPanel invite links (DER-71)", () => {
  it("1. a permanent tunnel is labelled as such", () => {
    const html = badge({ tunnelSubmitBaseUrl: "https://rumble.example.com", liveQuickTunnelUrl: "https://brave.trycloudflare.com" });
    expect(html).toContain("🔒 Permanent HTTPS tunnel");
    expect(html).toContain("https://rumble.example.com");
  });

  it("2. a live Quick Tunnel says it is temporary and restarts make new links", () => {
    const html = badge({ liveQuickTunnelUrl: "https://brave.trycloudflare.com" });
    expect(html).toContain("🌐 Temporary Quick Tunnel");
    expect(html).toContain("restarting creates new links");
  });

  it("3. a hand-saved Quick Tunnel asks to be updated after a cloudflared restart", () => {
    const html = badge({ tunnelSubmitBaseUrl: "https://old.trycloudflare.com" });
    expect(html).toContain("🌐 Temporary Quick Tunnel");
    expect(html).toContain("update if you restart cloudflared");
  });

  it("4. a loopback LAN base warns it only works on this PC; a Wi-Fi one does not", () => {
    const loop = badge({});
    expect(loop).toContain("⚠️ This PC only — start Quick Tunnel or enter a tunnel URL so phones can open it");
    expect(loop).not.toContain("Links use:");
    const wifi = badge({ lanSubmitBaseUrl: "http://192.168.1.20:3002" });
    expect(wifi).toContain("🏠 Home Wi-Fi only");
    expect(wifi).not.toContain("This PC only");
  });

  it("flips every invite link to the polled live Quick Tunnel with no reload", () => {
    const ov = overview({});
    const before = panel(ov, null);
    expect(before).toContain("http://127.0.0.1:3002/submit?invite=tok123");
    expect(before).toContain("This PC only");
    const after = panel(ov, "https://family-party.trycloudflare.com");
    expect(after).toContain("https://family-party.trycloudflare.com/submit?invite=tok123");
    expect(after).not.toContain("127.0.0.1:3002/submit");
    expect(after).toContain("Leave blank to automatically use your live Quick Tunnel link");
  });

  it("uses the overview's live URL until the poll answers, and the poll once it does", () => {
    const ov = overview({ liveQuickTunnelUrl: "https://first.trycloudflare.com" });
    expect(panel(ov, undefined)).toContain("https://first.trycloudflare.com/submit?invite=tok123");
    // The poll says the tunnel went down: back to the (warned) local link, not a dead URL.
    expect(panel(ov, null)).toContain("http://127.0.0.1:3002/submit?invite=tok123");
  });
});
