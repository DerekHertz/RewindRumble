/** Demo Act 3 states for tests and visual previews (never imported by the app). */
import type {
  AvatarConfig,
  FeudBoardView,
  JeopardyActiveClue,
  JeopardyHostBoard,
  JeopardyPublicState,
  LobbyPlayer,
  LobbySnapshot,
  RevealData,
  ShowPrompt,
} from "@rewind-rumble/protocol";
import type { HotSeatShow, HotSeatReactionBurst } from "./types";
import { MAX_TEXT_CHARS } from "./model";

const avatar = (bodyColor: AvatarConfig["bodyColor"], hat: AvatarConfig["hat"] = "none"): AvatarConfig => ({
  bodyColor,
  hat,
  selfieUrl: null,
});

const FAMILY: Array<[string, string, AvatarConfig]> = [
  ["m-nana", "Nana", avatar("lavender", "crown")],
  ["m-pops", "Pops", avatar("sky", "chef")],
  ["m-derek", "Derek", avatar("coral", "sunglasses")],
  ["m-jess", "Jess", avatar("mint", "party")],
  ["m-tio", "Tío Rob", avatar("tangerine", "beanie")],
  ["m-ava", "Ava", avatar("berry", "cat-ears")],
];

export const PLAYERS: LobbyPlayer[] = FAMILY.map(([memberId, name, av], i) => ({
  memberId,
  name,
  isGuest: false,
  avatar: av,
  connected: i < 5,
  connectedAt: i < 5 ? "2026-12-24T19:00:00Z" : null,
  tootCooldownUntilMs: 0,
  occupant: 1,
}));

export function makeSnapshot(show: HotSeatShow): LobbySnapshot {
  return {
    eventTitle: "Rewind Rumble",
    year: 2026,
    phase: "act-3-survey",
    paused: false,
    tvMuted: false,
    qrSnapped: false,
    roomVersion: 0,
    pauseVersion: 0,
    joinUrl: "http://10.0.0.2:3001/play",
    players: PLAYERS,
    rosterChoices: PLAYERS.map(({ memberId, name, avatar: av, connected }) => ({ memberId, name, avatar: av, connected })),
    showState: show,
  };
}

export const WYR_PROMPT: ShowPrompt = {
  roundId: "a3-0",
  kind: "wyr",
  title:
    "Eat a full bowl of mystery Tupperware from the back of the fridge OR lick an airport security bin?",
  choices: [
    { id: "c0", label: "Eat the mystery fridge Tupperware" },
    { id: "c1", label: "Lick the airport security bin" },
  ],
  allowText: false,
};

export const SCENARIO_PROMPT: ShowPrompt = {
  roundId: "a3-2",
  kind: "scenario",
  title: "You get pulled over doing 98 mph on the way to holiday dinner. What's your move?",
  choices: [
    { id: "c0", label: "Fake sudden explosive diarrhea" },
    { id: "c1", label: "Cry immediately and blame your mother" },
    { id: "c2", label: "Pretend you don't speak English" },
    { id: "c3", label: "Floor it: you're already committed" },
  ],
  allowText: true,
};

export const MOST_LIKELY_PROMPT: ShowPrompt = {
  roundId: "a3-6",
  kind: "most_likely",
  title: "Most likely to fall asleep during the movie they picked?",
  choices: PLAYERS.map(({ memberId, name }, i) => ({ id: `c${i}`, label: name, memberId })),
  allowText: false,
};

const base = { version: 7, scores: { "m-nana": 1200, "m-derek": 900 } };

export const introShow: HotSeatShow = {
  ...base,
  phase: "act3_hot_seat",
  step: "intro",
  roundIndex: 0,
  totalRounds: 11,
  answeredSeatIds: [],
};

export function voteShow(prompt: ShowPrompt, answeredSeatIds: string[] = ["m-nana", "m-pops", "m-jess"]): HotSeatShow {
  return { ...base, phase: "act3_hot_seat", step: "vote", roundIndex: 2, totalRounds: 11, prompt, answeredSeatIds };
}

/** `seatPicks` from choice id → seats, plus the seats that typed a write-in. */
export function picks(byChoice: Record<string, string[]>, writers: string[] = []): RevealData["seatPicks"] {
  const out: RevealData["seatPicks"] = {};
  for (const [choiceId, seats] of Object.entries(byChoice)) for (const s of seats) out[s] = { kind: "choice", choiceId };
  for (const s of writers) out[s] = { kind: "text" };
  return out;
}

const emptyReveal: RevealData = {
  tally: [],
  customAnswers: [],
  textAnswers: [],
  majorityChoiceIds: [],
  winnerSeatIds: [],
  points: {},
  seatPicks: {},
};

export function revealShow(prompt: ShowPrompt, revealData: Partial<RevealData>): HotSeatShow {
  return {
    ...base,
    phase: "act3_hot_seat",
    step: "reveal",
    roundIndex: 2,
    totalRounds: 11,
    prompt,
    answeredSeatIds: ["m-nana", "m-pops", "m-derek", "m-jess", "m-tio"],
    revealData: { ...emptyReveal, ...revealData },
  };
}

export const wyrReveal = revealShow(WYR_PROMPT, {
  tally: [
    { choiceId: "c0", label: "Eat the mystery fridge Tupperware", count: 2 },
    { choiceId: "c1", label: "Lick the airport security bin", count: 3 },
  ],
  surveyTally: [
    { choiceId: "c0", label: "Eat the mystery fridge Tupperware", count: 7 },
    { choiceId: "c1", label: "Lick the airport security bin", count: 2 },
  ],
  majorityChoiceIds: ["c0"],
  winnerSeatIds: ["m-nana", "m-jess"],
  points: { "m-nana": 500, "m-jess": 500 },
  seatPicks: picks({ c0: ["m-nana", "m-jess"], c1: ["m-pops", "m-derek", "m-tio"] }),
});

export const scenarioReveal = revealShow(SCENARIO_PROMPT, {
  tally: SCENARIO_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [1, 2, 0, 1][i] ?? 0 })),
  surveyTally: SCENARIO_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [2, 4, 1, 1][i] ?? 0 })),
  customAnswers: [
    "Hand them a slice of Nana's fruitcake as a bribe",
    "Ask if they want to come to dinner",
    "Start singing Silent Night until they cry",
  ],
  textAnswers: [{ seatId: "m-tio", text: "Blame the GPS lady" }],
  majorityChoiceIds: ["c1"],
  winnerSeatIds: ["m-pops", "m-jess"],
  points: { "m-pops": 500, "m-jess": 500, "m-tio": 100 },
  seatPicks: picks({ c0: ["m-nana"], c1: ["m-pops", "m-jess"], c3: ["m-derek"] }, ["m-tio"]),
});

export const mostLikelyReveal = revealShow(MOST_LIKELY_PROMPT, {
  tally: MOST_LIKELY_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [0, 3, 1, 0, 1, 0][i] ?? 0 })),
  surveyTally: MOST_LIKELY_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [1, 6, 1, 0, 0, 1][i] ?? 0 })),
  majorityChoiceIds: ["c1"],
  winnerSeatIds: ["m-nana", "m-derek", "m-jess"],
  points: { "m-nana": 500, "m-derek": 500, "m-jess": 500 },
  note: "Pops is in the Hot Seat!",
  seatPicks: picks({ c1: ["m-nana", "m-derek", "m-jess"], c2: ["m-pops"], c4: ["m-tio"] }),
});

export const mostLikelyTie = revealShow(MOST_LIKELY_PROMPT, {
  tally: MOST_LIKELY_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [2, 2, 0, 0, 1, 0][i] ?? 0 })),
  majorityChoiceIds: ["c0", "c1"],
  winnerSeatIds: ["m-derek"],
  points: {},
  alreadyScored: true,
  seatPicks: picks({ c0: ["m-pops", "m-jess"], c1: ["m-derek", "m-nana"], c4: ["m-tio"] }),
});

export const REACTION_BURSTS: HotSeatReactionBurst[] = [
  { id: 1, memberId: "m-derek", name: "Derek", reaction: "crushed_it", at: 1 },
  { id: 2, memberId: "m-nana", name: "Nana", reaction: "applause", at: 2 },
];

// ---------------------------------------------------------------------------
// D-27 Family Feud rounds: a strictly fictional Demo Family (no real names or answers).
// ---------------------------------------------------------------------------

const DEMO_FAMILY: Array<[string, string, AvatarConfig]> = [
  ["d-rose", "Grandma Rose", avatar("lavender", "crown")],
  ["d-hal", "Grandpa Hal", avatar("sky", "chef")],
  ["d-maya", "Aunt Maya", avatar("mint", "party")],
  ["d-dave", "Dad Dave", avatar("tangerine", "beanie")],
  ["d-sam", "Cousin Sam", avatar("berry", "cat-ears")],
  ["d-lu", "Auntie Lu", avatar("coral", "sunglasses")],
];

export const DEMO_PLAYERS: LobbyPlayer[] = DEMO_FAMILY.map(([memberId, name, av], i) => ({
  memberId,
  name,
  isGuest: false,
  avatar: av,
  connected: i < 5,
  connectedAt: i < 5 ? "2026-12-24T19:00:00Z" : null,
  tootCooldownUntilMs: 0,
  occupant: 1,
}));

export function makeDemoSnapshot(show: HotSeatShow): LobbySnapshot {
  return {
    ...makeSnapshot(show),
    eventTitle: "Demo Family Rumble",
    joinUrl: "http://demo.example.test/play",
    players: DEMO_PLAYERS,
    rosterChoices: DEMO_PLAYERS.map(({ memberId, name, avatar: av, connected }) => ({ memberId, name, avatar: av, connected })),
  };
}

export const WHO_WROTE_PROMPT: ShowPrompt = {
  roundId: "a3-4",
  kind: "who_wrote_that",
  title: "Describe this family in one sentence",
  quote: "A group chat that is 80% Costco deals and 20% arguing about the thermostat.",
  choices: [
    { id: "c0", label: "Grandpa Hal", memberId: "d-hal" },
    { id: "c1", label: "Aunt Maya", memberId: "d-maya" },
    { id: "c2", label: "Cousin Sam", memberId: "d-sam" },
    { id: "c3", label: "Grandma Rose", memberId: "d-rose" },
  ],
  allowText: false,
};

export const SURVEY_SAYS_PROMPT: ShowPrompt = {
  roundId: "a3-5",
  kind: "survey_says",
  title: "Name something you'd grab first if the house was on fire",
  choices: [
    { id: "c0", label: "My phone" },
    { id: "c1", label: "Passport" },
    { id: "c2", label: "The dog" },
    { id: "c3", label: "Grandma's lasagna" },
  ],
  allowText: false,
};

const DEMO_SEATS = ["d-rose", "d-hal", "d-maya", "d-dave", "d-sam"];

function demoReveal(prompt: ShowPrompt, revealData: Partial<RevealData>): HotSeatShow {
  return { ...(revealShow(prompt, revealData) as HotSeatShow & { step: "reveal" }), answeredSeatIds: DEMO_SEATS };
}

export const whoWroteVote = voteShow(WHO_WROTE_PROMPT, ["d-rose", "d-dave", "d-sam"]);

export const whoWroteReveal = demoReveal(WHO_WROTE_PROMPT, {
  correctChoiceId: "c1",
  tally: WHO_WROTE_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [1, 3, 1, 0][i] ?? 0 })),
  majorityChoiceIds: ["c1"],
  winnerSeatIds: ["d-rose", "d-dave", "d-sam"],
  points: { "d-rose": 1000, "d-dave": 1250, "d-sam": 1000 },
  seatPicks: {
    "d-rose": { kind: "choice", choiceId: "c1" },
    "d-hal": { kind: "choice", choiceId: "c0" },
    "d-maya": { kind: "choice", choiceId: "c2" },
    "d-dave": { kind: "choice", choiceId: "c1" },
    "d-sam": { kind: "choice", choiceId: "c1" },
  },
});

export const surveySaysVote = voteShow(SURVEY_SAYS_PROMPT, ["d-hal", "d-maya"]);

/** Two valid Survey Says! answers, 88 and 93 characters long (the cap is 140), that tie for #1. */
export const LONG_TIE = [
  "The shoebox of birthday cards Grandpa wrote to each of us every year since we were small",
  "Our big squeaky orange rescue dog Biscuit and whichever chewed up tennis balls he grabs first",
] as const;

export const surveySaysReveal = demoReveal(SURVEY_SAYS_PROMPT, {
  correctChoiceId: "c1",
  tally: SURVEY_SAYS_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [2, 2, 1, 0][i] ?? 0 })),
  majorityChoiceIds: ["c1"],
  winnerSeatIds: ["d-maya", "d-sam"],
  points: { "d-maya": 1250, "d-sam": 1000 },
  surveyCounts: { c0: 1, c1: 7, c2: 1, c3: 0 },
  surveyTotal: 9,
  note: "7 of 9 said: Passport",
  seatPicks: {
    "d-rose": { kind: "choice", choiceId: "c0" },
    "d-hal": { kind: "choice", choiceId: "c0" },
    "d-maya": { kind: "choice", choiceId: "c1" },
    "d-dave": { kind: "choice", choiceId: "c2" },
    "d-sam": { kind: "choice", choiceId: "c1" },
  },
});

// ---------------------------------------------------------------------------
// a 12-player party (the expected lobby size) for the who-picked-what reveal.
// ---------------------------------------------------------------------------

const PARTY_EXTRA: Array<[string, string, AvatarConfig]> = [
  ["m-lola", "Lola", avatar("peach", "cone")],
  ["m-gus", "Uncle Gus", avatar("sky", "none")],
  ["m-bea", "Bea", avatar("sunbeam", "crown")],
  ["m-kai", "Kai", avatar("mint", "cone")],
  ["m-ines", "Inés", avatar("coral", "party")],
  ["m-otto", "Otto", avatar("lavender", "beanie")],
];

export const PARTY_PLAYERS: LobbyPlayer[] = [...FAMILY, ...PARTY_EXTRA].map(([memberId, name, av]) => ({
  memberId,
  name,
  isGuest: false,
  avatar: av,
  connected: true,
  connectedAt: "2026-12-24T19:00:00Z",
  tootCooldownUntilMs: 0,
  occupant: 1,
}));

export const PARTY_SEATS = PARTY_PLAYERS.map((p) => p.memberId);

export function makePartySnapshot(show: HotSeatShow): LobbySnapshot {
  return {
    ...makeSnapshot(show),
    players: PARTY_PLAYERS,
    rosterChoices: PARTY_PLAYERS.map(({ memberId, name, avatar: av, connected }) => ({ memberId, name, avatar: av, connected })),
  };
}

function partyReveal(prompt: ShowPrompt, revealData: Partial<RevealData>): HotSeatShow {
  return { ...(revealShow(prompt, revealData) as HotSeatShow & { step: "reveal" }), answeredSeatIds: PARTY_SEATS };
}

const tallyOf = (prompt: ShowPrompt, seatPicks: RevealData["seatPicks"]) =>
  prompt.choices.map((c) => ({
    choiceId: c.id,
    label: c.label,
    count: Object.values(seatPicks).filter((p) => p.kind === "choice" && p.choiceId === c.id).length,
  }));

/** 12 players: a landslide of 8 on one Wild Scenario answer, 2 on another and 2 write-ins. */
const PARTY_SCENARIO_PICKS = picks(
  { c1: PARTY_SEATS.slice(0, 8), c3: PARTY_SEATS.slice(8, 10) },
  PARTY_SEATS.slice(10, 12),
);
export const partyScenarioReveal = partyReveal(SCENARIO_PROMPT, {
  tally: tallyOf(SCENARIO_PROMPT, PARTY_SCENARIO_PICKS),
  surveyTally: SCENARIO_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [2, 4, 1, 1][i] ?? 0 })),
  customAnswers: ["Hand them a slice of Nana's fruitcake as a bribe", "Ask if they want to come to dinner"],
  textAnswers: [
    { seatId: PARTY_SEATS[10], text: "Blame the GPS lady" },
    { seatId: PARTY_SEATS[11], text: "blame the gps lady" },
  ],
  majorityChoiceIds: ["c1"],
  winnerSeatIds: PARTY_SEATS.slice(0, 8),
  points: Object.fromEntries(PARTY_SEATS.map((s, i) => [s, i < 8 ? 500 : i >= 10 ? 100 : 0])),
  seatPicks: PARTY_SCENARIO_PICKS,
});

/** 12 nominees, 12 votes spread over 7 of them: more voted rows than the TV has bar rows. */
export const PARTY_MOST_LIKELY_PROMPT: ShowPrompt = {
  roundId: "a3-7",
  kind: "most_likely",
  title: "Most likely to reply-all to the whole family by accident?",
  choices: PARTY_PLAYERS.map(({ memberId, name }, i) => ({ id: `c${i}`, label: name, memberId })),
  allowText: false,
};
const PARTY_ML_PICKS = picks({
  c0: PARTY_SEATS.slice(0, 4),
  c1: PARTY_SEATS.slice(4, 6),
  c2: PARTY_SEATS.slice(6, 8),
  c3: [PARTY_SEATS[8]],
  c5: [PARTY_SEATS[9]],
  c7: [PARTY_SEATS[10]],
  c9: [PARTY_SEATS[11]],
});
export const partyMostLikelyReveal = partyReveal(PARTY_MOST_LIKELY_PROMPT, {
  tally: tallyOf(PARTY_MOST_LIKELY_PROMPT, PARTY_ML_PICKS),
  majorityChoiceIds: ["c0"],
  winnerSeatIds: PARTY_SEATS.slice(0, 4),
  points: Object.fromEntries(PARTY_SEATS.slice(0, 4).map((s) => [s, 500])),
  note: "Nana is in the Hot Seat!",
  seatPicks: PARTY_ML_PICKS,
});

/** Who Wrote That?! with the whole party guessing: 9 on the author, 2 and 1 on decoys. */
export const PARTY_WHO_WROTE_PROMPT: ShowPrompt = {
  ...WHO_WROTE_PROMPT,
  choices: [
    { id: "c0", label: "Pops", memberId: "m-pops" },
    { id: "c1", label: "Jess", memberId: "m-jess" },
    { id: "c2", label: "Tío Rob", memberId: "m-tio" },
    { id: "c3", label: "Nana", memberId: "m-nana" },
  ],
};
const PARTY_WWT_PICKS = picks({ c1: PARTY_SEATS.slice(0, 9), c0: PARTY_SEATS.slice(9, 11), c3: [PARTY_SEATS[11]] });
export const partyWhoWroteReveal = partyReveal(PARTY_WHO_WROTE_PROMPT, {
  correctChoiceId: "c1",
  tally: tallyOf(PARTY_WHO_WROTE_PROMPT, PARTY_WWT_PICKS),
  majorityChoiceIds: ["c1"],
  winnerSeatIds: PARTY_SEATS.slice(0, 9),
  points: Object.fromEntries(PARTY_SEATS.slice(0, 9).map((s) => [s, 1000])),
  seatPicks: PARTY_WWT_PICKS,
});

/** Survey Says! with the whole party: 6 / 3 / 2 / 1. */
const PARTY_SURVEY_PICKS = picks({
  c1: PARTY_SEATS.slice(0, 6),
  c0: PARTY_SEATS.slice(6, 9),
  c2: PARTY_SEATS.slice(9, 11),
  c3: [PARTY_SEATS[11]],
});
export const partySurveySaysReveal = partyReveal(SURVEY_SAYS_PROMPT, {
  correctChoiceId: "c1",
  tally: tallyOf(SURVEY_SAYS_PROMPT, PARTY_SURVEY_PICKS),
  majorityChoiceIds: ["c1"],
  winnerSeatIds: PARTY_SEATS.slice(0, 6),
  points: Object.fromEntries(PARTY_SEATS.slice(0, 6).map((s) => [s, 1000])),
  surveyCounts: { c0: 1, c1: 7, c2: 1, c3: 0 },
  surveyTotal: 9,
  seatPicks: PARTY_SURVEY_PICKS,
});

// ---------------------------------------------------------------------------
// The worst cases the TV's write-in parade must fit, rendered in a real browser
// by `hotSeatFit.tsx` (verify skill: `rr-verify fit`) at 1280×720 and 1920×1080. Text caps are the server's:
// 140 code points (`MAX_TEXT_CHARS`).
// ---------------------------------------------------------------------------

/** The first `max` code points of `text`, cut only between grapheme clusters (a ZWJ family or a flag stays whole). */
export function capCodePoints(text: string, max = MAX_TEXT_CHARS): string {
  let out = "";
  let n = 0;
  for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)) {
    const cps = Array.from(segment).length;
    if (n + cps > max) break;
    out += segment;
    n += cps;
  }
  return out;
}

/** `phrase` repeated until it holds exactly `cps` code points (cut between grapheme clusters). */
/** The app trims answers, so a fixture never ends in a space: swap one for "!" (same code-point count). */
const endWithoutSpace = (text: string) => (text.endsWith(" ") ? `${text.slice(0, -1)}!` : text);
const fillTo = (phrase: string, cps: number) => capCodePoints(phrase.repeat(Math.ceil((cps * 2) / Math.max(1, Array.from(phrase).length)) + 1), cps);

const FIT_LEAD =
  "When the in-laws show up unannounced on Christmas Eve, the move is to hide in the garage pretending to fix the furnace then blame it on";
/** A 140-character write-in that differs from its siblings only in its last word. */
export const fitLongAnswer = (word: string) => `${FIT_LEAD.slice(0, 139 - word.length)} ${word}`;
/** A 60-character write-in (the old character-count "long" line) that differs from its siblings in its last word. */
export const fitMidAnswer = (word: string) => `${FIT_LEAD.slice(0, 59 - word.length)} ${word}`;
/** The widest Latin glyph, repeated: `W×59 + digit` (60 characters) and `W×139 + digit` (140, the cap). */
export const wideAnswer = (n: number, digit: number) => `${"W".repeat(n)}${digit}`;
/** 60 CJK characters: about twice as wide per character as Latin text. */
export const cjkAnswer = (i: number) => fillTo(`${"一二三四"[i] ?? "五"}号说：我们全家过年总是先吵架再吃饺子然后一起看春晚到半夜最后谁也不洗碗。`, 60);
/** Arabic (right-to-left) with Latin digits and trailing punctuation: `مرحبا 123!` and a 140-code-point sentence. */
export const RTL_SHORT = "مرحبا 123!";
export const rtlAnswer = (i: number) => fillTo(`${i + 1}. نختبئ في المرآب ونتظاهر بإصلاح المدفأة ثم نلوم الجدة على كل شيء! `, 140);
/** Emoji-heavy 140-code-point answers: ZWJ families, flags, skin tones and a rainbow flag between words. */
export const emojiAnswer = (i: number) =>
  endWithoutSpace(fillTo(`${i + 1} 👨‍👩‍👧‍👦🇵🇭🇲🇽🇯🇵 we 👍🏽🏳️‍🌈 hide 🧑🏾‍🍳🎄 in 👩‍❤️‍👨 the 🇰🇷🇳🇬 garage 🤷🏻‍♀️🔥 `, 140));

/** A 12-player party snapshot with `rename` applied (seat id → display name). */
export function partySnapshotNamed(show: HotSeatShow, rename: Record<string, string>): LobbySnapshot {
  const snap = makePartySnapshot(show);
  const fix = <T extends { memberId: string; name: string }>(p: T): T => (rename[p.memberId] ? { ...p, name: rename[p.memberId] } : p);
  return { ...snap, players: snap.players.map(fix), rosterChoices: snap.rosterChoices.map(fix) };
}

/** A steady post-reveal countdown (paused, so the pill doesn't tick while the TV is measured). */
const FIT_ADVANCE = { totalMs: 7000, remainingMs: 7000, paused: true };

/**
 * A 12-player Wild Scenario reveal where `writers` (seat → text) typed answers and everyone else picked one of the
 * four choices; `anonymous` = the pre-game survey's write-ins.
 */
export function partyWriteIns(writers: Record<string, string>, anonymous: string[] = []): HotSeatShow {
  const choosers = PARTY_SEATS.filter((s) => !(s in writers));
  const seatPicks = picks(
    Object.fromEntries(SCENARIO_PROMPT.choices.map((c, i) => [c.id, choosers.filter((_, j) => j % 4 === i)])),
    Object.keys(writers),
  );
  const show = partyReveal(SCENARIO_PROMPT, {
    tally: tallyOf(SCENARIO_PROMPT, seatPicks),
    surveyTally: SCENARIO_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [2, 4, 1, 1][i] ?? 0 })),
    customAnswers: anonymous,
    textAnswers: Object.entries(writers).map(([seatId, text]) => ({ seatId, text })),
    majorityChoiceIds: ["c1"],
    winnerSeatIds: choosers.filter((_, j) => j % 4 === 1),
    points: Object.fromEntries(PARTY_SEATS.map((s, i) => [s, (i % 3) * 400 + 100])),
    seatPicks,
  });
  return { ...show, advanceTimer: FIT_ADVANCE } as HotSeatShow;
}

export interface FitCase {
  id: string;
  /** What the case proves, for the fit check's report. */
  what: string;
  show: HotSeatShow;
  snapshot: LobbySnapshot;
  /** Seat → the write-in it typed (each must show once: whole beside its face, or as a face in "+N more"). */
  writers: Record<string, string>;
  /** The pre-game survey's write-ins (anonymous; they add to "+N more" with no face). */
  anonymous: string[];
  /** Seats whose picker chip carries a long name, for the Survey Says! answer-width check. */
  longNames?: string[];
  /** DER-76: a Feud board scores teams, not players, so it draws no score chips. */
  scores?: false;
}

const seatsTyping = (texts: string[]) => Object.fromEntries(texts.map((t, i) => [PARTY_SEATS[i], t]));
const scenarioCase = (id: string, what: string, writers: Record<string, string>, anonymous: string[] = []): FitCase => {
  const show = partyWriteIns(writers, anonymous);
  return { id, what, show, snapshot: makePartySnapshot(show), writers, anonymous };
};

const NAMES_24 = { [PARTY_SEATS[0]]: wideAnswer(23, 1), [PARTY_SEATS[1]]: wideAnswer(23, 2) };
const NAMES_24_PICKS = picks({
  c3: PARTY_SEATS.slice(0, 2),
  c1: PARTY_SEATS.slice(2, 8),
  c0: PARTY_SEATS.slice(8, 11),
  c2: [PARTY_SEATS[11]],
});
const names24Show = {
  ...partyReveal(SURVEY_SAYS_PROMPT, {
    correctChoiceId: "c1",
    tally: tallyOf(SURVEY_SAYS_PROMPT, NAMES_24_PICKS),
    majorityChoiceIds: ["c1"],
    winnerSeatIds: PARTY_SEATS.slice(2, 8),
    points: Object.fromEntries(PARTY_SEATS.slice(2, 8).map((s) => [s, 1000])),
    surveyCounts: { c0: 1, c1: 7, c2: 1, c3: 0 },
    surveyTotal: 9,
    seatPicks: NAMES_24_PICKS,
  }),
  advanceTimer: FIT_ADVANCE,
} as HotSeatShow;

// ---------------------------------------------------------------------------
// DER-76: Read the Room / Spot the Minority (WYR built from the pre-game survey) and Family Feud boards
// ---------------------------------------------------------------------------

export const READ_ROOM_PROMPT: ShowPrompt = {
  roundId: "a3-1",
  kind: "read_the_room",
  title: "Which way did the family vote? Eat the mystery Tupperware OR lick the airport security bin?",
  body: "Bet on the majority of the pre-game survey",
  choices: [
    { id: "c0", label: "Eat the mystery fridge Tupperware" },
    { id: "c1", label: "Lick the airport security bin" },
  ],
  allowText: false,
};

const memberOf = (seat: string) => {
  const p = [...PLAYERS, ...PARTY_PLAYERS].find((x) => x.memberId === seat);
  return { memberId: seat, name: p?.name ?? seat };
};

/** A Read the Room reveal: `c0Seats` answered the survey with the first side, `c1Seats` with the second. */
export function readRoomReveal(c0Seats: string[], c1Seats: string[], callers: string[], labels = READ_ROOM_PROMPT.choices.map((c) => c.label)): HotSeatShow {
  const total = c0Seats.length + c1Seats.length;
  const p0 = total ? Math.round((c0Seats.length * 100) / total) : 50;
  const prompt = { ...READ_ROOM_PROMPT, choices: READ_ROOM_PROMPT.choices.map((c, i) => ({ ...c, label: labels[i] ?? c.label })) };
  const majority = c0Seats.length === c1Seats.length ? ["c0", "c1"] : c0Seats.length > c1Seats.length ? ["c0"] : ["c1"];
  return revealShow(prompt, {
    tally: prompt.choices.map((c) => ({ choiceId: c.id, label: c.label, count: c.id === "c0" ? callers.length : 0 })),
    majorityChoiceIds: majority,
    winnerSeatIds: callers,
    points: Object.fromEntries(callers.map((s) => [s, 500])),
    seatPicks: picks({ c0: callers }),
    surveySplit: [
      { choiceId: "c0", label: prompt.choices[0].label, count: c0Seats.length, percent: p0, members: c0Seats.map(memberOf) },
      { choiceId: "c1", label: prompt.choices[1].label, count: c1Seats.length, percent: 100 - p0, members: c1Seats.map(memberOf) },
    ],
  });
}

export const readRoomRevealShow = readRoomReveal(["m-nana", "m-pops", "m-derek"], ["m-jess", "m-tio"], ["m-nana", "m-jess"]);

export const SPOT_PROMPT: ShowPrompt = {
  roundId: "a3-4",
  kind: "spot_the_minority",
  title: "Only 2 of you would rather lick the airport bin. Who are they?",
  choices: PLAYERS.slice(0, 4).map(({ memberId, name }, i) => ({ id: `c${i}`, label: name, memberId })),
  allowText: false,
};

/** Nana and Derek were the secret minority; Jess spotted Derek. */
export const spotRevealShow = revealShow(SPOT_PROMPT, {
  tally: SPOT_PROMPT.choices.map((c) => ({ choiceId: c.id, label: c.label, count: c.id === "c2" ? 1 : 0 })),
  majorityChoiceIds: ["c0", "c2"],
  winnerSeatIds: ["m-jess"],
  points: { "m-jess": 500 },
  seatPicks: picks({ c2: ["m-jess"] }),
  surveySplit: [
    { label: "Lick the airport security bin", count: 2, percent: 40, members: ["m-nana", "m-derek"].map(memberOf) },
    { label: "Eat the mystery fridge Tupperware", count: 3, percent: 60, members: ["m-pops", "m-jess", "m-tio"].map(memberOf) },
  ],
});

export const FEUD_PROMPT: ShowPrompt = {
  roundId: "a3-2",
  kind: "family_feud",
  title: "We surveyed the family: name something Uncle Ray always brings to Thanksgiving",
  body: "Top 5 answers on the board",
  choices: [],
  allowText: false,
};

export const FEUD_ANSWERS = [
  { label: "A store-bought pie", points: 38 },
  { label: "His own folding chair", points: 24 },
  { label: "A conspiracy theory", points: 18 },
  { label: "Tupperware he wants back", points: 12 },
  { label: "His new girlfriend", points: 8 },
];

/** A Feud board view (Gold = Nana/Pops/Derek, Coral = Jess/Tío Rob/Ava); `flipped` are 0-based ranks. */
export function feudView(patch: Partial<FeudBoardView> = {}, flipped: number[] = [], answers = FEUD_ANSWERS): FeudBoardView {
  const tiles = answers.map((a, i) => (flipped.includes(i) ? { rank: i + 1, revealed: true, label: a.label, points: a.points } : { rank: i + 1, revealed: false }));
  return {
    stage: "faceoff",
    tiles,
    strikes: 0,
    roundBank: flipped.reduce((n, i) => n + (answers[i]?.points ?? 0), 0),
    teams: { gold: ["m-nana", "m-pops", "m-derek"], coral: ["m-jess", "m-tio", "m-ava"] },
    teamScores: { gold: 0, coral: 0 },
    ...patch,
  };
}

export function feudVoteShow(feud: FeudBoardView, prompt: ShowPrompt = FEUD_PROMPT): HotSeatShow {
  return { ...voteShow(prompt, []), feud } as HotSeatShow;
}

export function feudRevealShow(feud: FeudBoardView, revealData: Partial<RevealData> = {}, prompt: ShowPrompt = FEUD_PROMPT): HotSeatShow {
  return { ...revealShow(prompt, revealData), answeredSeatIds: [], feud } as HotSeatShow;
}

/** 12 players split 7 / 5 on two 60-character survey sides; 5 read the room. */
const SPLIT12_LABELS = [fitMidAnswer("Nana"), fitMidAnswer("Tito")];
const split12Show = (() => {
  const show = readRoomReveal(PARTY_SEATS.slice(0, 7), PARTY_SEATS.slice(7), PARTY_SEATS.filter((_, i) => i % 2 === 0).slice(0, 5), SPLIT12_LABELS);
  return { ...show, answeredSeatIds: PARTY_SEATS, advanceTimer: FIT_ADVANCE } as HotSeatShow;
})();

/** A resolved 6-tile board, every answer the 60-character cap, 12 players on two teams. */
const FEUD6_ANSWERS = [30, 22, 18, 14, 10, 6].map((points, i) => ({ label: wideAnswer(59, i + 1), points }));
const feud6Show = {
  ...feudRevealShow(
    feudView(
      {
        stage: "resolved",
        strikes: 3,
        controlTeam: "gold",
        winnerTeam: "coral",
        authorSeatId: PARTY_SEATS[11],
        authorName: "Otto",
        teams: { gold: PARTY_SEATS.filter((_, i) => i % 2 === 0), coral: PARTY_SEATS.filter((_, i) => i % 2 === 1) },
        teamScores: { gold: 0, coral: 100 },
      },
      [0, 1, 2, 3, 4, 5],
      FEUD6_ANSWERS,
    ),
    { points: Object.fromEntries(PARTY_SEATS.filter((_, i) => i % 2 === 1).map((s) => [s, 1000])) },
    { ...FEUD_PROMPT, title: "We surveyed the family: name something you'd never want to hear your uncle say at the dinner table", body: "Top 6 answers on the board" },
  ),
  advanceTimer: FIT_ADVANCE,
} as HotSeatShow;

const LAST_WORDS = ["Nana", "Tita", "Lolo", "Pops", "Jess", "Tito", "Mimi", "Abby", "Gigi", "Bubba", "Kuya", "Ate"];

/** The worst cases, in the order the fit check renders them. */
export const FIT_CASES: FitCase[] = [
  scenarioCase(
    "long8",
    "12 players, 8 distinct 140-character write-ins plus 2 anonymous survey answers",
    seatsTyping(LAST_WORDS.slice(0, 8).map(fitLongAnswer)),
    ["Hand them a slice of Nana's fruitcake as a bribe", "Ask if they want to come to dinner"],
  ),
  scenarioCase("wide59", "4 distinct `W×59 + digit` write-ins (60 characters of the widest glyph)", seatsTyping([1, 2, 3, 4].map((d) => wideAnswer(59, d)))),
  scenarioCase("wide139", "8 distinct `W×139 + digit` write-ins (140 characters of the widest glyph)", seatsTyping([1, 2, 3, 4, 5, 6, 7, 8].map((d) => wideAnswer(139, d)))),
  scenarioCase("all12", "all 12 players write in, 12 distinct 60-character answers", seatsTyping(LAST_WORDS.map(fitMidAnswer))),
  scenarioCase("same12", "all 12 players send the same 140-character answer", Object.fromEntries(PARTY_SEATS.map((s) => [s, fitLongAnswer("Nana")]))),
  scenarioCase("unbroken", "a 140-character word with no spaces beside 3 short answers", seatsTyping(["Aaaaargh".padEnd(140, "h"), "Bring a pie", "Hide in the car", "Blame the GPS lady"])),
  scenarioCase("cjk", "4 CJK write-ins of 60 characters each", seatsTyping([0, 1, 2, 3].map(cjkAnswer))),
  scenarioCase("rtl", "Arabic (RTL) write-ins: `مرحبا 123!` plus three 140-code-point sentences", seatsTyping([RTL_SHORT, rtlAnswer(0), rtlAnswer(1), rtlAnswer(2)])),
  scenarioCase("emoji", "8 emoji-heavy 140-code-point write-ins (ZWJ families, flags, skin tones)", seatsTyping([0, 1, 2, 3, 4, 5, 6, 7].map(emojiAnswer))),
  {
    id: "names24",
    what: "Survey Says!: two players with 24-character names pick the same answer",
    show: names24Show,
    snapshot: partySnapshotNamed(names24Show, NAMES_24),
    writers: {},
    anonymous: [],
    longNames: Object.keys(NAMES_24),
  },
  {
    id: "split12",
    what: "Read the Room: 12 players split 7 / 5 on two 60-character survey sides, 5 read the room",
    show: split12Show,
    snapshot: makePartySnapshot(split12Show),
    writers: {},
    anonymous: [],
  },
  {
    id: "feud6",
    what: "Family Feud: a resolved 6-tile board, every answer `W×59 + digit`, two 6-player teams",
    show: feud6Show,
    snapshot: makePartySnapshot(feud6Show),
    writers: {},
    anonymous: [],
    scores: false,
  },
];

// ---------------------------------------------------------------------------
// DER-77 Personal Jeopardy
// ---------------------------------------------------------------------------

export const JEOPARDY_PROMPT: ShowPrompt = {
  roundId: "a3-10",
  kind: "personal_jeopardy",
  title: "Personal Jeopardy",
  body: "Every clue is about someone in this room",
  choices: [],
  allowText: false,
};

export const JEOPARDY_TITLES = ["Who Said It?", "Photo Receipts", "2026 Receipts", "Pop Culture Throwback"];

export const JEOPARDY_PHOTO = { mediaId: "med-1", kind: "photo" as const, url: "/api/gm/media/med-1/file" };

/** A fresh 4 × 3 board (Gold = Nana/Pops/Derek, Coral = Jess/Tío Rob/Ava), Gold to pick; `patch` overrides. */
export function jeopardyView(patch: Partial<JeopardyPublicState> = {}, titles = JEOPARDY_TITLES): JeopardyPublicState {
  return {
    phase: "board",
    categories: titles.map((title) => ({ title, clues: [200, 400, 600].map((value) => ({ value, solved: false })) })),
    pickingTeam: "gold",
    cluesLeft: titles.length * 3,
    teams: { gold: ["m-nana", "m-pops", "m-derek"], coral: ["m-jess", "m-tio", "m-ava"] },
    teamScores: { gold: 0, coral: 0 },
    ...patch,
  };
}

/** The open Photo Receipts 400 clue, reps Nana (Gold) vs Jess (Coral). */
export const JEOPARDY_ACTIVE_PHOTO: JeopardyActiveClue = {
  category: 1,
  row: 1,
  categoryTitle: "Photo Receipts",
  value: 400,
  clue: "Whose 2026 photo is this, and what's the story?",
  media: JEOPARDY_PHOTO,
  clueSeq: 2,
};

/** The open Who Said It? 200 clue (no photo). */
export const JEOPARDY_ACTIVE_QUOTE: JeopardyActiveClue = {
  category: 0,
  row: 0,
  categoryTitle: "Who Said It?",
  value: 200,
  clue: "Who said “I'm not lost, I'm taking the scenic route” on the way to the reunion?",
  clueSeq: 1,
};

export const JEOPARDY_REPS = { faceoffGoldSeatId: "m-nana", faceoffCoralSeatId: "m-jess" };

export function jeopardyVoteShow(jeopardy: JeopardyPublicState, prompt: ShowPrompt = JEOPARDY_PROMPT): HotSeatShow {
  return { ...voteShow(prompt, []), roundIndex: 10, jeopardy } as HotSeatShow;
}

export function jeopardyRevealShow(jeopardy: JeopardyPublicState, revealData: Partial<RevealData> = {}, prompt: ShowPrompt = JEOPARDY_PROMPT): HotSeatShow {
  return { ...revealShow(prompt, revealData), roundIndex: 10, answeredSeatIds: [], jeopardy } as HotSeatShow;
}

/** `/ws/gm`'s answer key for `jeopardyView()`: every clue is about someone; Photo Receipts 400 is Pops' photo. */
export function jeopardyHostBoard(view: JeopardyPublicState = jeopardyView(), active?: { category: number; row: number }): JeopardyHostBoard {
  const subjects: Array<[string, string]> = [
    ["m-pops", "Pops"],
    ["m-ava", "Ava"],
    ["m-tio", "Tío Rob"],
  ];
  return {
    categories: view.categories.map((c, ci) => ({
      title: c.title,
      clues: c.clues.map((sq, row) => {
        const [subjectSeatId, subjectName] = subjects[(ci + row) % subjects.length]!;
        const photo = ci === 1 && row === 1;
        return {
          value: sq.value,
          clue: photo ? JEOPARDY_ACTIVE_PHOTO.clue : `${c.title} for ${sq.value}`,
          answer: photo ? "Pops: “Caught the biggest bass at the lake”" : `${subjectName} did it`,
          subjectSeatId: photo ? "m-pops" : subjectSeatId,
          subjectName: photo ? "Pops" : subjectName,
          media: photo ? JEOPARDY_PHOTO : undefined,
          solved: sq.solved,
        };
      }),
    })),
    activeCategory: active?.category,
    activeRow: active?.row,
  };
}

/**
 * DER-77 Jeopardy fit cases (separate from `FIT_CASES`, which the hotseat-fit journey walks): the server's caps are a
 * 220-character clue and a 160-character answer, and a name is at most 24 characters.
 */
const JP_LONG_NAMES = { [PARTY_SEATS[0]]: wideAnswer(23, 1), [PARTY_SEATS[1]]: wideAnswer(23, 2) };
const JP_PARTY_TEAMS = { gold: PARTY_SEATS.filter((_, i) => i % 2 === 0), coral: PARTY_SEATS.filter((_, i) => i % 2 === 1) };
const JP_WORST_TITLES = ["Pop Culture Throwback", "Rewind Rumble Lore", "Family Grab Bag", "Survey Secrets"];

export interface JeopardyFitCase {
  id: string;
  what: string;
  view: JeopardyPublicState;
  /** Seat → display name (24-character worst cases). */
  names: Record<string, string>;
}

const jpSolvedBoard = (titles: string[]) =>
  titles.map((title, ci) => ({ title, clues: [200, 400, 600].map((value, row) => ({ value, solved: true, winnerTeam: (ci + row) % 3 === 2 ? undefined : (ci + row) % 2 ? ("coral" as const) : ("gold" as const) })) }));

export const JEOPARDY_FIT_CASES: JeopardyFitCase[] = [
  {
    id: "jp-board",
    what: "a fresh 4 × 3 board with the longest category titles",
    view: jeopardyView({ teams: JP_PARTY_TEAMS }, JP_WORST_TITLES),
    names: JP_LONG_NAMES,
  },
  {
    id: "jp-photo-revealed",
    what: "a 220-character `W` clue beside a photo, revealed with a 160-character `W` answer won by a 24-character name",
    view: jeopardyView(
      {
        phase: "revealed",
        active: { ...JEOPARDY_ACTIVE_PHOTO, categoryTitle: "Pop Culture Throwback", clue: wideAnswer(219, 1), value: 600 },
        revealedAnswer: wideAnswer(159, 2),
        lastResult: { winnerTeam: "coral", seatId: PARTY_SEATS[1], value: 600 },
        teams: JP_PARTY_TEAMS,
        teamScores: { gold: 9999, coral: 9999 },
      },
      JP_WORST_TITLES,
    ),
    names: JP_LONG_NAMES,
  },
  {
    id: "jp-plain-rebound",
    what: "a 220-character `W` clue (no photo) on the rebound, 24-character reps",
    view: jeopardyView(
      {
        phase: "rebound",
        active: { ...JEOPARDY_ACTIVE_QUOTE, clue: wideAnswer(219, 3) },
        faceoffGoldSeatId: PARTY_SEATS[0],
        faceoffCoralSeatId: PARTY_SEATS[1],
        buzzedSeatId: PARTY_SEATS[1],
        buzzedTeam: "coral",
        triedTeams: ["gold"],
        teams: JP_PARTY_TEAMS,
      },
      JP_WORST_TITLES,
    ),
    names: JP_LONG_NAMES,
  },
  {
    id: "jp-photo-answering",
    what: "a 220-character `W` clue beside a photo while a 24-character rep answers",
    view: jeopardyView(
      {
        phase: "answering",
        active: { ...JEOPARDY_ACTIVE_PHOTO, clue: wideAnswer(219, 4) },
        faceoffGoldSeatId: PARTY_SEATS[0],
        faceoffCoralSeatId: PARTY_SEATS[1],
        buzzedSeatId: PARTY_SEATS[0],
        buzzedTeam: "gold",
        teams: JP_PARTY_TEAMS,
      },
      JP_WORST_TITLES,
    ),
    names: JP_LONG_NAMES,
  },
  {
    id: "jp-done",
    what: "the revealed board: every square solved, the final note",
    view: jeopardyView({ phase: "done", categories: jpSolvedBoard(JP_WORST_TITLES), cluesLeft: 0, teams: JP_PARTY_TEAMS, teamScores: { gold: 2400, coral: 2600 } }),
    names: JP_LONG_NAMES,
  },
];

/** The worst final note ("Team X wins Personal Jeopardy, A to B!"). */
export const JEOPARDY_WORST_NOTE = "Team Coral wins Personal Jeopardy, 99999 to 99998!";
