import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARROW_HOP_MS, SIMPLE_STEP_MS, type MoveVec } from "./lobbyMath";
import { ChaosKeys, KeySteer, keyActionOf, keysBelongTo, PadSteer, RingSteer, type ChaosKeyEvent, type KeyTarget } from "./steering";

let clock = 0;
let sent: MoveVec[] = [];
const deps = () => ({ move: (v: MoveVec) => void sent.push(v), now: () => clock });
const last = () => sent[sent.length - 1];
/** Advances the fake clock and the fake timers together. */
const wait = (ms: number) => {
  clock += ms;
  vi.advanceTimersByTime(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1000;
  sent = [];
});
afterEach(() => vi.useRealTimers());

describe("Simple Mode pad (PadSteer)", () => {
  it("walks while held and stops on release", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "N");
    expect(last()).toEqual({ x: 0, y: 1 });
    wait(800);
    pad.release(1);
    expect(last()).toEqual({ x: 0, y: 0 });
    expect(pad.active).toBeNull();
  });

  it("a quick tap still walks for the minimum step, then stops", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "E");
    wait(40);
    pad.release(1);
    expect(last()).toEqual({ x: 1, y: 0 });
    wait(SIMPLE_STEP_MS);
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("multi-touch: lifting the first finger hands steering to the second, which keeps walking", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "W");
    wait(500);
    pad.press(2, "N");
    expect(last()).toEqual({ x: 0, y: 1 });
    pad.release(1);
    expect(last()).toEqual({ x: 0, y: 1 });
    wait(2000);
    expect(last()).toEqual({ x: 0, y: 1 });
    expect(pad.active).toBe("N");
    pad.release(2);
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("multi-touch: lifting the newer finger falls back to the older one still down", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "W");
    pad.press(2, "N");
    wait(500);
    pad.release(2);
    expect(last()).toEqual({ x: -1, y: 0 });
    pad.cancel(1);
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("pointercancel / lost capture stops at once, without the tap step", () => {
    const pad = new PadSteer(deps());
    pad.press(7, "S");
    pad.cancel(7);
    expect(last()).toEqual({ x: 0, y: 0 });
    wait(SIMPLE_STEP_MS * 2);
    expect(sent).toHaveLength(2);
  });

  it("lost capture after a normal release is a no-op (the tap step still finishes)", () => {
    const pad = new PadSteer(deps());
    pad.press(3, "E");
    wait(50);
    pad.release(3);
    pad.cancel(3);
    expect(last()).toEqual({ x: 1, y: 0 });
    wait(SIMPLE_STEP_MS);
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("blur / visibilitychange (releaseAll) drops every finger and any pending step, and sends zero", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "N");
    pad.press(2, "E");
    pad.releaseAll();
    expect(last()).toEqual({ x: 0, y: 0 });
    expect(pad.active).toBeNull();
    // A later pointerup for either finger (if one ever arrives) changes nothing.
    pad.release(1);
    pad.release(2);
    wait(SIMPLE_STEP_MS * 2);
    expect(sent.filter((v) => v.x === 0 && v.y === 0)).toHaveLength(1);
  });

  it("releaseAll during a tap step cancels the timer and stops immediately", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "W");
    pad.release(1);
    pad.releaseAll();
    expect(last()).toEqual({ x: 0, y: 0 });
    const n = sent.length;
    wait(SIMPLE_STEP_MS * 2);
    expect(sent).toHaveLength(n);
  });

  it("a finger sliding onto another arrow turns without re-arming the tap minimum", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "N");
    wait(600);
    pad.press(1, "E");
    expect(last()).toEqual({ x: 1, y: 0 });
    expect(pad.dirOf(1)).toBe("E");
    pad.release(1);
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("a finger left on an arrow after releaseAll can't restart the walk by jittering; only a fresh press can", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "N");
    expect(last()).toEqual({ x: 0, y: 1 });
    expect(pad.releaseAll()).toEqual([1]); // the host revealed; the finger is still down
    expect(last()).toEqual({ x: 0, y: 0 });
    const n = sent.length;
    // Pointer jitter after the release: back onto N, onto E, back to N. None of it may move the chibi.
    expect(pad.slide(1, "N")).toBe(false);
    expect(pad.slide(1, "E")).toBe(false);
    expect(pad.slide(1, "N")).toBe(false);
    wait(SIMPLE_STEP_MS * 2);
    expect(sent).toHaveLength(n);
    expect(pad.active).toBeNull();
    // Lifting that finger afterwards is a no-op too.
    pad.release(1);
    expect(sent).toHaveLength(n);
    // A fresh pointerdown walks again.
    pad.press(2, "N");
    expect(last()).toEqual({ x: 0, y: 1 });
  });

  it("slide turns a finger that is still held", () => {
    const pad = new PadSteer(deps());
    pad.press(1, "N");
    expect(pad.slide(1, "N")).toBe(false); // same arrow: nothing to do
    expect(pad.slide(1, "W")).toBe(true);
    expect(last()).toEqual({ x: -1, y: 0 });
  });

  it("lights the held arrow and clears it on stop", () => {
    const lit: Array<string | null> = [];
    const pad = new PadSteer(deps(), (d) => lit.push(d));
    pad.press(1, "S");
    pad.releaseAll();
    expect(lit).toEqual(["S", null]);
  });
});

describe("Full Mode ring (RingSteer)", () => {
  it("switching Full → Simple mid-hop clears the hop and sends zero immediately", () => {
    const ring = new RingSteer(deps());
    expect(ring.hop("E")).toBe(true);
    expect(last()).toEqual({ x: 1, y: 0 });
    wait(ARROW_HOP_MS / 2);
    ring.releaseAll(); // the ring unmounts on a mode switch
    expect(last()).toEqual({ x: 0, y: 0 });
    const n = sent.length;
    wait(ARROW_HOP_MS);
    expect(sent).toHaveLength(n);
  });

  it("an uninterrupted hop stops on its own after ARROW_HOP_MS", () => {
    const ring = new RingSteer(deps());
    const done = vi.fn();
    ring.hop("N", done);
    wait(ARROW_HOP_MS - 1);
    expect(last()).toEqual({ x: 0, y: 1 });
    wait(1);
    expect(last()).toEqual({ x: 0, y: 0 });
    expect(done).toHaveBeenCalledOnce();
  });

  it("blur mid-drag stops the avatar; the stale finger can't steer afterwards", () => {
    const ring = new RingSteer(deps());
    expect(ring.grab(4, { x: 0.7, y: 0.7 })).toBe(true);
    expect(last()).toEqual({ x: 0.7, y: 0.7 });
    expect(ring.releaseAll()).toBe(4);
    expect(last()).toEqual({ x: 0, y: 0 });
    const n = sent.length;
    // Jitter from the finger still on the glass never restarts the drag; letting it go is a no-op.
    for (const v of [{ x: 0.7, y: 0.7 }, { x: 0.72, y: 0.69 }, { x: -1, y: 0 }]) {
      wait(100);
      ring.drag(4, v);
    }
    ring.letGo(4);
    expect(sent).toHaveLength(n);
    // Only a fresh grab steers again.
    expect(ring.grab(5, { x: 0, y: 1 })).toBe(true);
    expect(last()).toEqual({ x: 0, y: 1 });
  });

  it("releaseAll with nothing held reports no finger", () => {
    expect(new RingSteer(deps()).releaseAll()).toBeNull();
    expect(new PadSteer(deps()).releaseAll()).toEqual([]);
  });

  it("only the finger that owns the ring steers it; a second finger's release never stops the drag", () => {
    const ring = new RingSteer(deps());
    ring.grab(1, { x: 1, y: 0 });
    expect(ring.grab(2, { x: -1, y: 0 })).toBe(false);
    wait(100);
    ring.drag(2, { x: 0, y: -1 });
    ring.letGo(2);
    expect(last()).toEqual({ x: 1, y: 0 });
    expect(ring.isDragger(1)).toBe(true);
    ring.letGo(1);
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("a hop tapped mid-drag is ignored, and grabbing mid-hop cancels the hop timer", () => {
    const ring = new RingSteer(deps());
    ring.grab(1, { x: 0, y: 1 });
    expect(ring.hop("S")).toBe(false);
    ring.letGo(1);
    ring.hop("W");
    wait(100);
    ring.grab(2, { x: 0.5, y: 0 });
    wait(ARROW_HOP_MS);
    expect(last()).toEqual({ x: 0.5, y: 0 });
  });

  it("letting go always sends zero, even if the drag's first vector was throttled", () => {
    const ring = new RingSteer(deps());
    ring.hop("E");
    wait(ARROW_HOP_MS);
    ring.grab(1, { x: 0, y: 0 });
    ring.letGo(1);
    expect(last()).toEqual({ x: 0, y: 0 });
  });
});

describe("desktop keyboard steering (KeySteer)", () => {
  it("WASD and arrows steer 8 ways: W+D walks diagonally, opposite keys cancel", () => {
    const keys = new KeySteer(deps());
    keys.press("KeyW");
    expect(last()).toEqual({ x: 0, y: 1 });
    keys.press("KeyD");
    expect(last()).toEqual({ x: 0.71, y: 0.71 });
    keys.press("ArrowLeft");
    expect(last()).toEqual({ x: 0, y: 1 });
    keys.release("KeyW");
    keys.release("ArrowLeft");
    expect(last()).toEqual({ x: 1, y: 0 });
    keys.release("KeyD");
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("auto-repeat and non-steering keys send nothing new", () => {
    const keys = new KeySteer(deps());
    keys.press("ArrowDown");
    keys.press("ArrowDown", true);
    keys.press("ArrowDown", true);
    expect(sent).toEqual([{ x: 0, y: -1 }]);
    expect(keys.press("Space")).toBe(false);
    expect(keys.release("KeyH")).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("releaseAll (blur, hidden tab, show transition, mode switch) stops at once, and stale keyups stay stopped", () => {
    const keys = new KeySteer(deps());
    keys.press("KeyW");
    keys.press("KeyA");
    keys.releaseAll();
    expect(last()).toEqual({ x: 0, y: 0 });
    // The keyups the browser never delivered (or delivers late) can't restart a walk.
    keys.release("KeyW");
    keys.release("KeyA");
    expect(last()).toEqual({ x: 0, y: 0 });
    keys.releaseAll();
    expect(sent.filter((v) => v.x === 0 && v.y === 0)).toHaveLength(1);
  });

  it("keyboard and pointer steering both end at a zero move when the controller is released together", () => {
    const keys = new KeySteer(deps());
    const ring = new RingSteer(deps());
    const pad = new PadSteer(deps());
    keys.press("KeyD");
    ring.grab(7, { x: 0, y: 1 });
    pad.press(3, "W");
    // What useReleaseWhenAway does on blur / visibilitychange / showSteerKey change.
    keys.releaseAll();
    ring.releaseAll();
    pad.releaseAll();
    expect(last()).toEqual({ x: 0, y: 0 });
    wait(5000);
    expect(last()).toEqual({ x: 0, y: 0 });
  });

  it("maps Space / H / P / T to jump, honk, pop and toot", () => {
    expect(keyActionOf("Space")).toEqual({ kind: "jump" });
    expect(keyActionOf("KeyF")).toEqual({ kind: "emote", emote: "tomato" });
    expect(keyActionOf("KeyH")).toEqual({ kind: "emote", emote: "honk" });
    expect(keyActionOf("KeyP")).toEqual({ kind: "emote", emote: "confetti" });
    expect(keyActionOf("KeyT")).toEqual({ kind: "toot" });
    expect(keyActionOf("KeyQ")).toBeNull();
  });

  it("ignores keys typed into text fields, and arrows inside the Simple / Full radio group", () => {
    expect(keysBelongTo({ tagName: "input" }, "KeyW")).toBe(true);
    expect(keysBelongTo({ tagName: "TEXTAREA" }, "Space")).toBe(true);
    expect(keysBelongTo({ tagName: "SELECT" }, "KeyH")).toBe(true);
    expect(keysBelongTo({ tagName: "DIV", isContentEditable: true }, "KeyD")).toBe(true);
    const radio = { tagName: "BUTTON", closest: (s: string) => (s === '[role="radiogroup"]' ? {} : null) };
    expect(keysBelongTo(radio, "ArrowLeft")).toBe(true);
    expect(keysBelongTo(radio, "KeyA")).toBe(false);
    expect(keysBelongTo({ tagName: "BUTTON", closest: () => null }, "ArrowLeft")).toBe(false);
    expect(keysBelongTo({ tagName: "BODY" }, "Space")).toBe(false);
    expect(keysBelongTo(null, "Space")).toBe(false);
  });
});

/**
 * A fake element whose `closest` understands the simple selectors the controller uses (`tag`, `tag[attr]`,
 * `[attr="v"]`, `[attr]:not([attr="v"])`), so the real selector string is exercised without a DOM.
 */
function el(tagName: string, attrs: Record<string, string> = {}, parent: KeyTarget | null = null): KeyTarget {
  const matches = (sel: string) => {
    const m = /^([a-z]*)((?:\[[^\]]+\])*)(?::not\(\[([a-z-]+)="([^"]*)"\]\))?$/.exec(sel.trim());
    if (!m) throw new Error(`unsupported selector ${sel}`);
    const [, tag, attrPart, notAttr, notVal] = m;
    if (tag && tag.toUpperCase() !== tagName.toUpperCase()) return false;
    for (const [, name, val] of attrPart!.matchAll(/\[([a-z-]+)(?:="([^"]*)")?\]/g)) {
      if (!(name! in attrs) || (val !== undefined && attrs[name!] !== val)) return false;
    }
    return !(notAttr && attrs[notAttr] === notVal);
  };
  const self: KeyTarget = {
    tagName,
    closest: (selector: string) => (selector.split(",").some(matches) ? self : (parent?.closest?.(selector) ?? null)),
  };
  return self;
}

const key = (code: string, target: KeyTarget | null, over: Partial<ChaosKeyEvent> = {}) => {
  const e = { code, repeat: false, target, prevented: false, preventDefault: () => void (e.prevented = true), ...over };
  return e;
};

describe("Chaos Controller keyboard (ChaosKeys)", () => {
  const body = el("BODY");
  const swapHat = el("BUTTON", { class: "rr-hat-swap" }, body);
  const jumpBtn = el("BUTTON", { "data-testid": "play-jump" }, body);
  let jumps = 0;
  let emotes: string[] = [];
  const make = () => new ChaosKeys({ ...deps(), jump: () => void jumps++, emote: (k) => void emotes.push(k), toot: (ms) => void emotes.push(`toot:${ms}`) });
  beforeEach(() => {
    jumps = 0;
    emotes = [];
  });

  it("Space on a focused Swap Hat is left to the button (it swaps the hat): no jump, no preventDefault", () => {
    const keys = make();
    const down = key("Space", swapHat);
    keys.keydown(down);
    const up = key("Space", swapHat);
    keys.keyup(up);
    expect(jumps).toBe(0);
    expect(down.prevented).toBe(false);
    expect(up.prevented).toBe(false);
    // A span inside the button belongs to it too.
    keys.keydown(key("Space", el("SPAN", {}, swapHat)));
    expect(jumps).toBe(0);
  });

  it("Space on a focused JUMP! is left to its native keyboard click (exactly one jump, from the button)", () => {
    const keys = make();
    const down = key("Space", jumpBtn);
    keys.keydown(down);
    expect(jumps).toBe(0);
    expect(down.prevented).toBe(false);
  });

  it("Space with nothing interactive focused jumps, also while W+D steer, and never on auto-repeat", () => {
    const keys = make();
    keys.keydown(key("KeyW", body));
    keys.keydown(key("KeyD", body));
    const down = key("Space", body);
    keys.keydown(down);
    expect(jumps).toBe(1);
    expect(down.prevented).toBe(true);
    keys.keydown(key("Space", body, { repeat: true }));
    expect(jumps).toBe(1);
    expect(last()).toEqual({ x: 0.71, y: 0.71 });
    // A script-focused container (tabindex -1) and a null target are not controls either.
    keys.keydown(key("Space", el("MAIN", { tabindex: "-1" }, body)));
    keys.keydown(key("Space", null));
    expect(jumps).toBe(3);
  });

  it("WASD still steers while a button is focused, and Space on links / role=button / tabindex controls is theirs", () => {
    const keys = make();
    keys.keydown(key("KeyD", swapHat));
    expect(last()).toEqual({ x: 1, y: 0 });
    for (const t of [el("A", { href: "/" }), el("DIV", { role: "button" }), el("DIV", { tabindex: "0" }), el("SUMMARY")]) keys.keydown(key("Space", t));
    expect(jumps).toBe(0);
    expect(keysBelongTo(swapHat, "Enter")).toBe(true);
    expect(keysBelongTo(body, "Enter")).toBe(false);
  });

  it("D held → blur / show transition (releaseAll) → auto-repeat D sends no movement until a fresh keydown", () => {
    const keys = make();
    keys.keydown(key("KeyD", body));
    expect(sent).toEqual([{ x: 1, y: 0 }]);
    keys.releaseAll(); // useReleaseWhenAway: window blur, hidden tab or a showSteerKey change
    expect(sent).toEqual([{ x: 1, y: 0 }, { x: 0, y: 0 }]);
    for (let i = 0; i < 5; i++) {
      const rep = key("KeyD", body, { repeat: true });
      keys.keydown(rep);
      expect(rep.prevented).toBe(true); // still never scrolls
    }
    expect(sent).toEqual([{ x: 1, y: 0 }, { x: 0, y: 0 }]);
    keys.keyup(key("KeyD", body));
    expect(sent).toHaveLength(2);
    keys.keydown(key("KeyD", body));
    expect(sent).toEqual([{ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }]);
  });

  it("H honks, P pops, T toots on release with its hold time; releaseAll forgets a half-held T", () => {
    const keys = make();
    keys.keydown(key("KeyH", body));
    keys.keydown(key("KeyP", body));
    keys.keydown(key("KeyT", body));
    clock += 500;
    keys.keyup(key("KeyT", body));
    keys.keydown(key("KeyT", body));
    keys.releaseAll();
    keys.keyup(key("KeyT", body));
    expect(emotes).toEqual(["honk", "confetti", "toot:500"]);
  });

  it("ignores modifier chords and text entry", () => {
    const keys = make();
    keys.keydown(key("Space", body, { ctrlKey: true }));
    keys.keydown(key("KeyD", el("INPUT")));
    expect(jumps).toBe(0);
    expect(sent).toEqual([]);
  });
});
