import { describe, expect, it } from "vitest";
import { activeSubmitBase, buildInviteLink, buildInviteMessage, isQuickTunnelUrl, normalizeBaseUrl } from "./invite";

const lan = "http://192.168.1.20:3002";

describe("invite links", () => {
  it("uses the HTTPS tunnel URL when one is set", () => {
    const bases = { lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: "https://rumble.example.com/" };
    expect(activeSubmitBase(bases).via).toBe("tunnel");
    expect(buildInviteLink(bases, "abc_DEF-123")).toBe("https://rumble.example.com/submit?invite=abc_DEF-123");
  });

  it("never builds an invite on a quick-tunnel (trycloudflare.com) URL (#133)", () => {
    for (const quick of ["https://rumble.example.trycloudflare.com/", "brave-otter.trycloudflare.com", "https://X.TryCloudflare.com./"]) {
      const bases = { lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: quick };
      expect(isQuickTunnelUrl(quick)).toBe(true);
      expect(activeSubmitBase(bases).via).toBe("lan");
      expect(buildInviteLink(bases, "tok")).toBe(`${lan}/submit?invite=tok`);
    }
    for (const named of ["https://rumble.example.com", "https://trycloudflare.com.evil.net", "https://nottrycloudflare.com", lan, null, ""]) {
      expect(isQuickTunnelUrl(named)).toBe(false);
    }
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
