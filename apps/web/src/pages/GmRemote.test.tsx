import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HostCues, ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { act1Intro, act1Prompt, act1Reveal, prompt, room } from "../acts/receipts/testFixtures";
import { cuesFor } from "../lib/roomSocket";
import { FeudHostPanel, guestDraftView, JeopardyHostPanel } from "./GmRemote";
import { feudView, feudVoteShow, JEOPARDY_ACTIVE_QUOTE, JEOPARDY_REPS, jeopardyView, makeSnapshot, voteShow, WYR_PROMPT } from "../acts/hotSeat/hotSeat.fixtures";
import { advanceControls, answeredCount, bingoSteps, crewSkips, goalWalkControls, MISSION_STALL_HINT, MISSION_STALL_MS, MissionStallCue, missionStalled, autoAdvanceToggle, bingoMessage, createHostSender, createPaceGate, gatedJudge, HostCueCard, IN_FLIGHT_MS, PACE_BURST_GAP_MS, PACE_LOCK_MS, liveAnswerGroups, paceButtons, roundProgress, ShowProducer, tapAdvancePause, timerControls, TIMER_EXTEND_MS } from "./GmRemote";

const lobby: ShowStateSnapshot = { phase: "lobby", step: "idle", version: 2, scores: {} };

const cues = (over: Partial<HostCues> = {}): HostCues => ({
  version: 4,
  phase: "act1_receipts",
  step: "prompt",
  roundId: "a1-0",
  correctChoiceId: "c1",
  correctLabel: "Grandma Jo",
  liveAnswers: [
    { seatId: "m-mia", answer: { kind: "choice", choiceId: "c1" } },
    { seatId: "m-sam", answer: { kind: "choice", choiceId: "c0" } },
    { seatId: "m-jo", answer: { kind: "choice", choiceId: "c1" } },
  ],
  bingoDoneCells: [],
  nextHint: "Next: reveal the answer",
  ...over,
});

const bingoShow: ShowStateSnapshot = {
  phase: "act5_wrapped_bingo",
  step: "bingo_spotlight",
  bingoSpotlight: {
    memberIndex: 1,
    totalMembers: 4,
    memberId: "m-jo",
    memberName: "Grandma Jo",
    cells: Array.from({ length: 25 }, (_, index) => ({ index, text: `Goal ${index + 1}`, state: index === 3 ? "done" : "hidden", ...(index === 12 ? { freeSpace: true as const } : {}) })),
    spotlightCell: 3,
    revealedLines: 1,
    reactions: {},
  },
  version: 31,
  scores: {},
};

const act4 = (step: "stage1_switchboard" | "stage2_vault_launch" | "launched"): ShowStateSnapshot => ({
  phase: "act4_save_2026",
  step,
  coopState: {
    orders: [],
    missionVisit: 0,
    fuel: 0,
    fuelTarget: 100,
    tasksDone: 0,
    tasksMissed: 0,
    tasksToFill: 6,
    tank: "filling",
    controls: [],
    power: 60,
    stability: 80,
    switchboardCleared: false,
    switchboardForced: false,
    vaultCharge: 12,
    vaultTarget: 40,
    vaultCharged: false,
    launched: false,
    launchForced: false,
    contributorSeatIds: [],
  },
  version: 20,
  scores: {},
});

const producer = (show: ShowStateSnapshot, c: HostCues | null = null) =>
  renderToStaticMarkup(<ShowProducer show={show} cues={c} room={room(show)} sendShow={() => true} />);

describe("D-24 GM timer controls", () => {
  it("offers Pause/Resume and +15s only while a round countdown exists, echoing expectVersion", () => {
    expect(timerControls(act1Intro())).toBeNull();
    const open = { ...act1Prompt(), roundTimer: { totalMs: 45_000, remainingMs: 30_000, paused: false } } as ShowStateSnapshot;
    const c = timerControls(open)!;
    expect(c.paused).toBe(false);
    expect(c.pause).toEqual({ type: "show-timer-pause", paused: true, expectVersion: open.version });
    expect(c.extend).toEqual({ type: "show-timer-extend", addMs: TIMER_EXTEND_MS, expectVersion: open.version });
    const paused = { ...open, roundTimer: { ...open.roundTimer!, paused: true } } as ShowStateSnapshot;
    expect(timerControls(paused)!.pause).toMatchObject({ paused: false });
    const html = producer(open);
    expect(html).toContain('data-testid="gm-timer-pause"');
    expect(html).toContain('data-testid="gm-timer-extend"');
    expect(html).toContain('data-testid="round-timer"');
  });

  it("keeps Pause and +15s enabled through the ALL IN! beat, so the host can hold or extend the auto-reveal", () => {
    const allIn = { ...act1Prompt(), roundTimer: { totalMs: 45_000, remainingMs: 1_500, paused: false, allIn: true } } as ShowStateSnapshot;
    const c = timerControls(allIn)!;
    expect(c.pause).toEqual({ type: "show-timer-pause", paused: true, expectVersion: allIn.version });
    expect(c.extend).toMatchObject({ type: "show-timer-extend", addMs: TIMER_EXTEND_MS });
    const html = producer(allIn);
    for (const id of ["gm-timer-pause", "gm-timer-extend"]) {
      const button = html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0];
      expect(button, id).toBeDefined();
      expect(button).not.toMatch(/\sdisabled/);
    }
    expect(timerControls(act1Reveal())).toBeNull();
  });
});

describe("D-29 GM auto-advance controls", () => {
  const counting = (paused = false) =>
    ({ ...act1Reveal(), autoAdvance: true, advanceTimer: { totalMs: 7_000, remainingMs: 6_000, paused } }) as ShowStateSnapshot;

  it("shows the reveal countdown with a version-guarded Pause/Resume and a NEXT NOW that jumps the queue", () => {
    expect(advanceControls(act1Reveal())).toBeNull();
    const show = counting();
    expect(advanceControls(show)).toEqual({ paused: false, pause: { type: "show-timer-pause", paused: true, expectVersion: show.version }, resumeRoom: null });
    expect(advanceControls(counting(true))!.pause).toMatchObject({ paused: false });
    const [next] = paceButtons(show);
    expect(next).toMatchObject({ id: "next", label: "NEXT NOW →", msg: { type: "show-next", expectVersion: show.version } });
    expect(paceButtons(counting(true))[0].label).toBe("NEXT →");
    const html = producer(show);
    expect(html).toContain('data-testid="gm-advance-pause"');
    expect(html).toContain('data-testid="advance-countdown"');
    expect(html).toContain("Next in 6s…");
    expect(producer(counting(true))).toContain("Paused");
  });

  it("Resume while the whole room is paused also lifts the room pause, so the countdown really resumes", () => {
    // The room-wide pause holds the countdown (`paused: true`) without a show-level pause to undo.
    const held = counting(true);
    const controls = advanceControls(held, true)!;
    expect(controls.resumeRoom).toEqual({ type: "set-paused", paused: false });
    const sent: unknown[] = [];
    tapAdvancePause(controls, (m) => sent.push(m) > 0, (m) => sent.push(m) > 0);
    expect(sent).toEqual([{ type: "show-timer-pause", paused: false, expectVersion: held.version }, { type: "set-paused", paused: false }]);
    // Pausing a running countdown, or resuming one the room does not hold, never touches the room pause.
    expect(advanceControls(counting(false), true)!.resumeRoom).toBeNull();
    expect(advanceControls(held, false)!.resumeRoom).toBeNull();
    const only: unknown[] = [];
    tapAdvancePause(advanceControls(held, false)!, (m) => only.push(m) > 0, (m) => only.push(m) > 0);
    expect(only).toEqual([{ type: "show-timer-pause", paused: false, expectVersion: held.version }]);
  });

  it("RR_REVEAL_ADVANCE_MS=0 (server reports autoAdvance false): the remote never claims Auto-advance: On", () => {
    const disabled = { ...act1Reveal(), autoAdvance: false } as ShowStateSnapshot;
    const html = producer(disabled);
    expect(html).toContain("Auto-advance: Off");
    expect(html).not.toContain("Auto-advance: On");
    expect(html).not.toContain('data-testid="gm-advance"');
  });

  it("the Auto-advance switch flips the server toggle (on by default, also for older servers)", () => {
    expect(autoAdvanceToggle(act1Reveal())).toEqual({ enabled: true, msg: { type: "show-set-auto-advance", enabled: false } });
    const off = { ...act1Reveal(), autoAdvance: false } as ShowStateSnapshot;
    expect(autoAdvanceToggle(off)).toEqual({ enabled: false, msg: { type: "show-set-auto-advance", enabled: true } });
    const html = producer(off);
    expect(html).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="false"[^>]*data-testid="gm-auto-advance"/);
    expect(html).toContain("Auto-advance: Off");
    expect(producer(lobby)).not.toContain("gm-auto-advance");
  });
});

describe("paceButtons (host pacing)", () => {
  it("PR #164: the lobby's START SHOW echoes the version, so a late tap can't replace a run another remote started", () => {
    expect(paceButtons(lobby)).toEqual([expect.objectContaining({ id: "start", label: "🚀 START SHOW", msg: { type: "show-start", expectVersion: lobby.version } })]);
  });

  it("an open round: REVEAL first, SKIP second, both echoing the show version", () => {
    const [reveal, skip] = paceButtons(act1Prompt());
    expect(reveal).toMatchObject({ id: "reveal", primary: true, msg: { type: "show-reveal", expectVersion: 4 } });
    expect(skip).toMatchObject({ id: "skip", primary: false, msg: { type: "show-skip", expectVersion: 4 } });
  });

  it("intros and reveals advance with NEXT", () => {
    expect(paceButtons(act1Intro())[0]).toMatchObject({ id: "next", msg: { type: "show-next", expectVersion: 3 } });
    expect(paceButtons(act1Reveal())[0]).toMatchObject({ id: "next", msg: { type: "show-next", expectVersion: 5 } });
  });

  it("Act 2's frozen clip is released with UNFREEZE CLIP!", () => {
    const frozen = { ...act1Prompt(), phase: "act2_freeze_frame", step: "frozen", version: 12 } as ShowStateSnapshot;
    const writing = { ...frozen, sentence: { stage: "writing", submittedSeatIds: ["a", "b"], votedSeatIds: [], entries: [] } } as ShowStateSnapshot;
    expect(paceButtons(writing)[0]).toMatchObject({ label: "🗳️ START VOTING", msg: { type: "show-unfreeze", expectVersion: 12 } });
    expect(paceButtons(frozen)[0]).toMatchObject({ id: "unfreeze", label: "▶ UNFREEZE CLIP!", msg: { type: "show-unfreeze", expectVersion: 12 } });
  });

  it("Act 4's two stages are driven by FORCE LAUNCH (double tap acts once); the launch moves on with NEXT", () => {
    expect(paceButtons(act4("stage1_switchboard"))[0]).toMatchObject({ id: "force-launch", msg: { type: "show-force-launch", expectVersion: 20 } });
    expect(paceButtons(act4("stage2_vault_launch"))[0]).toMatchObject({ id: "force-launch", msg: { type: "show-force-launch", expectVersion: 20 } });
    expect(paceButtons(act4("launched"))[0]).toMatchObject({ id: "next" });
  });

  it("the finale only wraps up (no skip)", () => {
    const podium: ShowStateSnapshot = { phase: "finale_awards", step: "podium", awards: [], personalAwards: {}, version: 40, scores: {} };
    expect(paceButtons(podium)).toEqual([expect.objectContaining({ id: "next", msg: { type: "show-next", expectVersion: 40 } })]);
  });

  it("every paced command carries expectVersion", () => {
    for (const show of [act1Intro(), act1Prompt(), act1Reveal(), act4("stage1_switchboard"), bingoShow]) {
      for (const b of paceButtons(show)) expect(b.msg).toHaveProperty("expectVersion", show.version);
    }
  });
});

describe("Goal Bingo controls", () => {
  it("builds versioned show-bingo-action messages", () => {
    expect(bingoMessage({ action: "stamp_all" }, 9)).toEqual({ type: "show-bingo-action", action: "stamp_all", expectVersion: 9 });
    expect(bingoMessage({ action: "next_member" }, 9)).toEqual({ type: "show-bingo-action", action: "next_member", expectVersion: 9 });
    expect(bingoMessage({ action: "spotlight_cell", cellIndex: 7 }, 9)).toEqual({ type: "show-bingo-action", action: "spotlight_cell", cellIndex: 7, expectVersion: 9 });
  });

  it("DER-111: Next Row and Stamp All step the walk at the shown version, and go once every goal is shown", () => {
    const steps = bingoSteps(bingoShow as Extract<ShowStateSnapshot, { step: "bingo_spotlight" }>);
    expect(steps.nextRow).toEqual({ type: "show-bingo-action", action: "stamp_next", expectVersion: 31 });
    expect(steps.stampAll).toEqual({ type: "show-bingo-action", action: "stamp_all", expectVersion: 31 });
    const spot = (bingoShow as Extract<ShowStateSnapshot, { step: "bingo_spotlight" }>).bingoSpotlight;
    const allShown = { ...bingoShow, bingoSpotlight: { ...spot, cells: spot.cells.map((c) => (c.freeSpace ? c : { ...c, state: "not_done" as const })) } } as Extract<ShowStateSnapshot, { step: "bingo_spotlight" }>;
    expect(bingoSteps(allShown).nextRow).toBeNull();
    expect(bingoSteps(allShown).stampAll).toBeNull();
    expect(bingoSteps(allShown).nextMember).toEqual({ type: "show-bingo-action", action: "next_member", expectVersion: 31 });
  });

  it("DER-111: shows the goal walk's next row and holds it with the versioned timer pause", () => {
    expect(goalWalkControls(bingoShow)).toBeNull();
    const walking = { ...bingoShow, goalWalk: { nextRow: 1, left: 4, timer: { totalMs: 2500, remainingMs: 1200, paused: false } } } as ShowStateSnapshot;
    expect(goalWalkControls(walking)).toEqual({ paused: false, pause: { type: "show-timer-pause", paused: true, expectVersion: 31 }, line: "Row 2 next · 4 rows to go" });
    const html = producer(walking, cues({ version: 31, phase: "act5_wrapped_bingo", step: "bingo_spotlight", roundId: undefined, liveAnswers: [], bingoDoneCells: [3] }));
    expect(html).toContain('data-testid="gm-goal-walk"');
    expect(html).toContain("⏸ Hold walk");
    expect(html).toContain("Next Row ⏬");
  });

  it("renders the stamp / next buttons and a 5×5 grid that marks the host's done cells", () => {
    const html = producer(bingoShow, cues({ version: 31, phase: "act5_wrapped_bingo", step: "bingo_spotlight", roundId: undefined, liveAnswers: [], bingoDoneCells: [3, 8] }));
    expect(html).toContain("Stamp All Done ✓");
    expect(html).toContain("Next Family Member →");
    expect(html.match(/data-cell="/g)).toHaveLength(25);
    expect(html.match(/rr-gm-bingo-cell[^"]*is-done/g)).toHaveLength(2);
    expect(html).toMatch(/is-spot" data-cell="3"/);
    expect(html).toContain("Card 2/4");
  });

  it("the grid only appears on the spotlight step", () => {
    expect(producer(act1Prompt())).not.toContain('data-testid="gm-bingo"');
  });

  it("#113: through Act 5, says plainly when no goal cards were uploaded and Goal Bingo will be skipped", () => {
    const act5 = (bingoCards: number): ShowStateSnapshot => ({ phase: "act5_wrapped_bingo", step: "intro", roundIndex: 0, totalRounds: 3, answeredSeatIds: [], bingoCards, version: 40, scores: {} });
    const none = producer(act5(0));
    expect(none).toContain('data-testid="gm-bingo-skipped"');
    expect(none).toContain("No goal cards uploaded. Goal Bingo will be skipped.");
    expect(none).toContain("GM Studio");
    expect(none, "r1: cards added now only count from the next show").toContain("next show");
    expect(producer(act5(3))).not.toContain("gm-bingo-skipped");
    expect(producer(act1Prompt())).not.toContain("gm-bingo-skipped");
  });
});

describe("ShowProducer", () => {
  it("lobby: START SHOW and the jumper, no answer key and no reset", () => {
    const html = producer(lobby);
    expect(html).toContain("🚀 START SHOW");
    expect(html).not.toContain("gm-host-cues");
    expect(html).not.toContain("Back to Lobby");
    expect(html.match(/data-jump="/g)).toHaveLength(7);
    expect(html).toMatch(/aria-current="step" disabled="" title="Lobby" data-jump="lobby"/);
  });

  it("open round: title, step, Round 2/5, live answered count, hint and the reset button", () => {
    const html = producer(act1Prompt(["m-mia", "m-jo"]), cues());
    expect(html).toContain("Act 1 · Receipts!");
    expect(html).toContain(">Answering<");
    expect(html).toContain("Round 2/5");
    expect(html).toContain("2 / 3 answered");
    expect(html).toContain("Next: reveal the answer");
    expect(html).toContain("🎉 REVEAL");
    expect(html).toContain("Back to Lobby");
  });

  it("Act 4 shows the co-op meters and FORCE LAUNCH", () => {
    const html = producer(act4("stage2_vault_launch"));
    expect(html).toContain("Vault 12/40");
    expect(html).toContain("⚡ FORCE LAUNCH");
  });

  it("#112 Shared Orders: the co-op chip reads fuel and squad tasks, not the old Power/Stability gauges", () => {
    const show = act4("stage1_switchboard");
    if (show.phase !== "act4_save_2026") throw new Error("act4 fixture");
    Object.assign(show.coopState, { fuel: 42, tasksDone: 5, tasksToFill: 12, tasksMissed: 1 });
    const html = producer(show);
    expect(html).toContain("Fuel 42% · 5/12 synced · 1 sputtered");
    expect(html).not.toMatch(/Power|Stability/);
  });

  it("#98: the co-op chip reads the tank state: held names who it waits on, full never asks for more tasks", () => {
    const chip = (over: Record<string, unknown>) => {
      const show = act4("stage1_switchboard");
      if (show.phase !== "act4_save_2026") throw new Error("act4 fixture");
      Object.assign(show.coopState, { tasksMissed: 0, ...over });
      return producer(show);
    };
    const nana = [{ seatId: "nana", name: "Nana" }];
    expect(chip({ tank: "filling", fuel: 99, tasksDone: 13, tasksToFill: 12, tasksMissed: 3, waitingOn: nana })).toContain("Fuel 99% · 13/12 synced · 3 sputtered");
    const held = chip({ tank: "held", fuel: 99, tasksDone: 12, tasksToFill: 12, waitingOn: nana });
    expect(held).toContain("Fuel in · waiting on 1 phone · 12 synced");
    const full = chip({ tank: "full", fuel: 100, advancing: true, tasksDone: 12, tasksToFill: 13 });
    expect(full).toContain("Tank full! · 12 synced · 0 sputtered");
    expect(full).not.toContain("12/13");
  });
});

describe("#95 Mission Control crew skips", () => {
  const mc = (over: Record<string, unknown> = {}, step: "stage1_switchboard" | "stage2_vault_launch" = "stage1_switchboard") => {
    const show = act4(step);
    if (show.phase !== "act4_save_2026") throw new Error("act4 fixture");
    Object.assign(show.coopState, { fuel: 99, ...over });
    return show;
  };
  const waitingOn = [
    { seatId: "nana", name: "Nana" },
    { seatId: "cy", name: "Cy", offline: true },
  ];

  it("lists every phone the tank waits on with a Skip that excuses that seat", () => {
    expect(crewSkips(mc({ waitingOn }))).toEqual([
      { seatId: "nana", name: "Nana", owes: "no order win yet", msg: { type: "show-coop-excuse", seatId: "nana" } },
      { seatId: "cy", name: "Cy", owes: "no order win yet · offline", msg: { type: "show-coop-excuse", seatId: "cy" } },
    ]);
    const html = producer(mc({ waitingOn }));
    expect(html).toContain('data-testid="gm-crew-waiting"');
    expect(html).toContain("Waiting on 2 phones to play their part");
    expect(html).toContain('aria-label="Skip Nana: stop waiting on them"');
  });

  it("has nothing to skip once everyone played, the tank is full, or off the switchboard", () => {
    expect(crewSkips(mc())).toEqual([]);
    expect(crewSkips(mc({ waitingOn, tank: "full", advancing: true }))).toEqual([]);
    expect(crewSkips(mc({ waitingOn }, "stage2_vault_launch"))).toEqual([]);
    expect(crewSkips(act1Intro())).toEqual([]);
    expect(producer(mc())).not.toContain("gm-crew-waiting");
  });
});

describe("D-30 Mission Control stall cue", () => {
  const mc = (over: Record<string, unknown> = {}) => {
    const show = act4("stage1_switchboard");
    if (show.phase !== "act4_save_2026") throw new Error("act4 fixture");
    Object.assign(show.coopState, { fuel: 40, missionVisit: 1_764_000_000_000, ...over });
    return show;
  };

  it("nudges the host toward Force after about 2 minutes without a full tank", () => {
    expect(MISSION_STALL_MS).toBe(120_000);
    expect(missionStalled(mc(), 1000, 1000 + MISSION_STALL_MS - 1)).toBe(false);
    expect(missionStalled(mc(), 1000, 1000 + MISSION_STALL_MS)).toBe(true);
    expect(missionStalled(mc(), null, 10 * MISSION_STALL_MS)).toBe(false);
  });

  it("stays quiet once the tank is full, on the vault, or anywhere else", () => {
    const late = 1000 + MISSION_STALL_MS;
    expect(missionStalled(mc({ fuel: 100 }), 1000, late)).toBe(false);
    expect(missionStalled(mc({ advancing: true }), 1000, late)).toBe(false);
    expect(missionStalled(mc({ switchboardCleared: true }), 1000, late)).toBe(false);
    expect(missionStalled(act4("stage2_vault_launch"), 1000, late)).toBe(false);
    expect(missionStalled(act1Intro(), 1000, late)).toBe(false);
  });

  it("reads plainly on the remote, and the producer has no cue the moment the stage opens", () => {
    expect(MISSION_STALL_HINT).toBe("Room is struggling — press Force to move on");
    expect(renderToStaticMarkup(<MissionStallCue />)).toContain("Room is struggling — press Force to move on");
    expect(producer(mc())).not.toContain('data-testid="gm-stall"');
  });
});

describe("createHostSender (double-tap lock)", () => {
  const setup = (open = true) => {
    const wire: ShowGmClientMessage[] = [];
    const link = { open, at: 0 };
    const send = createHostSender(
      (msg) => {
        if (link.open) wire.push(msg);
        return link.open;
      },
      () => link.at,
    );
    return { wire, link, send };
  };
  const start: ShowGmClientMessage = { type: "show-start" };
  const nextMember = bingoMessage({ action: "next_member" }, 7);

  it.each([
    ["show-start", start],
    ["show-jump-act", { type: "show-jump-act", phase: "act3_hot_seat" } satisfies ShowGmClientMessage],
    ["show-reset-lobby", { type: "show-reset-lobby" } satisfies ShowGmClientMessage],
  ])("a double tap on %s at one version sends once", (_, msg) => {
    const { wire, send } = setup();
    expect(send(msg, 7)).toBe("sent");
    expect(send(msg, 7)).toBe("duplicate");
    expect(wire).toEqual([msg]);
  });

  it("the next snapshot version, or the safety timeout, frees the lock", () => {
    const { wire, link, send } = setup();
    send(start, 7);
    expect(send(start, 8)).toBe("sent");
    link.at = IN_FLIGHT_MS - 1;
    expect(send(start, 8)).toBe("duplicate");
    link.at = IN_FLIGHT_MS;
    expect(send(start, 8)).toBe("sent");
    expect(wire).toHaveLength(3);
  });

  it("an offline tap holds nothing; versioned pacing commands pass straight through", () => {
    const { wire, link, send } = setup(false);
    expect(send(start, 2)).toBe("offline");
    link.open = true;
    expect(send(start, 2)).toBe("sent");
    expect(send({ type: "show-next", expectVersion: 2 }, 2)).toBe("sent");
    // DER-108: a bingo stamp is versioned now, so the server (not this phone) refuses the double tap.
    expect(send(nextMember, 2)).toBe("sent");
    expect(send(nextMember, 2)).toBe("sent");
    expect(wire).toHaveLength(4);
  });
});

describe("createPaceGate (#49: a tap burst moves the show at most one step)", () => {
  it("PR #164: heldMs covers a command in flight, so the buttons can show every hold (no tap vanishes unseen)", () => {
    let t = 1000;
    const gate = createPaceGate({ now: () => t });
    gate.observe(5);
    expect(gate.heldMs(5)).toBe(0);
    expect(gate.tap({ version: 5, send: () => true })).toBe(true);
    // Not answered yet: a second tap at version 5 would be held, and heldMs says so.
    t += 100;
    expect(gate.heldMs(5)).toBe(IN_FLIGHT_MS - 100);
    expect(gate.tap({ version: 5, send: () => true })).toBe(false);
    // The answer (a new version) ends the flight; the #49 lock takes over, then nothing holds.
    gate.observe(6);
    expect(gate.heldMs(6)).toBe(PACE_LOCK_MS);
    t += PACE_LOCK_MS;
    expect(gate.heldMs(6)).toBe(0);
  });

  const setup = (open = true) => {
    const clock = { at: 0 };
    const wire: ShowGmClientMessage[] = [];
    const link = { open };
    const gate = createPaceGate({ now: () => clock.at });
    // What one tap on the on-screen primary button does at `show` (the button carries the rendered version).
    const tap = (show: ShowStateSnapshot, tappedAt?: number) => {
      const msg = paceButtons(show)[0]!.msg;
      return gate.tap({
        version: show.version,
        tappedAt,
        send: () => {
          if (link.open) wire.push(msg);
          return link.open;
        },
      });
    };
    return { clock, wire, link, gate, tap };
  };
  const revealAt = (version: number): ShowStateSnapshot => ({ ...act1Reveal(), version, advanceTimer: { totalMs: 7_000, remainingMs: 0, paused: false } });
  const promptAt = (version: number): ShowStateSnapshot => ({ ...act1Prompt(), version });

  it("8 fast taps on NEXT NOW across the auto-advance send exactly one pacing command", () => {
    const { clock, wire, gate, tap } = setup();
    gate.observe(3); // the reveal is on screen
    for (let i = 0; i < 3; i++, clock.at += 60) tap(revealAt(3));
    gate.observe(4); // the countdown hit zero: the next prompt renders, REVEAL in the same spot
    for (let i = 0; i < 5; i++, clock.at += 60) tap(promptAt(4));
    expect(wire).toEqual([{ type: "show-next", expectVersion: 3 }]);
  });

  it("a burst that outlasts PACE_LOCK_MS stays one burst: each ignored tap keeps the lock on", () => {
    const { clock, wire, gate, tap } = setup();
    gate.observe(3);
    tap(revealAt(3));
    clock.at += 150;
    gate.observe(4);
    // Eight more taps 150ms apart: the last lands 1,050ms after the step change.
    for (let i = 0; i < 8; i++) {
      clock.at += 150;
      expect(tap(promptAt(4))).toBe(false);
    }
    expect(gate.remainingMs()).toBe(PACE_BURST_GAP_MS);
    clock.at += PACE_BURST_GAP_MS;
    expect(tap(promptAt(4))).toBe(true);
    expect(wire).toEqual([
      { type: "show-next", expectVersion: 3 },
      { type: "show-reveal", expectVersion: 4 },
    ]);
  });

  it("taps queued behind a stalled page count from when the finger landed, so they stay in the burst", () => {
    const { clock, wire, gate, tap } = setup();
    gate.observe(3);
    tap(revealAt(3));
    clock.at = 100;
    gate.observe(4); // locked until 800
    // The page froze for a second: taps made at 300…650 are only handled at 1,200…1,500.
    for (const [made, handled] of [[300, 1_200], [450, 1_300], [650, 1_500]] as const) {
      clock.at = handled;
      expect(tap(promptAt(4), made)).toBe(false);
    }
    // A fresh tap after the burst (650 + PACE_BURST_GAP_MS) goes through.
    clock.at = 1_600;
    expect(tap(promptAt(4), 1_600)).toBe(true);
    expect(wire).toEqual([
      { type: "show-next", expectVersion: 3 },
      { type: "show-reveal", expectVersion: 4 },
    ]);
  });

  it("a missing or future tap time falls back to now", () => {
    const { clock, gate, tap } = setup();
    gate.observe(3);
    clock.at = 100;
    gate.observe(4);
    clock.at = 100 + PACE_LOCK_MS;
    expect(tap(promptAt(4), 0)).toBe(true);
    clock.at += IN_FLIGHT_MS;
    gate.observe(5);
    expect(tap(promptAt(5), clock.at + 10_000)).toBe(false);
  });

  it("the lockout holds for PACE_LOCK_MS after the step changes, then a tap sends normally", () => {
    const { clock, wire, gate, tap } = setup();
    gate.observe(3);
    clock.at = 10_000;
    expect(gate.observe(4)).toBe(PACE_LOCK_MS);
    clock.at += PACE_LOCK_MS - 1;
    expect(gate.remainingMs()).toBe(1);
    clock.at += 1;
    expect(gate.observe(4)).toBe(0);
    expect(tap(promptAt(4))).toBe(true);
    expect(wire).toEqual([{ type: "show-reveal", expectVersion: 4 }]);
  });

  it("the first version seen never locks; a tap at a version not yet observed starts the lock itself", () => {
    const { wire, gate, tap } = setup();
    expect(gate.observe(3)).toBe(0);
    expect(tap(promptAt(3))).toBe(true);
    expect(tap(promptAt(5))).toBe(false);
    expect(wire).toHaveLength(1);
  });

  it("one pacing command per version until the server answers; the safety timeout frees it", () => {
    const { clock, wire, gate, tap } = setup();
    gate.observe(3);
    expect(tap(revealAt(3))).toBe(true);
    clock.at = IN_FLIGHT_MS - 1;
    expect(tap(revealAt(3))).toBe(false);
    clock.at = IN_FLIGHT_MS;
    expect(tap(revealAt(3))).toBe(true);
    expect(wire).toHaveLength(2);
  });

  it("an offline tap holds nothing, so the retry goes out", () => {
    const { wire, link, gate, tap } = setup(false);
    gate.observe(3);
    expect(tap(revealAt(3))).toBe(false);
    link.open = true;
    expect(tap(revealAt(3))).toBe(true);
    expect(wire).toHaveLength(1);
  });
});

describe("HostCueCard (host eyes only)", () => {
  const card = (show: ShowStateSnapshot, c: HostCues | null) => renderToStaticMarkup(<HostCueCard show={show} cues={c} room={room(show)} />);

  it("shows the answer and the live answers grouped, correct pick first-class", () => {
    const html = card(act1Prompt(), cues());
    expect(html).toContain("🔒 HOST ONLY — ANSWER KEY");
    expect(html).toContain("<strong>Grandma Jo</strong>");
    expect(html).toContain("<strong>3</strong> live answers");
    expect(html).toMatch(/class="is-correct"><strong>✓ Grandma Jo ×2<\/strong><span>Mia, Grandma Jo<\/span>/);
    expect(html).toContain("Mia ×1");
  });

  it("Goal Count Guess: the winning bracket, the real count, and the live picks", () => {
    const choices = [{ id: "c0", label: "0–6 goals" }, { id: "c1", label: "7–12 goals" }, { id: "c2", label: "13–18 goals" }, { id: "c3", label: "19–24 goals" }];
    const gg = { ...act1Prompt([], prompt({ kind: "goal_guess", title: "How many 2026 goals did Rose crush?", choices })), phase: "act5_wrapped_bingo", step: "goal_guess" } as ShowStateSnapshot;
    const html = card(
      gg,
      cues({ phase: "act5_wrapped_bingo", step: "goal_guess", correctChoiceId: "c1", correctLabel: "7–12 goals", actualValue: 9, liveAnswers: [{ seatId: "m-sam", answer: { kind: "choice", choiceId: "c1" } }, { seatId: "m-mia", answer: { kind: "choice", choiceId: "c3" } }] }),
    );
    expect(html).toContain("<strong>7–12 goals</strong>");
    expect(html).toMatch(/data-testid="gm-cue-actual"[^>]*><span>Actual<\/span><strong>9<\/strong>/);
    expect(html).toContain("✓ 7–12 goals ×1");
    expect(html).toContain("19–24 goals ×1");
    expect(html).not.toContain("OVER");
  });

  it("survey tallies and notes; a keyless step says so", () => {
    expect(card(act1Prompt(), cues({ correctLabel: undefined, correctChoiceId: undefined, surveyTally: [{ choiceId: "c0", label: "Side A", count: 6 }], note: "Nana wrote this one" }))).toMatch(
      /Side A · 6[\s\S]*Nana wrote this one/,
    );
    expect(card(act1Intro(), cues({ step: "intro", roundId: undefined, correctLabel: undefined, correctChoiceId: undefined, liveAnswers: [] }))).toContain("No answer key on this step");
  });

  it("stale or missing cues never show an old key", () => {
    expect(card(act1Prompt(), null)).toContain("Syncing the answer key");
  });
});

describe("helpers", () => {
  it("cuesFor drops cues from another version or phase (lag resync without fresh cues)", () => {
    const show = act1Prompt();
    expect(cuesFor(show, cues())).not.toBeNull();
    expect(cuesFor(show, cues({ version: 3 }))).toBeNull();
    expect(cuesFor(show, cues({ phase: "act2_freeze_frame" }))).toBeNull();
    expect(cuesFor(null, cues())).toBeNull();
  });

  it("round progress and answered counts", () => {
    expect(roundProgress(act1Intro())).toBe("5 rounds");
    expect(roundProgress(act1Prompt())).toBe("Round 2/5");
    expect(roundProgress(lobby)).toBeNull();
    expect(answeredCount(act1Prompt(["m-mia"]), room(act1Prompt()))).toEqual({ answered: 1, of: 3 });
    expect(answeredCount(act1Reveal(), room(act1Reveal()))).toBeNull();
  });

  it("a seat that answered then dropped still counts toward the total (never a false all-answered)", () => {
    const show = act1Prompt(["m-mia"]);
    const base = room(show);
    const online = ["m-sam"];
    const players = base.players.map((p) => ({ ...p, connected: online.includes(p.memberId) }));
    expect(answeredCount(show, { ...base, players })).toEqual({ answered: 1, of: 2 });
    const html = renderToStaticMarkup(<ShowProducer show={show} cues={null} room={{ ...base, players }} sendShow={() => true} />);
    expect(html).toContain("1 / 2 answered");
    expect(html).not.toContain("is-all");
  });

  it("PR #160: the card owner sits out their own Goal Count Guess, so they are not an outstanding answerer", () => {
    const show = { ...act1Prompt(["m-jo", "m-sam"]), phase: "act5_wrapped_bingo", step: "goal_guess", prompt: prompt({ kind: "goal_guess", cardOwnerSeatId: "m-mia" }) } as unknown as ShowStateSnapshot;
    expect(answeredCount(show, room(show))).toEqual({ answered: 2, of: 2 });
  });

  it("unknown seats in live answers still count", () => {
    const groups = liveAnswerGroups(act1Prompt(), cues({ liveAnswers: [{ seatId: "m-ghost", answer: { kind: "text", text: "lol" } }] }), room(act1Prompt()));
    expect(groups).toEqual([{ key: "t:lol", label: "“lol”", names: ["Someone"], correct: false }]);
  });
});

describe("PR #164: Feud and Jeopardy judging share the pace gate", () => {
  const tags = (html: string) => html.match(/<button[^>]*>/g) ?? [];
  it("every board, tile, square, judge and swap button shows the lock while it holds", () => {
    const feudShow = feudVoteShow(feudView({ stage: "playing", controlTeam: "gold", strikes: 2 }, [0])) as ShowStateSnapshot;
    const feud = feudView({ stage: "playing", controlTeam: "gold", strikes: 2 }, [0]);
    const faceoff = feudView({ stage: "faceoff", faceoffGoldSeatId: "m-nana", faceoffCoralSeatId: "m-jess" });
    const jp = jeopardyView({ phase: "answering", active: JEOPARDY_ACTIVE_QUOTE, buzzedSeatId: "m-nana", ...JEOPARDY_REPS });
    const jpShow = { ...voteShow(WYR_PROMPT, []), jeopardy: jp } as unknown as ShowStateSnapshot;
    const board = jeopardyView();
    const boardShow = { ...voteShow(WYR_PROMPT, []), jeopardy: board } as unknown as ShowStateSnapshot;
    const r = makeSnapshot(feudShow as never);
    const cues = { feudBoard: { answers: [0, 1, 2, 3].map((i) => ({ label: `a${i}`, points: 10 })), flipped: [0] } } as unknown as HostCues;
    const htmls = [
      renderToStaticMarkup(<FeudHostPanel show={feudShow} feud={feud} cues={cues} room={r} sendShow={() => true} locked />),
      renderToStaticMarkup(<FeudHostPanel show={feudShow} feud={faceoff} cues={cues} room={r} sendShow={() => true} locked />),
      renderToStaticMarkup(<JeopardyHostPanel show={jpShow} jeopardy={jp} cues={null} room={r} sendShow={() => true} locked />),
      renderToStaticMarkup(<JeopardyHostPanel show={boardShow} jeopardy={board} cues={null} room={r} sendShow={() => true} locked />),
    ];
    const all = htmls.flatMap(tags);
    expect(all.length).toBeGreaterThan(15);
    for (const t of all) expect(t).toContain("data-pace-locked");
    expect(all.some((t) => t.includes('data-feud-action="strike"'))).toBe(true);
    expect(all.some((t) => t.includes('data-testid="gm-jeopardy-wrong"'))).toBe(true);
    // Unlocked, nothing wears it.
    const free = renderToStaticMarkup(<FeudHostPanel show={feudShow} feud={feud} cues={cues} room={r} sendShow={() => true} />);
    expect(free).not.toContain("data-pace-locked");
  });
});

describe("PR #164 re-check: laptop judging is paced by when the finger landed", () => {
  it("a double tap dispatched after the hold still counts as the same burst (no Steal Missed)", () => {
    let t = 1000;
    const gate = createPaceGate({ now: () => t });
    const sent: string[] = [];
    const send = (msg: { type: string }) => (sent.push(msg.type), true);
    gate.observe(5);
    // Strike at version 5 moves the board to Steal (version 6).
    expect(gatedJudge(gate, 5, send)({ type: "show-feud-strike", expectVersion: 5 }, t)).toBe(true);
    t += 50;
    gate.observe(6);
    // The second tap landed 100 ms later, but a busy laptop only dispatches it after the hold expired.
    const landed = t + 50;
    t += PACE_LOCK_MS + 200;
    expect(gatedJudge(gate, 6, send)({ type: "show-feud-strike", expectVersion: 6 }, landed)).toBe(false);
    expect(sent).toEqual(["show-feud-strike"]);
  });
});

describe("DER-180 review: the laptop's Add Guest keeps the typed name until the server confirms it", () => {
  const lobby = makeSnapshot(voteShow as never);
  const sent = { text: "Nana Jo ", sent: { name: "Nana Jo", version: lobby.roomVersion, refusals: 2 } };
  it("a refusal (the room moved on first, e.g. a phone's New Join Code) keeps the name and says so", () => {
    expect(guestDraftView(sent, lobby, 2)).toEqual({ text: "Nana Jo ", refused: false });
    expect(guestDraftView(sent, { ...lobby, roomVersion: lobby.roomVersion + 1 }, 3)).toEqual({ text: "Nana Jo ", refused: true });
  });
  it("a phone's room Pause in between neither clears the name nor counts as a refusal", () => {
    const paused = { ...lobby, paused: true, pauseVersion: lobby.pauseVersion + 1 };
    expect(guestDraftView(sent, paused, 2)).toEqual({ text: "Nana Jo ", refused: false });
  });
  it("the confirmed guest (a newer room with them in it) clears the box", () => {
    const guest = { memberId: "guest-1", name: "Nana Jo", isGuest: true, connected: false } as (typeof lobby.players)[number];
    expect(guestDraftView(sent, { ...lobby, roomVersion: lobby.roomVersion + 1, players: [...lobby.players, guest] }, 2).text).toBe("");
  });
});
