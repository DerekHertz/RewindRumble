# Live selfie Chibi Maker (step 1, journey `bobblehead`)

Step 1 of the portal turns a member's selfie into a Paper-Mario chibi standee (kit3d, D-17). The journey keeps its old `bobblehead` name. The flow:

1. The member takes or chooses a photo and drags and zooms it into the face circle.
2. They pick a shirt color, skin tone, hair style, hair color and hat.
3. The live preview shows the chibi on a little wooden stage with the selfie stitched onto its round head, framed by the hair, with the hat on top. Without WebGL it shows a 2D canvas chibi.

Saving uploads a downscaled JPEG selfie and stores the avatar, including `skinTone`, `hairStyle` and `hairColor`. The GM roster then shows the member as `🧸 Avatar ready`.

## Sub-features

- `chibi-preview`: `.rr-chibi-stage` renders before any photo, with the drawn happy face (`data-selfie="drawn"`). `data-renderer` is `3d` or `2d`.
- `chibi-selfie`: `Take a Selfie` (camera capture) or `Choose a Photo` (gallery) stitches the photo onto the chibi head (`data-selfie="stitched"`).
- `chibi-crop`: drag the crop canvas, use `Zoom in` / `Zoom out` and the `Zoom` slider, or `Reset position`. The preview updates live.
- `chibi-look`: one radiogroup per look option.
  - `2. Shirt color`: 8 colors.
  - `3. Skin tone` offers 12 tones (Porcelain, Peach, Honey, Caramel, Cocoa, Umber, Ivory, Sand, Golden, Olive, Sienna, Espresso).
  - `4. Hair style` offers 16 styles (Tuft, Bob, Top Bun, Curly, Spiky, Bald, Big Afro, Space Buns, Twin Braids, Party Mullet, Elvis Swoop, Punk Mohawk, Tall Beehive, Heroic Combover, Drama Bob, Bowl Cut).
  - `5. Hair color` offers 10 colors (Midnight, Chestnut, Auburn, Blonde, Silver, Bubblegum, Cherry, Cobalt, Emerald, Lavender).
  - `6. Pick a hat` offers 8 options (No Hat, Crown, Beanie, Chef Hat, Traffic Cone, Shades, Party Hat, Cat Ears).
- `chibi-save`: `💾 Save My Toy` uploads the selfie and avatar, shows a toast, and marks the step pill ✓.
- `chibi-persist`: reopening the link restores the photo, crop and all five look choices.
- `chibi-gm-status`: the GM roster shows the selfie with the `🧸 Avatar ready` badge.

## How to get to it (user POV)

- Open the invite link `/submit?invite=<token>` on the submit port. `🧸 Make Your Toy` is the default step.

## Driving it with rr-verify

Preconditions:

- `rr-verify doctor` reports `DOCTOR OK`.
- The journey creates a fresh member, `Toy Tess <stamp>`, through `setupMember()`.
- Members without a saved look get deterministic skin, hair and hair-color defaults hashed from their id. For each group the journey picks whichever of two candidates is *not* the default, so the save is always a real change.

Steps:

1. **Open.** Go to `/submit?invite=<token>`. Expect:
   - the heading `1. Your face`;
   - a `.rr-maker-stage canvas`;
   - the hint `No photo yet — your chibi wears a drawn happy face`;
   - `.rr-chibi-stage[data-selfie="drawn"]`.

   Each of the five radiogroups has exactly one checked radio. The maker offers 12 skin tones, 16 hair styles, 10 hair colors, and 8 hat options.
2. **Pick selfie.** Click `Choose a Photo` and answer the file chooser with a fictional face PNG. Drag the crop canvas about 25 px and click `Zoom in` twice: `Zoom` goes above 1. `.rr-chibi-stage[data-selfie="stitched"]` appears.
3. **Customize.** Pick:
   - `Berry` (or `Mint Leaf`);
   - a skin tone (`Cocoa` or `Porcelain`);
   - a hair style (`/Top Bun/` or `/Curly/`);
   - a hair color (`Bubblegum` or `Silver`);
   - `/Crown/`.

   All five report `aria-checked="true"`.
4. **Save.** Click `💾 Save My Toy`. Expect the status `Your toy is saved! 🎉`, the button `✅ Saved! (tap to save again)`, and the `Make Your Toy` pill showing `✓`.
5. **Side effects.**
   - `members.json` has `bodyColor`, `hat: crown`, `cropCenter.zoom > 1`, `selfie.fileName`, and the chosen `skinTone`, `hairStyle` and `hairColor`.
   - `GET <submit>/api/submit/<token>/session` echoes the three look fields in `member.avatar`.
   - The selfie file exists under `submissions/<memberId>/`. The owner gets 200 `image/jpeg`. The GM path returns 200 on the GM port and 404 on the submit port.
6. **Reopen.** Reload the page. `data-selfie="stitched"` returns, and all five choices are still checked.
7. **GM view.** The `/gm/studio` row shows `🧸 Avatar ready`.
8. **Proof.** Run `rr-verify drive bobblehead`. It writes:
   - `proof.json`;
   - `chibi-preview-before-save.png` and `chibi-preview-saved.png`;
   - `fixture-face.png` alongside `stored-selfie-*.jpg`;
   - `01-maker-initial` … `04-after-reload`.

## Gotchas

- `Take a Selfie` is an `<input capture="user">`. Headless Chrome has no camera, so it opens the same file chooser as `Choose a Photo`.
- The selfie is re-encoded client-side (`downscaleImage`) to JPEG before upload, so EXIF in the source never reaches the server on this path.
- Headless WebGL runs on the real GPU through the `--use-angle=d3d11` flag that `openBrowser()` passes (issue #58). Without WebGL `hasWebGL()` is false, and the 2D `ChibiCard2D` renders instead (`data-renderer="2d"`). The launcher refuses software renderers outright.
- The chibi is one textured card (a Canvas2D atlas). Hats are painted inside the card's headroom, so tall hats never clip and no camera re-framing is needed.
- Swatch and dot buttons have role `radio`, and their accessible name is the label. Hat and hair tiles include an emoji, so match them with a regex like `/Crown/`.
