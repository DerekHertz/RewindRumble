# Live selfie 3D bobblehead toy maker

Step 1 of the portal turns a member's selfie into a 3D bobblehead toy. They take or choose a photo, drag and zoom it into the face circle, pick a body color and a hat, and see the change live on a spinning three.js toy, or on a 2D canvas toy when WebGL is unavailable. Saving uploads a downscaled JPEG selfie and stores the avatar. The GM roster then shows the member as `🧸 Avatar ready`.

## Sub-features

- `toy-preview` renders the toy before any photo, with a smiley face plate.
- `toy-selfie` uses `Take a Selfie` (camera capture) or `Choose a Photo` (gallery) to put the photo on the toy's face.
- `toy-crop` positions the face by dragging the crop canvas, `Zoom in` / `Zoom out` and the `Zoom` slider, and `Reset position`.
- `toy-color` offers 8 body colors in the radiogroup `2. Toy color`.
- `toy-hat` offers 8 hats in the radiogroup `3. Pick a hat`.
- `toy-save` is `💾 Save My Toy`. It uploads the selfie and avatar, shows a toast, and marks the step pill ✓.
- `toy-persist` restores the photo, crop, color and hat when the link is reopened.
- `toy-gm-status` shows the selfie in the GM roster with the badge `🧸 Avatar ready`.

## How to get to it (user POV)

- Open the invite link `/submit?invite=<token>` on the submit port. `🧸 Make Your Toy` is the default step.
- The `Steps` navigation pill `🧸 Make Your Toy` returns to it from the other steps.

## Driving it with rr-verify

Preconditions:

- `rr-verify doctor` reports `DOCTOR OK`.
- The journey creates a fresh member `Toy Tess <stamp>` through `setupMember()`. New members get a rotating default color and hat `none`. The journey picks `Berry`, or `Mint Leaf` if the default was already berry.

- **Open.** Go to `/submit?invite=<token>`. The heading `1. Your face`, a `.rr-maker-stage canvas`, and the hint `No photo yet — your toy wears a happy face` appear.
- **Pick selfie.** Click `Choose a Photo` and answer the file chooser with a fictional face PNG. A canvas labelled `Drag to move your face into the circle` appears.
- **Crop.** Drag that canvas about 25 px. Click `Zoom in` twice. The slider `Zoom` value becomes greater than 1 (1.7 observed).
- **Customize.** In `2. Toy color`, click radio `Berry`. In `3. Pick a hat`, click radio `/Crown/`. Both report `aria-checked="true"`, and the toy re-renders with that color and hat (`toy-preview-before-save.png`).
- **Save.** Click `💾 Save My Toy`. The status `Your toy is saved! 🎉` appears, the button reads `✅ Saved! (tap to save again)`, and the `Make Your Toy` step pill shows `✓`.
- **Side effects.** In `members.json`, the member has `bodyColor: berry`, `hat: crown`, `cropCenter.zoom > 1` and `selfie.fileName: selfie.jpg`. The file `submissions/<memberId>/selfie.jpg` exists. `GET <submit>/api/submit/<token>/avatar/selfie` returns 200 `image/jpeg`. `GET <gm>/api/gm/members/<id>/selfie` returns 200, and the same GM path on the submit port returns 404.
- **Reopen.** Reload the link. The crop canvas returns, and `Berry` and `Crown` are still `aria-checked="true"`.
- **GM view.** Open `<gm>/gm/studio`. The row for `Toy Tess …` shows `🧸 Avatar ready` (`gm-roster-row.png`).
- **Proof.** Run `rr-verify drive bobblehead`. That produces `proof.json`, `toy-preview-saved.png` (the rendered 3D toy), `fixture-face.png` next to `stored-selfie.jpg`, and `01-maker-initial` through `04-after-reload`.

## Gotchas

- `Take a Selfie` is an `<input capture="user">`. Headless Chrome has no camera, so it opens the same file chooser as `Choose a Photo`. Only a real phone proves the camera capture path itself.
- The selfie is re-encoded client-side (`downscaleImage`) to JPEG before upload. A PNG fixture is therefore stored as `selfie.jpg`, and EXIF in the source never reaches the server on this path.
- Headless WebGL needs the SwiftShader flags that `openBrowser()` passes. Without them `hasWebGL()` is false and the 2D `Toy2D` fallback renders. The journey records which one ran in `proof.json` notes.
- Each tap or save triggers a bounce animation. During skill creation, `toy-preview-saved.png` (1280×900 viewport, captured after the save toast) showed the Crown cut off at the top edge of the stage. It is unconfirmed whether that is mid-bounce timing or the camera framing. Compare `toy-preview-before-save.png` before you call it a regression.
- Color swatch buttons have role `radio` and their accessible name is the color label (`Arcade Coral`, `Sunbeam`, `Mint Leaf`, `Sky Pop`, `Lavender`, `Peach`, `Berry`, `Tangerine`). Hat names include the emoji, so match them with a regex like `/Crown/`.
