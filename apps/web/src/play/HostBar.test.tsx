import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { HostKey, HostRoomMessage, ShowGmClientMessage, ShowStateSnapshot } from "@rewind-rumble/protocol";
import { FEUD_ANSWERS, feudView, feudVoteShow, introShow, JEOPARDY_ACTIVE_QUOTE, JEOPARDY_REPS, jeopardyView, makeSnapshot, voteShow, WYR_PROMPT } from "../acts/hotSeat/hotSeat.fixtures";
import { createPaceGate } from "../pages/GmRemote";
import { HOST_COMMANDS, isHostCommand } from "../lib/hostPair";
import { backMessage, bingoCellMark, confirmPress, feudFlipButtons, jeopardyHostAnswer, type GuestDraft, guestDraftView, HostBarView, hostPaceButtons, HostRoomControls, hostRoomTaps, hostShellReducer, jumpChips, PairCard, subscribePairHash, watchPairing } from "./HostBar";
import { HostPairView } from "../components/gm/HostPairPanel";

const vote = voteShow(WYR_PROMPT) as ShowStateSnapshot;
const lobby = { ...introShow, phase: "lobby", step: "lobby" } as unknown as ShowStateSnapshot;
const feudShow = feudVoteShow(feudView({ stage: "playing", controlTeam: "gold", strikes: 1 }, [0])) as ShowStateSnapshot;
const jeopardyShow = { ...voteShow(WYR_PROMPT, []), jeopardy: jeopardyView() } as unknown as ShowStateSnapshot;
const noop = () => true;

function bar(show: ShowStateSnapshot, open = true) {
  return renderToStaticMarkup(<HostBarView show={show} room={makeSnapshot(show as never)} online send={noop} open={open} onToggle={() => {}} />);
}

/** Every `<button …>` start tag in the markup. */
const buttonTags = (html: string) => html.match(/<button[^>]*>/g) ?? [];
const testId = (tag: string) => /data-testid="([^"]+)"/.exec(tag)?.[1] ?? tag;

const timerShow = { ...vote, roundTimer: { totalMs: 30_000, remainingMs: 20_000, paused: false } } as ShowStateSnapshot;
const faceoffShow = feudVoteShow(feudView({ stage: "faceoff", faceoffGoldSeatId: "m-nana", faceoffCoralSeatId: "m-jess" })) as ShowStateSnapshot;
const answeringShow = {
  ...voteShow(WYR_PROMPT, []),
  jeopardy: jeopardyView({ phase: "answering", active: JEOPARDY_ACTIVE_QUOTE, buzzedSeatId: "m-nana", ...JEOPARDY_REPS }),
} as unknown as ShowStateSnapshot;
const clueShow = { ...voteShow(WYR_PROMPT, []), jeopardy: jeopardyView({ phase: "clue", active: JEOPARDY_ACTIVE_QUOTE, ...JEOPARDY_REPS }) } as unknown as ShowStateSnapshot;
const ALL_SHOWS = [vote, timerShow, feudShow, faceoffShow, jeopardyShow, answeringShow, clueShow];

describe("DER-84 host bar", () => {
  it("Back re-opens the previous round of Acts 1–3, never on round 1 or an intro", () => {
    expect(backMessage(vote)).toEqual({ type: "show-jump-round", roundIndex: 1, expectVersion: vote.version });
    expect(backMessage(introShow as ShowStateSnapshot)).toBeNull();
    expect(backMessage({ ...vote, roundIndex: 0 } as ShowStateSnapshot)).toBeNull();
    expect(backMessage(lobby)).toBeNull();
  });

  it("jump chips are numbered only (round kinds and titles stay with the laptop's cues)", () => {
    const chips = jumpChips(vote);
    expect(chips.map((c) => c.label)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]);
    expect(chips.filter((c) => c.current).map((c) => c.index)).toEqual([2]);
    expect(chips.every((c) => isHostCommand(c.msg))).toBe(true);
    expect(jumpChips(lobby)).toEqual([]);
  });

  it("without a host key for this show, Feud tiles flip by number and no answer appears", () => {
    const tiles = feudFlipButtons(feudShow);
    expect(tiles.map((t) => t.label)).toEqual(tiles.map((_, i) => (i === 0 ? "✓1" : `#${i + 1}`)));
    expect(tiles[0].disabled).toBe(true);
    expect(tiles[1].msg).toEqual({ type: "show-feud-reveal", tile: 1, expectVersion: feudShow.version });
    const html = bar(feudShow);
    expect(html).toContain('data-testid="host-feud"');
    // Shuffle teams is a laptop-only command; it is not offered here.
    expect(html).not.toContain('data-feud-action="shuffle"');
    expect(html).toContain('data-feud-action="strike"');
  });

  describe("DER-123: the host key (judge from the couch)", () => {
    const feudKey: HostKey = { version: feudShow.version, phase: feudShow.phase, feud: { answers: FEUD_ANSWERS, flipped: [0] } };
    const jpKey: HostKey = { version: clueShow.version, phase: clueShow.phase, jeopardy: { category: 0, row: 0, value: 200, answer: "Uncle Ray" } };
    const keyed = (show: ShowStateSnapshot, hostKey: HostKey | null, sent: ShowGmClientMessage[] = []) =>
      renderToStaticMarkup(<HostBarView show={show} room={makeSnapshot(show as never)} online send={(m) => (sent.push(m), true)} open onToggle={() => {}} hostKey={hostKey} />);

    it("every Feud answer is listed with its points, the flipped ones marked, each tap flipping its own tile", () => {
      const tiles = feudFlipButtons(feudShow, feudKey);
      expect(tiles.map((t) => t.answer)).toEqual(FEUD_ANSWERS);
      expect(tiles.map((t) => t.revealed)).toEqual([true, false, false, false, false]);
      expect(tiles[0].disabled).toBe(true);
      expect(tiles[3].msg).toEqual({ type: "show-feud-reveal", tile: 3, expectVersion: feudShow.version });
      const html = keyed(feudShow, feudKey);
      expect(html).toContain('data-testid="host-feud-answers"');
      for (const a of FEUD_ANSWERS) {
        expect(html).toContain(a.label);
        expect(html).toContain(`<em>${a.points}</em>`);
      }
      expect(buttonTags(html).filter((t) => t.includes("data-revealed")).length).toBe(1);
    });

    it("in the Face-Off the answers are readable but not yet flippable", () => {
      const key = { ...feudKey, version: faceoffShow.version, feud: { answers: FEUD_ANSWERS, flipped: [] } };
      const html = keyed(faceoffShow, key);
      for (const a of FEUD_ANSWERS) expect(html).toContain(a.label);
      expect(feudFlipButtons(faceoffShow, key).every((t) => t.disabled)).toBe(true);
    });

    it("a key for another show version (or phase) is ignored: numbers only, no stale answers", () => {
      for (const stale of [{ ...feudKey, version: feudShow.version - 1 }, { ...feudKey, phase: "act1_receipts" as const }]) {
        expect(feudFlipButtons(feudShow, stale).every((t) => t.answer === undefined)).toBe(true);
        const html = keyed(feudShow, stale);
        expect(html).not.toContain('data-testid="host-feud-answers"');
        expect(html).not.toContain(FEUD_ANSWERS[1].label);
      }
    });

    it("Jeopardy: the open clue's response sits by the judge buttons, only for the square that is open", () => {
      expect(jeopardyHostAnswer(clueShow, jpKey)).toBe("Uncle Ray");
      expect(jeopardyHostAnswer(clueShow, { ...jpKey, jeopardy: { ...jpKey.jeopardy!, row: 1 } })).toBeNull();
      expect(jeopardyHostAnswer(clueShow, { ...jpKey, version: clueShow.version + 1 })).toBeNull();
      expect(jeopardyHostAnswer(jeopardyShow, jpKey)).toBeNull();
      const html = keyed(clueShow, jpKey);
      expect(html).toContain('data-testid="host-jeopardy-answer"');
      expect(html).toContain("Uncle Ray");
      expect(keyed(clueShow, null)).toContain("Syncing the answer…");
      expect(keyed(jeopardyShow, jpKey)).not.toContain('data-testid="host-jeopardy-answer"');
    });

    it("review: while the host socket is down (reconnecting, or not yet synced) the last key's answers are hidden", () => {
      const offline = (show: ShowStateSnapshot, hostKey: HostKey) =>
        renderToStaticMarkup(<HostBarView show={show} room={makeSnapshot(show as never)} online={false} send={() => true} open onToggle={() => {}} hostKey={hostKey} />);
      const feud = offline(feudShow, feudKey);
      expect(feud).not.toContain('data-testid="host-feud-answers"');
      for (const a of FEUD_ANSWERS.filter((_, i) => i > 0)) expect(feud).not.toContain(a.label);
      const clue = offline(clueShow, jpKey);
      expect(clue).not.toContain("Uncle Ray");
      expect(clue).toContain("Reconnecting…");
      // Nor a response the cached snapshot already revealed: offline, the bar shows nothing from before.
      const revealedShow = { ...voteShow(WYR_PROMPT, []), jeopardy: jeopardyView({ phase: "revealed", active: JEOPARDY_ACTIVE_QUOTE, revealedAnswer: "Aunt Lou", ...JEOPARDY_REPS }) } as unknown as ShowStateSnapshot;
      const revealed = offline(revealedShow, jpKey);
      expect(revealed).toContain('data-testid="host-jeopardy-answer"');
      expect(revealed).not.toContain("Aunt Lou");
      expect(revealed).toContain("Reconnecting…");
      expect(keyed(revealedShow, null)).toContain("Aunt Lou");
      // Back online with the same key: the answers come back.
      expect(keyed(feudShow, feudKey)).toContain(FEUD_ANSWERS[1].label);
    });
  });

  it("every button the bar can press is on the server's host whitelist", () => {
    const sent: ShowGmClientMessage[] = [];
    for (const show of [lobby, introShow as ShowStateSnapshot, vote, feudShow, jeopardyShow]) {
      for (const b of hostPaceButtons(show)) sent.push(b.msg);
      for (const c of jumpChips(show)) sent.push(c.msg);
      for (const t of feudFlipButtons(show)) sent.push(t.msg);
    }
    expect(sent.length).toBeGreaterThan(10);
    expect(sent.filter((m) => !isHostCommand(m))).toEqual([]);
  });

  it("folded: back, the pacing button, skip and the toggle in one thumb row", () => {
    const html = bar(vote, false);
    for (const id of ["host-back", "host-pace", "host-skip", "host-bar-toggle"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).not.toContain('data-testid="host-bar-panel"');
    expect(html).toContain("REVEAL");
  });

  it("open: states the host-eyes-only rule, offers Jeopardy squares by value, and shows no answer on the board", () => {
    const html = bar(jeopardyShow);
    expect(html).toContain('data-testid="host-fairness"');
    expect(html).toContain("Host eyes only");
    expect(html).toContain('data-testid="host-jeopardy-square"');
    expect(html).not.toContain("Answer (only you see this)");
  });

  it("PR #164: while the pace gate holds, every gated control shows it (only the toggle and +15s are ungated)", () => {
    const held = { gate: createPaceGate(), locked: true };
    let seen = 0;
    for (const show of ALL_SHOWS) {
      const html = renderToStaticMarkup(<HostBarView show={show} room={makeSnapshot(show as never)} online send={noop} open onToggle={() => {}} pace={held} />);
      for (const tag of buttonTags(html)) {
        const id = testId(tag);
        if (id === "host-bar-toggle" || id === "host-timer-extend") {
          expect(tag, id).not.toContain("data-pace-locked");
          continue;
        }
        seen++;
        expect(tag, id).toContain("data-pace-locked");
      }
    }
    // The judging controls that misfired on a double tap are among them.
    expect(seen).toBeGreaterThan(40);
    const answering = renderToStaticMarkup(<HostBarView show={answeringShow} room={makeSnapshot(answeringShow as never)} online send={noop} open onToggle={() => {}} pace={held} />);
    expect(buttonTags(answering).find((t) => t.includes('data-testid="host-jeopardy-wrong"'))).toContain("data-pace-locked");
    const feud = renderToStaticMarkup(<HostBarView show={feudShow} room={makeSnapshot(feudShow as never)} online send={noop} open onToggle={() => {}} pace={held} />);
    expect(buttonTags(feud).find((t) => t.includes('data-feud-action="strike"'))).toContain("data-pace-locked");
  });

  it("PR #164: a double tap judges once (the re-rendered button carries the new version, and the gate holds it)", () => {
    let t = 1000;
    const gate = createPaceGate({ now: () => t });
    const sent: string[] = [];
    // Strike on version 7 goes out; the show moves to version 8, where the same spot reads "Steal missed".
    expect(gate.tap({ version: 7, send: () => (sent.push("strike@7"), true) })).toBe(true);
    gate.observe(8);
    t += 120;
    expect(gate.tap({ version: 8, send: () => (sent.push("steal-missed@8"), true) })).toBe(false);
    expect(sent).toEqual(["strike@7"]);
  });

  it("PR #164: offline or before the opening snapshot, nothing on the bar can be pressed but the toggle", () => {
    for (const show of ALL_SHOWS) {
      const html = renderToStaticMarkup(<HostBarView show={show} room={makeSnapshot(show as never)} online={false} send={noop} open onToggle={() => {}} />);
      for (const tag of buttonTags(html)) {
        if (testId(tag) === "host-bar-toggle") continue;
        expect(tag, testId(tag)).toMatch(/ disabled=""/);
      }
    }
  });

  it("PR #164: during the laptop's room pause, Resume auto-next is off on the phone, with the reason", () => {
    const reveal = { ...vote, advanceTimer: { totalMs: 7000, remainingMs: 5000, paused: true } } as ShowStateSnapshot;
    const paused = { ...makeSnapshot(reveal as never), paused: true };
    const html = renderToStaticMarkup(<HostBarView show={reveal} room={paused} online send={noop} open onToggle={() => {}} />);
    expect(buttonTags(html).find((t) => t.includes('data-testid="host-advance-pause"'))).toMatch(/ disabled=""/);
    expect(html).toContain("Paused on the laptop");
    // Without the room pause the phone's own hold can still be lifted.
    const own = renderToStaticMarkup(<HostBarView show={reveal} room={makeSnapshot(reveal as never)} online send={noop} open onToggle={() => {}} />);
    expect(buttonTags(own).find((t) => t.includes('data-testid="host-advance-pause"'))).not.toMatch(/ disabled=""/);
    expect(own).not.toContain("Paused on the laptop");
  });

  it("PR #164: a reconnecting bar re-checks the pairing and drops itself once the phone isn't the host", async () => {
    const timers: (() => void)[] = [];
    const setTimer = ((fn: () => void) => (timers.push(fn), timers.length)) as unknown as typeof setTimeout;
    const answers: (boolean | Error)[] = [new Error("offline"), true, false];
    const me = vi.fn(() => {
      const a = answers.shift()!;
      return a instanceof Error ? Promise.reject(a) : Promise.resolve({ host: a });
    });
    const onUnpaired = vi.fn();
    const stop = watchPairing({ me }, onUnpaired, { everyMs: 10, setTimer, clearTimer: () => {} });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    await flush();
    expect(onUnpaired).not.toHaveBeenCalled(); // network error: ask again later
    timers.shift()!();
    await flush();
    expect(onUnpaired).not.toHaveBeenCalled(); // still the host
    timers.shift()!();
    await flush();
    expect(onUnpaired).toHaveBeenCalledTimes(1);
    expect(timers).toEqual([]); // stops asking
    expect(me).toHaveBeenCalledTimes(3);
    stop();
  });

  it("PR #164: a pairing QR scanned while /play is open is read from hashchange", () => {
    const target = new EventTarget();
    const win = { addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target), location: { hash: "" } };
    const got: unknown[] = [];
    const off = subscribePairHash(win as never, (h) => got.push(h));
    win.location.hash = "#pair=7K3M9QA2";
    target.dispatchEvent(new Event("hashchange"));
    win.location.hash = "#somethingelse";
    target.dispatchEvent(new Event("hashchange"));
    off();
    win.location.hash = "#pair";
    target.dispatchEvent(new Event("hashchange"));
    expect(got).toEqual([{ code: "7K3M9QA2" }]);
  });

  it("PR #164: long pacing labels wrap at 360px instead of clipping (the journey measures the longest one)", () => {
    const css = readFileSync(new URL("./hostBar.css", import.meta.url), "utf8");
    const primary = /.rr-hostbar-primary {([^}]*)}/.exec(css)?.[1] ?? "";
    expect(primary).toContain("white-space: normal");
    expect(primary).not.toMatch(/nowrap|ellipsis/);
  });

  it("the pairing card asks for the laptop's code; /gm shows the code, its QR, who is paired, and Revoke", () => {
    const card = renderToStaticMarkup(<PairCard busy={false} error={null} onPair={() => {}} onCancel={() => {}} />);
    expect(card).toContain('data-testid="host-pair-code"');
    const gm = renderToStaticMarkup(
      <HostPairView
        status={{ pendingMs: 90_000, paired: { label: "iPhone", address: "192.168.1.50", pairedAt: "2026-12-24T18:00:00Z", online: 1 } }}
        code={{ code: "7K3M9QA2", pairUrl: "http://192.168.1.10:3001/play#pair=7K3M9QA2", expiresInMs: 120_000 }}
        onStart={() => {}}
        onRevoke={() => {}}
      />,
    );
    expect(gm).toContain("7K3M9QA2");
    expect(gm).toContain('data-testid="gm-host-qr"');
    expect(gm).toContain("iPhone");
    expect(gm).toContain("192.168.1.50");
    expect(gm).toContain('data-testid="gm-host-revoke"');
    const none = renderToStaticMarkup(<HostPairView status={{}} code={null} onStart={() => {}} onRevoke={() => {}} />);
    expect(none).toContain("No phone is paired");
    expect(none).not.toContain("gm-host-revoke");
  });
});

/** Act 5's Goal Bingo spotlight mid-walk: row 1 shown (goal 1 crushed), the free centre, row 2 next. */
const bingoShow = {
  phase: "act5_wrapped_bingo",
  step: "bingo_spotlight",
  bingoSpotlight: {
    memberIndex: 0,
    totalMembers: 3,
    memberId: "m-nana",
    memberName: "Nana",
    cells: Array.from({ length: 25 }, (_, index) => ({
      index,
      text: `Goal ${index + 1}`,
      state: index === 0 ? "done" : index < 5 ? "not_done" : "hidden",
      ...(index === 12 ? { freeSpace: true as const } : {}),
    })),
    revealedLines: 0,
    reactions: {},
  },
  goalWalk: { nextRow: 1, left: 4, timer: { totalMs: 2500, remainingMs: 1500, paused: false } },
  version: 52,
  scores: {},
} as ShowStateSnapshot;

function roomBar(show: ShowStateSnapshot, opts: { online?: boolean; sent?: HostRoomMessage[]; pace?: { gate: ReturnType<typeof createPaceGate>; locked: boolean } } = {}) {
  const sendRoom = (m: HostRoomMessage) => (opts.sent?.push(m), true);
  return renderToStaticMarkup(
    <HostBarView show={show} room={makeSnapshot(show as never)} online={opts.online ?? true} send={noop} sendRoom={sendRoom} open onToggle={() => {}} pace={opts.pace} />,
  );
}

describe("DER-108 / DER-111: Goal Bingo and the room from the host phone", () => {
  it("stamps Goal Bingo: the walk's next row, stamp all, next card and a spotlight, each versioned and on the whitelist", () => {
    const html = bar(bingoShow);
    expect(html).toContain('data-testid="host-bingo"');
    expect(html).toContain("Row 2 next · 4 rows to go");
    for (const id of ["host-goal-walk-pause", "host-bingo-next-row", "host-bingo-stamp-all", "host-bingo-next-card"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html.match(/data-cell="/g)).toHaveLength(25);
    expect(isHostCommand({ type: "show-bingo-action", action: "stamp_next", expectVersion: 52 })).toBe(true);
  });

  it("the phone's card shows only what the TV shows: hidden squares are numbers, never which goals are done", () => {
    expect(bingoShow.phase === "act5_wrapped_bingo" && bingoShow.step === "bingo_spotlight" && bingoShow.bingoSpotlight.cells.map(bingoCellMark).slice(0, 7)).toEqual(["✓", "✗", "✗", "✗", "✗", "6", "7"]);
    const html = bar(bingoShow);
    expect(html).not.toContain("Goal 6");
    expect(html).toContain("★");
  });

  it("the room section: QR snap, the join link, a new join code, six sound pads and a kick per player", () => {
    const html = roomBar(vote);
    expect(html).toContain('data-testid="host-room"');
    expect(html).toContain("📸 Snap QR flat");
    expect(html).toContain("http://10.0.0.2:3001/play");
    expect(html).toContain('data-testid="host-rotate-code"');
    expect(html.match(/data-sfx="/g)).toHaveLength(6);
    const players = makeSnapshot(vote as never).players;
    expect(html.match(/data-kick="/g)).toHaveLength(players.length);
    expect(html).toContain('data-testid="host-add-guest"');
    expect(bar(vote)).not.toContain('data-testid="host-room"');
  });

  it("every room command the bar can send is one /ws/host accepts", () => {
    const sent: HostRoomMessage[] = [
      { type: "set-qr-snapped", snapped: true, expectVersion: 3 },
      { type: "play-sfx", clip: "airhorn" },
      { type: "kick-player", memberId: "m-nana", occupant: 7, expectVersion: 3 },
      { type: "add-guest", name: "Dee", expectVersion: 3 },
      { type: "rotate-join-code", expectVersion: 3 },
    ];
    for (const m of sent) expect(HOST_COMMANDS.has(m.type)).toBe(true);
  });

  it("fix round 1: every room change carries the snapshot's room version, and a kick names the phone in the seat", () => {
    const room = { ...makeSnapshot(vote as never), roomVersion: 12, qrSnapped: false };
    const p = { ...room.players[0], occupant: 40 };
    const taps = hostRoomTaps(room);
    expect(taps.qr).toEqual({ type: "set-qr-snapped", snapped: true, expectVersion: 12 });
    expect(taps.guest("Dee")).toEqual({ type: "add-guest", name: "Dee", expectVersion: 12 });
    expect(taps.rotate.msg).toEqual({ type: "rotate-join-code", expectVersion: 12 });
    expect(taps.kick(p).msg).toEqual({ type: "kick-player", memberId: p.memberId, occupant: 40, expectVersion: 12 });
    // Armed on the first tap, a confirm never lands on a seat that changed hands or a room that moved on:
    // the second tap re-arms instead of firing.
    const armedKick = taps.kick(p).key;
    expect(confirmPress(armedKick, taps.kick({ ...p, occupant: 41 }).key)).toEqual({ armed: taps.kick({ ...p, occupant: 41 }).key, fire: false });
    const moved = hostRoomTaps({ ...room, roomVersion: 13 });
    expect(confirmPress(taps.rotate.key, moved.rotate.key).fire).toBe(false);
    expect(confirmPress(armedKick, moved.kick(p).key).fire).toBe(false);
    expect(confirmPress(armedKick, taps.kick(p).key)).toEqual({ armed: null, fire: true });
  });

  it("fix round 2: Add Guest keeps the typed name until the server confirms the guest, and says when the add was refused", () => {
    const room = { ...makeSnapshot(vote as never), roomVersion: 7 };
    const sent: GuestDraft = { text: " Dee ", sent: { name: "Dee", version: 7, refusals: 2 } };
    // Sent, no answer yet: the name stays.
    expect(guestDraftView(sent, room, 2)).toEqual({ text: " Dee ", refused: false });
    // The room moved on first (a stale refusal after the add): the name stays and the box says so.
    expect(guestDraftView(sent, { ...room, roomVersion: 8 }, 3)).toEqual({ text: " Dee ", refused: true });
    // A newer room without Dee in it is not a confirmation.
    expect(guestDraftView(sent, { ...room, roomVersion: 8 }, 2)).toEqual({ text: " Dee ", refused: false });
    const dee = { ...room.players[0], memberId: "guest-9", name: "Dee", isGuest: true };
    const added = { ...room, roomVersion: 8, players: [...room.players, dee] };
    expect(guestDraftView(sent, added, 2)).toEqual({ text: "", refused: false });
    const html = renderToStaticMarkup(<HostRoomControls room={room} online sendRoom={() => true} refusals={0} />);
    expect(html).not.toContain("host-guest-refused");
  });

  it("kick and new join code take a second tap; the first only arms them", () => {
    expect(confirmPress(null, "kick:m-nana")).toEqual({ armed: "kick:m-nana", fire: false });
    expect(confirmPress("kick:m-nana", "kick:m-nana")).toEqual({ armed: null, fire: true });
    // A tap on another row re-arms that row instead of kicking either.
    expect(confirmPress("kick:m-nana", "kick:m-jess")).toEqual({ armed: "kick:m-jess", fire: false });
    expect(confirmPress("kick:m-nana", "rotate")).toEqual({ armed: "rotate", fire: false });
    const sent: HostRoomMessage[] = [];
    const html = renderToStaticMarkup(<HostRoomControls room={makeSnapshot(vote as never)} online sendRoom={(m) => (sent.push(m), true)} />);
    expect(html).toContain("🔄 New join code");
    expect(html).not.toContain("data-armed");
    expect(html).not.toContain("Sure?");
    expect(sent).toEqual([]);
  });

  it("room buttons never wear the pace lock (they don't move the show) but the Goal Bingo ones do", () => {
    const held = { gate: createPaceGate(), locked: true };
    for (const tag of buttonTags(roomBar(vote, { pace: held }))) {
      if (/data-room=/.test(tag)) expect(tag, testId(tag)).not.toContain("data-pace-locked");
    }
    const bingo = buttonTags(roomBar(bingoShow, { pace: held })).filter((t) => /data-cell=|host-bingo-|host-goal-walk/.test(t));
    expect(bingo.length).toBeGreaterThan(25);
    for (const tag of bingo) expect(tag, testId(tag)).toContain("data-pace-locked");
  });

  it("offline, every room and Goal Bingo control is off", () => {
    for (const show of [vote, bingoShow]) {
      for (const tag of buttonTags(roomBar(show, { online: false }))) {
        if (testId(tag) === "host-bar-toggle") continue;
        expect(tag, testId(tag)).toMatch(/ disabled=""/);
      }
    }
  });

  it("360×640: the room and bingo controls keep 44px tap targets and the panel scrolls", () => {
    const css = readFileSync(new URL("./hostBar.css", import.meta.url), "utf8");
    expect(/.rr-hostbar-kick {([^}]*)}/.exec(css)?.[1]).toContain("min-height: 44px");
    expect(/.rr-hostbar-bingo {([^}]*)}/.exec(css)?.[1]).toContain("minmax(44px, 1fr)");
    expect(/.rr-hostbar-roomwrap > summary {([^}]*)}/.exec(css)?.[1]).toContain("min-height: var(--rr-tap-min)");
    expect(/.rr-hostbar-panel {([^}]*)}/.exec(css)?.[1]).toContain("overflow-y: auto");
  });
});

describe("PR #164 re-check: a same-tab re-pair survives the old socket's late kick", () => {
  it("a kicked from the replaced connection is ignored; the live connection's kick still drops the bar", () => {
    let s = hostShellReducer({ mode: "checking", gen: 0 }, { type: "checked", host: true });
    const old = s.gen;
    // A fresh QR redeemed in the already-paired tab: a new host connection.
    s = hostShellReducer(s, { type: "paired", host: true });
    expect(s).toEqual({ mode: "host", gen: old + 1 });
    // The old socket's kick arrives late.
    s = hostShellReducer(s, { type: "revoked", gen: old });
    expect(s.mode).toBe("host");
    // The current connection's kick (a real revoke) still ends it.
    s = hostShellReducer(s, { type: "revoked", gen: s.gen });
    expect(s.mode).toBe("revoked");
    expect(hostShellReducer(s, { type: "dismiss" }).mode).toBe("player");
  });
});
