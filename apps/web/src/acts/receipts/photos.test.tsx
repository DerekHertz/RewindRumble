import { readFileSync } from "node:fs";
import type { PhotoMemeView, ShowPrompt } from "@rewind-rumble/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { clearSentenceMine, noteSentenceMine } from "../hotSeat/sentenceMine";
import { Gallery, noteMemeHand, PhotoPad, zoomOrigin } from "./photos";

const photos = ["one", "two", "three", "four"].map((mediaId) => ({
  mediaId, kind: "photo" as const, url: "/api/room/media/" + mediaId + "/file",
}));
const prompt: ShowPrompt = {
  roundId: "photos", title: "Best Album Cover of 2026", kind: "photo_award", allowText: false,
  choices: photos.map((media, i) => ({ media, id: "c" + i, label: String(i + 1) })),
};

it("shows four uncropped photos on a dark mat at TV and phone resolutions", () => {
  const tv = renderToStaticMarkup(<Gallery prompt={prompt} reveal={null} />);
  const phone = renderToStaticMarkup(<PhotoPad prompt={prompt} seatId="a" sendShow={() => true} />);
  expect(tv.match(/<img[^>]*file\?w=1600/g)).toHaveLength(4);
  expect(phone.match(/<img[^>]*file\?w=480/g)).toHaveLength(4);
  expect(phone).toContain('class="rr-photo-grid" role="group" aria-label="Your answer"');
  for (const markup of [tv, phone]) expect(markup).not.toContain("rr-photo-caption");
  const css = readFileSync(new URL("../acts.css", import.meta.url), "utf8");
  const lobby = readFileSync(new URL("../../pages/TvLobby.css", import.meta.url), "utf8");
  for (const rule of [css.match(/\.rr-receipts-exhibit img \{[^}]*}/), css.match(/\.rr-photo-grid img \{[^}]*}/), lobby.match(/\.rr-scrapbook img \{[^}]*}/)]) {
    expect(rule?.[0]).toContain("object-fit: contain");
    expect(rule?.[0]).toContain("background: #1b162a");
  }
});

it("shows available captions alongside the TV and phone labels", () => {
  const card = { ...prompt, choices: prompt.choices.map((choice, i) => ({
    ...choice, media: { ...photos[i], caption: i === 0 ? "Snow day" : "" },
  })) };
  const tv = renderToStaticMarkup(<Gallery prompt={card} reveal={null} />);
  const phone = renderToStaticMarkup(<PhotoPad prompt={card} seatId="a" sendShow={() => true} />);
  for (const markup of [tv, phone]) {
    expect(markup.match(/rr-photo-caption/g)).toHaveLength(1);
    expect(markup).toContain('<span class="rr-photo-caption">“Snow day”</span>');
  }
});

it("uses a stable focal point, 12-second zoom and three discrete steps for reduced motion", () => {
  expect(zoomOrigin("one")).toBe(zoomOrigin("one"));
  expect(zoomOrigin("one")).not.toBe(zoomOrigin("two"));
  const css = readFileSync(new URL("../acts.css", import.meta.url), "utf8");
  expect(css).toMatch(/data-zoom="true"[^}]+rr-zoom-out 12s/);
  expect(css).toMatch(/@keyframes rr-zoom-out\s*\{\s*from \{ transform: scale\(4\); }\s*to \{ transform: scale\(1\); }/);
  const reduced = css.match(/prefers-reduced-motion: reduce\)\s*\{\s*\.rr-zoom-frame\[data-zoom="true"\] img\s*\{([^}]*)}/)?.[1];
  expect(reduced).toContain("animation-timing-function: steps(3, end)");
  expect(reduced).toContain("animation-duration: 12s !important");
});

it("keeps the hand private on seat changes and disables exactly the author's own entry", () => {
  const roundId = prompt.roundId;
  const meme: PhotoMemeView = { stage: "picking", spectatorSeatIds: [], entries: [], allIn: false };
  const card = { ...prompt, kind: "photo_meme" as const, choices: [] };
  const pad = (seatId: string) => renderToStaticMarkup(<PhotoPad prompt={card} meme={meme} seatId={seatId} sendShow={() => true} />);
  noteMemeHand("a", { roundId, photos });
  expect(pad("a").match(/<button/g)).toHaveLength(4);
  expect(pad("b")).not.toContain("<img");
  meme.stage = "voting";
  meme.entries = photos.map((media) => ({ id: media.mediaId, media }));
  noteSentenceMine("a", { roundId, entryId: "two" });
  expect(pad("a").match(/disabled=""/g)).toHaveLength(1);
  expect(pad("a")).toMatch(/disabled=""[^>]*><img[^>]*two\/file/);
  expect(pad("b")).not.toContain("disabled");
  clearSentenceMine();
});
