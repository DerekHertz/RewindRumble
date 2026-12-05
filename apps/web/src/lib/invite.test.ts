import { describe, expect, it } from "vitest";
import { activeSubmitBase, buildInviteLink, buildInviteMessage, normalizeBaseUrl } from "./invite";

const lan = "http://192.168.1.20:3002";

describe("invite links", () => {
  it("uses the HTTPS tunnel URL when one is set", () => {
    const bases = { lanSubmitBaseUrl: lan, tunnelSubmitBaseUrl: "https://rumble.example.trycloudflare.com/" };
    expect(activeSubmitBase(bases).via).toBe("tunnel");
    expect(buildInviteLink(bases, "abc_DEF-123")).toBe("https://rumble.example.trycloudflare.com/submit?invite=abc_DEF-123");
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

  it("gives no link (not a broken one) when the server found no Wi-Fi address and no tunnel is set", () => {
    // #123: the server leaves lanSubmitBaseUrl empty when phones can't reach the submit port.
    const bases = { lanSubmitBaseUrl: "", tunnelSubmitBaseUrl: null };
    expect(activeSubmitBase(bases)).toEqual({ url: "", via: "none" });
    expect(buildInviteLink(bases, "tok")).toBe("");
    // A tunnel still works without a LAN address.
    expect(buildInviteLink({ ...bases, tunnelSubmitBaseUrl: "https://t.example" }, "tok")).toBe("https://t.example/submit?invite=tok");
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
