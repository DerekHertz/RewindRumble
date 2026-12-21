/** Test-only fixtures for the act modules: a three-seat room and Act 1 / Act 2 show states. */
import type { LobbyPlayer, LobbySnapshot, RevealData, ShowPrompt, ShowStateSnapshot } from "@rewind-rumble/protocol";

const player = (memberId: string, name: string, connected = true): LobbyPlayer => ({
  memberId,
  name,
  isGuest: false,
  avatar: { bodyColor: "sky", hat: "none" } as LobbyPlayer["avatar"],
  connected,
  connectedAt: connected ? "2026-12-02T00:00:00Z" : null,
  tootCooldownUntilMs: 0,
  occupant: 1,
});

export function room(showState: ShowStateSnapshot): LobbySnapshot {
  return {
    eventTitle: "Demo Family",
    year: 2026,
    phase: "act-1-receipts",
    paused: false,
    tvMuted: false,
    qrSnapped: false,
    roomVersion: 0,
    pauseVersion: 0,
    joinUrl: "http://10.0.0.2:3001/play",
    players: [player("m-mia", "Mia"), player("m-jo", "Grandma Jo"), player("m-sam", "Sam"), player("m-off", "Uncle Ray", false)],
    rosterChoices: [],
    showState,
  };
}

export const prompt = (over: Partial<ShowPrompt> = {}): ShowPrompt => ({
  roundId: "a1-0",
  kind: "who_submitted",
  title: "Who sent in this photo?",
  choices: [
    { id: "c0", label: "Mia", memberId: "m-mia" },
    { id: "c1", label: "Grandma Jo", memberId: "m-jo" },
    { id: "c2", label: "Sam", memberId: "m-sam" },
  ],
  allowText: false,
  ...over,
});

export const reveal = (over: Partial<RevealData> = {}): RevealData => ({
  correctChoiceId: "c1",
  tally: [
    { choiceId: "c0", label: "Mia", count: 1 },
    { choiceId: "c1", label: "Grandma Jo", count: 2 },
    { choiceId: "c2", label: "Sam", count: 0 },
  ],
  customAnswers: [],
  textAnswers: [],
  majorityChoiceIds: ["c1"],
  winnerSeatIds: ["m-sam"],
  points: { "m-sam": 1100, "m-mia": 1000 },
  seatPicks: {},
  ...over,
});

export const act1Prompt = (answeredSeatIds: string[] = ["m-mia", "m-jo"], p = prompt()): ShowStateSnapshot => ({
  phase: "act1_receipts",
  step: "prompt",
  roundIndex: 1,
  totalRounds: 5,
  prompt: p,
  answeredSeatIds,
  version: 4,
  scores: {},
});

export const act1Reveal = (r = reveal()): ShowStateSnapshot => ({
  phase: "act1_receipts",
  step: "reveal",
  roundIndex: 1,
  totalRounds: 5,
  prompt: prompt(),
  answeredSeatIds: ["m-mia", "m-jo", "m-sam"],
  revealData: r,
  version: 5,
  scores: { "m-sam": 1100, "m-mia": 1000 },
});

export const act1Intro = (): ShowStateSnapshot => ({ phase: "act1_receipts", step: "intro", roundIndex: 0, totalRounds: 5, answeredSeatIds: [], version: 3, scores: {} });

export const act2Frozen = (p: Partial<ShowPrompt> = {}): ShowStateSnapshot => ({
  phase: "act2_freeze_frame",
  step: "frozen",
  sentence: { stage: "writing", maxChars: 140, submittedSeatIds: [], votedSeatIds: [], entries: [] },
  roundIndex: 0,
  totalRounds: 3,
  prompt: prompt({ roundId: "a2-0", kind: "freeze_frame", title: "What happens next?", allowText: false, choices: [], ...p }),
  answeredSeatIds: [],
  version: 9,
  scores: {},
});

export const act2Reveal = (p: Partial<ShowPrompt> = {}): ShowStateSnapshot => ({
  phase: "act2_freeze_frame",
  step: "unfrozen_reveal",
  sentence: { stage: "revealed", submittedSeatIds: ["m-jo"], votedSeatIds: ["m-mia"],
    entries: [{ id: "e0", number: 1, seatId: "m-jo", name: "Jo", votes: 1, crowned: true, text: "The dog steals the cake" }] },
  roundIndex: 0,
  totalRounds: 3,
  prompt: prompt({ roundId: "a2-0", kind: "freeze_frame", title: "What happens next?", allowText: false, choices: [], ...p }),
  answeredSeatIds: ["m-mia"],
  revealData: reveal({ note: "Clip from Jo", correctChoiceId: undefined, majorityChoiceIds: [], textAnswers: [{ seatId: "m-jo", text: "The dog steals the cake" }] }),
  version: 10,
  scores: {},
});
