/**
 * DER-78: every act intro (Acts 1–5) is a 3-step How to Play card on the TV and three bullets + "Waiting for host
 * to start..." on the phone, with the exact copy from the brief. The fit test replays `howToPlay.css`'s box
 * arithmetic (em sizes off one viewport-driven font size) at 1280×720, 1920×1080 and 3840×2160.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ShowStateSnapshot } from "@rewind-rumble/protocol";
import { PlayShowStatus } from "../../pages/PlayController";
import { room } from "../receipts/testFixtures";
import { isActShow, phoneHandoff, tvStageFor, type ActShow } from "../registry";
import { HOW_TO_PLAY, HowToPlay, PhoneHowToPlay, WAITING_FOR_HOST, hasHowToPlay, type HowToPlayPhase } from "./howToPlay";

const PHASES = Object.keys(HOW_TO_PLAY) as HowToPlayPhase[];

const BRIEF: Record<HowToPlayPhase, { title: string; steps: [string, string][] }> = {
  act1_receipts: {
    title: "Act 1 — Receipts!",
    steps: [
      ["Watch the TV", "A real 2026 photo, stat, or quote drops on screen."],
      // PR #160: answers are taps on the phone (stepping onto a rug never submits a pick).
      ["Tap your answer", "Pick who or what it is on your phone before the clock runs out."],
      ["Score points", "Right answers win points and trigger live reveals."],
    ],
  },
  act2_freeze_frame: {
    title: "Act 2 — Freeze Frame",
    steps: [
      ["Catch the freeze", "A 2026 photo or clip pauses right before the punchline."],
      ["Guess what happened", "Lock in your call on your phone before the clock runs out."],
      ["Watch the reveal", "See the full moment and who nailed it!"],
    ],
  },
  act3_hot_seat: {
    title: "Act 3 — Game Show Showdown (Hot Seat)",
    steps: [
      ["Survey & Finish the Sentence", "Bet on Read the Room picks & write your funniest sentence endings."],
      ["Family Feud (Teams!)", "Rotating 1-v-1 reps hit the BUZZER, shout answers, avoid 3 strikes!"],
      // PR #160: the GM opens the clue (show-jeopardy-pick); only the team's rep can buzz.
      ["Personal Jeopardy", "Host opens a 2026 clue; your rep buzzes in & shouts the answer!"],
    ],
  },
  act4_save_2026: {
    title: "Act 4 — Save 2026 (Sync Squads)",
    steps: [
      ["Find your squad on TV", "Check which teammates share your control."],
      ['Count down "3-2-1!"', "Shout it out loud across the room."],
      // PR #160: every control kind (lever, button, crank, pump, switches, slider, hold).
      ["Act TOGETHER!", "Pull, tap, spin, pump, flip, slide or hold at once to fuel the rocket!"],
    ],
  },
  act5_wrapped_bingo: {
    title: "Act 5 — 2026 Goal Bingo",
    steps: [
      // PR #160: tap a count bracket; the card's owner sits their own guess out.
      ["Guess the count", "Tap how many 2026 goals each person crushed (sit out your own card)."],
      ["Stamp the card live", "Watch every completed goal light up square by square."],
      ["Heckle from the couch", "Mash reaction buttons (🔥 😂 🥅 👏) as cards unfold!"],
    ],
  },
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

function introShow(phase: HowToPlayPhase): ActShow {
  const base = { version: 3, scores: {} };
  const s: ShowStateSnapshot =
    phase === "act4_save_2026"
      ? ({
          phase,
          step: "intro",
          coopState: {
            squads: [],
            missionVisit: 0,
            fuel: 0,
            fuelTarget: 100,
            tasksDone: 0,
            tasksMissed: 0,
            tasksToFill: 6,
            tank: "filling",
            controls: [],
            power: 0,
            stability: 100,
            switchboardCleared: false,
            switchboardForced: false,
            vaultCharge: 0,
            vaultTarget: 40,
            vaultCharged: false,
            launched: false,
            launchForced: false,
            contributorSeatIds: [],
          },
          ...base,
        } as ShowStateSnapshot)
      : ({ phase, step: "intro", roundIndex: 0, totalRounds: 4, answeredSeatIds: [], ...(phase === "act5_wrapped_bingo" ? { bingoCards: 4 } : {}), ...base } as ShowStateSnapshot);
  if (!isActShow(s)) throw new Error("not an act");
  return s;
}

describe("How to Play copy (DER-78)", () => {
  it("covers exactly Acts 1–5, each with three steps of the brief's exact text", () => {
    expect(PHASES).toEqual(["act1_receipts", "act2_freeze_frame", "act3_hot_seat", "act4_save_2026", "act5_wrapped_bingo"]);
    for (const phase of PHASES) {
      expect(HOW_TO_PLAY[phase].title).toBe(BRIEF[phase].title);
      expect(HOW_TO_PLAY[phase].steps.map((s) => [s.title, s.line])).toEqual(BRIEF[phase].steps);
      for (const s of HOW_TO_PLAY[phase].steps) expect(s.emoji.length).toBeGreaterThan(0);
    }
    expect(hasHowToPlay("finale_awards")).toBe(false);
    expect(hasHowToPlay("lobby")).toBe(false);
    expect(WAITING_FOR_HOST).toBe("Waiting for host to start...");
  });

  it("TV card: kicker, title and three numbered steps with an icon, a title and a line", () => {
    for (const phase of PHASES) {
      const html = renderToStaticMarkup(<HowToPlay phase={phase} />);
      expect(html).toContain(`data-testid="howto-${phase}"`);
      expect(html).toContain("How to Play");
      expect(html).toContain(esc(BRIEF[phase].title));
      expect(html.match(/class="rr-howto-step"/g)).toHaveLength(3);
      for (const [n, [title, line]] of BRIEF[phase].steps.entries()) {
        expect(html).toMatch(new RegExp(`data-step="${n + 1}"><span class="rr-howto-badge rr-numeral" aria-hidden="true">${n + 1}</span>`));
        expect(html).toContain(`<strong>${esc(title)}</strong><span>${esc(line)}</span>`);
      }
      expect(html).not.toContain("rr-howto-meta");
    }
  });

  it("TV card: the act's meta line sits under the steps, and a test id can be kept", () => {
    const html = renderToStaticMarkup(
      <HowToPlay phase="act1_receipts" testId="legacy-intro">
        <span className="rr-howto-chip">4 exhibits</span>
      </HowToPlay>,
    );
    expect(html).toContain('data-testid="legacy-intro"');
    expect(html).toMatch(/<\/ol><div class="rr-howto-meta"><span class="rr-howto-chip">4 exhibits<\/span><\/div><\/div>$/);
  });

  it("phone card: the act title, three short bullets (step titles only) and the host wait line", () => {
    for (const phase of PHASES) {
      const html = renderToStaticMarkup(<PhoneHowToPlay phase={phase} />);
      expect(html).toContain('data-testid="play-howto"');
      expect(html).toContain('role="status"');
      expect(html).toContain(esc(BRIEF[phase].title));
      expect(html.match(/<li data-step="\d">/g)).toHaveLength(3);
      for (const [title, line] of BRIEF[phase].steps) {
        expect(html).toContain(`<strong>${esc(title)}</strong>`);
        expect(html).not.toContain(esc(line));
      }
      expect(html).toMatch(/data-testid="play-howto-wait">Waiting for host to start\.\.\.<\/p>/);
    }
  });
});

describe("every act intro uses it (DER-78)", () => {
  it("each TV intro stage renders its act's How to Play card", () => {
    for (const phase of PHASES) {
      const show = introShow(phase);
      const stage = tvStageFor(show, { snapshot: room(show), membersById: {}, reactions: [] });
      const html = stage ? renderToStaticMarkup(stage) : "";
      expect(html, phase).toContain(`data-howto="${phase}"`);
      expect(html.match(/class="rr-howto-step"/g), phase).toHaveLength(3);
    }
  });

  it("each phone on an act intro shows the How to Play bullets over the Chaos Controller, while the GM paces", () => {
    for (const phase of PHASES) {
      const show = introShow(phase);
      const handoff = phoneHandoff(show, "m-sam", null, null);
      if (handoff.mode !== "chaos") throw new Error(`${phase}: an intro hands the phone to the Chaos Controller`);
      expect(handoff.reason, phase).toBe("intro");
      const html = renderToStaticMarkup(
        <PlayShowStatus show={show} handoff={handoff} room={room(show)} seatId="m-sam" simple={false} accepted={null} sendShow={() => true} onChange={() => {}} />,
      );
      expect(html, phase).toContain(`data-testid="play-howto" data-howto="${phase}"`);
      expect(html, phase).toContain(WAITING_FOR_HOST);
    }
  });
});

/**
 * Fit (an estimate; PR #160: the rendered DOM-rect check is the `show` rr-verify journey at 1280×720, 1920×1080 and
 * the 360×640 phone): the TV card's height, from `howToPlay.css`, against the act zone (`acts.css` `.rr-tv-act-zone`: top/bottom
 * 24px, width `min(52vw, 1000px)`, `--tv-type-scale` 1.18, or 1.1 at ≤800px tall). Line counts wrap the brief's text
 * at a deliberately wide average glyph (0.6em display, 0.56em body), so real fonts only come out shorter.
 */
describe("How to Play fits the TV at 720p, 1080p and 4K (DER-78)", () => {
  const css = readFileSync(new URL("./howToPlay.css", import.meta.url), "utf8");
  const clamp = (lo: number, v: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const lines = (text: string, em: number, glyph: number, width: number) => Math.max(1, Math.ceil((text.length * glyph * em) / width));

  /** The `font-size` (em) of one TV-card rule, read from the CSS so the fit below follows the real stylesheet. */
  const emOf = (selector: string) => {
    const rule = css.slice(css.indexOf(`${selector} {`));
    const m = rule.slice(0, rule.indexOf("}")).match(/font-size: ([\d.]+)em;/);
    if (!m) throw new Error(`no em font-size on ${selector}`);
    return Number(m[1]);
  };
  const BODY = emOf(".rr-howto-text span");
  const STEP_TITLE = emOf(".rr-howto-text strong");
  const TITLE = emOf(".rr-howto-title");

  it("sizes everything in em off one viewport font size", () => {
    expect(css).toContain("font-size: calc(clamp(20px, 1.25vw, 30px) * var(--tv-type-scale, 1));");
    expect(css).toContain("grid-template-columns: 1.9em 1.35em minmax(0, 1fr);");
    // No fixed px inside the TV card (the phone card below the marker is fixed px on purpose).
    const tv = css.slice(css.indexOf(".rr-howto {"), css.indexOf("/* ---- phone ---- */"));
    expect(tv.replace("clamp(20px, 1.25vw, 30px)", "").replace(/999px/g, "")).not.toMatch(/\d+px/);
    // Hierarchy: act title > step title > step line.
    expect(TITLE).toBeGreaterThan(STEP_TITLE);
    expect(STEP_TITLE).toBeGreaterThan(BODY);
  });

  it("PR #162: each text block leaves its last line's glyph box room below (Fredoka 1.21em, Nunito 1.364em)", () => {
    const rule = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf("}", css.indexOf(`${sel} {`)));
    const num = (sel: string, prop: string) => Number(rule(sel).match(new RegExp(`\\s${prop}: ([\\d.]+)`))?.[1] ?? 0);
    for (const [sel, glyphBox] of [[".rr-howto-title", 1.21], [".rr-howto-text strong", 1.21], [".rr-howto-text span", 1.364]] as const) {
      expect(num(sel, "padding-bottom"), sel).toBeGreaterThanOrEqual((glyphBox - num(sel, "line-height")) / 2);
    }
  });

  for (const [w, h] of [
    [1280, 720],
    [1920, 1080],
    [3840, 2160],
  ] as const) {
    it(`${w}×${h}: every act's card fits the act zone with room to spare`, () => {
      const vw = w / 100;
      const scale = h <= 800 ? 1.1 : 1.18;
      const em = clamp(20, 1.25 * vw, 30) * scale;
      const zoneW = Math.min(52 * vw, 1000);
      const zoneH = h - 48;
      // PR #160: couch-readable: the step line is at least 22 CSS px even on a 720p TV (at the act zone's ×1.1).
      expect(BODY * em, `step line at ${w}×${h}`).toBeGreaterThanOrEqual(22);
      // Acts 1–3 sit in `.rr-act` (padding clamp(16px, 1.6vw, 28px) + 5px border); Acts 4–5 in a narrower
      // `clamp(460px, 48vw, 940px)` card (~1.1em padding + 3.5px border at the act's own, smaller font).
      const actPad = clamp(16, 1.6 * vw, 28) + 5;
      const narrowFont = clamp(13, 1.2 * vw, 23) * scale;
      for (const phase of PHASES) {
        const narrow = phase === "act4_save_2026" || phase === "act5_wrapped_bingo";
        const inner = narrow ? Math.min(zoneW, clamp(460, 48 * vw, 940)) - 2 * (1.1 * narrowFont + 3.5) : zoneW - 2 * actPad;
        const textW = inner - 0.24 * em - (0.3 + 0.45) * em - (1.9 + 1.35) * em - 2 * 0.4 * em;
        expect(textW, `${phase} text column`).toBeGreaterThan(12 * em);
        const kicker = 0.7 * em * 1.2 + 0.3 * 0.7 * em + 0.24 * em;
        const title = lines(HOW_TO_PLAY[phase].title, TITLE * em, 0.6, inner) * TITLE * em * 1.05 + 0.09 * TITLE * em;
        const steps = HOW_TO_PLAY[phase].steps.map((s) => {
          const text = (lines(s.title, STEP_TITLE * em, 0.6, textW) * 1.05 + 0.09) * STEP_TITLE * em + (lines(s.line, BODY * em, 0.56, textW) * 1.2 + 0.09) * BODY * em;
          return Math.max(1.9 * em, 1.35 * em, text) + 0.4 * em + 0.24 * em;
        });
        const meta = 0.75 * em * (1.25 + 0.4) + 0.32 * 0.75 * em;
        const card = kicker + title + steps.reduce((a, b) => a + b, 0) + 2 * 0.25 * em + 0.1 * em + meta + 3 * 0.25 * em;
        // Leave a third of the zone for the act's own chrome (the cinema marquee, the On Air sign, card padding).
        expect(card, `${phase} at ${w}×${h}: ${Math.round(card)}px of ${zoneH}px`).toBeLessThan(zoneH * 0.67);
      }
    });
  }
});
