import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { avatarPhoto, StickerAvatar } from "./StickerAvatar";

describe("StickerAvatar photo fallback (PR #165)", () => {
  it("shows the photo until that URL fails, then initials; a new URL is tried again", () => {
    expect(avatarPhoto("/api/room/selfie/m1?v=1", null)).toBe("/api/room/selfie/m1?v=1");
    expect(avatarPhoto("/api/room/selfie/m1?v=1", "/api/room/selfie/m1?v=1")).toBeNull();
    expect(avatarPhoto("/api/room/selfie/m1?v=2", "/api/room/selfie/m1?v=1")).toBe("/api/room/selfie/m1?v=2");
    expect(avatarPhoto(undefined, null)).toBeNull();
    expect(avatarPhoto("", null)).toBeNull();
  });

  it("renders the photo, or the initial when there is none", () => {
    expect(renderToStaticMarkup(<StickerAvatar name="Rose" imageUrl="/x.png" />)).toContain('src="/x.png"');
    const none = renderToStaticMarkup(<StickerAvatar name="rose" />);
    expect(none).not.toContain("<img");
    expect(none).toContain(">R<");
  });
});
