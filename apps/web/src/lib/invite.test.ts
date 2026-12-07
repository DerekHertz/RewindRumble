import { describe, expect, it } from "vitest";
import { activeSubmitBase, buildInviteLink, buildInviteMessage, isLoopbackUrl, isQuickTunnelUrl, normalizeBaseUrl } from "./invite";

const lan = "http://192.168.1.20:3002";

describe("invite links", () => {
  it("uses the HTTPS tunnel URL when one is set", () => {
    const bases = { lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: "https://rumble.example.com/" };
    expect(activeSubmitBase(bases).via).toBe("tunnel");
    expect(buildInviteLink(bases, "abc_DEF-123")).toBe("https://rumble.example.com/submit?invite=abc_DEF-123");
  });

  it("recognises trycloudflare.com Quick Tunnel URLs", () => {
    for (const quick of ["https://rumble.example.trycloudflare.com/", "brave-otter.trycloudflare.com", "https://X.TryCloudflare.com./"]) {
      expect(isQuickTunnelUrl(quick)).toBe(true);
    }
    for (const named of ["https://rumble.example.com", "https://trycloudflare.com.evil.net", "https://nottrycloudflare.com", lan, null, ""]) {
      expect(isQuickTunnelUrl(named)).toBe(false);
    }
  });

  describe("priority (DER-71): permanent tunnel > live Quick Tunnel > saved Quick Tunnel > LAN", () => {
    const permanent = "https://rumble.example.com/";
    const live = "https://brave-otter.trycloudflare.com";
    const stale = "https://old-otter.trycloudflare.com/";

    it("1. a saved permanent tunnel beats a live Quick Tunnel", () => {
      const bases = { lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: permanent, liveQuickTunnelUrl: live };
      expect(activeSubmitBase(bases)).toEqual({ url: "https://rumble.example.com", via: "tunnel" });
      expect(buildInviteLink(bases, "tok")).toBe("https://rumble.example.com/submit?invite=tok");
    });

    it("2. the live supervised Quick Tunnel is used automatically, and beats a stale saved one", () => {
      for (const saved of [null, "", stale]) {
        const bases = { lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: saved, liveQuickTunnelUrl: live };
        expect(activeSubmitBase(bases)).toEqual({ url: live, via: "quick-tunnel", live: true });
        expect(buildInviteLink(bases, "tok")).toBe(`${live}/submit?invite=tok`);
      }
    });

    it("3. a hand-saved trycloudflare.com URL is used when no Quick Tunnel is live", () => {
      for (const liveUrl of [null, undefined]) {
        const bases = { lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: stale, liveQuickTunnelUrl: liveUrl };
        expect(activeSubmitBase(bases)).toEqual({ url: "https://old-otter.trycloudflare.com", via: "quick-tunnel", live: false });
        expect(buildInviteLink(bases, "tok")).toBe("https://old-otter.trycloudflare.com/submit?invite=tok");
      }
    });

    it("4. otherwise the LAN URL, flagged when it is loopback (this PC only)", () => {
      expect(activeSubmitBase({ lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: null, liveQuickTunnelUrl: null })).toEqual({ url: lan, via: "lan", thisPcOnly: false });
      for (const loop of ["http://127.0.0.1:3002", "http://localhost:3002/", "http://[::1]:3002"]) {
        const base = activeSubmitBase({ lanSubmitBaseUrl: loop, tunnelSubmitBaseUrl: null, liveQuickTunnelUrl: null });
        expect(base.via).toBe("lan");
        expect(base.via === "lan" && base.thisPcOnly).toBe(true);
        expect(isLoopbackUrl(loop)).toBe(true);
      }
      for (const wildcard of ["http://0.0.0.0:3002", "http://[::]:3002/"]) {
        const base = activeSubmitBase({ lanSubmitBaseUrl: wildcard, tunnelSubmitBaseUrl: null, liveQuickTunnelUrl: null });
        expect(base.via === "lan" && base.thisPcOnly, wildcard).toBe(true);
        expect(isLoopbackUrl(wildcard), wildcard).toBe(true);
      }
      for (const bare of ["::", "http://::", "::1", " https://::1/ "]) {
        expect(isLoopbackUrl(bare), bare).toBe(true);
        const base = activeSubmitBase({ lanSubmitBaseUrl: bare, tunnelSubmitBaseUrl: null, liveQuickTunnelUrl: null });
        expect(base.via === "lan" && base.thisPcOnly, bare).toBe(true);
      }
      for (const reachable of [lan, "http://10.0.0.5:3002", "https://rumble.example.com", "http://0.0.0.10:3002", null, ""]) {
        expect(isLoopbackUrl(reachable)).toBe(false);
      }
    });

    it("the gameday.ps1 setup (loopback LAN + Quick Tunnel) texts a link any phone can open", () => {
      const bases = { lanSubmitBaseUrl: "http://127.0.0.1:3002", tunnelSubmitBaseUrl: null, liveQuickTunnelUrl: "https://family-party.trycloudflare.com" };
      expect(buildInviteLink(bases, "tok")).toBe("https://family-party.trycloudflare.com/submit?invite=tok");
    });
  });

  it("falls back to the LAN URL when the tunnel is null or blank", () => {
    expect(buildInviteLink({ lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: null }, "tok")).toBe(`${lan}/submit?invite=tok`);
    expect(buildInviteLink({ lanSubmitBaseUrl: `${lan}/`, tunnelSubmitBaseUrl: "   " }, "tok")).toBe(`${lan}/submit?invite=tok`);
    expect(activeSubmitBase({ lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: "" }).via).toBe("lan");
  });

  it("does not double up /submit and encodes tokens", () => {
    expect(buildInviteLink({ lanSubmitBaseUrl: `${lan}/submit`, tunnelSubmitBaseUrl: null }, "a+b/c")).toBe(
      `${lan}/submit?invite=a%2Bb%2Fc`,
    );
  });

  it("normalises user-typed tunnel URLs", () => {
    expect(normalizeBaseUrl("rumble.trycloudflare.com/")).toBe("https://rumble.trycloudflare.com");
    expect(normalizeBaseUrl("  ")).toBeNull();
    expect(normalizeBaseUrl("http://localhost:3002")).toBe("http://localhost:3002");
  });
});

describe("invite text message", () => {
  it("matches the friendly wording with the tunnel link", () => {
    const link = buildInviteLink({ lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: "https://t.example" }, "tok");
    expect(buildInviteMessage("Grandma Rose", link)).toBe(
      "Hey Grandma Rose! Tap your personal link to drop 2026 photos & make your toy avatar for Rewind Rumble: https://t.example/submit?invite=tok",
    );
  });

  it("uses the LAN link when no tunnel is configured", () => {
    const link = buildInviteLink({ lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: null }, "tok");
    expect(buildInviteMessage("Sam", link)).toContain(`${lan}/submit?invite=tok`);
  });
});
