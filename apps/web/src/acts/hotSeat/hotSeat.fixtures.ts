/** Demo Act 3 states for tests and visual previews (never imported by the app). */
import type { AvatarConfig, LobbyPlayer, LobbySnapshot, RevealData, ShowPrompt } from "@rewind-rumble/protocol";
import type { HotSeatShow, HotSeatReactionBurst } from "./types";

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
}));

export function makeSnapshot(show: HotSeatShow): LobbySnapshot {
  return {
    eventTitle: "Rewind Rumble",
    year: 2026,
    phase: "act-3-survey",
    paused: false,
    tvMuted: false,
    qrSnapped: false,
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
});

export const mostLikelyReveal = revealShow(MOST_LIKELY_PROMPT, {
  tally: MOST_LIKELY_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [0, 3, 1, 0, 1, 0][i] ?? 0 })),
  surveyTally: MOST_LIKELY_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [1, 6, 1, 0, 0, 1][i] ?? 0 })),
  majorityChoiceIds: ["c1"],
  winnerSeatIds: ["m-nana", "m-derek", "m-jess"],
  points: { "m-nana": 500, "m-derek": 500, "m-jess": 500 },
  note: "Pops is in the Hot Seat!",
});

export const mostLikelyTie = revealShow(MOST_LIKELY_PROMPT, {
  tally: MOST_LIKELY_PROMPT.choices.map((c, i) => ({ choiceId: c.id, label: c.label, count: [2, 2, 0, 0, 1, 0][i] ?? 0 })),
  majorityChoiceIds: ["c0", "c1"],
  winnerSeatIds: ["m-derek"],
  points: {},
  alreadyScored: true,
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

/** PR #92 review 2: two valid Survey Says! answers, 88 and 93 characters long (the cap is 140), that tie for #1. */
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
