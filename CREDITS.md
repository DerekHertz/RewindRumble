# Credits

## Licensing at a glance

- **Code and docs** are under the [MIT License](LICENSE).
- **Project-made media** (the app icon, its favicons and Tauri icons, and the screenshots) is under the same
  MIT License. See [Visual assets](#visual-assets).
- **Third-party media keeps its own license.** The comedy clips are CC0 1.0 (public domain) except two
  Kevin MacLeod stings. Those stings and the four show-music tracks are CC BY 4.0, so anyone who
  redistributes them must keep the attribution below and in
  [`music/LICENSE.md`](packages/design-system/src/audio/music/LICENSE.md). The MIT License does not
  relicense any of it.

UI blips (click, pop, success, boing, snap, fanfare, whoosh) are synthesized in the browser and have no source file.
The `process-sfx` tests generate their stand-in audio (plain tones) at run time, so no test audio is committed.

## Show music

Four tracks by Kevin MacLeod, CC BY 4.0. Full attribution and sources are in
[`packages/design-system/src/audio/music/LICENSE.md`](packages/design-system/src/audio/music/LICENSE.md);
the TV shows the same credits on screen.

## Comedy sound effects

Files live in `packages/design-system/src/audio/sfx/`, listed in `clips.ts`. Each was trimmed,
split into takes where the source holds several, high-passed at 45 Hz and levelled to about
−16 LUFS (peaks at or under −1 dBFS) by `scripts/process-sfx.mjs`, then encoded as MP3.
Those edits are the only changes.

| Sound | Title | Author | Source | License | Shipped files |
| --- | --- | --- | --- | --- | --- |
| airhorn | Truck Horn | Pierre SIBANARCO | [BigSoundBank #2721](https://bigsoundbank.com/truck-horn-s2721.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `airhorn-bsb-2721.mp3` |
| applause | Shouts and Applauses of Teens #1 ("Yeah!") | DenisChardonnet | [BigSoundBank #0236](https://bigsoundbank.com/shouts-and-applauses-of-teens-1-s0236.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `applause-bsb-0236.mp3` |
| boom | Huge Explosion (R09-53) | USC Cinema / Sunset Editorial Collection | [Internet Archive, Red Library: Explosions](https://archive.org/details/Red_Library_Explosions) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `boom-redlib-r09-53.mp3` |
| dramatic | Danse Macabre - Big Hit 1 | Kevin MacLeod | [incompetech.com](https://incompetech.com/music/royalty-free/mp3-royaltyfree/Danse%20Macabre%20-%20Big%20Hit%201.mp3) (ISRC USUAN1100558) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | `dramatic-km-big-hit-1.mp3` |
| dramatic | Der Kleber Sting | Kevin MacLeod | [incompetech.com](https://incompetech.com/music/royalty-free/mp3-royaltyfree/Der%20Kleber%20Sting.mp3) (ISRC USUAN1100612) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | `dramatic-km-der-kleber.mp3` |
| honk | Trumpet horn for bike #1 | Joseph SARDIN | [BigSoundBank #0972](https://bigsoundbank.com/trumpet-horn-for-bike-1-s0972.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `honk-bsb-0972-take{4,8,10}.mp3` |
| rimshot | Ba dum bum stings | eggsandwichent (via Freesound) | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Ba_dum_bum_stings.ogg) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `rimshot-wc-ba-dum-bum-take{1..4}.mp3` |
| rip | Flatulence #1 | charlesdu76 | [BigSoundBank #0111](https://bigsoundbank.com/flatulence-1-s0111.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `rip-bsb-0111.mp3` |
| rip | Pony flatulence #1 | Joseph SARDIN | [BigSoundBank #1834](https://bigsoundbank.com/pony-flatulence-s1834.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `rip-bsb-1834.mp3` |
| rip | Pony flatulence #2 | Joseph SARDIN | [BigSoundBank #1855](https://bigsoundbank.com/pony-flatulence-2-s1855.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `rip-bsb-1855.mp3` |
| rip | Gastric Distress | LFA | [OpenGameArt.org](https://opengameart.org/content/gastric-distress) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `rip-oga-gastric-distress-take{1..9}.mp3` |
| toot | Flatulence #3 | DenisChardonnet | [BigSoundBank #0241](https://bigsoundbank.com/flatulence-3-s0241.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `toot-bsb-0241.mp3` |
| toot | Flatulence #4 | Joseph SARDIN | [BigSoundBank #1031](https://bigsoundbank.com/flatulence-4-s1031.html) | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | `toot-bsb-1031.mp3` |

### CC BY 4.0 attribution

"Danse Macabre - Big Hit 1" Kevin MacLeod (incompetech.com)
Licensed under Creative Commons: By Attribution 4.0 License
http://creativecommons.org/licenses/by/4.0/
Changes: trimmed, high-passed, loudness-levelled, re-encoded.

"Der Kleber Sting" Kevin MacLeod (incompetech.com)
Licensed under Creative Commons: By Attribution 4.0 License
http://creativecommons.org/licenses/by/4.0/
Changes: trimmed, capped at 4 s with a fade-out, high-passed, loudness-levelled, re-encoded.

The TV lobby lists both hits next to the show music credits.

## Visual assets

| Asset | Source | License |
| --- | --- | --- |
| `assets/icon.png` (Moon Monarch app icon) | Generated for this project with an AI image tool, then resized and packaged with no redraw (commit `405bdf6`, #53). | MIT, as the project |
| `apps/web/public/favicon.ico`, `favicon-16.png`, `favicon-32.png`, `apple-touch-icon.png`, `icon-512.png` | Resized from `assets/icon.png` (commit `405bdf6`). | MIT, as the project |
| `apps/desktop/src-tauri/icons/*` | Made from the same master with `tauri icon` (commit `405bdf6`). | MIT, as the project |
| `docs/images/*.png`, `docs/screenshots/*.png` | Screenshots of this game. Players shown are the fictional Demo Family. | MIT, as the project |

### 3D models

The game builds its island, QR Moon, stage sets and chibis from code in `apps/web/src/kit3d/`; no
`.glb` model files are committed on `master`. An earlier local build made six GLBs for
`apps/web/public/models/` (`chibi-base`, `chibi-hair`, `chibi-hats`, `comic-fx`, `island-lobby`,
`qr-props`). They were modelled procedurally by this project's own Blender Python scripts
(`assets/blender/build_all.py` and helpers, exported with the Khronos glTF Blender I/O add-on, no
imported meshes or textures), so they would also fall under the project's MIT License. If they or the
scripts are ever committed, list them here.
