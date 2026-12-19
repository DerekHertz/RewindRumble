import { expect, it } from "vitest";
import { HAIR_COLOR_IDS, HAIR_STYLE_IDS, SKIN_TONE_IDS, hashString, lookForAvatar } from "../kit3d/look";
import { avatarRequest } from "./ChibiMaker";

it("saves every maker choice and keeps classic defaults for older avatars", () => {
  expect([SKIN_TONE_IDS.length, HAIR_STYLE_IDS.length, HAIR_COLOR_IDS.length]).toEqual([12, 16, 10]);
  const avatar = { bodyColor: "lavender", hat: "party" } as const;
  for (const [i, hairStyle] of HAIR_STYLE_IDS.entries()) {
    const skinTone = SKIN_TONE_IDS[i % 12]!;
    const hairColor = HAIR_COLOR_IDS[i % 10]!;
    const saved = avatarRequest({ ...avatar, skinTone, hairStyle, hairColor }, "Kit")!;
    expect(lookForAvatar(saved, "Kit")).toMatchObject({ skin: skinTone, hair: hairStyle, hairColor });
  }
  for (let i = 0; i < 256; i++) {
    const h = hashString(String(i));
    expect(lookForAvatar(avatar, String(i))).toMatchObject({
      hair: ["tuft", "bob", "bun", "curly", "spiky"][(h >>> 8) % 5],
      skin: ["porcelain", "peach", "honey", "caramel", "cocoa", "umber"][h % 6],
      hairColor: ["ink", "chestnut", "auburn", "blonde"][(h >>> 16) % 4],
    });
  }
});

it("includes a trimmed nickname or explicit clear in the avatar save and blocks invalid names", () => {
  const avatar = { bodyColor: "lavender", hat: "party" } as const;
  const limit = "\u{1f389}".repeat(30);
  expect(avatarRequest(avatar, " " + limit + " ")).toEqual({ ...avatar, nickname: limit });
  expect(avatarRequest(avatar, "  ")).toEqual({ ...avatar, nickname: "" });
  expect(avatarRequest(avatar, limit + "x")).toBeNull();
  expect(avatarRequest(avatar, "a\u007fb")).toBeNull();
});
