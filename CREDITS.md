# Credits

Rewind Rumble's code is MIT (see `LICENSE`). The bundled audio below keeps its own license.
Everything here is CC0 1.0 or CC BY 4.0, so it can be redistributed in this open-source repo.
UI blips (click, pop, success, boing, snap, fanfare, whoosh) are synthesized in the browser and have no source file.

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
