# Rewind Rumble 3D Art Bible: the Hybrid 2.5D Paper-Mario Kit (D-17)

The kit unifies the three arena candidates:

- **Codex's style**: warm paper palette, comic ink, golden clouds.
- **Claude and Gemini's accuracy**: true-3D shapes, real dimensions, physical composition.

Flat illustrated **chibi standees** live inside a **true-3D cel-shaded diorama**. The chibis' heads are big enough to wear the player's own selfie.

All code lives in `apps/web/src/kit3d/`. The living reference is **`/3d-kit`**, linked from `/`. It has two tabs: *Lobby Diorama* and *Chibi Studio*, with a live FPS / draw-call / triangle HUD. The kit ships on two surfaces:

- **`/tv`**: the live lobby.
- **`/submit`**: the Chibi Maker.

## 1. Look and palette

| Role | Value |
| --- | --- |
| Paper / card cream | `#FFF8EE` (`CREAM`) |
| Ink: outlines, QR modules, text | `#1F1D36` (`INK`) |
| Slab sides, light / shade | `#F6E4B4` / `#DFC29A`. The underside is `#C9A47A`. |
| Towers, cream / ink | `#FFF2D7` / `#2E283F` |
| Gold accents (pines, dice, stars, HUD) | `#FFD147` / `#FFD66E` |
| Clouds: base / shade / light / deep / ink / curl | `#FFF2CF` / `#FFD879` / `#FFFDF3` / `#EFB24E` / `#A9774C` / `#C08A55` |
| Dusk sky, top → horizon | `#20243A` → `#293857` → `#4D6597`, plus a warm glow low right |
| Toot cloud | green puff with ink outline (FX atlas) |

The scene follows four rules:

- **Ink everything.** Solid props get an inverted-hull ink outline (`makeOutlineMaterial`, constant screen width via `outlineUniform`). Furniture also gets crease lines (`EdgesGeometry` at a 40° threshold, ink at 55% opacity). The chibis and FX cards carry their outline in the painting.
- **Three tone bands.** `makeToonMaterial` uses fixed light, base and shade bands with light from the upper right. There are no real-time lights or shadow maps. Contact shadows are painted ellipses on one `InstancedMesh`.
- **Camera.** The camera is orthographic iso: 30° elevation, 45° azimuth (`stage.ts`). `StageCamera` keeps `VIEW_HEIGHT = 20` world units visible, so sizes read the same at any resolution. Frames narrower than 16:9 fit the width instead; the maker preview passes `minAspect = 0.8`.
- **HUD.** HUD chrome uses solid cel cards: cream, 3.5px ink border, radius 20, and a soft drop shadow. Sunbeam (`#FFD147`) marks emphasis: the year, the 👑 Monarch, the JOIN tag and the newest toast. Do not use translucent glass pills.

## 2. The world

- **Island** (`Island.tsx`). This is a merged, vertex-coloured toon mesh. It holds:
  - a grass-rimmed dirt chunk;
  - a plank deck (`DECK = 4.8` half-size, top at `DECK_TOP = 0.24`);
  - a coral sofa;
  - a coffee table on a lavender rug;
  - three bunting posts with fairy lights and "2026" flags.

  `ISLAND_COLLIDERS` mirrors the walkable shapes (deck, sofa seat, back and arms, table, posts) for Rapier, so chibis stand on the deck, the sofa and the table.
- **QR slab** (`QrSlab.tsx`, `qrCity.ts`). This is a rounded 8.4 × 0.8 slab with cream/gold sides and an ink rim.
  - **Chaos mode.** The face shows rounded modules and rounded finder rings. Instanced ink/cream skyscrapers grow out of dark module clusters, with gumdrop golden pines, dice and stars around them. The slab bobs (`slabBob`) and is a kinematic Rapier body with tower colliders.
  - **Snap.** A 0.45s (`SNAP_SECONDS`) morph flies it camera-square and dead flat at `FLAT_FILL = 0.7` of the view. Towers and decor retract to 0. At `FACE_SWAP_AT = 0.84` the face swaps to **sharp square modules on a cream quiet zone** with nearest filtering. jsQR decodes this straight off the TV canvas (lobby journey).
- **Reachability.** On `/tv` the slab floats 13.7 units right and 2.7 units "north" of the island, its top `SLAB_RISE = 3` above the deck. From the deck's back-right edge:
  - a running **double jump** lands on it;
  - a single jump can't.

  `components/lobby/layout.test.ts` pins this, and the lobby journey proves it live: a chibi is crowned 👑 QR Moon Monarch, then `YEET! 1 player launched!`.
- **FX** (`Fx.tsx`, `fxAtlas.ts`, `paintings.ts`). FX are painted Canvas2D cards in one atlas: starburst, speed lines, green toot cloud, confetti and a contact shadow. One-shots (`FxCard` with `life` / `onDone`) are capped at 6 live. All sky clouds are one merged draw call.

## 3. Chibi proportions

Each chibi is one textured quad (`Chibi.tsx`) cut from a Canvas2D **atlas** of 12 frames in a 4 × 3 grid (`chibi/atlas.ts`): `idle, blink, run0–3, jump, toot0–1, yeet, cling0–1`. That is **one draw call per chibi**, at any pose.

| Measure (cell units) | Value |
| --- | --- |
| Cell | 200 × 300. The rig is authored on 250, then shifted down by `HEADROOM = 50` so tall hats never clip. |
| Ground line | `GROUND_Y = 288` (the card pivots at the feet) |
| Head | 98 × 88 authored × `HEAD_SCALE 1.14` → **≈112 × 100**, about 56% of the card width |
| Selfie window | circle `SELFIE_WINDOW = {cx: 4, cy: 7, r: 37}` in head space → **≈84 units across**, about 75% of the head width |
| Fringe line | `FRINGE_Y = -21`. Front hair is drawn above it and clipped out of the face window. |
| World card height | `/tv` 5.2, maker preview 6.6, `/3d-kit` diorama 4.9, studio hero 7.2–7.6 |

The look is set by `ChibiLook` in `look.ts`:

- `shirt`: 8 `ToyColorId`.
- `skin`: 6 tones, Porcelain → Umber.
- `hair`: `tuft, bob, bun, curly, spiky, bald`.
- `hairColor`: `ink, chestnut, auburn, blonde, silver, bubblegum`.
- `hat`: 8, `none, crown, beanie, chef, cone, sunglasses, party, cat-ears`.
- `face`: `idle, happy, mischievous, shocked`. `toot` forces mischievous and `yeet` forces shocked.

`lookForAvatar(avatar, memberId)` maps a saved avatar to a look. When `skinTone`, `hairStyle` or `hairColor` were never saved, it hashes the member id (FNV-1a) into stable defaults, never bald.

The paper-flip works like this: changing `facing` squashes the card's X through 0 and back (an "it's paper" turn). It also squashes and stretches on landings, from `ChibiLive.stretch`. Physics drives pose, facing, roll and stretch through a `ChibiLive` ref, so React never re-renders per frame.

## 4. Selfie stitching

1. **Crop.** The player drags and zooms in the maker. The crop is stored as `cropCenter {x, y, zoom}`. `cropSelfie(img, crop)` (`chibi/selfie.ts`) produces a square `SELFIE_PX = 192` canvas using the maker's own `computeCropRect`, so what they framed is what the head wears. `useSelfieFace(url, crop)` does the same on `/tv` from `avatar.selfieUrl`.
2. **Stitch** (`drawSelfie`, `drawChibi.ts`).
   - Clip to `SELFIE_WINDOW`.
   - Draw the photo with 2.08 × r overscan.
   - Feather the rim with a radial gradient in the chosen **skin tone** at 0.55 alpha, so the photo melts into the painted head.
   - Add a warm gloss and a skin-light inner ring, then a 3.4 ink rim.
3. **Frame.** Back hair is drawn behind the head. Front hair is clipped with even-odd `rect + faceCutout()` so it frames the photo without covering it. Shades sit over the photo. A beanie lifts 8 units, and other hats sit on top as usual.
4. **Fallback.** With no selfie, the head shows the drawn face. The maker hint reads "your chibi wears a drawn happy face". Without WebGL the maker renders `ChibiCard2D`: the same painting on a 2D canvas, with the same tap-to-flip. `.rr-chibi-stage[data-selfie]` is `drawn` or `stitched` and `[data-renderer]` is `3d` or `2d`. Tests assert both.

The look round-trips through the protocol. `AvatarConfig` and `UpdateAvatarRequest` carry optional `skinTone`, `hairStyle` and `hairColor`. The Rust model mirrors them with `serde(default, skip_serializing_if = "Option::is_none")`. An older client that omits them keeps the saved values.

## 5. Performance budget

| Metric | Budget | Measured, RTX 3060 Ti, Chrome D3D11, 1280×720 |
| --- | --- | --- |
| Frame rate | 60 FPS | 60 on `/tv` (4 players, chaos and snapped), `/3d-kit` lobby and studio |
| Draw calls | **≤ 40** | `/tv` ≤ 25 peak (chaos 23, snapped 15). `/3d-kit` lobby 29, studio 23. |
| Triangles | **≤ 25,000** | `/tv` ≈ 21.8k, `/3d-kit` lobby ≈ 21.8k, studio ≈ 2.0k |

Where the calls go on `/tv`:

| Part | Draw calls |
| --- | --- |
| Island body + hull + creases + bunting | ~7 |
| Slab body, hull and face | 3 |
| Towers, pines, dice and stars | 8, each instanced with its own instanced ink |
| Clouds | 1 |
| Contact shadows | 1 instanced |
| Chibis | 1 each |
| Live FX cards | ≤ 6 |

Every `/3d-kit` scene and `/tv` write `window.__kit3d = {fps, calls, triangles, maxCalls, maxTriangles}` (`Telemetry.tsx`). `/tv` also writes the read-only test hook `window.__rrLobby.positions`.

Two rules keep the budget:

- **Draw calls.** New props join an existing merged mesh or `InstancedMesh`, never a new mesh per prop.
- **Triangles.** Lathe and rounded geometry is kept coarse; the ink hull does the smoothing visually. For example, the pines are a 6-point profile × 9 segments.

## 6. File map

| File | What |
| --- | --- |
| `kit3d/stage.ts`, `StageCamera.tsx` | Iso camera basis, reference mapping, view fitting |
| `kit3d/toon.ts` | Toon, prop and outline materials, `merge` / `part` / `hullGeometry` |
| `kit3d/Island.tsx`, `Platform.tsx` | Lobby island with colliders; round studio stage |
| `kit3d/QrSlab.tsx`, `qrCity.ts` | Physical QR slab, tower planner, snap timing |
| `kit3d/Fx.tsx`, `fxAtlas.ts`, `paintings.ts` | FX cards, cloud bank, painted textures |
| `kit3d/look.ts` | Look types, palette tones, `lookForAvatar` |
| `kit3d/chibi/drawChibi.ts`, `atlas.ts` | The chibi painter (rigs, faces, hair, hats, selfie stitch) and atlas baker |
| `kit3d/chibi/selfie.ts`, `sampleSelfie.ts` | Selfie crop and loader; a painted sample portrait for demos |
| `kit3d/Chibi.tsx` | The standee: atlas texture, paper-flip, squash, shadow, live ref, tap |
| `kit3d/preview/*` | The maker's `ChibiPreview`: 3D stage with a 2D fallback |
| `kit3d/scenes.tsx`, `pages/Kit3dShowcase.tsx` | `/3d-kit` scenes and page |
| `components/lobby/*` | `/tv` world: `layout.ts` (spawns, slab pose, physics constants), `LobbyChibi.tsx`, `LobbyScene.tsx` |
| `components/ChibiMaker.tsx` | `/submit` step 1 |
