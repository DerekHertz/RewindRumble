import { describe, expect, it } from "vitest";
import type { HostCommandType, ShowGmClientMessage } from "@rewind-rumble/protocol";
import type { ApiRequest } from "../api/client";
import { createHostPairAdminApi, createHostPhoneApi, HOST_COMMANDS, HOST_PAIR_PATHS, isHostCommand, parsePairHash, phoneLabel } from "./hostPair";

/** Compile-time: every protocol host command is listed (a new one must be added on purpose). */
const ALL: Record<HostCommandType, true> = {
  "show-start": true,
  "show-next": true,
  "show-reveal": true,
  "show-skip": true,
  "show-unfreeze": true,
  "show-force-launch": true,
  "show-timer-pause": true,
  "show-timer-extend": true,
  "show-jump-round": true,
  "show-feud-reveal": true,
  "show-feud-strike": true,
  "show-feud-set-control": true,
  "show-feud-reopen-buzz": true,
  "show-feud-reveal-all": true,
  "show-feud-swap-rep": true,
  "show-jeopardy-pick": true,
  "show-jeopardy-judge": true,
  "show-jeopardy-skip": true,
  "show-jeopardy-back": true,
  "show-bingo-action": true,
  "show-jump-act": true,
  "show-set-auto-advance": true,
  "set-qr-snapped": true,
  "play-sfx": true,
  "kick-player": true,
  "add-guest": true,
  "rotate-join-code": true,
  "set-paused": true,
};

describe("DER-84 host pairing helpers", () => {
  it("reads #pair=CODE from the /gm QR, #pair for typing, and nothing else", () => {
    expect(parsePairHash("#pair=7K3M9QA2")).toEqual({ code: "7K3M9QA2" });
    expect(parsePairHash("#pair=7k3m-9qa2")).toEqual({ code: "7k3m-9qa2" });
    expect(parsePairHash("#pair")).toEqual({ manual: true });
    expect(parsePairHash("#pair=")).toEqual({ manual: true });
    expect(parsePairHash("")).toBeNull();
    expect(parsePairHash("#room=ABC")).toBeNull();
    expect(parsePairHash("#pair=<script>")).toBeNull();
  });

  it("the phone sends only the host bar's live-show and room commands", () => {
    expect([...HOST_COMMANDS].sort()).toEqual(Object.keys(ALL).sort());
    const refused: ShowGmClientMessage[] = [
      { type: "show-reset-lobby" },
      { type: "show-jump-act", phase: "finale_awards" },
      { type: "show-set-auto-advance", enabled: false },
      { type: "show-feud-shuffle-teams", expectVersion: 3 },
      { type: "show-coop-excuse", seatId: "m-nana" },
      { type: "show-bingo-action", action: "select_member", memberId: "m-nana", expectVersion: 3 },
    ];
    for (const msg of refused) expect(isHostCommand(msg)).toBe(false);
    expect(isHostCommand({ type: "show-next", expectVersion: 3 })).toBe(true);
    // DER-108: Goal Bingo stamping rides the host phone too.
    expect(isHostCommand({ type: "show-bingo-action", action: "stamp_next", expectVersion: 3 })).toBe(true);
    expect(isHostCommand({ type: "show-bingo-action", action: "spotlight_cell", cellIndex: 4, expectVersion: 3 })).toBe(true);
  });

  it("pairing admin lives under /api/gm (laptop only); the phone side under /api/host", async () => {
    const sent: ApiRequest[] = [];
    const transport = async <T,>(req: ApiRequest) => {
      sent.push(req);
      return {} as T;
    };
    const admin = createHostPairAdminApi(transport);
    await admin.status();
    await admin.start();
    await admin.revoke();
    const phone = createHostPhoneApi(transport);
    await phone.me();
    await phone.pair({ code: "7K3M9QA2", label: "iPhone" });
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/gm/host-pair",
      "POST /api/gm/host-pair",
      "DELETE /api/gm/host-pair",
      "GET /api/host/me",
      "POST /api/host/pair",
    ]);
    expect(sent[4].json).toEqual({ code: "7K3M9QA2", label: "iPhone" });
    // The code rides in a POST body, never a URL.
    expect(Object.values(HOST_PAIR_PATHS).some((p) => p.includes("?"))).toBe(false);
  });

  it("labels the phone without fingerprinting it", () => {
    expect(phoneLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe("iPhone");
    expect(phoneLabel("Mozilla/5.0 (Linux; Android 14; Pixel 8)")).toBe("Android phone");
    expect(phoneLabel("curl/8")).toBe("Host phone");
  });
});
