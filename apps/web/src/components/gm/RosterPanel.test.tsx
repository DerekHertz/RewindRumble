import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { GmStudioOverview } from "@rewind-rumble/protocol";
import type { ApiClient } from "../../api/client";
import { activeSubmitBase } from "../../lib/invite";
import { rosterLiveQuickTunnelUrl } from "../../pages/GmStudio";
import { InviteBaseBadge, RosterPanel, saveTunnelSetting, tunnelSaveToast } from "./RosterPanel";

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

it("pairs a distinct TV nickname with the roster name only once", () => {
  const ov = overview({});
  ov.members[0].nickname = "Rosie";
  expect(panel(ov)).toContain("Grandma Rose</strong>");
  expect(panel(ov)).toContain("(Rosie)");
  ov.members[0].nickname = "Grandma Rose";
  expect(panel(ov)).not.toContain("(Grandma Rose)");
});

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

describe("tunnel save toast (DER-71)", () => {
  const live = "https://brave.trycloudflare.com";
  it("is honest when a live Quick Tunnel keeps beating a hand-saved trycloudflare.com URL", () => {
    expect(tunnelSaveToast("old-otter.trycloudflare.com", live)).toBe("Saved — invite links will keep using your live Quick Tunnel while it's running.");
    expect(activeSubmitBase(overview({ tunnelSubmitBaseUrl: "https://old-otter.trycloudflare.com", liveQuickTunnelUrl: live })).url).toBe(live);
  });
  it("says links now use the saved URL when it actually wins", () => {
    expect(tunnelSaveToast("https://old-otter.trycloudflare.com", null)).toBe("Tunnel URL saved — invite links now use it.");
    expect(tunnelSaveToast("https://old-otter.trycloudflare.com", undefined)).toBe("Tunnel URL saved — invite links now use it.");
    expect(tunnelSaveToast("https://rumble.example.com", live)).toBe("Tunnel URL saved — invite links now use it.");
  });
  it("reads the live tunnel after the save resolves, so one that came up mid-save is reported", async () => {
    let live: string | null = null;
    const saveApi = {
      gm: {
        updateSettings: async () => {
          live = "https://brave.trycloudflare.com"; // the poll sees the tunnel go live while the save is in flight
          return overview({ tunnelSubmitBaseUrl: "https://old-otter.trycloudflare.com" });
        },
      },
    } as unknown as ApiClient;
    const order: string[] = [];
    const toast = await saveTunnelSetting({
      api: saveApi,
      typed: "old-otter.trycloudflare.com",
      setOverview: () => order.push("setOverview"),
      refresh: async () => void order.push("refresh"),
      latestLive: () => live,
    });
    expect(order).toEqual(["setOverview", "refresh"]);
    expect(toast).toBe("Saved — invite links will keep using your live Quick Tunnel while it's running.");
  });
  it("falls back to the saved overview's live tunnel when the poll has no answer", async () => {
    const saveApi = {
      gm: { updateSettings: async () => overview({ liveQuickTunnelUrl: "https://brave.trycloudflare.com" }) },
    } as unknown as ApiClient;
    const toast = await saveTunnelSetting({
      api: saveApi,
      typed: "old-otter.trycloudflare.com",
      setOverview: () => {},
      refresh: async () => {},
      latestLive: () => undefined,
    });
    expect(toast).toBe("Saved — invite links will keep using your live Quick Tunnel while it's running.");
  });
  it("trusts a poll that reports the tunnel went down over the saved overview", async () => {
    let polled: string | null | undefined = "https://brave.trycloudflare.com";
    const saveApi = {
      gm: { updateSettings: async () => overview({ liveQuickTunnelUrl: "https://brave.trycloudflare.com" }) },
    } as unknown as ApiClient;
    const toast = await saveTunnelSetting({
      api: saveApi,
      typed: "old-otter.trycloudflare.com",
      setOverview: () => {},
      refresh: async () => {
        polled = null;
      },
      latestLive: () => polled,
    });
    expect(toast).toBe("Tunnel URL saved — invite links now use it.");
  });
  it("uses the refreshed overview's live tunnel when there is no poller", async () => {
    const saveApi = { gm: { updateSettings: async () => overview({ liveQuickTunnelUrl: null }) } } as unknown as ApiClient;
    const toast = await saveTunnelSetting({
      api: saveApi,
      typed: "old-otter.trycloudflare.com",
      setOverview: () => {},
      refresh: async () => overview({ liveQuickTunnelUrl: "https://brave.trycloudflare.com" }),
      latestLive: () => undefined,
    });
    expect(toast).toBe("Saved — invite links will keep using your live Quick Tunnel while it's running.");
  });
  it("says cleared for a blank field", () => {
    expect(tunnelSaveToast("   ", live)).toBe("Tunnel URL cleared — invite links use your live Quick Tunnel when it's running.");
  });
});

describe("Demo Mode is isolated from the live Quick Tunnel (DER-71)", () => {
  const info = {
    code: "ABCD",
    joinUrl: "https://brave.trycloudflare.com/play?code=ABCD",
    publicBaseUrl: "https://brave.trycloudflare.com",
    guestPlayPath: "/play",
    roomVersion: 0,
    tunnel: { state: "public", publicUrl: "https://brave.trycloudflare.com", detail: null, launches: 1 },
  } as const;
  it("demo ignores the live tunnel URL; live mode uses it", () => {
    expect(rosterLiveQuickTunnelUrl("demo", info)).toBeNull();
    expect(rosterLiveQuickTunnelUrl("demo", null)).toBeNull();
    expect(rosterLiveQuickTunnelUrl("live", info)).toBe("https://brave.trycloudflare.com");
    expect(rosterLiveQuickTunnelUrl("live", null)).toBeUndefined();
  });
  it("demo invite links never embed a live tunnel URL", () => {
    const html = panel(overview({}), rosterLiveQuickTunnelUrl("demo", info));
    expect(html).not.toContain("trycloudflare.com/submit");
    expect(html).toContain("http://127.0.0.1:3002/submit?invite=tok123");
  });
});
