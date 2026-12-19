import { expect, it } from "vitest";
import { avatarRequest } from "./ChibiMaker";

it("includes a trimmed nickname or explicit clear in the avatar save and blocks invalid names", () => {
  const avatar = { bodyColor: "lavender", hat: "party" } as const;
  const limit = "\u{1f389}".repeat(30);
  expect(avatarRequest(avatar, " " + limit + " ")).toEqual({ ...avatar, nickname: limit });
  expect(avatarRequest(avatar, "  ")).toEqual({ ...avatar, nickname: "" });
  expect(avatarRequest(avatar, limit + "x")).toBeNull();
  expect(avatarRequest(avatar, "a\u007fb")).toBeNull();
});
