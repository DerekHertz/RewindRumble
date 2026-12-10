import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RoomCodeInfo } from "@rewind-rumble/protocol";
import type { ApiRequest } from "../../api/client";
import { createRoomCodeApi, JoinCodeView, ROOM_CODE_PATHS } from "./JoinCodePanel";

const publicInfo: RoomCodeInfo = {
  code: "7K3M9QA2",
  joinUrl: "https://family-party.trycloudflare.com/play?room=7K3M9QA2",
  publicBaseUrl: "https://family-party.trycloudflare.com",
  guestPlayPath: "/play?room=7K3M9QA2",
  roomVersion: 0,
  tunnel: { state: "off", publicUrl: null, detail: null, launches: 0 },
};

describe("GM join code panel (#131)", () => {
  it("reads and rotates the code on the GM API only", async () => {
    const sent: ApiRequest[] = [];
    const api = createRoomCodeApi(async <T,>(req: ApiRequest) => {
      sent.push(req);
      return publicInfo as T;
    });
    await api.get();
    await api.rotate(4);
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/gm/room-code", "POST /api/gm/room-code/rotate"]);
    // Fix round 1: the rotation names the room version it was tapped against.
    expect(sent[1].json).toEqual({ expectVersion: 4 });
    expect(Object.values(ROOM_CODE_PATHS).every((p) => p.startsWith("/api/gm/"))).toBe(true);
  });

  it("shows the code and the public join URL the TV QR encodes", () => {
    const html = renderToStaticMarkup(<JoinCodeView info={publicInfo} onRotate={() => {}} />);
    expect(html).toContain("7K3M9QA2");
    expect(html).toContain("https://family-party.trycloudflare.com/play?room=7K3M9QA2");
    expect(html).toContain("NEW JOIN CODE");
    expect(html).not.toMatch(/127\.0\.0\.1|localhost|192\.168\./);
  });

  it("says when there is no public link (home Wi-Fi only)", () => {
    const lan: RoomCodeInfo = { ...publicInfo, publicBaseUrl: null, joinUrl: "http://192.168.1.10:3001/play" };
    const html = renderToStaticMarkup(<JoinCodeView info={lan} onRotate={() => {}} />);
    expect(html).toContain("Home Wi-Fi only");
    expect(html).toContain("http://192.168.1.10:3001/play");
  });

  it("shows why the code could not load", () => {
    const html = renderToStaticMarkup(<JoinCodeView info={null} error="The GM tools only work on this computer." onRotate={() => {}} />);
    expect(html).toContain("The GM tools only work on this computer.");
    expect(html).not.toContain("NEW JOIN CODE");
  });
});
