import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GmDeviceStatus } from "@rewind-rumble/protocol";
import { createGmDeviceAdminApi, GM_DEVICE_NOTE, GM_DEVICE_PATHS } from "../../lib/gmDevicePair";
import { GmDevicePairView } from "./GmDevicePairPanel";

const noop = () => {};
const tablet = { id: 3, label: "iPad", address: "192.168.1.51", pairedAt: "2026-12-24T18:00:00Z", online: 1 };

function view(status: GmDeviceStatus | null, extra: Partial<Parameters<typeof GmDevicePairView>[0]> = {}) {
  return renderToStaticMarkup(<GmDevicePairView status={status} code={null} onStart={noop} onCancel={noop} onRevoke={noop} {...extra} />);
}

describe("DER-86 GM device pairing panel", () => {
  it("lists paired devices with a Revoke each and warns that a GM device sees the answers", () => {
    const html = view({ devices: [tablet], maxDevices: 4 });
    expect(html).toContain("iPad");
    expect(html).toContain("192.168.1.51");
    expect(html).toContain("online");
    expect(html.match(/data-testid="gm-device-revoke"/g)).toHaveLength(1);
    expect(html).toContain(GM_DEVICE_NOTE.replace(/'/g, "&#x27;"));
    expect(GM_DEVICE_NOTE).toMatch(/answer/);
  });

  it("shows the code and its /gm#pair QR only while the code is pending", () => {
    const code = { code: "7K3M9QXR", pairUrl: "http://192.168.1.10:3001/gm#pair=7K3M9QXR", expiresInMs: 120000 };
    const pending = view({ devices: [], maxDevices: 4, pendingMs: 90000 }, { code });
    expect(pending).toContain("7K3M9QXR");
    expect(pending).toContain('data-testid="gm-device-cancel"');
    const spent = view({ devices: [], maxDevices: 4 }, { code });
    expect(spent).not.toContain("7K3M9QXR");
    expect(spent).toContain('data-testid="gm-devices-none"');
  });

  it("disables pairing at the device cap", () => {
    const four = Array.from({ length: 4 }, (_, i) => ({ ...tablet, id: i + 1 }));
    const html = view({ devices: four, maxDevices: 4 });
    expect(html).toMatch(/data-testid="gm-device-pair-start"[^>]*disabled|disabled[^>]*data-testid="gm-device-pair-start"/);
  });

  it("on a paired device it only says pairing lives on the laptop", () => {
    const html = view(null, { laptopOnly: true });
    expect(html).toContain('data-testid="gm-devices-laptop-only"');
    expect(html).not.toContain("gm-device-pair-start");
  });

  it("talks to the laptop-only admin routes", async () => {
    const transport = vi.fn().mockResolvedValue({ devices: [], maxDevices: 4 });
    const api = createGmDeviceAdminApi(transport as never);
    await api.status();
    await api.start();
    await api.cancel();
    await api.revoke(3);
    expect(transport.mock.calls.map(([r]) => `${r.method} ${r.path}`)).toEqual([
      `GET ${GM_DEVICE_PATHS.admin}`,
      `POST ${GM_DEVICE_PATHS.admin}`,
      `DELETE ${GM_DEVICE_PATHS.admin}`,
      `DELETE ${GM_DEVICE_PATHS.admin}/3`,
    ]);
  });
});
