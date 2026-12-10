/**
 * The tables `scripts/process-sfx.mjs` works from: Derek's auditioned SFX picks and each kind's
 * length cap. Data only (no I/O, no process access), so tests import it directly.
 */

/** Each kind's cap in seconds. Its key order is the order of the kinds in the generated `clips.ts`. */
export const MAX_SEC = { toot: 1.5, rip: 3, honk: 1.5, rimshot: 2, airhorn: 2, dramatic: 4, applause: 4, boom: 2 };

const CC0 = { license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" };
const CC_BY = { license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" };
const BSB = "BigSoundBank";

/**
 * Exactly PICKS.md (Dec 3, 2026), plus DER-124's boom (Dec 10, 2026: the Goal Bingo row charge, a recorded explosion from the
 * CC0 Red Library at the Internet Archive). `takes` are 1-based take numbers from the page's splitter.
 */
export const SOURCES = [
  { id: "bsb-2721", kind: "airhorn", file: "airhorn/bsb-2721.mp3", title: "Truck Horn", author: "Pierre SIBANARCO", site: BSB, page: "https://bigsoundbank.com/truck-horn-s2721.html", ...CC0 },
  { id: "bsb-0236", kind: "applause", file: "applause/bsb-0236.mp3", title: 'Shouts and Applauses of Teens #1 ("Yeah!")', author: "DenisChardonnet", site: BSB, page: "https://bigsoundbank.com/shouts-and-applauses-of-teens-1-s0236.html", ...CC0 },
  { id: "km-big-hit-1", kind: "dramatic", file: "dramatic/km-big-hit-1.mp3", title: "Danse Macabre - Big Hit 1", author: "Kevin MacLeod", site: "incompetech.com", page: "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Danse%20Macabre%20-%20Big%20Hit%201.mp3", isrc: "USUAN1100558", ...CC_BY },
  { id: "km-der-kleber", kind: "dramatic", file: "dramatic/km-der-kleber.mp3", title: "Der Kleber Sting", author: "Kevin MacLeod", site: "incompetech.com", page: "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Der%20Kleber%20Sting.mp3", isrc: "USUAN1100612", ...CC_BY },
  { id: "bsb-0972", kind: "honk", file: "honk/bsb-0972.mp3", takes: [4, 8, 10], title: "Trumpet horn for bike #1", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/trumpet-horn-for-bike-1-s0972.html", ...CC0 },
  { id: "wc-ba-dum-bum", kind: "rimshot", file: "rimshot/wc-ba-dum-bum.ogg", takes: [1, 2, 3, 4], minGap: 0.6, title: "Ba dum bum stings", author: "eggsandwichent (via Freesound)", site: "Wikimedia Commons", page: "https://commons.wikimedia.org/wiki/File:Ba_dum_bum_stings.ogg", ...CC0 },
  { id: "bsb-0111", kind: "rip", file: "rip/bsb-0111.mp3", title: "Flatulence #1", author: "charlesdu76", site: BSB, page: "https://bigsoundbank.com/flatulence-1-s0111.html", ...CC0 },
  { id: "bsb-1834", kind: "rip", file: "rip/bsb-1834.mp3", title: "Pony flatulence #1", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/pony-flatulence-s1834.html", ...CC0 },
  { id: "bsb-1855", kind: "rip", file: "rip/bsb-1855.mp3", title: "Pony flatulence #2", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/pony-flatulence-2-s1855.html", ...CC0 },
  { id: "oga-gastric-distress", kind: "rip", file: "rip/oga-gastric-distress.wav", takes: [1, 2, 3, 4, 5, 6, 7, 8, 9], title: "Gastric Distress", author: "LFA", site: "OpenGameArt.org", page: "https://opengameart.org/content/gastric-distress", ...CC0 },
  { id: "bsb-0241", kind: "toot", file: "toot/bsb-0241.mp3", title: "Flatulence #3", author: "DenisChardonnet", site: BSB, page: "https://bigsoundbank.com/flatulence-3-s0241.html", ...CC0 },
  { id: "redlib-r09-53", kind: "boom", file: "boom/redlib-r09-53.wav", title: "Huge Explosion (R09-53)", author: "USC Cinema / Sunset Editorial Collection", site: "Internet Archive (Red Library)", page: "https://archive.org/details/Red_Library_Explosions", ...CC0 },
  { id: "bsb-1031", kind: "toot", file: "toot/bsb-1031.mp3", title: "Flatulence #4", author: "Joseph SARDIN", site: BSB, page: "https://bigsoundbank.com/flatulence-4-s1031.html", ...CC0 },
];
