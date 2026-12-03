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
| QR ink blocks: top / lit side / shade | `#3A3350` / `#2E283F` / `#1F1D36` |
| Gold accents (pines, dice, stars, HUD) | `#FFD147` / `#FFD66E` |
| 3D clouds: belly → middle → crown (vertex gradient) | `#F4BE62` → `#FFE2A0` → `#FFF8EE`, ink hull |
| Jump pad: drum / band / cushion / ring | oak / coral / sunbeam / cream |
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
  - a rectangular plank deck, 11.6 × 12.6 (`DECK_BOUNDS`, x −6.3…5.3, z −5.3…7.3; top at `DECK_TOP = 0.24`) on a 12.6 × 13.6 island (`ISLAND`);
  - a coral sofa;
  - a coffee table on a lavender rug;
  - three bunting posts with fairy lights and "2026" flags, standing on the outer grass lip (`POSTS`) so they never wall off the deck;
  - a **jump pad** (`JumpPad.tsx`, `JUMP_PAD` at 4.05, −4.05 on the back-right deck): oak drum, coral band, sunbeam cushion. It has no collider; stepping on it (`onJumpPad`) fires `padLaunch`, a solved arc (vy 15.5, ≈1.08 s) that lands on the QR slab, with a squash, burst and BOING.

  `ISLAND_COLLIDERS` mirrors the walkable shapes (deck, sofa seat, back and arms, table, posts) for Rapier, so chibis stand on the deck, the sofa and the table. `onDeck()` and `clearOfFurniture()` keep spawns, respawns and props off the sofa and table. `/tv` frames the island closer, with `TV_VIEW_HEIGHT = 19.5`; `/3d-kit` shows it at 0.85 scale.
- **Loose props** (`props.ts`, `components/lobby/LooseProps.tsx`). Seven dynamic Rapier bodies: three cushions, a beach ball, a party die, a gift box and a popcorn tub on the table. A running chibi kicks them (`onCollisionEnter`, speed > 1.2, 220 ms cooldown), and TOOT! / MEGA RIP knockback blasts them. Their art is **one** merged mesh plus one ink hull. Each vertex carries an `aBody` index into `uBodies[8]` (`makeRigidToonMaterial`, `makeRigidOutlineMaterial`), so all seven props move in 2 draw calls.
- **Falling off.** Below `FALL_SUPPORT_Y = −0.15` and moving down, gravity scales ×2.6 (`fallGravityScale`), so a fall takes ≈0.42 s instead of dragging. At `POOF_Y = −2.4` a POOF! cloud blooms at the deck rim with a pop, and the chibi or prop drops back in from `RESPAWN_Y = 4.2` over a clear spot (`respawnPoint`, jittered within 1.6), with no sideways speed. It lands with a squash and a dust puff. Keep `userData` and other `RigidBody` props referentially stable: react-three-rapier re-syncs a body to its last rendered pose when any option changes, which would cancel the teleport.
- **Clouds** (`Clouds.tsx`). Real 3D cel clouds, no painted cards: overlapping low-poly spheres merged into one vertex-coloured toon mesh with a flattened belly, plus one shared ink hull.
  - `SkyClouds`: six horizon banks (`SKY_BANKS`, 6 × 4 spheres) in one body + one hull, drifting and bobbing behind the stage.
  - `CloudLedge`: the walkable foreground cloud east of the island (`CLOUD_LEDGE`, top `DECK_TOP + 0.95`, 8 × 6 spheres, domed crown) with a matching Rapier cuboid (friction 0.2). Landing on it (`onCloudTop`, falling faster than 2.5) bounces the chibi at `CLOUD_BOUNCE = 12.5`, decaying ×0.55 per repeat bounce and bleeding horizontal speed so it settles on top; the cloud squashes and wobbles.
- **QR slab** (`QrSlab.tsx`, `qrCity.ts`). This is a rounded 8.4 × 0.8 slab with cream/gold sides and an ink rim.
  - **every-qrcode** ([`@every-qrcode/core`](https://www.npmjs.com/package/@every-qrcode/core), MIT). `normalizeJoinUrl` runs the join URL through `parseLink` first, so the slab, the mini-QR and the decode all agree. `qrRoleMap` uses its **QR Role Map** (versions 1–6; above that, the encoder's reserved bits are classified the same way). Every dark module is extruded; the role decides how tall. Its **Link DNA** (`createDNAContext`, channels `qr-city/shape` and `qr-city/decor`) seeds the city, so each room grows its own deterministic downtown, pines, dice and stars. WebCrypto needs a secure context, so plain-http LAN TVs fall back to an FNV seed (`fallbackDna`).
  - **Chaos mode.** The QR itself is the city: `planBlocks` covers every dark module with greedy rectangles of one kind (`coverDark`) and extrudes them as ink blocks in ONE `InstancedMesh` (vertex-coloured top / side / shade, no hull). Finder and alignment rings become `RING_HEIGHT = 1.1` fortresses, timing rows low walls (`TIMING_HEIGHT`), and data blocks rise with local density into a downtown. `MAX_BLOCKS = 320` keeps every structure block and the tallest rooftops, so a long join URL can't blow the triangle budget. Gumdrop golden pines, dice and stars sit on the light modules. The slab bobs (`slabBob`) and is a kinematic Rapier body with block colliders.
  - **Snap.** A 0.45s (`SNAP_SECONDS`) morph flies it camera-square and dead flat at `FLAT_FILL = 0.62` of the view. The title card, roster dock and corner mini-QR all step aside while it is snapped, so its quiet zone is never covered. Blocks (`blockScale`) and decor retract to 0, leaving the flat printed face. At `FACE_SWAP_AT = 0.84` the face swaps to **sharp square modules on a cream quiet zone** with nearest filtering. jsQR decodes this straight off the TV canvas (lobby journey).
- **Reachability.** On `/tv` the slab floats 14.4 units right and 2.9 units "north" of the island (`SLAB_POSE`), its top `SLAB_RISE = 3` above the deck. A single jump can't reach it; the jump pad and a bounce off the cloud ledge can. `components/lobby/layout.test.ts` pins this, and the lobby journey proves it live: pad → 👑 QR Moon Monarch, a cloud landing, then the yeet.
- **Yeet** (`LobbyScene.tsx` `launchRiders`, `yeetWindup.ts`, `YeetShockwave.tsx`). Loud bubbles show even while the snapped QR hides name labels.
  - **Wind-up.** On SNAP the slab quakes for `YEET_WINDUP_MS = 330` while each rider shows a 😳 bubble. A release inside the wind-up cancels the launch.
  - **Launch.** Each rider rockets outward, away from the island and the card's landing spot: mostly screen-right (`GROUND_RIGHT` × 1.4), plus 0.5 of its own direction out from the slab centre, fanned ±0.45 toward the back by seat. Horizontal speed is 15 and vy is 22 (middle seat) or 24.5 (fanned seats). Each rider gets a 3.2 kick, a `yeet` pose with a head-over-heels tumble at 0.032 rad/ms for 1.9 s, and a 😱 YEET! bubble. The first two flyers trail a speed puff. The slab then hangs in its chaos pose for `YEET_HANG_MS = 450`, so the room sees the arc before the QR flies flat.
  - **Shockwave.** A golden/coral toon ring with an ink rim and `SPARKS = 8` instanced star sparks expands from the moon dome over `SHOCKWAVE_SECONDS = 0.6`, with a `SHAKE_MS = 220` decaying camera shake. It costs 2 draw calls only while live. Under reduced motion it never plays (`impactAllowed`).
  - **SPLAT!** (`TvLobby.tsx` `ScreenSplats`, `TvLobby.css`). The first `MAX_SPLATS = 2` launched riders slap their sticker faces onto the TV glass with a starburst, a SPLAT! tag and dizzy stars, then slide down over 1.6 s. `SPLAT_MS = 2100` clears them, and so does a release. They sit in the left gutter, strictly outside the rendered Moon medallion, rim included. The second (upper) face shows only when the gutter fits it whole. Any portrait screen (`aspect-ratio < 1`) hides the gag. Under reduced motion each face is a still sticker: no animation, no transform, opacity 1 until `SPLAT_MS`.
- **FX** (`Fx.tsx`, `fxAtlas.ts`, `paintings.ts`). FX are painted Canvas2D cards in one atlas: starburst, speed lines, green toot cloud, confetti, a lettered POOF! cloud, dust puffs and a contact shadow. The atlas repaints once Fredoka has loaded, so the lettering never falls back to a system font. One-shots (`FxCard` with `life` / `onDone`) are capped at 6 live. The painted cloud cards are gone; clouds are 3D (above).

## 3. Chibi proportions

Each chibi is one textured quad (`Chibi.tsx`) cut from a Canvas2D **atlas** of 12 frames in a 4 × 3 grid (`chibi/atlas.ts`): `idle, blink, run0–3, jump, toot0–1, yeet, cling0–1`. On `/3d-kit` that is one draw call per chibi, at any pose. On `/tv` every player's atlas is a layer of one texture array and `components/lobby/ChibiCrowd.tsx` draws the **whole room in one instanced call** (`standeeMotion` keeps the pose animation identical to `Chibi.tsx`).

| Measure (cell units) | Value |
| --- | --- |
| Cell | 200 × 300. The rig is authored on 250, then shifted down by `HEADROOM = 50` so tall hats never clip. |
| Ground line | `GROUND_Y = 288` (the card pivots at the feet) |
| Head | 98 × 88 authored × `HEAD_SCALE 1.14` → **≈112 × 100**, about 56% of the card width |
| Selfie window | circle `SELFIE_WINDOW = {cx: 4, cy: 4, r: 34}` in head space → **≈78 units across**, about 70% of the head width, with a real chin margin above `HEAD_RY` |
| Fringe line | `FRINGE_Y = -21`. Front hair is drawn above it and clipped out of the face window. |
| World card height | `/tv` 5.2, maker preview 6.6, `/3d-kit` diorama 4.9, studio hero 7.2–7.6 |
| Soles (D-29) | `SOLE_Y = soleY(idle rig)`: the bottom of the painted shoes, in cell units. The card's offset (`standeeOffsetY`) puts the soles `SOLE_CLEARANCE = 0.015` above the deck, so standing chibis are grounded, not floating (`feet.test.ts`: ≤ 0.02). |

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
   - Feather the rim with a radial gradient in the chosen **skin tone** from 0.68 r to 0.82 alpha at r, so the photo melts into the painted head.
   - Add a warm gloss, then only a faint 1.8 seam in ink at 45% alpha: a stitched face, not a framed porthole.
3. **Frame.** Back hair is drawn behind the head. Front hair is clipped with even-odd `rect + faceCutout()` so it frames the photo without covering it. Shades sit over the photo. A beanie lifts 8 units, and other hats sit on top as usual.
4. **Fallback.** With no selfie, the head shows the drawn face. The maker hint reads "your chibi wears a drawn happy face". Without WebGL the maker renders `ChibiCard2D`: the same painting on a 2D canvas, with the same tap-to-flip. `.rr-chibi-stage[data-selfie]` is `drawn` or `stitched` and `[data-renderer]` is `3d` or `2d`. Tests assert both.

The look round-trips through the protocol. `AvatarConfig` and `UpdateAvatarRequest` carry optional `skinTone`, `hairStyle` and `hairColor`. The Rust model mirrors them with `serde(default, skip_serializing_if = "Option::is_none")`. An older client that omits them keeps the saved values.

## 5. Performance budget

| Metric | Budget | Measured, RTX 3060 Ti, Chrome D3D11, 1280×720 |
| --- | --- | --- |
| Frame rate | 60 FPS | 60 on `/tv` (4 players and a full 28-player room with props, chaos and snapped), `/3d-kit` lobby and studio. Uncapped headless: full room ≈2,200 fps, ≈330 with every FX live. |
| Draw calls | **≤ 40** | `/tv` 3 guests 27 (peak 30 with FX), snapped 15; full room (8 roster + 20 guests) with props 23 steady, 29 with 6 live FX. `/3d-kit` lobby 29, studio 23. |
| Triangles | **≤ 25,000** | `/tv` ≈ 22.8k with 3 guests (the city varies per join URL); `/3d-kit` lobby ≈ 19.1k, studio ≈ 2.0k. `kit3d/budget.test.ts` caps the island at 10k, clouds + pad + QR blocks at 7.5k, and the props at 2.2k. |

Where the calls go on `/tv`:

| Part | Draw calls |
| --- | --- |
| Island body + hull + creases + bunting | ~7 |
| Loose props (rigid-skinned body + hull) | 2 |
| Slab body, hull and face | 3 |
| QR ink blocks | 1 instanced |
| Pines, dice and stars | 6, each instanced with its own instanced ink |
| Sky clouds + cloud ledge | 2 + 2 (body + hull each) |
| Jump pad | 2 |
| Contact shadows | 1 instanced |
| Chibis | 1 instanced for the whole room (`ChibiCrowd`) |
| Live FX cards | ≤ 6 |

Every `/3d-kit` scene and `/tv` write `window.__kit3d = {fps, calls, triangles, maxCalls, maxTriangles}` (`Telemetry.tsx`). `/tv` also writes the read-only test hook `window.__rrLobby` (`positions`, recent `falls` with leave → POOF! → land timings, and `props`).

Two rules keep the budget:

- **Draw calls.** New props join an existing merged mesh or `InstancedMesh`, never a new mesh per prop.
- **Triangles.** Lathe and rounded geometry is kept coarse; the ink hull does the smoothing visually. For example, the pines are a 6-point profile × 9 segments.
- **Fill rate.** The `/tv` canvas caps device pixel ratio at `dpr={[1, 1.5]}`.

## 6. Per-act stage sets (D-22)

The `/tv` keeps ONE Canvas, Physics world, `ChibiCrowd` and `SkyClouds` for the whole show. Only the **set** swaps: the island base (ground, slab, posts, bunting) stays, and the lobby room + jump pad give way to the act's furniture, painted deck floor, toys, rig and cloud ledge.

- **Contract.** `kit3d/sets/cue.ts` turns the spoiler-safe `ShowStateSnapshot` into a `StageCue` (set id, lettered markers in phone order, reveal picks/shares/correct, Act 2 freeze, Act 4 rocket, Act 5 quilt, finale champions). `CueTracker` replays nothing: the first cue a TV sees is *settled*, later ones are *live*, and each event key fires once.
- **Hot Seat anchor.** Every set reuses the den kit (`sets/kit.ts`): teal couch, brown BarcaLounger with its footrest out, lumpia, rice cooker, MacBooks, `#1F1D36` ink, `#FFF8EE` paper, 3-band toon. Furniture sits back-left. The front-left lane stays open, and nothing goes right of screen-r ≈ 4.5, so the act card owns the right ~45% of the frame.
- **Sets.** Act 1 has a receipts den with a gavel that drops on the reveal. Act 2 is a lawn movie night; its reels and bulbs freeze while `step === "frozen"`. Act 3 is the Hot Seat studio with an ON AIR sign. Act 4 is the gold vault pad, whose thermos rocket and cables track `coopState`. Act 5 has a checkered table, an Over/Under scale and the 5×5 quilt floor. The finale is a red-carpet stage with a rosette banner, a tripod and a SHUTTER pad on the cloud.
- **Floor.** One canvas per set (`sets/floor.ts`) carries the rugs, the answer pads, reveal lighting (glow sized by vote share, gold ring + ★ on correct), and the quilt. It repaints only when what it shows changes; the quilt repaints at 8 Hz.
- **Answer pads (D-29).** `sets/pads.ts` is the one floor plan for every set. 2 choices (and Over / Under: Over is the back pad) get two generous pads stacked back and front, each a wide letter lane across the left with its standing bed to the right. 3–4 choices get a 2×2 grid read like a page (A B / C D). Each pad is a narrow letter **lane** (the big ink letter with a cream stroke, condensed rather than shrunk; ≥ 48 CSS px tall at 1280×720 on the base deck) beside a standing **bed** (gingham, manila or a light tint by set). On the iso TV a chibi's billboard covers the floor 4–8 units behind its feet with a head ~1.9 wide, so no slot stands in front of any lane within `LANE_CLEAR = 0.9`; columns are 0.9+ apart (≥ a chibi's width and `MIN_SPOT_GAP`). Pads stay inside the deck's front-right edge (`r + n ≤ 7.1`), left of the act card and above the roster dock on every deck tier, and every pad has ≥ 8 open slots on every set and tier (`pads.test.ts`). 5–6 choices fall back to a tighter 3×2 grid (smaller letters; crowds may graze a neighbour's letter edge).
- **Reveal scatter.** `planScatter` fills each pad's slots first (front row first, then nearest its letter), then spills to a ring around the pad's centre. Seats are sorted, so the plan is deterministic, and slots off the deck or inside furniture are skipped. A live reveal auto-runs chibis there (`AutoRun`, hop when stuck, 6.5 s cap); any non-zero move or jump hands control back. A late or reloaded TV places everyone settled.
- **Name badges (D-29).** `components/lobby/BadgeDeclutter.tsx` runs a pure 2D pass (`badgeLayout.ts`) once a frame: each `.rr-tv-badge` is projected to its natural spot over its chibi's head and nudged (sideways first, then up; down only as a last resort) until no two overlap, none sits under a TV panel (`.rr-tv-card`, the act card, dock, sound bar, toasts; rects re-read every 500 ms) and each is fully on screen. Badge sizes come from a ResizeObserver, offsets go out as CSS `translate` (no React render, no per-frame layout reads) with hysteresis so stacks don't shuffle, and they glide (snap under reduced motion). Cost is ~0.1–0.4 ms a frame with 8 on one pad (`window.__rrLobby.badgeMs`).
- **Rocket.** `sets/rocket.ts` is pure math: lift after 0.7 s at 9 u/s². Fin riders are held at launch and peeled 1.55 s in onto the act cloud's crown with a solved `solveLaunch` hop.
- **Swaps.** The set mounts under a stable `stage-slot` group; R3F left keyed root-level siblings in the scene. Every geometry, texture and material is disposed on unmount.
- **Budget.** Each set + rig + toys stays under 8k tris (`budget.test.ts`). Live, with 28 players: acts draw 17–19 calls, about 16–17k tris; the lobby draws 28–31 calls, about 23k tris. The page peak across a full show is 31 calls / 23,176 tris.

## 7. File map

| File | What |
| --- | --- |
| `kit3d/stage.ts`, `StageCamera.tsx` | Iso camera basis, reference mapping, view fitting |
| `kit3d/toon.ts` | Toon, prop and outline materials, `merge` / `part` / `hullGeometry` |
| `kit3d/Island.tsx`, `Platform.tsx` | Lobby island with colliders; round studio stage |
| `kit3d/QrSlab.tsx`, `qrCity.ts` | Physical QR slab; every-qrcode URL normalization, role map and Link DNA; city planner; snap timing |
| `kit3d/props.ts`, `components/lobby/LooseProps.tsx` | Loose prop catalogue and merged rigid-skinned mesh; their Rapier bodies, kicks and respawns |
| `kit3d/Fx.tsx`, `fxAtlas.ts`, `paintings.ts` | FX cards and painted textures |
| `kit3d/Clouds.tsx`, `JumpPad.tsx` | 3D cel sky clouds and walkable cloud ledge; jump pad |
| `kit3d/look.ts` | Look types, palette tones, `lookForAvatar` |
| `kit3d/chibi/drawChibi.ts`, `atlas.ts` | The chibi painter (rigs, faces, hair, hats, selfie stitch) and atlas baker |
| `kit3d/chibi/selfie.ts`, `sampleSelfie.ts` | Selfie crop and loader; a painted sample portrait for demos |
| `kit3d/Chibi.tsx` | The standee: atlas texture, paper-flip, squash, shadow, live ref, tap |
| `kit3d/preview/*` | The maker's `ChibiPreview`: 3D stage with a 2D fallback |
| `kit3d/scenes.tsx`, `pages/Kit3dShowcase.tsx` | `/3d-kit` scenes and page |
| `components/lobby/*` | `/tv` world: `layout.ts` (spawns, slab pose, physics constants), `LobbyChibi.tsx` (physics + baked atlas), `ChibiCrowd.tsx` (one instanced draw for every chibi), `badgeLayout.ts` + `BadgeDeclutter.tsx` (name-badge declutter), `contactShadows.ts`, `LobbyScene.tsx` |
| `components/ChibiMaker.tsx` | `/submit` step 1 |
| `kit3d/sets/*` | D-22 act sets: `cue.ts` (show → stage cue), `choreo.ts` (scatter, auto-run), `pads.ts` (answer pads and slots), `defs.ts` (set registry), `kit.ts` (den kit), `floor.ts`, `toys.ts`, `rocket.ts`, `StageSet.tsx` |
